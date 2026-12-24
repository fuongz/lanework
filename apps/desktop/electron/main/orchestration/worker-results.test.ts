// Run with `bun test ./electron/main/orchestration/worker-results.test.ts`.
//
// BE-64 through the run engine: a worker's stated status, the check of its
// diff, the cap on returned rounds, and the background jobs it left. Real git
// in temp repos; the CLIs are stand-ins, and no model is called.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, test } from "node:test";
import {
  allModels,
  type ConversationEvent,
  type EngineState,
} from "../../../shared/conversation";
import {
  type ControlCall,
  type OrchestrationRun,
  type OrchestrationTask,
  parseControlInput,
  type WorkerDiff,
} from "../../../shared/orchestration";
import type { AskBrief, BriefCall } from "./brief-check";
import { updateTurn } from "./prompts";
import {
  type OrchestrationEngines,
  Orchestrator,
  type RuntimeDeps,
  runReport,
} from "./runtime";

const roots: string[] = [];
after(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

const git = (cwd: string, ...args: string[]) =>
  execFileSync(
    "git",
    [
      "-c",
      "user.name=T",
      "-c",
      "user.email=t@example.com",
      "-c",
      "commit.gpgsign=false",
      ...args,
    ],
    { cwd, stdio: "pipe" },
  ).toString();

function put(root: string, path: string, text: string): void {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
}

const MODEL = allModels().find(
  (model) => model.agent === "claude" && !model.legacy,
)?.id as string;

const NONE = { missing: [], extra: [], unclear: [] };
const LINES = Array.from({ length: 40 }, (_, at) => `line ${at}`).join("\n");

const taskOf = (over: Partial<OrchestrationTask> = {}): OrchestrationTask => ({
  id: "t1",
  title: "Export",
  agent: "claude",
  model: MODEL,
  effort: "medium",
  tier: null,
  prompt: "Add an Export button and a CSV header row.",
  files: ["."],
  dependsOn: [],
  status: "queued",
  accepted: false,
  adoptedNote: null,
  limited: false,
  resumeAt: null,
  result: "",
  error: null,
  needsInput: null,
  conversation: null,
  branch: null,
  createdAt: 1,
  updatedAt: 1,
  ...over,
});

const runOf = (
  tasks: OrchestrationTask[],
  over: Partial<OrchestrationRun> = {},
): OrchestrationRun => ({
  id: "r1",
  project: "p",
  lead: "lead",
  leadAgent: "claude",
  status: "paused",
  reason: null,
  maxWorkers: 1,
  choices: [],
  jev: false,
  autoResume: false,
  teamLead: null,
  tasks,
  createdAt: 1,
  updatedAt: 1,
  ...over,
});

async function until(what: string, ready: () => boolean): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (!ready()) {
    if (Date.now() > deadline) throw new Error(`Timed out: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

/** A run of one task whose worker is this spec, its lead always in a turn. */
async function drive({
  task = {},
  run = {},
  deps = {},
}: {
  task?: Partial<OrchestrationTask>;
  run?: Partial<OrchestrationRun>;
  deps?: Partial<RuntimeDeps>;
} = {}) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "lanework-results-")));
  roots.push(base);
  const root = join(base, "repo");
  mkdirSync(root);
  git(root, "init", "-q", "-b", "main");
  put(root, "a.txt", "a\n");
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "init");
  const dataDir = join(base, "data");
  put(
    dataDir,
    "runs/r1.json",
    JSON.stringify({
      version: 1,
      run: runOf([taskOf(task)], run),
      folder: root,
      tasks: {},
      receipts: {},
    }),
  );
  /** Each turn a worker was started or sent, as text. */
  const turns: string[] = [];
  const kept: boolean[] = [];
  let released = 0;
  let tree = "";
  let runs: Orchestrator;
  const running = { state: "running" } as EngineState;
  const state = (value: "running" | "idle") =>
    runs.onEvent(
      {
        type: "state",
        project: "p",
        conversation: "worker",
        engine: { state: value },
      } as unknown as ConversationEvent,
      tree,
    );
  const begin = (folder: string, out: unknown) => {
    tree = folder;
    turns.push(JSON.stringify(out));
    return running;
  };
  const engines = {
    state: async () => running,
    start: async (_p: string, _c: string, folder: string, out: unknown) =>
      begin(folder, out),
    send: async (_p: string, to: string, folder: string, out: unknown) =>
      to === "lead" ? running : begin(folder, out),
    stop: async () => {},
    close: async () => {},
    release: async () => {
      released++;
    },
    alive: () => [],
    settingsOf: () => null,
    keep: (_p: string, _c: string, on: boolean) => kept.push(on),
  } as unknown as OrchestrationEngines;
  const make = () =>
    new Orchestrator({
      engines: () => engines,
      folderOf: async () => root,
      dataDir,
      broadcast: () => {},
      cliPath: "lanework-control",
      endpoint: () => null,
      controlSecretFile: join(dataDir, "secret.key"),
      ...deps,
    });
  runs = make();
  await runs.resume("p", "r1");
  let calls = 0;
  const now = async () =>
    (await runs.run("p", "r1"))?.tasks[0] as OrchestrationTask;
  let latest = await now();
  const see = async (
    what: string,
    ready: (t: OrchestrationTask) => boolean,
  ) => {
    const deadline = Date.now() + 10_000;
    for (;;) {
      latest = await now();
      if (ready(latest)) return latest;
      if (Date.now() > deadline)
        throw new Error(`Timed out: ${what} (${JSON.stringify(latest)})`);
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  };
  return {
    turns,
    kept,
    released: () => released,
    now,
    see,
    state,
    runs: () => runs,
    /** The app quit and came back: the run is read from disk again. */
    restart: async () => {
      await until("the run is saved", () =>
        readFileSync(join(dataDir, "runs/r1.json"), "utf8").includes('"t1"'),
      );
      runs = make();
      await runs.resume("p", "r1");
    },
    control: async (action: string, input: object) =>
      (await runs.control(
        "r1",
        parseControlInput(action, { taskId: "t1", ...input }) as ControlCall,
        `req-${++calls}`,
      )) as {
        task: OrchestrationTask;
        askedUser?: string;
        diff?: WorkerDiff;
      },
    /** Wait for turn `count` to start, write `files`, and end it. */
    turn: async (
      count: number,
      report: string,
      files: Record<string, string> = {},
    ) => {
      await until(`turn ${count}`, () => turns.length === count);
      for (const [path, text] of Object.entries(files)) put(tree, path, text);
      runs.onResult({
        project: "p",
        conversation: "worker",
        folder: tree,
        text: report,
        error: false,
      });
      state("running");
      state("idle");
    },
  };
}

const completed = (task: OrchestrationTask) => task.status === "completed";

describe("what a worker says of its task", () => {
  test("is kept on the task and told to the lead", async () => {
    const run = await drive();
    await run.turn(1, "Status: done_with_concerns\nThe header is guessed.");
    const task = await run.see("settled", completed);
    assert.equal(task.reportStatus, "done_with_concerns");
    assert.match(
      updateTurn(runOf([task]), ["t1"], "cli"),
      /completed; its worker says done, with concerns/,
    );
  });

  test("a report without a status is not stated, never done", async () => {
    const run = await drive();
    await run.turn(1, "Everything is finished and passes.");
    const task = await run.see("settled", completed);
    assert.equal(task.reportStatus, "not_stated");
    assert.match(
      updateTurn(runOf([task]), ["t1"], "cli"),
      /did not state a status: do not take it as done/,
    );
    const report = runReport(runOf([task]));
    assert.deepEqual([report.done, report.needsYou], [[], ["t1"]]);
  });

  test("needs_context blocks the task, and answering it is not a returned round", async () => {
    const run = await drive();
    await run.turn(1, "Status: needs_context\nWhich separator?");
    const task = await run.see("blocked", (t) => t.status === "blocked");
    assert.equal(task.reportStatus, "needs_context");
    await assert.rejects(run.control("review", {}), /Only a completed task/);
    await run.control("message", { text: "A semicolon." });
    await run.turn(2, "Status: done");
    assert.equal((await run.see("settled", completed)).returns ?? 0, 0);
  });
});

describe("the check against the brief", () => {
  const asks = (answer: (call: BriefCall) => Promise<unknown>) => {
    const calls: BriefCall[] = [];
    const askBrief: AskBrief = async (call) => {
      calls.push(call);
      return { value: await answer(call), costUSD: 0.01 };
    };
    return { calls, askBrief };
  };

  test("flags a worker that skipped a part and claims done", async () => {
    const { calls, askBrief } = asks(async () => ({
      ...NONE,
      missing: [{ quote: "a CSV header row", what: "No header row" }],
    }));
    const run = await drive({ run: { briefCheck: true }, deps: { askBrief } });
    await run.turn(1, "Status: done\nSECRET-REPORT-WORDS", {
      "b.txt": LINES,
    });
    const task = await run.see(
      "checked",
      (t) => t.briefCheck?.state === "gaps",
    );
    assert.equal(task.reportStatus, "done");
    assert.match(
      updateTurn(runOf([task]), ["t1"], "cli"),
      /Missing: No header row/,
    );
    // It reads the diff and the brief, never the worker's report.
    assert.match(calls[0]?.prompt ?? "", /line 39/);
    assert.doesNotMatch(calls[0]?.prompt ?? "", /SECRET-REPORT-WORDS/);
    // The lead may still take it.
    assert.equal((await run.control("review", {})).task.accepted, true);
  });

  test("does not run when the run did not ask for it, or the diff is small", async () => {
    const { calls, askBrief } = asks(async () => NONE);
    const off = await drive({ deps: { askBrief } });
    await off.turn(1, "Status: done", { "b.txt": LINES });
    assert.equal(
      (await off.see("settled", completed)).briefCheck ?? null,
      null,
    );
    const small = await drive({
      run: { briefCheck: true },
      deps: { askBrief },
    });
    await small.turn(1, "Status: done", { "b.txt": "b\n" });
    const task = await small.see(
      "skipped",
      (t) => t.briefCheck?.state === "skipped",
    );
    assert.match(task.briefCheck?.note ?? "", /small diff/);
    assert.equal(calls.length, 0);
  });

  test("review waits for it, and a late answer is dropped once it is sent back", async () => {
    let answer: (value: unknown) => void = () => {};
    const { calls, askBrief } = asks(
      () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    );
    const run = await drive({ run: { briefCheck: true }, deps: { askBrief } });
    await run.turn(1, "Status: done", { "b.txt": LINES });
    await run.see("checking", (t) => t.briefCheck?.state === "checking");
    await assert.rejects(run.control("review", {}), /still being checked/);
    await run.control("message", { text: "Add the header." });
    assert.equal(calls[0]?.signal.aborted, true);
    answer({ ...NONE, extra: [{ file: "b.txt", what: "Late" }] });
    await until("turn 2", () => run.turns.length === 2);
    assert.equal((await run.now()).briefCheck ?? null, null);
  });
});

describe("get with diff", () => {
  test("answers a stopped worker's changes, new files too", async () => {
    const run = await drive();
    await until("turn 1", () => run.turns.length === 1);
    await assert.rejects(run.control("get", { diff: true }), /is running/);
    await run.turn(1, "Status: done", { "a.txt": "b\n", "new.txt": "new\n" });
    await run.see("settled", completed);
    const { diff } = await run.control("get", { diff: true });
    assert.deepEqual(diff?.files.map((file) => file.path).sort(), [
      "a.txt",
      "new.txt",
    ]);
    assert.match(diff?.text ?? "", /^\+new$/m);
  });

  test("lists a secret file and leaves its text out", async () => {
    const run = await drive();
    await run.turn(1, "Status: done", { ".env": "TOKEN=hunter2\n" });
    await run.see("settled", completed);
    const { diff } = await run.control("get", { diff: true });
    assert.equal(diff?.files[0]?.path, ".env");
    assert.equal(diff?.partial, true);
    assert.doesNotMatch(diff?.text ?? "", /hunter2/);
  });
});

describe("the cap on returned rounds", () => {
  /** Send finished work back three times; the worker reports each time. */
  async function threeRounds() {
    const run = await drive();
    for (let round = 1; round <= 3; round++) {
      await run.turn(round, "Status: done");
      await run.see(`round ${round}`, completed);
      const sent = await run.control("message", { text: `Again ${round}` });
      assert.equal(sent.askedUser, undefined);
    }
    await run.turn(4, "Status: done");
    assert.equal((await run.see("round 4", completed)).returns, 3);
    return run;
  }

  test("the fourth return asks the user and starts nothing", async () => {
    const run = await threeRounds();
    const sent = await run.control("message", { text: "Again 4" });
    assert.match(sent.askedUser ?? "", /asks the user/);
    assert.equal(sent.task.status, "completed");
    assert.equal(sent.task.returnAsk?.text, "Again 4");
    assert.equal(run.turns.length, 4);
    await assert.rejects(
      run.control("message", { text: "Again 5" }),
      /already waits for the user/,
    );
  });

  test("the user's OK sends the held text once, and the next one asks again", async () => {
    const run = await threeRounds();
    await run.control("message", { text: "Again 4" });
    await run.runs().approveReturn("p", "r1", "t1");
    await run.runs().approveReturn("p", "r1", "t1");
    await run.turn(5, "Status: done");
    assert.match(run.turns[4] ?? "", /Again 4/);
    const task = await run.see("round 5", completed);
    assert.equal(task.returns, 4);
    assert.equal(task.returnAsk ?? null, null);
    const next = await run.control("message", { text: "Again 5" });
    assert.ok(next.askedUser);
    assert.equal(run.turns.length, 5);
  });

  test("the lead may still accept the work it asked about", async () => {
    const run = await threeRounds();
    await run.control("message", { text: "Again 4" });
    const { task } = await run.control("review", {});
    assert.equal(task.accepted, true);
    assert.equal(task.returnAsk ?? null, null);
  });

  test("the count and the ask survive a restart", async () => {
    const run = await threeRounds();
    await run.control("message", { text: "Again 4" });
    await run.restart();
    const task = await run.now();
    assert.equal(task.returns, 3);
    assert.equal(task.returnAsk?.text, "Again 4");
    await run.runs().approveReturn("p", "r1", "t1");
    await until("turn 5", () => run.turns.length === 5);
  });

  test("a turn that failed is not a returned round", async () => {
    const run = await drive();
    await until("turn 1", () => run.turns.length === 1);
    const failed = run.turn(1, "");
    await failed;
    await run.see("settled", completed);
    // Its next turn dies on an error before it reports.
    await run.control("message", { text: "Again" });
    await until("turn 2", () => run.turns.length === 2);
    run.state("running");
    run.runs().onEvent(
      {
        type: "state",
        project: "p",
        conversation: "worker",
        engine: { state: "error", message: "It died" },
      } as unknown as ConversationEvent,
      run.runs().workerFolder("p", (await run.now()).conversation ?? "") ?? "",
    );
    const task = await run.see("failed", (t) => t.status === "failed");
    assert.equal(task.returns, 1);
    await run.control("message", { text: "Go on" });
    assert.equal((await run.now()).returns, 1);
  });
});

describe("a worker that leaves background jobs running", () => {
  const jobs = (count: number, maxMs: number) => {
    const left = { count };
    return {
      left,
      deps: {
        backgroundRunning: async () => left.count,
        jobsWait: { maxMs, everyMs: 20 },
      } satisfies Partial<RuntimeDeps>,
    };
  };

  test("stays running until they end, its process kept", async () => {
    const { left, deps } = jobs(2, 60_000);
    const run = await drive({ deps });
    await run.turn(1, "Status: done");
    const waiting = await run.see("waiting", (t) => t.backgroundJobs === 2);
    assert.equal(waiting.status, "running");
    assert.deepEqual(run.kept, [true]);
    left.count = 0;
    const task = await run.see("settled", completed);
    assert.equal(task.backgroundJobs ?? null, null);
    assert.deepEqual(run.kept.at(-1), false);
  });

  test("takes the report of the turn the CLI starts when one ends", async () => {
    const { left, deps } = jobs(1, 60_000);
    const run = await drive({ deps });
    await run.turn(1, "Status: done_with_concerns\nThe build still runs.");
    await run.see("waiting", (t) => t.backgroundJobs === 1);
    left.count = 0;
    await run.turn(1, "Status: done\nThe build passed.");
    const task = await run.see("settled", completed);
    assert.equal(task.reportStatus, "done");
    assert.match(task.result, /build passed/);
  });

  test("settles at the limit and says they still run", async () => {
    const { deps } = jobs(1, 100);
    const run = await drive({ deps });
    await run.turn(1, "Status: done");
    const task = await run.see("settled", completed);
    assert.equal(task.backgroundJobs, 1);
    assert.match(
      updateTurn(runOf([task]), ["t1"], "cli"),
      /1 background job it started is still running/,
    );
  });

  test("cancelling it ends its process, and so its jobs", async () => {
    const { deps } = jobs(1, 60_000);
    const run = await drive({ deps });
    await run.turn(1, "Status: done");
    await run.see("waiting", (t) => t.backgroundJobs === 1);
    const { task } = await run.control("cancel", {});
    assert.equal(task.status, "cancelled");
    assert.equal(run.released(), 1);
  });
});
