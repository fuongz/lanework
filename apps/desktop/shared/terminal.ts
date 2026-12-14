// The terminal panel's contract: what the renderer may ask of the pty host,
// and what comes back.
//
// NOTE: The renderer never names a command, a shell or a folder. It names a
// project, and main resolves the folder a terminal opens in from the links
// it wrote down itself; the host picks the shell from the environment. A
// compromised renderer can type into a terminal it was shown, which is what a
// terminal is for. It cannot start one somewhere else.

import type { Permission } from "./conversation";
import type { HarnessAgent } from "./harness";
import { staleSentence } from "./projects";
import type { UsageHistory } from "./usage-forecast";

/**
 * What a tab is opened as: a plain shell, or a shell with an agent's CLI typed
 * into it (the + menu).
 *
 * NOTE: A name, never a command. The renderer picks one of these; the host
 * maps it to the one CLI it stands for, so no command line ever crosses from
 * the page (FE-19/D8).
 */
export const TERMINAL_KINDS = ["shell", "claude", "codex", "opencode"] as const;
export type TerminalKind = (typeof TERMINAL_KINDS)[number];

/** The kinds that are an agent's CLI, offered where this machine has it. */
export type TerminalAgent = Exclude<TerminalKind, "shell">;
export const TERMINAL_AGENTS: readonly TerminalAgent[] = [
  "claude",
  "codex",
  "opencode",
];

export function isTerminalKind(value: unknown): value is TerminalKind {
  return (
    typeof value === "string" &&
    (TERMINAL_KINDS as readonly string[]).includes(value)
  );
}

export function isTerminalAgent(value: unknown): value is TerminalAgent {
  return (
    typeof value === "string" &&
    (TERMINAL_AGENTS as readonly string[]).includes(value)
  );
}

/**
 * The agents whose conversations the rail lists: the terminal agents, and
 * Antigravity, which runs only as a chat (BE-25). `HARNESS_AGENTS` again,
 * kept here so this module never imports `harness.ts` at run time (that one
 * imports this).
 */
export const SESSION_AGENTS: readonly HarnessAgent[] = [
  ...TERMINAL_AGENTS,
  "antigravity",
];

/** Whether `value` names an agent whose conversations the rail lists. */
export function isSessionAgent(value: unknown): value is HarnessAgent {
  return (
    typeof value === "string" &&
    (SESSION_AGENTS as readonly string[]).includes(value)
  );
}

/** One terminal, as the panel lists it. */
export interface TerminalSession {
  id: string;
  /**
   * The project it belongs to: the cloud id, or the slug when there is
   * none.
   */
  project: string;
  /** What it was opened as; an agent tab is still a shell underneath. */
  kind: TerminalKind;
  /** The shell's name for the tab: `zsh`, `bash`. */
  shell: string;
  /** Where it started, or null when the project has no folder here (`~`). */
  cwd: string | null;
  pid: number;
  /** Epoch ms. */
  createdAt: number;
  /** Set once the shell has exited; the tab stays until it is closed. */
  exit: { code: number; signal: number | null } | null;
  /**
   * The agent conversation this tab is on now.
   *
   * The one it resumed, or a new Claude tab's `--session-id`, then kept up to
   * date by main as the CLI moves (`/clear`, `/resume`, a new Codex's first
   * rollout). Null for a shell, or a new Codex tab nobody has typed into yet.
   */
  resume: string | null;
  /**
   * The card this tab was started to work: its task id, or its uuid when it
   * has none.
   *
   * Null for every other tab. Set once, at spawn; which card the agent is on
   * later is {@link AgentSession.card}, read from its transcript.
   */
  card: string | null;
  /**
   * The harness instance its CLI runs as (FE-197): `claude`/`codex` for the
   * default, else an added instance's id. Null for a shell, an OpenCode tab
   * and a tab from before FE-197 (which runs on the default). Set at spawn;
   * moving a tab to another instance replaces the tab.
   */
  instance?: string | null;
}

/**
 * How an agent is briefed on the card it was handed.
 *
 * `work` it end to end, its decisions settled, or `review` the open ones with
 * the person first, then work it (FE-34/D6, the BE-14 flow).
 */
export const CARD_BRIEFS = ["work", "review"] as const;
export type CardBriefMode = (typeof CARD_BRIEFS)[number];

/**
 * What the renderer may say about the card a new agent tab is for (FE-34/D3).
 *
 * NOTE: A card's name and a mode, never words for the prompt. The host writes
 * the prompt from a fixed template, and the board comes from main's own
 * knowledge of the project. Nothing typed into the CLI crosses from the
 * page except an id {@link isCardRef} accepts.
 */
export interface CardBrief {
  /** The card's task id (`FE-34`), or its uuid when it has none. */
  card: string;
  mode: CardBriefMode;
  /**
   * What the autonomy dial (PD-08) allows this agent; absent when the
   * project's dial is not set. The host turns it into a CLI flag and fixed
   * words, never words from the page.
   */
  autonomy?: CardAutonomy;
}

/** The dial's knobs a card's agent is started with (PD-08). */
export interface CardAutonomy {
  permission: Permission;
  commit: boolean;
  toReview: boolean;
}

/**
 * The permission modes a card's agent may start in.
 *
 * NOTE: Restated, typed against `Permission`, so the pty host's bundle does
 * not take in all of `conversation.ts` for one list.
 */
const CARD_PERMISSIONS = [
  "manual",
  "acceptEdits",
  "auto",
  "bypassPermissions",
] as const satisfies readonly Permission[];

function isCardAutonomy(value: unknown): value is CardAutonomy {
  if (!value || typeof value !== "object") return false;
  const { permission, commit, toReview } = value as Record<string, unknown>;
  return (
    (CARD_PERMISSIONS as readonly unknown[]).includes(permission) &&
    typeof commit === "boolean" &&
    typeof toReview === "boolean"
  );
}

const TASK_ID = /^[A-Z]{1,6}-\d{1,5}$/;

/**
 * Whether `value` can be put in an agent's first prompt as a card: a task id
 * or a uuid.
 *
 * NOTE: The only two shapes, for the reason {@link isAgentSessionId} has one:
 * the prompt is typed into a shell, and letters, digits and dashes are
 * nothing a shell reads as syntax.
 */
export function isCardRef(value: unknown): value is string {
  return typeof value === "string" && (TASK_ID.test(value) || UUID.test(value));
}

/** Whether `value` is a board's id (the cloud project's) for a prompt. */
export function isBoardId(value: unknown): value is string {
  return typeof value === "string" && UUID.test(value);
}

export function isCardBrief(value: unknown): value is CardBrief {
  if (!value || typeof value !== "object") return false;
  const { card, mode, autonomy } = value as Record<string, unknown>;
  return (
    isCardRef(card) &&
    typeof mode === "string" &&
    (CARD_BRIEFS as readonly string[]).includes(mode) &&
    (autonomy === undefined || isCardAutonomy(autonomy))
  );
}

/**
 * An agent's first prompt for a card it was handed (FE-34/D3).
 *
 * NOTE: FIXED words around two ids. In a terminal tab the host types it, and
 * the renderer only names the mode and the card; a chat started for a card
 * (FE-173) sends the same words. Kept free of quotes and `!`, so it reads the
 * same to every shell before the host quotes it.
 *
 * With `autonomy` (PD-08), two fixed sentences follow: whether to commit and
 * whether to move the card to review. Without it the prompt is exactly what
 * it was before the dial, so the repo's own rules decide both.
 */
export function cardPrompt(
  mode: CardBriefMode,
  boardId: string,
  card: string,
  autonomy?: CardAutonomy,
  stale: readonly string[] = [],
): string {
  const work =
    "set_status processing, implement every ticked decision, prove each verify item before ticking it, and call checkpoint after each item you finish. If the card has streams, you are the lead: run its dispatch wave by wave, one sub-agent per stream in its own worktree given its brief as is, then merge each wave, re-run and tick that stream's verify items, checkpoint once per wave, and run the untagged verify items last. Follow the AGENTS.md and CLAUDE.md of this repo.";
  const prompt =
    mode === "review"
      ? `Review lanework card ${card} on board ${boardId} with me first: get_review it, ask me about every open decision, and record my answers with review_card. Once it answers ready, work the card end to end: ${work}`
      : `Work lanework card ${card} on board ${boardId} end to end. get_review it first. If a decision is still open, stop and review it with me before writing any code. Otherwise ${work}`;
  // BE-33: verify items whose code changed after they were ticked.
  const rerun = stale.length ? ` ${staleSentence(stale)}` : "";
  if (!autonomy) return `${prompt}${rerun}`;
  const commit = autonomy.commit
    ? "When it is verified, commit it locally; never push."
    : "Do not commit; leave the changes uncommitted for me.";
  const toReview = autonomy.toReview
    ? "Once every verify item is proven, move the card to the review lane with set_status."
    : "Leave the card in processing; do not move it to review.";
  return `${prompt}${rerun} ${commit} ${toReview}`;
}

/**
 * The conductor that started a session with `sessions.start` (FE-128), the
 * project it did so in, and whether the user may work in it.
 */
export interface SessionLauncher {
  conductor: string;
  project: string;
  /**
   * The user may send to it, stop it and answer its permissions. False by
   * default: the session is the conductor's, and the user sees it
   * read-only. Only that conductor changes it (`sessions.access`).
   */
  userAccess: boolean;
}

/**
 * Whether the user may act on a session: send to it, stop it, answer its
 * permissions. Every session but one a conductor started without granting
 * access.
 */
export function userMayAct(
  launchedBy: SessionLauncher | null | undefined,
): boolean {
  return !launchedBy || launchedBy.userAccess;
}

/**
 * Whether a conductor keeps the user out of a session: it started the
 * session, has not let them in, and is still one of the project's
 * conductors (`kept`). This is the one rule main gates the user's calls
 * with (`managerOf`) and sends the page as `managed`.
 *
 * NOTE: A session whose conductor is gone is the user's again: nobody is
 * left to let them in, or to answer what it asks.
 */
export function isManaged(
  launchedBy: SessionLauncher | null | undefined,
  kept: (launcher: SessionLauncher) => boolean,
): boolean {
  return !!launchedBy && !userMayAct(launchedBy) && kept(launchedBy);
}

/**
 * Whether the user may act on a session as the page has it (a rail row, a
 * conversation read): main's `managed` when it says, else what
 * `launchedBy` alone says. Every control the page shows or hides for a
 * conductor's session (Allow/Deny, the composer, Stop, the island, the
 * read-only notice) asks this, so none of them disagrees with main.
 *
 * NOTE: Without `managed` the conductor is taken to be kept, as main takes
 * one it cannot look up: a control shown that main refuses is worse than
 * one shown a moment late.
 */
export function userMayActOn(
  session:
    | { launchedBy?: SessionLauncher | null; managed?: boolean }
    | null
    | undefined,
): boolean {
  if (typeof session?.managed === "boolean") return !session.managed;
  return userMayAct(session?.launchedBy);
}

/**
 * One conversation an agent's CLI kept on disk for a project's folder.
 *
 * What the rail's Agents group lists, and what a click resumes.
 */
export interface AgentSession {
  /**
   * The CLI's own conversation id: a UUID, or OpenCode's `ses_…`
   * ({@link isAgentSessionIdOf}).
   */
  id: string;
  /**
   * Its CLI. Antigravity's has no terminal record (BE-25): no PTY tab, no
   * transcript for the facts, files or workspace the terminal agents have.
   */
  agent: HarnessAgent;
  /** What the rail shows: the name given in Lanework, else `cliTitle`. */
  title: string;
  /**
   * Its title as the CLI named it, or its first prompt.
   *
   * Kept beside `title` so a rename can be undone back to it.
   */
  cliTitle: string;
  /** When it was last written to, ISO. */
  updatedAt: string;
  /** When it was pinned, epoch ms, or null. */
  pinnedAt: number | null;
  /**
   * The conductor (a team lead, by id) whose own conversation this is in
   * this project (FE-95), or null. The rail lists it under Conductors, not
   * under Agents.
   */
  conductor: string | null;
  /**
   * The conductor whose own conversation it was until it let it go
   * (FE-210: /clear, Reset, Wrap up): its panel lists it with its chats,
   * and the rail leaves it out of Agents while that conductor is there.
   */
  formerConductor?: string;
  /**
   * The conductor that started it with `sessions.start` (FE-128), and the
   * project it did so in. Such a session is the conductor's own: the rail
   * hides it from Agents. Absent for any session the user started. Without
   * `userAccess`, the user sees it read-only ({@link userMayAct}).
   */
  launchedBy?: SessionLauncher;
  /**
   * A step of a conductor's chain (FE-180): its chain's row in the
   * conductor's chat stands for it, so the rail and the conductor's
   * Sessions panel leave it out.
   */
  chainStep?: boolean;
  /**
   * Main's word on whether `launchedBy`'s conductor keeps the user out now
   * ({@link isManaged}): set on every row with `launchedBy`. False once that
   * conductor is gone. Read through {@link userMayActOn}.
   */
  managed?: boolean;
  /**
   * The agents a thread ran on, oldest first, each once: set only when an
   * in-place handoff joined sessions of more than one agent into this row.
   */
  agents?: HarnessAgent[];
  /**
   * Whether its agent is thinking or working right now: a turn is open in
   * the transcript.
   *
   * Not "was written lately": opening a conversation writes to it too.
   */
  working: boolean;
  /**
   * The card its agent last named to the Lanework MCP.
   *
   * Read only while it is working; null otherwise, or when it never named
   * one.
   */
  card: AgentCard | null;
  /** The agents it spawned, newest first; none for most. */
  subagents: AgentSubagent[];
  /** How many tasks it started in the background; Claude only. */
  background: BackgroundCount;
}

/**
 * A conversation archived in its CLI's own archive.
 *
 * Codex's `archived_sessions/`, or the folder Lanework moves Claude's to.
 * Listed in Settings → Project → Archived, never on the rail (FE-72/D2).
 */
export interface ArchivedAgentSession {
  id: string;
  agent: TerminalAgent;
  /** The name given in Lanework, else the CLI's title or first prompt. */
  title: string;
  /** When it was last written to, ISO. */
  updatedAt: string;
}

/** A conversation's background tasks, counted for the rail. */
export interface BackgroundCount {
  running: number;
  total: number;
}

/**
 * What a background task is: a shell `Bash` left running, an agent that runs
 * on its own, a `Monitor` watching a stream, or a `Workflow` run of many
 * agents.
 */
export type BackgroundTaskKind = "shell" | "agent" | "monitor" | "workflow";

/**
 * Where a background task stands.
 *
 * `lost`: its conversation stopped long ago and no notification ever came;
 * the CLI that owned it is gone.
 */
export type BackgroundTaskStatus =
  | "running"
  | "completed"
  | "failed"
  | "killed"
  | "lost";

/**
 * A task a Claude conversation started in the background.
 *
 * Read from its transcript: the call, the id its result named, and the
 * `<task-notification>` that closed it, if one came.
 */
export interface BackgroundTask {
  /** The CLI's task id: `backgroundTaskId`, or an async agent's `agentId`. */
  id: string;
  /** The `tool_use` that started it. */
  toolUseId: string;
  kind: BackgroundTaskKind;
  /** What it was started for, as its caller described it. */
  description: string;
  /**
   * A shell's or monitor's command, cut at {@link BACKGROUND_COMMAND_MAX};
   * else null.
   */
  command: string | null;
  /** An agent's sub-agent id (`agent-<id>.jsonl`) for its viewer, or null. */
  subagentId: string | null;
  /** A workflow's run and its agents; null for any other kind. */
  workflow: WorkflowRun | null;
  status: BackgroundTaskStatus;
  /** A shell's exit code as its notification said it, else null. */
  exitCode: number | null;
  /** The notification's one-line summary, or null before one came. */
  summary: string | null;
  /** When it was started, ISO. */
  startedAt: string;
  /** When its notification came, ISO; null while running or lost. */
  endedAt: string | null;
  /**
   * The pid leading a running shell's or monitor's process group.
   *
   * Set when one process, and only one, is found for it; null otherwise.
   * Always null for an agent: it runs inside the CLI's own process.
   */
  pid: number | null;
}

/**
 * A `Workflow` run: a script that starts agents in phases, all in the
 * background (FE-01).
 *
 * Its agents are written to `<conversation>/subagents/workflows/<runId>/`,
 * never beside the conversation's other sub-agents, so the rail does not list
 * them (FE-01/D5).
 */
export interface WorkflowRun {
  /** `wf_…`, as the CLI named it ({@link isWorkflowRunId}). */
  runId: string;
  /** The script's own name (`enchat-appstore-security-audit`), or null. */
  name: string | null;
  /** Its agents by phase, in the order each phase first started one. */
  phases: WorkflowPhase[];
}

/** The agents of one phase of a workflow run. */
export interface WorkflowPhase {
  /** The phase the script gave them (`Audit`), or null for none. */
  name: string | null;
  agents: WorkflowAgent[];
}

/** One agent a workflow run started. */
export interface WorkflowAgent {
  /** The `<id>` of its `agent-<id>.jsonl`. */
  id: string;
  /** The label the script gave it (`audit:crypto-e2ee`). */
  label: string;
  /**
   * Whether it is still going: its run is running and its last word is not a
   * finished answer.
   */
  working: boolean;
  /** When it was last written to, ISO. */
  updatedAt: string;
}

const WORKFLOW_RUN_ID = /^wf_[A-Za-z0-9-]{1,64}$/;

/**
 * Whether `value` can name a workflow run's folder: `wf_` then letters,
 * digits and `-`.
 *
 * NOTE: Never a `.` or a separator, so it is one folder name and can climb
 * out of no folder.
 */
export function isWorkflowRunId(value: unknown): value is string {
  return typeof value === "string" && WORKFLOW_RUN_ID.test(value);
}

/**
 * The `subagent` an {@link AgentActivity} names for a workflow's agent:
 * `<runId>/<id>`.
 *
 * A sub-agent's own id never holds a `/`, so the two never collide.
 */
export function workflowAgentKey(runId: string, agent: string): string {
  return `${runId}/${agent}`;
}

/** Whether an activity's `subagent` is a workflow's agent's. */
export function isWorkflowAgentKey(subagent: string | null): boolean {
  return subagent?.includes("/") ?? false;
}

/** The most of a shell's command a task carries, in characters. */
export const BACKGROUND_COMMAND_MAX = 4 * 1024;

/** The most of a task's output one read sends, in bytes, from its end. */
export const BACKGROUND_OUTPUT_MAX = 64 * 1024;

/**
 * The end of a background shell's output, escape codes stripped (FE-42/D5).
 *
 * `missing`: the CLI's file is gone, or never was where it said.
 */
export interface BackgroundTaskOutput {
  text: string;
  /** The whole file's size, in bytes. */
  size: number;
  /** `text` is only the file's last {@link BACKGROUND_OUTPUT_MAX} bytes. */
  truncated: boolean;
  missing: boolean;
}

/**
 * One process listening on a TCP port inside a project.
 *
 * Its cwd is in one of the project's folders, or it runs under one of its
 * terminals.
 */
export interface ListeningPort {
  port: number;
  pid: number;
  /** `lstart` as `ps` wrote it: with `pid`, what Stop must still match. */
  start: string;
  /** Epoch ms the process started, or null when `start` would not parse. */
  startedAt: number | null;
  /** The process's short name, as `lsof` gives it: `node`, `bun`, `python3`. */
  name: string;
  /** Its command line, control characters shown as `?`, cut to 300. */
  command: string;
  /** Every address it listens on for this port: `127.0.0.1`, `[::1]`, `*`. */
  addresses: string[];
  /** Why it is this project's: its folder, or a terminal of the project. */
  via: "folder" | "terminal";
}

/**
 * Whether `value` can name a background task.
 *
 * The CLI's ids are short letters and digits. Same rule as a sub-agent id:
 * one file name, no `.`.
 */
export function isBackgroundTaskId(value: unknown): value is string {
  return typeof value === "string" && CLAUDE_SUBAGENT_ID.test(value);
}

/**
 * An agent a conversation spawned: a Claude sub-agent, or a thread a Codex
 * conversation spawned.
 *
 * Shown under its conversation's row. Nested ones are flattened under the
 * conversation at the root (FE-33/D6).
 *
 * NOTE: Never resumed on its own (a Claude sub-agent is a sidechain of its
 * conversation), so its id is a key for the rail and never reaches a command
 * line.
 */
export interface AgentSubagent {
  /**
   * Unique within its conversation: Claude's `agent-<id>`, a Codex thread
   * id.
   */
  id: string;
  /** What it was asked to do, as its spawner described it. */
  title: string;
  /** Its kind as the CLI names it (`Explore`, `general-purpose`), or null. */
  type: string | null;
  /** When it was last written to, ISO. */
  updatedAt: string;
  /** Whether it is still going: its last word is not a finished answer. */
  working: boolean;
}

const CLAUDE_SUBAGENT_ID = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * Whether `value` can name a Claude sub-agent's transcript: the `<id>` of
 * `agent-<id>.jsonl`, the same shape the listing reads off the file's name
 * (FE-35/D10).
 *
 * NOTE: Letters, digits, `_` and `-` only. Never a `.` or a separator, so it
 * is one file name and can climb out of no folder.
 */
export function isClaudeSubagentId(value: unknown): value is string {
  return typeof value === "string" && CLAUDE_SUBAGENT_ID.test(value);
}

/**
 * One tool call a sub-agent made (FE-35/D3).
 *
 * Its name, a line saying what it was called on, and its input as JSON for a
 * closer look. The result is never carried over, only whether it was an
 * error.
 */
export interface SubagentStep {
  tool: string;
  /**
   * The input it was called on, in brief: a path, a pattern, a command's
   * first line.
   */
  summary: string;
  /** Its input, as pretty JSON, cut at {@link SUBAGENT_INPUT_MAX}. */
  input: string;
  /** Its result said it failed. */
  error: boolean;
}

/** The most of one step's input JSON a viewer is sent, in characters. */
export const SUBAGENT_INPUT_MAX = 8 * 1024;

/**
 * A sub-agent's transcript, read for the viewer.
 *
 * What it was asked, the tools it called, and what it reported back.
 */
export interface SubagentTranscript {
  /** What it was asked to do, as its spawner described it. */
  title: string;
  /** Its kind as the CLI names it (`Explore`, `fork`), or null. */
  type: string | null;
  /** The model its CLI ran it on, as the CLI names it, or null. */
  model: string | null;
  /** Its first and latest line, ISO; null when it has none. */
  startedAt: string | null;
  endedAt: string | null;
  working: boolean;
  /** What it was told; null when the CLI keeps that sealed (a Codex thread). */
  prompt: string | null;
  steps: SubagentStep[];
  /** What it handed back; null while it works, or when it ended without one. */
  report: string | null;
  /**
   * The transcript was longer than one read takes (FE-35/D10).
   *
   * Its start and its end were read, and the steps in between are missing.
   */
  truncated: boolean;
}

/** What a conversation's edits did to a file, all told. */
export type AgentFileOp = "added" | "modified" | "deleted" | "renamed";

/**
 * One file a conversation edited: a row of the agent view's Files list.
 *
 * Only what the CLI's own file tools did: Claude's `Edit`, `Write`,
 * `MultiEdit` and `NotebookEdit`, Codex's `apply_patch`. A file changed
 * through the shell (`sed`, a script, a formatter, codegen) is in no
 * transcript, so its absence here says nothing about whether the agent
 * touched it.
 */
export interface AgentFileTouch {
  /** From the repository's top level, `/`-separated, as Changes names it. */
  path: string;
  op: AgentFileOp;
  /** How many times it was edited, its sub-agents' edits included. */
  edits: number;
  /** When it was last edited, ISO. */
  lastAt: string;
  /**
   * The sub-agent that edited it, when the conversation itself never did
   * (FE-39/D5).
   *
   * Its id, and its kind as the CLI names it (`Explore`, `general-purpose`, a
   * Codex thread's role) or null.
   */
  via: { id: string; type: string | null } | null;
}

/** A conversation's edited files, newest edit first. */
export interface AgentFiles {
  files: AgentFileTouch[];
  /**
   * A transcript was longer than one scan reads: its newest part was read,
   * and edits before that may be missing.
   */
  partial: boolean;
}

/** One commit a conversation made, found from its own `git commit` calls. */
export interface AgentCommit {
  /** The full hash, as git resolves it now. */
  sha: string;
  shortSha: string;
  subject: string;
  /** When it was committed (ISO 8601); null when git gave no date. */
  at: string | null;
  /** Still reachable from the folder's HEAD: false once reset or rebased away. */
  onBranch: boolean;
}

/**
 * Where a conversation works and what it committed.
 *
 * Every field degrades alone: a missing transcript or folder is nulls and no
 * commits, never an error.
 */
export interface AgentWorkspace {
  /** The conversation's newest working directory, per its transcript. */
  cwd: string | null;
  /** The branch checked out there now; null when detached or unknown. */
  branch: string | null;
  /** The checkout `cwd` is in; `linked` for a linked worktree, not the main one. */
  worktree: { path: string; linked: boolean } | null;
  /** Newest first, at most 20. */
  commits: AgentCommit[];
}

/** A conversation that edited a file since HEAD's commit (FE-39/D2). */
export interface AgentFileMark {
  agent: TerminalAgent;
  id: string;
  /** What the rail calls it: its Lanework name, else the CLI's title. */
  title: string;
  /** Its newest edit of the file, ISO. */
  lastAt: string;
  via: AgentFileTouch["via"];
}

/**
 * Which conversations edited each file since HEAD's commit: the marks on
 * Changes (FE-39/D2, D3).
 *
 * Keyed by {@link AgentFileTouch.path}, newest edit first.
 */
export interface AgentFileMarks {
  files: Record<string, AgentFileMark[]>;
  partial: boolean;
}

/**
 * One conversation's numbers, read from the end of its transcript for the
 * agent view.
 *
 * Each is null when the CLI wrote none, never a 0 standing in for "not
 * known" (FE-38/D1).
 */
export interface AgentFacts {
  /** `antigravity` only for a chat's own facts, built from its turns (BE-25). */
  agent: TerminalAgent | "antigravity";
  /** The model its newest answer came from, as the CLI names it. */
  model: string | null;
  /** Codex only: the reasoning effort its newest turn ran at. */
  effort: string | null;
  /**
   * Claude and OpenCode: what the conversation would have cost at API prices.
   *
   * OpenCode's is what it recorded; null when that is 0 (a Go subscription).
   *
   * An estimate, not what a subscription is billed, as Claude last saved it
   * (`cost-state`). Its sub-agents' spend is in it (FE-38/V5).
   */
  costUSD: number | null;
  /**
   * Claude answered again after it last saved its totals.
   *
   * `costUSD`, `lines` and `duration` are as of then. Claude saves them when
   * it is left or quit, not after every turn.
   */
  stale: boolean;
  /**
   * Tokens in and out over the whole conversation; `cached` is the part of
   * `input` read from the cache.
   */
  tokens: { input: number; output: number; cached: number } | null;
  /**
   * The prompt-cache TTL (BE-26): `transcript` when read from the cache
   * writes in the transcript, `launch` when it is what a conductor started
   * the session with. Null when not known; absent on older builds.
   */
  cacheTtl?: { value: "5m" | "1h"; source: "transcript" | "launch" } | null;
  /**
   * What its newest turn sent the model, in tokens, and the model's window.
   *
   * The window only when the CLI records it: Codex does, Claude does not
   * (FE-38/D2).
   *
   * `cached` and `fresh` split `tokens` when the CLI wrote the split for that
   * turn: `cached` was read from the prompt cache, `fresh` is the rest (cache
   * writes and uncached input). Missing or null when it did not; never a
   * breakdown by system prompt, tools or messages, which no transcript keeps.
   */
  context: {
    tokens: number;
    window: number | null;
    cached?: number | null;
    fresh?: number | null;
  } | null;
  /** Claude and OpenCode: lines its edits added and removed. */
  lines: { added: number; removed: number } | null;
  /**
   * Claude only, in ms: how long its CLI ran (`wall`).
   *
   * And of that, how long it waited on the model and ran tools.
   */
  duration: { wall: number; api: number; tools: number } | null;
  /**
   * Claude's own newest recap of it (`away_summary`), and when it wrote it.
   *
   * None for Codex, or with recap off in Claude's `/config` (FE-38/D4).
   */
  recap: { text: string; at: string | null } | null;
  /**
   * The read stopped at {@link AGENT_FACTS_READ_MAX} before the transcript's
   * start.
   *
   * What it did not reach is null (FE-38/V2).
   */
  partial: boolean;
}

/** The most of one transcript a facts read takes, from its end. */
export const AGENT_FACTS_READ_MAX = 4 * 1024 * 1024;

/** One agent's totals over a window of days (FE-38/D6). */
export interface AgentUsageTotals {
  /**
   * Conversations written to in the window; a Codex thread's spawns and an
   * OpenCode session's sub-sessions are not counted (FE-105/D8).
   */
  conversations: number;
  /**
   * Claude and OpenCode: the sum of each conversation's
   * {@link AgentFacts.costUSD}; null when none had one (Codex, OpenCode Go).
   */
  costUSD: number | null;
  input: number;
  output: number;
}

/**
 * A project's agent usage over the last 7 and 30 days (FE-38/D6).
 *
 * Each conversation written to in the window counts whole.
 */
export interface AgentUsage {
  windows: {
    days: number;
    claude: AgentUsageTotals;
    codex: AgentUsageTotals;
    /** Read from OpenCode's database (FE-105/D8). */
    opencode: AgentUsageTotals;
  }[];
  /** Transcripts too long to total in one read, left out of the sums. */
  skipped: number;
}

export const AGENT_USAGE_DAYS = [7, 30] as const;

/**
 * A conversation's transcript settled a write.
 *
 * Pushed for every settled write, unlike {@link AgentActivity}, so a view
 * showing its numbers reads them again. At most one per conversation per
 * settle window.
 */
export interface AgentWrite {
  project: string;
  agent: TerminalAgent;
  id: string;
  /** Epoch ms. */
  at: number;
}

/**
 * A card an agent is on, as its latest Lanework MCP call named it (FE-27/D1).
 *
 * NOTE: `card` is what the agent typed, a task id (`FE-27`) or a card's uuid,
 * so a renderer matches it against both, and only on the board `boardId`
 * names. Read from the agent's own transcript; nothing is asked of the cloud.
 */
export interface AgentCard {
  boardId: string;
  card: string;
}

/**
 * A transcript changed, and this is whether its agent is now working: a turn
 * opened or closed.
 *
 * Pushed by main from a file watcher, never polled. The id comes straight
 * from the file's name and the state from the transcript's end, so marking a
 * row does not re-read the listing.
 */
export interface AgentActivity {
  project: string;
  /** Antigravity's is said by its chat engine, at a turn's start and end. */
  agent: HarnessAgent;
  id: string;
  working: boolean;
  /** The card it is on, as {@link AgentSession.card}. */
  card: AgentCard | null;
  /**
   * Set when it is one of `id`'s sub-agents that was written, not `id`
   * itself.
   *
   * `working` is then that sub-agent's, and `card` null. A workflow's agent
   * is `<runId>/<id>` ({@link workflowAgentKey}).
   */
  subagent: string | null;
  /** Epoch ms. */
  at: number;
}

/** One of the Codex account's usage windows, as a rollout reported it. */
export interface CodexQuotaWindow {
  /** How much of it is used, 0–100. */
  usedPercent: number;
  /** How long it runs: 300 is the 5-hour one, 10080 the week. */
  windowMinutes: number;
  /** When it starts over, epoch ms. */
  resetsAt: number;
}

/** One banked "usage limit reset" Codex granted the account. */
export interface CodexResetCredit {
  /** Codex's id for it: what spending it names. */
  id: string;
  status: "available" | "redeeming" | "redeemed" | "unknown";
  /** "Full reset (Weekly + 5 hr)". */
  title: string | null;
  description: string | null;
  /** Epoch ms; null when Codex does not say. */
  grantedAt: number | null;
  expiresAt: number | null;
}

/** The account's banked resets. */
export interface CodexResetCredits {
  /** How many can be spent; may exceed `credits` when Codex lists fewer. */
  availableCount: number;
  credits: CodexResetCredit[];
}

/** What spending a banked reset did, in Codex's own words. */
export type CodexResetOutcome =
  | "reset"
  | "nothingToReset"
  | "noCredit"
  | "alreadyRedeemed";

/**
 * The Codex account's usage (FE-41/D1).
 *
 * The account's, not a project's. Asked of `codex app-server` when it
 * answers (`source: "app-server"`), else as the newest Codex turn on this
 * machine reported it in a rollout's last `token_count`, only as fresh as
 * that turn. A window past its `resetsAt` says nothing any more (FE-41/D3).
 */
export interface CodexQuota {
  /** The short window: 5 hours today. */
  primary: CodexQuotaWindow | null;
  /** The long one: a week today. */
  secondary: CodexQuotaWindow | null;
  /** The plan as Codex names it (`plus`, `pro`), or null. */
  plan: string | null;
  /** When the turn that reported it was, or when Codex was asked; ISO. */
  at: string;
  /** The banked resets; only the app-server says. */
  resetCredits?: CodexResetCredits | null;
  /** Where the windows came from; absent means a rollout. */
  source?: "app-server" | "rollout";
}

/** A goal's state, as Codex's own `thread_goals` table allows. */
export const CODEX_GOAL_STATUSES = [
  "active",
  "paused",
  "blocked",
  "usage_limited",
  "budget_limited",
  "complete",
] as const;
export type CodexGoalStatus = (typeof CODEX_GOAL_STATUSES)[number];

export function isCodexGoalStatus(value: unknown): value is CodexGoalStatus {
  return (
    typeof value === "string" &&
    (CODEX_GOAL_STATUSES as readonly string[]).includes(value)
  );
}

/**
 * The goal a Codex conversation was given (`/goal`), as Codex keeps it
 * (FE-41/D4).
 */
export interface CodexGoal {
  objective: string;
  status: CodexGoalStatus;
  /** Tokens it may spend; null when it has no budget. */
  tokenBudget: number | null;
  tokensUsed: number;
  timeUsedSeconds: number;
  /** When Codex last changed it, epoch ms. */
  updatedAt: number;
}

/** A Claude account limit window, without any authentication material. */
export interface ClaudeQuotaWindow {
  /** How much of it is used, 0–100. */
  usedPercent: number;
  /** 300 for the 5-hour window; 10080 for the 7-day window. */
  windowMinutes: number;
  /** When it starts over, epoch ms; null when the source does not say. */
  resetsAt: number | null;
}

/**
 * Where Claude usage came from.
 *
 * `oauth` is Claude's own usage endpoint, read by main with the CLI's
 * credential; `statusline` is the last `rate_limits` a Claude statusline
 * reported.
 */
const CLAUDE_USAGE_SOURCES = ["oauth", "statusline"] as const;
export type ClaudeUsageSource = (typeof CLAUDE_USAGE_SOURCES)[number];

/**
 * Why the newest fetch did not produce fresh usage.
 *
 * The values shown alongside it, if any, are the last known ones.
 *
 * - `expired`: the Claude login has expired; sign in to Claude again.
 * - `unavailable`: there is no Claude login or no source to read.
 * - `failed`: the request or its answer failed (network, rate limit, shape).
 */
export const CLAUDE_USAGE_ERRORS = [
  "expired",
  "unavailable",
  "failed",
] as const;
export type ClaudeUsageError = (typeof CLAUDE_USAGE_ERRORS)[number];

/**
 * Claude account usage for the footer, safe to send to the renderer.
 *
 * Only account metadata and usage cross to the renderer: never credentials,
 * raw auth responses, email addresses, or tokens. Missing windows do not
 * imply zero usage; an auth-only result can still identify the plan.
 */
export interface ClaudeUsage {
  /** The 5-hour window, when available. */
  primary: ClaudeQuotaWindow | null;
  /** The 7-day window, when available. */
  secondary: ClaudeQuotaWindow | null;
  /** The subscription name reported by Claude, or null when unknown. */
  plan: string | null;
  /** The authentication mode reported by Claude, or null when unknown. */
  authMode: string | null;
  /** When usage was successfully fetched, ISO; null for auth-only results. */
  at: string | null;
  /** The cache is older than the freshness threshold; values are last known. */
  stale: boolean;
  /** Which source the windows came from; absent or null when none did. */
  source?: ClaudeUsageSource | null;
  /**
   * When main last tried to fetch usage, epoch ms, success or not.
   *
   * `at` stays the time of the last successful fetch.
   */
  fetchedAt?: number | null;
  /** Why the newest fetch failed; absent or null when it succeeded. */
  error?: ClaudeUsageError | null;
}

/** One of OpenCode Go's limits (FE-104/D10). */
export interface OpenCodeUsageWindow {
  /** How much of it is used, 0–100. */
  usedPercent: number;
  /** How long it runs: 300 (rolling), 10080 (week) or 43200 (month). */
  windowMinutes: number;
  /** When it starts over, epoch ms; null when OpenCode does not say. */
  resetsAt: number | null;
  /** OpenCode's own word for it. */
  status: "ok" | "rate-limited";
}

/**
 * OpenCode Go's limits, from `opencode.ai/zen/go/v1/usage` (FE-104/D10).
 *
 * Null (not this) when there is no Go subscription (403) or no key.
 */
export interface OpenCodeUsage {
  /** Rolling, then weekly, then monthly; the ones OpenCode reported. */
  windows: OpenCodeUsageWindow[];
  /** When it was asked; ISO. */
  at: string;
  /** `expired` when the key was refused (401): sign in again. */
  error: "expired" | null;
}

/** What {@link DesktopTerminalApi.codexUsage} answers for a project. */
export interface CodexUsage {
  quota: CodexQuota | null;
  /** By thread id; only the project's listed Codex conversations'. */
  goals: Record<string, CodexGoal>;
  /** Claude account metadata and limits, when available. */
  claude?: ClaudeUsage | null;
  /** OpenCode Go's limits (FE-104/D10); null without a Go subscription. */
  opencode?: OpenCodeUsage | null;
}

/**
 * Where a Pull is (FE-112).
 *
 * `scan`: finding the CLI's conversations; `total` is not known yet. `read`:
 * reading them, `done` of `total`. `done`, `cancelled` and `failed` end that
 * agent's part of the Pull.
 */
export const AGENT_PULL_PHASES = [
  "scan",
  "read",
  "done",
  "cancelled",
  "failed",
] as const;
export type AgentPullPhase = (typeof AGENT_PULL_PHASES)[number];

/**
 * How far a Pull has got through one agent's conversations for one project.
 *
 * Pushed by main while it reads; a Pull of every project pushes one set per
 * project.
 */
export interface AgentPullProgress {
  project: string;
  agent: TerminalAgent;
  done: number;
  total: number;
  phase: AgentPullPhase;
}

/** What a Pull answers once it ends. */
export interface AgentPullResult {
  /** Conversations added to Lanework or brought up to date. */
  pulled: number;
}

/**
 * Whether `value` can name the CLIs a Pull reads: one or more agents, each
 * once.
 */
export function isAgentPullList(value: unknown): value is TerminalAgent[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.length <= TERMINAL_AGENTS.length &&
    value.every(isTerminalAgent) &&
    new Set(value).size === value.length
  );
}

/** The longest name a session may be given in Lanework. */
export const AGENT_NAME_MAX = 120;

export const AGENT_SESSION_LIMIT = 20;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Whether `value` can be put on a command line as a conversation id.
 *
 * NOTE: The only shape a resume id may take. It is typed into a shell, so
 * anything but hex and dashes would be a way to type something else.
 */
export function isAgentSessionId(value: unknown): value is string {
  return typeof value === "string" && UUID.test(value);
}

/** OpenCode's own session id: `ses_` and 26 letters or digits (FE-103/D6). */
const OPENCODE_ID = /^ses_[0-9A-Za-z]{26}$/;

/**
 * Whether `value` is a conversation id of `agent`'s, shaped as that CLI
 * writes it.
 *
 * NOTE: {@link isAgentSessionId}'s rule, per agent: OpenCode's ids are not
 * UUIDs, but letters, digits and one underscore are no more a shell's syntax
 * than hex and dashes are. Antigravity's are UUIDs agy names (BE-25).
 */
export function isAgentSessionIdOf(
  agent: HarnessAgent,
  value: unknown,
): value is string {
  return agent === "opencode"
    ? typeof value === "string" && OPENCODE_ID.test(value)
    : isAgentSessionId(value);
}

export const TERMINAL_LIMITS = {
  /** Tabs per project, exited ones included: they still hold a tab. */
  perProject: 8,
  /** Columns and rows are clamped to 1…this. */
  maxGeometry: 1000,
  /** Lines the host keeps per terminal, and replays on re-attach. */
  scrollback: 5000,
  /** The most one input message may carry (a paste), in characters. */
  maxInput: 256 * 1024,
} as const;

export const terminalChannels = {
  /** Renderer → main: send me a port to the pty host. */
  connect: "terminal:connect",
  /** Main → renderer: the port, as a transferred MessagePort. */
  port: "terminal:port",
  /** Main → renderer: the host went away; every session with it. */
  hostExited: "terminal:host-exited",
  list: "terminal:list",
  spawn: "terminal:spawn",
  /** A shell started in a folder of the project's repository (Files). */
  spawnAt: "terminal:spawn-at",
  kill: "terminal:kill",
  reorder: "terminal:reorder",
  /** Which agent CLIs this machine has, for the + menu. */
  agents: "terminal:agents",
  /** The agent conversations kept for a project's folder. */
  agentSessions: "terminal:agent-sessions",
  /** Name a conversation in Lanework only (FE-24/D1). */
  agentSessionRename: "terminal:agent-sessions:rename",
  /** Pin a conversation to the top of the group, or unpin it. */
  agentSessionPin: "terminal:agent-sessions:pin",
  /** Let a conversation go from its conductor (FE-95): Reset. */
  agentSessionConductor: "terminal:agent-sessions:conductor",
  /**
   * Delete a conversation's transcript for good, from the CLI's own folder.
   *
   * Forget is the one that leaves the transcript alone.
   */
  agentSessionDelete: "terminal:agent-sessions:delete",
  /** Drop a conversation from Lanework only (FE-112); the CLI keeps it. */
  agentSessionForget: "terminal:agent-sessions:forget",
  /** Read one project's conversations in from the CLIs' files (FE-112). */
  agentSessionsPull: "terminal:agent-sessions:pull",
  /** The same, for every project with a folder here. */
  agentSessionsPullAll: "terminal:agent-sessions:pull-all",
  /** Stop the Pull in progress. */
  agentSessionsPullCancel: "terminal:agent-sessions:pull-cancel",
  /** Main → renderer: how far a Pull has got. */
  agentPullProgress: "terminal:agent-pull-progress",
  /** Archive a conversation in its CLI's own archive. */
  agentSessionArchive: "terminal:agent-sessions:archive",
  /** The conversations archived for a project's folder. */
  agentArchivedSessions: "terminal:agent-sessions:archived",
  /** Bring an archived conversation back. */
  agentSessionUnarchive: "terminal:agent-sessions:unarchive",
  /** Delete an archived conversation for good. */
  agentArchivedDelete: "terminal:agent-sessions:archived-delete",
  /** One sub-agent's transcript, for the viewer. */
  agentSubagent: "terminal:agent-subagent",
  /** A Claude conversation's background tasks. */
  agentBackgroundTasks: "terminal:agent-background-tasks",
  /** The end of one background shell's output (FE-42/D5). */
  agentTaskOutput: "terminal:agent-task-output",
  /** Stop one running background shell. */
  agentStopTask: "terminal:agent-stop-task",
  /** The TCP ports a project's processes listen on. */
  ports: "terminal:ports",
  /** Stop the process behind one of those ports. */
  stopPort: "terminal:stop-port",
  /** One conversation's numbers, for the agent view and the rail. */
  agentFacts: "terminal:agent-facts",
  /** A project's agent usage over 7 and 30 days, for Settings (FE-38/D6). */
  agentUsage: "terminal:agent-usage",
  /** Main → renderer: a conversation's transcript settled a write. */
  agentWritten: "terminal:agent-written",
  /** The files one conversation edited (FE-39/D1). */
  agentFiles: "terminal:agent-files",
  /** Which conversations edited each changed file, for Changes (FE-39/D2). */
  agentFilesForWorktree: "terminal:agent-files-for-worktree",
  agentWorkspace: "terminal:agent-workspace",
  /** Main → renderer: a transcript was written. */
  agentActivity: "terminal:agent-activity",
  /**
   * Main → renderer: a project's rail changed in main (a chat archived over
   * the kit socket, FE-153): list it again. Heard as `terminal.onChange`.
   */
  railChanged: "terminal:rail-changed",
  /** The Codex account's usage, and its conversations' goals. */
  codexUsage: "terminal:codex-usage",
  /** The recorded usage readings the forecast island reads (FE-181). */
  usageHistory: "terminal:usage-history",
  /** Fetch Claude account usage now, past the cache. */
  refreshClaudeUsage: "terminal:refresh-claude-usage",
  /** Ask Codex for the account's limits and resets now. */
  refreshCodexUsage: "terminal:refresh-codex-usage",
  /** Ask Antigravity (`agy usage`) for the account's quota now. */
  refreshAntigravityUsage: "terminal:refresh-antigravity-usage",
  /** Spend one of Codex's banked resets. */
  consumeCodexReset: "terminal:consume-codex-reset",
  /** Main → renderer: a View-menu command. */
  command: "terminal:command",
  /** The agent tabs open when Lanework last quit, to reopen (FE-183). */
  reopenOffer: "terminal:reopen-offer",
  /** The offer was answered (Reopen or Not now): forget it. */
  reopenDone: "terminal:reopen-done",
} as const;

/** One agent tab restarted on another harness instance (FE-195, FE-197). */
export interface RestartedTab {
  project: string;
  /** The tab that was stopped. */
  from: string;
  /** The tab that replaced it, at the same place in the project's tabs. */
  to: string;
  /** The conversation it resumed; null when it started afresh. */
  resume: string | null;
  /** What the rail calls that conversation, or null when untitled. */
  title: string | null;
}

/** An agent tab left running on the instance it started with (FE-195, FE-197). */
export interface KeptTab {
  project: string;
  id: string;
  title: string | null;
  /** Why it was not restarted. */
  reason: string;
}

/**
 * What reopening one saved agent tab would do (FE-183).
 *
 * - `resume`: its CLI continues its conversation, the rail's own resume.
 * - `new`: the tab had no conversation yet (nobody typed into it), so the
 *   agent starts afresh.
 * - `shell`: its conversation is gone; a plain shell opens in its folder.
 * - `skip`: its project or folder is gone; nothing opens.
 */
export type ReopenPlan = "resume" | "new" | "shell" | "skip";

/** One agent tab that was open when Lanework quit. */
export interface ReopenTab {
  /** Its project's key, as the terminal names it. */
  project: string;
  /** The project's name, or its key when Lanework cannot find it now. */
  projectName: string;
  agent: TerminalAgent;
  /** The conversation it was on; null for a tab nobody typed into. */
  resume: string | null;
  /** What the rail calls that conversation, or null when untitled. */
  title: string | null;
  /** The folder it ran in. */
  folder: string | null;
  /**
   * The harness instance it ran on (FE-197), to pass back to `spawn`; null
   * for its harness's default, or a harness without instances.
   */
  instance: string | null;
  plan: ReopenPlan;
  /** Why it is not resumed, for `shell` and `skip`. */
  reason: string | null;
}

/** The agent tabs open when Lanework last quit, in tab order. */
export interface ReopenOffer {
  /** When the list was last written, epoch ms. */
  savedAt: number;
  tabs: ReopenTab[];
}

/** What the View menu can ask the panel to do. */
export type TerminalCommand = "toggle" | "new";

/** Renderer → host, over the port. */
export type TerminalClientMessage =
  | { t: "attach"; id: string; cols: number; rows: number }
  | { t: "detach"; id: string }
  | { t: "input"; id: string; data: string }
  | { t: "resize"; id: string; cols: number; rows: number };

/** Host → renderer, over the port. */
export type TerminalHostMessage =
  /** The whole screen and scrollback of a session, once, on attach. */
  | { t: "snapshot"; id: string; data: string }
  | { t: "data"; id: string; data: string }
  | { t: "exit"; id: string; code: number; signal: number | null }
  /** A project's list changed: a spawn, an exit or a close. */
  | { t: "changed"; project: string };

export interface TerminalViewHandlers {
  /** Replaces whatever the view drew: the screen as the host holds it. */
  onSnapshot: (data: string) => void;
  onData: (data: string) => void;
  onExit: (code: number, signal: number | null) => void;
}

export interface DesktopTerminalApi {
  list: (project: string) => Promise<TerminalSession[]>;
  /**
   * Starts a shell for `project`, in its project folder.
   *
   * An agent `kind` gets its CLI typed into the shell. The geometry is a
   * first guess; the view's attach sets the real one before anything is
   * drawn.
   *
   * @param resume One of `agentSessions(project)` to continue; main refuses
   *   an id that listing does not have.
   * @param card Starts a new agent on a card of this project's board, its
   *   first prompt written by the host. Never together with `resume`.
   * @param instance The harness instance an agent tab runs on (FE-197);
   *   left out, a resumed conversation's own, else its harness's last
   *   picked. Refused when it is not the tab's harness's.
   */
  spawn: (
    project: string,
    cols: number,
    rows: number,
    kind?: TerminalKind,
    resume?: string,
    card?: CardBrief,
    instance?: string,
  ) => Promise<TerminalSession>;
  /**
   * A shell started in `path`, a folder of the repository Files shows for
   * the project's folder `folder` (`''` for its top). Main resolves and
   * checks the path; one outside the repository is refused.
   */
  spawnAt: (
    project: string,
    cols: number,
    rows: number,
    path: string,
    folder?: number,
  ) => Promise<TerminalSession>;
  /**
   * The Claude and Codex conversations kept for `project`'s folder, newest
   * first; empty when the project has no folder here.
   */
  agentSessions: (project: string) => Promise<AgentSession[]>;
  /**
   * Gives a conversation a name in Lanework, and answers the new listing.
   *
   * The CLI's files are never touched; an empty name goes back to the CLI's
   * own title. Main refuses an id that `agentSessions(project)` does not
   * have.
   */
  renameAgentSession: (
    project: string,
    agent: HarnessAgent,
    id: string,
    name: string,
  ) => Promise<AgentSession[]>;
  /** Pins or unpins a conversation, and answers the new listing. */
  pinAgentSession: (
    project: string,
    agent: HarnessAgent,
    id: string,
    pinned: boolean,
  ) => Promise<AgentSession[]>;
  /**
   * Lets a conversation go from its conductor (FE-95), and answers the new
   * listing. Binding is main's own, on `conversation.start`.
   */
  releaseAgentSessionConductor: (
    project: string,
    agent: HarnessAgent,
    id: string,
  ) => Promise<AgentSession[]>;
  /**
   * Deletes a conversation's transcript from the CLI's own folder, for good.
   *
   * Refused for one a tab is running. Answers the new listing.
   */
  deleteAgentSession: (
    project: string,
    agent: TerminalAgent,
    id: string,
  ) => Promise<AgentSession[]>;
  /**
   * Drops a conversation from Lanework only, its name and pin with it
   * (FE-112).
   *
   * The CLI's transcript is never touched, so a later Pull finds it again.
   * Answers the new listing.
   */
  forgetAgentSession: (
    project: string,
    agent: HarnessAgent,
    id: string,
  ) => Promise<AgentSession[]>;
  /**
   * Reads `project`'s conversations in from the CLIs' own files (FE-112).
   *
   * Only the `agents` named. Progress comes on
   * {@link DesktopTerminalApi.onAgentPullProgress};
   * resolves once the Pull ends, cancelled or not.
   */
  pullAgentSessions: (
    project: string,
    agents: TerminalAgent[],
  ) => Promise<AgentPullResult>;
  /**
   * {@link DesktopTerminalApi.pullAgentSessions} for every project with a
   * folder here.
   */
  pullAllAgentSessions: (agents: TerminalAgent[]) => Promise<AgentPullResult>;
  /**
   * Stops the Pull in progress, if any.
   *
   * What it already read stays.
   */
  cancelAgentSessionsPull: () => Promise<void>;
  onAgentPullProgress: (
    listener: (progress: AgentPullProgress) => void,
  ) => () => void;
  /**
   * Archives a conversation the CLI's own way.
   *
   * `codex archive`, or Claude's transcript moved out of its projects folder.
   * Refused for one a tab is running (FE-72/D5). Answers the new listing.
   */
  archiveAgentSession: (
    project: string,
    agent: TerminalAgent,
    id: string,
  ) => Promise<AgentSession[]>;
  /** The conversations archived for `project`'s folder, newest first. */
  archivedAgentSessions: (project: string) => Promise<ArchivedAgentSession[]>;
  /** Brings one back, and answers the new archived list. */
  unarchiveAgentSession: (
    project: string,
    agent: TerminalAgent,
    id: string,
  ) => Promise<ArchivedAgentSession[]>;
  /** Deletes an archived one for good, and answers the new archived list. */
  deleteArchivedAgentSession: (
    project: string,
    agent: TerminalAgent,
    id: string,
  ) => Promise<ArchivedAgentSession[]>;
  /**
   * One of a conversation's sub-agents, read for the viewer.
   *
   * By ids only: main builds the path inside the CLI's own folder for
   * `project`, and refuses an id of any other shape.
   */
  agentSubagent: (
    project: string,
    agent: TerminalAgent,
    conversation: string,
    sub: string,
    /** The workflow run it is an agent of (FE-01); Claude only. */
    run?: string | null,
  ) => Promise<SubagentTranscript>;
  /**
   * The tasks Claude conversation `conversation` started in the background.
   *
   * Running first, then newest first. By ids only, as `agentSubagent`.
   */
  agentBackgroundTasks: (
    project: string,
    conversation: string,
  ) => Promise<BackgroundTask[]>;
  /**
   * The end of one background shell's output (FE-42/D5).
   *
   * By ids only: main takes the path from the conversation's own transcript,
   * and reads it only inside the CLI's task folder under the temp dir. Poll
   * it while running.
   */
  agentTaskOutput: (
    project: string,
    conversation: string,
    task: string,
  ) => Promise<BackgroundTaskOutput>;
  /**
   * Stops one background shell by its conversation and task ids.
   *
   * @returns `stopped` counts processes signalled; zero means it was no
   *   longer running.
   */
  agentStopTask: (
    project: string,
    conversation: string,
    task: string,
  ) => Promise<{ stopped: number }>;
  /**
   * The TCP ports this project's processes listen on, by port.
   *
   * Main reads the folders and terminals itself; empty off macOS.
   */
  ports: (project: string) => Promise<ListeningPort[]>;
  /**
   * Stops the process listening on a port of this project, and what it runs.
   *
   * Refused unless `pid` still listens there and started at `start`.
   */
  stopPort: (
    project: string,
    pid: number,
    start: string,
  ) => Promise<{ stopped: number }>;
  /**
   * The files conversation `id` edited with its file tools, its sub-agents'
   * folded in.
   *
   * By ids only, as `agentSubagent`: main builds every path inside the CLI's
   * own folder for `project`.
   */
  agentFiles: (
    project: string,
    agent: TerminalAgent,
    id: string,
  ) => Promise<AgentFiles>;
  /**
   * Where conversation `id` works (its newest working directory, the branch
   * and worktree git reports there now) and the commits its own tool calls
   * made.
   *
   * By ids only, as `agentFiles`. Read-only; a missing transcript or folder
   * answers nulls and no commits rather than an error.
   */
  agentWorkspace: (
    project: string,
    agent: TerminalAgent,
    id: string,
  ) => Promise<AgentWorkspace>;
  /**
   * Which of `project`'s conversations edited each file since HEAD's
   * commit (FE-39/D2, D3); empty without a repository.
   */
  agentFilesForWorktree: (project: string) => Promise<AgentFileMarks>;
  onAgentActivity: (listener: (activity: AgentActivity) => void) => () => void;
  /**
   * The Codex account's usage as its newest turn reported it, and the goals
   * of `project`'s listed Codex conversations.
   *
   * By project only: main picks the files and the threads; a page names
   * neither.
   */
  codexUsage: (project: string) => Promise<CodexUsage>;
  /**
   * The usage readings main recorded for Claude and Codex, per window
   * (FE-181). Takes nothing; only percentages and times come back.
   */
  usageHistory: () => Promise<UsageHistory>;
  /**
   * The agent tabs open when Lanework last quit (FE-183), or null when there
   * are none or the offer was already answered.
   *
   * Asked once at launch. Reopening goes through
   * {@link DesktopTerminalApi.spawn}, the rail's own resume; then
   * {@link DesktopTerminalApi.reopenDone}.
   */
  reopenOffer: () => Promise<ReopenOffer | null>;
  /** Forgets the offer: Reopen was pressed, or Not now. */
  reopenDone: () => Promise<void>;
  /**
   * Fetches Claude account usage now, skipping the cache: the popover's
   * refresh button.
   *
   * Takes nothing: main reads the credential itself, and only the safe
   * {@link ClaudeUsage} comes back, never a token, email or raw body.
   *
   * @returns Null when there is nothing to show at all. A failed fetch
   *   answers the last known values with `error` set.
   */
  refreshClaudeUsage: () => Promise<ClaudeUsage | null>;
  /**
   * Asks `codex app-server` for the account's limits and banked resets.
   *
   * Called when the popover opens and from its ⟳. Resolves once asked; read
   * the result with `codexUsage`.
   *
   * @param force Asks even when the last answer is under a minute old.
   */
  refreshCodexUsage: (force: boolean) => Promise<void>;
  /**
   * Asks `agy usage` for Antigravity's quota windows.
   *
   * Called when the popover opens and from its ⟳. Resolves with the epoch ms
   * of the newest successful reading (or null when unavailable); read the
   * windows with `usageHistory`.
   *
   * @param force Asks even when the last answer is under a minute old.
   */
  refreshAntigravityUsage: (force: boolean) => Promise<number | null>;
  /**
   * Spends the banked reset `creditId`.
   *
   * NOTE: Not undoable. Call it only on the user's confirmed click.
   *
   * @throws With Codex's message when it fails.
   */
  consumeCodexReset: (creditId: string) => Promise<CodexResetOutcome>;
  /**
   * One conversation's numbers.
   *
   * By ids only, as `agentSubagent`: main builds the path inside the CLI's
   * own folder for `project`.
   */
  agentFacts: (
    project: string,
    agent: TerminalAgent,
    id: string,
  ) => Promise<AgentFacts>;
  /**
   * `project`'s agent usage over 7 and 30 days (FE-38/D6).
   *
   * Reads the end of every recent transcript. Null when the project has no
   * folder here.
   */
  agentUsage: (project: string) => Promise<AgentUsage | null>;
  onAgentWritten: (listener: (write: AgentWrite) => void) => () => void;
  /**
   * The agent CLIs this machine has, asked of the user's own shell.
   *
   * What the + menu offers beside a plain terminal. Cached for a little
   * while.
   */
  agents: () => Promise<TerminalAgent[]>;
  /** Stops a shell and drops its tab. */
  kill: (id: string) => Promise<void>;
  /**
   * Puts a project's tabs in this order.
   *
   * Kept by the host, so every window and every reload lists them the same
   * way. Ids it does not know are ignored, and a tab the list leaves out
   * keeps its place at the end.
   */
  reorder: (project: string, ids: string[]) => Promise<void>;
  /**
   * Streams one session into a view.
   *
   * The host resizes to `cols`×`rows` first, then sends one snapshot, then
   * live output.
   *
   * @returns The detach.
   */
  attach: (
    id: string,
    cols: number,
    rows: number,
    handlers: TerminalViewHandlers,
  ) => () => void;
  input: (id: string, data: string) => void;
  /**
   * The absolute path of a file dropped on a view.
   *
   * Only the preload can read it (`webUtils`): a dropped `File` carries no
   * `.path` in this Electron.
   */
  pathForFile: (file: File) => string;
  resize: (id: string, cols: number, rows: number) => void;
  /** A project's sessions changed; `"*"` when every one may have. */
  onChange: (listener: (project: string) => void) => () => void;
  onCommand: (listener: (command: TerminalCommand) => void) => () => void;
}

/** Clamps a geometry value the way the host will. */
export function clampGeometry(value: unknown, fallback: number): number {
  const n = typeof value === "number" && Number.isFinite(value) ? value : NaN;
  if (Number.isNaN(n)) return fallback;
  return Math.min(TERMINAL_LIMITS.maxGeometry, Math.max(1, Math.round(n)));
}
