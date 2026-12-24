// What the conversation engines tell orchestration (FE-87), and what they ask
// it, without importing it.
//
// The engines (`conversation/engine.ts`, `conversation/codex-engine.ts`) run
// every chat's CLI. A run's lead and workers are ordinary conversations, so
// orchestration listens here instead of wrapping them:
//
// - `env`: the extra environment one CLI process starts with. The lead gets
//   the control endpoint and its token; a worker gets its private scratch as
//   TMPDIR. Every other process gets neither.
// - `event`: every event an engine emits, with the folder it runs in.
// - `write`: a tool call that writes files, as soon as the CLI names it.
// - `result`: the text a turn ended with.
// - `guard`: whether a process is a lead whose run is active or paused
//   (FE-136/D1). Its edit tools are off: Claude starts without them, Codex
//   runs read-only so a write asks. Asked again when each turn starts.
// - `worker`: whether a process is a run worker's (FE-165). Its permission
//   requests are orchestration's to answer, after its write-scope guard, so
//   the engine never answers one from the project's rules itself.
//
// A conductor's sessions add their own `env` (`setSessionsEnv`): the token
// any conversation but a worker's starts with, checked on each call.
//
// Nothing here imports Electron or the engines.

import type { AssistantAskPlan } from "../../../shared/assistant";
import { SESSIONS_ENV } from "../../../shared/conductor-sessions";
import type { ConversationEvent } from "../../../shared/conversation";
import {
  CONTROL_ENV,
  connectorDenyList,
  isLegacyConnectors,
  type LeadConnectors,
  type LegacyLeadConnectors,
} from "../../../shared/orchestration";
import { isClaudeAiConnector } from "../connectors/flags";
import { withGitGuard, workerGitDeny } from "./git-guard";

/** Which process an engine is about to start. */
export interface EngineTarget {
  project: string;
  /** Null for a Codex conversation Codex has not named yet. */
  conversation: string | null;
  /** The folder it runs in: a worker's is its own worktree. */
  folder: string;
  /**
   * The conversation's id as it is now: a new Codex conversation's is named
   * after its process started.
   */
  named?: () => string | null;
  /**
   * The conductor whose own conversation this is, when its process starts
   * before the store binds it: a new conversation's first (FE-225).
   */
  conductor?: string;
}

/** A tool call that writes files. */
export interface EngineWrite extends EngineTarget {
  /** As the CLI names it: `Edit`, `Write`, `apply_patch`. */
  tool: string;
  /** As the CLI gave them: absolute, or relative to `folder`. */
  paths: string[];
}

/** A turn's tokens (FE-177): uncached input, output, and cache reads. */
export interface EngineUsage {
  input: number;
  output: number;
  cached: number;
}

/** A turn's last answer. */
export interface EngineResult extends EngineTarget {
  text: string;
  /** The CLI said the turn failed. */
  error: boolean;
  /** What the turn used; null when the CLI did not say (FE-177). */
  usage?: EngineUsage | null;
  /**
   * What the turn cost in USD, as the CLI prices it (FE-177): Claude's
   * API-equivalent price; null when the CLI gives none (Codex).
   */
  costUSD?: number | null;
}

export interface EngineTap {
  env?: (target: EngineTarget) => Record<string, string> | null;
  event?: (event: ConversationEvent, folder: string) => void;
  write?: (write: EngineWrite) => void;
  result?: (result: EngineResult) => void;
  guard?: (target: EngineTarget) => boolean;
  worker?: (target: EngineTarget) => boolean;
}

let tap: EngineTap = {};
let sessionsEnv: EngineTap["env"];

/** Install orchestration's listeners; `{}` removes them. */
export function setEngineTap(next: EngineTap): void {
  tap = next;
}

/** Install a conductor's sessions' env; undefined removes it. */
export function setSessionsEnv(next: EngineTap["env"]): void {
  sessionsEnv = next;
}

/**
 * More ears for `result`, beside the tap's own: routines (FE-99) hear how
 * their runs' turns ended without taking the one slot orchestration fills.
 */
const resultListeners = new Set<(result: EngineResult) => void>();

/** Hear every turn's result too. @returns What stops it. */
export function onEngineResult(
  listener: (result: EngineResult) => void,
): () => void {
  resultListeners.add(listener);
  return () => resultListeners.delete(listener);
}

/** The listeners now installed. */
export function engineTap(): EngineTap {
  if (resultListeners.size === 0) return tap;
  return {
    ...tap,
    result: (result) => {
      try {
        tap.result?.(result);
      } finally {
        for (const listener of resultListeners) {
          try {
            listener(result);
          } catch {
            // One listener's fault is not the engine's.
          }
        }
      }
    },
  };
}

/**
 * The environment one engine process starts with.
 *
 * The control variables are always removed first, even when the app itself
 * was started with them (from a lead's own terminal): only the tap may give
 * them, and it gives them to a lead alone. The sessions token goes to every
 * process but a worker's; only a conductor's may use it.
 */
export function agentEnv(
  base: Record<string, string>,
  target: EngineTarget,
): Record<string, string> {
  const env = { ...base };
  delete env[CONTROL_ENV.endpoint];
  delete env[CONTROL_ENV.token];
  delete env[SESSIONS_ENV.token];
  delete env[SESSIONS_ENV.cli];
  const extra = (give: EngineTap["env"]) => {
    try {
      return give?.(target) ?? null;
    } catch {
      return null;
    }
  };
  // The run's env last: a worker's scratch, or a lead's own endpoint.
  const out = { ...env, ...extra(sessionsEnv), ...extra(tap.env) };
  // BE-35: a run worker's process alone carries the git guard.
  return isRunWorker(target) ? withGitGuard(out) : out;
}

/** Whether `target` runs a run worker; false when nothing answers or it throws. */
function isRunWorker(target: EngineTarget): boolean {
  try {
    return tap.worker?.(target) === true;
  } catch {
    return false;
  }
}

/**
 * Whether `target` is a lead whose run is active or paused (FE-136/D1): its
 * edit tools are off. False when nothing answers, or the answer throws.
 */
export function leadGuarded(target: EngineTarget): boolean {
  try {
    return tap.guard?.(target) === true;
  } catch {
    return false;
  }
}

/**
 * Whether `target` runs a run worker (FE-165): orchestration answers its
 * permission requests. True when the answer throws: an engine then leaves
 * the request alone rather than answer what a scope guard might refuse.
 */
export function runWorker(target: EngineTarget): boolean {
  try {
    return tap.worker?.(target) === true;
  } catch {
    return true;
  }
}

/**
 * What one process may reach of the user's MCP servers (FE-166), fixed when
 * it starts.
 */
export interface ConnectorPlan {
  /** Server names denied to this process. */
  deny: string[];
  /**
   * Claude only: start with only the servers in `--mcp-config`
   * (`--strict-mcp-config`), the way a run worker does.
   */
  strict: boolean;
  /**
   * Claude only (FE-225): the process may use no claude.ai connector, so it
   * starts with the whole claude.ai set unloaded, even one the inventory
   * has not seen yet. Never set while a claude.ai Lanework connector exists.
   */
  claudeAiOff?: boolean;
}

/**
 * The connector rule of the conductor behind a process (FE-220): its
 * allowlist, or a pre-FE-220 denylist its migration has not reached yet.
 */
export type ConnectorRule = LeadConnectors | LegacyLeadConnectors;

/**
 * The agents whose conductor policy (FE-179/FE-206) is read at process
 * start: Claude, Codex, Antigravity (BE-25) and OpenCode (BE-31), whose
 * session gets it as permission rules.
 */
export type PolicyAgent = "claude" | "codex" | "antigravity" | "opencode";

/** Where a process's connector rule comes from; main installs it. */
export interface ConnectorSource {
  /**
   * The rule of the conductor behind `target`; null for a process that is
   * no conductor's, which keeps every connector. Called at each process
   * start, so it must do no work for a conversation no conductor owns.
   */
  rule: (
    target: EngineTarget,
    agent: "claude" | "codex",
    conductor: boolean,
  ) => ConnectorRule | null | Promise<ConnectorRule | null>;
  /**
   * The user's non-Lanework servers of `project` as last cached, for a
   * worker's process; never starts a scan of its own account.
   */
  all: (project: string, agent: "claude" | "codex") => Promise<string[]>;
  /**
   * Whether the project's cached inventory holds a claude.ai Lanework
   * connector (FE-225): unloading every claude.ai connector would take it
   * too, so the plan then denies by name only.
   */
  laneworkClaudeAi?: (project: string) => Promise<boolean>;
  /**
   * The tool policy's deny rules of the conductor whose own conversation
   * `target` is (FE-179); [] for any other process, a session it started
   * included.
   */
  denied?: (
    target: EngineTarget,
    agent: PolicyAgent,
  ) => string[] | Promise<string[]>;
  /**
   * The ask plan of the project's Assistant (FE-206) when `target` is its
   * own conversation; null for any other process, a session it started
   * included.
   */
  asks?: (
    target: EngineTarget,
    agent: PolicyAgent,
  ) => AssistantAskPlan | null | Promise<AssistantAskPlan | null>;
  /**
   * Whether `target` is a session a conductor (or the Assistant) started
   * with `sessions.start` (FE-227/D3). An in-memory lookup.
   */
  launched?: (target: EngineTarget) => boolean;
  /**
   * What the cache-TTL rule reads of a session a conductor (or the
   * Assistant) started (BE-26): the `cacheTtl` its start named, and whether
   * the user has access to it now. Null for any other process. Read at each
   * process start, so access granted later counts from the next one (D11).
   */
  launchTtl?: (
    target: EngineTarget,
  ) => LaunchTtl | null | Promise<LaunchTtl | null>;
}

/** What {@link ConnectorSource.launchTtl} answers. */
export interface LaunchTtl {
  /** The `cacheTtl` the start named; absent when it named none. */
  cacheTtl?: "5m" | "1h";
  /** The user may work in the session. */
  userAccess: boolean;
}

let connectorSource: ConnectorSource | undefined;

/** Install the connector source; undefined removes it. */
export function setConnectorSource(next: ConnectorSource | undefined): void {
  connectorSource = next;
}

/**
 * The connectors `target`'s process starts with, or null for all of them.
 *
 * - A run worker gets only Lanework's servers: Claude with
 *   `--strict-mcp-config` when `strictOk` (the args then carry the local
 *   board and the kit themselves), else every cached non-Lanework server
 *   switched off; Codex the same switch-off. (OpenCode has no per-process
 *   switch, see `connectors/flags.ts`.)
 * - A conductor's process, or a session one started, gets its conductor's
 *   rule (FE-220): `inherited` when the caller already knows it (a session
 *   a conductor starts), else the source's answer. An allowlist denies every
 *   cached non-Lanework server of `agent` it does not name; a legacy
 *   denylist denies just its names.
 * - Any other process keeps every connector.
 *
 * NOTE: Built from stored names and the cached inventory only. No scan, no
 * timer, no watcher. An inventory that cannot be read denies nothing: a
 * name the app does not know cannot be switched off. The one exception is
 * `claudeAiOff` (FE-225): a Claude process whose allowlist names no
 * claude.ai connector (a worker's included) starts without the whole set,
 * unless the inventory holds a claude.ai Lanework connector or cannot say.
 */
export async function connectorPlan(
  target: EngineTarget,
  agent: "claude" | "codex",
  options: {
    conductor: boolean;
    inherited?: ConnectorRule;
    strictOk?: boolean;
  },
): Promise<ConnectorPlan | null> {
  let worker = false;
  try {
    worker = tap.worker?.(target) === true;
  } catch {
    worker = false;
  }
  try {
    if (worker) {
      if (agent === "claude" && options.strictOk)
        return { deny: [], strict: true };
      const names = (await connectorSource?.all(target.project, agent)) ?? [];
      const claudeAiOff =
        agent === "claude" && (await claudeAiUnloadable(target.project));
      return planOf(names, claudeAiOff);
    }
    const rule =
      options.inherited ??
      (await connectorSource?.rule(target, agent, options.conductor)) ??
      null;
    if (!rule || !connectorSource) return null;
    // Codex refuses to start when told to switch off a server its config no
    // longer has (see `codexMcpArgs`), so a stale legacy name is dropped; an
    // allowlist only ever denies names the inventory holds. `all` is
    // memoized per folder.
    const legacy = isLegacyConnectors(rule);
    if (legacy && !rule.disabled.length) return null;
    const known = await connectorSource.all(target.project, agent);
    let names = connectorDenyList(rule, known);
    if (agent === "codex" && legacy) {
      const have = new Set(known);
      names = names.filter((name) => have.has(name));
    }
    const claudeAiOff =
      agent === "claude" &&
      !legacy &&
      !rule.enabled.some(isClaudeAiConnector) &&
      (await claudeAiUnloadable(target.project));
    return planOf(names, claudeAiOff);
  } catch {
    // A list that cannot be read starts the process as it always did.
    return null;
  }
}

/** A plan denying `names`, or null when it changes nothing. */
function planOf(names: string[], claudeAiOff: boolean): ConnectorPlan | null {
  if (!names.length && !claudeAiOff) return null;
  return claudeAiOff
    ? { deny: names, strict: false, claudeAiOff }
    : { deny: names, strict: false };
}

/**
 * Whether every claude.ai connector of `project` may be unloaded at once
 * (FE-225): only when the inventory answers that it holds no claude.ai
 * Lanework connector. No answer, or one that throws, keeps the set loaded.
 */
async function claudeAiUnloadable(project: string): Promise<boolean> {
  const ask = connectorSource?.laneworkClaudeAi;
  if (!ask) return false;
  try {
    return !(await ask(project));
  } catch {
    return false;
  }
}

/**
 * The tools a conductor's own process starts without (FE-179): its lead's
 * `toolPolicy.deny`. [] for every other process: a run worker, a session the
 * conductor started, a plain chat. Read once at process start, as
 * {@link connectorPlan} is.
 */
export async function conductorToolDeny(
  target: EngineTarget,
  agent: PolicyAgent,
  conductor: boolean,
): Promise<string[]> {
  if (!conductor) return [];
  try {
    if (tap.worker?.(target) === true) return [];
    return [...((await connectorSource?.denied?.(target, agent)) ?? [])];
  } catch {
    // A policy that cannot be read starts the process as it always did.
    return [];
  }
}

/**
 * The commands a run worker's process may not run (BE-35/D1): `Bash(git
 * <cmd>:*)` rules for the git commands that write history or move the
 * checkout. [] for every other process: a conductor's own (FE-179 policy), a
 * session it started, a plain chat. Claude gets them as `--disallowedTools`,
 * OpenCode as deny rules, Codex and agy refuse at their approval gate
 * ({@link workerGitRule}); `agentEnv` adds the git hooks for the rest.
 */
export function workerToolDeny(target: EngineTarget): string[] {
  return isRunWorker(target) ? [...workerGitDeny] : [];
}

/**
 * What the Assistant's own process must ask the user before (FE-206): its
 * policy's `ask` and `always_ask` rows as permission rules. Null for every
 * other process. Read once at process start, as {@link conductorToolDeny}.
 *
 * NOTE: A policy that cannot be read is the defaults (`assistantPolicyOf`),
 * so the locked rows always ask; only a source that throws starts the
 * process without the plan.
 */
export async function assistantAsks(
  target: EngineTarget,
  agent: PolicyAgent,
  conductor: boolean,
): Promise<AssistantAskPlan | null> {
  if (!conductor) return null;
  try {
    if (tap.worker?.(target) === true) return null;
    return (await connectorSource?.asks?.(target, agent)) ?? null;
  } catch (error) {
    console.error("Could not read the Assistant's policy", error);
    return null;
  }
}

/**
 * Whether `target`'s process compacts early (PD-12, widened to the Assistant
 * on 2026-12-08): a conductor's own process, the project Assistant's included,
 * never a run worker's or a session's. Evidence: the Assistant still compacted
 * at about 367k and cost about $56/day at list rates, while named-lead
 * conductors at 200k cut mean context by 44%
 * (.agents/research/2026-12-08-cache-efficiency.md).
 *
 * NOTE: The caller lets the user's own CLAUDE_CODE_AUTO_COMPACT_WINDOW win.
 */
export function compactsEarly(
  target: EngineTarget,
  conductor: boolean,
): boolean {
  if (!conductor) return false;
  try {
    return tap.worker?.(target) !== true;
  } catch {
    return false;
  }
}

/**
 * The prompt-cache TTL `target`'s process starts with (FE-227/D3, BE-26).
 * A session a conductor or the Assistant started takes the `cacheTtl` its
 * start named; else `1h` when the user has access to it (they may leave it
 * idle for long), else `5m`, which suits a session reaped after 5 idle
 * minutes. Null for every other process, a conductor's, the Assistant's and
 * a run worker's included, which keep the CLI's (1h on a subscription).
 *
 * NOTE: A source that is missing or throws answers null: the process keeps
 * the CLI's TTL, as it always did. Chain steps have no "waits for review"
 * state, so they follow the same rule.
 */
export async function sessionCacheTtl(
  target: EngineTarget,
  conductor: boolean,
): Promise<"5m" | "1h" | null> {
  if (conductor) return null;
  try {
    if (tap.worker?.(target) === true) return null;
    if (connectorSource?.launched?.(target) !== true) return null;
    const launch = await connectorSource.launchTtl?.(target);
    if (!launch) return "5m";
    return launch.cacheTtl ?? (launch.userAccess ? "1h" : "5m");
  } catch {
    return null;
  }
}

/**
 * Whether `target`'s process asks the board for its worker role (BE-18/D1):
 * an orchestration run worker, or a session a conductor or the Assistant
 * started (`sessions.start`, a chain's step). False for every other
 * process: a conductor's or the Assistant's own (`conductor`), a routine
 * run, a plain chat.
 *
 * NOTE: A source that is missing or throws answers false: the process keeps
 * the full board toolset, as it always did.
 */
export function boardWorker(target: EngineTarget, conductor: boolean): boolean {
  if (conductor) return false;
  try {
    if (tap.worker?.(target) === true) return true;
    return connectorSource?.launched?.(target) === true;
  } catch {
    return false;
  }
}

/** Tools that write the file their input names. */
export const WRITE_TOOLS = new Set([
  "Edit",
  "Write",
  "MultiEdit",
  "NotebookEdit",
]);

/**
 * The paths a Claude `tool_use` block writes, or null when it writes none.
 */
export function writtenPaths(block: unknown): string[] | null {
  const value = (block ?? {}) as Record<string, unknown>;
  if (value.type !== "tool_use" || typeof value.name !== "string") return null;
  if (!WRITE_TOOLS.has(value.name)) return null;
  const input = (value.input ?? {}) as Record<string, unknown>;
  const path =
    typeof input.file_path === "string"
      ? input.file_path
      : typeof input.notebook_path === "string"
        ? input.notebook_path
        : null;
  return path ? [path] : null;
}

/** Call a listener, never letting it break the engine that called. */
export function safely(run: () => void): void {
  try {
    run();
  } catch {
    // A listener's failure is its own.
  }
}
