// Run with `bun test apps/desktop/electron/hook/checkpoint-turn.test.ts`.
// BE-59: what a checkpoint holds of a turn (the tail, a conductor's turns, the
// card it binds to), a turn that ended on an API error, a checkpoint the API
// could not take, and the app's hook going missing.
//
// The digest tests are pure. The worker tests run the hook's `worker` step as
// a subprocess with a temp HOME, like `local-board.test.ts`, and never touch
// the real ~/.claude, ~/.lanew or Keychain (`LANEWORK_HOOK_SECRET_FILE` is set).
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { openLocalStore } from "../local-store/index";
import { buildShim } from "../main/handoff/claude-settings";
import { desktopHookInstalled } from "./cli";
import { markerFile } from "./compaction";
import { buildBody, clipTail, digest } from "./lanework-checkpoint";

const SOURCE = join(import.meta.dirname, "lanework-checkpoint.ts");
const FIXTURES = join(import.meta.dirname, "fixtures");
const REMOTE = "https://example.com/acme/widgets.git";
const HOST = { host: "h", session: "s", git: {} };

let dir: string;
before(() => {
  dir = mkdtempSync(join(tmpdir(), "lanework-hook-turn-"));
});
after(() => {
  rmSync(dir, { recursive: true, force: true });
});

// ── Transcript lines ────────────────────────────────────────────────────────

type Line = Record<string, unknown>;
const user = (content: unknown): Line => ({
  type: "user",
  message: { content },
});
const say = (text: string): Line => ({
  type: "assistant",
  message: { content: [{ type: "text", text }] },
});
const use = (id: string, name: string, input: object): Line => ({
  type: "assistant",
  message: { content: [{ type: "tool_use", id, name, input }] },
});
const result = (id: string, content: string, isError = false): Line =>
  user([
    {
      type: "tool_result",
      tool_use_id: id,
      content,
      ...(isError ? { is_error: true } : {}),
    },
  ]);
const jsonl = (lines: Line[]) => lines.map((l) => JSON.stringify(l)).join("\n");
const conductor = (request: string) =>
  `<lanework_conductor id="p1" lead="repo:acme" context="c1">\n<context>files</context>\n<user_request>\n${request}\n</user_request>\n</lanework_conductor>`;

// ── V1: the final report is kept whole ──────────────────────────────────────

describe("the tail of a turn (V1)", () => {
  const progress = `progress note. ${"working on it. ".repeat(400)}`; // ~6,000
  const report = `FINAL REPORT\n${"- the change, the check, the result.\n".repeat(80)}END OF REPORT`; // ~3,000
  const turn = [
    user("fix FE-01"),
    say(progress),
    use("t1", "Bash", { command: "bun run build" }),
    result("t1", "ok"),
    say(report),
  ];

  test("a long turn keeps its final report whole and cuts the front", () => {
    const d = digest(jsonl(turn), "/repo");
    const body = buildBody(d, HOST);
    assert.ok(report.length < 5000 && progress.length + report.length > 5000);
    assert.ok(body.summary.includes(report), "the whole final report");
    assert.ok(body.summary.endsWith("END OF REPORT"));
    assert.match(body.summary, /before it stopped:\n\n…/);
    assert.ok(body.summary.length <= 6000, "inside the server's summary cap");
  });

  test("a report longer than the budget keeps its end", () => {
    const long = `START\n${"line of the report\n".repeat(600)}THE LAST WORD`;
    const body = buildBody(
      digest(jsonl([user("go"), say(long)]), "/repo"),
      HOST,
    );
    assert.ok(body.summary.endsWith("THE LAST WORD"));
    assert.ok(!body.summary.includes("START"));
  });

  test("last_assistant_message is used when the transcript lags", () => {
    const lagging = jsonl(turn.slice(0, 4));
    const d = digest(lagging, "/repo", report);
    assert.ok(buildBody(d, HOST).summary.endsWith("END OF REPORT"));
    // Already in the transcript: not added twice.
    const same = digest(jsonl(turn), "/repo", report);
    assert.equal(same.lastReply?.split("END OF REPORT").length, 2);
  });

  test("clipTail", () => {
    assert.equal(clipTail("short", 10), "short");
    const cut = clipTail(`${"a".repeat(50)}\nsecond line\nthird`, 25);
    assert.ok(cut.startsWith("…") && cut.endsWith("third"));
    assert.ok(cut.length <= 25);
  });
});

// ── V2: a conductor's turns start clean ─────────────────────────────────────

describe("a conductor chat of three turns (V2)", () => {
  const lines = [
    user(conductor("Plan the release checklist FE-07.")),
    say("Turn one reply: here is the plan."),
    user(conductor("Now check the notes.")),
    say("Turn two reply: notes look fine."),
    user(conductor("Ship it and tell me when.")),
    say("Turn three reply, part one."),
    say("Turn three reply, the report."),
  ];

  test("the checkpoint holds the last turn's request and reply only", () => {
    const d = digest(jsonl(lines), "/repo");
    const body = buildBody(d, HOST);
    assert.equal(body.request, "Ship it and tell me when.");
    assert.match(body.summary, /Turn three reply, part one/);
    assert.match(body.summary, /Turn three reply, the report/);
    assert.doesNotMatch(body.summary, /Turn (one|two) reply/);
    assert.equal(d.taskId, "FE-07", "a card the user typed still counts");
  });

  test("a sessions note starts a turn but is not the request", () => {
    const note = user(
      "<lanework_sessions>\nsession s1 finished\n</lanework_sessions>",
    );
    const d = digest(
      jsonl([...lines, note, say("Noted: s1 is done.")]),
      "/repo",
    );
    assert.equal(d.request, "Ship it and tell me when.");
    assert.equal(d.lastReply, "Noted: s1 is done.");
  });

  test("a turn that has not replied yet shows the previous reply, marked", () => {
    const d = digest(
      jsonl([...lines, user(conductor("One more thing."))]),
      "/repo",
    );
    assert.equal(d.request, "One more thing.");
    assert.equal(d.replyIsPrevious, true);
  });

  test("the CLI's own tags are still no turn", () => {
    const d = digest(
      jsonl([
        user("first"),
        say("first reply"),
        user("<command-name>/clear</command-name>"),
      ]),
      "/repo",
    );
    assert.equal(d.request, "first");
    assert.equal(d.lastReply, "first reply");
  });
});

// ── V3: a card binds on an accepted write only ──────────────────────────────

describe("which card a session is bound to (V3)", () => {
  const write = (id: string, card: string, name = "checkpoint") =>
    use(id, `mcp__lanework__${name}`, { board_id: "b", card });
  const cardOf = (lines: Line[]) => digest(jsonl(lines), "/repo").taskId;

  test("a write on A, then a read of B, stays on A", () => {
    assert.equal(
      cardOf([
        user("start"),
        write("w1", "BE-01"),
        result("w1", '{"id":"c1"}'),
        use("r1", "mcp__lanework__get_review", {
          board_id: "b2",
          card: "BE-77",
        }),
        result("r1", "{}"),
      ]),
      "BE-01",
    );
  });

  test("a refused write on B does not bind either", () => {
    assert.equal(
      cardOf([
        user("start"),
        write("w1", "BE-01"),
        result("w1", '{"id":"c1"}'),
        write("w2", "BE-77", "review_card"),
        result("w2", "card BE-77 not found on this board", true),
        write("w3", "BE-78", "set_status"),
        result("w3", '{"error":"forbidden"}'),
      ]),
      "BE-01",
    );
  });

  test("a read alone binds nothing; the typed id is the fallback", () => {
    const read = [
      use("r1", "mcp__lanework__get_review", { board_id: "b", card: "BE-77" }),
      result("r1", "{}"),
    ];
    assert.equal(cardOf([user("hello"), ...read]), null);
    assert.equal(cardOf([user("Work on BE-59."), ...read]), "BE-59");
  });

  test("a later accepted write moves the card; create_review binds its result", () => {
    assert.equal(
      cardOf([
        user("x"),
        write("w1", "BE-01"),
        result("w1", "{}"),
        write("w2", "BE-02", "toggle_item"),
        result("w2", "{}"),
      ]),
      "BE-02",
    );
    assert.equal(
      cardOf([
        user("x"),
        use("c1", "mcp__lanework__create_review", { board_id: "b" }),
        result("c1", '{"taskId": "FE-09"}'),
      ]),
      "FE-09",
    );
  });
});

// ── V6: the app is gone ─────────────────────────────────────────────────────

describe("the app's hook went missing (V6)", () => {
  function shimFor(execPath: string, hookPath: string): string {
    // The entry is recognised by this file name, as in a real install.
    const folder = mkdtempSync(join(dir, "hooks-"));
    const file = join(folder, "lanework-checkpoint");
    writeFileSync(
      file,
      buildShim({
        execPath,
        hookPath,
        apiUrl: "http://127.0.0.1:9",
        configPath: join(dir, "config.json"),
      }),
    );
    chmodSync(file, 0o700);
    return file;
  }

  function settingsNaming(shim: string): string {
    const config = mkdtempSync(join(dir, "claude-"));
    writeFileSync(
      join(config, "settings.json"),
      JSON.stringify({
        hooks: {
          Stop: [
            {
              hooks: [
                { type: "command", command: `'${shim}' --agent claude-code` },
              ],
            },
          ],
        },
      }),
    );
    return config;
  }

  test("the shim exits 0 and prints nothing", () => {
    const shim = shimFor("/nonexistent/Lanework", "/nonexistent/hook.cjs");
    const run = spawnSync("sh", [shim, "--agent", "claude-code"], {
      input: '{"hook_event_name":"Stop"}',
      encoding: "utf8",
    });
    assert.equal(run.status, 0);
    assert.equal(run.stdout, "");
    assert.equal(run.stderr, "");
  });

  test("the plugin's hook stands down only for an app that can run", () => {
    const before = process.env.CLAUDE_CONFIG_DIR;
    try {
      const gone = shimFor("/nonexistent/Lanework", "/nonexistent/hook.cjs");
      process.env.CLAUDE_CONFIG_DIR = settingsNaming(gone);
      assert.equal(desktopHookInstalled(), false);
      const alive = shimFor(process.execPath, SOURCE);
      process.env.CLAUDE_CONFIG_DIR = settingsNaming(alive);
      assert.equal(desktopHookInstalled(), true);
      // No shim file at all: the entry names nothing that runs.
      process.env.CLAUDE_CONFIG_DIR = settingsNaming(join(dir, "no-shim"));
      assert.equal(desktopHookInstalled(), false);
    } finally {
      if (before === undefined) delete process.env.CLAUDE_CONFIG_DIR;
      else process.env.CLAUDE_CONFIG_DIR = before;
    }
  });

  test("the plugin's hook runs when the app's cannot, and not when it can", () => {
    const home = mkdtempSync(join(dir, "home-plugin-"));
    const payload = JSON.stringify({
      hook_event_name: "PreCompact",
      trigger: "manual",
      session_id: "plugin-session",
      cwd: dir,
    });
    const run = (config: string) =>
      spawnSync(
        process.execPath,
        [SOURCE, "--plugin", "--agent", "claude-code"],
        {
          input: payload,
          encoding: "utf8",
          env: { ...process.env, HOME: home, CLAUDE_CONFIG_DIR: config },
        },
      );
    const markers = () => {
      const state = join(home, ".cache", "lanework", "checkpoint");
      return existsSync(state)
        ? readdirSync(state).filter((n) => n.startsWith("compact-"))
        : [];
    };
    // The PreCompact marker is written before the worker starts: proof that
    // the hook ran, with no wait for the detached worker.
    const dangling = shimFor("/nonexistent/Lanework", "/nonexistent/hook.cjs");
    assert.equal(run(settingsNaming(dangling)).status, 0);
    assert.equal(markers().length, 1, "the plugin's hook ran");
    rmSync(join(home, ".cache"), { recursive: true, force: true });
    const alive = shimFor(process.execPath, SOURCE);
    assert.equal(run(settingsNaming(alive)).status, 0);
    assert.equal(markers().length, 0, "the plugin stood down");
  });
});

// ── Worker runs ─────────────────────────────────────────────────────────────

function repo(name: string, remote: string): string {
  const root = join(dir, name);
  mkdirSync(root, { recursive: true });
  const run = (...args: string[]) =>
    execFileSync("git", args, { cwd: root, stdio: "ignore" });
  run("init", "-q");
  run("remote", "add", "origin", remote);
  writeFileSync(join(root, "a.txt"), "hello\n");
  return root;
}

/** Run the worker on `payload` (a Stop or StopFailure body) and wait for it. */
function runWorker(options: {
  home: string;
  root: string;
  transcript: string;
  payload: Record<string, unknown>;
  api: string;
}): Promise<{ status: number | null; log: string }> {
  const state = join(options.home, ".cache", "lanework", "checkpoint");
  mkdirSync(state, { recursive: true });
  const input = join(
    state,
    `input-${Math.random().toString(36).slice(2)}.json`,
  );
  writeFileSync(
    input,
    JSON.stringify({
      ...options.payload,
      transcript_path: options.transcript,
      cwd: options.root,
    }),
  );
  const secret = join(options.home, "secret");
  writeFileSync(secret, "lw_machine_test\n", { mode: 0o600 });
  return new Promise((resolve) => {
    const child = spawn(
      process.execPath,
      [SOURCE, "--agent", "claude-code", "worker", input],
      {
        env: {
          ...process.env,
          HOME: options.home,
          LANEWORK_HOME: join(options.home, ".lanew"),
          LANEWORK_HOOK_SECRET_FILE: secret,
          LANEWORK_API_URL: options.api,
        },
        stdio: "ignore",
      },
    );
    child.on("close", (status) => {
      const log = join(state, "hook.log");
      resolve({
        status,
        log: existsSync(log) ? readFileSync(log, "utf8") : "",
      });
    });
  });
}

// ── V7: a turn that ended on an API error ───────────────────────────────────

describe("StopFailure (V7)", () => {
  test("the captured 429 payload produces a checkpoint", async () => {
    const home = mkdtempSync(join(dir, "home-fail-"));
    const root = repo("repo-fail", REMOTE);
    const store = openLocalStore({ path: join(home, ".lanew", "data.sqlite") });
    const project = store.createProject({
      name: "acme/widgets",
      repo: "git@example.com:acme/widgets",
    });
    store.createWorkItem(project.id, { title: "Q", categoryKey: "frontend" });
    store.close();

    // The captured failed turn is a user "hi" and Claude Code's own error
    // line. A session that had written to the card before the quota ran out:
    const [hi, apiError] = readFileSync(
      join(FIXTURES, "stopfailure-transcript.jsonl"),
      "utf8",
    )
      .trim()
      .split("\n");
    const transcript = join(home, "t.jsonl");
    writeFileSync(
      transcript,
      [
        hi,
        JSON.stringify(
          use("w1", "mcp__lanework__checkpoint", {
            board_id: project.id,
            card: "FE-01",
          }),
        ),
        JSON.stringify(result("w1", '{"id":"c0"}')),
        JSON.stringify(say("Halfway through the migration.")),
        apiError,
      ].join("\n"),
    );
    const payload = JSON.parse(
      readFileSync(join(FIXTURES, "stopfailure-429.json"), "utf8"),
    );
    const { status, log } = await runWorker({
      home,
      root,
      transcript,
      payload,
      api: "http://127.0.0.1:9",
    });
    assert.equal(status, 0);

    const after = openLocalStore({ path: join(home, ".lanew", "data.sqlite") });
    try {
      const { checkpoints } = after.listCheckpoints("FE-01", {
        project: project.id,
      });
      assert.equal(checkpoints.length, 1, log);
      const summary = checkpoints[0]?.summary ?? "";
      assert.match(summary, /^\[turn failed: rate_limit\]/);
      assert.match(summary, /Halfway through the migration/);
      assert.match(summary, /Request rejected \(429\)/);
      assert.equal(checkpoints[0]?.request, "hi");
      assert.match(log, /stop-failure checkpoint for FE-01 \(rate_limit\)/);
    } finally {
      after.close();
    }
  });

  test("the error line is no reply; a normal Stop payload carries its last message", () => {
    const [hi, apiError] = readFileSync(
      join(FIXTURES, "stopfailure-transcript.jsonl"),
      "utf8",
    )
      .trim()
      .split("\n");
    const d = digest(`${hi}\n${apiError}`, "/repo");
    assert.equal(d.lastReply, null);
    const ok = JSON.parse(
      readFileSync(join(FIXTURES, "stop-ok.json"), "utf8"),
    ) as { last_assistant_message: string };
    assert.equal(
      digest(`${hi}`, "/repo", ok.last_assistant_message).lastReply,
      "FINAL REPORT fake",
    );
    const body = buildBody(d, {
      ...HOST,
      failure: { error: "rate_limit", message: "API Error: Request rejected" },
    });
    assert.match(body.summary, /^\[turn failed: rate_limit\]/);
    assert.match(body.summary, /The error: API Error: Request rejected/);
  });
});

// ── V5: an unreachable API does not lose the checkpoint ─────────────────────

describe("an unsent checkpoint (V5)", () => {
  const posts: { path: string; summary: string }[] = [];
  let server: Server | null = null;

  function serve(port: number): Promise<number> {
    const created = createServer((req, res) => {
      let text = "";
      req.on("data", (chunk) => {
        text += chunk;
      });
      req.on("end", () => {
        res.setHeader("content-type", "application/json");
        if (req.method === "GET") {
          res.end(JSON.stringify({ boards: [{ workspaceId: "b1" }] }));
          return;
        }
        posts.push({
          path: req.url ?? "",
          summary: (JSON.parse(text) as { summary: string }).summary,
        });
        res.end("{}");
      });
    });
    server = created;
    return new Promise((resolve) =>
      created.listen(port, "127.0.0.1", () =>
        resolve((created.address() as AddressInfo).port),
      ),
    );
  }
  const stop = () =>
    new Promise<void>((resolve) =>
      server ? server.close(() => resolve()) : resolve(),
    );

  function turn(home: string, name: string, text: string): string {
    const file = join(home, `${name}.jsonl`);
    writeFileSync(file, jsonl([user("work FE-01"), say(text)]));
    return file;
  }

  test("saved while the API is down, sent once when it is back", async () => {
    const home = mkdtempSync(join(dir, "home-outbox-"));
    const root = repo("repo-outbox", REMOTE);
    const state = join(home, ".cache", "lanework", "checkpoint");
    const run = (session: string, text: string, api: string) =>
      runWorker({
        home,
        root,
        transcript: turn(home, session, text),
        payload: { session_id: session, hook_event_name: "Stop" },
        api,
      });

    // Nothing listens here: take a free port, then close it.
    const port = await serve(0);
    await stop();
    const api = `http://127.0.0.1:${port}`;

    const down = await run("session-a", "SAVED WHILE DOWN", api);
    assert.equal(down.status, 0);
    const pending = readdirSync(state).filter((n) => n.startsWith("pending-"));
    assert.equal(pending.length, 1, down.log);
    const mode = statSync(join(state, pending[0] as string)).mode & 0o777;
    assert.equal(mode, 0o600);
    assert.ok(existsSync(join(state, "failure.json")), "Settings can show it");
    assert.equal(posts.length, 0);

    // The same session's newer turn replaces the saved one (newest wins).
    await run("session-a", "NEWER WHILE DOWN", api);
    assert.equal(
      readdirSync(state).filter((n) => n.startsWith("pending-")).length,
      1,
    );

    await serve(port);
    try {
      // Another session's turn goes first; the saved one rides after it.
      const up = await run("session-b", "SENT WHEN UP", api);
      assert.equal(up.status, 0, up.log);
      assert.equal(
        readdirSync(state).filter((n) => n.startsWith("pending-")).length,
        0,
      );
      await run("session-c", "A LATER TURN", api);
    } finally {
      await stop();
    }
    const sent = posts.map((p) => p.summary);
    assert.equal(sent.filter((s) => s.includes("NEWER WHILE DOWN")).length, 1);
    assert.equal(sent.filter((s) => s.includes("SAVED WHILE DOWN")).length, 0);
    assert.equal(sent.filter((s) => s.includes("SENT WHEN UP")).length, 1);
    assert.ok(posts.every((p) => p.path.endsWith("/items/FE-01/checkpoints")));
  });
});

// ── BE-70: the bound card's own board ───────────────────────────────────────

describe("the bound card's own board (BE-70)", () => {
  const write = (id: string, board: string, card: string) =>
    use(id, "mcp__lanework__checkpoint", { board_id: board, card });

  test("the write's board_id is bound with its card; a typed id has none", () => {
    const bound = digest(
      jsonl([user("go"), write("w1", "b2", "BE-38"), result("w1", "{}")]),
      "/repo",
    );
    assert.equal(bound.taskId, "BE-38");
    assert.equal(bound.boardId, "b2");

    const typed = digest(jsonl([user("Work on BE-59."), say("ok")]), "/repo");
    assert.equal(typed.taskId, "BE-59");
    assert.equal(typed.boardId, null);

    const refused = digest(
      jsonl([
        user("go"),
        write("w1", "b1", "BE-01"),
        result("w1", "{}"),
        write("w2", "b2", "BE-02"),
        result("w2", "card BE-02 not found on this board", true),
      ]),
      "/repo",
    );
    assert.equal(refused.boardId, "b1");

    const minted = digest(
      jsonl([
        user("x"),
        use("c1", "mcp__lanework__create_review", { board_id: "b3" }),
        result("c1", '{"taskId": "FE-09"}'),
      ]),
      "/repo",
    );
    assert.deepEqual([minted.taskId, minted.boardId], ["FE-09", "b3"]);

    const unsafe = digest(
      jsonl([user("go"), write("w1", "../x", "BE-01"), result("w1", "{}")]),
      "/repo",
    );
    assert.equal(unsafe.boardId, null);
  });

  /** A repo with one commit, so a checkpoint on its own board has a head. */
  function committed(name: string): string {
    const root = repo(name, REMOTE);
    const run = (...args: string[]) =>
      execFileSync("git", args, { cwd: root, stdio: "ignore" });
    run("add", "a.txt");
    run(
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@example.com",
      "commit",
      "-qm",
      "one",
    );
    return root;
  }

  /** Two local boards with a card each: this repo's, and another repo's. */
  function twoBoards(home: string) {
    const store = openLocalStore({ path: join(home, ".lanew", "data.sqlite") });
    const mine = store.createProject({
      name: "acme/widgets",
      repo: "git@example.com:acme/widgets",
    });
    const other = store.createProject({
      name: "acme/gadgets",
      repo: "git@example.com:acme/gadgets",
    });
    const card = store.createWorkItem(mine.id, {
      title: "Q",
      categoryKey: "frontend",
    }).taskId as string;
    const otherCard = store.createWorkItem(other.id, {
      title: "Q",
      categoryKey: "frontend",
    }).taskId as string;
    store.close();
    assert.equal(card, otherCard, "the same task id on both boards");
    return { mine: mine.id, other: other.id, card };
  }

  function checkpointsOn(home: string, project: string, card: string) {
    const store = openLocalStore({ path: join(home, ".lanew", "data.sqlite") });
    try {
      return store.listCheckpoints(card, { project }).checkpoints;
    } finally {
      store.close();
    }
  }

  test("a write on another board's card lands there, text only (V1, V4)", async () => {
    const home = mkdtempSync(join(dir, "home-other-board-"));
    const root = committed("repo-other-board");
    const { mine, other, card } = twoBoards(home);
    const transcript = join(home, "t.jsonl");
    writeFileSync(
      transcript,
      jsonl([
        user("go"),
        write("w1", other, card),
        result("w1", '{"id":"c0"}'),
        say("DONE ON THE OTHER BOARD"),
      ]),
    );
    const { status, log } = await runWorker({
      home,
      root,
      transcript,
      payload: { session_id: "s-other", hook_event_name: "Stop" },
      api: "http://127.0.0.1:9",
    });
    assert.equal(status, 0);
    const there = checkpointsOn(home, other, card);
    assert.equal(there.length, 1, log);
    assert.match(there[0]?.summary ?? "", /DONE ON THE OTHER BOARD/);
    assert.equal(there[0]?.git?.head ?? null, null, "no git part (D2)");
    assert.equal(there[0]?.git?.wipRef ?? null, null, "no WIP snapshot (D2)");
    assert.equal(checkpointsOn(home, mine, card).length, 0, "mine untouched");
  });

  test("a typed task id still posts to the repo's board, git included (V2, V4)", async () => {
    const home = mkdtempSync(join(dir, "home-typed-"));
    const root = committed("repo-typed");
    const { mine, other, card } = twoBoards(home);
    const transcript = join(home, "t.jsonl");
    writeFileSync(transcript, jsonl([user(`Work on ${card}.`), say("TYPED")]));
    const { status, log } = await runWorker({
      home,
      root,
      transcript,
      payload: { session_id: "s-typed", hook_event_name: "Stop" },
      api: "http://127.0.0.1:9",
    });
    assert.equal(status, 0);
    const here = checkpointsOn(home, mine, card);
    assert.equal(here.length, 1, log);
    assert.ok(here[0]?.git?.head, "this repo's board keeps the git part");
    assert.equal(checkpointsOn(home, other, card).length, 0);
  });

  test("the compaction marker names the bound card's board, not the repo's", async () => {
    const home = mkdtempSync(join(dir, "home-compact-board-"));
    const root = committed("repo-compact-board");
    const { other, card } = twoBoards(home);
    const state = join(home, ".cache", "lanework", "checkpoint");
    mkdirSync(state, { recursive: true });
    const marker = markerFile(state, "s-compact");
    writeFileSync(marker, JSON.stringify({ at: Date.now() }));
    const transcript = join(home, "t.jsonl");
    writeFileSync(
      transcript,
      jsonl([user("go"), write("w1", other, card), result("w1", "{}")]),
    );
    const { status, log } = await runWorker({
      home,
      root,
      transcript,
      payload: {
        session_id: "s-compact",
        hook_event_name: "PreCompact",
        trigger: "manual",
      },
      api: "http://127.0.0.1:9",
    });
    assert.equal(status, 0);
    const noted = JSON.parse(readFileSync(marker, "utf8")) as {
      board?: { id: string; name?: string };
    };
    assert.equal(noted.board?.id, other, log);
    assert.equal(noted.board?.name, "acme/gadgets");
  });

  describe("on the cloud", () => {
    const posts: { path: string; head: string | null }[] = [];
    let server: Server | null = null;

    function serve(port: number): Promise<number> {
      const created = createServer((req, res) => {
        let text = "";
        req.on("data", (chunk) => {
          text += chunk;
        });
        req.on("end", () => {
          res.setHeader("content-type", "application/json");
          if (req.method === "GET") {
            // This repo's board is b1.
            res.end(JSON.stringify({ boards: [{ workspaceId: "b1" }] }));
            return;
          }
          const body = JSON.parse(text) as { git?: { head?: string | null } };
          posts.push({ path: req.url ?? "", head: body.git?.head ?? null });
          res.end("{}");
        });
      });
      server = created;
      return new Promise((resolve) =>
        created.listen(port, "127.0.0.1", () =>
          resolve((created.address() as AddressInfo).port),
        ),
      );
    }
    const stop = () =>
      new Promise<void>((resolve) =>
        server ? server.close(() => resolve()) : resolve(),
      );

    test("another board's card posts there, and a saved one is resent there (V1, V3)", async () => {
      const home = mkdtempSync(join(dir, "home-cloud-board-"));
      const root = committed("repo-cloud-board");
      const state = join(home, ".cache", "lanework", "checkpoint");
      const run = (session: string, lines: Line[], api: string) => {
        const transcript = join(home, `${session}.jsonl`);
        writeFileSync(transcript, jsonl(lines));
        return runWorker({
          home,
          root,
          transcript,
          payload: { session_id: session, hook_event_name: "Stop" },
          api,
        });
      };
      const onOther = [
        user("go"),
        write("w1", "b2", "BE-38"),
        result("w1", "{}"),
        say("ON B2"),
      ];

      const port = await serve(0);
      await stop();
      const api = `http://127.0.0.1:${port}`;

      // Down: kept, with the board it was meant for.
      const down = await run("s-cloud-a", onOther, api);
      assert.equal(down.status, 0);
      const pending = readdirSync(state).filter((n) =>
        n.startsWith("pending-"),
      );
      assert.equal(pending.length, 1, down.log);
      const saved = JSON.parse(
        readFileSync(join(state, pending[0] as string), "utf8"),
      ) as { boardId?: string };
      assert.equal(saved.boardId, "b2");

      await serve(port);
      try {
        // A typed-id turn lands on this repo's board; the saved one rides
        // after it, to b2.
        const up = await run(
          "s-cloud-b",
          [user("Work on BE-01."), say("TYPED")],
          api,
        );
        assert.equal(up.status, 0, up.log);
      } finally {
        await stop();
      }
      const mine = posts.filter((p) => p.path.includes("/boards/b1/"));
      const other = posts.filter((p) => p.path.includes("/boards/b2/"));
      assert.equal(mine.length, 1);
      assert.ok(mine[0]?.path.endsWith("/items/BE-01/checkpoints"));
      assert.ok(mine[0]?.head, "this repo's board keeps the git part");
      assert.equal(other.length, 1);
      assert.ok(other[0]?.path.endsWith("/items/BE-38/checkpoints"));
      assert.equal(other[0]?.head, null, "no git part on another board (D2)");
    });

    test("a card bound on a local board since moved to the cloud posts to the cloud copy", async () => {
      const home = mkdtempSync(join(dir, "home-moved-board-"));
      const root = committed("repo-moved-board");
      const store = openLocalStore({
        path: join(home, ".lanew", "data.sqlite"),
      });
      const moved = store.createProject({
        name: "acme/gizmos",
        repo: "git@example.com:acme/gizmos",
      });
      store.updateProject(moved.id, { cloudId: "b9" });
      store.close();
      const transcript = join(home, "t.jsonl");
      writeFileSync(
        transcript,
        jsonl([
          user("go"),
          write("w1", moved.id, "BE-40"),
          result("w1", "{}"),
          say("BOUND BEFORE THE MOVE"),
        ]),
      );
      const port = await serve(0);
      try {
        const { status, log } = await runWorker({
          home,
          root,
          transcript,
          payload: { session_id: "s-moved", hook_event_name: "Stop" },
          api: `http://127.0.0.1:${port}`,
        });
        assert.equal(status, 0, log);
      } finally {
        await stop();
      }
      const toCloud = posts.filter((p) => p.path.includes("/boards/b9/"));
      assert.equal(toCloud.length, 1);
      assert.ok(toCloud[0]?.path.endsWith("/items/BE-40/checkpoints"));
      assert.equal(
        posts.filter((p) => p.path.includes(`/boards/${moved.id}/`)).length,
        0,
        "never the old local id",
      );
    });
  });
});
