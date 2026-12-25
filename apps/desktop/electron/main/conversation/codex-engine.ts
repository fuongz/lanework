// The composer's engine for a Codex conversation: one long-lived
// `codex app-server` per conversation sent from chat, spoken to over
// JSON-RPC (one JSON object per line, no `jsonrpc` field).
//
// - `initialize`, then `thread/start` (a new conversation, whose id Codex
//   names) or `thread/resume`. Each turn is a `turn/start` carrying the
//   composer's settings, so a change between turns needs no restart.
// - Text streams as `item/agentMessage/delta`. The rest of the turn is in
//   the rollout Codex writes as it goes, which the chat reads when the
//   activity watcher says it moved (`codex-transcript.ts`).
// - Codex asks before acting as SERVER requests (a command, a file change,
//   more permissions, a question, an MCP confirmation). They show as the
//   chat's permission and question cards and are answered on stdin.
// - A send while a turn runs goes into it with `turn/steer` (FE-67). One it
//   cannot take yet waits in `held` (`./queue`) and starts after
//   `turn/completed`. Stop is `turn/interrupt`.
//
// Nothing here imports Electron.
//
// NOTE: Nothing the page typed becomes an argument: the process is started
// with none but `app-server`, settings are checked again against the fixed
// lists, the id is a UUID Codex itself named, and images are files main
// wrote.
import { type ChildProcess, spawn as spawnChild } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import type { AssistantAskPlan } from "../../../shared/assistant";
import {
  CREATE_CONDUCTOR_HINT,
  SESSIONS_ENV,
} from "../../../shared/conductor-sessions";
import {
  type AskQuestion,
  agentOfModel,
  type ComposerSettings,
  type ConversationEvent,
  checkSettings,
  type EngineRetry,
  type EngineState,
  type Permission,
  type PermissionAnswer,
  type PermissionRequest,
  type Turn,
} from "../../../shared/conversation";
import { isAgentSessionId } from "../../../shared/terminal";
import {
  bashDenyRule,
  codexConnectorArgs,
  toolPolicyHint,
} from "../connectors/flags";
import { belowMinimumNow } from "../harness/minimums";
import {
  agentEnv,
  assistantAsks,
  boardWorker,
  type ConnectorRule,
  conductorToolDeny,
  connectorPlan,
  type EngineTarget,
  type EngineUsage,
  engineTap,
  leadGuarded,
  safely,
  workerToolDeny,
} from "../orchestration/engine-tap";
import { GUARD_MESSAGE, workerGitRule } from "../orchestration/git-guard";
import { autoAllow, engineMayAnswer, noteSubject } from "../permissions/gate";
import {
  isInside,
  type PermissionSubject,
  unwrapShell,
} from "../permissions/matcher";
import { assistantCommandAsks } from "./assistant-gate";
import type { ClaudeCli } from "./claude-cli";
import type { ConversationEngine } from "./conversation-engine";
import {
  askToolHint,
  boardHint,
  CONTROL_ROLE_ENV,
  codexControlArgs,
  codexHintArgs,
  codexKitArgs,
  codexMcpArgs,
  codexWorkerArgs,
  controlMcpFor,
  controlRoleOf,
  isConductorTurn,
  joinHints,
  kitMcpFor,
} from "./mcp-args";
import type { ContentBlock } from "./outgoing";
import { Held, HeldQueue, type Outgoing, sameSettings } from "./queue";
import { cut, inputText } from "./transcript";
import {
  maxedWindow,
  type TurnFailure,
  type TurnOutcome,
  type UsageWindowReading,
  windowOfMinutes,
} from "./usage-limits";

/** What a {@link CodexEngine} needs from main; `spawn` is a test seam. */
interface CodexEngineDeps {
  cli: () => Promise<ClaudeCli>;
  emit: (event: ConversationEvent) => void;
  remember: (conversation: string, settings: ComposerSettings) => void;
  spawn?: typeof spawnChild;
  /** See `EngineDeps.localMcp` (FE-121/D9). */
  localMcp?: (project: string) => Promise<string | null>;
  /** See `EngineDeps.board`. */
  board?: (project: string) => Promise<{ id: string; name: string } | null>;
  /** Whether Codex's config has its own `lanework` table to switch off. */
  codexLanework?: () => Promise<boolean>;
  /** See `EngineDeps.codexWorkerHeaders` (BE-18). */
  codexWorkerHeaders?: () => Promise<boolean>;
  /** Whether Codex's config has `developer_instructions` of its own (BE-01). */
  codexInstructions?: () => Promise<boolean>;
  /** How long a request to the app-server is waited on. */
  requestTimeoutMs?: number;
  /** See `EngineDeps.processEnded`. */
  processEnded?: (
    agent: "codex",
    project: string,
    folder: string,
    conversation: string,
  ) => void;
  /** See `EngineDeps.outcome`. */
  outcome?: (outcome: TurnOutcome) => void;
  /** See `EngineDeps.ownConductor` (BE-16). */
  ownConductor?: (
    project: string,
    agent: "codex",
    conversation: string,
  ) => Promise<string | null>;
}

/**
 * What a retried `error` says: why, which try, and when the next.
 *
 * Codex words it "stream disconnected - retrying sampling request (1/5 in
 * 409.9s)...", the HTTP status in its details ("last status: 429 Too Many
 * Requests") or its `codexErrorInfo`.
 */
export function retryOf(error: Record<string, unknown>, now = Date.now()) {
  const message = typeof error.message === "string" ? error.message : "";
  const details =
    typeof error.additionalDetails === "string" ? error.additionalDetails : "";
  const plan = /\((\d+)\s*\/\s*(\d+)\s+in\s+([\d.]+)\s*(ms|s)\)/i.exec(message);
  // Not the plan's own numbers: "(1/5 in 500.2s)" is no HTTP 500.
  const all = `${plan ? message.replace(plan[0], "") : message} ${details} ${JSON.stringify(error.codexErrorInfo ?? "")}`;
  const wait = plan ? Number(plan[3]) * (plan[4] === "ms" ? 1 : 1000) : null;
  const status = /\b(429|5\d\d)\b(?:\s+([A-Za-z][A-Za-z ]+[A-Za-z]))?/.exec(
    all,
  );
  const reason = status
    ? status[1] === "429"
      ? "Rate limited (429 Too Many Requests)"
      : `The model's service failed (${status[1]}${status[2] ? ` ${status[2]}` : ""})`
    : (message.split(" - ")[0]?.trim() || "The request failed").slice(0, 120);
  return {
    reason: reason.charAt(0).toUpperCase() + reason.slice(1),
    attempt: plan ? Number(plan[1]) : null,
    of: plan ? Number(plan[2]) : null,
    at: wait !== null && Number.isFinite(wait) ? now + Math.round(wait) : null,
  } satisfies EngineRetry;
}

/**
 * Whether Codex's `codexErrorInfo` names a usage limit.
 *
 * A unit variant comes as its name (`"usageLimitExceeded"`), one with fields
 * as an object keyed by it.
 */
function usageLimitInfo(info: unknown): boolean {
  if (typeof info === "string") return /^usage_?limit_?exceeded$/i.test(info);
  return Object.keys(record(info)).some((key) =>
    /^usage_?limit_?exceeded$/i.test(key),
  );
}

/**
 * The windows of an `account/rateLimits/updated` notification.
 *
 * NOTE: `resetsAt` is Unix SECONDS, as in the rollout's `rate_limits`.
 */
function codexWindows(params: Json): UsageWindowReading[] {
  const limits = record(params.rateLimits);
  return [limits.primary, limits.secondary].flatMap((value) => {
    const window = record(value);
    const used = window.usedPercent;
    const minutes = window.windowDurationMins;
    const resets = window.resetsAt;
    if (typeof used !== "number" || typeof minutes !== "number") return [];
    return [
      {
        usedPercent: used,
        windowMinutes: minutes,
        resetsAt:
          typeof resets === "number" && Number.isFinite(resets)
            ? resets * 1000
            : null,
        limited: false,
      },
    ];
  });
}

type CodexOutgoing = Outgoing;

/** The file extension an attached image is written with, by media type. */
const EXT: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
};

type Json = Record<string, unknown>;

const record = (value: unknown): Json =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Json)
    : {};

const str = (value: unknown): string | null =>
  typeof value === "string" && value.trim() ? value : null;

/**
 * The composer's permission as Codex's approval policy, reviewer and sandbox.
 *
 * The same four permissions as Claude's, asked the same way.
 *
 * NOTE: Full access stays `on-request`, not `never`: `never` refuses an
 * escalation before it reaches us, and Full access answers it with yes.
 *
 * A `guarded` lead (its run active or paused, FE-136/D1) runs read-only, so
 * every write asks the user, whatever its permission; its network stays on,
 * so its control CLI still reaches the run.
 */
function codexPolicy(
  permission: Permission,
  guarded = false,
): {
  approvalPolicy: "untrusted" | "on-request";
  approvalsReviewer: "user" | "auto_review";
  sandbox: "read-only" | "workspace-write" | "danger-full-access";
  sandboxPolicy: Json;
} {
  if (guarded)
    return {
      approvalPolicy: permission === "manual" ? "untrusted" : "on-request",
      approvalsReviewer: "user",
      sandbox: "read-only",
      sandboxPolicy: { type: "readOnly", networkAccess: true },
    };
  switch (permission) {
    case "manual":
      return {
        approvalPolicy: "untrusted",
        approvalsReviewer: "user",
        sandbox: "read-only",
        sandboxPolicy: { type: "readOnly", networkAccess: false },
      };
    case "acceptEdits":
    case "auto":
      return {
        approvalPolicy: "on-request",
        approvalsReviewer: permission === "auto" ? "auto_review" : "user",
        sandbox: "workspace-write",
        sandboxPolicy: {
          type: "workspaceWrite",
          writableRoots: [],
          networkAccess: false,
          excludeTmpdirEnvVar: false,
          excludeSlashTmp: false,
        },
      };
    case "bypassPermissions":
      return {
        approvalPolicy: "on-request",
        approvalsReviewer: "user",
        sandbox: "danger-full-access",
        sandboxPolicy: { type: "dangerFullAccess" },
      };
  }
}

/**
 * `settings`, checked: a listed Codex model and the fixed lists.
 *
 * @throws When anything is off the lists, or the model is not Codex's.
 */
function checked(value: ComposerSettings): ComposerSettings {
  const settings = checkSettings(value);
  if (!settings || agentOfModel(settings.model) !== "codex")
    throw new Error("Unknown settings");
  return settings;
}

/**
 * `content` as Codex's turn input: its text, and its images written to files.
 *
 * @returns The input, and the folder the images went to (null when none),
 *   for the caller to remove once the turn ends.
 */
async function inputOf(
  content: readonly ContentBlock[],
): Promise<{ input: Json[]; dir: string | null }> {
  const text = content
    .flatMap((block) => (block.type === "text" ? [block.text] : []))
    .join("\n\n");
  const input: Json[] = text ? [{ type: "text", text, text_elements: [] }] : [];
  const blocks = content.filter((block) => block.type === "image");
  if (blocks.length === 0) return { input, dir: null };
  // A fresh 0700 folder of its own, never a shared, predictable parent
  // another user could create first (FE-78/D8).
  const dir = await mkdtemp(join(tmpdir(), "lanework-codex-"));
  for (const [at, block] of blocks.entries()) {
    if (block.type !== "image") continue;
    const ext = EXT[block.source.media_type] ?? "png";
    const path = join(dir, `image-${at + 1}.${ext}`);
    await writeFile(path, Buffer.from(block.source.data, "base64"), {
      mode: 0o600,
    });
    input.push({ type: "localImage", path });
  }
  return { input, dir };
}

/** What a server request is waiting on, to answer it in Codex's shape. */
type Waiting =
  | { kind: "command" | "file" }
  | { kind: "permissions"; permissions: unknown }
  | { kind: "questions"; ids: Map<string, string> }
  | { kind: "elicitation"; content: Json };

/**
 * An MCP server's elicitation, when it is only a confirmation.
 *
 * A confirmation has no fields, or one yes/no, so Allow/Deny can answer it.
 *
 * @returns null for a real form.
 */
function confirmation(params: Json): { title: string; content: Json } | null {
  const schema = record(params.requestedSchema);
  const properties = record(schema.properties);
  if (
    !["form", "openai/form", "openaiForm"].includes(String(params.mode)) ||
    schema.type !== "object"
  )
    return null;
  const entries = Object.entries(properties);
  if (entries.length > 1) return null;
  let content: Json = {};
  let detail = "";
  if (entries.length === 1) {
    const [key, value] = entries[0] as [string, unknown];
    const field = record(value);
    if (field.type !== "boolean") return null;
    content = { [key]: true };
    detail = [str(field.title) ?? key, str(field.description)]
      .filter(Boolean)
      .join(" — ");
  }
  const server = str(params.serverName) ?? "MCP";
  const message = str(params.message) ?? "Approve request";
  return {
    title: `${server}: ${message}${detail ? ` — ${detail}` : ""}`,
    content,
  };
}

/** A request of ours the app-server has not answered yet. */
interface Pending {
  resolve: (value: Json) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

/** One Codex conversation's `codex app-server`, and the turn it runs. */
export class CodexEngine implements ConversationEngine {
  readonly agent = "codex" as const;
  /** Codex keeps no trust of ours to fall back from: never limited here. */
  readonly untrusted = false;
  child: ChildProcess | null = null;
  busy = false;
  starting = false;
  stopping = false;
  error: string | null = null;
  /** The request Codex waits to send again, while it does (a 429). */
  retry: EngineRetry | null = null;
  /** What waits to be sent. */
  held = new Held();
  /** The held-queue pump (FE-67), shared with the other engines. */
  private queue = new HeldQueue(this);
  /** The permission and question cards shown now, by request id. */
  permissions = new Map<string, PermissionRequest>();
  /** The server request behind each card, to answer it in Codex's shape. */
  waiting = new Map<string, { rpcId: number | string; waiting: Waiting }>();
  /** Items Codex started this turn, by id: a file change's diff. */
  items = new Map<string, Json>();
  stderr = "";
  buffer = "";
  /** The running turn's id, for `turn/interrupt`. */
  turnId: string | null = null;
  /** The settings the running turn was started with. */
  applied: ComposerSettings | null = null;
  /**
   * The folder's trust changed while a turn ran: the app-server restarts
   * before the next one, to load (or drop) the repo's `.codex/` (FE-101).
   */
  stale = false;
  /** Started as a conductor's own conversation. */
  conductor = false;
  /**
   * The conductor's tool policy (FE-179), read at process start: [] for any
   * process but a conductor's own.
   */
  denied: string[] = [];
  /** A run worker (BE-35): its git commands are declined. */
  private workerGit = false;
  /**
   * The project Assistant's ask plan (FE-206), read at process start; null
   * for any process but the Assistant's own.
   */
  asks: AssistantAskPlan | null = null;
  /** The images of the running turn and its steers, removed when it ends. */
  dirs: string[] = [];
  /** The running turn's error said `usageLimitExceeded`. */
  usageLimited = false;
  /** The account's windows as Codex last told them, for a limit's reset. */
  windows: UsageWindowReading[] = [];
  exited: Promise<void> = Promise.resolve();
  /** Resolves with the id once Codex names a new conversation. */
  named: Promise<string>;
  private name: (id: string) => void = () => {};
  private refuse: (error: Error) => void = () => {};
  private next = 0;
  private requests = new Map<number, Pending>();
  /** Resolves once `initialize` is answered and the thread is open. */
  private ready: Promise<void> | null = null;

  constructor(
    readonly project: string,
    /** Null until a new conversation's `thread/start` names it. */
    public conversation: string | null,
    readonly folder: string,
    readonly deps: CodexEngineDeps,
    /**
     * A new conversation only (BE-05): `thread/fork` this earlier thread,
     * its history included, instead of `thread/start` an empty one.
     */
    readonly forkFrom: string | null = null,
  ) {
    this.named = new Promise((resolve, reject) => {
      this.name = resolve;
      this.refuse = reject;
    });
    // Nobody waits on it for a conversation that already has its id.
    this.named.catch(() => {});
    if (conversation) this.name(conversation);
  }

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
    const held = this.held.state();
    if (this.error && !this.busy)
      return { state: "error", message: this.error, ...held };
    if (this.busy && this.starting) return { state: "starting", ...held };
    if (this.busy)
      return this.retry
        ? { state: "running", retry: this.retry, ...held }
        : { state: "running", ...held };
    return { state: "idle", ...held };
  }

  /** Nothing is held here: the rollout is the turn, as soon as it exists. */
  turns(): Turn[] {
    return [];
  }

  /** The last state sent, so an unchanged one is not sent again. */
  told = "";

  emit(event: Json & { type: ConversationEvent["type"] }) {
    if (!this.conversation) return;
    const full = {
      ...event,
      project: this.project,
      conversation: this.conversation,
    } as ConversationEvent;
    this.deps.emit(full);
    // FE-87: orchestration follows its lead and workers through these too.
    safely(() => engineTap().event?.(full, this.folder));
  }

  /** The running turn's last agent message, told when the turn ends. */
  lastText = "";
  /**
   * This turn's tokens so far (FE-177): each `thread/tokenUsage/updated`
   * adds its `last` model call, as the rollout's `token_count`s are summed.
   */
  turnUsage: EngineUsage | null = null;

  /** A lead whose run is active or paused: it runs read-only (FE-136/D1). */
  guarded(): boolean {
    return leadGuarded({
      project: this.project,
      conversation: this.conversation,
      folder: this.folder,
    });
  }

  /** Tell orchestration the files a file-change item writes (FE-87). */
  tellWrites(item: Json): void {
    const tap = engineTap().write;
    if (!tap || item.type !== "fileChange") return;
    const changes = Array.isArray(item.changes) ? (item.changes as Json[]) : [];
    const paths = changes.flatMap((change) =>
      typeof change.path === "string" && change.path
        ? [
            isAbsolute(change.path)
              ? change.path
              : join(this.folder, change.path),
          ]
        : [],
    );
    if (!paths.length) return;
    safely(() =>
      tap({
        project: this.project,
        conversation: this.conversation,
        folder: this.folder,
        tool: "apply_patch",
        paths,
      }),
    );
  }

  emitState() {
    if (!this.conversation) return;
    const engine = this.state();
    const said = JSON.stringify(engine);
    if (said === this.told) return;
    this.told = said;
    this.emit({ type: "state", engine });
  }

  /**
   * Send one message to the app-server.
   *
   * @throws When Codex is not running.
   */
  write(message: Json): void {
    const stdin = this.child?.stdin;
    if (!stdin || stdin.destroyed || !stdin.writable)
      throw new Error("Codex is not running.");
    stdin.write(`${JSON.stringify(message)}\n`);
  }

  /**
   * Call `method` and wait for its result.
   *
   * Rejects when Codex refuses, exits, or does not answer in time.
   */
  request(method: string, params: Json): Promise<Json> {
    const id = ++this.next;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.requests.delete(id);
        reject(new Error(`Codex did not answer ${method}.`));
      }, this.deps.requestTimeoutMs ?? 60_000);
      this.requests.set(id, { resolve, reject, timer });
      try {
        this.write({ id, method, params });
      } catch (error) {
        clearTimeout(timer);
        this.requests.delete(id);
        reject(error as Error);
      }
    });
  }

  /** Start `codex app-server`, introduce ourselves, open the thread. */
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
    // FE-121/D9: a local project's board, while Codex's config is the cloud.
    const localMcp = (await this.deps.localMcp?.(this.project)) ?? null;
    const overrides: string[] = [];
    // FE-87: a lead's control endpoint, a worker's scratch; never the
    // control variables for anyone else.
    const target: EngineTarget = {
      project: this.project,
      conversation: this.conversation,
      folder: this.folder,
      named: () => this.conversation,
      ...(own ? { conductor: own } : {}),
    };
    const env = agentEnv(cli.env, target);
    // FE-155: the conductor tools only on a conductor's process.
    const asConductor = conductor && Boolean(env[SESSIONS_ENV.token]);
    // FE-172: a routine run's process lists its schedule_* tools.
    const asRoutine =
      !asConductor && routine && Boolean(env[SESSIONS_ENV.token]);
    // BE-18: a worker's process asks the board for its lean role.
    const worker = boardWorker(target, asConductor);
    if (localMcp)
      overrides.push(
        ...codexMcpArgs(
          localMcp,
          (await this.deps.codexLanework?.()) ?? false,
          worker,
        ),
      );
    // FE-155: the control tools, for a process holding a control token; a
    // conductor's runs its safe ones without asking.
    const control = controlMcpFor(env);
    // FE-206: the Assistant's policy; its asking control tools are not
    // approved up front.
    this.asks = await assistantAsks(target, "codex", asConductor);
    // BE-21: `asks` is read for the project Assistant's own process alone,
    // so only there does the role list its conductors_* tools.
    const asAssistant = asConductor && this.asks !== null;
    const role = controlRoleOf(asConductor, asRoutine, asAssistant);
    if (role) env[CONTROL_ROLE_ENV] = role;
    // FE-168/D2: an older Codex asks before thread_read as before.
    if (control)
      overrides.push(
        ...codexControlArgs(
          control,
          asConductor,
          !belowMinimumNow("codex"),
          asRoutine,
          this.asks?.controlTools ?? [],
          asAssistant,
        ),
      );
    // FE-158: this build's lwk for the kit, unless its backend is ts.
    const kit = kitMcpFor();
    if (kit) overrides.push(...codexKitArgs(kit));
    // FE-166: the user's servers this process starts without, from stored
    // names only. Codex has no strict switch, so a worker's are every cached
    // non-Lanework server, turned off one by one. Lanework's own are never in
    // the list.
    //
    // NOTE: `connectorPlan` drops a name the config no longer holds, which
    // Codex would refuse (see `codexMcpArgs`).
    const connectors = await connectorPlan(target, "codex", {
      conductor: asConductor,
      inherited,
    });
    if (connectors) overrides.push(...codexConnectorArgs(connectors.deny));
    // BE-18: on the cloud, by header, when the config's `lanework` table is
    // a url with no headers of its own.
    if (
      !localMcp &&
      worker &&
      ((await this.deps.codexWorkerHeaders?.().catch(() => false)) ?? false)
    )
      overrides.push(...codexWorkerArgs());
    // FE-179: Codex has no tool flags; `onServerRequest` declines what the
    // policy denies when Codex asks before a command.
    this.denied = await conductorToolDeny(target, "codex", asConductor);
    // BE-35: the same for a run worker's git commands.
    this.workerGit = workerToolDeny(target).length > 0;
    // BE-01: how to save a conductor, and which board this project is,
    // unless the user's config already gives Codex developer instructions
    // (an override would replace them).
    const board =
      (await this.deps.board?.(this.project).catch(() => null)) ?? null;
    // FE-227/D11: how to save a conductor, on a conductor's (or the
    // Assistant's) own process only.
    const hint = joinHints(
      asConductor ? CREATE_CONDUCTOR_HINT : null,
      board && env[SESSIONS_ENV.token] ? boardHint(board) : null,
      toolPolicyHint(this.denied),
      asRoutine ? null : askToolHint(null),
    );
    if (
      hint &&
      !((await this.deps.codexInstructions?.().catch(() => true)) ?? true)
    )
      overrides.push(...codexHintArgs(hint));
    const child = spawn(cli.file, [...overrides, "app-server"], {
      cwd: this.folder,
      env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.child = child;
    this.buffer = "";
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
      this.child = null;
      this.ready = null;
      // What Codex said last on stderr, else how it ended.
      const said =
        this.stderr
          .trim()
          .split("\n")
          .filter((line) => line.trim() && !/\b(WARN|INFO|DEBUG)\b/.test(line))
          .at(-1)
          ?.slice(0, 300) ||
        `Codex stopped (${signal ?? `exit ${code ?? "?"}`}).`;
      for (const pending of this.requests.values()) {
        clearTimeout(pending.timer);
        pending.reject(new Error(said));
      }
      this.requests.clear();
      this.dropPermissions();
      if (this.busy && !this.stopping) {
        this.error = said;
        this.held.paused = this.held.length > 0;
      }
      if (!this.conversation)
        this.refuse(new Error(this.error ?? "Codex did not start."));
      this.endTurn();
      this.stopping = false;
      // A turn Codex died in wrote no end: recorded as cut off.
      const conversation = this.conversation;
      if (conversation)
        safely(() =>
          this.deps.processEnded?.(
            "codex",
            this.project,
            this.folder,
            conversation,
          ),
        );
      this.emitState();
      done();
    };
    child.once("exit", exit);
    child.once("error", (error) => {
      this.error = error.message;
      exit(null, null);
    });

    await this.request("initialize", {
      clientInfo: { name: "lanework", title: "Lanework", version: "1.0.0" },
      capabilities: { experimentalApi: false, requestAttestation: false },
    });
    this.write({ method: "initialized" });
    const policy = codexPolicy(settings.permission, this.guarded());
    const thread = {
      cwd: this.folder,
      model: settings.model,
      approvalPolicy: policy.approvalPolicy,
      approvalsReviewer: policy.approvalsReviewer,
      sandbox: policy.sandbox,
    };
    if (this.conversation) {
      try {
        await this.request("thread/resume", {
          ...thread,
          threadId: this.conversation,
          excludeTurns: true,
        });
      } catch (error) {
        // NOTE: An app-server that could not open the thread is of no use;
        // ending it lets the next send start clean.
        await this.halt();
        // Another Codex (a terminal outside Lanework, Codex's own app)
        // writes the thread; only Lanework's tabs are found beforehand.
        if (/already has an active writer/.test((error as Error).message))
          throw new Error(
            "Codex is running this conversation somewhere else. Exit it there to continue here.",
          );
        throw error;
      }
      return;
    }
    const started = this.forkFrom
      ? await this.request("thread/fork", {
          ...thread,
          threadId: this.forkFrom,
          excludeTurns: true,
        })
      : await this.request("thread/start", thread);
    const id = record(record(started).thread).id;
    if (!isAgentSessionId(id) || id === this.forkFrom)
      throw new Error("Codex did not name the conversation.");
    this.conversation = id;
    this.name(id);
  }

  /** Take a chunk of stdout and handle every whole line in it. */
  read(chunk: string): void {
    this.buffer += chunk;
    for (;;) {
      const at = this.buffer.indexOf("\n");
      if (at < 0) break;
      const text = this.buffer.slice(0, at);
      this.buffer = this.buffer.slice(at + 1);
      if (!text.trim()) continue;
      let message: Json;
      try {
        message = JSON.parse(text) as Json;
      } catch {
        continue;
      }
      try {
        this.handle(message);
      } catch {
        // One odd line never stops the stream.
      }
    }
    if (this.buffer.length > 64 * 1024 * 1024) this.buffer = "";
  }

  /** One message from the app-server: a response, a request or a notice. */
  handle(message: Json): void {
    const method = typeof message.method === "string" ? message.method : null;
    const id = message.id;
    // A response to one of ours.
    if (!method && typeof id === "number") {
      const pending = this.requests.get(id);
      if (!pending) return;
      this.requests.delete(id);
      clearTimeout(pending.timer);
      if (message.error)
        pending.reject(
          new Error(str(record(message.error).message) ?? "Codex refused."),
        );
      else pending.resolve(record(message.result));
      return;
    }
    if (!method) return;
    const params = record(message.params);
    // NOTE: Codex's own request ids start at 0: test for presence, not truth.
    if (typeof id === "number" || typeof id === "string") {
      this.onServerRequest(id, method, params);
      return;
    }
    if (
      this.conversation &&
      typeof params.threadId === "string" &&
      params.threadId !== this.conversation
    )
      return;
    switch (method) {
      case "turn/started":
        this.turnId = str(record(params.turn).id) ?? this.turnId;
        this.turnUsage = null;
        this.starting = false;
        this.emitState();
        this.pump();
        return;
      case "item/started": {
        this.retried();
        const item = record(params.item);
        if (typeof item.id === "string") this.items.set(item.id, item);
        this.tellWrites(item);
        return;
      }
      case "item/completed": {
        const item = record(params.item);
        if (item.type === "agentMessage" && typeof item.text === "string")
          this.lastText = item.text;
        this.emit({ type: "moved" });
        return;
      }
      case "item/agentMessage/delta":
        this.retried();
        if (typeof params.delta === "string" && params.delta)
          this.emit({ type: "delta", text: params.delta });
        return;
      case "serverRequest/resolved": {
        const rpcId = params.requestId;
        for (const [key, entry] of this.waiting)
          if (entry.rpcId === rpcId) this.settle(key);
        return;
      }
      case "thread/tokenUsage/updated": {
        const last = record(record(params.tokenUsage).last);
        const count = (key: string) =>
          typeof last[key] === "number" ? Math.max(0, last[key] as number) : 0;
        const cached = count("cachedInputTokens");
        const before = this.turnUsage ?? { input: 0, output: 0, cached: 0 };
        this.turnUsage = {
          // NOTE: OpenAI's input counts the cached tokens too.
          input: before.input + Math.max(0, count("inputTokens") - cached),
          output: before.output + count("outputTokens"),
          cached: before.cached + cached,
        };
        return;
      }
      case "account/rateLimits/updated": {
        const windows = codexWindows(params);
        if (windows.length) this.windows = windows;
        return;
      }
      case "error": {
        // The CLI tries again by itself; until then the turn says why it
        // is quiet, or a 429 backing off for minutes reads as a hang.
        if (params.willRetry === true) {
          this.retry = retryOf(record(params.error));
          this.emitState();
          return;
        }
        const error = record(params.error);
        if (usageLimitInfo(error.codexErrorInfo)) this.usageLimited = true;
        this.error = str(error.message)?.slice(0, 300) ?? null;
        return;
      }
      case "turn/completed": {
        this.retry = null;
        const turn = record(params.turn);
        if (usageLimitInfo(record(turn.error).codexErrorInfo))
          this.usageLimited = true;
        // Before `onTurnEnd`, while `stopping` still says a Stop ended it.
        this.tellOutcome(
          turn.status === "failed"
            ? (str(record(turn.error).message) ?? this.error ?? "")
            : null,
          turn.status === "interrupted",
        );
        if (turn.status === "failed" && !this.stopping)
          this.error =
            str(record(turn.error).message)?.slice(0, 300) ??
            this.error ??
            "The turn failed.";
        const failed = turn.status === "failed";
        const text = this.lastText;
        this.lastText = "";
        const usage = this.turnUsage;
        this.turnUsage = null;
        safely(() =>
          engineTap().result?.({
            project: this.project,
            conversation: this.conversation,
            folder: this.folder,
            text,
            error: failed,
            usage,
            costUSD: null,
          }),
        );
        this.onTurnEnd();
        return;
      }
    }
  }

  /**
   * Tell main how the turn ended, for a usage limit (see `usage-limits.ts`).
   * A stopped or interrupted turn is not told.
   *
   * @param failed The failed turn's words, or null when it went through.
   */
  private tellOutcome(failed: string | null, interrupted: boolean): void {
    const limited = this.usageLimited;
    this.usageLimited = false;
    this.retry = null;
    if (this.stopping || interrupted || !this.deps.outcome) return;
    let failure: TurnFailure | null = null;
    if (failed !== null) {
      const maxed = limited ? maxedWindow(this.windows) : null;
      failure = {
        text: failed,
        limited,
        window: maxed ? windowOfMinutes(maxed.windowMinutes) : null,
        resetsAt: maxed?.resetsAt ?? null,
      };
    }
    const outcome: TurnOutcome = {
      agent: "codex",
      project: this.project,
      conversation: this.conversation,
      model: this.applied?.model ?? null,
      failure,
    };
    safely(() => this.deps.outcome?.(outcome));
  }

  /**
   * A question Codex asks before acting: a card, answered later.
   *
   * Full access answers a permissions request or an MCP confirmation itself.
   * A request this cannot show is answered at once, with an empty answer or
   * a refusal.
   */
  onServerRequest(rpcId: number | string, method: string, params: Json): void {
    const key = `codex-${String(rpcId)}`;
    const mode = this.applied?.permission ?? "manual";
    const ask = (
      request: Omit<PermissionRequest, "id">,
      waiting: Waiting,
      subject: PermissionSubject | null = null,
    ) => {
      const permission: PermissionRequest = { id: key, ...request };
      this.waiting.set(key, { rpcId, waiting });
      noteSubject(permission, subject);
      const show = () => {
        this.permissions.set(key, permission);
        this.emit({ type: "permission", request: permission });
      };
      // FE-165: the project's rules first, for a command or a file change.
      const conversation = this.conversation;
      const target = {
        project: this.project,
        conversation,
        folder: this.folder,
      };
      if (!subject || !conversation || !engineMayAnswer(target)) {
        show();
        return;
      }
      const pending = () =>
        this.waiting.get(key)?.rpcId === rpcId && !this.permissions.has(key);
      void autoAllow(
        { ...target, conversation, agent: this.agent },
        subject,
        () => {
          if (!pending()) return false;
          this.reply(rpcId, { decision: "accept" });
          this.waiting.delete(key);
          return true;
        },
      )
        .catch(() => false)
        .then((answered) => {
          if (!answered && pending()) show();
        });
    };
    switch (method) {
      case "item/commandExecution/requestApproval": {
        const command = str(params.command) ?? "";
        // FE-179: a conductor's tool policy declines a denied command and
        // tells it to start a session. NOTE: Advisory only: Codex in
        // full-access mode asks no approval, so the command just runs.
        const rule =
          command && this.denied.length
            ? bashDenyRule(unwrapShell(command), this.denied)
            : null;
        if (rule) {
          this.reply(rpcId, { decision: "decline" });
          this.tellDenied(command, rule);
          return;
        }
        // BE-35: a run worker's git commands. Same advisory limit as above;
        // the git hooks in its env and the audit are the backstops.
        const gitRule =
          command && this.workerGit
            ? workerGitRule(unwrapShell(command))
            : null;
        if (gitRule) {
          this.reply(rpcId, { decision: "decline" });
          this.tellDenied(command, gitRule, GUARD_MESSAGE);
          return;
        }
        ask(
          {
            tool: "exec_command",
            summary: (str(params.reason) ?? command ?? "Run a command").slice(
              0,
              300,
            ),
            input: cut(
              [command, str(params.cwd) ? `in ${params.cwd}` : null]
                .filter(Boolean)
                .join("\n"),
            ),
            suggestMode: null,
            questions: null,
          },
          { kind: "command" },
          // A command run in another folder than the checkout asks.
          // FE-206: an Assistant's `always_ask` command goes to the user,
          // never to the project's rules.
          command &&
            !assistantCommandAsks(this.asks, unwrapShell(command)) &&
            (!str(params.cwd) || isInside(this.folder, str(params.cwd) ?? ""))
            ? { kind: "bash", command: unwrapShell(command) }
            : null,
        );
        return;
      }
      case "item/fileChange/requestApproval": {
        const item =
          typeof params.itemId === "string"
            ? this.items.get(params.itemId)
            : undefined;
        const changes = Array.isArray(item?.changes)
          ? (item.changes as Json[])
          : [];
        const paths = changes.flatMap((change) =>
          typeof change.path === "string" ? [change.path] : [],
        );
        ask(
          {
            tool: "apply_patch",
            summary: (
              str(params.reason) ??
              (paths.length ? `Edit ${paths.join(", ")}` : "Change files")
            ).slice(0, 300),
            input: cut(
              changes
                .map((change) =>
                  [str(change.path), str(change.diff)]
                    .filter(Boolean)
                    .join("\n"),
                )
                .join("\n\n") || inputText(params),
            ),
            suggestMode: null,
            questions: null,
          },
          { kind: "file" },
          paths.length && paths.length === changes.length
            ? { kind: "file", tool: "Edit", paths }
            : null,
        );
        return;
      }
      case "item/permissions/requestApproval": {
        // Full access grants more without asking; the others ask.
        if (mode === "bypassPermissions") {
          this.reply(rpcId, {
            scope: "session",
            permissions: params.permissions ?? {},
          });
          return;
        }
        ask(
          {
            tool: "permissions",
            summary: (str(params.reason) ?? "Codex asks for more access").slice(
              0,
              300,
            ),
            input: inputText(params.permissions),
            suggestMode: null,
            questions: null,
          },
          { kind: "permissions", permissions: params.permissions ?? {} },
        );
        return;
      }
      case "item/tool/requestUserInput": {
        const list = Array.isArray(params.questions)
          ? (params.questions as Json[])
          : [];
        const ids = new Map<string, string>();
        const questions: AskQuestion[] = list.slice(0, 8).map((entry) => {
          const question = (str(entry.question) ?? "").slice(0, 1000);
          if (typeof entry.id === "string") ids.set(question, entry.id);
          return {
            question,
            header: (str(entry.header) ?? "").slice(0, 100),
            options: (Array.isArray(entry.options)
              ? (entry.options as Json[])
              : []
            )
              .slice(0, 12)
              .map((option) => ({
                label: (str(option.label) ?? "").slice(0, 200),
                description: (str(option.description) ?? "").slice(0, 500),
              }))
              .filter((option) => option.label),
            multiSelect: false,
          };
        });
        if (questions.length === 0 || questions.some((q) => !q.question)) {
          this.reply(rpcId, { answers: {} });
          return;
        }
        ask(
          {
            tool: "AskUserQuestion",
            summary: questions[0]?.question ?? "Codex asks",
            input: "",
            suggestMode: null,
            questions,
          },
          { kind: "questions", ids },
        );
        return;
      }
      case "mcpServer/elicitation/request": {
        const confirm = confirmation(params);
        if (!confirm) {
          // A real form or a sign-in page: not something Allow/Deny answers.
          this.reply(rpcId, { action: "cancel", content: null, _meta: null });
          return;
        }
        if (mode === "bypassPermissions") {
          this.reply(rpcId, {
            action: "accept",
            content: confirm.content,
            _meta: null,
          });
          return;
        }
        ask(
          {
            tool: `mcp__${str(params.serverName) ?? "mcp"}`,
            summary: confirm.title.slice(0, 300),
            input: inputText(params.requestedSchema),
            suggestMode: null,
            questions: null,
          },
          { kind: "elicitation", content: confirm.content },
        );
        return;
      }
      default:
        // Refuse plainly: an empty answer would hide what is missing.
        try {
          this.write({
            id: rpcId,
            error: { code: -32601, message: `Unsupported method: ${method}` },
          });
        } catch {
          // Gone already.
        }
    }
  }

  /** Output came: a retry that was waited on went through. */
  private retried(): void {
    if (!this.retry) return;
    this.retry = null;
    this.emitState();
  }

  /** Answer server request `rpcId`; a gone process is left to its exit. */
  reply(rpcId: number | string, result: Json): void {
    try {
      this.write({ id: rpcId, result });
    } catch {
      // The process is gone; its exit tells the page.
    }
  }

  /**
   * Answer card `id` in the shape its request is waiting on.
   *
   * @throws When the request was already answered.
   */
  answer(id: string, answer: PermissionAnswer): void {
    const entry = this.waiting.get(id);
    if (!entry) throw new Error("That request was already answered.");
    const allow = answer.behavior === "allow";
    const { rpcId, waiting } = entry;
    switch (waiting.kind) {
      case "command":
      case "file":
        this.reply(rpcId, { decision: allow ? "accept" : "decline" });
        break;
      case "permissions":
        this.reply(
          rpcId,
          allow
            ? { scope: "turn", permissions: waiting.permissions }
            : { permissions: {} },
        );
        break;
      case "questions": {
        const answers: Json = {};
        if (allow)
          for (const [question, value] of Object.entries(
            answer.answers ?? {},
          )) {
            const qid = waiting.ids.get(question);
            if (qid)
              answers[qid] = {
                answers: value
                  .split(", ")
                  .map((part) => part.trim())
                  .filter(Boolean),
              };
          }
        this.reply(rpcId, { answers });
        break;
      }
      case "elicitation":
        this.reply(rpcId, {
          action: allow ? "accept" : "decline",
          content: allow ? waiting.content : null,
          _meta: null,
        });
        break;
    }
    this.settle(id);
  }

  /**
   * Tell the running turn why its command was declined (FE-179): Codex's
   * decline carries no message, so it goes as a steer. Best effort: a turn
   * that ended first just saw the decline.
   */
  private tellDenied(command: string, rule: string, why?: string): void {
    const turnId = this.turnId;
    if (!turnId || !this.conversation) return;
    const text = why
      ? `The command \`${command.slice(0, 200)}\` was declined (${rule}). ${why}.`
      : `The command \`${command.slice(0, 200)}\` was declined: the conductor's tool policy denies ${rule}. Do not run it yourself; start a session (sessions_start, with a specialist) to do it instead.`;
    void this.request("turn/steer", {
      threadId: this.conversation,
      expectedTurnId: turnId,
      input: [{ type: "text", text, text_elements: [] }],
    }).catch(() => {});
  }

  /** Close the card of a request answered here, or by Codex itself. */
  settle(key: string): void {
    if (!this.permissions.has(key) && !this.waiting.has(key)) return;
    this.permissions.delete(key);
    this.waiting.delete(key);
    this.emit({ type: "permission-done", id: key });
  }

  /** Close every card: the turn or the process they belonged to has ended. */
  dropPermissions(): void {
    for (const key of [...this.permissions.keys()]) this.settle(key);
    this.waiting.clear();
  }

  /** Clear what a turn leaves behind, its image files included. */
  endTurn(): void {
    this.busy = false;
    this.starting = false;
    this.turnId = null;
    // A retry belongs to the turn: a halted one must not show it on the next.
    this.retry = null;
    this.items.clear();
    for (const dir of this.dirs)
      void rm(dir, { recursive: true, force: true }).catch(() => {});
    this.dirs = [];
  }

  /** A turn ended: clear it, and let what is held go. */
  onTurnEnd(): void {
    this.dropPermissions();
    this.endTurn();
    this.stopping = false;
    this.emitState();
    this.pump();
  }

  /** Send `out` (into the running turn, or as a turn), or hold it. */
  async accept(out: Outgoing): Promise<void> {
    await this.queue.accept(out);
  }

  /** Let a paused queue go on. */
  resume(): void {
    this.queue.resume();
  }

  /** Steer a queued message into the running turn immediately. */
  steerQueued(id: string): boolean {
    return this.queue.steer(id);
  }

  /** Start the held queue's drain unless it is already running. */
  pump(): void {
    this.queue.pump();
  }

  /**
   * The turn a steer may go into: one that is up, not starting or stopping,
   * and running on the head's own settings (FE-67).
   */
  steerTarget(out: Outgoing): { threadId: string; turnId: string } | undefined {
    const turnId = this.turnId;
    const threadId = this.conversation;
    if (
      !turnId ||
      !threadId ||
      this.starting ||
      this.stopping ||
      !sameSettings(this.applied, out.settings)
    )
      return undefined;
    return { threadId, turnId };
  }

  /** Write `out` into the turn {@link steerTarget} named. */
  async steer(out: Outgoing, target: { threadId: string; turnId: string }) {
    const { input, dir } = await inputOf(out.content);
    if (dir) this.dirs.push(dir);
    await this.request("turn/steer", {
      threadId: target.threadId,
      expectedTurnId: target.turnId,
      input,
    });
  }

  /** The turn the steer named ended first: it goes as a turn of its own. */
  lostTurn(_out: Outgoing, target: { threadId: string; turnId: string }) {
    return !this.busy || this.turnId !== target.turnId;
  }

  /**
   * Start `out` as the next turn, the app-server first if it is not up.
   *
   * @throws When the settings are off the lists, or Codex fails to start or
   *   refuses the turn.
   */
  async deliver(out: CodexOutgoing): Promise<void> {
    const settings = checked(out.settings);
    if (this.stale) {
      this.stale = false;
      await this.halt();
    }
    this.busy = true;
    this.starting = true;
    this.stopping = false;
    this.error = null;
    this.emitState();
    try {
      if (!this.child) this.ready = null;
      // BE-16: the role is the conversation's, whoever sent the turn; a new
      // one is told it on `out`, as it has no binding yet.
      this.ready ??= this.ownConductor(out).then((own) =>
        this.start(
          settings,
          Boolean(own) || isConductorTurn(out.text),
          out.connectors,
          out.routine === true,
          own,
        ),
      );
      await this.ready;
      const { input, dir } = await inputOf(out.content);
      if (dir) this.dirs.push(dir);
      this.applied = settings;
      const policy = codexPolicy(settings.permission, this.guarded());
      if (this.conversation) this.deps.remember(this.conversation, settings);
      const started = await this.request("turn/start", {
        threadId: this.conversation,
        input,
        model: settings.model,
        effort: settings.effort,
        // "default" is standard speed: off turns the user's own fast off.
        serviceTierForTurn: settings.fast ? "fast" : "default",
        approvalPolicy: policy.approvalPolicy,
        approvalsReviewer: policy.approvalsReviewer,
        sandboxPolicy: policy.sandboxPolicy,
      });
      this.turnId = str(record(started.turn).id) ?? this.turnId;
      this.emitState();
      // Sent while this one was getting ready: it steers it now.
      this.pump();
    } catch (error) {
      this.endTurn();
      this.refuse(error as Error);
      throw error;
    }
  }

  /**
   * The conductor whose own conversation this is: the turn's, else its
   * binding's (BE-16). A new conversation has no binding to read.
   */
  private async ownConductor(out: CodexOutgoing): Promise<string | undefined> {
    if (out.conductor) return out.conductor;
    if (!this.conversation) return undefined;
    const id = await this.deps
      .ownConductor?.(this.project, "codex", this.conversation)
      .catch(() => null);
    return id ?? undefined;
  }

  /** End the process and wait for it. */
  async halt(): Promise<void> {
    const child = this.child;
    if (!child) return;
    this.stopping = true;
    child.stdin?.end();
    child.kill("SIGTERM");
    const killer = setTimeout(() => child.kill("SIGKILL"), 3_000);
    await this.exited;
    clearTimeout(killer);
  }

  /**
   * Stop the running turn with `turn/interrupt`.
   *
   * Ends the process when the interrupt cannot be sent or is refused.
   */
  async stop(): Promise<void> {
    // What waits stays, paused (FE-67/D5): Resume or the next send lets it go.
    if (this.held.length) this.held.paused = true;
    if (!this.busy || !this.child) {
      this.emitState();
      return;
    }
    this.stopping = true;
    try {
      if (!this.turnId || !this.conversation) throw new Error("No turn");
      await this.request("turn/interrupt", {
        threadId: this.conversation,
        turnId: this.turnId,
      });
    } catch {
      await this.halt();
    }
  }
}
