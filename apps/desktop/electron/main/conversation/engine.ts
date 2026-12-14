// The composer's engine (FE-62/D1): one long-lived, headless `claude` per
// conversation sent from chat, spoken to over stream-json.
//
// - Each turn is one stdin line. Text deltas, permission prompts and the
//   turn's lines come back on stdout, and a `result` line ends the turn.
// - Permission prompts are the CLI's `control_request` / `can_use_tool`,
//   answered on stdin. Stop is a host `interrupt` control request.
// - A send while a turn runs is written at once (FE-67): the CLI takes it
//   in at the turn's next tool result, or runs it as a turn of its own after
//   the `result`. Its replay (`isReplay`) says it was taken in. One it cannot
//   take yet waits in `held` (`./queue`).
// - Only one process writes a conversation at a time: a live pty running
//   Claude on it wins, and the composer waits (`terminal`).
//
// Nothing here imports Electron, so a Node script can drive it against a
// real CLI.
//
// `createEngines` holds every CLI's engines behind one interface
// (`conversation-engine.ts`, FE-104): this Claude one, Codex's
// (`codex-engine.ts`), OpenCode's (`opencode-engine.ts`) and Antigravity's
// (`antigravity-engine.ts`, BE-25).
//
// NOTE: Nothing the page typed becomes an argument: settings are checked
// again against the fixed lists (`checkSettings`) and the id is a UUID.
import { type ChildProcess, spawn as spawnChild } from "node:child_process";
import { randomUUID } from "node:crypto";
import type { AssistantAskPlan } from "../../../shared/assistant";
import {
  CREATE_CONDUCTOR_HINT,
  SESSIONS_ENV,
} from "../../../shared/conductor-sessions";
import {
  AGENT_LABELS,
  type AskQuestion,
  type ComposerSettings,
  type ConversationAgent,
  type ConversationEvent,
  checkSettings,
  type EngineQueue,
  type EngineState,
  isPermission,
  needsClaudeSignIn,
  type Permission,
  type PermissionAnswer,
  type PermissionRequest,
  readCrossSession,
  type Turn,
} from "../../../shared/conversation";
import { isAgentSessionId } from "../../../shared/terminal";
import {
  assignConversation,
  conversationInstance,
  newConversationInstance,
} from "../accounts/instances";
import { AGY_DEFAULT_INSTANCE_ID } from "../antigravity/paths";
import {
  claudeDeniedMcpServers,
  claudeDisallowedTools,
  toolPolicyHint,
  withDisallowedTools,
} from "../connectors/flags";
import { belowMinimumNow } from "../harness/minimums";
import {
  agentEnv,
  assistantAsks,
  boardWorker,
  type ConnectorPlan,
  type ConnectorRule,
  compactsEarly,
  conductorToolDeny,
  connectorPlan,
  type EngineTarget,
  type EngineUsage,
  engineTap,
  leadGuarded,
  safely,
  sessionCacheTtl,
  WRITE_TOOLS,
  workerToolDeny,
  writtenPaths,
} from "../orchestration/engine-tap";
import { autoAllow, engineMayAnswer, noteSubject } from "../permissions/gate";
import { claudeSubject } from "../permissions/matcher";
import {
  AntigravityEngine,
  type AntigravityEngineDeps,
} from "./antigravity-engine";
import { assistantGate } from "./assistant-gate";
import { cardRunMayUse } from "./card-runs";
import type { ClaudeCli } from "./claude-cli";
import { claudeJsonFor, isClaudeTrusted } from "./claude-trust";
import { CodexEngine } from "./codex-engine";
import type { ConversationEngine } from "./conversation-engine";
import {
  boardHint,
  CONTROL_ROLE_ENV,
  claudeControlAllowArgs,
  claudeMcpArgs,
  claudeWorkerEntry,
  controlMcpFor,
  controlRoleOf,
  isConductorTurn,
  joinHints,
  type KitMcp,
  kitMcpFor,
} from "./mcp-args";
import { OpenCodeEngine, type OpenCodeEngineDeps } from "./opencode-engine";
import { Held, type Outgoing, sameSettings } from "./queue";
import {
  buildTurns,
  inputText,
  type Line,
  type TurnFold,
  turnFold,
} from "./transcript";
import {
  claudeScopeOf,
  claudeWindowOf,
  type TurnFailure,
  type TurnOutcome,
} from "./usage-limits";

/**
 * How long streamed text waits to be sent with what streams after it.
 *
 * NOTE: The CLI streams a `text_delta` per token, and one IPC event per
 * token was one render of the chat per token. Held this long, a line of
 * text goes in a few events. Anything else the engine tells flushes first
 * (`emit`), so the text keeps its place before the turn that holds it.
 */
const DELTA_FLUSH_MS = 50;

/** The longest line of stream output kept while it waits for its newline. */
const LINE_MAX = 64 * 1024 * 1024;

/** What the engines need from main; `spawn` is a test seam. */
interface EngineDeps {
  /**
   * The `claude` binary, run as harness instance `instance` (FE-197): its
   * variables are in the env; none for a default instance.
   */
  cli: (instance?: string | null) => Promise<ClaudeCli>;
  /** The `codex` binary, for a Codex conversation; `instance` as for `cli`. */
  codexCli?: (instance?: string | null) => Promise<ClaudeCli>;
  /**
   * OpenCode's background service, for an OpenCode conversation (FE-104);
   * absent, an OpenCode conversation cannot run.
   */
  opencode?: OpenCodeEngineDeps["service"];
  /**
   * The `agy` binary, for an Antigravity conversation (BE-25); absent, an
   * Antigravity conversation cannot run.
   */
  antigravityCli?: () => Promise<ClaudeCli>;
  /** How Antigravity instance `id` signs in; absent, a Google account. */
  antigravityAuth?: AntigravityEngineDeps["auth"];
  /** Told each Antigravity session's config options: its model list. */
  antigravityModels?: AntigravityEngineDeps["models"];
  emit: (event: ConversationEvent) => void;
  /**
   * How long an engine may sit idle before its process ends, or null for
   * never: Settings → Power saver (FE-126). Absent, 5 minutes.
   */
  idleLimit?: () => number | null;
  /**
   * How many idle engines may stay warm at once: Settings → Power saver.
   * Absent, {@link WARM_ENGINE_CAP}.
   */
  warmCap?: () => number;
  /** The id of a live pty running Claude on this conversation, or null. */
  terminalOn: (
    project: string,
    conversation: string,
    ours: ReadonlySet<number>,
  ) => Promise<string | null>;
  /** Stop that pty through the terminal's own kill path. */
  killTerminal: (terminalId: string) => Promise<void>;
  /** The settings a turn was sent with, remembered for the next read. */
  remember: (conversation: string, settings: ComposerSettings) => void;
  /**
   * Whether Claude's own trust record covers `folder` (FE-77/D3); `env` is
   * the CLI's. Asked at every process start. Defaults to `~/.claude.json`.
   */
  trusted?: (folder: string, env: Record<string, string>) => Promise<boolean>;
  spawn?: typeof spawnChild;
  /**
   * The local board server's stdio shim when `project`'s conversation must
   * use it instead of the agents' configured one (FE-121/D9), else null.
   * Asked at every process start; absent, the configured server is used.
   */
  localMcp?: (project: string) => Promise<string | null>;
  /** The project's board, to tell the agent at start; null when unknown. */
  board?: (project: string) => Promise<{ id: string; name: string } | null>;
  /** Whether Codex's config has its own `lanework` table (FE-121/D9). */
  codexLanework?: () => Promise<boolean>;
  /**
   * Whether Codex's `lanework` table reaches the cloud by url, with no
   * headers of its own (BE-18): a worker's process may then add its role.
   */
  codexWorkerHeaders?: () => Promise<boolean>;
  /**
   * Claude Code's own `lanework` entry, from the user config `env` (the
   * CLI's) points at; null when none. Asked at a worker's process start
   * only (BE-18).
   */
  claudeLanework?: (
    env: Record<string, string>,
  ) => Promise<Record<string, unknown> | null>;
  /** Whether Codex's config has `developer_instructions` of its own (BE-01). */
  codexInstructions?: () => Promise<boolean>;
  /** How long a control request is waited on. */
  controlTimeoutMs?: number;
  /**
   * What the CLI counted as a turn ended (FE-224): main keeps it for the
   * context popover once the process is gone.
   */
  noteUsage?: (
    project: string,
    conversation: string,
    reply: Record<string, unknown>,
  ) => void;
  /**
   * A Claude or Codex process of `conversation` ended, however it ended: main
   * records a turn it left open in its transcript as cut off.
   */
  processEnded?: (
    agent: "claude" | "codex",
    project: string,
    folder: string,
    conversation: string,
  ) => void;
  /**
   * How each turn ended, for main to read a usage limit from. Not told for a
   * turn the person (or a limit) stopped.
   */
  outcome?: (outcome: TurnOutcome) => void;
  /**
   * Another Claude session sent `conversation` a message (FE-169/D3): main
   * tells the user, unless they are looking at it.
   */
  peerMessage?: (
    project: string,
    conversation: string,
    message: { name: string | null; text: string },
  ) => void;
  /**
   * The conductor whose own conversation `conversation` is, or null (also
   * for a session one started): asked when a process starts for a turn that
   * does not carry it (`Outgoing.conductor`), so a peer's message, a
   * routine's or a resume starts it as the conductor too (BE-16).
   */
  ownConductor?: (
    project: string,
    agent: ConversationAgent,
    conversation: string,
  ) => Promise<string | null>;
}

/**
 * The CLI's arguments for `settings`, every value from a fixed list.
 *
 * A `fresh` conversation has no transcript yet: the CLI starts it under `id`
 * (`--session-id`) instead of resuming it.
 *
 * A folder Claude has not recorded as trusted loads user settings only
 * (FE-77/D3, SX-01): `-p` skips Claude's trust dialog, so the repo's
 * `.claude/settings*.json` hooks, `env` and `apiKeyHelper` would otherwise
 * run unasked. A trusted folder's arguments are unchanged.
 *
 * A `guarded` lead (its run active or paused, FE-136/D1) starts without its
 * edit tools: it delegates instead.
 *
 * A process with the control tools runs their safe ones without asking: a
 * conductor's all of its own, any other `thread_read` (`claudeControlAllowArgs`),
 * an `routine` run's (FE-172) also its schedule_* tools, and the project
 * `assistant`'s (BE-21) its conductors_* ones its policy does not ask before.
 *
 * `connectors` (FE-166) are the MCP servers this process starts without, as
 * `connectorPlan` says: fixed for the process's life, never changed mid-session.
 * They are left unstarted through `deniedMcpServers`, or all claude.ai ones at
 * once through `disableClaudeAiConnectors` (FE-225), and their tools denied
 * as well. A session a conductor started gets the same, from its conductor.
 *
 * `denied` (FE-179) is a conductor's own tool policy, `conductorToolDeny`'s
 * answer: [] for any other process, its sessions and workers included.
 *
 * `ask` (FE-206) is the project Assistant's `permissions.ask` rules, from its
 * autonomy policy: the CLI asks before them even in a mode that would not.
 * [] for any other process.
 *
 * `workerDeny` (BE-35) is a run worker's git deny list, `workerToolDeny`'s
 * answer: [] for any other process. Merged into the same one flag.
 *
 * `cloudWorker` (BE-18) is a worker's cloud `lanework` entry with its role
 * header (`claudeWorkerEntry`); null keeps the user's entry. `worker` starts
 * the local shim with the worker role.
 *
 * @throws When the settings are off the lists or `id` is not a session id.
 */
export function engineArgs(
  id: string,
  value: ComposerSettings,
  fresh = false,
  trusted = true,
  localMcp: string | null = null,
  hint: string | null = null,
  guarded = false,
  controlMcp: string | null = null,
  kitMcp: KitMcp | null = null,
  conductor = false,
  connectors: ConnectorPlan | null = null,
  routine = false,
  denied: readonly string[] = [],
  ask: readonly string[] = [],
  cloudWorker: Record<string, unknown> | null = null,
  worker = false,
  assistant = false,
  workerDeny: readonly string[] = [],
): string[] {
  const settings = checkSettings(value);
  if (!settings || !isAgentSessionId(id)) throw new Error("Unknown settings");
  const args = [
    "-p",
    "--input-format",
    "stream-json",
    "--output-format",
    "stream-json",
    "--verbose",
    "--include-partial-messages",
    "--replay-user-messages",
    fresh ? "--session-id" : "--resume",
    id,
    "--model",
    settings.model,
    "--effort",
    settings.effort,
    "--permission-mode",
    settings.permission,
    "--permission-prompt-tool",
    "stdio",
  ];
  // `fastMode` is the CLI's own settings key (its init line reports
  // `fast_mode_state`); an account or model without fast mode ignores it.
  // FE-206: the Assistant's ask rules ride in the same flag, never a second.
  // FE-225: so do the switched-off connectors, which then never start.
  const flagSettings: Record<string, unknown> = {};
  if (settings.fast) flagSettings.fastMode = true;
  if (ask.length) flagSettings.permissions = { ask: [...ask] };
  // A process that may use no claude.ai connector unloads the whole set.
  const claudeAiOff = connectors?.claudeAiOff === true;
  if (claudeAiOff) flagSettings.disableClaudeAiConnectors = true;
  const deniedServers = claudeDeniedMcpServers(
    connectors?.deny ?? [],
    claudeAiOff,
  );
  if (deniedServers.length) flagSettings.deniedMcpServers = deniedServers;
  if (Object.keys(flagSettings).length)
    args.push("--settings", JSON.stringify(flagSettings));
  if (!trusted) args.push("--setting-sources", "user");
  // FE-121/D9: this conversation's board is on this machine.
  // FE-155: plus the control tools, for a process holding a control token.
  // FE-158: this build's lwk for the kit, unless its backend is ts.
  // BE-18: a worker's cloud board, with its role header.
  args.push(
    ...claudeMcpArgs(localMcp, controlMcp, kitMcp, cloudWorker, worker),
  );
  // BE-01: what this process may ask of the app, fixed for its life.
  if (hint) args.push("--append-system-prompt", hint);
  if (guarded) args.push("--disallowedTools", [...WRITE_TOOLS].join(","));
  // FE-168/D2: an older Claude Code asks before thread_read as before.
  if (controlMcp)
    args.push(
      ...claudeControlAllowArgs(
        conductor,
        !belowMinimumNow("claude"),
        routine,
        assistant,
      ),
    );
  // FE-166: a run worker holds only the servers `--mcp-config` names.
  if (connectors?.strict) args.push("--strict-mcp-config");
  // NOTE: Merged into the guard's `--disallowedTools` when there is one,
  // never a second flag of its own: the connectors' rules (the backstop
  // behind `deniedMcpServers`), then the conductor's tool policy (FE-179).
  return withDisallowedTools(args, [
    ...claudeDisallowedTools(connectors?.deny ?? []),
    ...denied,
    // BE-35: a run worker's git commands, never a conductor's own.
    ...workerDeny,
  ]);
}

/** `AskUserQuestion`'s questions, or null when its input is not that shape. */
function askQuestions(input: unknown): AskQuestion[] | null {
  const list = (input as { questions?: unknown } | null)?.questions;
  if (!Array.isArray(list) || list.length === 0) return null;
  const text = (value: unknown, max: number) =>
    typeof value === "string" ? value.slice(0, max) : "";
  const questions = list.slice(0, 8).map((entry) => {
    const q = (entry ?? {}) as Record<string, unknown>;
    return {
      question: text(q.question, 1000),
      header: text(q.header, 100),
      options: (Array.isArray(q.options) ? q.options : [])
        .slice(0, 12)
        .map((option) => {
          const o = (option ?? {}) as Record<string, unknown>;
          return {
            label: text(o.label, 200),
            description: text(o.description, 500),
          };
        })
        .filter((option) => option.label),
      multiSelect: q.multiSelect === true,
    };
  });
  return questions.every((q) => q.question) ? questions : null;
}

/**
 * A permission mode the CLI reports, as the composer's permission.
 *
 * The CLI calls the composer's "Supervised" mode `default`.
 */
function permissionOf(mode: unknown): Permission | null {
  if (mode === "default") return "manual";
  return isPermission(mode) ? mode : null;
}

/**
 * The text a `result` line ends its turn with. A failed turn (an API error,
 * `error_max_turns`, a usage limit) may carry none: what it says instead
 * (FE-90/D3).
 */
/**
 * A `result` line's tokens (FE-177), as the Usage tooltip counts them: the
 * cache writes with the input. Null when it carries none.
 */
export function resultUsage(value: unknown): EngineUsage | null {
  if (!value || typeof value !== "object") return null;
  const usage = value as Record<string, unknown>;
  const count = (key: string) =>
    typeof usage[key] === "number" && Number.isFinite(usage[key])
      ? Math.max(0, usage[key] as number)
      : 0;
  return {
    input: count("input_tokens") + count("cache_creation_input_tokens"),
    output: count("output_tokens"),
    cached: count("cache_read_input_tokens"),
  };
}

function resultText(line: Record<string, unknown>): string {
  const text = typeof line.result === "string" ? line.result : "";
  if (line.is_error !== true || text.trim()) return text;
  const errors = Array.isArray(line.errors)
    ? line.errors.filter((entry): entry is string => typeof entry === "string")
    : [];
  if (errors.length) return errors.join("\n").slice(0, 2_000);
  return typeof line.subtype === "string" && line.subtype !== "success"
    ? `The turn failed (${line.subtype}).`
    : "The turn failed.";
}

/** The text blocks of an `assistant` line, joined; "" for any other line. */
function assistantText(line: Record<string, unknown>): string {
  if (line.type !== "assistant") return "";
  const content = (line.message as { content?: unknown } | undefined)?.content;
  if (!Array.isArray(content)) return "";
  return content
    .map((block: unknown) =>
      block &&
      typeof block === "object" &&
      (block as { type?: unknown }).type === "text" &&
      typeof (block as { text?: unknown }).text === "string"
        ? (block as { text: string }).text
        : "",
    )
    .join("\n");
}

/** A control request of ours the CLI has not answered yet. */
interface Control {
  resolve: (value: Record<string, unknown>) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

/** One Claude conversation's headless `claude`, and the turn it runs. */
class Engine implements ConversationEngine {
  readonly agent = "claude" as const;
  child: ChildProcess | null = null;
  /** The process's settings: as started, then as control requests changed. */
  applied: ComposerSettings | null = null;
  /** The Assistant's ask plan (FE-206), as its process started; null otherwise. */
  private asks: AssistantAskPlan | null = null;
  busy = false;
  starting = false;
  stopping = false;
  /** Set while `deliver` restarts the process: that exit is not news. */
  quiet = false;
  error: string | null = null;
  /**
   * Ends a turn the CLI will not end itself (see {@link settleSoon}).
   *
   * NOTE: A local command the CLI answers without the model (`/compact` on a
   * conversation with nothing to compact: "Not enough messages to compact.")
   * and an interrupt with nothing left to stop bring no `result`. Waiting for
   * one left the page on "Working…" forever, with Stop unable to end it.
   */
  settleTimer: ReturnType<typeof setTimeout> | null = null;
  /** When the CLI last wrote a line that starts or carries a turn. */
  lastLineAt = 0;
  /** What waits to be written. */
  held = new Held();
  /**
   * Written to the CLI and not taken in yet (no replay back).
   *
   * While any are, a `result` does not end the work: the CLI runs them next.
   */
  inflight: Outgoing[] = [];
  /** The running turn's own message is written: others may steer it now. */
  posted = false;
  /**
   * Stopped with messages written and not taken in.
   *
   * The process then ends on the interrupt's `result`, before it runs them,
   * and they wait again.
   */
  reclaim = false;
  /** The permission and question cards shown now, by request id. */
  permissions = new Map<string, PermissionRequest>();
  /** Each card's tool input, sent back with an allow. */
  inputs = new Map<string, unknown>();
  /** Our control requests in flight, by request id. */
  controls = new Map<string, Control>();
  /** The running turn's lines, for `turn` events. */
  rows: Line[] = [];
  /**
   * {@link rows} folded into turns as each comes.
   *
   * NOTE: Folded once per line, so a `turn` event rebuilds only the turn the
   * line touched, not every turn of the lines kept (`emitLast`).
   */
  fold: TurnFold;
  stderr = "";
  /**
   * The stdout read after its last newline: the start of a line still being
   * written, in the pieces it came in.
   *
   * NOTE: Pieces, joined once its newline comes: a tool result can be
   * megabytes on one line, and a string grown and searched again with every
   * 64 KB chunk cost the square of its length.
   */
  partial: string[] = [];
  partialLength = 0;
  /** Streamed text not sent yet, and the timer that sends it. */
  delta = "";
  deltaTimer: ReturnType<typeof setTimeout> | null = null;
  /** Resolves when the current child exits. */
  exited: Promise<void> = Promise.resolve();
  /**
   * The running process loads user settings only: Claude has no trust on
   * record for the folder (FE-77/D3). Set again at every start.
   */
  untrusted = false;
  /** Started as a conductor's own conversation. */
  conductor = false;
  /**
   * The folder's trust changed while a turn ran: the process restarts before
   * the next one, to load (or drop) the repo's settings (FE-101).
   */
  stale = false;
  /**
   * The running process started without its edit tools: a lead whose run
   * was active or paused (FE-136/D1). A turn that finds this changed
   * restarts the process first.
   */
  guarded = false;
  /**
   * The last `rate_limit_event` the CLI wrote: which window the account is
   * in and whether it refuses turns. Read when a turn fails.
   */
  rateLimit: {
    rejected: boolean;
    window: ReturnType<typeof claudeWindowOf>;
    /** The model family a per-model cap names; null for the account's. */
    scope: string | null;
    resetsAt: number | null;
  } | null = null;
  /** The running turn's API error kind (`rate_limit`, …), if it had one. */
  apiError: string | null = null;

  constructor(
    readonly project: string,
    readonly conversation: string,
    readonly folder: string,
    readonly deps: EngineDeps,
    /**
     * Started from the new-conversation page: no transcript until the CLI
     * writes its first line, so the first process names the id instead of
     * resuming it. Cleared once a line of the conversation comes back.
     */
    public fresh = false,
  ) {
    this.named = Promise.resolve(conversation);
    this.fold = turnFold(folder);
  }

  /** Main names a Claude conversation itself: known from the start. */
  readonly named: Promise<string>;

  pid(): number | null {
    return this.child?.pid ?? null;
  }

  alive(): boolean {
    return this.child !== null;
  }

  kill(): void {
    this.stopping = true;
    this.child?.kill("SIGTERM");
  }

  state(): EngineState {
    const held: EngineQueue = this.held.state();
    if (this.untrusted && this.child) held.untrusted = true;
    if (this.error && !this.busy)
      return { state: "error", message: this.error, ...held };
    if (this.busy && this.starting) return { state: "starting", ...held };
    if (this.busy) return { state: "running", ...held };
    return { state: "idle", ...held };
  }

  /** The running turn so far, for a read before the transcript exists. */
  turns(): Turn[] {
    const turns = buildTurns(this.rows, this.folder);
    const last = turns.at(-1);
    if (last?.role === "assistant" && this.busy) {
      last.open = true;
      last.endedAt = null;
    }
    return turns;
  }

  emit(event: Record<string, unknown> & { type: ConversationEvent["type"] }) {
    // Text streamed before this event goes before it.
    if (event.type !== "delta") this.flushDelta();
    const full = {
      ...event,
      project: this.project,
      conversation: this.conversation,
    } as ConversationEvent;
    this.deps.emit(full);
    // FE-87: orchestration follows its lead and workers through the same
    // events the page gets.
    safely(() => engineTap().event?.(full, this.folder));
  }

  /** The last state sent, so an unchanged one is not sent again. */
  told = "";
  /**
   * The process's `total_cost_usd` so far (FE-177): Claude adds every turn
   * of a process into it, so a turn costs the difference. A new process
   * starts again from 0.
   */
  costSeen = 0;

  emitState() {
    const engine = this.state();
    const said = JSON.stringify(engine);
    if (said === this.told) return;
    this.told = said;
    this.emit({ type: "state", engine });
  }

  /**
   * Write one line to the CLI's stdin.
   *
   * @throws When Claude is not running.
   */
  write(message: unknown): void {
    const stdin = this.child?.stdin;
    if (!stdin || stdin.destroyed || !stdin.writable)
      throw new Error("Claude is not running.");
    stdin.write(`${JSON.stringify(message)}\n`);
  }

  /**
   * Send a host control request and wait for its answer.
   *
   * Rejects when the CLI refuses, stops, or does not answer in time.
   */
  control(request: Record<string, unknown>): Promise<Record<string, unknown>> {
    const id = `lanework-${randomUUID()}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.controls.delete(id);
        reject(new Error("Claude did not answer."));
      }, this.deps.controlTimeoutMs ?? 10_000);
      this.controls.set(id, { resolve, reject, timer });
      try {
        this.write({ type: "control_request", request_id: id, request });
      } catch (error) {
        clearTimeout(timer);
        this.controls.delete(id);
        reject(error as Error);
      }
    });
  }

  /**
   * What fills the window, as the running CLI counts it (FE-224); null when
   * no process runs. Never starts one.
   *
   * @throws When the CLI refuses or does not answer in time.
   */
  contextUsage(): Promise<Record<string, unknown> | null> {
    if (!this.alive()) return Promise.resolve(null);
    return this.control({ subtype: "get_context_usage", detail: "full" });
  }

  /**
   * Count the window as a turn ends, while the CLI still runs (FE-224), and
   * hand it to main: the popover may open after the process is gone. Asks
   * this process only; never starts one, never holds the turn up.
   */
  countUsage(): void {
    const note = this.deps.noteUsage;
    if (!note || this.stopping) return;
    this.contextUsage()
      .then((reply) => {
        if (reply) note(this.project, this.conversation, reply);
      })
      .catch(() => {});
  }

  /** Start the CLI with `settings`, and wire its output and exit. */
  async start(
    settings: ComposerSettings,
    conductor = false,
    inherited?: ConnectorRule,
    routine = false,
    own?: string,
  ): Promise<void> {
    const cli = await this.deps.cli();
    const spawn = this.deps.spawn ?? spawnChild;
    this.conductor = conductor;
    // NOTE: Asked again at every start, never cached: trust given in a
    // Claude tab counts from the next process on (FE-77/D3).
    const trusted = await (
      this.deps.trusted ??
      ((folder, env) => isClaudeTrusted(folder, claudeJsonFor(env)))
    )(this.folder, cli.env).catch(() => false);
    this.untrusted = !trusted;
    this.stale = false;
    const localMcp = (await this.deps.localMcp?.(this.project)) ?? null;
    const board =
      (await this.deps.board?.(this.project).catch(() => null)) ?? null;
    // FE-87: a lead's control endpoint, a worker's scratch; never the
    // control variables for anyone else.
    const target: EngineTarget = {
      project: this.project,
      conversation: this.conversation,
      folder: this.folder,
      ...(own ? { conductor: own } : {}),
    };
    const env = agentEnv(cli.env, target);
    // BE-14/D4: a resumed process's first turn waits for its MCP servers.
    // Without it the turn starts first, and the CLI writes an "every MCP
    // tool removed" then "re-added" pair into the history for good, which
    // rewrites the cache. A value the user's env sets, even empty, is theirs.
    if (!this.fresh && !Object.hasOwn(env, MCP_WAIT_ENV))
      env[MCP_WAIT_ENV] = "0";
    // FE-155: the conductor tools only on a conductor's process.
    const asConductor = conductor && Boolean(env[SESSIONS_ENV.token]);
    // FE-172: a routine run's process lists its schedule_* tools. Never
    // both: a conductor's turn is not a routine's.
    const asRoutine =
      !asConductor && routine && Boolean(env[SESSIONS_ENV.token]);
    const guarded = leadGuarded(target);
    // FE-158: this build's lwk for the kit, unless its backend is ts.
    const kit = kitMcpFor();
    // FE-166: the connectors this process starts without, from stored names
    // only. A worker's `--strict-mcp-config` drops the user's own `lanework`
    // and `lanework-kit` entries too, so it needs both of ours in the args.
    // FE-179: the denied tools are the conductor's own process only; never
    // its sessions' or workers'.
    // FE-206: the Assistant's policy, its own process only.
    // PD-12: a conductor's own process, the Assistant's too (2026-12-08),
    // compacts at CONDUCTOR_COMPACT_WINDOW; sessions and workers keep the
    // CLI's window.
    const early = compactsEarly(target, asConductor);
    const [connectors, denied, asks] = await Promise.all([
      connectorPlan(target, "claude", {
        conductor: asConductor,
        inherited,
        strictOk: Boolean(localMcp && kit),
      }),
      conductorToolDeny(target, "claude", asConductor),
      assistantAsks(target, "claude", asConductor),
    ]);
    this.asks = asks;
    // BE-21: `asks` is read for the project Assistant's own process alone
    // (its own conductor binding is the Assistant, never a session's or a
    // worker's), so only there does the role list its conductors_* tools.
    const asAssistant = asConductor && asks !== null;
    const role = controlRoleOf(asConductor, asRoutine, asAssistant);
    if (role) env[CONTROL_ROLE_ENV] = role;
    // A value the user's env sets, even empty, is theirs.
    if (early && !Object.hasOwn(env, COMPACT_WINDOW_ENV))
      env[COMPACT_WINDOW_ENV] = CONDUCTOR_COMPACT_WINDOW;
    // FE-227/D3: a session a conductor started writes 5-minute cache; the
    // user's own value, even empty, still wins.
    const ttl = await sessionCacheTtl(target, asConductor);
    if (ttl && !Object.hasOwn(env, CACHE_TTL_ENV)) env[CACHE_TTL_ENV] = ttl;
    // BE-18: a worker's process asks the board for its lean role: the local
    // shim by its env, the cloud by a header on the user's own entry.
    const worker = boardWorker(target, asConductor);
    const cloudWorker =
      !localMcp && worker
        ? claudeWorkerEntry(
            (await this.deps.claudeLanework?.(cli.env).catch(() => null)) ??
              null,
          )
        : null;
    const child = spawn(
      cli.file,
      engineArgs(
        this.conversation,
        settings,
        this.fresh,
        trusted,
        localMcp,
        joinHints(
          // FE-227/D11: a conductor's (or the Assistant's) process only.
          asConductor ? CREATE_CONDUCTOR_HINT : null,
          board && env[SESSIONS_ENV.token] ? boardHint(board) : null,
          toolPolicyHint(denied),
        ),
        guarded,
        controlMcpFor(env),
        kit,
        asConductor,
        connectors,
        asRoutine,
        denied,
        asks?.ask ?? [],
        cloudWorker,
        worker,
        asAssistant,
        workerToolDeny(target),
      ),
      { cwd: this.folder, env, stdio: ["pipe", "pipe", "pipe"] },
    );
    this.child = child;
    this.costSeen = 0;
    this.applied = settings;
    this.guarded = guarded;
    this.starting = true;
    this.stopping = false;
    this.error = null;
    this.partial = [];
    this.partialLength = 0;
    this.stderr = "";
    let done: () => void = () => {};
    this.exited = new Promise((resolve) => {
      done = resolve;
    });
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => this.read(chunk));
    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (chunk: string) => {
      this.stderr = (this.stderr + chunk).slice(-4096);
    });
    child.stdin?.on("error", () => {
      // A broken pipe shows as the exit below.
    });
    const exit = (code: number | null, signal: string | null) => {
      if (this.child !== child) return done();
      // What streamed before the exit is told before it.
      this.flushDelta();
      this.child = null;
      this.applied = null;
      this.starting = false;
      for (const control of this.controls.values()) {
        clearTimeout(control.timer);
        control.reject(new Error("Claude stopped."));
      }
      this.controls.clear();
      this.dropPermissions();
      if (this.busy && !this.stopping) {
        const said = this.stderr.trim().split("\n").filter(Boolean).at(-1);
        this.error =
          said?.slice(0, 300) ||
          `Claude stopped (${signal ?? `exit ${code ?? "?"}`}).`;
        if (said && needsClaudeSignIn(said)) this.tellAuth(said);
        this.held.paused = this.held.length > 0;
      }
      // Never taken in: they wait again, not lost.
      this.held.restore(this.inflight);
      this.inflight = [];
      this.reclaim = false;
      this.posted = false;
      this.busy = false;
      this.clearRows();
      // A turn the CLI died in wrote no end: recorded as cut off.
      safely(() =>
        this.deps.processEnded?.(
          "claude",
          this.project,
          this.folder,
          this.conversation,
        ),
      );
      if (!this.quiet) this.emitState();
      done();
    };
    child.once("exit", exit);
    child.once("error", (error) => {
      this.error = error.message;
      exit(null, null);
    });
  }

  /**
   * Take a chunk of stdout and handle every whole line in it.
   *
   * NOTE: Scanned by index: slicing the rest off after each line copied the
   * chunk's tail once per line it held.
   */
  read(chunk: string): void {
    let from = 0;
    for (;;) {
      const at = chunk.indexOf("\n", from);
      if (at < 0) break;
      let text = chunk.slice(from, at);
      from = at + 1;
      if (this.partialLength > 0) {
        this.partial.push(text);
        text = this.partial.join("");
        this.partial = [];
        this.partialLength = 0;
      }
      if (!text.trim()) continue;
      let line: Record<string, unknown>;
      try {
        line = JSON.parse(text) as Record<string, unknown>;
      } catch {
        continue;
      }
      try {
        this.handle(line);
      } catch {
        // One odd line never stops the stream.
      }
    }
    if (from < chunk.length) {
      this.partial.push(from === 0 ? chunk : chunk.slice(from));
      this.partialLength += chunk.length - from;
    }
    // A runaway line without a newline is not ours.
    if (this.partialLength > LINE_MAX) {
      this.partial = [];
      this.partialLength = 0;
    }
  }

  /** One line of the CLI's stream-json output. */
  handle(line: Record<string, unknown>): void {
    // Only a line that starts or carries a turn counts as the CLI working:
    // after a `result` it still writes housekeeping (`system`
    // `commands_changed` seconds later), which is not a queued message
    // running.
    if (
      line.type === "assistant" ||
      line.type === "stream_event" ||
      (line.type === "user" && line.isReplay === true) ||
      (line.type === "system" && line.subtype === "init")
    )
      this.lastLineAt = Date.now();
    switch (line.type) {
      case "system": {
        if (line.subtype === "init") {
          this.starting = false;
          if (this.busy) this.emitState();
        }
        // FE-120: a compaction, and the hook reminder told just before it,
        // are turns' lines too.
        if (
          line.subtype === "hook_response" &&
          line.hook_event === "SessionStart"
        )
          this.push(line);
        if (line.subtype === "compact_boundary") {
          this.push(line);
          this.emitLast();
        }
        if (line.subtype === "local_command") {
          const said = localStdout(line.content);
          if (said !== null) this.settleSoon(said);
        }
        const mode = permissionOf(line.permissionMode);
        if (mode && this.applied)
          this.applied = { ...this.applied, permission: mode };
        return;
      }
      case "stream_event": {
        const event = (line.event ?? {}) as Record<string, unknown>;
        const delta = (event.delta ?? {}) as Record<string, unknown>;
        if (
          event.type === "content_block_delta" &&
          delta.type === "text_delta" &&
          typeof delta.text === "string" &&
          !line.parent_tool_use_id
        )
          this.queueDelta(delta.text);
        return;
      }
      case "rate_limit_event": {
        const info = (line.rate_limit_info ?? {}) as Record<string, unknown>;
        const resets = info.resetsAt;
        this.rateLimit = {
          rejected: info.status === "rejected",
          window: claudeWindowOf(info.rateLimitType),
          scope: claudeScopeOf(info.rateLimitType),
          // NOTE: Unix SECONDS, as in the status line's `rate_limits`.
          resetsAt:
            typeof resets === "number" && Number.isFinite(resets)
              ? resets * 1000
              : null,
        };
        return;
      }
      case "control_request":
        this.onControlRequest(line);
        return;
      case "control_response": {
        const response = (line.response ?? {}) as Record<string, unknown>;
        const id = response.request_id;
        const control =
          typeof id === "string" ? this.controls.get(id) : undefined;
        if (!control || typeof id !== "string") return;
        this.controls.delete(id);
        clearTimeout(control.timer);
        if (response.subtype === "success")
          control.resolve((response.response ?? {}) as Record<string, unknown>);
        else
          control.reject(
            new Error(
              typeof response.error === "string" ? response.error : "Refused",
            ),
          );
        return;
      }
      case "user":
      case "assistant": {
        if (line.type === "user" && !line.parent_tool_use_id) {
          const content = (line.message as { content?: unknown } | undefined)
            ?.content;
          const said = localStdout(content);
          if (said !== null) this.settleSoon(said);
          // FE-169/D3: a message another Claude session sent here.
          const peer =
            typeof content === "string" ? readCrossSession(content) : null;
          if (peer)
            safely(() =>
              this.deps.peerMessage?.(this.project, this.conversation, {
                name: peer.name,
                text: peer.text,
              }),
            );
        }
        // FE-87: a write is told as soon as the CLI names it, a sub-agent's
        // too, so a worker's write guard sees it before the tool runs.
        if (line.type === "assistant") this.tellWrites(line);
        if (line.parent_tool_use_id) return;
        const fromPeer =
          (line.origin as { kind?: unknown } | undefined)?.kind === "peer";
        // A peer's message, or the model answering, with no turn of ours
        // running: a turn the CLI started itself. Both end in a `result`;
        // a local command's output, which may not, is left alone.
        if (!this.busy && (fromPeer || line.type === "assistant"))
          this.adoptTurn();
        // An API error the CLI turned into a message carries its kind.
        if (line.type === "assistant" && typeof line.error === "string")
          this.apiError = line.error;
        // A message written to the CLI, taken in. A peer's message comes
        // back as a replay too, but it was never written here.
        if (line.isReplay === true && !fromPeer) this.inflight.shift();
        this.starting = false;
        // The CLI wrote the conversation down: a restart resumes it now.
        this.fresh = false;
        this.push(line);
        this.emitLast();
        return;
      }
      case "result": {
        const text = resultText(line);
        const costUSD = this.turnCost(line.total_cost_usd);
        safely(() =>
          engineTap().result?.({
            project: this.project,
            conversation: this.conversation,
            folder: this.folder,
            text,
            error: line.is_error === true,
            usage: resultUsage(line.usage),
            costUSD,
          }),
        );
        this.tellAuth(line.is_error === true ? text : null);
        // Before `onResult`: it forgets the turn's lines this reads.
        this.tellOutcome(line.is_error === true ? text : null);
        this.onResult();
        this.countUsage();
        return;
      }
    }
  }

  /**
   * Tell the page whether Claude's sign-in held on the turn that ended
   * (FE-139).
   *
   * @param failed The failed turn's words, or null when it went through.
   *   The last assistant text is read too: an API error may leave the
   *   `result` line with only its subtype.
   */
  tellAuth(failed: string | null): void {
    if (failed === null) {
      this.emit({ type: "claude-auth", state: "ok", message: null });
      return;
    }
    const said = [failed, ...this.rows.map(assistantText)]
      .filter(Boolean)
      .find(needsClaudeSignIn);
    if (said)
      this.emit({
        type: "claude-auth",
        state: "failed",
        message: said.trim().slice(0, 300),
      });
  }

  /**
   * Tell main how the turn ended, for a usage limit (see `usage-limits.ts`).
   *
   * A stopped turn is not told: its `result` says nothing of the account,
   * and a limit stopping it must not read as a turn that went through.
   *
   * @param failed The failed turn's words, or null when it went through.
   */
  tellOutcome(failed: string | null): void {
    const apiError = this.apiError;
    this.apiError = null;
    if (this.stopping || !this.deps.outcome) return;
    let failure: TurnFailure | null = null;
    if (failed !== null) {
      // The API error's own message is a line of the turn, not always the
      // `result`'s text: both are read, and nothing else the agent wrote.
      const said = [
        failed,
        ...this.rows
          .filter(
            (row) =>
              row.type === "assistant" &&
              (typeof row.error === "string" || row.isApiErrorMessage === true),
          )
          .map(assistantText),
      ]
        .filter(Boolean)
        .join("\n");
      const info = this.rateLimit;
      const rejected = Boolean(
        info?.rejected &&
          (info.resetsAt === null || info.resetsAt > Date.now()),
      );
      failure = {
        text: said,
        limited: rejected,
        throttled: apiError === "rate_limit",
        window: rejected ? (info?.window ?? null) : null,
        resetsAt: rejected ? (info?.resetsAt ?? null) : null,
        scope: rejected ? (info?.scope ?? null) : null,
      };
    }
    const outcome: TurnOutcome = {
      agent: "claude",
      project: this.project,
      conversation: this.conversation,
      model: this.applied?.model ?? null,
      failure,
    };
    safely(() => this.deps.outcome?.(outcome));
  }

  /** Keep a line of the running turn, stamped when the stream did not. */
  push(line: Record<string, unknown>): void {
    const row: Line = { ...line };
    if (typeof row.timestamp !== "string")
      row.timestamp = new Date().toISOString();
    this.rows.push(row);
    this.fold.push(row);
  }

  /** Forget the running turn's lines, and their fold. */
  clearRows(): void {
    this.rows = [];
    this.fold = turnFold(this.folder);
  }

  /** Hold streamed text, to be sent with what follows it (`DELTA_FLUSH_MS`). */
  queueDelta(text: string): void {
    this.delta += text;
    this.deltaTimer ??= setTimeout(() => this.flushDelta(), DELTA_FLUSH_MS);
  }

  /** Send the streamed text held, in one `delta` event. */
  flushDelta(): void {
    if (this.deltaTimer) clearTimeout(this.deltaTimer);
    this.deltaTimer = null;
    if (!this.delta) return;
    const text = this.delta;
    this.delta = "";
    this.emit({ type: "delta", text });
  }

  /**
   * Tell the page the turn the kept lines end on.
   *
   * NOTE: The fold's last turn, never all of them built again per line. An
   * assistant turn goes as a copy, open: the fold's own stays as the next
   * line finds it. Its blocks are shared, which is safe because the event
   * is copied as it is sent (`webContents.send`) and main's listeners keep
   * no turn.
   */
  emitLast(): void {
    const last = this.fold.peek().at(-1);
    if (!last) return;
    if (last.role === "assistant") {
      // A thinking-only line has nothing to draw yet.
      if (last.blocks.length === 0) return;
      this.emit({
        type: "turn",
        turn: { ...last, open: true, endedAt: null } satisfies Turn,
      });
      return;
    }
    this.emit({ type: "turn", turn: last });
  }

  /** Tell orchestration the files an assistant line's tool calls write. */
  tellWrites(line: Record<string, unknown>): void {
    const tap = engineTap().write;
    if (!tap) return;
    const message = (line.message ?? {}) as Record<string, unknown>;
    const content = Array.isArray(message.content) ? message.content : [];
    for (const block of content) {
      const paths = writtenPaths(block);
      if (!paths) continue;
      safely(() =>
        tap({
          project: this.project,
          conversation: this.conversation,
          folder: this.folder,
          tool: String((block as { name?: unknown }).name),
          paths,
        }),
      );
    }
  }

  /**
   * A control request from the CLI: a `can_use_tool` becomes a card.
   *
   * Any other kind is refused at once rather than left hanging.
   */
  onControlRequest(line: Record<string, unknown>): void {
    const id = line.request_id;
    const request = (line.request ?? {}) as Record<string, unknown>;
    if (typeof id !== "string") return;
    if (request.subtype !== "can_use_tool") {
      // Nothing else is ours to answer; say so rather than leave it hanging.
      this.write({
        type: "control_response",
        response: {
          subtype: "error",
          request_id: id,
          error: `${String(request.subtype)} is not supported here`,
        },
      });
      return;
    }
    const tool =
      typeof request.tool_name === "string" ? request.tool_name : "tool";
    const suggestions = Array.isArray(request.permission_suggestions)
      ? (request.permission_suggestions as Record<string, unknown>[])
      : [];
    const suggestMode =
      suggestions
        .filter((entry) => entry?.type === "setMode")
        .map((entry) => permissionOf(entry.mode))
        .find(
          (mode): mode is Permission => mode !== null && mode !== "manual",
        ) ?? null;
    const input = inputText(request.input);
    const firstLine =
      typeof request.description === "string" && request.description.trim()
        ? request.description.trim()
        : (input
            .split("\n")
            .find((part) => part.trim() && part.trim() !== "{") ?? tool);
    const permission: PermissionRequest = {
      id,
      tool,
      summary: firstLine.trim().slice(0, 300),
      input,
      suggestMode,
      questions:
        tool === "AskUserQuestion" ? askQuestions(request.input) : null,
    };
    this.inputs.set(id, request.input ?? {});
    const subject = claudeSubject(tool, request.input);
    noteSubject(permission, subject);
    const show = () => {
      this.permissions.set(id, permission);
      this.emit({ type: "permission", request: permission });
    };
    // FE-206: the Assistant's policy. An `always_ask` row reaches the user
    // whatever the project's rules say; a board move its `card_done` rule
    // caught but that is no move to done goes through as its mode would.
    const gate = assistantGate(
      this.asks,
      tool,
      request.input,
      this.applied?.permission ?? null,
    );
    if (gate === "allow") {
      this.respond(id, { behavior: "allow" });
      return;
    }
    if (gate === "user") {
      show();
      return;
    }
    // FE-175: a card's agent works the card with the board tools unasked.
    if (cardRunMayUse(this.project, this.conversation, tool)) {
      this.respond(id, { behavior: "allow" });
      return;
    }
    // FE-165: the project's rules first. Still waiting: its input is kept
    // and no card is up (a turn's end clears the inputs).
    const waiting = () => this.inputs.has(id) && !this.permissions.has(id);
    const target = {
      project: this.project,
      conversation: this.conversation,
      folder: this.folder,
    };
    if (!subject || !engineMayAnswer(target)) {
      show();
      return;
    }
    void autoAllow({ ...target, agent: this.agent }, subject, () => {
      if (!waiting()) return false;
      this.respond(id, { behavior: "allow" });
      return true;
    })
      .catch(() => false)
      .then((answered) => {
        if (!answered && waiting()) show();
      });
  }

  /**
   * Answer card `id` on stdin.
   *
   * @throws When the request was already answered.
   */
  answer(id: string, answer: PermissionAnswer): void {
    if (!this.permissions.has(id))
      throw new Error("That request was already answered.");
    this.respond(id, answer);
    this.emit({ type: "permission-done", id });
  }

  /** Write the answer to request `id`, card shown or not. */
  /** This turn's share of the process's running `total`, or null. */
  private turnCost(total: unknown): number | null {
    if (typeof total !== "number" || !Number.isFinite(total) || total < 0)
      return null;
    // Below what was seen: a process this one does not know restarted.
    const cost = total >= this.costSeen ? total - this.costSeen : total;
    this.costSeen = total;
    return cost;
  }

  private respond(id: string, answer: PermissionAnswer): void {
    const input = this.inputs.get(id);
    const response =
      answer.behavior === "allow"
        ? {
            behavior: "allow",
            // NOTE: AskUserQuestion reads its answers off its own input.
            updatedInput: answer.answers
              ? { ...((input ?? {}) as object), answers: answer.answers }
              : (input ?? {}),
            ...(answer.mode
              ? {
                  updatedPermissions: [
                    {
                      type: "setMode",
                      mode: answer.mode,
                      destination: "session",
                    },
                  ],
                }
              : {}),
          }
        : {
            behavior: "deny",
            message: answer.message?.trim() || "The user denied this.",
          };
    this.write({
      type: "control_response",
      response: { subtype: "success", request_id: id, response },
    });
    this.permissions.delete(id);
    this.inputs.delete(id);
    if (answer.behavior === "allow" && answer.mode && this.applied) {
      this.applied = { ...this.applied, permission: answer.mode };
      this.deps.remember(this.conversation, this.applied);
    }
  }

  /** Close every card: the turn or the process they belonged to has ended. */
  dropPermissions(): void {
    for (const id of this.permissions.keys())
      this.emit({ type: "permission-done", id });
    this.permissions.clear();
    this.inputs.clear();
  }

  /**
   * Follow a turn the CLI started on its own as one of ours.
   *
   * A message another Claude session sends (FE-169) arrives on the CLI's
   * socket, not on stdin: the CLI runs it as a turn of its own while this
   * engine had nothing posted. Left idle, the page followed that turn as an
   * idle chat: it read the transcript again on each line, a read could
   * answer before the file had the line it was asked for, and with no
   * `state` change at the end no read came after to bring it back, so the
   * reply stayed gone until the page was reloaded. A send meanwhile also
   * started a turn of its own, folding the running one's lines anew.
   *
   * Running from its first line, idle at its `result`, as any turn.
   */
  adoptTurn(): void {
    if (this.busy || this.stopping || !this.child) return;
    this.busy = true;
    // Sends steer it, as they steer a turn of ours.
    this.posted = true;
    this.error = null;
    this.rateLimit = null;
    this.apiError = null;
    this.clearRows();
    this.emitState();
  }

  /**
   * A `result` line: the turn ended.
   *
   * The work goes on while messages written to the CLI are still to run.
   */
  onResult(): void {
    // The turn ended: all it streamed is told now.
    this.flushDelta();
    if (this.settleTimer) clearTimeout(this.settleTimer);
    this.settleTimer = null;
    this.clearRows();
    this.dropPermissions();
    if (this.reclaim && this.inflight.length) {
      // Stopped: what the CLI would run next waits again instead.
      this.reclaim = false;
      this.held.restore(this.inflight);
      this.inflight = [];
      this.busy = false;
      this.starting = false;
      this.posted = false;
      void this.halt();
      this.emitState();
      return;
    }
    if (this.inflight.length) {
      // Written while text streamed: the CLI runs it as the next turn.
      // NOTE: A slash command the CLI runs itself (`/compact`, `/model`) is
      // never replayed back, so it stays "not taken in" forever and the
      // page sat on "Working…" after its `result`. Nothing more from the CLI
      // within the grace means nothing is queued: drop it and end the work.
      const resultAt = Date.now();
      if (this.settleTimer) clearTimeout(this.settleTimer);
      this.settleTimer = setTimeout(() => {
        this.settleTimer = null;
        if (!this.busy || this.lastLineAt > resultAt) return;
        this.inflight = [];
        this.onResult();
      }, SETTLE_MS);
      this.emitState();
      return;
    }
    this.busy = false;
    this.starting = false;
    this.stopping = false;
    this.reclaim = false;
    this.posted = false;
    this.emitState();
    this.pump();
  }

  /** Send `out` (into the running turn, or as a turn), or hold it. */
  async accept(out: Outgoing): Promise<void> {
    if (!this.busy && !this.held.length) {
      await this.deliver(out);
      return;
    }
    // A new message picks a paused queue back up (FE-67/D5).
    this.held.paused = false;
    this.held.items.push(out);
    this.pump();
    this.emitState();
  }

  /**
   * Send what is held, in order, for as long as the CLI can take it.
   *
   * Idle, the head starts a turn. Busy, it is written into the running turn,
   * but only once that turn's own message is and with the same settings;
   * otherwise it waits.
   */
  pump(): void {
    while (!this.held.paused && this.held.length) {
      const head = this.held.items[0] as Outgoing;
      if (!this.busy) {
        this.held.items.shift();
        void this.deliver(head).catch((error: Error) => {
          // Not sent: it waits again, with why (FE-67/D7).
          this.error = error.message;
          this.held.restore([head], error.message);
          this.emitState();
        });
        return;
      }
      if (
        !this.posted ||
        this.stopping ||
        !sameSettings(this.applied, head.settings)
      )
        return;
      this.held.items.shift();
      try {
        this.post(head);
      } catch (error) {
        this.held.restore([head], (error as Error).message);
        this.emitState();
        return;
      }
    }
  }

  /**
   * Write `out` to the CLI, to be taken in.
   *
   * @throws When Claude is not running.
   */
  post(out: Outgoing): void {
    this.write({
      type: "user",
      message: { role: "user", content: out.content },
      parent_tool_use_id: null,
    });
    out.error = null;
    this.inflight.push(out);
  }

  /** Let a paused queue go on. */
  resume(): void {
    this.held.paused = false;
    for (const item of this.held.items) item.error = null;
    this.pump();
    this.emitState();
  }

  /**
   * Write `out` as the next turn, the process first brought to its settings.
   *
   * Model and permission change by control request. Effort and fast mode have
   * none, so they change by a restart on `--resume`, which only ever happens
   * between turns.
   *
   * @throws When the process cannot be started or written to.
   */
  async deliver(out: Outgoing): Promise<void> {
    this.busy = true;
    this.posted = false;
    this.error = null;
    // NOTE: What the last turn's `rate_limit_event` said is not this turn's:
    // a refusal kept from it would read a later, unrelated failure (a
    // network error) as the limit again.
    this.rateLimit = null;
    this.apiError = null;
    // No process yet: it boots first.
    if (!this.child) this.starting = true;
    this.emitState();
    try {
      const was = this.applied;
      const restart =
        !this.child ||
        !was ||
        this.stale ||
        // FE-136/D1: the lead's edit tools go off, or back on, by a restart.
        this.guarded !==
          leadGuarded({
            project: this.project,
            conversation: this.conversation,
            folder: this.folder,
          }) ||
        was.effort !== out.settings.effort ||
        was.fast !== out.settings.fast;
      if (!restart && was) {
        try {
          if (was.model !== out.settings.model)
            await this.control({
              subtype: "set_model",
              model: out.settings.model,
            });
          if (was.permission !== out.settings.permission)
            await this.control({
              subtype: "set_permission_mode",
              mode: out.settings.permission,
            });
          this.applied = out.settings;
        } catch {
          await this.halt();
        }
      } else if (this.child) await this.halt();
      if (!this.child) {
        // BE-16: the role is the conversation's, whoever sent the turn: the
        // text alone misses a peer's message, a routine's and a resume.
        const own = out.conductor ?? (await this.ownConductor());
        await this.start(
          out.settings,
          Boolean(own) || isConductorTurn(out.text),
          out.connectors,
          out.routine === true,
          own,
        );
      }
      // A restart's exit cleared these.
      this.busy = true;
      this.error = null;
      this.deps.remember(this.conversation, out.settings);
      this.clearRows();
      this.post(out);
      this.posted = true;
      this.emitState();
      // Sent while this one was getting ready: it steers it now.
      this.pump();
    } catch (error) {
      this.busy = false;
      throw error;
    }
  }

  /** The conductor whose own conversation this is, from its binding (BE-16). */
  private async ownConductor(): Promise<string | undefined> {
    const id = await this.deps
      .ownConductor?.(this.project, "claude", this.conversation)
      .catch(() => null);
    return id ?? undefined;
  }

  /**
   * End the process and wait for it.
   *
   * Ended while busy (a restart in `deliver`), its exit is quiet.
   */
  async halt(): Promise<void> {
    const child = this.child;
    if (!child) return;
    this.stopping = true;
    this.quiet = this.busy;
    child.stdin?.end();
    child.kill("SIGTERM");
    const killer = setTimeout(() => child.kill("SIGKILL"), 3_000);
    await this.exited;
    clearTimeout(killer);
    this.quiet = false;
  }

  /**
   * Stop the running turn with an `interrupt` control request.
   *
   * Falls back to SIGINT when the CLI does not answer it.
   */
  async stop(): Promise<void> {
    // What waits stays, paused (FE-67/D5): Resume or the next send lets it go.
    if (this.held.length) this.held.paused = true;
    if (!this.busy || !this.child) {
      this.emitState();
      return;
    }
    this.stopping = true;
    // NOTE: The CLI runs what it has not taken in yet after an interrupt, as a
    // turn of its own, so the process ends at the interrupt's `result`.
    if (this.inflight.length) this.reclaim = true;
    this.emitState();
    try {
      await this.control({ subtype: "interrupt" });
    } catch {
      this.child?.kill("SIGINT");
    }
    this.settleSoon(null, STOP_SETTLE_MS);
  }

  /**
   * End the running turn unless a `result` ends it first.
   *
   * @param said The local command's answer. Shown when it reads as a
   *   refusal, so a `/compact` that did nothing says why.
   */
  settleSoon(said: string | null, after = SETTLE_MS): void {
    if (!this.busy) return;
    if (this.settleTimer) clearTimeout(this.settleTimer);
    this.settleTimer = setTimeout(() => {
      this.settleTimer = null;
      if (!this.busy) return;
      if (said && REFUSAL.test(said)) this.error = said;
      this.onResult();
    }, after);
  }
}

/** How long a turn may wait for its `result` after the CLI went quiet. */
const SETTLE_MS = 2500;

/** Longer after Stop: a tool being torn down may take a moment to answer. */
const STOP_SETTLE_MS = 5000;

/**
 * How long a close waits for a running turn to end on Stop before it ends
 * the process anyway: a beat past Claude's own {@link STOP_SETTLE_MS}.
 */
const CLOSE_STOP_MS = STOP_SETTLE_MS + 500;

/**
 * The idle limit when no setting gives one (FE-125).
 *
 * NOTE: Each idle CLI holds a few hundred MB, so this is short. The setting
 * (Settings → Power saver) beats it whenever it is present.
 */
const IDLE_REAP_MS = 5 * 60_000;

/**
 * The least idle time before a conductor's (or the Assistant's) process
 * ends (BE-14/D1): the 1h prompt cache TTL less a margin. A longer limit
 * from the setting still applies; sessions keep the ordinary limit.
 *
 * NOTE: Ending it sooner throws a still-valid cache away: the next message
 * resumes in a new process, whose first call may rewrite the whole history.
 */
const CONDUCTOR_IDLE_MS = 55 * 60_000;

/** The CLI's switch for whether startup waits for MCP servers to connect. */
const MCP_WAIT_ENV = "MCP_CONNECTION_NONBLOCKING";

/**
 * The CLI's prompt-cache TTL, `5m` or `1h` (claude 2.1.337); unset, 1h on a
 * subscription and 5m on an API key.
 */
const CACHE_TTL_ENV = "CLAUDE_CODE_PROMPT_CACHE_TTL";

/** The CLI's auto-compact window, in tokens; it compacts 33k below it. */
const COMPACT_WINDOW_ENV = "CLAUDE_CODE_AUTO_COMPACT_WINDOW";

/**
 * A conductor's auto-compact window (PD-12), the project Assistant's too
 * (2026-12-08): every call re-reads the whole history, so a smaller one caps
 * what each costs. Left at the CLI's window the Assistant compacted at about
 * 367k and cost about $56/day at list rates; named-lead conductors at 200k cut
 * mean context by 44% (.agents/research/2026-12-08-cache-efficiency.md). Its
 * memory, ledger and the board carry what a compaction drops.
 */
const CONDUCTOR_COMPACT_WINDOW = "200k";

/**
 * How many idle CLIs may stay warm at once, unless Settings → Power saver
 * says otherwise; past it the least recently used one's process ends, as an
 * idle reap does (invisible: the next message resumes the session).
 * Running, permission-waiting, kept and conductor chats are not counted.
 */
const WARM_ENGINE_CAP = 3;

/**
 * `LANEWORK_ENGINE_IDLE_MS`: an idle limit that beats the setting, to check
 * the sweep by hand.
 */
const IDLE_OVERRIDE_MS = Number(process.env.LANEWORK_ENGINE_IDLE_MS) || null;

/** How often idle engines are looked over: at most this late. */
const IDLE_SWEEP_MS = Math.min(60_000, IDLE_OVERRIDE_MS ?? 60_000);

/** How long an engine has to end on SIGTERM at app quit before SIGKILL. */
const QUIT_KILL_MS = 2_000;

/**
 * SIGKILL `pids` after `ms`, from a detached shell that outlives the app.
 *
 * App quit cannot wait on its engines (FE-125/D3); this ends any that ignore
 * SIGTERM without holding the quit up.
 */
function killLater(pids: number[], ms: number): void {
  if (!pids.length || process.platform === "win32") return;
  try {
    spawnChild(
      "/bin/sh",
      ["-c", `sleep ${ms / 1000}; kill -9 ${pids.join(" ")} 2>/dev/null`],
      { detached: true, stdio: "ignore" },
    ).unref();
  } catch {
    // Quitting anyway: SIGTERM was sent.
  }
}

/** A local command's answer that says it did nothing. */
const REFUSAL = /\b(not enough|cannot|can't|unable|failed|error|no )/i;

/**
 * The text of a `<local-command-stdout>` block, from a line's content (a
 * string, or text parts), or null when it carries none.
 */
function localStdout(content: unknown): string | null {
  const text =
    typeof content === "string"
      ? content
      : Array.isArray(content)
        ? content
            .map((part) =>
              part && typeof part === "object" && "text" in part
                ? String((part as { text: unknown }).text)
                : "",
            )
            .join("")
        : "";
  const match = /<local-command-stdout>([\s\S]*?)<\/local-command-stdout>/.exec(
    text,
  );
  return match ? (match[1] ?? "").trim() : null;
}

/** The engines {@link createEngines} made last: orchestration's (FE-87). */
let shared: Engines | null = null;

/** The app's engines, once the conversation view registered them. */
export function sharedEngines(): Engines | null {
  return shared;
}

export type Engines = ReturnType<typeof createEngines>;

/** The CLIs that name a new conversation themselves (FE-104). */
export type NamingAgent = Exclude<ConversationAgent, "claude">;

/** Every conversation's engine, by project and id. */
export function createEngines(input: EngineDeps) {
  const engines = new Map<string, ConversationEngine>();
  // The settings each conversation last ran with here, so orchestration can
  // send its lead a turn on them (FE-87).
  const lastSettings = new Map<string, ComposerSettings>();
  // When each conversation's engine last said anything, by key (FE-125).
  const lastActive = new Map<string, number>();
  // The same, but only ever moved by the engine itself, never by the sweep:
  // the order the warm-engine cap evicts in.
  const lastUsed = new Map<string, number>();
  // Chats kept running past the idle limit, by key, until stopped (FE-126).
  const kept = new Set<string>();
  // Engines whose idle process is being ended, until it has.
  const reaping = new Map<ConversationEngine, Promise<void>>();
  const deps: EngineDeps = {
    ...input,
    emit: (event) => {
      const at = Date.now();
      const key = keyOf(event.project, event.conversation);
      lastActive.set(key, at);
      lastUsed.set(key, at);
      input.emit(event);
    },
    remember: (conversation, settings) => {
      lastSettings.delete(conversation);
      lastSettings.set(conversation, settings);
      if (lastSettings.size > 256)
        lastSettings.delete(lastSettings.keys().next().value as string);
      input.remember(conversation, settings);
    },
  };
  /**
   * The instance an engine's next process runs as (FE-197/D2a): its
   * conversation's, read at every start so a move counts from the next
   * process on; `pinned` until a new conversation is named.
   */
  const instanceOf =
    (
      agent: "claude" | "codex" | "antigravity",
      engine: () => ConversationEngine | null,
      pinned: string | null,
    ) =>
    (): string | null => {
      const named = engine()?.conversation;
      return named ? conversationInstance(agent, named) : pinned;
    };
  const codexDeps = (instance: () => string | null) => ({
    cli: () =>
      deps.codexCli
        ? deps.codexCli(instance())
        : Promise.reject(new Error("Codex is not available.")),
    emit: deps.emit,
    remember: deps.remember,
    spawn: deps.spawn,
    localMcp: deps.localMcp,
    board: deps.board,
    codexLanework: deps.codexLanework,
    codexWorkerHeaders: deps.codexWorkerHeaders,
    codexInstructions: deps.codexInstructions,
    processEnded: deps.processEnded,
    outcome: deps.outcome,
    ownConductor: deps.ownConductor,
  });
  const opencodeDeps = (): OpenCodeEngineDeps => ({
    service:
      deps.opencode ??
      (() => Promise.reject(new Error("OpenCode is not available."))),
    emit: deps.emit,
    remember: deps.remember,
    outcome: deps.outcome,
  });
  const antigravityDeps = (
    instance: () => string | null,
  ): AntigravityEngineDeps => ({
    cli: () =>
      deps.antigravityCli
        ? deps.antigravityCli()
        : Promise.reject(new Error("Antigravity is not available.")),
    instance: () => instance() ?? AGY_DEFAULT_INSTANCE_ID,
    auth: deps.antigravityAuth,
    emit: deps.emit,
    remember: deps.remember,
    localMcp: deps.localMcp,
    board: deps.board,
    outcome: deps.outcome,
    ownConductor: deps.ownConductor,
    models: deps.antigravityModels,
  });
  const keyOf = (project: string, conversation: string) =>
    `${project}\0${conversation}`;

  /**
   * A new engine for `agent`'s conversation.
   *
   * @param conversation Null for a new Codex or OpenCode one: its CLI names
   *   it on the first turn.
   * @param pinned The harness instance a NEW conversation runs on until it
   *   is named (FE-197); a named one's is always read from the store.
   */
  function make(
    agent: ConversationAgent,
    project: string,
    conversation: string | null,
    folder: string,
    forkFrom: string | null = null,
    pinned: string | null = null,
    fresh = false,
  ): ConversationEngine {
    let made: ConversationEngine | null = null;
    switch (agent) {
      case "codex":
        made = new CodexEngine(
          project,
          conversation,
          folder,
          codexDeps(instanceOf("codex", () => made, pinned)),
          forkFrom,
        );
        return made;
      case "opencode":
        return new OpenCodeEngine(
          project,
          conversation,
          folder,
          opencodeDeps(),
        );
      case "antigravity":
        made = new AntigravityEngine(
          project,
          conversation,
          folder,
          antigravityDeps(instanceOf("antigravity", () => made, pinned)),
        );
        return made;
      case "claude": {
        if (!conversation) throw new Error("A conversation is required.");
        const instance = instanceOf("claude", () => made, pinned);
        made = new Engine(
          project,
          conversation,
          folder,
          { ...deps, cli: () => deps.cli(instance()) },
          fresh,
        );
        return made;
      }
    }
  }

  // The engines' own process ids, so a terminal check never counts them.
  function pids(): Set<number> {
    const out = new Set<number>();
    for (const engine of engines.values()) {
      const pid = engine.pid();
      if (pid) out.add(pid);
    }
    return out;
  }

  async function terminalState(
    project: string,
    conversation: string,
  ): Promise<EngineState | null> {
    const terminalId = await deps
      .terminalOn(project, conversation, pids())
      .catch(() => null);
    return terminalId ? { state: "terminal", terminalId } : null;
  }

  async function state(
    project: string,
    conversation: string,
  ): Promise<EngineState> {
    const engine = engines.get(keyOf(project, conversation));
    if (engine?.alive() || engine?.busy) return engine.state();
    return (
      (await terminalState(project, conversation)) ??
      engine?.state() ?? { state: "idle" }
    );
  }

  /**
   * Start a NEW conversation on a CLI that names it, `out` its first turn.
   *
   * Answers once the CLI has named it.
   *
   * @param forkFrom Codex only (BE-05): start it as a fork of this earlier
   *   conversation, its whole history included, instead of an empty one.
   * @param instance The harness instance it runs on (FE-197); left out, a
   *   fork's parent's, else the harness's last picked.
   * @throws When the CLI fails, or names no conversation within 30 seconds.
   */
  async function startNamed(
    agent: NamingAgent,
    project: string,
    folder: string,
    out: Outgoing,
    forkFrom: string | null = null,
    instance: string | null = null,
  ): Promise<{ conversation: string; engine: EngineState }> {
    const pinned = newConversationInstance(
      agent,
      instance ??
        (agent === "codex" && forkFrom
          ? conversationInstance(agent, forkFrom)
          : null),
    );
    const engine = make(
      agent,
      project,
      null,
      folder,
      agent === "codex" ? forkFrom : null,
      pinned,
    );
    await engine.deliver(out);
    let timer: NodeJS.Timeout | undefined;
    const conversation = await Promise.race([
      engine.named,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () =>
            reject(
              new Error(
                `${AGENT_LABELS[agent]} did not start the conversation.`,
              ),
            ),
          30_000,
        );
      }),
    ])
      .catch(async (error: Error) => {
        await engine.halt();
        throw error;
      })
      .finally(() => clearTimeout(timer));
    // Named: from now on its instance is read from the store.
    assignConversation(agent, conversation, pinned);
    engines.set(keyOf(project, conversation), engine);
    engine.emitState();
    return { conversation, engine: engine.state() };
  }

  const api = {
    pids,
    state,
    startNamed,

    /**
     * The conversation whose engine runs as process `pid` (FE-169): who sent
     * a message from another Claude session, when it is one of the app's.
     */
    /** The process id of `conversation`'s engine while it runs, else null. */
    pidOf(project: string, conversation: string): number | null {
      const engine = engines.get(keyOf(project, conversation));
      return engine?.alive() ? engine.pid() : null;
    },

    byPid(pid: number): { project: string; conversation: string } | null {
      for (const engine of engines.values())
        if (engine.pid() === pid && engine.conversation)
          return { project: engine.project, conversation: engine.conversation };
      return null;
    },

    /** The settings `conversation` last ran with here, or null. */
    settingsOf(conversation: string): ComposerSettings | null {
      return lastSettings.get(conversation) ?? null;
    },

    /**
     * Queue `out` behind a running turn, or write it now.
     *
     * It goes through the CLI of `agent`, the conversation's own. A pty
     * already running Claude on the conversation wins, and its state is the
     * answer.
     *
     * @throws When the engine must change while a turn is still running, or
     *   the send fails.
     */
    async send(
      project: string,
      conversation: string,
      folder: string,
      out: Outgoing,
      agent: ConversationAgent = "claude",
    ): Promise<EngineState> {
      const key = keyOf(project, conversation);
      // An idle engine being ended (FE-125): let it go, then start afresh.
      const ending = reaping.get(engines.get(key) as ConversationEngine);
      if (ending) await ending;
      let engine = engines.get(key);
      if (engine && (engine.folder !== folder || engine.agent !== agent)) {
        if (engine.busy) throw new Error("A turn is still running.");
        await engine.halt();
        engines.delete(key);
        engine = undefined;
      }
      if (engine?.busy || engine?.held.length) {
        await engine.accept(out);
        return engine.state();
      }
      if (!engine?.alive()) {
        // NOTE: Single writer: a pty already running Claude on it wins.
        const terminal = await terminalState(project, conversation);
        if (terminal) return terminal;
      }
      if (!engine) {
        engine = make(agent, project, conversation, folder);
        engines.set(key, engine);
      }
      const running = engine;
      await running.accept(out).catch((error: Error) => {
        running.error = error.message;
        running.emitState();
        throw error;
      });
      return running.state();
    },

    /**
     * Start a NEW Codex conversation with `out` as its first turn.
     *
     * Kept for orchestration, which starts Codex workers by this name.
     */
    startCodex(
      project: string,
      folder: string,
      out: Outgoing,
      instance: string | null = null,
    ): Promise<{ conversation: string; engine: EngineState }> {
      return startNamed("codex", project, folder, out, null, instance);
    },

    /**
     * Start a NEW Claude conversation with `out` as its first turn.
     *
     * @param conversation An id main just made.
     * @param instance The harness instance it runs on (FE-197); left out,
     *   Claude's last picked.
     * @throws When that conversation exists, or the first turn fails.
     */
    async start(
      project: string,
      conversation: string,
      folder: string,
      out: Outgoing,
      instance: string | null = null,
    ): Promise<EngineState> {
      const key = keyOf(project, conversation);
      if (engines.has(key)) throw new Error("That conversation exists.");
      // Stored before its first process starts, which reads it.
      assignConversation(
        "claude",
        conversation,
        newConversationInstance("claude", instance),
      );
      const engine = make(
        "claude",
        project,
        conversation,
        folder,
        null,
        null,
        true,
      );
      engines.set(key, engine);
      await engine.deliver(out).catch((error: Error) => {
        engine.error = error.message;
        engine.emitState();
        throw error;
      });
      return engine.state();
    },

    /**
     * What an engine holds of a conversation, or null when none runs it.
     *
     * For one the CLI has not written down yet (started here, first turn
     * running), and for OpenCode's running turn, which its service writes
     * down only as each step ends.
     */
    pending(
      project: string,
      conversation: string,
    ): { agent: ConversationAgent; turns: Turn[]; working: boolean } | null {
      const engine = engines.get(keyOf(project, conversation));
      if (!engine) return null;
      return {
        agent: engine.agent,
        turns: engine.turns(),
        working: engine.busy,
      };
    },

    /** The requests the engine is still waiting on, oldest first. */
    permissions(project: string, conversation: string): PermissionRequest[] {
      const engine = engines.get(keyOf(project, conversation));
      return engine ? [...engine.permissions.values()] : [];
    },

    /**
     * The conversation's Claude process runs without the project's settings:
     * Claude has no trust on record for its folder (FE-77/D3).
     */
    untrusted(project: string, conversation: string): boolean {
      const engine = engines.get(keyOf(project, conversation));
      return Boolean(engine?.alive() && engine.untrusted);
    },

    async stop(project: string, conversation: string): Promise<void> {
      await engines.get(keyOf(project, conversation))?.stop();
    },

    /** Drop every queued message; returns how many went. */
    clearQueue(project: string, conversation: string): number {
      const engine = engines.get(keyOf(project, conversation));
      if (!engine) return 0;
      const dropped = engine.held.clear();
      engine.emitState();
      return dropped;
    },

    /**
     * Take one queued message back out to be edited.
     *
     * @returns null when it already went.
     */
    takeQueued(
      project: string,
      conversation: string,
      id: string,
    ): Outgoing | null {
      const engine = engines.get(keyOf(project, conversation));
      const taken = engine?.held.remove(id) ?? null;
      engine?.emitState();
      return taken;
    },

    resumeQueue(project: string, conversation: string): void {
      engines.get(keyOf(project, conversation))?.resume();
    },

    /**
     * The running CLI's own count of what fills the window (FE-224); null
     * when no engine runs it or its CLI has no such request (Codex,
     * OpenCode).
     *
     * @throws When the CLI refuses or does not answer in time.
     */
    async contextUsage(
      project: string,
      conversation: string,
    ): Promise<Record<string, unknown> | null> {
      const engine = engines.get(keyOf(project, conversation));
      return (await engine?.contextUsage?.()) ?? null;
    },

    /**
     * Answer a permission or question card.
     *
     * @throws When the request was already answered.
     */
    answer(
      project: string,
      conversation: string,
      id: string,
      answer: PermissionAnswer,
    ): void {
      const engine = engines.get(keyOf(project, conversation));
      if (!engine) throw new Error("That request was already answered.");
      engine.answer(id, answer);
    },

    /**
     * Stop the pty running this conversation so the composer may write it.
     *
     * @throws When the terminal still runs it after about three seconds.
     */
    async takeOver(
      project: string,
      conversation: string,
    ): Promise<EngineState> {
      const terminalId = await deps
        .terminalOn(project, conversation, pids())
        .catch(() => null);
      if (terminalId) {
        await deps.killTerminal(terminalId);
        // The CLI needs a moment to let go of the file.
        for (let tries = 0; tries < 20; tries++) {
          const still = await deps
            .terminalOn(project, conversation, pids())
            .catch(() => null);
          if (!still) break;
          await new Promise((resolve) => setTimeout(resolve, 150));
        }
      }
      const now = await state(project, conversation);
      if (now.state === "terminal")
        throw new Error("The terminal is still running this conversation.");
      deps.emit({ type: "state", project, conversation, engine: now });
      return now;
    },

    /**
     * End an idle engine's process, so a terminal may resume the
     * conversation.
     *
     * @throws When a turn is still running.
     */
    async release(project: string, conversation: string): Promise<void> {
      const key = keyOf(project, conversation);
      const engine = engines.get(key);
      if (!engine) return;
      if (engine.busy) throw new Error("Stop the running turn first.");
      await engine.halt();
      engines.delete(key);
      engine.emitState();
    },

    /**
     * Bring `agent`'s engines on `folder` onto a trust answer just written
     * (FE-101).
     *
     * An idle one's process ends now, and the next turn starts it with the
     * new trust. A running turn is never cut off: its process restarts before
     * the next turn instead.
     *
     * NOTE: OpenCode (FE-104) and Antigravity (BE-25) have no folder trust:
     * nothing asks for it, so none of their engines is ever matched here.
     */
    async retrust(
      project: string,
      folder: string,
      agent: ConversationAgent,
    ): Promise<void> {
      if (agent === "opencode" || agent === "antigravity") return;
      await Promise.all(
        [...engines.values()]
          .filter(
            (engine) =>
              engine.project === project &&
              engine.folder === folder &&
              engine.agent === agent &&
              engine.alive(),
          )
          .map(async (engine) => {
            if (engine.busy) {
              engine.stale = true;
              return;
            }
            await engine.halt();
            engine.emitState();
          }),
      );
    },

    /**
     * Move conversation `conversation` of `agent` to harness instance
     * `instance` (FE-197/D3), and store it. Its live engine restarts on it
     * and resumes the conversation: an idle one stops now and starts on the
     * new instance with the next turn; one mid-turn finishes the turn
     * first, then restarts before the next, as {@link retrust} does. The
     * instances share the transcripts by link, so the resume finds it.
     *
     * @returns Whether its instance changed.
     */
    async setInstance(
      project: string,
      conversation: string,
      agent: "claude" | "codex",
      instance: string,
    ): Promise<boolean> {
      if (!assignConversation(agent, conversation, instance)) return false;
      const engine = engines.get(keyOf(project, conversation));
      if (!engine || engine.agent !== agent || !engine.alive()) return true;
      if (engine.busy) engine.stale = true;
      else {
        await engine.halt();
        engine.emitState();
      }
      return true;
    },

    /**
     * Every conversation with a live engine of `agent` that runs on
     * `instance` (FE-197): what a removed account must move off.
     */
    liveOn(
      agent: "claude" | "codex",
      instance: string,
    ): { project: string; conversation: string }[] {
      return [...engines.values()].flatMap((engine) =>
        engine.agent === agent &&
        engine.alive() &&
        engine.conversation &&
        conversationInstance(agent, engine.conversation) === instance
          ? [{ project: engine.project, conversation: engine.conversation }]
          : [],
      );
    },

    /**
     * Every conversation, in every project, whose engine runs a turn of
     * `agent` now: what a usage limit stops.
     */
    running(agent: ConversationAgent): {
      project: string;
      conversation: string;
      model: string | null;
    }[] {
      return [...engines.values()]
        .filter((engine) => engine.agent === agent && engine.busy)
        .flatMap((engine) =>
          engine.conversation
            ? [
                {
                  project: engine.project,
                  conversation: engine.conversation,
                  model: lastSettings.get(engine.conversation)?.model ?? null,
                },
              ]
            : [],
        );
    },

    /** The conversations of `project` whose engine process is alive. */
    alive(project: string): string[] {
      return [...engines.values()]
        .filter((engine) => engine.project === project && engine.alive())
        .flatMap((engine) =>
          engine.conversation ? [engine.conversation] : [],
        );
    },

    /**
     * Stop the engine outright: the rail's Stop.
     *
     * Whatever turn runs is cut off, the queue dropped, and the process ended.
     *
     * NOTE: A running turn is stopped as Stop stops it before the process
     * ends, so the CLI writes the turn's end itself. Every other surface (the
     * chat's Working line, the rail's row, the tab) reads "working" from the
     * transcript: a CLI killed mid-turn leaves its last turn open there, and
     * they kept spinning for `STALE_MS` after the engine said idle.
     */
    async close(project: string, conversation: string): Promise<void> {
      const key = keyOf(project, conversation);
      const engine = engines.get(key);
      if (!engine) return;
      engine.held.clear();
      if (engine.busy && engine.alive()) {
        await engine.stop().catch(() => {});
        const until = Date.now() + CLOSE_STOP_MS;
        while (engine.busy && engine.alive() && Date.now() < until)
          await new Promise((resolve) => setTimeout(resolve, 50));
      }
      await engine.halt();
      engines.delete(key);
      kept.delete(key);
      engine.busy = false;
      engine.emitState();
    },

    /**
     * Exempt one chat from the idle limit, or let it go again (FE-126).
     *
     * Held until the chat is stopped or the app quits.
     */
    keep(project: string, conversation: string, on: boolean): void {
      const key = keyOf(project, conversation);
      if (on) kept.add(key);
      else {
        kept.delete(key);
        // Its idle time counts from now, not from before it was kept.
        lastActive.set(key, Date.now());
      }
    },

    /** The conversations of `project` exempt from the idle limit. */
    kept(project: string): string[] {
      const prefix = keyOf(project, "");
      return [...kept]
        .filter((key) => key.startsWith(prefix))
        .map((key) => key.slice(prefix.length));
    },

    /**
     * Signal every engine's process to end, without waiting: app quit.
     *
     * Any still running {@link QUIT_KILL_MS} later is SIGKILLed (FE-125/D3).
     */
    killAll(): void {
      clearInterval(sweeper);
      const running: number[] = [];
      for (const engine of engines.values()) {
        const pid = engine.alive() ? engine.pid() : null;
        if (pid) running.push(pid);
        engine.kill();
      }
      killLater(running, QUIT_KILL_MS);
    },
  };

  /** Nothing runs, waits, or asks: the process may end. */
  const reapable = (engine: ConversationEngine) =>
    engine.alive() &&
    !engine.busy &&
    engine.held.length === 0 &&
    engine.permissions.size === 0;

  /**
   * End an idle engine's process: as `release`, the next send makes a fresh
   * engine that resumes the session, and waits on `reaping` meanwhile.
   *
   * NOTE: Called in the same tick as the `reapable` check, so a send cannot
   * slip in between and find the engine busy halfway through its halt.
   */
  function end(key: string, engine: ConversationEngine): void {
    const done = engine
      .halt()
      .catch(() => {})
      .then(() => {
        reaping.delete(engine);
        lastActive.delete(key);
        lastUsed.delete(key);
        if (engines.get(key) === engine) engines.delete(key);
        engine.emitState();
      });
    reaping.set(engine, done);
  }

  /**
   * End the process of every engine idle past the limit (FE-125, FE-126),
   * then of the least recently used idle ones past {@link WARM_ENGINE_CAP}.
   */
  function sweep(): void {
    const now = Date.now();
    const limit =
      IDLE_OVERRIDE_MS ?? (deps.idleLimit ? deps.idleLimit() : IDLE_REAP_MS);
    // BE-14/D1: never shorter than CONDUCTOR_IDLE_MS for a conductor; the
    // hand-check override still beats it.
    const conductorLimit =
      IDLE_OVERRIDE_MS ??
      (limit === null ? null : Math.max(limit, CONDUCTOR_IDLE_MS));
    // Idle engines that stay warm after the time pass, with when they last
    // said anything.
    const warm: [key: string, engine: ConversationEngine][] = [];
    for (const [key, engine] of engines) {
      if (reaping.has(engine)) continue;
      const own = engine.conductor ? conductorLimit : limit;
      if (!reapable(engine) || own === null || kept.has(key)) {
        lastActive.set(key, now);
        // NOTE: Only an idle engine with no keep can be evicted by the cap:
        // a running one, one waiting on a permission or on queued input, a
        // kept chat and a conductor's are never counted nor ended.
        if (reapable(engine) && !kept.has(key) && !engine.conductor)
          warm.push([key, engine]);
        continue;
      }
      if (now - (lastActive.get(key) ?? now) < own) {
        if (!lastActive.has(key)) lastActive.set(key, now);
        if (!engine.conductor) warm.push([key, engine]);
        continue;
      }
      end(key, engine);
    }
    // NOTE: Each idle CLI holds a few hundred MB, so the idle time alone
    // lets a burst of chats pile up: past the cap the least recently used
    // go first. This holds with power saver off too (`limit` null), and a
    // sweep is at most a minute late.
    const cap = deps.warmCap ? deps.warmCap() : WARM_ENGINE_CAP;
    if (warm.length > cap) {
      warm.sort(
        ([a], [b]) => (lastUsed.get(a) ?? now) - (lastUsed.get(b) ?? now),
      );
      for (const [key, engine] of warm.slice(0, warm.length - cap))
        end(key, engine);
    }
    for (const key of lastActive.keys())
      if (!engines.has(key)) lastActive.delete(key);
    for (const key of lastUsed.keys())
      if (!engines.has(key)) lastUsed.delete(key);
  }
  const sweeper = setInterval(sweep, IDLE_SWEEP_MS);
  sweeper.unref?.();

  shared = api;
  return api;
}
