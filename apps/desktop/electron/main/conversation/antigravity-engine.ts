// The composer's engine for an Antigravity conversation (BE-25): one
// `agy acp` per conversation, spoken to over ACP (`../acp/`).
//
// - agy starts on the instance's private profile (`antigravity/profile.ts`):
//   `agy acp --gemini-dir <profile> --app-data-dir antigravity-acp`, its
//   environment built whole. `initialize` advertises no terminal and no file
//   writes (agy would swap its diff edits for whole-file ones), then
//   `authenticate` with the instance's method, eagerly.
// - A new conversation is `session/new`, whose UUID agy names; an earlier one
//   `session/resume` (`session/load` when agy cannot resume). Lanework's
//   board, control and kit servers go in that call's `mcpServers` (D10), and
//   the session waits for the user's own linked servers to load.
// - Each turn is a `session/prompt`, answered when agy ends the turn. Text,
//   tool calls and usage stream as `session/update`; the turn is drawn from
//   them as it runs (`antigravity-protocol.ts` reads the tool calls) and
//   written to Lanework's own log (`antigravity-log.ts`, D20) as it ends.
// - agy asks before acting with `session/request_permission`. It honours
//   only its `default` mode, so the composer's permission is Lanework's to
//   apply: Full access and the auto modes answer here, the project's rules
//   next (FE-165), and the rest show as the chat's cards.
// - A send while a turn runs steers it with another `session/prompt` (agy
//   1.5 hands the turn on to it). Stop refuses every open ask, sends
//   `session/cancel`, and waits for the prompt to answer `cancelled`.
//
// Nothing here imports Electron.
//
// NOTE: Nothing the page typed becomes an argument: agy starts with fixed
// arguments, settings are checked again against the fixed lists, the id is
// a UUID agy named, and images go as data. agy's credentials are never read,
// logged or sent: agy holds them in its profile.
import { realpathSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, extname, isAbsolute, join } from "node:path";
import type { AssistantAskPlan } from "../../../shared/assistant";
import {
  CREATE_CONDUCTOR_HINT,
  SESSIONS_ENV,
} from "../../../shared/conductor-sessions";
import {
  type AskQuestion,
  type AssistantTurn,
  type Attachment,
  agentOfModel,
  antigravityModelName,
  type ComposerSettings,
  type ConversationEvent,
  checkSettings,
  type Effort,
  type EngineState,
  type PermissionAnswer,
  type PermissionRequest,
  type Turn,
  type TurnUsage,
  type UserTurn,
} from "../../../shared/conversation";
import { isAgentSessionId } from "../../../shared/terminal";
import { AcpClient, type AcpHandlers } from "../acp/client";
import { RpcError } from "../acp/json-rpc";
import {
  type ContentBlock as AcpContent,
  type ConfigOption,
  canLoad,
  canResume,
  type InitializeResult,
  type PermissionOption,
  type PermissionOutcome,
  type PermissionRequestParams,
  type PromptResult,
  promptCapabilities,
  type SessionUpdate,
} from "../acp/schema";
import { antigravityMcpPref } from "../agent-setup/prefs";
import {
  AGY_AUTH_METHOD_IDS,
  AGY_DEFAULT_AUTH,
  type AgyAuth,
  type AgyProfile,
  agyAcpArgs,
  agyEnv,
  prepareProfile,
  removeProfileSession,
  waitForProfileMcp,
} from "../antigravity/profile";
import { bashDenyRule, toolPolicyHint } from "../connectors/flags";
import { belowMinimumNow } from "../harness/minimums";
import {
  agentEnv,
  assistantAsks,
  boardWorker,
  conductorToolDeny,
  type EngineTarget,
  type EngineUsage,
  engineTap,
  leadGuarded,
  safely,
} from "../orchestration/engine-tap";
import { autoAllow, engineMayAnswer, noteSubject } from "../permissions/gate";
import { isInside, unwrapShell } from "../permissions/matcher";
import { recordAntigravityTurn } from "../reports/rollup";
import { appendAntigravityTurn, openAntigravityLog } from "./antigravity-log";
import {
  type AntigravityOptionsProbe,
  effortsOf,
  effortWithin,
  modelOption,
  thoughtOption,
} from "./antigravity-models";
import {
  type AgyAskedQuestion,
  type AgyToolState,
  agyAnswerText,
  agyQuestionsOf,
  agySubject,
  agyToolCall,
  askSummary,
  commandOf,
  isAgyQuestion,
  mergeToolCall,
  pathsOf,
  writesOf,
} from "./antigravity-protocol";
import { assistantCommandAsks } from "./assistant-gate";
import type { ClaudeCli } from "./claude-cli";
import type { ConversationEngine } from "./conversation-engine";
import {
  acpControlAllowed,
  acpMcpServers,
  boardHint,
  CONTROL_ROLE_ENV,
  CONTROL_SERVER,
  controlMcpFor,
  controlRoleOf,
  isConductorTurn,
  joinHints,
  KIT_SERVER,
  kitMcpFor,
} from "./mcp-args";
import type { ContentBlock } from "./outgoing";
import { Held, type Outgoing, sameSettings } from "./queue";
import { cut, inputText } from "./transcript";
import type { TurnFailure, TurnOutcome } from "./usage-limits";

/** What an {@link AntigravityEngine} needs from main; `spawn` is a seam. */
export interface AntigravityEngineDeps {
  /**
   * agy's binary and the login shell's environment.
   *
   * @throws When agy is not installed.
   */
  cli: () => Promise<ClaudeCli>;
  /** The harness instance the next process runs on. */
  instance: () => string;
  /**
   * How instance `id` signs in; absent, a Google account. The key, when
   * there is one, only ever goes into agy's environment.
   */
  auth?: (id: string) => Promise<AgyAuth>;
  emit: (event: ConversationEvent) => void;
  remember: (conversation: string, settings: ComposerSettings) => void;
  spawn?: ConstructorParameters<typeof AcpClient>[0]["spawn"];
  /** See `EngineDeps.localMcp` (FE-121/D9). */
  localMcp?: (project: string) => Promise<string | null>;
  /** See `EngineDeps.board`. */
  board?: (project: string) => Promise<{ id: string; name: string } | null>;
  /** See `EngineDeps.outcome`. */
  outcome?: (outcome: TurnOutcome) => void;
  /** See `EngineDeps.ownConductor` (BE-16). */
  ownConductor?: (
    project: string,
    agent: "antigravity",
    conversation: string,
  ) => Promise<string | null>;
  /** Told each session's config options: the model list is in them. */
  models?: (options: ConfigOption[]) => void;
  /** How long Stop waits for agy to end the turn before ending agy. */
  stopTimeoutMs?: number;
  /** The log's app home: a test seam. */
  home?: string;
}

/** What Lanework tells agy it is. */
const CLIENT_INFO = { name: "lanework", title: "Lanework", version: "1.0.0" };

/** What Lanework serves agy: no terminal, no file writes, no file reads. */
const CLIENT_CAPABILITIES = {
  fs: { readTextFile: false, writeTextFile: false },
  terminal: false,
};

/** agy's error when it has no sign-in and no display to start one. */
const NO_BROWSER = /^No browser is available here/;

/** Lanework's own MCP servers, for reading agy's tool titles. */
const OWN_SERVERS = ["lanework", CONTROL_SERVER, KIT_SERVER];

/**
 * Where agy compacts its context (BE-30): agy's own setting, read at start.
 * `200K` is PD-12's conductor window, the one a conductor's Claude process
 * keeps; left unset, agy uses the server's default, which on a 1M window is
 * so high that a chat reached 612k without compacting once.
 */
const COMPACT_OVERRIDE_ENV = "AGY_CLI_AUTO_COMPACT_OVERRIDE";
const CONDUCTOR_COMPACT_WINDOW = "200K";

/** The words for a sign-in agy refused. */
const SIGN_IN =
  "Antigravity is not signed in. Sign in under Settings → Agents, then send again.";

/** An agy process, introduced and signed in. */
interface Launched {
  client: AcpClient;
  init: InitializeResult;
  profile: AgyProfile;
  spawnedAt: number;
}

/**
 * Start `agy acp` in `folder` on `instance`'s profile, introduce Lanework
 * and sign in.
 *
 * @throws When agy is too old, will not start, or is not signed in.
 */
async function launchAgy(options: {
  cli: ClaudeCli;
  env: Record<string, string>;
  folder: string;
  instance: string;
  auth: AgyAuth;
  spawn?: AntigravityEngineDeps["spawn"];
  handlers: AcpHandlers;
}): Promise<Launched> {
  if (belowMinimumNow("antigravity"))
    throw new Error(
      "This Antigravity (agy) is older than 1.5.1, the first that serves Lanework. Update it in Settings → Agents.",
    );
  const profile = await prepareProfile({
    instanceId: options.instance,
    auth: options.auth,
  });
  const spawnedAt = Date.now();
  const client = new AcpClient(
    {
      command: options.cli.file,
      args: agyAcpArgs(profile),
      cwd: options.folder,
      env: agyEnv(profile, options.env, options.auth),
      ...(options.spawn ? { spawn: options.spawn } : {}),
    },
    options.handlers,
  );
  try {
    // NOTE: Lanework speaks ACP v1 whatever `protocolVersion` agy reports:
    // it reports 2 with the v1 reply shape.
    const init = await client.initialize(CLIENT_INFO, CLIENT_CAPABILITIES);
    try {
      // The configured method, even one `initialize` does not list: agy
      // takes the API-key and Agent Platform ones unlisted.
      await client.authenticate(AGY_AUTH_METHOD_IDS[options.auth.method]);
    } catch (error) {
      if (
        error instanceof RpcError &&
        (error.code === -32000 || NO_BROWSER.test(error.message))
      )
        throw new Error(SIGN_IN);
      throw error;
    }
    return { client, init, profile, spawnedAt };
  } catch (error) {
    await client.close().catch(() => {});
    throw error;
  }
}

/** Whether agy takes a system prompt addition on `session/new`. */
function appendsSystemPrompt(init: InitializeResult): boolean {
  const ext = (init.agentCapabilities._meta ?? {}) as Record<string, unknown>;
  const own = (ext.antigravity ?? {}) as Record<string, unknown>;
  const prompt = (own.systemPrompt ?? {}) as Record<string, unknown>;
  return prompt.append === true;
}

/**
 * Open a throwaway session in a temporary folder and read its config
 * options: the model list. The session's files are removed after.
 *
 * @throws When agy is missing, too old, signed out, or fails.
 */
export async function probeAntigravityOptions(deps: {
  cli: () => Promise<ClaudeCli>;
  instance: string;
  auth?: AgyAuth;
  spawn?: AntigravityEngineDeps["spawn"];
}): Promise<AntigravityOptionsProbe> {
  const cli = await deps.cli();
  const folder = await mkdtemp(join(tmpdir(), "lanework-agy-"));
  let launched: Launched | null = null;
  let sessionId: string | null = null;
  try {
    launched = await launchAgy({
      cli,
      env: cli.env,
      folder,
      instance: deps.instance,
      auth: deps.auth ?? AGY_DEFAULT_AUTH,
      spawn: deps.spawn,
      handlers: {},
    });
    const setup = await launched.client.newSession({
      cwd: folder,
      mcpServers: [],
    });
    sessionId = setup.sessionId;
    const effortsByModel: Record<string, Effort[]> = {};
    const modelOpt = modelOption(setup.configOptions);
    const initialEfforts = effortsOf(setup.configOptions);
    if (modelOpt?.currentValue && initialEfforts.length)
      effortsByModel[modelOpt.currentValue] = initialEfforts;
    // Probe each model's `thought_level` in the same throwaway session (no
    // prompt sent) so models with `xhigh` (Neon/Hydrogen) are known right away.
    if (modelOpt && thoughtOption(setup.configOptions)) {
      for (const entry of modelOpt.values) {
        if (entry.value === modelOpt.currentValue) continue;
        try {
          const switched = await launched.client.setConfigOption(
            sessionId,
            modelOpt.id,
            entry.value,
          );
          const levels = effortsOf(switched.configOptions);
          if (levels.length) effortsByModel[entry.value] = levels;
        } catch {
          // One model failing to switch does not spoil the list.
        }
      }
    }
    return { options: setup.configOptions, effortsByModel };
  } finally {
    await launched?.client.close().catch(() => {});
    if (launched && sessionId)
      await removeProfileSession(launched.profile, sessionId).catch(() => {});
    await rm(folder, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * `settings`, checked: an Antigravity model and the fixed lists.
 *
 * @throws When anything is off the lists, or the model is not agy's.
 */
function checked(value: ComposerSettings): ComposerSettings {
  const settings = checkSettings(value);
  if (!settings || agentOfModel(settings.model) !== "antigravity")
    throw new Error("Unknown settings");
  return settings;
}

/** `content` as an ACP prompt: its text, and its images when agy takes them. */
function promptOf(
  content: readonly ContentBlock[],
  images: boolean,
): AcpContent[] {
  const out: AcpContent[] = [];
  const text = textOf(content);
  if (text) out.push({ type: "text", text });
  if (images)
    for (const block of content)
      if (block.type === "image")
        out.push({
          type: "image",
          data: block.source.data,
          mimeType: block.source.media_type,
        });
  if (!out.length) out.push({ type: "text", text: " " });
  return out;
}

/** The media type of each image extension an attachment may have. */
const IMAGE_BY_EXT: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
};

/** The text blocks of `content`, joined as {@link promptOf} sends them. */
function textOf(content: readonly ContentBlock[]): string {
  return content
    .flatMap((block) => (block.type === "text" ? [block.text] : []))
    .join("\n\n");
}

/**
 * The images a user turn carries, as metadata only (never base64, which the
 * log would keep): the composer's attachments that became image blocks, in
 * order, with each block's size; an image block no attachment names is
 * `Image #n`. A file that is not an image goes as an `@path` mention in the
 * text, which the chat draws already.
 */
function attachmentsOf(out: Outgoing): Attachment[] {
  const sizes = out.content.flatMap((block) =>
    block.type === "image"
      ? [
          {
            mediaType: block.source.media_type,
            size: Math.floor((block.source.data.length * 3) / 4),
          },
        ]
      : [],
  );
  const files: Attachment[] = [];
  for (const attachment of out.attachments) {
    const type =
      attachment.kind === "path"
        ? IMAGE_BY_EXT[extname(attachment.path).toLowerCase()]
        : attachment.mediaType;
    if (!type) continue;
    const named: Attachment =
      attachment.kind === "data"
        ? { name: attachment.name, mediaType: type, path: null }
        : {
            name: basename(attachment.path),
            mediaType: type,
            path: attachment.path,
          };
    const block = sizes[files.length];
    files.push({
      ...named,
      mediaType: block?.mediaType ?? named.mediaType,
      ...(block ? { size: block.size } : {}),
    });
  }
  for (const block of sizes.slice(files.length))
    files.push({
      name: `Image #${files.length + 1}`,
      mediaType: block.mediaType,
      path: null,
      size: block.size,
    });
  return files;
}

/** One piece of the running assistant turn, in the order it came. */
type Part = { type: "text"; text: string } | { type: "tool"; id: string };

/** One assistant turn of the running work, as its updates draw it. */
interface Answering {
  turn: AssistantTurn;
  parts: Part[];
  firstAt: number;
}

/** A permission request waiting on the chat's answer. */
interface Waiting {
  resolve: (outcome: PermissionOutcome) => void;
  options: PermissionOption[];
  /** A question's answers' options, by their label. */
  labels: Map<string, string> | null;
  question: string | null;
  /** BE-29: agy's own `ask_question`; answered by the next prompt. */
  agy?: { call: string; questions: AgyAskedQuestion[] };
}

/** The option of `kinds`' first kind that agy offered, or null. */
function optionOf(
  options: readonly PermissionOption[],
  ...kinds: string[]
): PermissionOption | null {
  for (const kind of kinds) {
    const found = options.find((option) => option.kind === kind);
    if (found) return found;
  }
  return null;
}

/** `path` with its symlinks resolved, or as given when it does not exist. */
function realOf(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

const selected = (option: PermissionOption | null): PermissionOutcome =>
  option
    ? { outcome: "selected", optionId: option.optionId }
    : { outcome: "cancelled" };

/** Whether agy's words for a failure name a usage limit or a 429. */
const THROTTLED = /\b429\b|RESOURCE_EXHAUSTED|quota|rate.?limit/i;

/**
 * agy reports an exhausted account as an ordinary assistant message that
 * ends the turn cleanly ("⚠ Individual quota reached. ... Resets in
 * 3h28m26s."), not as an error: read it as one.
 */
const QUOTA_NOTICE = /^\s*⚠?\s*Individual quota reached\b/i;

/** One Antigravity conversation's `agy acp`, and the turn it runs. */
export class AntigravityEngine implements ConversationEngine {
  readonly agent = "antigravity" as const;
  /** agy keeps no folder trust of Lanework's: never limited, never stale. */
  readonly untrusted = false;
  stale = false;
  busy = false;
  /** Sent, and agy has not taken the prompt yet. */
  starting = false;
  stopping = false;
  error: string | null = null;
  held = new Held();
  permissions = new Map<string, PermissionRequest>();
  /** Started as a conductor's own conversation. */
  conductor = false;
  /** Resolves with the id once agy names a new conversation. */
  readonly named: Promise<string>;
  /** The last state sent, so an unchanged one is not sent again. */
  told = "";
  private name: (id: string) => void = () => {};
  private refuse: (error: Error) => void = () => {};
  private client: AcpClient | null = null;
  private init: InitializeResult | null = null;
  /** The instance's profile agy runs on, once it started. */
  private profile: AgyProfile | null = null;
  /** Resolves once agy runs and the session is open. */
  private ready: Promise<void> | null = null;
  /** The session's config options as agy last told them. */
  private options: ConfigOption[] = [];
  /** The settings the running turn was started with. */
  private applied: ComposerSettings | null = null;
  /** Whether `drain` is running: one at a time, so the order holds. */
  private pumping = false;
  /** The turn is being closed: nothing steers into it any more. */
  private ending = false;
  private waiting = new Map<string, Waiting>();
  /** `ask_question` calls whose card was shown: never shown twice. */
  private askedCalls = new Set<string>();
  /** agy replays a loaded session as updates: none of it is a new turn. */
  private replaying = false;
  /** The running work's turns, as its updates draw them. */
  private live: Turn[] = [];
  /** The assistant turn new parts go to; null after a prompt. */
  private current: Answering | null = null;
  /** The running work's tool calls, by id. */
  private tools = new Map<string, AgyToolState>();
  /** Tool calls whose writes orchestration was told (FE-87). */
  private toldWrites = new Set<string>();
  /** Prompts of the running work agy has not answered. */
  private prompts = 0;
  /** Bumped at each turn's start and end: a late answer is not this turn's. */
  private turnGen = 0;
  /** The running work's tokens, summed across its prompts (FE-177). */
  private turnUsage: EngineUsage | null = null;
  /** The newest `usage_update` of the running turn: the window's fill. */
  private turnContext: { tokens: number; window: number | null } | null = null;
  /** The running turn's last text, told when it ends. */
  private lastText = "";
  /** The running turn's failure words, when agy refused it. */
  private failure: string | null = null;
  /** The log's writes, in order: a read waits for them. */
  private logged: Promise<void> = Promise.resolve();
  /** Lets go of a Stop agy does not answer. */
  private stopTimer: NodeJS.Timeout | null = null;
  /** The conductor's tool policy (FE-179); [] for any other process. */
  private denied: string[] = [];
  /** The project Assistant's ask plan (FE-206); null for any other. */
  private asks: AssistantAskPlan | null = null;
  /** The control tools this process runs without asking, by MCP name. */
  private controlAllowed: string[] = [];

  constructor(
    readonly project: string,
    /** Null until a new conversation's `session/new` names it. */
    public conversation: string | null,
    readonly folder: string,
    readonly deps: AntigravityEngineDeps,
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
    return this.client?.pid ?? null;
  }

  alive(): boolean {
    return this.client?.alive() ?? false;
  }

  state(): EngineState {
    const held = this.held.state();
    if (this.error && !this.busy)
      return { state: "error", message: this.error, ...held };
    if (this.busy && this.starting) return { state: "starting", ...held };
    if (this.busy) return { state: "running", ...held };
    return { state: "idle", ...held };
  }

  /**
   * The running work as its updates drew it: the log has its user turns
   * already, and its assistant turns only once they end.
   */
  turns(): Turn[] {
    if (!this.busy) return [];
    return this.live.map((turn) =>
      turn.role === "assistant" ? { ...turn, blocks: [...turn.blocks] } : turn,
    );
  }

  emit(event: Record<string, unknown> & { type: ConversationEvent["type"] }) {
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

  emitState() {
    if (!this.conversation) return;
    const engine = this.state();
    const said = JSON.stringify(engine);
    if (said === this.told) return;
    this.told = said;
    this.emit({ type: "state", engine });
  }

  /** Where this conversation runs, for orchestration and the rules. */
  private target(): EngineTarget {
    return {
      project: this.project,
      conversation: this.conversation,
      folder: this.folder,
      named: () => this.conversation,
    };
  }

  /** A lead whose run is active or paused: its edits always ask (FE-136/D1). */
  private guarded(): boolean {
    return leadGuarded(this.target());
  }

  // ── The process and the session ──

  /** Start agy, sign in, and open the session with Lanework's servers. */
  private async start(conductor: boolean, routine: boolean, own?: string) {
    const cli = await this.deps.cli();
    const instance = this.deps.instance();
    const auth = (await this.deps.auth?.(instance)) ?? AGY_DEFAULT_AUTH;
    this.conductor = conductor;
    const target: EngineTarget = {
      ...this.target(),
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
    // FE-121/D9: a local project's board.
    const localMcp = (await this.deps.localMcp?.(this.project)) ?? null;
    const control = controlMcpFor(env);
    // FE-206: the Assistant's policy.
    this.asks = await assistantAsks(target, "antigravity", asConductor);
    const asAssistant = asConductor && this.asks !== null;
    const role = controlRoleOf(asConductor, asRoutine, asAssistant);
    if (role) env[CONTROL_ROLE_ENV] = role;
    // BE-30: an agy conductor, the Assistant's own chat included, compacts at
    // the same 200k a Claude one does; a session, a worker or a routine keeps
    // agy's own default (PD-12). The user's own value, even empty, wins.
    if (asConductor && !Object.hasOwn(env, COMPACT_OVERRIDE_ENV))
      env[COMPACT_OVERRIDE_ENV] = CONDUCTOR_COMPACT_WINDOW;
    this.controlAllowed = control
      ? acpControlAllowed(
          asConductor,
          asRoutine,
          asAssistant,
          this.asks?.controlTools ?? [],
        )
      : [];
    // FE-179: agy has no tool flags; `onPermission` refuses what the
    // policy denies when agy asks before a command.
    this.denied = await conductorToolDeny(target, "antigravity", asConductor);
    // The Settings switches (Antigravity › Lanework): agy has no config
    // entry, so what it is not handed it never sees.
    const wanted = await antigravityMcpPref();
    const mcpServers = acpMcpServers({
      shim: wanted.board ? localMcp : null,
      worker,
      control,
      env,
      kit: wanted.kit ? kitMcpFor() : null,
    });
    const board =
      (await this.deps.board?.(this.project).catch(() => null)) ?? null;
    const hint = joinHints(
      asConductor ? CREATE_CONDUCTOR_HINT : null,
      board && env[SESSIONS_ENV.token] ? boardHint(board) : null,
      toolPolicyHint(this.denied),
    );
    // An agy that ends while it starts fails the start instead: its exit
    // is only this engine's once it has started.
    let started: AcpClient | null = null;
    const launched = await launchAgy({
      cli,
      env,
      folder: this.folder,
      instance,
      auth,
      spawn: this.deps.spawn,
      handlers: {
        update: (session, update) => this.onUpdate(session, update),
        permission: (request, id) => this.onPermission(request, id),
        exit: (why) => {
          if (started) this.onExit(started, why);
        },
      },
    });
    started = launched.client;
    const { client, init } = launched;
    this.profile = launched.profile;
    this.client = client;
    this.init = init;
    const meta =
      hint && appendsSystemPrompt(init)
        ? { antigravity: { systemPrompt: { append: hint } } }
        : undefined;
    try {
      if (this.conversation) {
        const replay = !canResume(init);
        if (replay && !canLoad(init))
          throw new Error("This Antigravity cannot resume a conversation.");
        this.replaying = replay;
        const setup = await client
          .openSession({
            sessionId: this.conversation,
            cwd: this.folder,
            mcpServers,
            replay,
            ...(meta ? { meta } : {}),
          })
          .finally(() => {
            this.replaying = false;
          });
        this.takeOptions(setup.configOptions);
      } else {
        const setup = await client.newSession({
          cwd: this.folder,
          mcpServers,
          ...(meta ? { meta } : {}),
        });
        if (!isAgentSessionId(setup.sessionId))
          throw new Error("Antigravity did not name the conversation.");
        // The log first: the chat reads it as soon as the id is out.
        await openAntigravityLog(
          setup.sessionId,
          this.folder,
          this.project,
          this.deps.home,
        );
        this.conversation = setup.sessionId;
        this.takeOptions(setup.configOptions);
        this.name(setup.sessionId);
      }
      // The user's own servers load after the session starts.
      await waitForProfileMcp(launched.profile, launched.spawnedAt);
    } catch (error) {
      await this.halt();
      throw error;
    }
  }

  /** Keep the session's options, and tell main the model list in them. */
  private takeOptions(options: ConfigOption[]): void {
    if (!options.length) return;
    this.options = options;
    safely(() => this.deps.models?.(options));
  }

  /** Put the session on `settings`' model, unless it is on it. */
  private async applyModel(settings: ComposerSettings): Promise<void> {
    const client = this.client;
    const session = this.conversation;
    if (!client || !session) return;
    const option = modelOption(this.options);
    const want = antigravityModelName(settings.model);
    if (option?.currentValue === want) return;
    const setup = await client.setConfigOption(
      session,
      option?.id ?? "model",
      want,
    );
    if (setup.configOptions.length) this.takeOptions(setup.configOptions);
    else if (option) option.currentValue = want;
  }

  /** Put the session on `settings`' thinking level, when agy offers it. */
  private async applyEffort(settings: ComposerSettings): Promise<void> {
    const client = this.client;
    const session = this.conversation;
    if (!client || !session) return;
    const option = thoughtOption(this.options);
    if (!option) return;
    const levels = effortsOf(this.options);
    if (!levels.length) return;
    const want = effortWithin(levels, settings.effort);
    if (option.currentValue === want) return;
    const setup = await client.setConfigOption(session, option.id, want);
    if (setup.configOptions.length) this.takeOptions(setup.configOptions);
    else option.currentValue = want;
  }

  /** The process ended: whatever it ran is over. */
  private onExit(client: AcpClient, why: string): void {
    if (this.client !== client) return;
    this.client = null;
    this.init = null;
    this.ready = null;
    this.refuseAll();
    if (this.busy && !this.stopping) {
      this.error = why;
      this.held.paused = this.held.length > 0;
    }
    if (!this.conversation)
      this.refuse(new Error(this.error ?? "Antigravity did not start."));
    if (this.busy) void this.finish(true, true);
    else {
      this.stopping = false;
      this.emitState();
    }
  }

  // ── Updates ──

  private onUpdate(session: string, update: SessionUpdate): void {
    if (session !== this.conversation || this.replaying) return;
    // BE-29: an `ask_question` that ended (answered elsewhere, or failed by a
    // cancel) closes its card, running turn or not.
    if (
      update.kind === "tool_call_update" &&
      (update.call.status === "completed" || update.call.status === "failed")
    )
      this.closeAgyAsk(update.call.toolCallId);
    if (!this.busy) return;
    switch (update.kind) {
      case "usage_update":
        // `used` is the context in use, `size` the model's window (ACP).
        if (update.used !== null)
          this.turnContext = { tokens: update.used, window: update.size };
        return;
      case "agent_message_chunk": {
        if (!update.text) return;
        const turn = this.answering();
        const last = turn.parts.at(-1);
        if (last?.type === "text") {
          last.text += update.text;
          // The page joins it to the turn's last text.
          this.emit({ type: "delta", text: update.text });
          this.draw(turn, false);
        } else {
          turn.parts.push({ type: "text", text: update.text });
          this.draw(turn);
        }
        this.began();
        return;
      }
      case "tool_call":
      case "tool_call_update": {
        const before = this.tools.get(update.call.toolCallId);
        const call = mergeToolCall(before, update.call);
        this.tools.set(call.toolCallId, call);
        const turn = this.answering();
        if (
          !turn.parts.some(
            (part) => part.type === "tool" && part.id === call.toolCallId,
          )
        )
          turn.parts.push({ type: "tool", id: call.toolCallId });
        this.tellWrites(call);
        this.draw(turn);
        this.askAgy(call);
        this.began();
        return;
      }
      case "config_option_update":
        this.takeOptions(update.configOptions);
        return;
      default:
        // Thoughts, plans, modes and kinds Lanework does not
        // read change nothing drawn.
        return;
    }
  }

  /** agy took the prompt: the turn runs. */
  private began(): void {
    if (!this.busy || !this.starting) return;
    this.starting = false;
    this.emitState();
    this.pump();
  }

  /** The assistant turn new parts go to, made when there is none. */
  private answering(): Answering {
    if (this.current) return this.current;
    const now = Date.now();
    const turn: Answering = {
      turn: {
        role: "assistant",
        id: `agy-${now.toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
        blocks: [],
        model: this.applied?.model ?? null,
        usage: null,
        at: new Date(now).toISOString(),
        endedAt: null,
        open: true,
      },
      parts: [],
      firstAt: now,
    };
    this.live.push(turn.turn);
    this.current = turn;
    return turn;
  }

  /** Draw `turn` from its parts; send it to the page unless `send` is false. */
  private draw(turn: Answering, send = true): void {
    const blocks: AssistantTurn["blocks"] = [];
    for (const part of turn.parts) {
      if (part.type === "text") {
        if (part.text) blocks.push({ type: "text", text: part.text });
        continue;
      }
      const state = this.tools.get(part.id);
      if (!state) continue;
      const call = agyToolCall(state, this.folder, OWN_SERVERS);
      const last = blocks.at(-1);
      if (last?.type === "tools") last.calls.push(call);
      else blocks.push({ type: "tools", calls: [call] });
    }
    turn.turn.blocks = blocks;
    turn.turn.endedAt = new Date().toISOString();
    if (!send || !blocks.length) return;
    this.emit({
      type: "turn",
      turn: { ...turn.turn, blocks: [...turn.turn.blocks] },
    });
  }

  /** Tell orchestration the files an edit writes (FE-87), once per call. */
  private tellWrites(call: AgyToolState): void {
    const tap = engineTap().write;
    if (!tap || this.toldWrites.has(call.toolCallId)) return;
    const paths = writesOf(call, this.folder);
    if (!paths.length) return;
    this.toldWrites.add(call.toolCallId);
    safely(() =>
      tap({
        project: this.project,
        conversation: this.conversation,
        folder: this.folder,
        tool: "Edit",
        paths,
      }),
    );
  }

  // ── Permissions ──

  /**
   * agy asks before acting: answered here when the composer's permission
   * or the project's rules allow it, else a card the chat answers.
   */
  private onPermission(
    request: PermissionRequestParams,
    rpcId: number | string,
  ): Promise<PermissionOutcome> {
    const cancelled: PermissionOutcome = { outcome: "cancelled" };
    if (request.sessionId !== this.conversation || !this.busy || this.stopping)
      return Promise.resolve(cancelled);
    const call = mergeToolCall(
      this.tools.get(request.toolCall.toolCallId),
      request.toolCall,
    );
    const options = request.options;
    const allow = optionOf(options, "allow_once", "allow_always");
    const reject = optionOf(options, "reject_once", "reject_always");
    const key = `agy-${String(rpcId)}`;
    // agy's own questions: options are answers.
    if (isAgyQuestion(call)) return this.ask(key, call, options, true);
    const mode = this.applied?.permission ?? "manual";
    const command = commandOf(call);
    // FE-179: a conductor's tool policy refuses a denied command.
    if (
      command &&
      this.denied.length &&
      bashDenyRule(unwrapShell(command), this.denied)
    )
      return Promise.resolve(selected(reject));
    // agy reads each MCP tool's description from the instance's own profile
    // before calling it (`<profile>/antigravity-acp/mcp/<server>/<tool>.json`,
    // named in the call's title): a read of such a file never asks.
    // NOTE: only that folder's `.json` files. The rest of the profile can hold
    // the instance's sign-in token, and a read of it asks like any other.
    if (call.kind === "read" && !command && this.profile) {
      const named = pathsOf(call, this.folder);
      const title = call.title?.trim() ?? "";
      const paths = named.length ? named : isAbsolute(title) ? [title] : [];
      // NOTE: agy names the file relative to its cwd, so a profile under a
      // symlinked folder (macOS /tmp is /private/tmp) is compared resolved.
      const tools = realOf(join(this.profile.appDataDir, "mcp"));
      if (
        paths.length &&
        paths.every(
          (path) => isInside(tools, realOf(path)) && path.endsWith(".json"),
        )
      )
        return Promise.resolve(selected(allow));
    }
    const subject = agySubject(call, this.folder, OWN_SERVERS);
    const edit =
      call.kind === "edit" || call.kind === "delete" || call.kind === "move";
    const inside = pathsOf(call, this.folder).every((path) =>
      isInside(this.folder, path),
    );
    const guarded = this.guarded();
    // Lanework's control tools this process may run unasked.
    if (subject?.kind === "mcp" && this.controlAllowed.includes(subject.tool))
      return Promise.resolve(selected(allow));
    if (!(guarded && edit)) {
      if (mode === "bypassPermissions") return Promise.resolve(selected(allow));
      // Reading in the checkout never asks, as Claude's default mode.
      if (
        (call.kind === "read" || call.kind === "search") &&
        inside &&
        !command
      )
        return Promise.resolve(selected(allow));
      if ((mode === "acceptEdits" || mode === "auto") && edit && inside)
        return Promise.resolve(selected(allow));
      // Lanework's own board and kit, in the auto modes.
      if (
        (mode === "acceptEdits" || mode === "auto") &&
        subject?.kind === "mcp" &&
        /^mcp__(lanework|lanework-kit)__/.test(subject.tool)
      )
        return Promise.resolve(selected(allow));
    }
    // FE-206: an Assistant's `always_ask` command goes to the user, never
    // to the project's rules; a lead's guarded edit too.
    const rulesMay =
      !(guarded && edit) &&
      !(command && assistantCommandAsks(this.asks, unwrapShell(command)));
    return this.ask(key, call, options, false, rulesMay ? subject : null);
  }

  /**
   * BE-29: agy's `ask_question` call as a card. agy sends no permission
   * request for it and ends the turn with the call still open, so the card
   * outlives the turn; its answer is the next prompt (see {@link answer}).
   */
  private askAgy(call: AgyToolState): void {
    const questions = agyQuestionsOf(call);
    if (
      !questions ||
      call.status === "completed" ||
      call.status === "failed" ||
      this.askedCalls.has(call.toolCallId)
    )
      return;
    this.askedCalls.add(call.toolCallId);
    const key = `agy-q-${call.toolCallId}`;
    const shown = questions.slice(0, 8);
    const permission: PermissionRequest = {
      id: key,
      tool: "AskUserQuestion",
      summary: shown[0]?.question.slice(0, 300) ?? "Choose an option.",
      input: "",
      suggestMode: null,
      questions: shown.map((asked) => ({
        question: asked.question.slice(0, 1000),
        header: "",
        options: asked.options
          .slice(0, 12)
          .map((label) => ({ label: label.slice(0, 200), description: "" })),
        multiSelect: asked.multiSelect,
      })),
    };
    this.waiting.set(key, {
      resolve: () => {},
      options: [],
      labels: null,
      question: null,
      agy: { call: call.toolCallId, questions: shown },
    });
    this.permissions.set(key, permission);
    this.emit({ type: "permission", request: permission });
  }

  /** Close the card of `call`, when it has one. */
  private closeAgyAsk(call: string): void {
    for (const [key, entry] of this.waiting)
      if (entry.agy?.call === call) this.settle(key);
  }

  /** Show a card for `call`, the project's rules asked first; wait for it. */
  private ask(
    key: string,
    call: AgyToolState,
    options: PermissionOption[],
    question: boolean,
    subject: ReturnType<typeof agySubject> = null,
  ): Promise<PermissionOutcome> {
    return new Promise((resolve) => {
      let permission: PermissionRequest;
      let labels: Map<string, string> | null = null;
      let asked: string | null = null;
      if (question) {
        labels = new Map();
        const text =
          (call.title ?? "").trim().slice(0, 1000) || "Choose an option.";
        asked = text;
        const choices: AskQuestion["options"] = [];
        for (const option of options.slice(0, 12)) {
          const label = option.name.trim().slice(0, 200) || option.optionId;
          if (labels.has(label)) continue;
          labels.set(label, option.optionId);
          choices.push({ label, description: "" });
        }
        permission = {
          id: key,
          tool: "AskUserQuestion",
          summary: text.slice(0, 300),
          input: "",
          suggestMode: null,
          questions: [
            {
              question: text,
              header: "",
              options: choices,
              multiSelect: false,
            },
          ],
        };
      } else
        permission = {
          id: key,
          tool: agyToolCall(call, this.folder, OWN_SERVERS).tool,
          summary: askSummary(call, this.folder),
          input: cut(inputText(call.rawInput ?? { title: call.title ?? "" })),
          suggestMode: null,
          questions: null,
        };
      this.waiting.set(key, { resolve, options, labels, question: asked });
      noteSubject(permission, subject);
      const show = () => {
        this.permissions.set(key, permission);
        this.emit({ type: "permission", request: permission });
      };
      const conversation = this.conversation;
      const target = this.target();
      if (!subject || !conversation || !engineMayAnswer(target)) {
        show();
        return;
      }
      const pending = () => this.waiting.has(key) && !this.permissions.has(key);
      void autoAllow(
        { ...target, conversation, agent: this.agent },
        subject,
        () => {
          if (!pending()) return false;
          this.waiting.delete(key);
          resolve(selected(optionOf(options, "allow_once", "allow_always")));
          return true;
        },
      )
        .catch(() => false)
        .then((answered) => {
          if (!answered && pending()) show();
        });
    });
  }

  /**
   * Answer card `id`: an approval's allow or reject option, or a question's
   * picked answer.
   *
   * @throws When the request was already answered.
   */
  answer(id: string, answer: PermissionAnswer): void {
    const entry = this.waiting.get(id);
    if (!entry) throw new Error("That request was already answered.");
    if (entry.agy) {
      this.answerAgy(id, entry.agy, answer);
      return;
    }
    let outcome: PermissionOutcome;
    if (answer.behavior !== "allow")
      outcome = selected(
        entry.labels
          ? null
          : optionOf(entry.options, "reject_once", "reject_always"),
      );
    else if (entry.labels) {
      const given = entry.question
        ? (answer.answers?.[entry.question] ?? "")
        : "";
      const optionId =
        entry.labels.get(given.trim()) ??
        entry.labels.get(given.split(", ")[0]?.trim() ?? "");
      outcome = optionId
        ? { outcome: "selected", optionId }
        : { outcome: "cancelled" };
    } else
      outcome = selected(optionOf(entry.options, "allow_once", "allow_always"));
    entry.resolve(outcome);
    this.settle(id);
  }

  /**
   * BE-29: an `ask_question` card answered. The picked (or typed) text goes
   * as the next prompt through the normal path, so the chat, the turn and
   * its working state are those of a typed message. Dismissed, or nothing
   * answered, sends no prompt and never "continue": while no turn runs, the
   * call is cancelled so a later typed message is not taken as its answer.
   */
  private answerAgy(
    id: string,
    asked: NonNullable<Waiting["agy"]>,
    answer: PermissionAnswer,
  ): void {
    const text =
      answer.behavior === "allow"
        ? agyAnswerText(asked.questions, answer.answers)
        : null;
    if (text === null) {
      this.settle(id);
      const client = this.client;
      const session = this.conversation;
      if (!this.busy && client && session)
        try {
          client.cancel(session);
        } catch {
          // agy is gone: nothing is left to cancel.
        }
      return;
    }
    const settings = this.applied;
    if (!settings) throw new Error("Antigravity is not ready for an answer.");
    this.settle(id);
    const out: Outgoing = {
      id: `agy-a-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      text,
      attachments: [],
      content: [{ type: "text", text }],
      settings,
    };
    this.accept(out).catch((error: Error) => {
      this.error = error.message.slice(0, 300);
      this.emitState();
    });
  }

  /** Close the card of a request answered here. */
  private settle(key: string): void {
    if (!this.permissions.has(key) && !this.waiting.has(key)) return;
    this.permissions.delete(key);
    this.waiting.delete(key);
    this.emit({ type: "permission-done", id: key });
  }

  /** Answer every open ask `cancelled`, as ACP asks before a cancel. */
  private refuseAll(keepQuestions = false): void {
    for (const [key, entry] of [...this.waiting]) {
      // BE-29: agy ends its turn with the question open: it stays.
      if (keepQuestions && entry.agy) continue;
      entry.resolve({ outcome: "cancelled" });
      this.settle(key);
    }
    for (const key of [...this.permissions.keys()])
      if (!(keepQuestions && this.waiting.get(key)?.agy)) this.settle(key);
  }

  // ── Turns ──

  /** Send `out` (into the running turn, or as a turn), or hold it. */
  async accept(out: Outgoing): Promise<void> {
    if (!this.busy && !this.held.length) {
      await this.deliver(out);
      return;
    }
    // A new message picks a paused queue back up (FE-67/D5).
    this.held.paused = false;
    this.held.items.push(out);
    // Pump before emitting: one that steers at once is never drawn as queued.
    this.pump();
    this.emitState();
  }

  /** Let a paused queue go on. */
  resume(): void {
    this.held.paused = false;
    for (const item of this.held.items) item.error = null;
    this.emitState();
    this.pump();
  }

  /** Start {@link AntigravityEngine.drain} unless it is already running. */
  pump(): void {
    if (this.pumping) return;
    this.pumping = true;
    void this.drain().finally(() => {
      this.pumping = false;
    });
  }

  /**
   * Send what is held, in order, for as long as agy can take it.
   *
   * Idle, the head starts a turn. Busy, it steers the running turn with a
   * prompt of its own, once that turn has begun and with the same
   * settings; otherwise it waits.
   */
  private async drain(): Promise<void> {
    while (!this.held.paused && this.held.length) {
      const head = this.held.items[0] as Outgoing;
      if (!this.busy) {
        this.held.items.shift();
        try {
          await this.deliver(head);
        } catch (error) {
          this.held.restore([head], (error as Error).message);
          this.emitState();
          return;
        }
        continue;
      }
      if (
        !this.client ||
        !this.conversation ||
        this.starting ||
        this.stopping ||
        this.ending ||
        !sameSettings(this.applied, head.settings)
      )
        return;
      this.held.items.shift();
      try {
        this.send(head);
        head.error = null;
        this.emitState();
      } catch (error) {
        this.held.restore([head], (error as Error).message);
        this.emitState();
        return;
      }
    }
  }

  /** Append `turn` to the log, after every earlier write. */
  private log(turn: Turn): void {
    const id = this.conversation;
    if (!id) return;
    this.logged = this.logged
      .then(() => appendAntigravityTurn(id, turn, this.deps.home))
      .catch(() => {});
  }

  /**
   * Prompt agy with `out`: the turn, or a steer into it. Its user turn is
   * drawn and logged at once; the answer comes as updates, and the prompt
   * answers when agy ends (or hands on) the turn.
   *
   * @throws When agy is not running.
   */
  private send(out: Outgoing): void {
    const client = this.client;
    const session = this.conversation;
    if (!client || !session) throw new Error("Antigravity is not running.");
    const images = this.init ? promptCapabilities(this.init).image : false;
    const attachments = attachmentsOf(out);
    if (!images && attachments.length)
      console.warn(
        `[antigravity] agy takes no images: dropped ${attachments.length} from the prompt`,
      );
    const user: UserTurn = {
      id: out.id,
      role: "user",
      // A hidden note (`<lanework_sessions>`) has no composer text: its text
      // is in `content`. Logged whole, as Claude's transcript keeps it; the
      // chat hides it (`visibleTurns`).
      text: out.text || textOf(out.content),
      attachments,
      at: new Date().toISOString(),
    };
    this.live.push(user);
    // BE-29: any prompt answers an open `ask_question`: its card is done.
    for (const [key, entry] of [...this.waiting])
      if (entry.agy) this.settle(key);
    // Its answer is a turn of its own.
    this.current = null;
    this.log(user);
    this.prompts += 1;
    const gen = this.turnGen;
    client.prompt(session, promptOf(out.content, images)).then(
      (result) => this.onPromptEnd(gen, result),
      (error: Error) => this.onPromptEnd(gen, null, error),
    );
  }

  /** One prompt of the running work answered. The last one ends the turn. */
  private onPromptEnd(
    gen: number,
    result: PromptResult | null,
    error?: Error,
  ): void {
    if (gen !== this.turnGen || !this.busy) return;
    this.prompts = Math.max(0, this.prompts - 1);
    const usage = result?.usage;
    if (usage) {
      const before = this.turnUsage ?? { input: 0, output: 0, cached: 0 };
      // NOTE: agy's input leaves out the cache reads, and its output holds
      // the thoughts already.
      this.turnUsage = {
        input: before.input + Math.max(0, usage.inputTokens),
        output: before.output + Math.max(0, usage.outputTokens),
        cached: before.cached + Math.max(0, usage.cachedReadTokens ?? 0),
      };
    }
    if (error && !this.stopping)
      this.failure = error.message.slice(0, 300) || "The turn failed.";
    else if (result?.stopReason === "refusal" && !this.stopping)
      this.failure = "The model refused to go on.";
    else if (result?.stopReason === "max_tokens")
      this.failure = "The turn ended at the model's output limit.";
    if (this.prompts > 0) return;
    const notice = !error && !this.stopping ? this.quotaNotice() : null;
    if (notice) this.failure = notice;
    void this.finish(
      Boolean(error) || result?.stopReason === "refusal" || Boolean(notice),
    );
  }

  /**
   * agy's quota notice, when the turn said nothing else: only text, and
   * that text is the notice (see `QUOTA_NOTICE`).
   */
  private quotaNotice(): string | null {
    const blocks = this.live.flatMap((turn) =>
      turn.role === "assistant" ? turn.blocks : [],
    );
    if (!blocks.length || blocks.some((block) => block.type !== "text"))
      return null;
    const text = blocks
      .map((block) => (block.type === "text" ? block.text : ""))
      .join("")
      .trim();
    return QUOTA_NOTICE.test(text) ? text.slice(0, 300) : null;
  }

  /** `turnUsage` as the chat's numbers for one turn. */
  private usageOf(seconds: number): TurnUsage | null {
    const context = this.turnContext;
    const usage =
      this.turnUsage ?? (context ? { input: 0, output: 0, cached: 0 } : null);
    if (!usage) return null;
    const read = usage.cached + usage.input;
    return {
      ...(context ? { context } : {}),
      input: usage.input,
      output: usage.output,
      cached: usage.cached,
      cacheHitPct: read > 0 ? (usage.cached / read) * 100 : null,
      tokPerSec:
        seconds > 0 && usage.output > 0 ? usage.output / seconds : null,
    };
  }

  /**
   * The work ended: close and log its assistant turns, tell orchestration
   * and main, then clear the turn and let what is held go.
   *
   * @param exited The process ended under it: what is held waits for a send.
   */
  private async finish(failed: boolean, exited = false): Promise<void> {
    const gen = ++this.turnGen;
    this.ending = true;
    if (this.stopTimer) clearTimeout(this.stopTimer);
    this.stopTimer = null;
    this.refuseAll(!exited && !this.stopping);
    const now = Date.now();
    const assistants = this.live.filter(
      (turn): turn is AssistantTurn => turn.role === "assistant",
    );
    const last = assistants.at(-1);
    for (const turn of assistants) {
      turn.open = false;
      turn.endedAt = new Date(now).toISOString();
    }
    if (last) last.usage = this.usageOf((now - Date.parse(last.at)) / 1000);
    for (const turn of assistants)
      for (const block of turn.blocks)
        if (block.type === "text" && block.text.trim())
          this.lastText = block.text;
    if (failed && this.failure && !this.stopping) this.error = this.failure;
    for (const turn of assistants) if (turn.blocks.length) this.log(turn);
    await this.logged;
    if (gen !== this.turnGen) return;
    const usage = this.turnUsage;
    const text = this.lastText;
    // BE-25/D16: the turn's tokens into Reports; the conversation id is
    // agy's, the same `<id>` the backfill reads from `conversations/<id>.db`.
    const agySession = this.conversation;
    if (usage && last && agySession)
      safely(() =>
        recordAntigravityTurn({
          sessionId: agySession,
          turnId: last.id,
          at: now,
          model: this.applied?.model ?? null,
          project: this.project,
          cwd: this.folder,
          inputTokens: usage.input,
          outputTokens: usage.output,
          cachedReadTokens: usage.cached,
        }),
      );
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
    this.tellOutcome(failed);
    const stopped = this.stopping;
    this.endTurn();
    this.stopping = false;
    this.emit({ type: "moved" });
    this.emitState();
    // FE-229/D3: a stopped turn (even when agy had to be ended) lets what was
    // queued go; an agy that died on its own keeps it paused for a send.
    if (!exited || stopped) this.pump();
  }

  /**
   * Tell main how the turn ended, for a usage limit (see `usage-limits.ts`).
   * A stopped turn is not told.
   */
  private tellOutcome(failed: boolean): void {
    if (this.stopping || !this.deps.outcome) return;
    const words = this.failure ?? this.error;
    const failure: TurnFailure | null =
      failed && words
        ? { text: words, throttled: THROTTLED.test(words) }
        : null;
    const outcome: TurnOutcome = {
      agent: "antigravity",
      project: this.project,
      conversation: this.conversation,
      model: this.applied?.model ?? null,
      failure,
    };
    safely(() => this.deps.outcome?.(outcome));
  }

  /** Clear what a turn leaves behind. */
  private endTurn(): void {
    this.busy = false;
    this.ending = false;
    this.starting = false;
    this.prompts = 0;
    this.live = [];
    this.current = null;
    this.tools.clear();
    this.toldWrites.clear();
    this.turnUsage = null;
    this.turnContext = null;
    this.lastText = "";
    this.failure = null;
  }

  /**
   * Start `out` as the next turn, agy and its session first if they are not
   * up.
   *
   * @throws When the settings are off the lists, or agy is missing, too
   *   old, signed out, or refuses the turn.
   */
  async deliver(out: Outgoing): Promise<void> {
    const settings = checked(out.settings);
    this.busy = true;
    this.starting = true;
    this.stopping = false;
    this.error = null;
    this.turnGen += 1;
    this.emitState();
    try {
      if (!this.client?.alive()) this.ready = null;
      // BE-16: the role is the conversation's, whoever sent the turn; a new
      // one is told it on `out`, as it has no binding yet.
      this.ready ??= this.ownConductor(out).then((own) =>
        this.start(
          Boolean(own) || isConductorTurn(out.text),
          out.routine === true,
          own,
        ),
      );
      await this.ready;
      if (this.stopping) {
        // Stopped while agy started: its session is open, the turn unsent.
        this.endTurn();
        this.stopping = false;
        this.emitState();
        return;
      }
      await this.applyModel(settings);
      await this.applyEffort(settings);
      this.applied = settings;
      if (this.conversation) this.deps.remember(this.conversation, settings);
      this.send(out);
      // FE-229/D5: the log has the prompt once written: the rail row takes
      // its title then (`tell` settles agy's row on `moved`).
      void this.logged.then(() => this.emit({ type: "moved" }));
      this.emitState();
      // Sent while this one was getting ready: it steers it once it begins.
      this.pump();
    } catch (error) {
      this.endTurn();
      this.emitState();
      this.refuse(error as Error);
      throw error;
    }
  }

  /**
   * The conductor whose own conversation this is: the turn's, else its
   * binding's (BE-16). A new conversation has no binding to read.
   */
  private async ownConductor(out: Outgoing): Promise<string | undefined> {
    if (out.conductor) return out.conductor;
    if (!this.conversation) return undefined;
    const id = await this.deps
      .ownConductor?.(this.project, "antigravity", this.conversation)
      .catch(() => null);
    return id ?? undefined;
  }

  /**
   * Stop the running turn: every open ask refused, then `session/cancel`.
   *
   * The turn ends when agy answers the prompt `cancelled`; one that does
   * not come in time ends agy.
   */
  async stop(): Promise<void> {
    // FE-229/D3: unlike Claude and Codex, what waits is NOT paused here: it
    // goes once the stop lands and the turn has ended (`finish` pumps). While
    // `stopping`, `drain` leaves it held.
    const client = this.client;
    const session = this.conversation;
    if (!this.busy) {
      this.emitState();
      return;
    }
    if (!client || !session) {
      // agy is still starting: the turn is not sent once it has.
      this.stopping = true;
      this.emitState();
      return;
    }
    this.stopping = true;
    this.emitState();
    this.refuseAll();
    try {
      client.cancel(session);
    } catch {
      await this.halt();
      return;
    }
    if (this.busy && !this.stopTimer)
      this.stopTimer = setTimeout(() => {
        this.stopTimer = null;
        if (this.busy && this.stopping) void this.halt();
      }, this.deps.stopTimeoutMs ?? 10_000);
  }

  /** End agy and wait for it. */
  async halt(): Promise<void> {
    const client = this.client;
    if (!client) return;
    this.stopping = true;
    await client.close();
  }

  /** App quit: signal agy to end, without waiting. */
  kill(): void {
    this.stopping = true;
    this.client?.kill();
  }
}
