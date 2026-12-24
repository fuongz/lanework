// A conductor's own sessions: work it hands to a separate conversation the
// user keeps, instead of to a worker of an orchestration run.
//
// A conductor (FE-95) runs `lanework-control sessions.start …` from its
// shell. Main starts a conversation in the project's checkout, on the
// conductor's permission mode, on Claude, Codex, OpenCode or Antigravity
// (`agent`, by default the conductor's own), and names it after the title. The session is
// private to the conductor (FE-128): it carries `launchedBy`. The Agents rail
// still lists it and the user can open it, but sees it read-only, unless the
// conductor lets them work in it (`userAccess` on start, or `sessions.access`
// later). Unless told otherwise, main tells the conductor once that session's turn ends, in
// a hidden turn of its own, so it reviews the result and reports back.
// Without user access, the session's permission requests wait on the
// conductor: it is told of each, reads them with `sessions.read` and answers
// with `sessions.answer`.
//
// Unlike `delegate`, nothing here is bound to a run: no write scopes, no
// worktree, no merge. A conductor may only list, read, follow up and answer
// the sessions it started; the user's other conversations are not its to touch.
//
// Memory (FE-128): each conductor keeps one {@link ConductorMemory} per
// project, which outlives its conversations. Main appends to its ledger as
// the conductor's sessions start and stop; the conductor reads it with
// `memory.read`, adds one fact to its free-form notes with `memory.append`
// and replaces them wholesale with `memory.write`.
//
// NOTE: Shapes, limits and validators only. Imported by the CLI bundle and
// the renderer, so no Node or Electron.

import type { RoutineToolFields, RoutineToolView } from "./assistant";
import { PROFILE_ABOUT } from "./assistant-profile";
import {
  type CacheTtl,
  CHAIN_HELP,
  type ChainStartInput,
  type ChainView,
  type DesktopChainsApi,
  type PaidSpecialist,
  parseCacheTtl,
  parseChainId,
  parseChainStart,
  parseExtraRounds,
} from "./conductor-chains";
import {
  ANTIGRAVITY_MODEL_ID,
  EFFORTS,
  type Effort,
  OPENCODE_MODEL_ID,
  PERMISSIONS,
  type Permission,
  SUMMARY_MAX,
} from "./conversation";
import type { HarnessAgent } from "./harness";
import {
  CONDUCTOR_AGENTS,
  type ConductorAgent,
  ControlInputError,
  contextPath,
  controlConnectors,
  controlEffort,
  controlInstance,
  controlObject,
  controlRequestId,
  controlSpecialist,
  controlText,
  LEAD_CONTEXT_FILES_MAX,
  LEAD_ICONS,
  LEAD_INSTRUCTIONS_MAX,
  LEAD_NAME_MAX,
  LEAD_REF_PATTERN,
  type LeadIcon,
  MODEL_ID_PATTERN,
  MODEL_REASON_MAX,
  missingModelReason,
  PROMPT_MAX,
  ROLE_NAME_MAX,
  TIERS,
  type Tier,
} from "./orchestration";
import { LOOP_MINUTES_MAX, LOOP_MINUTES_MIN } from "./routines";
import {
  AGENT_NAME_MAX,
  isAgentSessionId,
  isAgentSessionIdOf,
  isSessionAgent,
  SESSION_AGENTS,
} from "./terminal";

/**
 * Every action a conversation's sessions token carries, in the order
 * `--help` lists them. `sessions.*` and `memory.*` (FE-128) are a
 * conductor's own; `conductors.create` (BE-01, PD-04) and `thread.read`
 * (BE-03) any conversation the app started may call; `conductors.stop`,
 * `conductors.reset` and `conductors.update` (BE-21) and `routines.*`
 * (FE-234) only the project's Assistant; `loop.*` (FE-172) only
 * a self-paced routine's run; `chain.*` (FE-180) a conductor's own.
 */
export const SESSION_ACTIONS = [
  "sessions.start",
  "sessions.list",
  "sessions.read",
  "sessions.send",
  "sessions.access",
  "sessions.answer",
  "memory.read",
  "memory.append",
  "memory.write",
  "models.list",
  "conductors.create",
  "conductors.stop",
  "conductors.reset",
  "conductors.update",
  "routines.list",
  "routines.create",
  "routines.update",
  "routines.set_enabled",
  "thread.read",
  "conversations.list",
  "conversations.message",
  "loop.next",
  "loop.stop",
  "chain.start",
  "chain.get",
  "chain.continue",
  "chain.stop",
] as const;
export type SessionAction = (typeof SESSION_ACTIONS)[number];

export function isSessionAction(value: unknown): value is SessionAction {
  return (
    typeof value === "string" &&
    (SESSION_ACTIONS as readonly string[]).includes(value)
  );
}

/**
 * The env main gives every chat engine's process besides a worker's. The
 * endpoint is `CONTROL_ENV.endpoint`; whether the process may start sessions
 * is checked on each call: only a conductor's own conversation may.
 */
export const SESSIONS_ENV = {
  token: "LANEWORK_SESSIONS_TOKEN",
  /** The control CLI's path, so the conductor's rules can name it. */
  cli: "LANEWORK_CONTROL_CLI",
} as const;

/**
 * How an OpenCode conductor reaches lanework-control (BE-31). OpenCode runs
 * one MCP process per folder for every session there, so main registers the
 * shim once per folder with a folder token that gives no access alone: each
 * call names its OpenCode session (`meta` in the call's `_meta`), and main
 * answers only for a session it bound to a conductor's conversation in that
 * folder.
 */
export const OPENCODE_CONTROL = {
  /** The MCP server's name; OpenCode lists its tools as `<server>_<tool>`. */
  server: "lanework_control",
  /** Env: `opencode` makes the shim send {@link opencodeCallerToken}s. */
  via: "LANEWORK_SESSIONS_VIA",
  /** The `_meta` key OpenCode puts the calling session's id under. */
  meta: "ai.opencode/sessionID",
} as const;

// The session as `isAgentSessionIdOf("opencode", …)` reads one (`shared/terminal.ts`).
const OPENCODE_TOKEN = /^opencode:([0-9a-f]{64}):(ses_[0-9A-Za-z]{26})$/;

/** The token one OpenCode session's call goes with: folder token + session. */
export function opencodeCallerToken(folderToken: string, session: string) {
  return `opencode:${folderToken}:${session}`;
}

/** {@link opencodeCallerToken}'s parts, or null for any other token. */
export function parseOpenCodeCallerToken(
  token: string,
): { folderToken: string; session: string } | null {
  const match = OPENCODE_TOKEN.exec(token);
  return match
    ? { folderToken: match[1] as string, session: match[2] as string }
    : null;
}

/** The hidden block main sends a conductor when its sessions stopped. */
export const SESSIONS_TAG = "lanework_sessions";

export {
  type CacheTtl,
  CHAIN_CHECK_MAX,
  CHAIN_ROUNDS_MAX,
  CHAIN_STEPS_MAX,
  CHAINS_TAG,
} from "./conductor-chains";

/** The most sessions one conductor may have working at once. */
export const SESSIONS_RUNNING_MAX = 4;
/** The most sessions `sessions.list` returns, newest first. */
export const SESSIONS_LIST_MAX = 20;
/** The most exchanges one `sessions.read` returns. */
export const READ_LIMIT_MAX = 5;
/** Each request's `ask` in `sessions.read`, cut to this. */
export const WAITING_ASK_MAX = 300;
/** Each message `sessions.read` returns, cut to this by default. */
export const READ_CHARS_DEFAULT = 1500;
export const READ_CHARS_MIN = 200;
export const READ_CHARS_MAX = 6000;

/** The most turns one `thread.read` returns (BE-03). */
export const THREAD_READ_LIMIT_MAX = 20;
/** The most text one `thread.read` returns in all, in bytes. */
export const THREAD_READ_BYTES_MAX = 32 * 1024;
/** Each turn's text per `thread.read`; `textOffset` reads on. */
export const THREAD_READ_TURN_CHARS = 4000;
/** A turn reference: `<session>:<index>`. */
export const THREAD_REF_PATTERN = /^[A-Za-z0-9_-]{4,64}:\d{1,6}$/;

/** The most ledger entries a conductor's memory keeps, newest first. */
export const MEMORY_LEDGER_MAX = 30;
/** Each ledger entry's summary, cut to this. */
export const MEMORY_SUMMARY_MAX = 600;
/**
 * A conductor's notes: `memory.write` refuses longer, and so does
 * `memory.append` when the notes would grow past it.
 */
export const MEMORY_NOTES_MAX = 8000;
/** The most orchestration runs a conductor's memory keeps, newest first. */
export const MEMORY_RUNS_MAX = 20;
/** The most tasks one remembered run keeps. */
export const MEMORY_RUN_TASKS_MAX = 24;
/** A remembered task's error, cut to this. */
export const MEMORY_RUN_ERROR_MAX = 200;

/** A board task id, as the checkpoint hook reads one: `FE-98`. */
const TASK_ID = /^[A-Z]{2,5}-\d{1,5}$/;

/** What each action takes. */
export interface SessionInputs {
  "sessions.start": {
    title: string;
    prompt: string;
    /** A few words on what it is asked (BE-06): the chat's title for it. */
    summary?: string;
    /** The CLI it runs on. Absent: the conductor's own (Claude or Codex). */
    agent?: HarnessAgent;
    /**
     * Absent: the conductor's own model when it runs on the conductor's
     * agent, else that agent's default. With `agent: "opencode"` it is
     * `provider/model`.
     */
    model?: string;
    /**
     * Absent: the tier's effort when a tier picks the model, else the
     * conductor's own.
     */
    effort?: Effort;
    /**
     * The tier that picks a Claude session's model when none is named
     * (BE-15): light for a chore, heavy only with `reason`. Absent on a
     * Claude session with no model, specialist or instance: standard.
     * Ignored when a model is named; refused with a specialist.
     */
    tier?: Tier;
    /** Why it names Opus or the heavy tier: one line, required for those. */
    reason?: string;
    /**
     * The harness instance (one account of Claude Code or Codex) it runs
     * on, by id (FE-197/D7); it must be the agent's. Absent: the agent's
     * default instance. Named without an agent or model, the agent is the
     * instance's. Allowed with a specialist, whose agent it must match.
     */
    instance?: string;
    /**
     * One of the conductor's specialists (worker roles, FE-179), by name:
     * `specialist` on input, or `role`, its old name (FE-223). It fixes the
     * agent and model, its effort wins over `effort`, and its instructions
     * and context files go before the prompt. One that asks the user
     * before starting is not started: the call waits on their Allow.
     */
    role?: string;
    /** The board card it works on: the prompt names it first. */
    taskId?: string;
    /**
     * The conductor's connectors (MCP servers) it may use, by name
     * (FE-227/D1); absent, none: a session starts without the
     * conductor's connectors unless its task names them.
     */
    connectors?: string[];
    /** Default true: tell the conductor when its turn ends. */
    notifyOnComplete: boolean;
    /**
     * Default false: the session is the conductor's and the user sees it
     * read-only. True lets the user send to it, stop it and answer its
     * permissions too.
     */
    userAccess: boolean;
    /**
     * Default absent (5m): `"1h"` keeps the session's prompt cache for an
     * hour, for one that waits more than 5 minutes between turns (BE-26).
     */
    cacheTtl?: CacheTtl;
  };
  "sessions.list": Record<string, never>;
  "sessions.read": { sessionId: string; limit: number; maxChars: number };
  "sessions.send": {
    sessionId: string;
    prompt: string;
    /** A few words on what it is asked (BE-06): the chat's title for it. */
    summary?: string;
    notifyOnComplete: boolean;
  };
  /** Let the user work in one of the conductor's sessions, or take it back. */
  "sessions.access": { sessionId: string; userAccess: boolean };
  /**
   * Answer a permission request a session without user access waits on.
   * `message` is the reason told to the session on a deny; absent on allow.
   */
  "sessions.answer": {
    sessionId: string;
    requestId: string;
    allow: boolean;
    message?: string;
  };
  "memory.read": Record<string, never>;
  /**
   * Adds `text` to the notes on a new line; the rest stays. Refused when the
   * notes would grow past {@link MEMORY_NOTES_MAX}.
   */
  "memory.append": { text: string; about?: typeof PROFILE_ABOUT };
  /**
   * Replaces the notes wholesale: what is not sent is gone. An empty string
   * clears them. Never touches the ledger, which main keeps.
   */
  "memory.write": {
    notes: string;
    /**
     * The `notesUpdatedAt` (or, with `about`, the `profile.profileUpdatedAt`)
     * `memory.read` gave: a write is refused when the notes changed since.
     */
    notesUpdatedAt: number;
    about?: typeof PROFILE_ABOUT;
  };
  /** The catalog a proposal may name, narrowed by agent or id text. */
  "models.list": { agent?: HarnessAgent; query?: string };
  /** Turns of the caller's own thread (BE-03); see {@link ThreadReadInput}. */
  "thread.read": ThreadReadInput;
  /** Whom the caller may message (PD-06). */
  "conversations.list": Record<string, never>;
  /**
   * A message to another conversation (PD-06): `to` a conductor's id, or
   * `"conductor"` for a session's own conductor.
   */
  "conversations.message": {
    to: string;
    text: string;
    summary?: string;
    /**
     * The project's Assistant only (BE-17): `to` names a conductor with no
     * conversation yet, so main starts one with this message first.
     */
    start?: boolean;
  };
  /**
   * When a self-paced routine runs next (FE-172): `minutes` after this
   * run ends ({@link LOOP_MINUTES_MIN}-{@link LOOP_MINUTES_MAX}). The last
   * call of a run wins.
   */
  "loop.next": { minutes: number; reason?: string };
  /** End a self-paced routine's loop after this run (FE-172). */
  "loop.stop": { reason?: string };
  /** Steps run one after another as the conductor's sessions (FE-180). */
  "chain.start": ChainStartInput;
  "chain.get": { chainId: string };
  /**
   * Give a capped chain `extraRounds` more (1-3). Never starts a step on a
   * specialist that asks the user before starting (FE-223): only the user's
   * Allow does.
   */
  "chain.continue": { chainId: string; extraRounds?: number };
  /** Stop the running step's session; no further step starts. */
  "chain.stop": { chainId: string };
  /**
   * A personal conductor of the caller's project. Every field left out takes
   * the default the rail's dialog gives, or the caller's own agent and model.
   */
  "conductors.create": {
    name: string;
    /** Absent: the template the rail's dialog starts with. */
    instructions?: string;
    icon?: LeadIcon;
    /** Absent: the caller's agent (OpenCode too since BE-31). */
    agent?: ConductorAgent;
    /** Absent: the caller's model when it runs on `agent`. */
    model?: string;
    effort?: Effort;
    contextFiles?: string[];
    permission?: Permission;
  };
  /**
   * The project's Assistant only (BE-21): end a conductor's engines as the
   * rail's Stop does. `to` is a conductor's id or a conductor conversation's
   * id; `session` stops only that one session the conductor started.
   */
  "conductors.stop": { to: string; session?: string };
  /**
   * The project's Assistant only (BE-21): move the conductor's conversation
   * under its Sessions and end its process. `wrapUp` first asks for a
   * handoff and starts the next conversation from it.
   */
  "conductors.reset": { to: string; wrapUp?: boolean };
  /**
   * The project's Assistant only (BE-21): edit a conductor; only what is
   * sent changes. `permission` may only be lowered and `disableConnectors`
   * only turns connectors off: main enforces both.
   */
  "conductors.update": {
    id: string;
    name?: string;
    icon?: LeadIcon;
    instructions?: string;
    model?: string;
    effort?: Effort;
    contextFiles?: string[];
    permission?: Permission;
    disableConnectors?: string[];
  };
  /** The project's Assistant only (FE-234): its routines. */
  "routines.list": Record<string, never>;
  /** Saved Off whatever is sent (FE-234/D8a). */
  "routines.create": RoutineToolFields;
  "routines.update": RoutineToolFields & { id: string };
  "routines.set_enabled": { id: string; enabled: boolean };
}

export type SessionCall = {
  [A in SessionAction]: { action: A; input: SessionInputs[A] };
}[SessionAction];

/**
 * Where a session stands.
 *
 * - `waiting`: a tool approval or a question waits on the user, or on the
 *   conductor when the user has no access (`sessions.answer`).
 * - `terminal`: a terminal runs it; Lanework cannot send to it.
 */
export type SessionStatus =
  | "working"
  | "waiting"
  | "idle"
  | "failed"
  | "terminal";

export interface SessionSummary {
  sessionId: string;
  title: string;
  agent: HarnessAgent;
  model: string;
  status: SessionStatus;
  /** The conductor hears when its current turn ends. */
  notifyOnComplete: boolean;
  createdAt: number;
}

/** One prompt and the answer to it, each cut to `maxChars`. */
export interface SessionExchange {
  prompt: string;
  reply: string;
}

/** A permission request a session waits on, as `sessions.read` lists it. */
export interface SessionWaiting {
  /** What `sessions.answer` names it by. */
  requestId: string;
  tool: string;
  /**
   * What it asks, on one line, secrets redacted, at most
   * {@link WAITING_ASK_MAX} characters: the first question of a question
   * card, else the request's summary.
   */
  ask: string;
}

const SESSION_STATUSES: readonly SessionStatus[] = [
  "working",
  "waiting",
  "idle",
  "failed",
  "terminal",
];

/** One session a conductor started, as its memory remembers it. */
export interface ConductorLedgerEntry {
  sessionId: string;
  title: string;
  agent: HarnessAgent;
  model: string;
  /** The board card it works on, when `sessions.start` named one. */
  taskId?: string;
  status: SessionStatus;
  /**
   * What came of it, at most {@link MEMORY_SUMMARY_MAX} characters: its
   * last reply, cut.
   */
  summary: string;
  /** When main last wrote this entry, epoch ms. */
  updatedAt: number;
}

/** How a worker of an orchestration run ended, as a conductor remembers it. */
export const RUN_TASK_OUTCOMES = [
  "accepted",
  "cancelled",
  "failed",
  "blocked",
  "interrupted",
  "unreviewed",
] as const;
export type RunTaskOutcome = (typeof RUN_TASK_OUTCOMES)[number];

/** How a remembered run ended. */
export const RUN_END_STATUSES = ["finished", "stopped"] as const;
export type RunEndStatus = (typeof RUN_END_STATUSES)[number];

/** One worker of a remembered run. */
export interface ConductorRunTask {
  title: string;
  agent: HarnessAgent;
  model: string;
  /** The tier it ran on; null when the lead named the model itself. */
  tier: Tier | null;
  effort: Effort | null;
  outcome: RunTaskOutcome;
  /** What went wrong, cut to {@link MEMORY_RUN_ERROR_MAX}; absent when nothing. */
  error?: string;
}

/**
 * One orchestration run the conductor led, as its memory remembers it
 * (FE-131): written once, when the run finished or was stopped.
 */
export interface ConductorRunEntry {
  runId: string;
  title: string;
  status: RunEndStatus;
  createdAt: number;
  endedAt: number;
  tasks: ConductorRunTask[];
}

/**
 * What `models.list` answers, kept short for an agent's context: ids only,
 * an agent's list as one comma-separated string, OpenCode's per provider
 * with the provider left out of each id.
 */
export interface ModelsListing {
  /** `conductor`: the conductor's own workers; `catalog`: every model. */
  source: "conductor" | "catalog";
  models: Partial<Record<HarnessAgent, string | Record<string, string>>>;
  /** Whether a task may leave agent and model null to be picked by tier. */
  tiers: boolean;
  /**
   * How each model fared in the conductor's past runs: `model` → e.g.
   * `"accepted 5, failed 1"`. Absent when it led none.
   */
  history?: Record<string, string>;
  /**
   * The harness instances a task or session may name (FE-197/D7), per
   * agent: one line each with its id, display name and its own quota.
   * Absent when there are none to list.
   */
  instances?: Partial<Record<HarnessAgent, string[]>>;
  /**
   * The conductor's specialists (FE-223), by name: what each runs on, and
   * whether it asks the user before starting. Absent when it has none.
   */
  specialists?: Record<string, string>;
}

/**
 * What a conductor remembers of one project, across its conversations
 * (FE-128). One per conductor × project; main keeps the ledger and the
 * runs, the conductor its notes.
 */
export interface ConductorMemory {
  /**
   * Its sessions, newest first, at most {@link MEMORY_LEDGER_MAX}: the
   * oldest falls off. One entry per session, updated in place.
   */
  ledger: ConductorLedgerEntry[];
  /**
   * The runs it led, newest first, at most {@link MEMORY_RUNS_MAX}: the
   * oldest falls off. One entry per run. Absent in a memory written before
   * FE-131; reads as `[]`.
   */
  runs: ConductorRunEntry[];
  /** Its own notes, at most {@link MEMORY_NOTES_MAX} characters. */
  notes: string;
  /** When either part last changed, epoch ms; 0 for a memory never written. */
  updatedAt: number;
  /**
   * When the notes last changed, epoch ms; 0 when they never were written.
   * Changes only with the notes (never with a ledger or run write): it is
   * the version `memory.write` must carry (BE-62).
   */
  notesUpdatedAt: number;
}

/** A memory nothing was written to yet. */
export function emptyConductorMemory(): ConductorMemory {
  return { ledger: [], runs: [], notes: "", updatedAt: 0, notesUpdatedAt: 0 };
}

/** `sessions.start`'s answer when the session started. */
export interface SessionStarted {
  sessionId: string;
  title: string;
  agent: HarnessAgent;
  model: string;
  notifyOnComplete: boolean;
  userAccess: boolean;
  /** The cache TTL it was started with; absent: 5m. */
  cacheTtl?: CacheTtl;
}

/**
 * `sessions.start`'s answer on a specialist that asks the user before
 * starting (FE-223): nothing started; it waits on the user's Allow in
 * Lanework, which the conductor cannot give.
 */
export interface SessionAwaitingUser extends PaidSpecialist {
  status: "awaiting-user";
  /** The approval's id, as the card answers it. */
  approvalId: string;
  title: string;
  notifyOnComplete: boolean;
  userAccess: boolean;
  /** What to do now, for the conductor. */
  message: string;
}

/** What each action answers with, under `result`. */
export interface SessionResults {
  "sessions.start": SessionStarted | SessionAwaitingUser;
  "sessions.list": { sessions: SessionSummary[] };
  "sessions.read": {
    sessionId: string;
    title: string;
    status: SessionStatus;
    exchanges: SessionExchange[];
    /** Oldest first; empty when it waits on nothing. */
    waiting: SessionWaiting[];
  };
  "sessions.send": {
    sessionId: string;
    title: string;
    submitted: true;
    notifyOnComplete: boolean;
  };
  /** The session's access as it stands now. */
  "sessions.access": { sessionId: string; title: string; userAccess: boolean };
  /** The request was answered and is no longer waiting. */
  "sessions.answer": {
    sessionId: string;
    title: string;
    requestId: string;
    allow: boolean;
  };
  /**
   * The whole memory: ledger, runs and notes. The project's Assistant also
   * gets `profile`: what it remembers about the user, read fresh, with the
   * version `memory.write` with `about: "you"` must carry.
   */
  "memory.read": ConductorMemory & {
    profile?: { text: string; profileUpdatedAt: number };
  };
  /**
   * Not the memory back: only what was kept, so the notes the conductor
   * just sent are not echoed. `memory.read` returns the rest.
   */
  "memory.write": {
    notesLength: number;
    updatedAt: number;
    /** The version of what was just kept: pass it on the next write. */
    notesUpdatedAt: number;
  };
  /** As `memory.write`: the notes' new length, not the notes. */
  "memory.append": {
    notesLength: number;
    updatedAt: number;
    notesUpdatedAt: number;
  };
  "models.list": ModelsListing;
  "thread.read": ThreadReadResult;
  "conversations.list": {
    /** Who the caller is to the others. */
    you: { name: string; conductor: string | null };
    /** Whom it may message, by `to`. */
    reachable: {
      to: string;
      name: string;
      agent: HarnessAgent;
      /** Its conversation runs a turn now: a message waits for its end. */
      busy: boolean;
      /** The conductor whose conversation it is (FE-206). */
      conductor?: string;
      /** What that conductor does, in one line; empty when unsaid. */
      role?: string;
      /**
       * Where it stands: running a turn, waiting on the user for a
       * permission or a question, or idle. "unopened" (BE-19): a conductor
       * with no conversation yet, its `to` its conductor id; only
       * `conversations.message` with `start: true` reaches it.
       */
      status?: "idle" | "running" | "waiting" | "unopened";
    }[];
  };
  "conversations.message":
    | {
        to: string;
        name: string;
        channel: string;
        status: "delivered";
        /** It reads the message once its running turn ends. */
        queued: boolean;
        /**
         * BE-17: the conductor had no conversation, so this started one,
         * the message its first turn.
         */
        started?: true;
        /** The conversation it went to, when it was started. */
        conversation?: string;
      }
    | {
        to: string;
        name: string;
        channel: "claude-peer";
        status: "send-it";
        /**
         * Both of you run on Claude: send it yourself with SendMessage to
         * this address. Lanework checks it arrived, else delivers it.
         */
        address: string;
        /** What to do now, in words: an agent read "send-it" as sent. */
        next: string;
      };
  /** What the run will do once it ends; nothing is scheduled before. */
  "loop.next": {
    minutes: number;
    reason: string | null;
    /** The same, in words for the agent. */
    next: string;
  };
  "loop.stop": { stopped: true; reason: string | null; next: string };
  /** At once: the chain runs on, and the conductor hears once it settles. */
  "chain.start": { chainId: string };
  "chain.get": ChainView;
  /** The chain as it stands after the call. */
  "chain.continue": ChainView;
  "chain.stop": ChainView;
  "conductors.create": {
    /** Its id, picked by the app: never one already taken. */
    id: string;
    name: string;
    icon: LeadIcon;
    agent: ConductorAgent;
    model: string;
    effort: Effort | null;
    contextFiles: string[];
    permission: Permission | null;
  };
  /** What was ended; `stopped` counts the engines it cut off. */
  "conductors.stop": {
    /** The conductor's id. */
    id: string;
    name: string;
    /** The one session it stopped, when `session` was named. */
    session?: string;
    stopped: { conversations: number; sessions: number; run: boolean };
  };
  /** The conductor as reset; its next message starts the new conversation. */
  "conductors.reset": {
    id: string;
    name: string;
    wrapUp: boolean;
    /** The conversation that moved under its Sessions; null for none. */
    previous: string | null;
    /** The new conversation, when a wrap-up already started it. */
    conversation?: string;
  };
  /** The conductor as it stands after the edit. */
  "conductors.update": {
    id: string;
    name: string;
    icon: LeadIcon;
    model: string;
    effort: Effort | null;
    contextFiles: string[];
    permission: Permission | null;
    disabledConnectors: string[];
    /** The fields that changed. */
    changed: string[];
  };
  "routines.list": { routines: RoutineToolView[] };
  "routines.create": { routine: RoutineToolView; note: string };
  "routines.update": { routine: RoutineToolView; note: string };
  "routines.set_enabled": { routine: RoutineToolView; note: string };
}

/**
 * `thread.read`'s input: nothing for the sessions, `ref` for one turn,
 * `session` for its turns after `after`.
 */
export interface ThreadReadInput {
  /** One turn, `<session>:<index>`. */
  ref?: string;
  /** With `ref`: where its text reads on from (`nextTextOffset`). */
  textOffset?: number;
  /** A session's reference prefix, or its whole id. */
  session?: string;
  /** With `session`: the turns after this index; absent: from its start. */
  after?: number;
  /** With `session`: at most this many (1-{@link THREAD_READ_LIMIT_MAX}). */
  limit?: number;
  /** Tool calls' outputs too; by default only their name and summary. */
  includeTools?: boolean;
  /**
   * Another conductor conversation of this project, by the `to` id
   * `conversations.list` gives it (FE-206): only the project's Assistant
   * may read one. Absent: the caller's own thread.
   */
  conversation?: string;
}

/** One turn as `thread.read` returns it. */
export interface ThreadReadTurn {
  ref: string;
  role: "user" | "assistant" | "compaction" | "peer";
  at: string;
  model?: string;
  /** At most {@link THREAD_READ_TURN_CHARS} characters of it. */
  text: string;
  /** Where the rest reads on from; null when this is its end. */
  nextTextOffset: number | null;
}

export interface ThreadReadResult {
  sessions: {
    /** The prefix its references use. */
    session: string;
    conversation: string;
    agent: string;
    model: string | null;
    /** How many turns it has, when the call read it whole. */
    turns?: number;
  }[];
  turns: ThreadReadTurn[];
  /** The next page of `session`'s turns; null when there is none. */
  next: { session: string; after: number } | null;
}

function fail(message: string): never {
  throw new ControlInputError(message);
}

/**
 * A session id any of the CLIs writes: a UUID (Antigravity's too), or
 * OpenCode's `ses_…` (FE-128: a conductor may start OpenCode sessions).
 */
function isSessionIdOfAny(value: unknown): value is string {
  return isAgentSessionId(value) || isAgentSessionIdOf("opencode", value);
}

function sessionId(value: unknown): string {
  if (!isSessionIdOfAny(value))
    fail("sessionId must be a session id from sessions.list");
  return value;
}

/**
 * An optional `summary` (BE-06): one line of at most {@link SUMMARY_MAX}
 * characters; absent or blank, none.
 */
function summaryOf(value: unknown): { summary?: string } {
  if (value === undefined) return {};
  if (typeof value !== "string")
    fail("summary must be a string: a few words on what is asked");
  const line = value.replace(/\s+/g, " ").trim();
  if (line.length > SUMMARY_MAX)
    fail(
      `summary is longer than ${SUMMARY_MAX} characters: keep it to a few words`,
    );
  return line ? { summary: line } : {};
}

/**
 * An optional `reason` for a loop's pace (FE-172): one line of at most
 * {@link SUMMARY_MAX} characters, shown in the run's history; blank, none.
 */
function reasonOf(value: unknown): { reason?: string } {
  if (value === undefined) return {};
  if (typeof value !== "string")
    fail("reason must be a string: a few words on why");
  const line = value.replace(/\s+/g, " ").trim();
  if (line.length > SUMMARY_MAX)
    fail(
      `reason is longer than ${SUMMARY_MAX} characters: keep it to a few words`,
    );
  return line ? { reason: line } : {};
}

function flag(value: unknown, label: string, fallback = true): boolean {
  if (value === undefined) return fallback;
  if (typeof value !== "boolean") fail(`${label} must be true or false`);
  return value;
}

function count(
  value: unknown,
  label: string,
  min: number,
  max: number,
  fallback: number,
): number {
  if (value === undefined) return fallback;
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < min ||
    value > max
  )
    fail(`${label} must be a whole number from ${min} to ${max}`);
  return value;
}

function oneOf<T extends string>(
  value: unknown,
  allowed: readonly T[],
  label: string,
): T {
  if (
    typeof value !== "string" ||
    !(allowed as readonly string[]).includes(value)
  )
    fail(`${label} must be one of ${allowed.join(", ")}`);
  return value as T;
}

/** A model id of `agent`'s shape, or of a plain CLI's when it is absent. */
function sessionModel(value: unknown, agent: HarnessAgent | undefined): string {
  const pattern =
    agent === "opencode"
      ? OPENCODE_MODEL_ID
      : agent === "antigravity"
        ? ANTIGRAVITY_MODEL_ID
        : MODEL_ID_PATTERN;
  if (typeof value !== "string" || !pattern.test(value))
    fail(
      agent === "opencode"
        ? "model must be an OpenCode model id (provider/model); leave it out for OpenCode's default"
        : agent === "antigravity"
          ? "model must be an Antigravity model id (agy:<id>); leave it out for Antigravity's default"
          : "model must be a model id; leave it out for the conductor's",
    );
  return value;
}

type Parsers = {
  [A in SessionAction]: (input: Record<string, unknown>) => SessionInputs[A];
};

/** What a `memory.write` without its version is told (BE-62). */
export const MEMORY_WRITE_NEEDS_VERSION =
  "memory_write needs notesUpdatedAt: call memory_read, merge, and write again with it.";

/**
 * What a `memory.write` whose version is old is told (BE-62): `current` is the
 * version now, `what` names where it is read (the notes' own, or the
 * profile's for the Assistant's `about: "you"`).
 */
export function staleNotesMessage(current: number, what = "notesUpdatedAt") {
  return `Your notes changed since you read them (now ${what} ${current}): read them again, merge, and write.`;
}

/**
 * A `memory.*` call's `about` (FE-218): `"you"` reaches the Assistant's
 * profile of the user instead of the project's notes; left out, the notes.
 */
function aboutOf(value: unknown): { about?: typeof PROFILE_ABOUT } {
  if (value === undefined || value === null || value === "") return {};
  if (value !== PROFILE_ABOUT)
    fail(`about must be "${PROFILE_ABOUT}" or left out`);
  return { about: PROFILE_ABOUT };
}

/** The fields `routines.create` and `routines.update` take (FE-234). */
const ROUTINE_TOOL_FIELDS = [
  "name",
  "prompt",
  "schedule",
  "timezone",
  "allowWrites",
  "agent",
  "model",
  "effort",
  "allowCommands",
  "enabled",
] as const;

const SCHEMAS: {
  [A in SessionAction]: { fields: readonly string[]; parse: Parsers[A] };
} = {
  "sessions.start": {
    fields: [
      "title",
      "prompt",
      "agent",
      "model",
      "effort",
      "tier",
      "reason",
      "instance",
      "specialist",
      "role",
      "taskId",
      "connectors",
      "notifyOnComplete",
      "userAccess",
      "cacheTtl",
      "summary",
    ],
    parse: (input) => {
      const out: SessionInputs["sessions.start"] = {
        ...summaryOf(input.summary),
        title: controlText(input.title, "title", AGENT_NAME_MAX).replace(
          /\s+/g,
          " ",
        ),
        prompt: controlText(input.prompt, "prompt", PROMPT_MAX),
        notifyOnComplete: flag(input.notifyOnComplete, "notifyOnComplete"),
        userAccess: flag(input.userAccess, "userAccess", false),
      };
      if (input.agent !== undefined)
        out.agent = oneOf(input.agent, SESSION_AGENTS, "agent");
      if (input.model !== undefined)
        out.model = sessionModel(input.model, out.agent);
      if (input.effort !== undefined)
        out.effort = controlEffort(input.effort, "effort");
      if (input.tier !== undefined) out.tier = oneOf(input.tier, TIERS, "tier");
      if (input.reason !== undefined)
        out.reason = controlText(input.reason, "reason", MODEL_REASON_MAX);
      const unexplained = missingModelReason(out);
      if (unexplained) fail(unexplained);
      if (input.instance !== undefined)
        out.instance = controlInstance(input.instance);
      const specialist = controlSpecialist(input.specialist, input.role);
      if (specialist !== undefined) out.role = specialist;
      if (input.taskId !== undefined) {
        if (typeof input.taskId !== "string" || !TASK_ID.test(input.taskId))
          fail('taskId must be a board task id such as "FE-98"');
        out.taskId = input.taskId;
      }
      if (input.connectors !== undefined)
        out.connectors = controlConnectors(input.connectors);
      if (input.cacheTtl !== undefined)
        out.cacheTtl = parseCacheTtl(input.cacheTtl);
      return out;
    },
  },
  "sessions.list": { fields: [], parse: () => ({}) },
  "sessions.read": {
    fields: ["sessionId", "limit", "maxChars"],
    parse: (input) => ({
      sessionId: sessionId(input.sessionId),
      limit: count(input.limit, "limit", 1, READ_LIMIT_MAX, 2),
      maxChars: count(
        input.maxChars,
        "maxChars",
        READ_CHARS_MIN,
        READ_CHARS_MAX,
        READ_CHARS_DEFAULT,
      ),
    }),
  },
  "sessions.send": {
    fields: ["sessionId", "prompt", "notifyOnComplete", "summary"],
    parse: (input) => ({
      sessionId: sessionId(input.sessionId),
      prompt: controlText(input.prompt, "prompt", PROMPT_MAX),
      notifyOnComplete: flag(input.notifyOnComplete, "notifyOnComplete"),
      ...summaryOf(input.summary),
    }),
  },
  "sessions.access": {
    fields: ["sessionId", "userAccess"],
    parse: (input) => {
      // NOTE: Required, unlike start's: a call that leaves it out says
      // nothing about which way to turn it.
      if (typeof input.userAccess !== "boolean")
        fail("userAccess must be true or false");
      return {
        sessionId: sessionId(input.sessionId),
        userAccess: input.userAccess,
      };
    },
  },
  "sessions.answer": {
    fields: ["sessionId", "requestId", "allow", "message"],
    parse: (input) => {
      // NOTE: Required: leaving it out must never read as either answer.
      if (typeof input.allow !== "boolean") fail("allow must be true or false");
      const out: SessionInputs["sessions.answer"] = {
        sessionId: sessionId(input.sessionId),
        requestId: controlRequestId(input.requestId),
        allow: input.allow,
      };
      if (input.message !== undefined) {
        if (typeof input.message !== "string") fail("message must be a string");
        if (input.message.length > PROMPT_MAX)
          fail(`message is longer than ${PROMPT_MAX} characters`);
        // NOTE: Taken with allow too, as the contract has it, but dropped:
        // only a deny's answer carries a reason to the session.
        if (!input.allow && input.message.trim())
          out.message = input.message.trim();
      }
      return out;
    },
  },
  "memory.read": { fields: [], parse: () => ({}) },
  "models.list": {
    fields: ["agent", "query"],
    parse: (input) => {
      const out: SessionInputs["models.list"] = {};
      if (input.agent !== undefined)
        out.agent = oneOf(input.agent, SESSION_AGENTS, "agent");
      if (input.query !== undefined) {
        if (typeof input.query !== "string" || input.query.length > 120)
          fail("query must be a string of at most 120 characters");
        if (input.query.trim()) out.query = input.query.trim();
      }
      return out;
    },
  },
  "thread.read": {
    fields: [
      "ref",
      "textOffset",
      "session",
      "after",
      "limit",
      "includeTools",
      "conversation",
    ],
    parse: (input) => {
      const out: SessionInputs["thread.read"] = {};
      if (input.conversation !== undefined) {
        if (
          typeof input.conversation !== "string" ||
          !/^[A-Za-z0-9_-]{4,64}$/.test(input.conversation)
        )
          fail("conversation must be a to id from conversations.list");
        out.conversation = input.conversation;
      }
      if (input.ref !== undefined) {
        if (
          typeof input.ref !== "string" ||
          !THREAD_REF_PATTERN.test(input.ref)
        )
          fail('ref must be a turn reference such as "1135a96a:42"');
        out.ref = input.ref;
        if (input.textOffset !== undefined)
          out.textOffset = count(
            input.textOffset,
            "textOffset",
            0,
            10_000_000,
            0,
          );
      } else if (input.textOffset !== undefined)
        fail("textOffset goes with ref");
      if (input.session !== undefined) {
        if (out.ref) fail("Give ref or session, not both");
        if (
          typeof input.session !== "string" ||
          !/^[A-Za-z0-9_-]{4,64}$/.test(input.session)
        )
          fail('session must be a session prefix such as "1135a96a"');
        out.session = input.session;
        if (input.after !== undefined)
          out.after = count(input.after, "after", -1, 999_999, -1);
        if (input.limit !== undefined)
          out.limit = count(input.limit, "limit", 1, THREAD_READ_LIMIT_MAX, 10);
      } else if (input.after !== undefined || input.limit !== undefined)
        fail("after and limit go with session");
      if (input.includeTools !== undefined)
        out.includeTools = flag(input.includeTools, "includeTools", false);
      return out;
    },
  },
  "conversations.list": { fields: [], parse: () => ({}) },
  "conversations.message": {
    fields: ["to", "text", "summary", "start"],
    parse: (input) => {
      if (
        typeof input.to !== "string" ||
        (input.to !== "conductor" && !LEAD_REF_PATTERN.test(input.to))
      )
        fail(
          'to must be a conductor\'s id from conversations.list, or "conductor" for your own',
        );
      const start = flag(input.start, "start", false);
      if (start && input.to === "conductor")
        fail('start goes with a conductor\'s id, not "conductor"');
      return {
        to: input.to,
        text: controlText(input.text, "text", PROMPT_MAX),
        ...summaryOf(input.summary),
        ...(start ? { start } : {}),
      };
    },
  },
  "loop.next": {
    fields: ["minutes", "reason"],
    parse: (input) => {
      if (input.minutes === undefined)
        fail(
          `Provide minutes: a whole number from ${LOOP_MINUTES_MIN} to ${LOOP_MINUTES_MAX}`,
        );
      return {
        minutes: count(
          input.minutes,
          "minutes",
          LOOP_MINUTES_MIN,
          LOOP_MINUTES_MAX,
          LOOP_MINUTES_MIN,
        ),
        ...reasonOf(input.reason),
      };
    },
  },
  "loop.stop": {
    fields: ["reason"],
    parse: (input) => reasonOf(input.reason),
  },
  "chain.start": {
    fields: ["title", "steps", "loop", "check", "taskId"],
    parse: parseChainStart,
  },
  "chain.get": {
    fields: ["chainId"],
    parse: (input) => ({ chainId: parseChainId(input.chainId) }),
  },
  "chain.continue": {
    fields: ["chainId", "extraRounds"],
    parse: (input) => ({
      chainId: parseChainId(input.chainId),
      ...parseExtraRounds(input.extraRounds),
    }),
  },
  "chain.stop": {
    fields: ["chainId"],
    parse: (input) => ({ chainId: parseChainId(input.chainId) }),
  },
  "memory.append": {
    fields: ["text", "about"],
    parse: (input) => {
      if (typeof input.text !== "string" || !input.text.trim())
        fail("Provide text as a non-empty string: the one fact to add");
      if (input.text.length > MEMORY_NOTES_MAX)
        fail(
          `text is longer than ${MEMORY_NOTES_MAX} characters: add one short fact`,
        );
      return { text: input.text.trim(), ...aboutOf(input.about) };
    },
  },
  "memory.write": {
    fields: ["notes", "notesUpdatedAt", "about"],
    parse: (input) => {
      if (
        input.notesUpdatedAt === undefined ||
        input.notesUpdatedAt === null ||
        input.notesUpdatedAt === ""
      )
        fail(MEMORY_WRITE_NEEDS_VERSION);
      if (
        typeof input.notesUpdatedAt !== "number" ||
        !Number.isInteger(input.notesUpdatedAt) ||
        input.notesUpdatedAt < 0
      )
        fail(
          "notesUpdatedAt must be the integer memory_read gave you (0 when you have no notes yet)",
        );
      if (typeof input.notes !== "string")
        fail('Provide notes as a string; "" clears them');
      if (input.notes.length > MEMORY_NOTES_MAX)
        fail(
          `notes is longer than ${MEMORY_NOTES_MAX} characters: keep what matters, they replace the old ones`,
        );
      return {
        notes: input.notes.trim(),
        notesUpdatedAt: input.notesUpdatedAt,
        ...aboutOf(input.about),
      };
    },
  },
  "conductors.create": {
    fields: [
      "name",
      "instructions",
      "icon",
      "agent",
      "model",
      "effort",
      "contextFiles",
      "permission",
    ],
    parse: (input) => {
      const name = controlText(input.name, "name", LEAD_NAME_MAX);
      if (/[\r\n]/.test(name)) fail("name must be one line");
      const out: SessionInputs["conductors.create"] = { name };
      if (input.instructions !== undefined) {
        if (
          typeof input.instructions !== "string" ||
          input.instructions.length > LEAD_INSTRUCTIONS_MAX
        )
          fail(
            `instructions must be a string of at most ${LEAD_INSTRUCTIONS_MAX} characters`,
          );
        out.instructions = input.instructions;
      }
      if (input.icon !== undefined)
        out.icon = oneOf(input.icon, LEAD_ICONS, "icon");
      if (input.agent !== undefined)
        out.agent = oneOf(input.agent, CONDUCTOR_AGENTS, "agent");
      if (input.model !== undefined) {
        // An OpenCode conductor's model is OpenCode's `provider/model` (BE-31).
        if (out.agent === "opencode")
          out.model = sessionModel(input.model, "opencode");
        else if (
          typeof input.model !== "string" ||
          !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(input.model)
        )
          fail("model must be a model id; leave it out for yours");
        else out.model = input.model;
      }
      if (input.effort !== undefined)
        out.effort = controlEffort(input.effort, "effort");
      if (input.contextFiles !== undefined) {
        if (
          !Array.isArray(input.contextFiles) ||
          input.contextFiles.length > LEAD_CONTEXT_FILES_MAX
        )
          fail(
            `contextFiles must list at most ${LEAD_CONTEXT_FILES_MAX} paths`,
          );
        out.contextFiles = [
          ...new Set(
            input.contextFiles.map((entry, index) =>
              contextPath(entry, `Context file ${index + 1}`),
            ),
          ),
        ];
      }
      if (input.permission !== undefined)
        out.permission = oneOf(input.permission, PERMISSIONS, "permission");
      return out;
    },
  },
  "conductors.stop": {
    fields: ["to", "session"],
    parse: (input) => {
      const out: SessionInputs["conductors.stop"] = {
        to: conductorTarget(input.to, "to"),
      };
      if (input.session !== undefined) out.session = sessionId(input.session);
      return out;
    },
  },
  "conductors.reset": {
    fields: ["to", "wrapUp"],
    parse: (input) => ({
      to: conductorTarget(input.to, "to"),
      ...(flag(input.wrapUp, "wrapUp", false) ? { wrapUp: true } : {}),
    }),
  },
  "conductors.update": {
    fields: [
      "id",
      "name",
      "icon",
      "instructions",
      "model",
      "effort",
      "contextFiles",
      "permission",
      "disableConnectors",
    ],
    parse: (input) => {
      const out: SessionInputs["conductors.update"] = {
        id: conductorTarget(input.id, "id"),
      };
      if (input.name !== undefined) {
        out.name = controlText(input.name, "name", LEAD_NAME_MAX);
        if (/[\r\n]/.test(out.name)) fail("name must be one line");
      }
      if (input.icon !== undefined)
        out.icon = oneOf(input.icon, LEAD_ICONS, "icon");
      if (input.instructions !== undefined) {
        if (
          typeof input.instructions !== "string" ||
          input.instructions.length > LEAD_INSTRUCTIONS_MAX
        )
          fail(
            `instructions must be a string of at most ${LEAD_INSTRUCTIONS_MAX} characters`,
          );
        out.instructions = input.instructions;
      }
      if (input.model !== undefined) {
        if (
          typeof input.model !== "string" ||
          !(
            /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(input.model) ||
            OPENCODE_MODEL_ID.test(input.model)
          )
        )
          fail("model must be a model id (OpenCode's are provider/model)");
        out.model = input.model;
      }
      if (input.effort !== undefined)
        out.effort = controlEffort(input.effort, "effort");
      if (input.contextFiles !== undefined) {
        if (
          !Array.isArray(input.contextFiles) ||
          input.contextFiles.length > LEAD_CONTEXT_FILES_MAX
        )
          fail(
            `contextFiles must list at most ${LEAD_CONTEXT_FILES_MAX} paths`,
          );
        out.contextFiles = [
          ...new Set(
            input.contextFiles.map((entry, index) =>
              contextPath(entry, `Context file ${index + 1}`),
            ),
          ),
        ];
      }
      if (input.permission !== undefined)
        out.permission = oneOf(input.permission, PERMISSIONS, "permission");
      if (input.disableConnectors !== undefined)
        out.disableConnectors = controlConnectors(
          input.disableConnectors,
          "disableConnectors",
        );
      return out;
    },
  },
  "routines.list": { fields: [], parse: () => ({}) },
  "routines.create": {
    fields: ROUTINE_TOOL_FIELDS,
    parse: (input) => routineFields(input),
  },
  "routines.update": {
    fields: ["id", ...ROUTINE_TOOL_FIELDS],
    parse: (input) => ({
      id: routineTarget(input.id),
      ...routineFields(input),
    }),
  },
  "routines.set_enabled": {
    fields: ["id", "enabled"],
    parse: (input) => {
      if (typeof input.enabled !== "boolean")
        fail("enabled must be true or false");
      return { id: routineTarget(input.id), enabled: input.enabled };
    },
  },
};

const ROUTINE_TARGET = /^[A-Za-z0-9][A-Za-z0-9:_.-]{0,127}$/;

function routineTarget(value: unknown): string {
  if (typeof value !== "string" || !ROUTINE_TARGET.test(value))
    fail("id must be a routine id from routines.list");
  return value;
}

/**
 * The shape of a routine's fields, each only when sent. Their meaning (the
 * schedule, the zone, the caps) is main's to judge.
 */
function routineFields(input: Record<string, unknown>): RoutineToolFields {
  const out: RoutineToolFields = {};
  if (input.name !== undefined) {
    out.name = controlText(input.name, "name", 200);
    if (/[\r\n]/.test(out.name)) fail("name must be one line");
  }
  if (input.prompt !== undefined)
    out.prompt = controlText(input.prompt, "prompt", 20_000);
  if (input.schedule !== undefined) {
    if (
      !input.schedule ||
      typeof input.schedule !== "object" ||
      Array.isArray(input.schedule)
    )
      fail("schedule must be an object");
    out.schedule = input.schedule as Record<string, unknown>;
  }
  if (input.timezone !== undefined) {
    if (typeof input.timezone !== "string" || input.timezone.length > 64)
      fail("timezone must be an IANA zone such as Asia/Ho_Chi_Minh");
    out.timezone = input.timezone;
  }
  if (input.allowWrites !== undefined)
    out.allowWrites = flag(input.allowWrites, "allowWrites");
  // BE-56: Claude unless named; Antigravity is the one other routines run on.
  if (input.agent !== undefined) {
    if (input.agent !== "claude" && input.agent !== "antigravity")
      fail('agent must be "claude" or "antigravity"');
    out.agent = input.agent;
  }
  // BE-53: their meaning (which model, which rule) is main's to judge.
  if (input.model !== undefined)
    out.model = controlText(input.model, "model", 100);
  if (input.effort !== undefined)
    out.effort = controlText(input.effort, "effort", 20);
  if (input.allowCommands !== undefined) {
    if (
      !Array.isArray(input.allowCommands) ||
      input.allowCommands.length > 5 ||
      input.allowCommands.some(
        (rule) => typeof rule !== "string" || rule.length > 300,
      )
    )
      fail("allowCommands must be a list of at most 5 Bash rules");
    out.allowCommands = input.allowCommands as string[];
  }
  if (input.enabled !== undefined) out.enabled = flag(input.enabled, "enabled");
  return out;
}

/** A conductor's id or a conductor conversation's id (BE-21). */
const CONDUCTOR_TARGET = /^[A-Za-z0-9][A-Za-z0-9:_-]{0,63}$/;

function conductorTarget(value: unknown, label: string): string {
  if (typeof value !== "string" || !CONDUCTOR_TARGET.test(value))
    fail(`${label} must be an id from conversations.list`);
  return value;
}

function ledgerEntry(value: unknown): ConductorLedgerEntry | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const entry = value as Record<string, unknown>;
  if (
    !isSessionAgent(entry.agent) ||
    !isAgentSessionIdOf(entry.agent, entry.sessionId) ||
    typeof entry.title !== "string" ||
    typeof entry.model !== "string" ||
    !SESSION_STATUSES.includes(entry.status as SessionStatus) ||
    typeof entry.summary !== "string" ||
    typeof entry.updatedAt !== "number" ||
    !Number.isFinite(entry.updatedAt)
  )
    return null;
  const out: ConductorLedgerEntry = {
    sessionId: entry.sessionId,
    title: entry.title.slice(0, AGENT_NAME_MAX),
    agent: entry.agent,
    model: entry.model,
    status: entry.status as SessionStatus,
    summary: entry.summary.slice(0, MEMORY_SUMMARY_MAX),
    updatedAt: entry.updatedAt,
  };
  if (typeof entry.taskId === "string" && TASK_ID.test(entry.taskId))
    out.taskId = entry.taskId;
  return out;
}

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

function runTask(value: unknown): ConductorRunTask | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const task = value as Record<string, unknown>;
  if (
    typeof task.title !== "string" ||
    !isSessionAgent(task.agent) ||
    typeof task.model !== "string" ||
    !RUN_TASK_OUTCOMES.includes(task.outcome as RunTaskOutcome)
  )
    return null;
  const out: ConductorRunTask = {
    title: task.title.slice(0, AGENT_NAME_MAX),
    agent: task.agent,
    model: task.model,
    tier: TIERS.includes(task.tier as Tier) ? (task.tier as Tier) : null,
    effort: EFFORTS.includes(task.effort as Effort)
      ? (task.effort as Effort)
      : null,
    outcome: task.outcome as RunTaskOutcome,
  };
  if (typeof task.error === "string" && task.error)
    out.error = task.error.slice(0, MEMORY_RUN_ERROR_MAX);
  return out;
}

function runEntry(value: unknown): ConductorRunEntry | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const entry = value as Record<string, unknown>;
  if (
    typeof entry.runId !== "string" ||
    !entry.runId ||
    typeof entry.title !== "string" ||
    !RUN_END_STATUSES.includes(entry.status as RunEndStatus) ||
    !isFiniteNumber(entry.createdAt) ||
    !isFiniteNumber(entry.endedAt) ||
    !Array.isArray(entry.tasks)
  )
    return null;
  return {
    runId: entry.runId,
    title: entry.title.slice(0, AGENT_NAME_MAX),
    status: entry.status as RunEndStatus,
    createdAt: entry.createdAt,
    endedAt: entry.endedAt,
    tasks: entry.tasks
      .map(runTask)
      .filter((task): task is ConductorRunTask => task !== null)
      .slice(0, MEMORY_RUN_TASKS_MAX),
  };
}

/**
 * A memory as read back from disk, made safe to use: entries of a bad shape
 * and repeats of a session dropped, the ledger sorted newest first and cut
 * to {@link MEMORY_LEDGER_MAX}, summaries and notes cut to their limits. Runs
 * get the same: a bad entry or a repeat of a run is dropped, the rest sorted
 * newest first and cut to {@link MEMORY_RUNS_MAX}; a memory without runs
 * reads with none.
 * Anything that is not a memory reads as an empty one.
 */
export function normalizeConductorMemory(value: unknown): ConductorMemory {
  if (!value || typeof value !== "object" || Array.isArray(value))
    return emptyConductorMemory();
  const memory = value as Record<string, unknown>;
  const ledger = (Array.isArray(memory.ledger) ? memory.ledger : [])
    .map(ledgerEntry)
    .filter((entry): entry is ConductorLedgerEntry => entry !== null)
    .sort((a, b) => b.updatedAt - a.updatedAt);
  const seenRuns = new Set<string>();
  const runs = (Array.isArray(memory.runs) ? memory.runs : [])
    .map(runEntry)
    .filter((entry): entry is ConductorRunEntry => entry !== null)
    .sort((a, b) => b.endedAt - a.endedAt)
    .filter((entry) => {
      if (seenRuns.has(entry.runId)) return false;
      seenRuns.add(entry.runId);
      return true;
    })
    .slice(0, MEMORY_RUNS_MAX);
  const seen = new Set<string>();
  const notes =
    typeof memory.notes === "string"
      ? memory.notes.slice(0, MEMORY_NOTES_MAX)
      : "";
  const updatedAt =
    typeof memory.updatedAt === "number" && Number.isFinite(memory.updatedAt)
      ? memory.updatedAt
      : 0;
  return {
    runs,
    ledger: ledger
      .filter((entry) => {
        if (seen.has(entry.sessionId)) return false;
        seen.add(entry.sessionId);
        return true;
      })
      .slice(0, MEMORY_LEDGER_MAX),
    notes,
    updatedAt,
    // A file from before BE-62 has no notes version: the notes were last
    // written no later than the memory was, and an empty one never was.
    notesUpdatedAt:
      typeof memory.notesUpdatedAt === "number" &&
      Number.isFinite(memory.notesUpdatedAt)
        ? memory.notesUpdatedAt
        : notes
          ? updatedAt
          : 0,
  };
}

/** The fields each action takes, for `--help` and error messages. */
export function sessionFields(action: SessionAction): readonly string[] {
  return SCHEMAS[action].fields;
}

/**
 * Check one `sessions.*` call's input: only its fields, each of its shape.
 *
 * @throws {ControlInputError} On an unknown action or field, or a bad value.
 */
export function parseSessionInput(
  action: unknown,
  input: unknown,
): SessionCall {
  if (!isSessionAction(action))
    fail(
      `Unknown action ${JSON.stringify(action)}. Use one of: ${SESSION_ACTIONS.join(", ")}`,
    );
  const schema = SCHEMAS[action] as {
    fields: readonly string[];
    parse: (input: Record<string, unknown>) => unknown;
  };
  const checked = controlObject(
    input ?? {},
    schema.fields,
    `${action}'s input`,
  );
  return { action, input: schema.parse(checked) } as SessionCall;
}

/**
 * Check one line from the CLI for a `sessions.*` action.
 *
 * @throws {ControlInputError} On anything {@link parseSessionInput} refuses,
 *   or an envelope with a missing or unknown field.
 */
export function parseSessionRequest(
  value: unknown,
): SessionCall & { token: string; requestId: string } {
  const envelope = controlObject(
    value,
    ["token", "action", "input", "requestId"],
    "The request",
  );
  if (typeof envelope.token !== "string" || !envelope.token)
    fail("The request carries no token");
  return {
    ...parseSessionInput(envelope.action, envelope.input),
    token: envelope.token,
    requestId: controlRequestId(envelope.requestId),
  };
}

/** `--help`'s lines for the `sessions.*` actions. */
export const SESSION_HELP: Record<SessionAction, string> = {
  "sessions.start": `  sessions.start {"title":"Short title","prompt":"Self-contained instructions",
                  "agent":"${SESSION_AGENTS.join("|")}",
                  "model":"<model id>","effort":"${EFFORTS.join("|")}",
                  "tier":"${TIERS.join("|")}","reason":"Why it needs it",
                  "instance":"<instance id>",
                  "specialist":"producer","taskId":"FE-98","connectors":["slack"],
                  "notifyOnComplete":true,"userAccess":false,
                  "cacheTtl":"1h","summary":"A few words"}
            Conductors only. Start a separate session in this project's
            checkout and submit the prompt as its first turn. It runs on
            your permission mode, under the title, and is yours: the user
            reaches it through you, not the Agents rail, and sees it
            read-only unless "userAccess" is true (they may then send to
            it, stop it and answer its permissions too). "agent"
            defaults to yours. A Claude session with no "model",
            "specialist" or "instance" runs a tier: "standard" (Sonnet,
            effort medium) unless "tier" says "light" (Haiku, effort low,
            for a chore: a lookup, a summary, board bookkeeping, a
            read-only question) or "heavy" (Opus). An Opus model or
            "tier":"heavy" needs "reason", one line on why. Otherwise
            "model" and "effort" default to yours on your agent, else that
            agent's default (OpenCode's model is provider/model,
            Antigravity's agy:<id>).
            "instance" (an id from models.list's instances) runs it on that
            account of its agent; left out, the agent's default account.
            "specialist" (at most ${ROLE_NAME_MAX} characters; "role" is its
            old name) names one of your specialists: it sets the agent and
            model (naming another agent or model is refused) and its
            effort, if it has one, wins over "effort"; its instructions and
            context files go before your prompt. A specialist that asks the
            user before starting is not started: the answer has status
            "awaiting-user" and an approvalId, the user allows or denies it
            in Lanework (you cannot), and you hear which. "taskId" names the
            board card it works on. "connectors" names the connectors (MCP
            servers) of yours it may use; left out, it gets none, so name
            only those its task needs. Pass "cacheTtl":"1h" when the
            session will wait more than 5 minutes between turns (long
            builds or tests, waiting on the user or a review); leave it
            out otherwise. Unless notifyOnComplete is false,
            Lanework tells you once its turn ends: review it then and
            report to the user. Returns as soon as the session started,
            with its sessionId. At most
            ${SESSIONS_RUNNING_MAX} of your sessions may work at once. "summary"
            (at most ${SUMMARY_MAX} characters, optional) is what the user
            reads first: the chat shows the prompt folded under it.`,
  "sessions.list": `  sessions.list {}
            The sessions you started, newest first, with their status:
            working, waiting (on the user), idle, failed or terminal.`,
  "sessions.read": `  sessions.read {"sessionId":"...","limit":2,"maxChars":${READ_CHARS_DEFAULT}}
            The last exchanges of one of your sessions (1-${READ_LIMIT_MAX}),
            prompts and replies only, each cut to maxChars
            (${READ_CHARS_MIN}-${READ_CHARS_MAX}), and under "waiting" the
            permission requests it waits on (requestId, tool, ask): answer
            those with sessions.answer.`,
  "sessions.send": `  sessions.send {"sessionId":"...","prompt":"...","notifyOnComplete":true,
                 "summary":"A few words"}
            A follow-up to one of your sessions. Refused while it works or
            waits on the user. notifyOnComplete and summary work as in
            start.`,
  "sessions.access": `  sessions.access {"sessionId":"...","userAccess":true}
            Let the user work in one of your sessions (true), or make it
            read-only to them again (false). Both fields are required. Only
            the conductor that started a session may change it. Returns its
            access as it stands now.`,
  "sessions.answer": `  sessions.answer {"sessionId":"...","requestId":"...","allow":false,
                   "message":"Why it was denied"}
            Answer a permission request one of your sessions waits on (its
            requestId from sessions.read). A session the user has no access
            to waits on you: allow only what its task needs, deny with a
            reason otherwise ("message", at most ${PROMPT_MAX} characters,
            told to the session on a deny only). Refused when the user has access and answers it
            themselves, and for a question: deny it, or give the user access
            so they answer it.`,
  "memory.read": `  memory.read {}
            Conductors only. What you remember of this project across your
            conversations: your last ${MEMORY_LEDGER_MAX} sessions (title, agent,
            model, taskId, status, a summary of at most ${MEMORY_SUMMARY_MAX}
            characters), newest first, the last ${MEMORY_RUNS_MAX} orchestration
            runs you led (title, status, and per worker its agent, model,
            tier and outcome: accepted, cancelled, failed, blocked,
            interrupted or unreviewed), and your notes with their
            "notesUpdatedAt" version (0 when you have none yet). Read it
            before you plan. The project's Assistant also gets "profile":
            {"text","profileUpdatedAt"}, what it remembers about the user.`,
  "memory.append": `  memory.append {"text":"One new decision or fact"}
            Conductors only. Add the text to your notes for this project on
            a new line; the rest stays. Refused when the notes would grow
            past ${MEMORY_NOTES_MAX} characters: then rewrite them shorter
            with memory.write. Prefer it for one new fact.
            The project's Assistant only: with "about":"you", add it to
            what it remembers about the user instead (FE-218).`,
  "models.list": `  models.list {"agent":"claude|codex|opencode|antigravity","query":"sonnet"}
            The models a proposal's tasks may name, grouped by agent
            (OpenCode's by provider: the id is provider/model). A
            conductor with its own workers gets those only, with their
            tier, its specialists under "specialists" (start one with
            sessions.start {"specialist":...}; one that asks the user before
            starting waits on their Allow), and every conductor how each
            model fared in its runs. Both fields are optional.`,
  "thread.read": `  thread.read {"session":"1135a96a","after":-1,"limit":10}
            Any conversation Lanework started. Read the turns of your own
            thread: its earlier sessions (after a switch of agent) and the
            conversation it was handed off from. A handoff block names
            each turn as <session>:<index> and lists the ones it left out.
            {} lists the sessions with their turn counts; {"ref":"1135a96a:42"}
            reads one turn (each cut at ${THREAD_READ_TURN_CHARS} characters:
            pass "textOffset":<nextTextOffset> to read on); {"session":...}
            pages through one session (at most ${THREAD_READ_LIMIT_MAX} turns,
            32 KB a call; follow "next"). Tool calls come as name and
            summary; "includeTools":true adds their outputs. Read a turn
            only when the request needs it.`,
  "conversations.list": `  conversations.list {}
            Whom you may message (PD-06): a conductor, the other
            conductors of this project; a session a conductor started,
            that conductor ("to":"conductor"). Each with its agent and
            whether it is busy. The project's Assistant gets every
            conductor conversation, "to" its conversation id, with its
            conductor, role and status (idle, running, waiting). It also
            gets each conductor with no conversation yet: status
            "unopened", "to" its conductor id; message it with
            "start":true (conversations.message) to start one.`,
  "conversations.message": `  conversations.message {"to":"<conductor id>|conductor","text":"...",
                         "summary":"A few words","start":false}
            Message another conversation of this project (PD-06). The
            first message between two conversations asks the user; at most
            20 an hour to one. A busy one reads it once its turn ends. When
            both of you run on Claude it answers "send-it" with an address:
            send the text yourself with SendMessage to it (Lanework checks
            it arrived, and delivers it otherwise). The project's Assistant
            only: "start":true with a conductor's id starts that
            conductor's conversation when it has none, this message its
            first turn (at most 3 you started open at once).`,
  "loop.next": `  loop.next {"minutes":30,"reason":"A few words"}
            Self-paced routine runs only (FE-172). When the routine
            runs next: "minutes" (${LOOP_MINUTES_MIN}-${LOOP_MINUTES_MAX}) after
            this run ends, sooner while work is in flight, later when nothing
            moves. Call it once, near the end; the last call wins. Without
            it the routine's own default applies. "reason" (at most
            ${SUMMARY_MAX} characters, optional) shows in the run's history.`,
  "loop.stop": `  loop.stop {"reason":"A few words"}
            Self-paced routine runs only (FE-172). End the loop: no run
            is scheduled after this one until the user turns it on again.
            Call it when the work it watches is done or can no longer move.`,
  ...CHAIN_HELP,
  "memory.write": `  memory.write {"notes":"Decisions, open threads, what to check next","notesUpdatedAt":1767225600000}
            Conductors only. Replace your notes for this project, at most
            ${MEMORY_NOTES_MAX} characters: send everything worth keeping, the
            old notes are gone. "" clears them. Lanework keeps the ledger.
            "notesUpdatedAt" is required: the one memory.read gave you (0
            when you have no notes yet). The write is refused, with the
            current one, when your notes changed since: read again, merge,
            then write.
            The project's Assistant only: with "about":"you", rewrite what
            it remembers about the user instead, in sections (FE-218); then
            "notesUpdatedAt" is memory.read's profile.profileUpdatedAt.`,
  "conductors.create": `  conductors.create {"name":"Release captain","instructions":"## Role\\n...",
                  "icon":"Robot02Icon","agent":"${CONDUCTOR_AGENTS.join('"|"')}",
                  "model":"<model id>","effort":"${EFFORTS.join("|")}",
                  "contextFiles":["docs/release.md"],
                  "permission":"${PERMISSIONS.join("|")}"}
            Any conversation Lanework started. Save a conductor of your own
            in this project, as the Conductors rail's dialog would, and
            return its id. Only "name" is required: "agent", "model" and
            "effort" default to yours, "instructions" to the dialog's
            template, "contextFiles" (project-relative) to none,
            "permission" to the composer's default. Never replaces one: a
            taken id gets -2, -3... It does not start the conductor or make
            it the default; the user opens it from the rail.
            icon: ${LEAD_ICONS.join(", ")}.`,
  "conductors.stop": `  conductors.stop {"to":"<conductor id>","session":"<session id>"}
            The project's Assistant only (BE-21). Stop a conductor as the
            rail's Stop does: its running turns, the sessions it started and
            its run end. Conversations and memory stay; its next message
            starts it again. "to" is a conductor's id or a conductor
            conversation's id (conversations.list). With "session", stop
            only that one session it started. Never the Assistant itself or
            the user's own conversations.`,
  "conductors.reset": `  conductors.reset {"to":"<conductor id>","wrapUp":true}
            The project's Assistant only (BE-21). Reset a conductor: its old
            conversation moves under the conductor's Sessions and its
            process ends. A plain reset starts the next conversation with no
            handoff; "wrapUp":true first asks the conductor for a handoff
            and starts the next conversation from it.`,
  "conductors.update": `  conductors.update {"id":"<conductor id>","name":"...","icon":"...",
                    "instructions":"## Role\\n...","model":"<model id>",
                    "effort":"${EFFORTS.join("|")}","contextFiles":["docs/x.md"],
                    "permission":"${PERMISSIONS.join("|")}",
                    "disableConnectors":["slack"]}
            The project's Assistant only (BE-21). Edit a conductor of this
            project; send only what changes. "permission" may only be
            lowered, and a connector only turned off ("disableConnectors"):
            raising either stays the user's. A repo conductor takes only
            "disableConnectors". icon: ${LEAD_ICONS.join(", ")}.`,
  "routines.list": `  routines.list {}
            The project's Assistant only (FE-234). This project's routines.`,
  "routines.create": `  routines.create {"name":"...","prompt":"...","schedule":{"kind":"preset",
                   "preset":"weekdays","hour":9,"minute":0},
                   "timezone":"Asia/Ho_Chi_Minh","allowWrites":false}
            The project's Assistant only (FE-234). Save a routine, always Off.
            It first runs at its first slot, never at once.`,
  "routines.update": `  routines.update {"id":"<routine id>","name":"...","prompt":"...",
                   "schedule":{...},"timezone":"...","allowWrites":false}
            The project's Assistant only (FE-234). Edit a routine; send only
            what changes. Never turns it on or off.`,
  "routines.set_enabled": `  routines.set_enabled {"id":"<routine id>","enabled":true}
            The project's Assistant only (FE-234). Turn a routine on or off.`,
};

/**
 * What a conversation the app started is told about `conductors.create`,
 * once, when its process starts (BE-01). Fixed text, so a conversation's
 * prompt prefix never changes between its turns.
 */
export const CREATE_CONDUCTOR_HINT = `Lanework: when the user asks you to create a conductor (a saved team lead in the Lanework app's Conductors rail), call the conductors_create tool (lanework_control), or without it run \`"$${SESSIONS_ENV.cli}" conductors.create --json '{"name":"..."}'\` in the shell; add "instructions", "agent", "model", "effort", "contextFiles", "icon" or "permission" only when the user asked for them. Run it with --help for the fields. It prints one JSON line with the new conductor's id. Never print the LANEWORK_* environment variables.`;

// ─── Stop a conductor (the rail's Stop) ─────────────────────────────────────
//
// Stop on a conductor's row ends every engine it still has in the project:
// its conversations (the current one and any earlier one still running),
// the sessions it started, and the run it leads. A turn in progress is cut
// off; conversations, transcripts, the ledger and memory stay, and the next
// message starts it again.

export const conductorChannels = {
  /** What Stop would end now, without ending anything. */
  stopPreview: "conductors:stop-preview",
  /** End it all; answers with what was ended. */
  stopAll: "conductors:stop-all",
} as const;

/** The run a conductor leads, as Stop ends it. */
export interface ConductorStopRun {
  id: string;
  title: string;
  /** Its workers with a turn running now. */
  workers: number;
}

/** What Stop ended, or would end. */
export interface ConductorStopSummary {
  /** Its conversations with a live engine: the current one, earlier ones. */
  conversations: number;
  /** Sessions it started, with a live engine. */
  sessions: number;
  /** The newest run it leads that is active or paused; null for none. */
  run: ConductorStopRun | null;
}

/** {@link ConductorStopSummary} before Stop, with what the dialog says. */
export interface ConductorStopPreview extends ConductorStopSummary {
  /** One of its conversations is in the middle of a turn. */
  answering: boolean;
}

/** Whether Stop has anything to end. */
export function hasConductorStop(summary: ConductorStopSummary): boolean {
  return (
    summary.conversations > 0 || summary.sessions > 0 || summary.run !== null
  );
}

// ─── Starts waiting on the user (FE-223) ────────────────────────────────────

/** The IPC channels of the `sessions.start` calls waiting on the user. */
export const paidStartChannels = {
  /** A conductor conversation's paid starts, oldest first. */
  list: "conductors:paid-starts-list",
  /** The user allows or denies one. Main → renderer: a chain `paid-start` event. */
  answer: "conductors:paid-starts-answer",
} as const;

/**
 * A `sessions.start` on a specialist that asks the user before starting,
 * waiting on their Allow. Kept in main's memory only: a restart drops it.
 */
export interface PaidStartInfo extends PaidSpecialist {
  approvalId: string;
  project: string;
  /** The conductor conversation that asked, where the card stands. */
  conductorConversation: string;
  title: string;
  prompt: string;
  createdAt: number;
}

/** What the user's answer did. */
export interface PaidStartAnswer {
  approvalId: string;
  allowed: boolean;
  /** The session it started; null on a deny. */
  sessionId: string | null;
}

/** Paid starts in the renderer (`window.desktop.conductors.paidStarts`). */
export interface DesktopPaidStartsApi {
  list: (
    project: string,
    conductorConversation: string,
  ) => Promise<PaidStartInfo[]>;
  /**
   * Allow starts the session as `sessions.start` would have; deny drops it.
   * The conductor hears either way.
   */
  answer: (
    project: string,
    approvalId: string,
    allow: boolean,
  ) => Promise<PaidStartAnswer>;
}

/** Stop for a conductor in the renderer. `lead` is a lead ref. */
export interface DesktopConductorsApi {
  stopPreview: (project: string, lead: string) => Promise<ConductorStopPreview>;
  stopAll: (project: string, lead: string) => Promise<ConductorStopSummary>;
  /** A conductor's session chains (FE-180). */
  chains: DesktopChainsApi;
  /**
   * Its `sessions.start` calls waiting on the user (FE-223); their events
   * come through `chains.onEvent`.
   */
  paidStarts: DesktopPaidStartsApi;
}
