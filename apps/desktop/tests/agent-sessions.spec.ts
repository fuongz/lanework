// The agent conversations the rail's Agents group lists, and the resume line a
// tab types for one (FE-23) — driven directly under Node against a fake home.
import { execFileSync, spawn } from "node:child_process";
import {
  appendFile,
  chmod,
  mkdir,
  mkdtemp,
  open,
  readdir,
  readFile,
  realpath,
  rm,
  stat,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  type ElectronApplication,
  expect,
  type Page,
  test,
} from "@playwright/test";
import type { MachineRecord } from "../electron/main/auth/store";
import { writeFolders } from "../electron/main/projects/store";
import { pullIntoStore } from "../electron/main/sessions";
import { watchAgentActivity } from "../electron/main/terminal/agent-activity";
import { agentBindings } from "../electron/main/terminal/agent-binding";
import {
  factsRequest,
  readAgentFacts,
  readAgentUsage,
} from "../electron/main/terminal/agent-facts";
import {
  AGENT_FILES_READ_MAX,
  agentFileMarks,
  agentFilesRequest,
  patchedFiles,
  readAgentFiles,
  scanTranscript,
} from "../electron/main/terminal/agent-files";
import {
  cleanAgentName,
  importLegacyMarksOnce,
  nameSession,
  pinSession,
} from "../electron/main/terminal/agent-marks";
import {
  claudeProjectDir,
  claudeSubagentWorking,
  claudeWorking,
  codexStarts,
  codexWorking,
  laneworkCard,
  lastActivity,
  lastCardIn,
} from "../electron/main/terminal/agent-sessions";
import {
  backgroundRequest,
  readBackgroundTasks,
  readBackgroundTasksWithPids,
  readTaskOutput,
  runningBackgroundCount,
  stopBackgroundTask,
  taskOutputRequest,
} from "../electron/main/terminal/background-tasks";
import {
  readCodexGoals,
  readCodexQuota,
  readCodexUsage,
} from "../electron/main/terminal/codex-usage";
import { cardPrompt, createSessions } from "../electron/main/terminal/sessions";
import {
  readSubagentTranscript,
  subagentRequest,
} from "../electron/main/terminal/subagent-transcript";
import { openSessionStore } from "../electron/session-store";
import type { DesktopNotificationsApi } from "../shared/notifications";
import {
  AGENT_FACTS_READ_MAX,
  type AgentSession,
  BACKGROUND_OUTPUT_MAX,
  type ClaudeUsage,
  type DesktopTerminalApi,
  isAgentSessionId,
  isCardRef,
  type SubagentTranscript,
  type TerminalAgent,
  type TerminalHostMessage,
  type TerminalSession,
} from "../shared/terminal";
import {
  CLAUDE_BG_ID,
  CLAUDE_BG_OLD_ID,
  CLAUDE_EDITS_ID,
  CLAUDE_ID,
  CLAUDE_TOOLS_ID,
  CODEX_EDITS_ID,
  CODEX_EDITS_SPAWNED_ID,
  CODEX_GUARDIAN_ID,
  CODEX_ID,
  CODEX_SPAWNED_ID,
  claudeRowName,
  codexRateLimits,
  codexTokenCount,
  resumeClaudeInTerminal,
  seedAgentFacts,
  seedAgentHome,
  seedBackgroundTasks,
  seedClaudeEdits,
  seedCodexEdits,
  seedCodexGoals,
  seedForkSubagent,
  seedSubagents,
  showSessions,
  tick,
} from "./agent-fixtures";
import {
  launchEnv,
  removeProfile,
  seedCredential,
  startStubPlane,
} from "./auth-fixtures";
import { electron } from "./electron";

async function tempDir(prefix: string): Promise<string> {
  return realpath(await mkdtemp(join(tmpdir(), prefix)));
}

/**
 * What a Pull of `folder` puts on a project's rail (FE-112): its
 * conversations read from the fake `home` into a throwaway store, on this
 * thread, then listed the way the rail lists the store.
 *
 * NOTE: The rail lists Lanework's own store since FE-112, and a Pull is how
 * a CLI's conversation gets there; this took `listAgentSessions`' place.
 */
async function pulledRail(
  home: string,
  folder: string,
  agents: TerminalAgent[] = ["claude", "codex"],
): Promise<AgentSession[]> {
  const store = openSessionStore({ path: ":memory:" });
  try {
    await pullIntoStore(store, {
      project: "ws",
      folder,
      agents,
      home,
      inline: true,
    });
    return store.listRail("ws");
  } finally {
    store.close();
  }
}

test("a Pull lists this folder's Claude and Codex conversations by their titles, and nothing else", async () => {
  const home = await tempDir("lanew-agent-home-");
  const folder = join(await tempDir("lanew-agent-"), "my_repo");
  await seedAgentHome(home, folder);

  const listed = await pulledRail(home, folder);
  expect(
    listed
      .map(({ id, agent, title }) => ({ id, agent, title }))
      .sort((a, b) => a.agent.localeCompare(b.agent)),
  ).toEqual([
    { id: CLAUDE_ID, agent: "claude", title: "Flaky login test" },
    { id: CODEX_ID, agent: "codex", title: "Settings page cleanup" },
  ]);
  // No history at all is an empty list, not an error.
  expect(await pulledRail(await tempDir("lanew-empty-"), folder)).toEqual([]);
});

test("an agent tab resumes a conversation by its id — and never types anything else as one", async () => {
  const typed: string[] = [];
  const sessions = createSessions({
    shell: { file: "/bin/sh", args: [] },
    agentCommand: (agent) => `printf 'ran-%s-%s-%s\\n' ${agent}`,
  });
  const run = async (kind: "claude" | "codex", resume: unknown) => {
    const session = sessions.spawn({
      project: "ws",
      cwd: await tempDir("lanew-term-"),
      cols: 80,
      rows: 24,
      kind,
      resume,
    });
    const messages: TerminalHostMessage[] = [];
    sessions.attach(
      { send: (message) => messages.push(message) },
      session.id,
      80,
      24,
    );
    const text = () =>
      messages
        .map((m) => (m.t === "snapshot" || m.t === "data" ? m.data : ""))
        .join("");
    await expect.poll(text).toMatch(/ran-\w+-/);
    typed.push(text());
    return session;
  };
  try {
    const claude = await run("claude", CLAUDE_ID);
    expect(claude.resume).toBe(CLAUDE_ID);
    expect(typed[0]).toContain(`ran-claude---resume-${CLAUDE_ID}`);

    const codex = await run("codex", CODEX_ID);
    expect(codex.resume).toBe(CODEX_ID);
    expect(typed[1]).toContain(`ran-codex-resume-${CODEX_ID}`);

    // Not a UUID: a NEW conversation, under an id chosen here — never the
    // one sent — so the rail can tie the tab to its transcript.
    const hostile = await run("claude", "x; echo pwned");
    expect(isAgentSessionId(hostile.resume)).toBe(true);
    expect(typed[2]).toContain(`ran-claude---session-id-${hostile.resume}`);
    expect(typed[2]).not.toContain("pwned");

    // Codex takes no id for a new conversation: nothing appended.
    const fresh = await run("codex", undefined);
    expect(fresh.resume).toBeNull();
    expect(typed[3]).toMatch(/ran-codex--\s/);
  } finally {
    sessions.killAll();
  }
});

test("FE-34: an agent handed a card is briefed by the host's own prompt, as one word — and only for a card shaped right", async () => {
  // Every argument the CLI receives on its own line, so a prompt the shell
  // split into words — or ran a piece of — shows up as more than one.
  const sessions = createSessions({
    shell: { file: "/bin/sh", args: [] },
    agentCommand: (agent) => `printf 'arg[%s]\\n' ${agent}`,
    // An exited tab still holds its place, and this test opens eleven.
    limit: 20,
  });
  const board = "604f96ba-e76f-4503-b183-9aeff29f1004";
  const run = async (
    kind: "claude" | "codex",
    card: unknown,
    resume?: unknown,
  ) => {
    const session = sessions.spawn({
      project: "ws",
      cwd: await tempDir("lanew-term-"),
      // Wide, so a long prompt is never wrapped into the screen's next row.
      cols: 1000,
      rows: 24,
      kind,
      resume,
      card,
    });
    const messages: TerminalHostMessage[] = [];
    sessions.attach(
      { send: (message) => messages.push(message) },
      session.id,
      1000,
      24,
    );
    const text = () =>
      messages
        .map((m) => (m.t === "snapshot" || m.t === "data" ? m.data : ""))
        .join("");
    await expect.poll(text).toMatch(/\[Process exited/);
    const args = [...text().matchAll(/arg\[([^\]]*)\]/g)].map((m) => m[1]);
    return { session, args };
  };
  try {
    const claude = await run("claude", {
      boardId: board,
      card: "FE-34",
      mode: "work",
    });
    expect(claude.session.card).toBe("FE-34");
    expect(claude.args).toEqual([
      "claude",
      "--session-id",
      claude.session.resume,
      cardPrompt("work", board, "FE-34"),
    ]);
    expect(claude.args[3]).toContain(`card FE-34 on board ${board}`);
    // A card with streams makes the agent the lead (BE-19): it runs the
    // card's dispatch, one sub-agent per stream, and checkpoints per wave.
    expect(claude.args[3]).toMatch(
      /If the card has streams, you are the lead: run its dispatch wave by wave, one sub-agent per stream in its own worktree/,
    );
    expect(claude.args[3]).toContain("checkpoint once per wave");

    // Codex takes the prompt alone; a uuid names a card with no task id.
    const uuidCard = "0bbfb085-821a-4233-8faf-fef325e501bb";
    const codex = await run("codex", {
      boardId: board,
      card: uuidCard,
      mode: "review",
    });
    expect(codex.session.card).toBe(uuidCard);
    expect(codex.args).toEqual([
      "codex",
      cardPrompt("review", board, uuidCard),
    ]);
    expect(codex.args[1]).toMatch(/^Review lanework card .* with me first/);
    expect(codex.args[1]).toContain(
      "If the card has streams, you are the lead",
    );

    // Anything else is no card at all: a plain new conversation, nothing
    // typed after the CLI's own arguments.
    for (const hostile of [
      { boardId: board, card: "FE-1; rm -rf ~", mode: "work" },
      { boardId: board, card: "$(id)", mode: "work" },
      { boardId: board, card: "FE-1\nid", mode: "work" },
      { boardId: board, card: "fe-34", mode: "work" },
      { boardId: "x'; id; '", card: "FE-34", mode: "work" },
      { boardId: board, card: "FE-34", mode: "anything" },
      { card: "FE-34", mode: "work" },
      "FE-34",
    ]) {
      const refused = await run("claude", hostile);
      expect(refused.session.card).toBeNull();
      expect(refused.args).toEqual([
        "claude",
        "--session-id",
        refused.session.resume,
      ]);
    }

    // A resumed conversation has its own history: the card is ignored.
    const resumed = await run(
      "claude",
      { boardId: board, card: "FE-34", mode: "work" },
      CLAUDE_ID,
    );
    expect(resumed.session.card).toBeNull();
    expect(resumed.args).toEqual(["claude", "--resume", CLAUDE_ID]);
  } finally {
    sessions.killAll();
  }
});

test("FE-34: a card ref is a task id or a uuid, and nothing a shell reads as syntax", () => {
  for (const good of ["FE-34", "INF-1", "PD-02", "ABCDEF-12345"])
    expect(isCardRef(good), good).toBe(true);
  expect(isCardRef("0bbfb085-821a-4233-8faf-fef325e501bb")).toBe(true);
  for (const bad of [
    "fe-34",
    "FE-34 ",
    "FE-34\n",
    "FE-1; id",
    "$(id)",
    "`id`",
    "FE-34'",
    "ABCDEFG-1",
    "FE-123456",
    "",
    42,
    null,
  ])
    expect(isCardRef(bad), String(bad)).toBe(false);
});

test("a name and a pin are Lanework's own, and a pinned conversation outlives the listing's limit", async () => {
  const home = await tempDir("lanew-agent-home-");
  const folder = join(await tempDir("lanew-agent-"), "repo");
  // 25 conversations: more than the 20 the rail is given.
  const dir = join(home, ".claude", "projects", claudeProjectDir(folder));
  await mkdir(dir, { recursive: true });
  const ids = Array.from(
    { length: 25 },
    (_, index) =>
      `${String(index).padStart(8, "0")}-2222-4333-8444-555555555555`,
  );
  for (const [index, id] of ids.entries()) {
    const file = join(dir, `${id}.jsonl`);
    await writeFile(
      file,
      `${JSON.stringify({ type: "user", cwd: folder, message: { role: "user", content: `Task ${index}` } })}\n`,
    );
    // Oldest first: ids[0] is the oldest conversation.
    const at = new Date(Date.UTC(2026, 0, 1, 0, index));
    await utimes(file, at, at);
  }
  const oldest = `claude:${ids[0]}`;
  // The marks live in Lanework's store beside what a Pull read (FE-112),
  // never in the CLI's files.
  const store = openSessionStore({ path: ":memory:" });
  const pull = () =>
    pullIntoStore(store, {
      project: "ws",
      folder,
      agents: ["claude"],
      home,
      inline: true,
    });
  try {
    await pull();
    expect(store.listRail("ws")).toHaveLength(20);
    expect(store.listRail("ws").some((entry) => entry.id === ids[0])).toBe(
      false,
    );

    expect(nameSession(store, oldest, "  Login rewrite  ")).toBe(true);
    expect(pinSession(store, oldest, true)).toBe(true);
    const listed = store.listRail("ws");
    // Pinned, so kept past the limit — and shown by its Lanework name.
    expect(listed).toHaveLength(21);
    expect(listed.find((entry) => entry.id === ids[0])).toMatchObject({
      title: "Login rewrite",
      cliTitle: "Task 0",
      pinnedAt: expect.any(Number),
    });

    // What the CLI writes next is read in on the next Pull, and leaves the
    // marks as they are.
    await appendFile(
      join(dir, `${ids[0]}.jsonl`),
      `${JSON.stringify({ type: "ai-title", aiTitle: "Rewrite the login" })}\n`,
    );
    await pull();
    expect(
      store.listRail("ws").find((entry) => entry.id === ids[0]),
    ).toMatchObject({
      title: "Login rewrite",
      cliTitle: "Rewrite the login",
      pinnedAt: expect.any(Number),
    });

    // Emptied, the name goes back to the CLI's; unpinned, the limit holds
    // again.
    nameSession(store, oldest, "");
    pinSession(store, oldest, false);
    expect(store.getSession(oldest)).toMatchObject({
      name: null,
      pinnedAt: null,
    });
    expect(store.listRail("ws")).toHaveLength(20);
    // A conversation the store does not have takes no mark.
    expect(
      nameSession(store, "claude:99999999-2222-4333-8444-555555555555", "x"),
    ).toBe(false);

    // A legacy marks file that is not there carries nothing over.
    expect(importLegacyMarksOnce(store, join(home, "nope.json"))).toBeNull();
  } finally {
    store.close();
  }

  // A name is one line, and short.
  expect(cleanAgentName("  Login rewrite  ")).toBe("Login rewrite");
  expect(() => cleanAgentName("two\nlines")).toThrow("one line");
  expect(() => cleanAgentName("x".repeat(121))).toThrow("at most 120");
});

test("working is a turn left open — not a transcript being written", async () => {
  const user = { type: "user", message: { content: "Do it" } };
  const toolResult = {
    type: "user",
    message: { content: [{ type: "tool_result" }] },
  };
  const thinking = { type: "assistant", message: { stop_reason: null } };
  const toolCall = { type: "assistant", message: { stop_reason: "tool_use" } };
  const answered = { type: "assistant", message: { stop_reason: "end_turn" } };
  const closed = { type: "system", subtype: "turn_duration" };
  const bookkeeping = [
    { type: "mode" },
    { type: "permission-mode" },
    { type: "cost-state" },
    { type: "last-prompt" },
    { type: "ai-title", aiTitle: "x" },
  ];
  expect(claudeWorking([])).toBe(false);
  expect(claudeWorking([user])).toBe(true);
  expect(claudeWorking([user, thinking])).toBe(true);
  expect(claudeWorking([user, toolCall, toolResult])).toBe(true);
  // Answered but not yet closed is still the turn.
  expect(claudeWorking([user, answered])).toBe(true);
  expect(claudeWorking([user, answered, closed])).toBe(false);
  // ⚠️ Opening a conversation writes these — none of them is work.
  expect(claudeWorking([user, answered, closed, ...bookkeeping])).toBe(false);
  expect(
    claudeWorking([
      user,
      { type: "user", message: { content: "[Request interrupted by user]" } },
    ]),
  ).toBe(false);
  // A local slash command after a closed turn is not a new one.
  expect(
    claudeWorking([
      user,
      answered,
      closed,
      {
        type: "user",
        message: { content: "<command-name>/model</command-name>" },
      },
      {
        type: "user",
        message: {
          content: "<local-command-stdout>Set model</local-command-stdout>",
        },
      },
      { type: "system", subtype: "informational" },
    ]),
  ).toBe(false);

  const event = (type: string) => ({ type: "event_msg", payload: { type } });
  expect(codexWorking([])).toBe(false);
  expect(codexWorking([event("task_started"), event("token_count")])).toBe(
    true,
  );
  expect(codexWorking([event("task_started"), event("task_complete")])).toBe(
    false,
  );
  expect(codexWorking([event("task_started"), event("turn_aborted")])).toBe(
    false,
  );
});

test("a conversation's time is when it last moved — not when it was last opened", () => {
  const at = (iso: string) => `2026-09-26T${iso}.000Z`;
  const claude = [
    { type: "user", timestamp: at("01:00:00"), message: { content: "Fix it" } },
    {
      type: "assistant",
      timestamp: at("01:00:05"),
      message: { stop_reason: "end_turn" },
    },
    { type: "system", subtype: "turn_duration", timestamp: at("01:00:06") },
    // A resume, hours later: bookkeeping, a local command, an attachment.
    { type: "mode" },
    { type: "last-prompt" },
    { type: "attachment", timestamp: at("05:00:00") },
    {
      type: "user",
      timestamp: at("05:00:01"),
      message: { content: "<command-name>/model</command-name>" },
    },
  ];
  expect(lastActivity(claude, "claude")).toBe(at("01:00:06"));
  expect(lastActivity([{ type: "mode" }], "claude")).toBeNull();

  const codex = [
    {
      type: "event_msg",
      timestamp: at("02:00:00"),
      payload: { type: "task_complete" },
    },
    { type: "turn_context", timestamp: at("06:00:00"), payload: {} },
    { type: "token_usage_record", timestamp: at("06:00:01") },
  ];
  expect(lastActivity(codex, "codex")).toBe(at("02:00:00"));
});

test("the watcher reports a turn opening and closing — this folder's only", async () => {
  const home = await tempDir("lanew-agent-home-");
  const folder = join(await tempDir("lanew-agent-"), "my_repo");
  await seedAgentHome(home, folder);
  const seen: string[] = [];
  const stop = watchAgentActivity(home, folder, (agent, id, working) =>
    seen.push(`${agent}:${id}:${working}`),
  );
  const claude = join(
    home,
    ".claude",
    "projects",
    claudeProjectDir(folder),
    `${CLAUDE_ID}.jsonl`,
  );
  const day = join(home, ".codex", "sessions", "2026", "09", "26");
  const codex = join(day, `rollout-2026-09-26T07-04-45-${CODEX_ID}.jsonl`);
  const line = (value: unknown) => `${JSON.stringify(value)}\n`;
  try {
    // Another folder's rollout, named like one and working: never reported.
    await writeFile(
      join(
        day,
        "rollout-2026-09-26T09-00-00-01a0db07-52f1-7020-abe9-111111111111.jsonl",
      ),
      line({
        type: "session_meta",
        payload: { id: "01a0db07-52f1-7020-abe9-111111111111", cwd: "/tmp" },
      }) + line({ type: "event_msg", payload: { type: "task_started" } }),
    );
    // ⚠️ Written AGAIN until it is seen: the OS watcher takes a moment to
    // start reporting, and a turn keeps writing anyway.
    await expect(async () => {
      await appendFile(
        claude,
        line({ type: "user", message: { content: "Go" } }),
      );
      await appendFile(
        codex,
        line({ type: "event_msg", payload: { type: "task_started" } }),
      );
      await expect
        .poll(() => [...new Set(seen)].sort(), { timeout: 1_500 })
        .toEqual([`claude:${CLAUDE_ID}:true`, `codex:${CODEX_ID}:true`]);
    }).toPass({ timeout: 15_000 });

    await appendFile(
      claude,
      line({ type: "system", subtype: "turn_duration" }),
    );
    await appendFile(
      codex,
      line({ type: "event_msg", payload: { type: "task_complete" } }),
    );
    await expect
      .poll(() => seen.slice(-2).sort())
      .toEqual([`claude:${CLAUDE_ID}:false`, `codex:${CODEX_ID}:false`]);
    // Bookkeeping after the turn closed says nothing new.
    const before = seen.length;
    await appendFile(claude, line({ type: "cost-state" }));
    await new Promise((resolve) => setTimeout(resolve, 800));
    expect(seen.length).toBe(before);
    expect(seen.some((key) => key.includes("111111111111"))).toBe(false);
  } finally {
    stop();
  }
});

test("a conversation lists the agents it spawned under it — and Codex's own helpers nowhere (FE-33)", async () => {
  const home = await tempDir("lanew-agent-home-");
  const folder = join(await tempDir("lanew-agent-"), "my_repo");
  await seedAgentHome(home, folder);
  await seedSubagents(home, folder);

  const listed = await pulledRail(home, folder);
  // The guardian is no conversation, and no spawned one is a row of its own.
  expect(listed.map(({ agent, id }) => `${agent}:${id}`).sort()).toEqual([
    `claude:${CLAUDE_ID}`,
    `codex:${CODEX_ID}`,
  ]);
  const claude = listed.find((entry) => entry.agent === "claude");
  expect(
    claude?.subagents.map(({ id, title, type, working }) => ({
      id,
      title,
      type,
      working,
    })),
  ).toEqual([
    { id: "going", title: "Count the tests", type: null, working: true },
    {
      id: "handback",
      title: "Find specs",
      type: "general-purpose",
      working: false,
    },
    { id: "done", title: "Map the rail code", type: "Explore", working: false },
  ]);
  const codex = listed.find((entry) => entry.agent === "codex");
  expect(
    codex?.subagents.map(({ id, title, type, working }) => ({
      id,
      title,
      type,
      working,
    })),
  ).toEqual([
    {
      id: CODEX_SPAWNED_ID,
      title: "Gibbs: social card",
      type: null,
      working: true,
    },
  ]);
  // A thread Codex started is no new tab's conversation either.
  expect(
    (await codexStarts(home, folder)).map((start) => start.id),
  ).not.toContain(CODEX_SPAWNED_ID);
  expect(
    (await codexStarts(home, folder)).map((start) => start.id),
  ).not.toContain(CODEX_GUARDIAN_ID);

  expect(
    claudeSubagentWorking([
      { type: "user", isSidechain: true, message: { content: "Go" } },
      { type: "attachment" },
    ]),
  ).toBe(true);
  expect(
    claudeSubagentWorking([
      { type: "user", isSidechain: true, message: { content: "Go" } },
      { type: "user", message: { content: "[Request interrupted by user]" } },
    ]),
  ).toBe(false);
});

test("the watcher reports a sub-agent's writes as its conversation's sub-agent — never a guardian's (FE-33)", async () => {
  const home = await tempDir("lanew-agent-home-");
  const folder = join(await tempDir("lanew-agent-"), "my_repo");
  await seedAgentHome(home, folder);
  await seedSubagents(home, folder);
  const seen: string[] = [];
  const stop = watchAgentActivity(
    home,
    folder,
    (agent, id, working, _card, subagent) =>
      seen.push(`${agent}:${id}:${subagent}:${working}`),
  );
  const claude = join(
    home,
    ".claude",
    "projects",
    claudeProjectDir(folder),
    CLAUDE_ID,
    "subagents",
    "agent-done.jsonl",
  );
  const day = join(home, ".codex", "sessions", "2026", "09", "26");
  const spawned = join(
    day,
    `rollout-2026-09-26T07-10-00-${CODEX_SPAWNED_ID}.jsonl`,
  );
  const guardian = join(
    day,
    `rollout-2026-09-26T07-20-00-${CODEX_GUARDIAN_ID}.jsonl`,
  );
  const line = (value: unknown) => `${JSON.stringify(value)}\n`;
  /**
   * The two written here, each by its latest word.
   *
   * ⚠️ Only theirs: the seeding just before the watch started may be
   * reported late (macOS replays recent writes), which is true of the other
   * sub-agents and no failure. And the LATEST: a sub-agent's every settled
   * write is news (FE-35/D11), so the last two said need not be one of each.
   */
  const written = [
    `claude:${CLAUDE_ID}:done`,
    `codex:${CODEX_ID}:${CODEX_SPAWNED_ID}`,
  ];
  const latest = () =>
    [
      ...new Map(
        seen
          .map((key) => [key.slice(0, key.lastIndexOf(":")), key] as const)
          .filter(([who]) => written.includes(who)),
      ).values(),
    ].sort();
  try {
    // ⚠️ Written AGAIN until it is seen, as the watcher spec above does.
    await expect(async () => {
      await appendFile(
        claude,
        line({ type: "user", isSidechain: true, message: { content: "More" } }),
      );
      await appendFile(
        spawned,
        line({ type: "event_msg", payload: { type: "task_started" } }),
      );
      await appendFile(
        guardian,
        line({ type: "event_msg", payload: { type: "task_started" } }),
      );
      await expect
        .poll(latest, { timeout: 1_500 })
        .toEqual([
          `claude:${CLAUDE_ID}:done:true`,
          `codex:${CODEX_ID}:${CODEX_SPAWNED_ID}:true`,
        ]);
    }).toPass({ timeout: 15_000 });

    await appendFile(
      claude,
      line({
        type: "assistant",
        isSidechain: true,
        message: { stop_reason: "end_turn", content: [] },
      }),
    );
    await appendFile(
      spawned,
      line({ type: "event_msg", payload: { type: "task_complete" } }),
    );
    await expect
      .poll(latest)
      .toEqual([
        `claude:${CLAUDE_ID}:done:false`,
        `codex:${CODEX_ID}:${CODEX_SPAWNED_ID}:false`,
      ]);
    expect(seen.some((key) => key.includes(CODEX_GUARDIAN_ID))).toBe(false);
    // The conversations themselves were not written: no news of them.
    expect(seen.some((key) => key.includes(":null:"))).toBe(false);
  } finally {
    stop();
  }
});

test("FE-35: a sub-agent reads as its prompt, its tool calls and its report — a fork's own directive, a handback's report, a Codex thread's calls", async () => {
  const home = await tempDir("lanew-agent-home-");
  const folder = join(await tempDir("lanew-agent-"), "my_repo");
  await seedAgentHome(home, folder);
  await seedSubagents(home, folder);
  await seedForkSubagent(home, folder);
  const claude = (sub: string) =>
    readSubagentTranscript(home, folder, {
      agent: "claude",
      conversation: CLAUDE_ID,
      sub,
    });
  const callsOf = (read: SubagentTranscript) =>
    read.turns
      .flatMap((turn) => (turn.role === "assistant" ? turn.blocks : []))
      .flatMap((block) => (block.type === "tools" ? block.calls : []));
  const brief = (read: SubagentTranscript) =>
    callsOf(read).map(({ tool, summary, error }) => ({ tool, summary, error }));
  /** The words of its turns, in order: what it was told, then what it said. */
  const words = (read: SubagentTranscript) =>
    read.turns.flatMap((turn) =>
      turn.role === "user"
        ? [`> ${turn.text}`]
        : turn.role === "assistant"
          ? turn.blocks.flatMap((block) =>
              block.type === "text" ? [block.text] : [],
            )
          : [],
    );

  // Answered with `end_turn`: its last words are the report; a failed call
  // is flagged, with what it answered, as in any chat.
  const done = await claude("done");
  expect(done).toMatchObject({
    title: "Map the rail code",
    type: "Explore",
    model: "claude-haiku-4-5-20251001",
    startedAt: "2026-09-26T07:00:00.000Z",
    endedAt: "2026-09-26T07:01:08.000Z",
    working: false,
    prompt: "Map the rail",
    report: "The rail is **mapped**.",
    truncated: false,
  });
  expect(brief(done)).toEqual([
    { tool: "Grep", summary: '"subagents" src', error: false },
    { tool: "Read", summary: "src/nav.tsx:410-470", error: true },
  ]);
  expect(JSON.parse(callsOf(done)[1]?.input ?? "")).toMatchObject({
    offset: 410,
    limit: 61,
  });
  expect(callsOf(done)[1]?.output).toContain("File does not exist");
  expect(words(done)[0]).toBe("> Map the rail");
  expect(words(done).at(-1)).toBe("The rail is **mapped**.");

  // Handed back: the handback is the report, never a step; what the CLI
  // reminded it of is no prompt.
  const handback = await claude("handback");
  expect(handback).toMatchObject({
    title: "Find specs",
    type: "general-purpose",
    working: false,
    prompt: "Find the specs",
    report: "Two specs: `terminal` and `agents`.",
  });
  expect(brief(handback)).toEqual([
    { tool: "Glob", summary: '"tests/*.spec.ts"', error: false },
  ]);
  expect(words(handback)).toContain("Two specs: `terminal` and `agents`.");

  // Still going: no report yet, and no meta to name it by but its prompt.
  const going = await claude("going");
  expect(going).toMatchObject({
    title: "Count the tests",
    type: null,
    working: true,
    report: null,
  });
  expect(callsOf(going).map((call) => call.tool)).toEqual(["Bash"]);

  // A fork: its prompt is its OWN directive — not the parent's history it
  // was handed, nor the rules wrapped around it — and the parent's call
  // that spawned it is none of its steps.
  const fork = await claude("fork");
  expect(fork).toMatchObject({
    title: "Fork: which model",
    type: "fork",
    model: "claude-opus-5-5",
    startedAt: "2026-09-26T07:30:01.000Z",
    working: false,
    prompt: "Say which model you are",
    report: "Opus 5.5.",
  });
  expect(callsOf(fork)).toEqual([]);
  expect(words(fork)).toEqual(["> Say which model you are", "Opus 5.5."]);

  // A Codex thread: its function and `exec` calls, the one whose script
  // failed flagged; its task as its spawner sent it.
  const codex = () =>
    readSubagentTranscript(home, folder, {
      agent: "codex",
      conversation: CODEX_ID,
      sub: CODEX_SPAWNED_ID,
    });
  const thread = await codex();
  expect(thread).toMatchObject({
    title: "Gibbs: social card",
    model: "gpt-5.6-sol",
    working: true,
    prompt: "Draw the social card",
    report: null,
  });
  expect(brief(thread)).toEqual([
    { tool: "exec_command", summary: "ls public", error: false },
    { tool: "exec", summary: "sips -g pixelWidth card.png", error: true },
  ]);
  await appendFile(
    join(
      home,
      ".codex",
      "sessions",
      "2026",
      "09",
      "26",
      `rollout-2026-09-26T07-10-00-${CODEX_SPAWNED_ID}.jsonl`,
    ),
    `${JSON.stringify({
      type: "event_msg",
      payload: { type: "task_complete", last_agent_message: "Card drawn." },
    })}\n`,
  );
  const drawn = await codex();
  expect(drawn).toMatchObject({ working: false, report: "Card drawn." });
  expect(words(drawn).at(-1)).toBe("Card drawn.");
});

test("FE-35: a sub-agent is read by ids alone — a path, `..` or any other shape is refused, and nothing outside the CLI's folder is read", async () => {
  const home = await tempDir("lanew-agent-home-");
  const folder = join(await tempDir("lanew-agent-"), "my_repo");
  await seedAgentHome(home, folder);
  await seedSubagents(home, folder);
  // A transcript-shaped file OUTSIDE the agent home, worth stealing.
  const outside = await tempDir("lanew-outside-");
  const secret = join(outside, "agent-secret.jsonl");
  await writeFile(
    secret,
    `${JSON.stringify({ type: "user", message: { content: "TOP SECRET" } })}\n`,
  );

  expect(subagentRequest(["ws-alpha", "claude", CLAUDE_ID, "done"])).toEqual({
    project: "ws-alpha",
    agent: "claude",
    conversation: CLAUDE_ID,
    sub: "done",
  });
  expect(
    subagentRequest(["ws-alpha", "codex", CODEX_ID, CODEX_SPAWNED_ID]).sub,
  ).toBe(CODEX_SPAWNED_ID);
  const refused: unknown[][] = [
    ["ws-alpha", "claude", CLAUDE_ID, "../../../../outside/agent-secret"],
    ["ws-alpha", "claude", CLAUDE_ID, secret],
    ["ws-alpha", "claude", CLAUDE_ID, "done.jsonl"],
    ["ws-alpha", "claude", CLAUDE_ID, ".."],
    ["ws-alpha", "claude", CLAUDE_ID, "a/b"],
    ["ws-alpha", "claude", CLAUDE_ID, "a\\b"],
    ["ws-alpha", "claude", CLAUDE_ID, ""],
    ["ws-alpha", "claude", CLAUDE_ID, 7],
    ["ws-alpha", "claude", `${CLAUDE_ID}/..`, "done"],
    ["ws-alpha", "claude", "../projects", "done"],
    ["ws-alpha", "claude", outside, "done"],
    // A Codex thread is a UUID, never a Claude-shaped name.
    ["ws-alpha", "codex", CODEX_ID, "done"],
    ["ws-alpha", "shell", CLAUDE_ID, "done"],
    ["", "claude", CLAUDE_ID, "done"],
    ["ws-alpha", "claude", CLAUDE_ID],
    ["ws-alpha", "claude", CLAUDE_ID, "done", "extra"],
  ];
  for (const args of refused)
    expect(() => subagentRequest(args), JSON.stringify(args)).toThrow(
      /required/,
    );
  // The reader checks them again, whoever calls it.
  for (const sub of ["../../../../outside/agent-secret", secret, "a/b"])
    await expect(
      readSubagentTranscript(home, folder, {
        agent: "claude",
        conversation: CLAUDE_ID,
        sub,
      }),
    ).rejects.toThrow(/valid sub-agent/);

  // Well shaped, but not this conversation's in this folder: refused too —
  // no such Claude file; Codex's other folder's rollout, its guardian, and
  // a thread named under the wrong conversation.
  const notOurs = /not one of this conversation's/;
  await expect(
    readSubagentTranscript(home, folder, {
      agent: "claude",
      conversation: CLAUDE_ID,
      sub: "secret",
    }),
  ).rejects.toThrow(notOurs);
  for (const [conversation, sub] of [
    [CODEX_ID, "01a0db07-52f1-7020-abe9-000000000000"],
    [CODEX_ID, CODEX_GUARDIAN_ID],
    [CLAUDE_ID, CODEX_SPAWNED_ID],
  ] as const)
    await expect(
      readSubagentTranscript(home, folder, {
        agent: "codex",
        conversation,
        sub,
      }),
    ).rejects.toThrow(notOurs);
});

const factsLine = (value: unknown) => `${JSON.stringify(value)}\n`;

/** A Claude answer with its usage, as the CLI writes one line of it. */
function answer(id: string, cacheRead: number, output = 100) {
  return {
    type: "assistant",
    message: {
      id,
      model: "claude-opus-5-5",
      stop_reason: "end_turn",
      usage: {
        input_tokens: 1,
        cache_read_input_tokens: cacheRead,
        cache_creation_input_tokens: 0,
        output_tokens: output,
      },
      content: [],
    },
  };
}

test("FE-38: a Claude conversation's numbers are its newest cost-state's — and the answers since are added, once each", async () => {
  const home = await tempDir("lanew-agent-home-");
  const folder = join(await tempDir("lanew-agent-"), "my_repo");
  await seedAgentHome(home, folder);
  await seedAgentFacts(home, folder);
  const file = join(
    home,
    ".claude",
    "projects",
    claudeProjectDir(folder),
    `${CLAUDE_ID}.jsonl`,
  );

  // The newer of two `cost-state`s and two recaps; the cut `cost-state`
  // after them, and the sub-agent's answer, count for nothing.
  expect(await readAgentFacts(home, folder, "claude", CLAUDE_ID)).toEqual({
    agent: "claude",
    model: "claude-opus-5-5",
    effort: null,
    costUSD: 0.7312,
    stale: false,
    tokens: { input: 141_000, output: 4020, cached: 130_000 },
    // Since 990de511 (BE-26). No answer here splits its cache write into
    // 5m and 1h, so there is no TTL to read.
    cacheTtl: null,
    // `cached` and `fresh` split it since fed8568 (the context popover).
    context: { tokens: 142_320, window: null, cached: 140_000, fresh: 2320 },
    lines: { added: 120, removed: 8 },
    duration: { wall: 252_000, api: 90_000, tools: 30_000 },
    recap: {
      text: "Fixed the flaky login test; the retry is next.",
      at: "2026-09-26T08:00:00.000Z",
    },
    partial: false,
  });

  // A turn after Claude last saved: its answer — two lines, one id — joins
  // the tokens once, is the context now, and the saved totals are stale.
  await appendFile(
    file,
    factsLine({ type: "user", message: { content: "And the retry?" } }) +
      factsLine(answer("msg_third", 150_000, 300)) +
      factsLine(answer("msg_third", 150_000, 300)),
  );
  const after = await readAgentFacts(home, folder, "claude", CLAUDE_ID);
  expect(after.stale).toBe(true);
  expect(after.costUSD).toBe(0.7312);
  expect(after.tokens).toEqual({
    input: 141_000 + 150_001,
    output: 4020 + 300,
    cached: 130_000 + 150_000,
  });
  expect(after.context).toEqual({
    tokens: 150_001,
    window: null,
    cached: 150_000,
    fresh: 1,
  });

  // Saved again: the new totals, nothing added on top.
  await appendFile(
    file,
    factsLine({
      type: "cost-state",
      totalCostUSD: 0.91,
      modelUsage: { "claude-opus-5-5": { inputTokens: 300_000 } },
    }),
  );
  const saved = await readAgentFacts(home, folder, "claude", CLAUDE_ID);
  expect(saved.stale).toBe(false);
  expect(saved.costUSD).toBe(0.91);
  expect(saved.tokens).toEqual({ input: 300_000, output: 0, cached: 0 });
  // Nothing saved for these: not known, never a 0.
  expect(saved.lines).toBeNull();
  expect(saved.duration).toBeNull();

  // Recap off, never saved — a conversation running now: what its answers
  // say, read to its start; no cost, no recap.
  const fresh = "44444444-2222-4333-8444-555555555555";
  await writeFile(
    join(
      home,
      ".claude",
      "projects",
      claudeProjectDir(folder),
      `${fresh}.jsonl`,
    ),
    factsLine({ type: "user", cwd: folder, message: { content: "Go" } }) +
      factsLine(answer("msg_a", 1000, 10)) +
      factsLine(answer("msg_b", 2000, 20)),
  );
  expect(await readAgentFacts(home, folder, "claude", fresh)).toMatchObject({
    costUSD: null,
    stale: false,
    tokens: { input: 3002, output: 30, cached: 3000 },
    context: { tokens: 2001, window: null },
    recap: null,
    partial: false,
  });
});

test("FE-38: a cost-state is found behind the last 64 KB — and past 4 MB the read stops, with what it found", async () => {
  const home = await tempDir("lanew-agent-home-");
  const folder = join(await tempDir("lanew-agent-"), "my_repo");
  const dir = join(home, ".claude", "projects", claudeProjectDir(folder));
  await mkdir(dir, { recursive: true });
  const head =
    factsLine({ type: "user", cwd: folder, message: { content: "Go" } }) +
    factsLine({ type: "cost-state", totalCostUSD: 1.5 });
  // Bookkeeping Claude writes between turns, ~1 KB a line.
  const filler = (bytes: number) =>
    factsLine({
      type: "attachment",
      attachment: { text: "x".repeat(1000) },
    }).repeat(Math.ceil(bytes / 1040));

  const near = "55555555-2222-4333-8444-555555555555";
  await writeFile(
    join(dir, `${near}.jsonl`),
    head + filler(300 * 1024) + factsLine(answer("msg_end", 9000)),
  );
  const found = await readAgentFacts(home, folder, "claude", near);
  expect(found.costUSD).toBe(1.5);
  expect(found.context?.tokens).toBe(9001);
  expect(found.partial).toBe(false);

  // Past the cap the `cost-state` at its start is never reached: partial,
  // with the newest answer's context — and no cost or tokens it cannot
  // vouch for, rather than the whole file read.
  const far = "66666666-2222-4333-8444-555555555555";
  await writeFile(
    join(dir, `${far}.jsonl`),
    head +
      filler(AGENT_FACTS_READ_MAX + 512 * 1024) +
      factsLine(answer("msg_end", 9000)),
  );
  const capped = await readAgentFacts(home, folder, "claude", far);
  expect(capped).toMatchObject({
    model: "claude-opus-5-5",
    costUSD: null,
    tokens: null,
    context: { tokens: 9001, window: null },
    partial: true,
  });
});

test("FE-38: a Codex conversation's numbers are its newest token_count's — its context a share of the window only when Codex records one", async () => {
  const home = await tempDir("lanew-agent-home-");
  const folder = join(await tempDir("lanew-agent-"), "my_repo");
  await seedAgentHome(home, folder);
  await seedAgentFacts(home, folder);

  // The newest `token_count` says nothing (`info: null`): the one before.
  expect(await readAgentFacts(home, folder, "codex", CODEX_ID)).toEqual({
    agent: "codex",
    model: "gpt-6.1-sol",
    effort: "low",
    costUSD: null,
    stale: false,
    tokens: { input: 1_753_176, output: 17_326, cached: 1_665_152 },
    context: { tokens: 88_039, window: 258_400, cached: 87_040, fresh: 999 },
    lines: null,
    duration: null,
    recap: null,
    partial: false,
  });

  // No window recorded: a count, no share (FE-38/D2).
  await appendFile(
    join(
      home,
      ".codex",
      "sessions",
      "2026",
      "09",
      "26",
      `rollout-2026-09-26T07-04-45-${CODEX_ID}.jsonl`,
    ),
    factsLine({
      type: "event_msg",
      payload: {
        type: "token_count",
        info: {
          total_token_usage: { input_tokens: 1_900_000, output_tokens: 20_000 },
          last_token_usage: { input_tokens: 95_000 },
        },
      },
    }),
  );
  expect(
    (await readAgentFacts(home, folder, "codex", CODEX_ID)).context,
  ).toEqual({ tokens: 95_000, window: null });
});

test("FE-38: a conversation's numbers are read by ids alone — another shape, another folder's conversation or a sub-agent are refused", async () => {
  const home = await tempDir("lanew-agent-home-");
  const folder = join(await tempDir("lanew-agent-"), "my_repo");
  await seedAgentHome(home, folder);
  await seedSubagents(home, folder);
  const outside = await tempDir("lanew-outside-");

  expect(factsRequest(["ws-alpha", "claude", CLAUDE_ID])).toEqual({
    project: "ws-alpha",
    agent: "claude",
    id: CLAUDE_ID,
  });
  const refused: unknown[][] = [
    ["ws-alpha", "claude", "../../../../outside/secret"],
    ["ws-alpha", "claude", join(outside, "secret")],
    ["ws-alpha", "claude", `${CLAUDE_ID}.jsonl`],
    ["ws-alpha", "claude", `${CLAUDE_ID}/..`],
    ["ws-alpha", "claude", ""],
    ["ws-alpha", "claude", 7],
    ["ws-alpha", "shell", CLAUDE_ID],
    ["", "claude", CLAUDE_ID],
    ["ws-alpha", "claude"],
    ["ws-alpha", "claude", CLAUDE_ID, "extra"],
  ];
  for (const args of refused)
    expect(() => factsRequest(args), JSON.stringify(args)).toThrow(/required/);
  // The reader checks the id again, whoever calls it.
  await expect(
    readAgentFacts(home, folder, "claude", "../../../../outside/secret"),
  ).rejects.toThrow(/valid conversation/);

  // Well shaped, but not this folder's conversation: Claude's under a name
  // two folders share, Codex's other folder's rollout, its guardian, and a
  // thread a conversation spawned.
  const notOurs = /not one of this project's/;
  await expect(
    readAgentFacts(
      home,
      folder,
      "claude",
      "33333333-2222-4333-8444-555555555555",
    ),
  ).rejects.toThrow(notOurs);
  await expect(
    readAgentFacts(
      home,
      folder,
      "claude",
      "77777777-2222-4333-8444-555555555555",
    ),
  ).rejects.toThrow(notOurs);
  for (const id of [
    "01a0db07-52f1-7020-abe9-000000000000",
    CODEX_GUARDIAN_ID,
    CODEX_SPAWNED_ID,
  ])
    await expect(readAgentFacts(home, folder, "codex", id)).rejects.toThrow(
      notOurs,
    );
});

test("FE-38/D6: a project's usage totals each conversation written in the last 7 and 30 days — a Codex thread's spawns for their tokens only", async () => {
  const home = await tempDir("lanew-agent-home-");
  const folder = join(await tempDir("lanew-agent-"), "my_repo");
  await seedAgentHome(home, folder);
  await seedAgentFacts(home, folder);
  await seedSubagents(home, folder);
  const dir = join(home, ".claude", "projects", claudeProjectDir(folder));
  const day = 24 * 60 * 60;
  const now = Date.now() / 1000;
  // Written ten days ago: the 30 days' only. Forty: neither.
  for (const [id, age, cost] of [
    ["88888888-2222-4333-8444-555555555555", 10, 1.5],
    ["99999999-2222-4333-8444-555555555555", 40, 7],
  ] as const) {
    const file = join(dir, `${id}.jsonl`);
    await writeFile(
      file,
      factsLine({ type: "user", cwd: folder, message: { content: "Go" } }) +
        factsLine({
          type: "cost-state",
          totalCostUSD: cost,
          modelUsage: { m: { inputTokens: 1000, outputTokens: 10 } },
        }),
    );
    await utimes(file, now - age * day, now - age * day);
  }
  // The thread the Codex conversation spawned spent tokens of its own.
  await appendFile(
    join(
      home,
      ".codex",
      "sessions",
      "2026",
      "09",
      "26",
      `rollout-2026-09-26T07-10-00-${CODEX_SPAWNED_ID}.jsonl`,
    ),
    factsLine({
      type: "event_msg",
      payload: {
        type: "token_count",
        info: {
          total_token_usage: { input_tokens: 5000, output_tokens: 50 },
        },
      },
    }),
  );

  const usage = await readAgentUsage(home, folder);
  expect(usage.skipped).toBe(0);
  expect(usage.windows.map((window) => window.days)).toEqual([7, 30]);
  const [week, month] = usage.windows;
  // The seeded conversation; the empty one, the other folder's and the
  // badly named one count for nothing.
  expect(week?.claude).toEqual({
    conversations: 1,
    costUSD: 0.7312,
    input: 141_000,
    output: 4020,
  });
  expect(month?.claude.conversations).toBe(2);
  expect(month?.claude.costUSD).toBeCloseTo(2.2312, 6);
  expect(month?.claude.input).toBe(142_000);
  // Codex: one conversation; its spawned thread's tokens, never its
  // guardian's or another folder's.
  expect(week?.codex).toEqual({
    conversations: 1,
    costUSD: null,
    input: 1_753_176 + 5000,
    output: 17_326 + 50,
  });
  expect(month?.codex).toEqual(week?.codex);
});

test("the card an agent is on is its latest Lanework call that names one — this board's, from either CLI (FE-27)", async () => {
  const claudeCall = (name: string, input: unknown) => ({
    type: "assistant",
    message: {
      stop_reason: "tool_use",
      content: [
        { type: "text", text: "x" },
        { type: "tool_use", name, input },
      ],
    },
  });
  expect(
    laneworkCard(
      claudeCall("mcp__lanework__set_status", { board_id: "b1", card: "FE-3" }),
    ),
  ).toEqual({ boardId: "b1", card: "FE-3" });
  // However the server was added, and a uuid for the card.
  expect(
    laneworkCard(
      claudeCall("mcp__claude_ai_Lanework__get_review", {
        board_id: "b1",
        card: "0a5b9807-036e-4feb-9d2f-03d1e6bad977",
      }),
    ),
  ).toEqual({ boardId: "b1", card: "0a5b9807-036e-4feb-9d2f-03d1e6bad977" });
  // A call that names no card, another server, no board: none.
  expect(
    laneworkCard(
      claudeCall("mcp__lanework__board_summary", { board_id: "b1" }),
    ),
  ).toBeNull();
  expect(
    laneworkCard(
      claudeCall("mcp__linear__get_issue", { board_id: "b1", card: "X" }),
    ),
  ).toBeNull();
  expect(
    laneworkCard(claudeCall("mcp__lanework__get_review", { card: "FE-3" })),
  ).toBeNull();
  // Codex: an McpToolCall item, and the older function_call.
  expect(
    laneworkCard({
      type: "event_msg",
      payload: {
        type: "item_completed",
        item: {
          type: "McpToolCall",
          server: "lanework",
          tool: "toggle_item",
          arguments: { board_id: "b1", card: "BE-2", key: "V1" },
        },
      },
    }),
  ).toEqual({ boardId: "b1", card: "BE-2" });
  expect(
    laneworkCard({
      type: "response_item",
      payload: {
        type: "function_call",
        name: "mcp__lanework__get_review",
        arguments: JSON.stringify({ board_id: "b1", card: "BE-4" }),
      },
    }),
  ).toEqual({ boardId: "b1", card: "BE-4" });

  // In a file: the NEWEST wins, and a line still being written is not read.
  const dir = await tempDir("lanew-card-");
  const file = join(dir, "t.jsonl");
  const line = (value: unknown) => `${JSON.stringify(value)}\n`;
  await writeFile(
    file,
    line(
      claudeCall("mcp__lanework__get_review", { board_id: "b1", card: "FE-1" }),
    ) +
      line({ type: "user", message: { content: "more" } }) +
      line(
        claudeCall("mcp__lanework__set_status", {
          board_id: "b1",
          card: "FE-2",
        }),
      ) +
      line({ type: "user", message: { content: "and more" } }),
  );
  const size = (await import("node:fs/promises").then((fs) => fs.stat(file)))
    .size;
  const first = await lastCardIn(file, 0, size, true);
  expect(first).toEqual({ card: { boardId: "b1", card: "FE-2" }, end: size });
  // A half-written call is left for the next read, which starts at `end`.
  const half = JSON.stringify(
    claudeCall("mcp__lanework__set_status", { board_id: "b1", card: "FE-9" }),
  );
  await appendFile(file, half.slice(0, 40));
  const cut = await lastCardIn(file, first.end, size + 40, true);
  expect(cut).toEqual({ card: null, end: size });
  await appendFile(file, `${half.slice(40)}\n`);
  const whole = await lastCardIn(file, cut.end, size + half.length + 1, true);
  expect(whole.card).toEqual({ boardId: "b1", card: "FE-9" });
  // Nothing of Lanework in it: none.
  const plain = join(dir, "p.jsonl");
  await writeFile(plain, line({ type: "user", message: { content: "hi" } }));
  expect((await lastCardIn(plain, 0, 64, true)).card).toBeNull();
});

test("a listing and the watcher both say which card a working agent is on — and none once it is idle (FE-27)", async () => {
  const home = await tempDir("lanew-agent-home-");
  const folder = join(await tempDir("lanew-agent-"), "my_repo");
  await seedAgentHome(home, folder);
  const claude = join(
    home,
    ".claude",
    "projects",
    claudeProjectDir(folder),
    `${CLAUDE_ID}.jsonl`,
  );
  const line = (value: unknown) => `${JSON.stringify(value)}\n`;
  const call = (card: string) =>
    line({
      type: "assistant",
      message: {
        stop_reason: "tool_use",
        content: [
          {
            type: "tool_use",
            name: "mcp__lanework__get_review",
            input: { board_id: "b1", card },
          },
        ],
      },
    });
  const seen: string[] = [];
  const stop = watchAgentActivity(home, folder, (agent, _id, working, card) =>
    seen.push(`${agent}:${working}:${card?.card ?? "-"}`),
  );
  // Claude's own reports. The watcher tells of every agent of the folder, and
  // macOS can report the seeded Codex rollout, written just before the watch
  // began, after Claude's first news: that idle report is no news of Claude.
  const claudeSaid = () =>
    seen.filter((entry) => entry.startsWith("claude:")).at(-1);
  try {
    await expect(async () => {
      await appendFile(
        claude,
        line({ type: "user", message: { content: "Go" } }) + call("FE-1"),
      );
      await expect
        .poll(claudeSaid, { timeout: 1_500 })
        .toBe("claude:true:FE-1");
    }).toPass({ timeout: 15_000 });
    const listed = await pulledRail(home, folder);
    expect(listed.find((entry) => entry.agent === "claude")?.card).toEqual({
      boardId: "b1",
      card: "FE-1",
    });
    // Moving on to another card moves the mark (D5).
    await appendFile(claude, call("FE-2"));
    await expect.poll(claudeSaid).toBe("claude:true:FE-2");
    // Writes that name no card keep the one it is on.
    await appendFile(
      claude,
      line({ type: "user", message: { content: "ok" } }),
    );
    await new Promise((resolve) => setTimeout(resolve, 800));
    expect(claudeSaid()).toBe("claude:true:FE-2");
    await appendFile(
      claude,
      line({ type: "system", subtype: "turn_duration" }),
    );
    await expect.poll(claudeSaid).toBe("claude:false:-");
    expect(
      (await pulledRail(home, folder)).find((entry) => entry.agent === "claude")
        ?.card,
    ).toBeNull();
  } finally {
    stop();
  }
});

/** A running agent tab as the host lists it, for `agentBindings` (FE-31). */
function tab(
  fields: Partial<TerminalSession> & Pick<TerminalSession, "id" | "kind">,
): TerminalSession {
  return {
    project: "ws",
    shell: "zsh",
    cwd: null,
    pid: 4242,
    createdAt: Date.parse("2026-09-27T10:00:00Z"),
    exit: null,
    resume: null,
    card: null,
    ...fields,
  };
}

test("a Claude tab follows its CLI to the conversation it moved to — and keeps its own when it cannot tell", async () => {
  const home = await tempDir("lanew-bind-home-");
  const dir = join(home, ".claude", "sessions");
  await mkdir(dir, { recursive: true });
  const moved = "99999999-2222-4333-8444-555555555555";
  const running = tab({ id: "t1", kind: "claude", resume: CLAUDE_ID });
  const pidFile = (value: unknown) =>
    writeFile(join(dir, "4242.json"), JSON.stringify(value));

  // No pid file: nothing to go on, so nothing moves.
  expect(await agentBindings(home, "/repo", [running])).toEqual([]);

  // `/clear` or `/resume` inside the CLI: its pid file names the new one.
  await pidFile({
    pid: 4242,
    sessionId: moved,
    startedAt: running.createdAt + 3_000,
  });
  expect(await agentBindings(home, "/repo", [running])).toEqual([
    { id: "t1", resume: moved },
  ]);
  // Already on it: no news.
  expect(
    await agentBindings(home, "/repo", [{ ...running, resume: moved }]),
  ).toEqual([]);

  // Not a UUID, another pid's, or left by the pid's EARLIER owner: kept.
  for (const stale of [
    { pid: 4242, sessionId: "x; rm -rf ~", startedAt: running.createdAt },
    { pid: 1, sessionId: moved, startedAt: running.createdAt },
    { pid: 4242, sessionId: moved, startedAt: running.createdAt - 60_000 },
  ]) {
    await pidFile(stale);
    expect(await agentBindings(home, "/repo", [running])).toEqual([]);
  }
  await writeFile(join(dir, "4242.json"), "{ not json");
  expect(await agentBindings(home, "/repo", [running])).toEqual([]);
  // An exited tab is a transcript, not an agent.
  await pidFile({ pid: 4242, sessionId: moved, startedAt: running.createdAt });
  expect(
    await agentBindings(home, "/repo", [
      { ...running, exit: { code: 1, signal: null } },
    ]),
  ).toEqual([]);
});

test("two new Codex tabs each take their own rollout, never one another's", async () => {
  const home = await tempDir("lanew-bind-home-");
  const folder = "/repo";
  const day = join(home, ".codex", "sessions", "2026", "09", "27");
  await mkdir(day, { recursive: true });
  const at = (iso: string) => Date.parse(iso);
  const rollout = (id: string, cwd: string, timestamp: string) =>
    writeFile(
      join(day, `rollout-2026-09-27T17-00-00-${id}.jsonl`),
      `${JSON.stringify({ type: "session_meta", payload: { id, cwd, timestamp } })}\n`,
    );
  const first = "01a0e24c-c571-79b0-8805-000000000001";
  const second = "01a0e24c-c571-79b0-8805-000000000002";
  const older = "01a0e24c-c571-79b0-8805-000000000003";
  const elsewhere = "01a0e24c-c571-79b0-8805-000000000004";
  const resumed = "01a0e24c-c571-79b0-8805-000000000005";
  // Each CLI starts a few seconds after its tab; the rollout is written later.
  await rollout(first, folder, "2026-09-27T10:00:03Z");
  await rollout(second, folder, "2026-09-27T10:05:04Z");
  // Before either tab: some earlier Codex, not theirs.
  await rollout(older, folder, "2026-09-27T09:00:00Z");
  // Another folder's, however close in time.
  await rollout(elsewhere, "/other", "2026-09-27T10:00:01Z");
  // Already another tab's.
  await rollout(resumed, folder, "2026-09-27T10:05:01Z");

  const tabs = [
    tab({ id: "a", kind: "codex", createdAt: at("2026-09-27T10:00:00Z") }),
    tab({ id: "b", kind: "codex", createdAt: at("2026-09-27T10:05:00Z") }),
    tab({ id: "c", kind: "codex", resume: resumed, pid: 7 }),
  ];
  expect(
    (await agentBindings(home, folder, tabs)).sort((x, y) =>
      x.id.localeCompare(y.id),
    ),
  ).toEqual([
    { id: "a", resume: first },
    { id: "b", resume: second },
  ]);
  // Nobody has typed into a third yet: it waits, rather than taking a
  // rollout another tab is on.
  const bound = [
    { ...tabs[0], resume: first },
    { ...tabs[1], resume: second },
    tabs[2],
    tab({ id: "d", kind: "codex", createdAt: at("2026-09-27T10:06:00Z") }),
  ] as TerminalSession[];
  expect(await agentBindings(home, folder, bound)).toEqual([]);
});

test("the host moves a live agent tab onto its conversation, and tells its watchers once", async () => {
  const sessions = createSessions({
    shell: { file: "/bin/sh", args: [] },
    agentCommand: () => "true",
  });
  const changes: string[] = [];
  const off = sessions.onChanged((project) => changes.push(project));
  try {
    const cwd = await tempDir("lanew-term-");
    const agent = sessions.spawn({
      project: "ws",
      cwd,
      cols: 80,
      rows: 24,
      kind: "codex",
    });
    const shell = sessions.spawn({ project: "ws", cwd, cols: 80, rows: 24 });
    changes.length = 0;
    expect(
      sessions.bind("ws", [
        { id: agent.id, resume: CODEX_ID },
        // A shell resumes nothing; a bad id is never taken.
        { id: shell.id, resume: CODEX_ID },
        { id: agent.id, resume: "not; an id" },
      ]),
    ).toBe(true);
    expect(sessions.list("ws").map((entry) => entry.resume)).toEqual([
      CODEX_ID,
      null,
    ]);
    // Another project's tab is not this one's to move.
    expect(sessions.bind("other", [{ id: agent.id, resume: CLAUDE_ID }])).toBe(
      false,
    );
    // The same answer again is no change.
    expect(sessions.bind("ws", [{ id: agent.id, resume: CODEX_ID }])).toBe(
      false,
    );
    expect(changes).toEqual(["ws"]);
  } finally {
    off();
    sessions.killAll();
  }
});

const HOUR = 3_600_000;
const line = (value: unknown) => `${JSON.stringify(value)}\n`;

test("FE-41: Codex's usage is the last `token_count` that reported it, in the rollout written last", async () => {
  const codex = join(await tempDir("lanew-codex-"), ".codex");
  const day = join(codex, "sessions", "2026", "10", "03");
  await mkdir(day, { recursive: true });
  const soon = Date.now() + 2 * HOUR;
  const later = Date.now() + 100 * HOUR;
  const rollout = (time: string, id: string) =>
    join(day, `rollout-2026-10-03T${time}-01a0db07-52f1-7020-abe9-${id}.jsonl`);
  // Written last of those that reported: several reports, and after the one
  // to take, a `premium` one with no window, a null one — and a tool output
  // longer than the first read of its end.
  const reported = rollout("08-00-00", "000000000001");
  await writeFile(
    reported,
    line({ type: "session_meta", payload: { id: "x", cwd: "/tmp" } }) +
      line(
        codexTokenCount(
          "2026-10-03T08:01:00.000Z",
          codexRateLimits(
            { used: 3, resetsAt: soon },
            { used: 1, resetsAt: later },
          ),
        ),
      ) +
      line(
        codexTokenCount(
          "2026-10-03T08:02:00.000Z",
          codexRateLimits(
            { used: 6, resetsAt: soon },
            { used: 2, resetsAt: later },
          ),
        ),
      ) +
      line(
        codexTokenCount("2026-10-03T08:03:00.000Z", {
          limit_id: "premium",
          primary: null,
          secondary: null,
        }),
      ) +
      line(codexTokenCount("2026-10-03T08:04:00.000Z", null)) +
      line({ type: "event_msg", payload: { type: "task_complete" } }) +
      line({
        type: "response_item",
        payload: { type: "function_call_output", output: "x".repeat(100_000) },
      }),
  );
  // Started later, but last written before it: older numbers.
  const older = rollout("09-00-00", "000000000002");
  await writeFile(
    older,
    line(
      codexTokenCount(
        "2026-10-03T07:00:00.000Z",
        codexRateLimits(
          { used: 50, resetsAt: soon },
          { used: 40, resetsAt: later },
        ),
      ),
    ),
  );
  // Written just now, with no report yet: passed over.
  const fresh = rollout("10-00-00", "000000000003");
  await writeFile(
    fresh,
    line({ type: "session_meta", payload: { id: "y", cwd: "/tmp" } }),
  );
  const now = Date.now() / 1000;
  await utimes(older, now - 3600, now - 3600);
  await utimes(reported, now - 60, now - 60);

  const expected = {
    primary: {
      usedPercent: 6,
      windowMinutes: 300,
      resetsAt: Math.floor(soon / 1000) * 1000,
    },
    secondary: {
      usedPercent: 2,
      windowMinutes: 10_080,
      resetsAt: Math.floor(later / 1000) * 1000,
    },
    plan: "plus",
    at: "2026-10-03T08:02:00.000Z",
  };
  expect(await readCodexQuota(codex)).toEqual(expected);
  // With the goals, side by side; no history at all is none, not an error.
  expect(
    await readCodexUsage({ home: codex, sqlite: codex }, [CODEX_ID]),
  ).toEqual({ quota: expected, goals: {} });
  expect(await readCodexQuota(await tempDir("lanew-codex-empty-"))).toBeNull();
});

test("FE-41: a goal is read for its own thread from Codex's newest goals database — one that cannot be read is no goals, and none is ever written", async () => {
  const sqlite = await tempDir("lanew-codex-sqlite-");
  // None yet.
  expect(await readCodexGoals(sqlite, [CODEX_ID])).toEqual({});

  const other = "01a0db07-52f1-7020-abe9-444444444444";
  const goal = {
    threadId: CODEX_ID,
    objective: "Ship the quota bar\n  on the rail",
    status: "usage_limited",
    tokenBudget: 500_000,
    tokensUsed: 363_078,
    timeUsedSeconds: 2_015,
  };
  // An older schema's file: `goals_2` sorts after `goals_10` as text, never
  // as a number.
  await seedCodexGoals(
    sqlite,
    [{ ...goal, status: "active" }],
    "goals_2.sqlite",
  );
  const file = await seedCodexGoals(
    sqlite,
    [goal, { ...goal, threadId: other, objective: "Not asked for" }],
    "goals_10.sqlite",
  );
  // ⚠️ Read-only for real: a file nobody may write still reads.
  await chmod(file, 0o444);
  const before = {
    bytes: await readFile(file),
    mtime: (await stat(file)).mtimeMs,
    names: (await readdir(sqlite)).sort(),
  };
  const read = await readCodexGoals(sqlite, [
    CODEX_ID,
    "x') OR 1=1 --",
    CODEX_ID,
  ]);
  expect(read).toEqual({
    [CODEX_ID]: {
      objective: "Ship the quota bar\n  on the rail",
      status: "usage_limited",
      tokenBudget: 500_000,
      tokensUsed: 363_078,
      timeUsedSeconds: 2_015,
      updatedAt: 1_790_649_031_534,
    },
  });
  // No thread asked for: the file is not even opened.
  expect(await readCodexGoals(sqlite, [])).toEqual({});
  // Never written: not a byte, not its time, no journal beside it.
  expect(await readFile(file)).toEqual(before.bytes);
  expect((await stat(file)).mtimeMs).toBe(before.mtime);
  expect((await readdir(sqlite)).sort()).toEqual(before.names);

  // Locked by a writer: no goals, no error — and back once it lets go.
  await chmod(file, 0o644);
  const { DatabaseSync } = await import("node:sqlite");
  const writer = new DatabaseSync(file);
  writer.exec("BEGIN EXCLUSIVE");
  try {
    expect(await readCodexGoals(sqlite, [CODEX_ID])).toEqual({});
  } finally {
    writer.exec("ROLLBACK");
    writer.close();
  }
  expect(Object.keys(await readCodexGoals(sqlite, [CODEX_ID]))).toEqual([
    CODEX_ID,
  ]);

  // A newer schema this does not know: no goals.
  const changed = new DatabaseSync(join(sqlite, "goals_11.sqlite"));
  changed.exec(
    "CREATE TABLE thread_goals (thread_id TEXT PRIMARY KEY, goal TEXT)",
  );
  changed.prepare("INSERT INTO thread_goals VALUES (?, ?)").run(CODEX_ID, "x");
  changed.close();
  expect(await readCodexGoals(sqlite, [CODEX_ID])).toEqual({});
  // Not a database at all: no goals.
  await writeFile(join(sqlite, "goals_12.sqlite"), "not a database");
  expect(await readCodexGoals(sqlite, [CODEX_ID])).toEqual({});
});

const FE41_PROJECTS = [
  {
    id: "ws-alpha",
    slug: "alpha",
    name: "Alpha",
    path: null,
    baseBranch: null,
  },
  { id: "ws-beta", slug: "beta", name: "Beta", path: null, baseBranch: null },
];

/**
 * An app booted on a profile whose Alpha project is linked to a folder, its
 * agents' conversations read from a fake home `seed` fills (FE-41).
 */
async function bootOnAgentHome(
  origin: string,
  seed: (agentHome: string, repo: string) => Promise<void>,
  claudeAuth?: {
    subscriptionType?: string;
    authMethod: string;
    loggedIn: boolean;
  },
  launchClaudeStatusLine = false,
  extraEnv: Record<string, string> = {},
) {
  const profile = await mkdtemp(join(tmpdir(), "lanew-codex-usage-"));
  const home = join(profile, "home");
  const repo = await realpath(await mkdtemp(join(tmpdir(), "lanew-repo-")));
  await mkdir(home, { recursive: true });
  await seedCredential(home, origin);
  const previous = process.env.LANEWORK_HOME;
  process.env.LANEWORK_HOME = home;
  await writeFolders(
    {
      machineId: "test-machine",
      userId: "test-user",
      apiUrl: origin,
      name: "test-machine",
      secret: "lw_mch_test-secret",
      owner: null,
    } satisfies MachineRecord,
    "alpha",
    [repo],
  );
  if (previous === undefined) delete process.env.LANEWORK_HOME;
  else process.env.LANEWORK_HOME = previous;
  const agentHome = join(profile, "agent-home");
  await seed(agentHome, repo);
  // A stand-in Codex: says it ran, then waits like a real CLI.
  const codexBin = join(profile, "codex-stand-in.sh");
  await writeFile(
    codexBin,
    `#!/bin/sh\nprintf 'ran-codex-%s\\n' "$@"\nwhile IFS= read -r line; do [ "$line" = "/exit" ] && exit 0; done\n`,
    { mode: 0o755 },
  );
  const claudeBin = join(profile, "claude-stand-in.sh");
  const claudeConfig = join(profile, "claude-config");
  // A stand-in Claude like Codex's, unless the case drives its statusLine.
  await writeFile(
    claudeBin,
    `#!/bin/sh\nprintf 'ran-claude-%s\\n' "$@"\nwhile IFS= read -r line; do [ "$line" = "/exit" ] && exit 0; done\n`,
    { mode: 0o755 },
  );
  if (launchClaudeStatusLine) {
    await mkdir(claudeConfig, { recursive: true });
    const script = join(profile, "claude-stand-in.cjs");
    await writeFile(
      script,
      `const fs = require("node:fs");
const { execFileSync } = require("node:child_process");
const args = process.argv.slice(2);
const index = args.indexOf("--settings");
if (index < 0) throw new Error("Missing default statusLine injection");
const settings = JSON.parse(args[index + 1]);
const resumed = args.includes("--resume");
const used = resumed ? 31 : 19;
execFileSync("/bin/sh", ["-c", settings.statusLine.command], { input: JSON.stringify({rate_limits:{five_hour:{used_percentage:used,resets_at:Date.now()/1000+7200},seven_day:{used_percentage:23,resets_at:Date.now()/1000+360000}}}), env: process.env });
fs.appendFileSync(${JSON.stringify(join(profile, "claude-launches.jsonl"))}, JSON.stringify({args, settings, used}) + "\\n");
console.log("ran-claude-statusline-" + used);
process.stdin.resume();
`,
    );
    await writeFile(
      claudeBin,
      `#!/bin/sh\nexec '${process.execPath.replace(/'/g, "'\\''")}' '${script.replace(/'/g, "'\\''")}' "$@"\n`,
      { mode: 0o755 },
    );
  }
  const app = await electron.launch({
    args: [process.cwd()],
    env: {
      ...launchEnv({ profile, home, apiUrl: origin }),
      LANEWORK_TERMINAL_SHELL: "/bin/sh",
      LANEWORK_TEST_AGENT_HOME: agentHome,
      LANEWORK_TERMINAL_AGENTS: "claude,codex",
      LANEWORK_CODEX_BIN: codexBin,
      LANEWORK_CLAUDE_BIN: claudeBin,
      ...(launchClaudeStatusLine
        ? {
            LANEWORK_TEST_CLAUDE_STATUSLINE: "1",
            CLAUDE_CONFIG_DIR: claudeConfig,
          }
        : {}),
      ...(claudeAuth
        ? { LANEWORK_TEST_CLAUDE_AUTH: JSON.stringify(claudeAuth) }
        : {}),
      ...extraEnv,
    },
  });
  return { app, profile };
}

/**
 * A new `agent` conversation, on screen in the main view (FE-26).
 *
 * ⚠️ The rail's New agent menu is gone (FE-98): a blank agent in a pty is
 * what Settings › Agents starts, through the terminal surface, so it is
 * started that way here, and opened at its own URL as terminal.spec's
 * `newAgent` does. Started from here, behind the renderer's store, it is
 * only listed once the page lists again: the window's port to the pty host,
 * which hears a spawn, connects on its first terminal view. Its row in
 * Sessions is then the one on screen.
 */
async function startAgent(page: Page, agent: "Claude" | "Codex") {
  const kind: TerminalAgent = agent === "Claude" ? "claude" : "codex";
  const id = await page.evaluate(
    (kind) =>
      (
        window as unknown as { desktop: { terminal: DesktopTerminalApi } }
      ).desktop.terminal
        .spawn("ws-alpha", 120, 36, kind)
        .then((session) => session.id),
    kind,
  );
  await page.goto(`app://lanework/w/alpha/agents/${id}`);
  await expect(
    page.getByRole("region", { name: `${agent} — New ${agent} session` }),
  ).toBeVisible();
  await openSessions(page);
  await expect(
    page
      .getByRole("navigation", { name: "Sessions" })
      .getByRole("button", { name: `Open new ${agent} session` }),
  ).toHaveAttribute("aria-current", "page");
}

/**
 * `showSessions`, once the group has something to fold: empty, it reads as
 * open whatever it will do when its first row arrives (f3b756e2).
 */
async function openSessions(page: Page) {
  await expect(
    page
      .getByRole("navigation", { name: "Sessions" })
      .getByRole("button", { name: /^(Show|Hide) sessions/ }),
  ).toBeEnabled();
  await showSessions(page);
}

async function openProject(page: Page, name: string) {
  await page.getByRole("button", { name: /^Switch project/ }).click();
  await page.getByRole("option", { name }).first().click();
  await expect(
    page.getByRole("button", { name: `Switch project — currently ${name}` }),
  ).toBeVisible();
}

/**
 * Read Alpha's conversations in from the fake agent home (FE-112), through
 * main's IPC: for a case about something other than the Pull. The answer
 * comes once the Pull ended; the focus event lists the rail again.
 *
 * NOTE: The rail lists only Lanework's own record (`lw.db`), so a transcript
 * seeded before launch is not on it until a Pull reads it in.
 */
async function pullThroughMain(
  page: Page,
  agents: TerminalAgent[] = ["claude", "codex"],
) {
  await page.evaluate(async (agents) => {
    const { terminal } = (
      window as unknown as { desktop: { terminal: DesktopTerminalApi } }
    ).desktop;
    await terminal.pullAgentSessions("ws-alpha", agents);
    window.dispatchEvent(new Event("focus"));
  }, agents);
}

test("FE-49: completed main-agent turns notify once with sound and restore the window", async () => {
  const plane = await startStubPlane({ projects: FE41_PROJECTS });
  plane.setBoard("ws-alpha", {
    columns: [{ key: "todo", name: "To-Do", role: "start" }],
    cards: [],
  });
  let claude = "";
  let codex = "";
  let sub = "";
  const { app, profile } = await bootOnAgentHome(
    plane.origin,
    async (home, repo) => {
      await seedAgentHome(home, repo);
      claude = join(
        home,
        ".claude",
        "projects",
        claudeProjectDir(repo),
        `${CLAUDE_ID}.jsonl`,
      );
      codex = join(
        home,
        ".codex",
        "sessions",
        "2026",
        "09",
        "26",
        `rollout-2026-09-26T07-04-45-${CODEX_ID}.jsonl`,
      );
      sub = join(
        home,
        ".claude",
        "projects",
        claudeProjectDir(repo),
        CLAUDE_ID,
        "subagents",
        "agent-notify.jsonl",
      );
      await mkdir(join(sub, ".."), { recursive: true });
    },
  );
  try {
    // Exercise the built Electron app and native Notification objects while
    // intercepting delivery: an unsigned macOS test binary cannot show banners.
    await app.evaluate(({ Notification }) => {
      const state = globalThis as unknown as {
        notices: Electron.Notification[];
      };
      state.notices = [];
      Notification.isSupported = () => true;
      Notification.prototype.show = function () {
        state.notices.push(this);
      };
    });
    const page = await app.firstWindow();
    // A new install has sessions off (FE-201/D3): banners
    // are something the person switches on, as here.
    await page.evaluate(() =>
      (
        window as unknown as {
          desktop: { notifications: DesktopNotificationsApi };
        }
      ).desktop.notifications.set("sessions", "push"),
    );
    await openProject(page, "Alpha");
    // Only a conversation Lanework holds notifies (FE-112): pull them in.
    await pullThroughMain(page);
    await page.evaluate(() =>
      (
        window as unknown as { desktop: { terminal: DesktopTerminalApi } }
      ).desktop.terminal.agentSessions("ws-alpha"),
    );
    const notices = () =>
      app.evaluate(() =>
        (
          globalThis as unknown as { notices: Electron.Notification[] }
        ).notices.map((n) => ({
          title: n.title,
          body: n.body,
          silent: n.silent,
        })),
      );
    // Initial idle and bookkeeping writes must not announce old answers.
    await appendFile(claude, line({ type: "ai-title", aiTitle: "Old answer" }));
    await delay(900);
    expect(await notices()).toEqual([]);
    await appendFile(
      claude,
      line({ type: "user", message: { content: "Private prompt" } }),
    );
    await delay(900);
    await appendFile(
      claude,
      line({
        type: "assistant",
        message: { stop_reason: "end_turn", content: "Private answer" },
      }) + line({ type: "system", subtype: "turn_duration" }),
    );
    await expect.poll(notices).toEqual([
      {
        title: "Claude finished",
        body: "Run completed in Alpha.",
        silent: false,
      },
    ]);
    await appendFile(
      claude,
      line({ type: "system", subtype: "stop_hook_summary" }),
    );
    await delay(900);
    expect(await notices()).toHaveLength(1);
    // An interrupted Claude turn can still run its stop hook.
    await appendFile(
      claude,
      line({ type: "user", message: { content: "Cancel this" } }),
    );
    await delay(900);
    await appendFile(
      claude,
      line({
        type: "user",
        message: { content: "[Request interrupted by user]" },
      }) + line({ type: "system", subtype: "stop_hook_summary" }),
    );
    await delay(900);
    expect(await notices()).toHaveLength(1);
    await writeFile(
      sub,
      line({
        type: "user",
        isSidechain: true,
        message: { content: "Subtask" },
      }),
    );
    await delay(900);
    await appendFile(
      sub,
      line({
        type: "assistant",
        isSidechain: true,
        message: { stop_reason: "end_turn" },
      }),
    );
    await delay(900);
    expect(await notices()).toHaveLength(1);
    await appendFile(
      codex,
      line({ type: "event_msg", payload: { type: "task_started" } }),
    );
    await delay(900);
    await appendFile(
      codex,
      line({ type: "event_msg", payload: { type: "turn_aborted" } }),
    );
    await delay(900);
    expect(await notices()).toHaveLength(1);
    await appendFile(
      codex,
      line({ type: "event_msg", payload: { type: "task_started" } }),
    );
    await delay(900);
    await appendFile(
      codex,
      line({ type: "event_msg", payload: { type: "task_complete" } }),
    );
    await expect.poll(notices).toEqual([
      {
        title: "Claude finished",
        body: "Run completed in Alpha.",
        silent: false,
      },
      {
        title: "Codex finished",
        body: "Run completed in Alpha.",
        silent: false,
      },
    ]);
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0].hide();
      (
        globalThis as unknown as { notices: Electron.Notification[] }
      ).notices[1].emit("click");
    });
    await expect
      .poll(() =>
        app.evaluate(({ BrowserWindow }) =>
          BrowserWindow.getAllWindows()[0].isVisible(),
        ),
      )
      .toBe(true);
  } finally {
    await app.close();
    await plane.close();
    await removeProfile(profile);
  }
});

test("FE-41: the terminal bar shows Codex's usage until each window resets, and a goal's status on its conversation", async () => {
  test.skip(process.platform === "win32", "This drives a POSIX shell.");
  const plane = await startStubPlane({ projects: FE41_PROJECTS });
  const board = {
    columns: [{ key: "todo", name: "To-Do", role: "start" }],
    cards: [],
  };
  plane.setBoard("ws-alpha", board);
  plane.setBoard("ws-beta", board);
  let rollout = "";
  const { app, profile } = await bootOnAgentHome(
    plane.origin,
    async (agentHome, repo) => {
      await seedAgentHome(agentHome, repo);
      const codex = join(agentHome, ".codex");
      rollout = join(
        codex,
        "sessions",
        "2026",
        "09",
        "26",
        `rollout-2026-09-26T07-04-45-${CODEX_ID}.jsonl`,
      );
      await appendFile(
        rollout,
        line(
          codexTokenCount(
            new Date().toISOString(),
            codexRateLimits(
              { used: 6, resetsAt: Date.now() + 2 * HOUR },
              { used: 1, resetsAt: Date.now() + 100 * HOUR },
            ),
          ),
        ),
      );
      await seedCodexGoals(codex, [
        {
          threadId: CODEX_ID,
          objective: "Ship the quota bar",
          status: "usage_limited",
          tokenBudget: 500_000,
          tokensUsed: 363_078,
          timeUsedSeconds: 2_015,
        },
      ]);
    },
  );
  try {
    const page = await app.firstWindow();
    await openProject(page, "Alpha");
    // The goals are those of the Codex conversations Lanework lists, which
    // a Pull brings in (FE-112).
    await pullThroughMain(page);
    const quota = page.getByTestId("codex-quota");
    // No Codex on screen yet: no strip, and none in the rail any more (FE-54).
    await expect(quota).toHaveCount(0);
    await startAgent(page, "Codex");
    await expect(quota).toBeVisible();
    await expect(page.locator("aside").getByTestId("codex-quota")).toHaveCount(
      0,
    );
    // Read from the fake home with the listing.
    await expect(quota).toHaveAccessibleName(
      "Codex usage: 5h 6% used, weekly 1% used",
    );
    await quota.click();
    const details = page.getByTestId("codex-quota-details");
    await expect(details).toBeVisible();
    await expect(details).toContainText("Codex");
    await expect(page.getByTestId("codex-usage-plan")).toHaveText("Plus");
    await expect(
      details.getByRole("region", { name: "5-hour limit" }),
    ).toContainText("6%");
    await expect(
      details.getByRole("region", { name: "Weekly limit" }),
    ).toContainText("1%");
    await page.screenshot({
      path: "../../.agents/artifacts/2026-10-12-codex-usage-strip.png",
    });
    await page.keyboard.press("Escape");
    await expect(details).not.toBeVisible();
    // The goal that ran out of usage says so on its own row, and only there.
    // Codex's row reads "Open “…”" too now (FE-98).
    const codexRow = page.getByRole("button", {
      name: claudeRowName("Settings page cleanup"),
    });
    await expect(codexRow.getByTestId("codex-goal-badge")).toHaveAttribute(
      "aria-label",
      "Goal usage limit",
    );
    await expect(
      page
        .getByRole("button", { name: claudeRowName("Flaky login test") })
        .getByTestId("codex-goal-badge"),
    ).toHaveCount(0);

    // A turn reports again — its 5-hour window already past: that number
    // goes, the week's stays (FE-41/D3). Read as the watcher settles it.
    // ⚠️ Written AGAIN until it is seen: the OS watcher takes a moment.
    await expect(async () => {
      await appendFile(
        rollout,
        line({ type: "event_msg", payload: { type: "task_started" } }) +
          line(
            codexTokenCount(
              new Date().toISOString(),
              codexRateLimits(
                { used: 99, resetsAt: Date.now() - 60_000 },
                { used: 2, resetsAt: Date.now() + 100 * HOUR },
              ),
            ),
          ),
      );
      await expect(quota).toHaveAccessibleName("Codex usage: weekly 2% used", {
        timeout: 2_000,
      });
    }).toPass({ timeout: 20_000 });
    await quota.click();
    await expect(
      details.getByRole("region", { name: "5-hour limit" }),
    ).toContainText("No usage data yet");
    await expect(
      details.getByRole("region", { name: "Weekly limit" }),
    ).toContainText("2%");
    await page.keyboard.press("Escape");
    await expect(details).not.toBeVisible();

    // Both past: no numbers are left to show.
    await appendFile(
      rollout,
      line(
        codexTokenCount(
          new Date().toISOString(),
          codexRateLimits(
            { used: 99, resetsAt: Date.now() - 60_000 },
            { used: 2, resetsAt: Date.now() - 60_000 },
          ),
        ),
      ) + line({ type: "event_msg", payload: { type: "task_complete" } }),
    );
    await expect(quota).toHaveAccessibleName("Codex usage: unavailable", {
      timeout: 10_000,
    });
    await expect(quota).toContainText("—");

    // Its agent view says what the goal is, where it stands, and its tokens
    // against its budget (FE-41/D4). In a terminal, from the row's menu: the
    // row itself opens the chat (FE-98).
    await codexRow.click({ button: "right" });
    await page.getByRole("menuitem", { name: "Open in terminal" }).click();
    const view = page.getByRole("region", {
      name: "Codex — Settings page cleanup",
    });
    await expect(view).toBeVisible();
    // The goal is among the header's facts (FE-58), at the top of the page's
    // card since FE-144.
    const goal = page
      .locator('[data-slot="page-header"]')
      .getByTestId("agent-facts");
    await expect(goal).toContainText("Ship the quota bar");
    await expect(goal).toContainText("usage limit");
    await expect(goal).toContainText("363.1K / 500K tokens");
  } finally {
    await app.close();
    await plane.close();
    await removeProfile(profile);
  }
});

/** A real repository at `folder`, its one commit stamped `committedAt`. */
function gitRepo(folder: string, committedAt: string) {
  // Whole seconds: git's own resolution.
  const date = committedAt.replace(/\.\d+Z$/, "Z");
  const env = {
    ...process.env,
    GIT_AUTHOR_DATE: date,
    GIT_COMMITTER_DATE: date,
  };
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "commit.gpgsign=false", ...args], {
      cwd: folder,
      env,
      encoding: "utf8",
    });
  git("init", "-q", "-b", "main");
  git("config", "user.email", "tester@example.com");
  git("config", "user.name", "Tester");
  git("commit", "-q", "--allow-empty", "-m", "init");
  return git;
}

test("FE-74: Codex's banked usage limit resets, asked of its app-server, spent only after Confirm", async () => {
  test.skip(process.platform === "win32", "This drives a POSIX shell.");
  const plane = await startStubPlane({ projects: FE41_PROJECTS });
  const board = {
    columns: [{ key: "todo", name: "To-Do", role: "start" }],
    cards: [],
  };
  plane.setBoard("ws-alpha", board);
  plane.setBoard("ws-beta", board);
  const seconds = (ms: number) => Math.floor(ms / 1000);
  // What `account/rateLimits/read` answers, as Codex 0.163 does.
  const limits = {
    rateLimitsByLimitId: {
      codex: {
        primary: {
          usedPercent: 3,
          windowDurationMins: 300,
          resetsAt: seconds(Date.now() + 4 * HOUR),
        },
        secondary: {
          usedPercent: 15,
          windowDurationMins: 10080,
          resetsAt: seconds(Date.now() + 100 * HOUR),
        },
        planType: "plus",
      },
    },
    rateLimitResetCredits: {
      availableCount: 2,
      credits: [1, 2].map((n) => ({
        id: `credit-${n}`,
        resetType: "codexRateLimits",
        status: "available",
        grantedAt: seconds(Date.now() - 24 * HOUR),
        expiresAt: seconds(Date.now() + n * 9 * 24 * HOUR),
        title: "Full reset (Weekly + 5 hr)",
        description: "You've been granted one free rate limit reset.",
      })),
    },
    accountId: "account-never-shown",
  };
  const { app, profile } = await bootOnAgentHome(
    plane.origin,
    seedAgentHome,
    undefined,
    false,
    {
      LANEWORK_TEST_CODEX_RATE_LIMITS: JSON.stringify(limits),
      LANEWORK_TEST_CODEX_RESET_OUTCOME: "reset",
    },
  );
  try {
    const page = await app.firstWindow();
    await openProject(page, "Alpha");
    await startAgent(page, "Codex");
    const quota = page.getByTestId("codex-quota");
    await expect(quota).toHaveAccessibleName(
      "Codex usage: 5h 3% used, weekly 15% used",
    );
    await quota.click();
    const resets = page.getByTestId("codex-usage-resets");
    await expect(resets).toContainText("Usage limit resets");
    await expect(resets).toContainText("2 available");
    await expect(resets.getByText("Full reset (Weekly + 5 hr)")).toHaveCount(2);
    await expect(resets).toContainText("Expires ");
    await expect(page.getByTestId("codex-quota-details")).not.toContainText(
      "account-never-shown",
    );
    // Use reset asks first; Cancel spends nothing.
    const use = resets.getByRole("button", { name: "Use reset" });
    await use.first().click();
    await expect(resets).toContainText("Spend this reset now?");
    await resets.getByRole("button", { name: "Cancel" }).click();
    await expect(resets).not.toContainText("Spend this reset now?");
    await use.first().click();
    await resets.getByRole("button", { name: "Confirm" }).click();
    await expect(resets.getByRole("status")).toHaveText(
      "Codex usage was reset.",
    );
  } finally {
    await app.close();
    await plane.close();
    await removeProfile(profile);
  }
});

test("FE-39: a Claude conversation's files — file history or its tools alone, sub-agents folded in, nothing outside the repo", async () => {
  const home = await tempDir("lanew-agent-home-");
  const folder = await tempDir("lanew-files-");
  const git = gitRepo(folder, tick(0));
  // A sub-agent's isolated checkout lives inside the folder: its edits are
  // that worktree's, never this one's.
  git(
    "worktree",
    "add",
    "-q",
    join(".claude", "worktrees", "iso"),
    "-b",
    "iso",
  );
  await seedClaudeEdits(home, folder);
  const subagents = join(
    home,
    ".claude",
    "projects",
    claudeProjectDir(folder),
    CLAUDE_EDITS_ID,
    "subagents",
  );
  await writeFile(
    join(subagents, "agent-iso.jsonl"),
    `${JSON.stringify({
      type: "assistant",
      isSidechain: true,
      timestamp: tick(8),
      message: {
        content: [
          {
            type: "tool_use",
            id: "toolu_iso",
            name: "Edit",
            input: {
              file_path: join(folder, ".claude", "worktrees", "iso", "a.ts"),
            },
          },
        ],
      },
    })}\n`,
  );

  // File history on: two edits, one delta — counted as two, not three. The
  // failed `Write` and the edit outside the folder are not files.
  expect(
    await readAgentFiles(home, folder, {
      agent: "claude",
      id: CLAUDE_EDITS_ID,
    }),
  ).toEqual({
    partial: false,
    files: [
      {
        path: "src/helper.ts",
        op: "added",
        edits: 1,
        lastAt: tick(7),
        via: { id: "helper", type: "general-purpose" },
      },
      // Its sub-agent edited it too: folded in, and not "via" — the
      // conversation edited it itself.
      {
        path: "src/router.tsx",
        op: "modified",
        edits: 3,
        lastAt: tick(6),
        via: null,
      },
      { path: "src/new.ts", op: "added", edits: 1, lastAt: tick(3), via: null },
    ],
  });
  // File history off: the tools alone, `Write`'s result saying "created".
  expect(
    await readAgentFiles(home, folder, {
      agent: "claude",
      id: CLAUDE_TOOLS_ID,
    }),
  ).toEqual({
    partial: false,
    files: [
      {
        path: "nb/analysis.ipynb",
        op: "modified",
        edits: 1,
        lastAt: tick(3),
        via: null,
      },
      {
        path: "src/router.tsx",
        op: "modified",
        edits: 1,
        lastAt: tick(2),
        via: null,
      },
      {
        path: "src/made.ts",
        op: "added",
        edits: 1,
        lastAt: tick(1),
        via: null,
      },
    ],
  });
});

test("FE-39: a Codex conversation's patches — add, update, delete and move — counted once, its thread folded in", async () => {
  const home = await tempDir("lanew-agent-home-");
  const folder = await tempDir("lanew-files-");
  await seedCodexEdits(home, folder);
  expect(
    await readAgentFiles(home, folder, { agent: "codex", id: CODEX_EDITS_ID }),
  ).toEqual({
    partial: false,
    files: [
      {
        path: "src/spawned.ts",
        op: "added",
        edits: 1,
        lastAt: tick(4),
        via: { id: CODEX_EDITS_SPAWNED_ID, type: "worker" },
      },
      // The patch and its `FileChange` are one edit; the older CLI's call a
      // second.
      {
        path: "src/router.tsx",
        op: "modified",
        edits: 2,
        lastAt: tick(3),
        via: null,
      },
      {
        path: "src/script.ts",
        op: "modified",
        edits: 1,
        lastAt: tick(2),
        via: null,
      },
      {
        path: "docs/added.md",
        op: "added",
        edits: 1,
        lastAt: tick(1),
        via: null,
      },
      { path: "old.txt", op: "deleted", edits: 1, lastAt: tick(1), via: null },
      {
        path: "src/renamed.ts",
        op: "renamed",
        edits: 1,
        lastAt: tick(1),
        via: null,
      },
    ],
  });
  expect(
    patchedFiles(
      "*** Begin Patch\n*** Update File: a.ts\n*** Move to: b.ts\n*** Delete File: c.ts\n*** Add File: d.ts\n+x\n*** End Patch",
    ),
  ).toEqual([
    { path: "b.ts", op: "renamed" },
    { path: "c.ts", op: "deleted" },
    { path: "d.ts", op: "added" },
  ]);
});

test("FE-39: a re-read parses only what was appended, and a transcript past 32 MB is read from its end", async () => {
  const folder = await tempDir("lanew-files-");
  const file = join(await tempDir("lanew-scan-"), "t.jsonl");
  const edit = (name: string, at: string) =>
    `${JSON.stringify({
      type: "assistant",
      timestamp: at,
      message: {
        content: [
          {
            type: "tool_use",
            id: `toolu_${name}`,
            name: "Edit",
            input: { file_path: join(folder, `${name}.ts`) },
          },
        ],
      },
    })}\n`;
  await writeFile(file, edit("one", tick(1)));
  const paths = async () =>
    [...(await scanTranscript(file, "claude", folder)).files.keys()].map(
      (path) => path.slice(folder.length + 1),
    );
  expect(await paths()).toEqual(["one.ts"]);

  // The first line rewritten in place, the same length, and a line appended:
  // only the appended line is read — `uno` is never seen.
  const first = edit("one", tick(1));
  await writeFile(
    file,
    first.replace("one.ts", "uno.ts") + edit("two", tick(2)),
  );
  expect((await paths()).sort()).toEqual(["one.ts", "two.ts"]);
  // A line still being written is left for the next read.
  await appendFile(file, edit("six", tick(6)).slice(0, 40));
  expect((await paths()).sort()).toEqual(["one.ts", "two.ts"]);

  // Past 32 MB: its newest 32 MB, and it says so.
  const big = join(await tempDir("lanew-scan-"), "big.jsonl");
  const filler = `${JSON.stringify({
    type: "assistant",
    message: { content: [{ type: "text", text: "x".repeat(1024 * 1024) }] },
  })}\n`;
  await writeFile(big, edit("early", tick(1)));
  for (let mb = 0; mb <= AGENT_FILES_READ_MAX / (1024 * 1024); mb++)
    await appendFile(big, filler);
  await appendFile(big, edit("late", tick(2)));
  const scanned = await scanTranscript(big, "claude", folder);
  expect(scanned.partial).toBe(true);
  expect([...scanned.files.keys()]).toEqual([join(folder, "late.ts")]);
});

test("FE-39: Changes marks only what a conversation edited since HEAD's commit — and files are asked for by ids alone", async () => {
  const home = await tempDir("lanew-agent-home-");
  const folder = await tempDir("lanew-files-");
  // Committed after `src/new.ts` (tick 3), before the sub-agent's edits.
  gitRepo(folder, tick(4));
  await seedClaudeEdits(home, folder);
  expect(
    await agentFileMarks(home, folder, await pulledRail(home, folder)),
  ).toEqual({
    partial: false,
    files: {
      "src/helper.ts": [
        {
          agent: "claude",
          id: CLAUDE_EDITS_ID,
          title: "Wire the router",
          lastAt: tick(7),
          via: { id: "helper", type: "general-purpose" },
        },
      ],
      "src/router.tsx": [
        {
          agent: "claude",
          id: CLAUDE_EDITS_ID,
          title: "Wire the router",
          lastAt: tick(6),
          via: null,
        },
      ],
    },
  });

  for (const args of [
    ["ws", "claude"],
    ["ws", "claude", "../../etc/passwd"],
    ["ws", "bash", CLAUDE_EDITS_ID],
    ["", "claude", CLAUDE_EDITS_ID],
  ])
    expect(() => agentFilesRequest(args)).toThrow();
  expect(agentFilesRequest(["ws", "codex", CODEX_EDITS_ID])).toEqual({
    project: "ws",
    agent: "codex",
    id: CODEX_EDITS_ID,
  });
  // Another folder's conversation is not this one's to read.
  await expect(
    readAgentFiles(home, await tempDir("lanew-other-"), {
      agent: "claude",
      id: CLAUDE_EDITS_ID,
    }),
  ).rejects.toThrow(/not one of this project's/);
});

test("FE-42: a conversation's background tasks are read from its transcript — status from the notification, lost when it went quiet", async () => {
  const home = await tempDir("lanew-agent-home-");
  const folder = join(await tempDir("lanew-agent-"), "my_repo");
  const tmp = await tempDir("lanew-tmp-");
  await seedBackgroundTasks(home, folder, tmp);

  // Running first, then newest first. The foreground `Bash` and the
  // sidechain's call are no tasks; the duplicated notice is read once; the
  // Monitor's status-less event ends nothing.
  const tasks = await readBackgroundTasks(home, folder, CLAUDE_BG_ID);
  expect(
    tasks.map(({ id, kind, status, exitCode, subagentId }) => ({
      id,
      kind,
      status,
      exitCode,
      subagentId,
    })),
  ).toEqual([
    {
      id: "bgmon01",
      kind: "monitor",
      status: "running",
      exitCode: null,
      subagentId: null,
    },
    {
      id: "bgrun01",
      kind: "shell",
      status: "running",
      exitCode: null,
      subagentId: null,
    },
    {
      id: "agbg01",
      kind: "agent",
      status: "completed",
      exitCode: null,
      subagentId: "agbg01",
    },
    {
      id: "bgfail1",
      kind: "shell",
      status: "failed",
      exitCode: 1,
      subagentId: null,
    },
  ]);
  const failed = tasks.find((task) => task.id === "bgfail1");
  expect(failed).toMatchObject({
    toolUseId: "toolu_fail",
    description: "Run the tests",
    command: "bun test\nbun run lint",
    summary: 'Background command "Run the tests" failed with exit code 1',
    startedAt: "2026-10-03T04:00:02.000Z",
    endedAt: "2026-10-03T04:00:07.000Z",
  });
  expect(tasks.find((task) => task.id === "bgmon01")).toMatchObject({
    command: "tail -f log",
    description: "Watch the log",
    summary: 'Monitor event: "Watch the log"',
    endedAt: null,
  });
  expect(tasks.find((task) => task.id === "agbg01")).toMatchObject({
    description: "Explore the views",
    command: null,
    endedAt: "2026-10-03T04:00:08.000Z",
  });

  // An hour quiet: the one that never reported is lost, and so is the one
  // Claude marked `stopped`.
  const old = await readBackgroundTasks(home, folder, CLAUDE_BG_OLD_ID);
  expect(
    old.map(({ id, status, endedAt }) => ({ id, status, endedAt })),
  ).toEqual([
    { id: "bgstop1", status: "lost", endedAt: null },
    { id: "bglost1", status: "lost", endedAt: null },
  ]);

  // The rail's counts ride on the row a Pull wrote (FE-112).
  const listed = await pulledRail(home, folder);
  expect(
    Object.fromEntries(
      listed.map((session) => [session.id, session.background]),
    ),
  ).toEqual({
    [CLAUDE_BG_ID]: { running: 2, total: 4 },
    [CLAUDE_BG_OLD_ID]: { running: 0, total: 2 },
  });

  // Read on from where it stopped: the notice appended now ends the shell.
  const file = join(
    home,
    ".claude",
    "projects",
    claudeProjectDir(folder),
    `${CLAUDE_BG_ID}.jsonl`,
  );
  await appendFile(
    file,
    `${JSON.stringify({
      type: "user",
      timestamp: "2026-10-03T04:01:00.000Z",
      message: {
        role: "user",
        content:
          "<task-notification>\n<task-id>bgrun01</task-id>\n<status>completed</status>\n<summary>Background command &quot;Run the gate&quot; completed (exit code 0)</summary>\n</task-notification>",
      },
    })}\n`,
  );
  expect(
    (await readBackgroundTasks(home, folder, CLAUDE_BG_ID)).find(
      (task) => task.id === "bgrun01",
    ),
  ).toMatchObject({
    status: "completed",
    exitCode: 0,
    summary: 'Background command "Run the gate" completed (exit code 0)',
    endedAt: "2026-10-03T04:01:00.000Z",
  });

  // `TaskStop` sends no notification: its own answer ends the task.
  const stop = {
    message: "Successfully stopped task: bgmon01 (tail -f log)",
    task_id: "bgmon01",
    task_type: "local_bash",
    command: "tail -f log",
  };
  await appendFile(
    file,
    `${JSON.stringify({
      type: "assistant",
      timestamp: "2026-10-03T04:02:00.000Z",
      message: {
        role: "assistant",
        content: [
          {
            type: "tool_use",
            id: "toolu_stopmon",
            name: "TaskStop",
            input: { task_id: "bgmon01" },
          },
        ],
      },
    })}\n${JSON.stringify({
      type: "user",
      timestamp: "2026-10-03T04:02:01.000Z",
      message: {
        role: "user",
        content: [
          {
            type: "tool_result",
            tool_use_id: "toolu_stopmon",
            content: JSON.stringify(stop),
          },
        ],
      },
      toolUseResult: stop,
    })}\n`,
  );
  expect(
    (await readBackgroundTasks(home, folder, CLAUDE_BG_ID)).find(
      (task) => task.id === "bgmon01",
    ),
  ).toMatchObject({
    status: "killed",
    exitCode: null,
    endedAt: "2026-10-03T04:02:01.000Z",
  });

  for (const args of [["ws"], ["ws", "../../etc/passwd"], ["", CLAUDE_BG_ID]])
    expect(() => backgroundRequest(args)).toThrow();
  expect(backgroundRequest(["ws", CLAUDE_BG_ID])).toEqual({
    project: "ws",
    conversation: CLAUDE_BG_ID,
  });
});

test("FE-42: a task's output is read only from its CLI task folder — its last 64 KB, escapes stripped", async () => {
  const home = await tempDir("lanew-agent-home-");
  const folder = join(await tempDir("lanew-agent-"), "my_repo");
  const tmp = await tempDir("lanew-tmp-");
  const { tasks, decoy } = await seedBackgroundTasks(home, folder, tmp);
  const read = (task: string, roots = [tmp]) =>
    readTaskOutput(home, folder, CLAUDE_BG_ID, task, roots);

  expect(await read("bgrun01")).toEqual({
    text: "✓ typecheck\nrunning e2e…\n",
    size: (await stat(join(tasks, "bgrun01.output"))).size,
    truncated: false,
    missing: false,
  });

  // A task this conversation never started, one with no output of its own,
  // and an id that is no id.
  await expect(read("nosuch1")).rejects.toThrow(/no such task/);
  await expect(read("agbg01")).rejects.toThrow(/no output/);
  await expect(read("../secret")).rejects.toThrow(/valid task/);
  for (const args of [
    ["ws", CLAUDE_BG_ID],
    ["ws", CLAUDE_BG_ID, "../x"],
    ["ws", "nope", "bgrun01"],
  ])
    expect(() => taskOutputRequest(args)).toThrow();

  // The same file, but not under a temp dir it may read.
  await expect(
    read("bgrun01", [await tempDir("lanew-other-")]),
  ).rejects.toThrow(/outside/);
  // Its file swapped for a symlink out of the folder.
  await rm(join(tasks, "bgfail1.output"));
  await symlink(decoy, join(tasks, "bgfail1.output"));
  await expect(read("bgfail1")).rejects.toThrow(/outside/);

  // A path the transcript recorded outside any CLI task folder.
  const elsewhere = join(tmp, "bgout9.output");
  await writeFile(elsewhere, "not a task's\n");
  await appendFile(
    join(
      home,
      ".claude",
      "projects",
      claudeProjectDir(folder),
      `${CLAUDE_BG_ID}.jsonl`,
    ),
    [
      {
        type: "assistant",
        timestamp: "2026-10-03T04:02:00.000Z",
        message: {
          role: "assistant",
          content: [
            {
              type: "tool_use",
              id: "toolu_out",
              name: "Bash",
              input: { command: "true", run_in_background: true },
            },
          ],
        },
      },
      {
        type: "user",
        timestamp: "2026-10-03T04:02:00.000Z",
        message: {
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: "toolu_out",
              content: `Command running in background with ID: bgout9. Output is being written to: ${elsewhere}.`,
            },
          ],
        },
        toolUseResult: { backgroundTaskId: "bgout9" },
      },
    ]
      .map((line) => `${JSON.stringify(line)}\n`)
      .join(""),
  );
  await expect(read("bgout9")).rejects.toThrow(/outside/);

  // Never written, or gone: missing, not an error.
  expect(
    await readTaskOutput(home, folder, CLAUDE_BG_OLD_ID, "bglost1", [tmp]),
  ).toEqual({ text: "", size: 0, truncated: false, missing: true });

  // Longer than the cap: only its end.
  const long = `${"é".repeat(BACKGROUND_OUTPUT_MAX)}\u001b[1mEND\u001b[0m\n`;
  await writeFile(join(tasks, "bgrun01.output"), long);
  const tail = await read("bgrun01");
  expect(tail.truncated).toBe(true);
  expect(tail.size).toBe(Buffer.byteLength(long));
  expect(Buffer.byteLength(tail.text)).toBeLessThanOrEqual(
    BACKGROUND_OUTPUT_MAX,
  );
  expect(tail.text.endsWith("éEND\n")).toBe(true);
  expect(tail.text).not.toContain("\u001b");
  expect(tail.text.startsWith("é")).toBe(true);
});

/** Exercise the bundled statusLine process, not a renderer-injected quota. */
function writeClaudeStatusLine(file: string, used: number, resetsAt: number) {
  execFileSync(
    process.execPath,
    [
      join(process.cwd(), "dist/electron/statusline/claude-usage.cjs"),
      file,
      "",
    ],
    {
      input: JSON.stringify({
        rate_limits: {
          five_hour: { used_percentage: used, resets_at: resetsAt / 1000 },
          seven_day: {
            used_percentage: 23,
            resets_at: (Date.now() + 100 * HOUR) / 1000,
          },
        },
      }),
      env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
    },
  );
}

/**
 * Swap main's `refreshClaudeUsage` handler for one the test answers (FE-53):
 * each call counts, and waits until `answerClaudeRefresh` resolves it.
 */
async function stubClaudeRefresh(app: ElectronApplication) {
  await app.evaluate(({ ipcMain }) => {
    const g = globalThis as unknown as {
      claudeCalls: number;
      claudeAnswer?: (value: unknown) => void;
    };
    g.claudeCalls = 0;
    ipcMain.removeHandler("terminal:refresh-claude-usage");
    ipcMain.handle("terminal:refresh-claude-usage", () => {
      g.claudeCalls += 1;
      return new Promise((resolve) => {
        g.claudeAnswer = resolve;
      });
    });
  });
}

const claudeRefreshCalls = (app: ElectronApplication) =>
  app.evaluate(
    () => (globalThis as unknown as { claudeCalls: number }).claudeCalls,
  );

async function answerClaudeRefresh(
  app: ElectronApplication,
  usage: ClaudeUsage | null,
) {
  await app.evaluate((_electron, value) => {
    const g = globalThis as unknown as {
      claudeAnswer?: (value: unknown) => void;
    };
    g.claudeAnswer?.(value);
    g.claudeAnswer = undefined;
  }, usage);
}

test("FE-53/FE-54: the terminal bar shows the usage of the agent on screen — Claude's limits and popover, Codex's, none for no agent", async () => {
  test.skip(process.platform === "win32", "This drives a POSIX shell.");
  const plane = await startStubPlane({ projects: FE41_PROJECTS });
  plane.setBoard("ws-alpha", {
    columns: [{ key: "todo", name: "To-Do", role: "start" }],
    cards: [],
  });
  const { app, profile } = await bootOnAgentHome(
    plane.origin,
    async (agentHome, repo) => {
      await seedAgentHome(agentHome, repo);
      writeClaudeStatusLine(
        join(agentHome, "..", "home", "claude-usage.json"),
        11,
        Date.now() + 2 * HOUR + 10 * 60_000,
      );
      const rollout = join(
        agentHome,
        ".codex",
        "sessions",
        "2026",
        "09",
        "26",
        `rollout-2026-09-26T07-04-45-${CODEX_ID}.jsonl`,
      );
      await appendFile(
        rollout,
        line(
          codexTokenCount(
            new Date().toISOString(),
            codexRateLimits(
              { used: 6, resetsAt: Date.now() + 2 * HOUR },
              { used: 1, resetsAt: Date.now() + 100 * HOUR },
            ),
          ),
        ),
      );
    },
    { subscriptionType: "max", authMethod: "claude.ai", loggedIn: true },
  );
  try {
    const page = await app.firstWindow();
    await openProject(page, "Alpha");
    const strip = page.getByTestId("claude-quota");
    const codex = page.getByTestId("codex-quota");
    // No agent on screen: no strip at all (FE-54/D1b). The bar it would sit
    // in is drawn: Reports is its other tenant.
    await expect(
      page.getByRole("button", { name: "Reports", exact: true }),
    ).toBeVisible();
    await expect(strip).toHaveCount(0);
    await expect(codex).toHaveCount(0);
    await startAgent(page, "Claude");
    await expect(strip).toHaveAccessibleName(
      "Claude usage: 5h 11% used, weekly 23% used",
    );
    // As drawn: the reading's off-screen copy, kept for its width, is not
    // text anybody sees, and "resets" is held to it by a no-break space.
    await expect(strip).toHaveText(
      /^11%\s+resets\s+(\S+\s+)?at\s+\d{1,2}:\d{2}/,
      { useInnerText: true },
    );
    // In the terminal bar, not in the rail's footer beside Codex.
    await expect(page.getByTestId("claude-quota")).toHaveCount(1);
    await expect(page.locator("aside").getByTestId("claude-quota")).toHaveCount(
      0,
    );
    await expect(codex).toHaveCount(0);
    await strip.click();
    const details = page.getByTestId("claude-quota-details");
    await expect(details).toBeVisible();
    await expect(details).toContainText("Claude Code");
    await expect(page.getByTestId("claude-usage-updated")).toHaveText(
      "Updated just now",
    );
    await expect(page.getByTestId("claude-usage-plan")).toHaveText("Max");
    const fiveHour = details.getByRole("region", { name: "5-hour limit" });
    await expect(fiveHour).toContainText("11%");
    await expect(fiveHour).toContainText(/Resets in 2h \d+m/);
    await expect(fiveHour.getByRole("progressbar")).toHaveAttribute(
      "aria-valuenow",
      "11",
    );
    const weekly = details.getByRole("region", { name: "Weekly limit" });
    await expect(weekly).toContainText("23%");
    await expect(weekly).toContainText(/Resets in 4d [34]h/);
    await page.keyboard.press("Escape");
    await expect(details).not.toBeVisible();
    // A statusLine cache rename after the app starts refreshes the strip
    // without a transcript event.
    writeClaudeStatusLine(
      join(profile, "home", "claude-usage.json"),
      17,
      Date.now() + 2 * HOUR + 10 * 60_000,
    );
    await expect(strip).toHaveAccessibleName(
      "Claude usage: 5h 17% used, weekly 23% used",
    );
    // The panel open, the strip stays where it was: one, in the bar under
    // the page's card, not in the panel's header (FE-144).
    // Opened by View › New Terminal (⌃⇧`): the folded bar's "Terminal" button
    // went with 69b6ea4d.
    await app.evaluate(({ Menu }) => {
      Menu.getApplicationMenu()?.getMenuItemById("terminal-new")?.click();
    });
    const panel = page.getByRole("region", { name: "Terminal" });
    await expect(panel).toBeVisible();
    await expect(panel.getByTestId("claude-quota")).toHaveCount(0);
    await expect(strip).toHaveAccessibleName(
      "Claude usage: 5h 17% used, weekly 23% used",
    );
    // A Codex agent on screen swaps the strip for Codex's usage (FE-54)…
    await startAgent(page, "Codex");
    await expect(codex).toHaveAccessibleName(
      "Codex usage: 5h 6% used, weekly 1% used",
    );
    await expect(strip).toHaveCount(0);
    // …back to the Claude agent, Claude's again…
    await page.goBack();
    await expect(strip).toBeVisible();
    await expect(codex).toHaveCount(0);
    // …and with no agent on screen and a shell tab, none.
    await page
      .getByRole("navigation", { name: "Project" })
      .getByRole("link", { name: "Issues" })
      .click();
    await expect(strip).toHaveCount(0);
    await expect(codex).toHaveCount(0);
  } finally {
    await app.close();
    await plane.close();
    await rm(profile, { recursive: true, force: true });
  }
});

test("FE-53: with no Claude usage the strip stays hidden, and a focus refresh's expired sign-in brings it back with no numbers", async () => {
  test.skip(process.platform === "win32", "This drives a POSIX shell.");
  const plane = await startStubPlane({ projects: FE41_PROJECTS });
  plane.setBoard("ws-alpha", {
    columns: [{ key: "todo", name: "To-Do", role: "start" }],
    cards: [],
  });
  const { app, profile } = await bootOnAgentHome(plane.origin, seedAgentHome, {
    authMethod: "api_key",
    loggedIn: true,
  });
  try {
    const page = await app.firstWindow();
    await openProject(page, "Alpha");
    await startAgent(page, "Claude");
    // Claude on screen, but no subscription usage and no plan; main's
    // `unavailable` (no sign-in on this machine) is nothing to say, so no strip.
    await delay(1_500);
    await expect(page.getByTestId("claude-quota")).toHaveCount(0);
    // A refresh that answers an expired sign-in brings it back, and the
    // popover says why there are no numbers.
    await stubClaudeRefresh(app);
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect.poll(() => claudeRefreshCalls(app)).toBe(1);
    await answerClaudeRefresh(app, {
      primary: null,
      secondary: null,
      plan: null,
      authMode: null,
      at: null,
      stale: false,
      fetchedAt: Date.now(),
      error: "expired",
    });
    const strip = page.getByTestId("claude-quota");
    await expect(strip).toHaveText("expired");
    await expect(page.getByTestId("claude-quota-bar")).toHaveCount(0);
    await strip.focus();
    await page.keyboard.press("Enter");
    const details = page.getByTestId("claude-quota-details");
    await expect(details).toBeVisible();
    await expect(page.getByTestId("claude-usage-updated")).toHaveText(
      "Not updated yet",
    );
    await expect(page.getByTestId("claude-usage-plan")).toHaveCount(0);
    await expect(page.getByTestId("claude-usage-error")).toHaveText(
      "Your Claude sign-in has expired. Sign in to Claude again.",
    );
    for (const name of ["5-hour limit", "Weekly limit"]) {
      const card = details.getByRole("region", { name });
      await expect(card).toContainText("—");
      await expect(card).toContainText("No usage data yet");
    }
  } finally {
    await app.close();
    await plane.close();
    await rm(profile, { recursive: true, force: true });
  }
});

test("FE-53: refresh asks main through IPC, spins while it waits, and an error keeps the last snapshot", async () => {
  test.skip(process.platform === "win32", "This drives a POSIX shell.");
  const plane = await startStubPlane({ projects: FE41_PROJECTS });
  plane.setBoard("ws-alpha", {
    columns: [{ key: "todo", name: "To-Do", role: "start" }],
    cards: [],
  });
  const { app, profile } = await bootOnAgentHome(plane.origin, seedAgentHome, {
    subscriptionType: "team",
    authMethod: "claude.ai",
    loggedIn: true,
  });
  try {
    const page = await app.firstWindow();
    await openProject(page, "Alpha");
    await startAgent(page, "Claude");
    const strip = page.getByTestId("claude-quota");
    // No numbers yet: the plan alone keeps the strip, the cards say so.
    await expect(strip).toHaveText("—");
    await strip.click();
    const details = page.getByTestId("claude-quota-details");
    await expect(
      details.getByRole("region", { name: "5-hour limit" }),
    ).toContainText("No usage data yet");
    await page.keyboard.press("Escape");

    await stubClaudeRefresh(app);
    // ⟳ is in the popover, beside the header.
    await strip.click();
    const refresh = page.getByRole("button", { name: "Refresh Claude usage" });
    await refresh.click();
    await expect.poll(() => claudeRefreshCalls(app)).toBe(1);
    await expect(refresh).toBeDisabled();
    await expect(refresh.locator("svg")).toHaveClass(/animate-spin/);
    const now = Date.now();
    const snapshot: ClaudeUsage = {
      primary: { usedPercent: 3, windowMinutes: 300, resetsAt: now - 1_000 },
      secondary: {
        usedPercent: 0,
        windowMinutes: 10080,
        resetsAt: now + (4 * 24 + 6) * HOUR + 30 * 60_000,
      },
      plan: "team",
      authMode: "claude.ai",
      at: new Date(now).toISOString(),
      stale: false,
      source: "oauth",
      fetchedAt: now,
      error: null,
    };
    await answerClaudeRefresh(app, snapshot);
    await expect(refresh).toBeEnabled();
    await expect(refresh.locator("svg")).not.toHaveClass(/animate-spin/);
    await expect(page.getByTestId("claude-usage-plan")).toHaveText("Team");
    await expect(page.getByTestId("claude-usage-updated")).toHaveText(
      "Updated just now",
    );
    const fiveHour = details.getByRole("region", { name: "5-hour limit" });
    await expect(fiveHour).toContainText("3%");
    await expect(fiveHour).toContainText("Resets now");
    const weekly = details.getByRole("region", { name: "Weekly limit" });
    await expect(weekly).toContainText("0%");
    await expect(weekly).toContainText("Resets in 4d 6h");
    await expect(page.getByTestId("claude-usage-error")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(strip).toHaveText("3% resets now", { useInnerText: true });

    // A failed refresh: main answers the last snapshot with `error`.
    await strip.click();
    await refresh.click();
    await expect.poll(() => claudeRefreshCalls(app)).toBe(2);
    await answerClaudeRefresh(app, {
      ...snapshot,
      at: new Date(now - 5 * HOUR).toISOString(),
      stale: true,
      fetchedAt: Date.now(),
      error: "expired",
    });
    await expect(strip).toHaveAccessibleName(
      "Claude usage: 5h 3% used, weekly 0% used",
    );
    await expect(page.getByTestId("claude-usage-updated")).toHaveText(
      "Updated 5h ago (last known)",
    );
    await expect(page.getByTestId("claude-usage-error")).toHaveText(
      "Your Claude sign-in has expired. Sign in to Claude again. Showing the last known usage.",
    );
    await expect(fiveHour).toContainText("3%");

    // Nothing at all to show: the strip goes.
    await refresh.click();
    await expect.poll(() => claudeRefreshCalls(app)).toBe(3);
    await answerClaudeRefresh(app, null);
    await expect(strip).toHaveCount(0);
  } finally {
    await app.close();
    await plane.close();
    await rm(profile, { recursive: true, force: true });
  }
});

test("FE-46: new and resumed Claude launches install the default statusLine bridge and update the strip", async () => {
  test.skip(process.platform === "win32", "This drives a POSIX shell.");
  const plane = await startStubPlane({ projects: FE41_PROJECTS });
  plane.setBoard("ws-alpha", {
    columns: [{ key: "todo", name: "To-Do", role: "start" }],
    cards: [],
  });
  const { app, profile } = await bootOnAgentHome(
    plane.origin,
    seedAgentHome,
    { loggedIn: true, subscriptionType: "pro", authMethod: "claude.ai" },
    true,
  );
  try {
    const page = await app.firstWindow();
    await openProject(page, "Alpha");
    // The conversation resumed below is on the rail once pulled (FE-112).
    await pullThroughMain(page, ["claude"]);
    await startAgent(page, "Claude");
    // The agent runs full size in the main view; the strip stays in the bar.
    const strip = page.getByTestId("claude-quota");
    await expect(strip).toHaveAccessibleName(
      "Claude usage: 5h 19% used, weekly 23% used",
    );
    // Resumed in a terminal: its row opens the chat, Terminal the pty (FE-62).
    await resumeClaudeInTerminal(page, "Flaky login test");
    await expect(strip).toHaveAccessibleName(
      "Claude usage: 5h 31% used, weekly 23% used",
    );
    const launches = (
      await readFile(join(profile, "claude-launches.jsonl"), "utf8")
    )
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(launches.map((launch) => launch.used)).toEqual([19, 31]);
    expect(launches[0].settings.statusLine.command).toContain(
      "claude-usage.cjs",
    );
    expect(launches[1].args).toContain("--resume");
    await strip.click();
    await expect(
      page
        .getByTestId("claude-quota-details")
        .getByRole("region", { name: "5-hour limit" }),
    ).toContainText("31%");
  } finally {
    await app.close();
    await plane.close();
    await rm(profile, { recursive: true, force: true });
  }
});

test("BE-11/D4: a shell from before the app counts as running only while a process holds its output", async () => {
  test.skip(process.platform === "win32", "This reads Unix open files.");
  const home = await tempDir("lanew-alive-home-");
  const folder = join(await tempDir("lanew-alive-project-"), "repo");
  const tmp = await tempDir("lanew-alive-tmp-");
  const { tasks } = await seedBackgroundTasks(home, folder, tmp);
  const count = (since: number) =>
    runningBackgroundCount(home, folder, CLAUDE_BG_ID, since, [tmp]);
  // Started in this run of the app: the shell and the monitor, as before.
  expect(await count(0)).toBe(2);
  // Started before it, and nobody holds its output: it died with the app.
  const restart = Date.now() + 60_000;
  expect(await count(restart)).toBe(1);
  // A process still writes it: it outlived the app, and still runs.
  const output = await open(join(tasks, "bgrun01.output"), "a");
  const shell = spawn("sleep", ["60"], {
    detached: true,
    stdio: ["ignore", output.fd, output.fd],
  });
  try {
    await expect.poll(() => count(restart)).toBe(2);
  } finally {
    shell.kill("SIGKILL");
    await output.close();
  }
});

test("FE-43: stop refuses unsafe tasks and kills only the detached shell group", async () => {
  const home = await tempDir("lanew-stop-home-");
  const folder = join(await tempDir("lanew-stop-project-"), "repo");
  const tmp = await tempDir("lanew-stop-tmp-");
  const { tasks } = await seedBackgroundTasks(home, folder, tmp);
  const stop = (task: string, roots = [tmp]) =>
    stopBackgroundTask(home, folder, CLAUDE_BG_ID, task, roots);
  await expect(stop("nosuch1")).rejects.toThrow(/no such task/);
  await expect(stop("bgfail1")).rejects.toThrow(/not running/);
  await expect(stop("agbg01")).rejects.toThrow(/Only a shell or a monitor/);
  // No process runs it here: never a guess (FE-56/D1).
  await expect(stop("bgmon01")).rejects.toThrow(/Could not tell/);
  await expect(
    stop("bgrun01", [await tempDir("lanew-stop-outside-")]),
  ).rejects.toThrow(/outside/);
  expect(await stop("bgrun01")).toEqual({ stopped: 0 });
  const output = await open(join(tasks, "bgrun01.output"), "a");
  const serverCode =
    "require('node:http').createServer((req,res)=>res.end('ok')).listen(0,'127.0.0.1',function(){console.log('PORT:'+this.address().port)})";
  const shell = spawn(
    "sh",
    [
      "-c",
      '"$1" -e "$2" & sleep 60 & wait',
      "fixture",
      process.execPath,
      serverCode,
    ],
    { detached: true, stdio: ["ignore", output.fd, output.fd] },
  );
  const other = spawn("sleep", ["60"], { stdio: "ignore" });
  const ended = new Promise((resolve) => shell.once("exit", resolve));
  try {
    await expect
      .poll(() => {
        try {
          return execFileSync(
            "lsof",
            ["-t", "--", join(tasks, "bgrun01.output")],
            { encoding: "utf8" },
          ).includes(String(shell.pid));
        } catch {
          return false;
        }
      })
      .toBe(true);
    let port = 0;
    await expect
      .poll(async () => {
        port = Number(
          /PORT:(\d+)/.exec(
            await readFile(join(tasks, "bgrun01.output"), "utf8"),
          )?.[1],
        );
        return port;
      })
      .toBeGreaterThan(0);
    expect((await fetch(`http://127.0.0.1:${port}`)).status).toBe(200);
    // The test itself holds the output too: its own group must be excluded.
    expect((await stop("bgrun01")).stopped).toBeGreaterThanOrEqual(2);
    await ended;
    expect(shell.signalCode).toBe("SIGTERM");
    await expect(fetch(`http://127.0.0.1:${port}`)).rejects.toThrow();
    expect(() => {
      if (other.pid === undefined)
        throw new Error("No outsider process started");
      process.kill(other.pid, 0);
    }).not.toThrow();
    const transcript = join(
      home,
      ".claude",
      "projects",
      claudeProjectDir(folder),
      `${CLAUDE_BG_ID}.jsonl`,
    );
    await appendFile(
      transcript,
      `${JSON.stringify({ type: "user", timestamp: new Date().toISOString(), message: { content: "<task-notification><task-id>bgrun01</task-id><status>failed</status><summary>Background command failed with exit code 144</summary></task-notification>" } })}\n`,
    );
    expect(
      (await readBackgroundTasks(home, folder, CLAUDE_BG_ID)).find(
        (task) => task.id === "bgrun01",
      ),
    ).toMatchObject({
      status: "killed",
      exitCode: 144,
      summary: "Background command failed with exit code 144",
    });
  } finally {
    try {
      if (shell.pid !== undefined) process.kill(-shell.pid, "SIGKILL");
    } catch {
      /* already stopped */
    }
    other.kill("SIGKILL");
    await output.close();
  }
});

test("FE-43: SIGKILL releases the port when a child ignores TERM and closes output", async () => {
  const home = await tempDir("lanew-stop-fallback-home-");
  const folder = join(await tempDir("lanew-stop-fallback-project-"), "repo");
  const tmp = await tempDir("lanew-stop-fallback-tmp-");
  const { tasks } = await seedBackgroundTasks(home, folder, tmp);
  const path = join(tasks, "bgrun01.output");
  const output = await open(path, "a");
  const code =
    "const fs=require('node:fs');process.on('SIGTERM',()=>{fs.closeSync(1);fs.closeSync(2)});require('node:http').createServer((req,res)=>res.end('ok')).listen(0,'127.0.0.1',function(){console.log('PORT:'+this.address().port)})";
  const shell = spawn(
    "sh",
    ["-c", '"$1" -e "$2" & wait', "fixture", process.execPath, code],
    { detached: true, stdio: ["ignore", output.fd, output.fd] },
  );
  const other = spawn("sleep", ["60"], { detached: true, stdio: "ignore" });
  try {
    let port = 0;
    await expect
      .poll(async () => {
        port = Number(/PORT:(\d+)/.exec(await readFile(path, "utf8"))?.[1]);
        return port;
      })
      .toBeGreaterThan(0);
    expect((await fetch(`http://127.0.0.1:${port}`)).status).toBe(200);
    expect(
      (await stopBackgroundTask(home, folder, CLAUDE_BG_ID, "bgrun01", [tmp]))
        .stopped,
    ).toBeGreaterThanOrEqual(2);
    await expect
      .poll(async () => {
        try {
          await fetch(`http://127.0.0.1:${port}`);
          return false;
        } catch {
          return true;
        }
      })
      .toBe(true);
    expect(() => {
      if (other.pid === undefined)
        throw new Error("No outsider process started");
      process.kill(other.pid, 0);
    }).not.toThrow();
    // Identical task IDs in another transcript do not inherit the stopped marker.
    const otherHome = await tempDir("lanew-stop-other-home-");
    await seedBackgroundTasks(otherHome, folder, tmp);
    const transcript = join(
      otherHome,
      ".claude",
      "projects",
      claudeProjectDir(folder),
      `${CLAUDE_BG_ID}.jsonl`,
    );
    await appendFile(
      transcript,
      `${JSON.stringify({ type: "user", timestamp: new Date().toISOString(), message: { content: "<task-notification><task-id>bgrun01</task-id><status>failed</status><summary>Failed</summary></task-notification>" } })}\n`,
    );
    expect(
      (await readBackgroundTasks(otherHome, folder, CLAUDE_BG_ID)).find(
        (task) => task.id === "bgrun01",
      )?.status,
    ).toBe("failed");
  } finally {
    try {
      if (shell.pid !== undefined) process.kill(-shell.pid, "SIGKILL");
    } catch {
      /* already stopped */
    }
    other.kill("SIGKILL");
    await output.close();
  }
});

/**
 * A stand-in Claude CLI for conversation `CLAUDE_BG_ID`: it starts the
 * fixture's Monitor command the way the CLI does — its own group,
 * `eval '<command>'` — and prints that group's pid.
 */
async function standInCli(dir: string) {
  const code =
    "const c=require('node:child_process').spawn('sh',['-c',\"eval 'tail -f log' < /dev/null\"],{detached:true,stdio:'ignore',cwd:process.argv[1]});process.stdout.write(c.pid+'\\n');setInterval(()=>{},1e6)";
  const cli = spawn(
    process.execPath,
    ["-e", code, dir, "--resume", CLAUDE_BG_ID],
    { stdio: ["ignore", "pipe", "ignore"] },
  );
  const pid = await new Promise<number>((resolve, reject) => {
    let said = "";
    setTimeout(() => {
      cli.kill("SIGKILL");
      reject(new Error(`The stand-in CLI said no pid: ${said}`));
    }, 10_000);
    cli.stdout?.on("data", (chunk) => {
      said += String(chunk);
      const line = /^(\d+)$/m.exec(said);
      if (line) resolve(Number(line[1]));
    });
    cli.once("exit", () =>
      reject(new Error(`The stand-in CLI exited: ${said}`)),
    );
  });
  return { cli, pid };
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

test("FE-56: a monitor's group is found under its CLI, shown as its pid, and stopped without the CLI", async () => {
  test.skip(process.platform === "win32", "This drives Unix process groups.");
  const home = await tempDir("lanew-mon-home-");
  const folder = join(await tempDir("lanew-mon-project-"), "repo");
  const tmp = await tempDir("lanew-mon-tmp-");
  await seedBackgroundTasks(home, folder, tmp);
  const cwd = await tempDir("lanew-mon-cwd-");
  await writeFile(join(cwd, "log"), "");
  const pids = async () =>
    Object.fromEntries(
      (
        await readBackgroundTasksWithPids(home, folder, CLAUDE_BG_ID, [tmp])
      ).map((task) => [task.id, task.pid]),
    );
  const clis: ReturnType<typeof spawn>[] = [];
  const monitors: number[] = [];
  try {
    // No process yet: no pid for anyone.
    expect(await pids()).toMatchObject({ bgmon01: null, bgrun01: null });

    const first = await standInCli(cwd);
    clis.push(first.cli);
    monitors.push(first.pid);
    await expect.poll(async () => (await pids()).bgmon01).toBe(first.pid);
    // An agent and a finished task never carry one.
    expect(await pids()).toMatchObject({ agbg01: null, bgfail1: null });

    expect(
      (await stopBackgroundTask(home, folder, CLAUDE_BG_ID, "bgmon01", [tmp]))
        .stopped,
    ).toBeGreaterThanOrEqual(1);
    await expect.poll(() => alive(first.pid)).toBe(false);
    expect(first.cli.exitCode).toBeNull();
    expect(alive(first.cli.pid ?? 0)).toBe(true);

    // Two processes for one monitor: no pid, and Stop refuses.
    for (let n = 0; n < 2; n++) {
      const next = await standInCli(cwd);
      clis.push(next.cli);
      monitors.push(next.pid);
    }
    await expect.poll(async () => (await pids()).bgmon01).toBeNull();
    await expect(
      stopBackgroundTask(home, folder, CLAUDE_BG_ID, "bgmon01", [tmp]),
    ).rejects.toThrow(/Could not tell/);
    expect(monitors.slice(1).every(alive)).toBe(true);
  } finally {
    for (const pid of monitors)
      try {
        process.kill(-pid, "SIGKILL");
      } catch {
        /* already stopped */
      }
    for (const cli of clis) cli.kill("SIGKILL");
  }
});

// ── FE-112: Lanework's own session store, and the Pull ─────────────────────

/**
 * A profile whose Alpha project is linked to a folder, and a fake agent home
 * holding `seedAgentHome`'s Claude and Codex conversations for it: on disk,
 * and not in Lanework until a Pull reads them in.
 */
async function sessionsProfile(origin: string) {
  const profile = await mkdtemp(join(tmpdir(), "lanew-fe112-"));
  const home = join(profile, "home");
  const repo = await realpath(await mkdtemp(join(tmpdir(), "lanew-repo-")));
  await mkdir(home, { recursive: true });
  await seedCredential(home, origin);
  const previous = process.env.LANEWORK_HOME;
  process.env.LANEWORK_HOME = home;
  await writeFolders(
    {
      machineId: "test-machine",
      userId: "test-user",
      apiUrl: origin,
      name: "test-machine",
      secret: "lw_mch_test-secret",
      owner: null,
    } satisfies MachineRecord,
    "alpha",
    [repo],
  );
  if (previous === undefined) delete process.env.LANEWORK_HOME;
  else process.env.LANEWORK_HOME = previous;
  const agentHome = join(profile, "agent-home");
  await seedAgentHome(agentHome, repo);
  return {
    profile,
    home,
    repo,
    agentHome,
    transcript: join(
      agentHome,
      ".claude",
      "projects",
      claudeProjectDir(repo),
      `${CLAUDE_ID}.jsonl`,
    ),
  };
}

/** The app on `seeded`'s profile, both CLIs "installed"; again for a relaunch. */
function bootSessions(
  seeded: { profile: string; home: string; agentHome: string },
  origin: string,
  extra: Record<string, string> = {},
) {
  return electron.launch({
    args: [process.cwd()],
    env: {
      ...launchEnv({
        profile: seeded.profile,
        home: seeded.home,
        apiUrl: origin,
      }),
      LANEWORK_TERMINAL_SHELL: "/bin/sh",
      LANEWORK_TEST_AGENT_HOME: seeded.agentHome,
      LANEWORK_TERMINAL_AGENTS: "claude,codex",
      ...extra,
    },
  });
}

/** The rail's Sessions group. */
const sessionsGroup = (page: Page) =>
  page.getByRole("navigation", { name: "Sessions" });

/** Its conversation rows, either CLI's: both read "Open “…”" (FE-98). */
const conversationRows = (page: Page) =>
  sessionsGroup(page).getByRole("button", { name: /^Open “/ });

/**
 * Pull through the Sessions group's … menu, `item` one of its entries.
 *
 * Resolves once the menu is back in the header, which is when the Pull
 * ended; the caller waits for the rows it expects.
 */
async function pullFrom(page: Page, item: string) {
  // ⚠️ An empty group's own button is named "Pull sessions" too: the menu's
  // trigger is the one with a popup.
  const trigger = sessionsGroup(page)
    .getByRole("button", { name: "Pull sessions", exact: true })
    .and(page.locator('[aria-haspopup="menu"]'));
  await trigger.click();
  await page.getByRole("menuitem", { name: item, exact: true }).click();
  // Its place is the Pull's progress and Cancel until it ends.
  await expect(trigger).toBeVisible({ timeout: 15_000 });
}

/** What main lists for Alpha: Lanework's store, as the rail reads it. */
const mainLists = (page: Page) =>
  page.evaluate(() =>
    (
      window as unknown as { desktop: { terminal: DesktopTerminalApi } }
    ).desktop.terminal.agentSessions("ws-alpha"),
  );

const exists = (path: string) =>
  stat(path).then(
    () => true,
    () => false,
  );

test.describe("FE-112: the rail lists Lanework's own sessions; a Pull reads a CLI's in", () => {
  test.skip(process.platform === "win32", "These drive a POSIX shell.");

  const board = {
    columns: [{ key: "todo", name: "To-Do", role: "start" }],
    cards: [],
  };

  test("an empty rail offers a Pull; Pull from Claude Code brings Claude's conversations in, and only those", async () => {
    const plane = await startStubPlane({ projects: FE41_PROJECTS });
    plane.setBoard("ws-alpha", board);
    const seeded = await sessionsProfile(plane.origin);
    const app = await bootSessions(seeded, plane.origin);
    try {
      const page = await app.firstWindow();
      await openProject(page, "Alpha");
      const group = sessionsGroup(page);
      // On disk, not in Lanework: main lists nothing, and the group says a
      // Pull would bring them, with a button that starts one.
      expect(await mainLists(page)).toEqual([]);
      await expect(group).toContainText("No sessions yet");
      await expect(
        group
          .getByRole("button", { name: "Pull sessions" })
          .filter({ hasText: "Pull sessions" }),
      ).toBeVisible();
      await expect(conversationRows(page)).toHaveCount(0);

      // The … menu: one entry per CLI on this machine, then all of them.
      await group
        .getByRole("button", { name: "Pull sessions", exact: true })
        .and(page.locator('[aria-haspopup="menu"]'))
        .click();
      await expect(page.getByRole("menuitem")).toHaveText([
        "Pull from Claude Code",
        "Pull from Codex",
        "Pull all",
      ]);
      await page.keyboard.press("Escape");

      await pullFrom(page, "Pull from Claude Code");
      await openSessions(page);
      await expect(
        group.getByRole("button", { name: claudeRowName("Flaky login test") }),
      ).toBeVisible();
      await expect(group).not.toContainText("No sessions yet");
      // Codex's was not asked for.
      await expect(conversationRows(page)).toHaveCount(1);
      expect(
        (await mainLists(page)).map(({ agent, id }) => ({ agent, id })),
      ).toEqual([{ agent: "claude", id: CLAUDE_ID }]);
      // Kept in `<LANEWORK_HOME>/lw.db`.
      expect(await exists(join(seeded.home, "lw.db"))).toBe(true);

      await pullFrom(page, "Pull from Codex");
      await expect(
        group.getByRole("button", {
          name: claudeRowName("Settings page cleanup"),
        }),
      ).toBeVisible();
      await expect(conversationRows(page)).toHaveCount(2);
      // Pulled again, nothing doubles.
      await pullFrom(page, "Pull all");
      await expect(conversationRows(page)).toHaveCount(2);
    } finally {
      await app.close();
      await plane.close();
      await removeProfile(seeded.profile);
    }
  });

  test("a conversation Lanework starts is on the rail without a Pull; the CLI's own are not", async () => {
    const plane = await startStubPlane({ projects: FE41_PROJECTS });
    plane.setBoard("ws-alpha", board);
    const seeded = await sessionsProfile(plane.origin);
    // A stand-in Claude that writes the conversation main named
    // (`--session-id`) as the real one does: each line typed is a prompt and
    // its closed turn.
    const claudeBin = join(seeded.profile, "claude-writes.sh");
    await writeFile(
      claudeBin,
      `#!/bin/sh
id=""
while [ $# -gt 0 ]; do
  [ "$1" = "--session-id" ] && id="$2"
  shift
done
file='${join(seeded.agentHome, ".claude", "projects", claudeProjectDir(seeded.repo))}/'"$id.jsonl"
echo claude-started
while IFS= read -r line; do
  [ "$line" = "/exit" ] && exit 0
  printf '{"type":"user","cwd":"%s","message":{"role":"user","content":"%s"}}\\n{"type":"system","subtype":"turn_duration"}\\n' "$PWD" "$line" >> "$file"
  echo "claude-heard-$line"
done
`,
      { mode: 0o755 },
    );
    const app = await bootSessions(seeded, plane.origin, {
      LANEWORK_CLAUDE_BIN: claudeBin,
    });
    try {
      const page = await app.firstWindow();
      await openProject(page, "Alpha");
      await startAgent(page, "Claude");
      const view = page.getByRole("region", { name: /^Claude — / });
      await expect(view.locator(".xterm-rows")).toContainText("claude-started");
      await view.locator(".xterm").click();
      await page.keyboard.type("Read the readme");
      await page.keyboard.press("Enter");
      await expect(view.locator(".xterm-rows")).toContainText(
        "claude-heard-Read the readme",
      );

      // Listed once its first prompt is in — no Pull.
      const group = sessionsGroup(page);
      await expect(
        group.getByRole("button", { name: claudeRowName("Read the readme") }),
      ).toBeVisible();
      // Only it: the seeded ones are the CLI's until a Pull reads them in.
      await expect(conversationRows(page)).toHaveCount(1);
      await expect(
        group.getByRole("button", { name: claudeRowName("Flaky login test") }),
      ).toHaveCount(0);
      await expect(group).not.toContainText("No sessions yet");
    } finally {
      await app.close();
      await plane.close();
      await removeProfile(seeded.profile);
    }
  });

  test("a name and a pin given in Lanework, and what a Pull read, outlive a relaunch", async () => {
    const plane = await startStubPlane({ projects: FE41_PROJECTS });
    plane.setBoard("ws-alpha", board);
    const seeded = await sessionsProfile(plane.origin);
    let app = await bootSessions(seeded, plane.origin);
    try {
      let page = await app.firstWindow();
      await openProject(page, "Alpha");
      await pullFrom(page, "Pull all");
      await openSessions(page);
      const claude = () =>
        sessionsGroup(page).getByRole("button", {
          name: claudeRowName("Login fix"),
        });
      await sessionsGroup(page)
        .getByRole("button", { name: claudeRowName("Flaky login test") })
        .click({ button: "right" });
      await page.getByRole("menuitem", { name: "Rename" }).click();
      await page
        .getByRole("textbox", { name: "Session name" })
        .fill("Login fix");
      await page.getByRole("button", { name: "Save" }).click();
      await expect(claude()).toBeVisible();
      await claude().click({ button: "right" });
      await page.getByRole("menuitem", { name: "Pin" }).click();
      await expect(claude().getByLabel("Pinned")).toBeVisible();
      await expect(conversationRows(page)).toHaveCount(2);

      await app.close();
      app = await bootSessions(seeded, plane.origin);
      page = await app.firstWindow();
      await openProject(page, "Alpha");
      // No Pull this time: `lw.db` has both rows, the name and the pin.
      await expect(claude()).toBeVisible();
      await expect(claude().getByLabel("Pinned")).toBeVisible();
      await expect(conversationRows(page).first()).toHaveAccessibleName(
        claudeRowName("Login fix"),
      );
      await expect(
        sessionsGroup(page).getByRole("button", {
          name: claudeRowName("Settings page cleanup"),
        }),
      ).toBeVisible();
      await expect(conversationRows(page)).toHaveCount(2);
      await expect(sessionsGroup(page)).not.toContainText("No sessions yet");
    } finally {
      await app.close();
      await plane.close();
      await removeProfile(seeded.profile);
    }
  });

  test("agent-sessions.json is carried into lw.db on the first launch, then deleted; a Pull shows its names and pins", async () => {
    const plane = await startStubPlane({ projects: FE41_PROJECTS });
    plane.setBoard("ws-alpha", board);
    const seeded = await sessionsProfile(plane.origin);
    // As FE-24 … FE-111 left it: a name and a pin, by `agent:id`.
    const legacy = join(seeded.home, "agent-sessions.json");
    await writeFile(
      legacy,
      JSON.stringify({
        v: 1,
        marks: {
          [`claude:${CLAUDE_ID}`]: {
            name: "Kept from before",
            pinnedAt: 1_000,
          },
        },
      }),
    );
    const app = await bootSessions(seeded, plane.origin);
    try {
      const page = await app.firstWindow();
      await openProject(page, "Alpha");
      // A mark alone lists nothing: the conversation is the CLI's until a
      // Pull reads it in.
      expect(await mainLists(page)).toEqual([]);
      await expect(conversationRows(page)).toHaveCount(0);
      // Carried over on the store's first open, which that listing was at
      // the latest, then deleted.
      expect(await exists(legacy)).toBe(false);

      await pullFrom(page, "Pull all");
      await openSessions(page);
      const claude = sessionsGroup(page).getByRole("button", {
        name: claudeRowName("Kept from before"),
      });
      await expect(claude).toBeVisible();
      await expect(claude.getByLabel("Pinned")).toBeVisible();
      await expect(conversationRows(page).first()).toHaveAccessibleName(
        claudeRowName("Kept from before"),
      );
      await expect(
        sessionsGroup(page).getByRole("button", {
          name: claudeRowName("Settings page cleanup"),
        }),
      ).toBeVisible();
      // Never written back.
      expect(await exists(legacy)).toBe(false);
    } finally {
      await app.close();
      await plane.close();
      await removeProfile(seeded.profile);
    }
  });

  test("Remove from Lanework leaves the transcript, and a Pull brings it back; Delete transcript deletes it for good", async () => {
    const plane = await startStubPlane({ projects: FE41_PROJECTS });
    plane.setBoard("ws-alpha", board);
    const seeded = await sessionsProfile(plane.origin);
    const app = await bootSessions(seeded, plane.origin);
    try {
      const page = await app.firstWindow();
      await openProject(page, "Alpha");
      const group = sessionsGroup(page);
      const claude = group.getByRole("button", {
        name: claudeRowName("Flaky login test"),
      });
      await pullFrom(page, "Pull from Claude Code");
      await openSessions(page);
      await expect(claude).toBeVisible();
      // Pinned first: the pin goes with the row.
      await claude.click({ button: "right" });
      await page.getByRole("menuitem", { name: "Pin" }).click();
      await expect(claude.getByLabel("Pinned")).toBeVisible();

      // Remove: nothing is lost, so nothing is asked. Off the rail at once;
      // the CLI keeps its transcript.
      await claude.click({ button: "right" });
      await page
        .getByRole("menuitem", { name: "Remove from Lanework" })
        .click();
      await expect(page.getByRole("alertdialog")).toHaveCount(0);
      await expect(claude).toHaveCount(0);
      await expect(group).toContainText("No sessions yet");
      expect(await mainLists(page)).toEqual([]);
      expect(await exists(seeded.transcript)).toBe(true);

      // A Pull finds it again, as the CLI has it: no pin.
      await pullFrom(page, "Pull from Claude Code");
      await expect(claude).toBeVisible();
      await expect(claude.getByLabel("Pinned")).toHaveCount(0);

      // Delete transcript asks first, and says Remove is the gentler one.
      await claude.click({ button: "right" });
      await page.getByRole("menuitem", { name: "Delete transcript…" }).click();
      const dialog = page.getByRole("alertdialog");
      await expect(dialog).toContainText(
        "Delete the transcript of “Flaky login test”?",
      );
      await expect(dialog).toContainText("Remove from Lanework");
      await dialog.getByRole("button", { name: "Cancel" }).click();
      await expect(claude).toBeVisible();
      expect(await exists(seeded.transcript)).toBe(true);

      await claude.click({ button: "right" });
      await page.getByRole("menuitem", { name: "Delete transcript…" }).click();
      await dialog
        .getByRole("button", { name: "Delete transcript", exact: true })
        .click();
      await expect(dialog).toBeHidden();
      await expect(claude).toHaveCount(0);
      expect(await exists(seeded.transcript)).toBe(false);
      // Gone for good: a Pull has nothing to find.
      await pullFrom(page, "Pull from Claude Code");
      await expect(conversationRows(page)).toHaveCount(0);
      await expect(group).toContainText("No sessions yet");
    } finally {
      await app.close();
      await plane.close();
      await removeProfile(seeded.profile);
    }
  });
});
