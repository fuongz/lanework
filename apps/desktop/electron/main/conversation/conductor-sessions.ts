// A conductor's own sessions in main (see `shared/conductor-sessions.ts`).
//
// - Every chat engine's process but a worker's starts with a token of its
//   own (`envFor`). A call is taken only when that process's conversation is
//   a conductor's own (FE-95), looked up on each call: a conversation bound
//   after its process started counts, one let go of no longer does.
// - A conductor reaches only the sessions it started, kept on disk so a
//   restart does not hand them back to nobody. They are the conductor's
//   (the team lead's) in a project, not one conversation's (FE-128): after
//   a Reset, its new conversation still reaches them. A launch saved before
//   that names only the conversation; it is handed to the lead that
//   conversation is bound to, while it still is.
// - The user sees a session a conductor started read-only until that
//   conductor lets them in (`userAccess` on start, `sessions.access`
//   later). The flag lives beside `launchedBy` in the session store, where
//   the rail and the page's IPC read it; the conductor's own calls here go
//   to the engines directly and never ask it.
// - Each conductor keeps a memory per project (`conductor-memory.ts`): a
//   ledger entry per session, written as it starts and as each of its turns
//   ends, and the notes it writes itself.
// - A session started or followed up with notifyOnComplete is watched from
//   the engines' events. Once its turn ends, the conductor is sent a hidden
//   turn naming it; a conductor that is busy hears at its next idle, with
//   every report that piled up in one turn. The watch and the report owed
//   are kept on the launch too (FE-133): after a restart, a session no
//   longer running is reported as cut off, and every report still owed is
//   delivered once its conductor is idle. One older than a day, or whose
//   conductor is gone, is dropped.
// - A session without user access that starts waiting on a permission
//   request waits on its conductor: the user cannot answer it. The
//   conductor is told whether or not it watches the session's turn
//   (notifyOnComplete covers turn ends only), once per request, and answers
//   it with `sessions.answer` (only it, and only while the user has no
//   access). A request is told once its report is handed over; one the user
//   could answer until `sessions.access` took that back is told then. Kept
//   in memory only: a restart ends the request.
//
// - A conductor's chains (FE-180, `conductor-chains.ts`) run their steps as
//   its sessions, marked with the chain: a step's turn end and permission
//   requests go to the chain's runner, never one by one to the conductor,
//   which hears the chain once through the same report line.
// - A `sessions.start` on a specialist that asks the user before starting
//   (a paid role, FE-223) starts nothing: it waits, in memory only, on the
//   user's Allow on a card in the conductor's chat, under every permission
//   mode. Only the page's IPC answers it (`answerPaidStart`); no control
//   action does. Allow starts it as `sessions.start` would have; the
//   conductor hears a deny, a failure, or (unwatched) the start, in one
//   line through the report line.
//
// Nothing here imports Electron: `index.ts` hands in the engines, the
// transcripts, the marks and Lanework's session store (FE-112).

import { createHash, randomBytes, randomUUID } from "node:crypto";
import {
  lstat,
  mkdir,
  readFile,
  realpath,
  rename,
  writeFile,
} from "node:fs/promises";
import { dirname, join, sep } from "node:path";
import {
  defaultInstanceId,
  type HarnessInstance,
} from "../../../shared/accounts";
import type { ChainEvent } from "../../../shared/conductor-chains";
import {
  type CacheTtl,
  MEMORY_SUMMARY_MAX,
  type PaidStartAnswer,
  type PaidStartInfo,
  parseOpenCodeCallerToken,
  READ_CHARS_DEFAULT,
  SESSIONS_ENV,
  SESSIONS_LIST_MAX,
  SESSIONS_RUNNING_MAX,
  SESSIONS_TAG,
  type SessionAction,
  type SessionAwaitingUser,
  type SessionCall,
  type SessionExchange,
  type SessionInputs,
  type SessionResults,
  type SessionStatus,
  type SessionSummary,
  type SessionWaiting,
  WAITING_ASK_MAX,
} from "../../../shared/conductor-sessions";
import {
  AGENT_LABELS,
  agentOfModel,
  allModels,
  type ComposerSettings,
  type Conversation,
  type ConversationAgent,
  type ConversationEvent,
  checkSettings,
  DEFAULT_SETTINGS,
  type Effort,
  type EngineState,
  PERMISSIONS,
  type PermissionAnswer,
  type PermissionRequest,
  settingsFor,
  type Turn,
  withSummary,
} from "../../../shared/conversation";
import { harnessDisabledMessage } from "../../../shared/harness-enabled";
import {
  CONDUCTOR_DEFAULTS,
  CONDUCTOR_INSTRUCTIONS,
  CONTROL_ENV,
  type ConductorAgent,
  ControlInputError,
  connectorsNotAllowed,
  DEFAULT_TIERS,
  LEAD_REF_PATTERN,
  leadConnectorRule,
  type RunInstance,
  remembersOn,
  sessionConnectorRule,
  type TeamLead,
  type TeamLeadInput,
  type TeamLeadWorker,
  type Tier,
} from "../../../shared/orchestration";
import { quoteReply } from "../../../shared/quote-reply";
import type { SessionLauncher } from "../../../shared/terminal";
import { redact } from "../../hook/redact";
import type { AssistantProfileStore } from "../assistant/profile";
import { inPool } from "../in-pool";
import { UnreadableFileError } from "../json-file";
import type { EngineTarget } from "../orchestration/engine-tap";
import { visibleText } from "../orchestration/prompts";
import {
  type ChainConductor,
  type ChainNotice,
  ChainRunner,
  type CheckRunner,
} from "./conductor-chains";
import { type ConductorMemoryStore, StaleNotesError } from "./conductor-memory";
import { modelsListing } from "./models-list";
import type { Outgoing } from "./queue";

/** The engines' calls this needs. */
export interface SessionEngines {
  /** `instance`: the harness instance it runs on (FE-197/D7). */
  start(
    project: string,
    conversation: string,
    folder: string,
    out: Outgoing,
    instance?: string | null,
  ): Promise<EngineState>;
  /**
   * A new Codex or OpenCode conversation, named by its CLI (FE-104);
   * `instance` as for {@link start}, none for OpenCode.
   */
  startNamed(
    agent: Exclude<ConversationAgent, "claude">,
    project: string,
    folder: string,
    out: Outgoing,
    forkFrom?: string | null,
    instance?: string | null,
  ): Promise<{ conversation: string; engine: EngineState }>;
  send(
    project: string,
    conversation: string,
    folder: string,
    out: Outgoing,
    agent?: ConversationAgent,
  ): Promise<EngineState>;
  state(project: string, conversation: string): Promise<EngineState>;
  permissions(project: string, conversation: string): PermissionRequest[];
  /**
   * Answer a permission request, as the page's answerPermission does.
   *
   * @throws When it was already answered.
   */
  answer(
    project: string,
    conversation: string,
    id: string,
    answer: PermissionAnswer,
  ): void;
  pending(
    project: string,
    conversation: string,
  ): { agent: ConversationAgent; turns: Turn[]; working: boolean } | null;
  settingsOf(conversation: string): ComposerSettings | null;
  /** Stop a conversation's turn, as the page's Stop does (FE-180: a chain's). */
  stop?(project: string, conversation: string): Promise<void>;
}

export interface ConductorSessionsDeps {
  engines: () => SessionEngines;
  /** The project's checkout; throws when it has none here. */
  folderOf: (project: string) => Promise<string>;
  /**
   * How many background tasks (a shell left running, a Monitor) Claude
   * conversation `id` of `folder` still has going: its turn can end with
   * them running. Absent, none are counted.
   */
  backgroundRunning?: (folder: string, id: string) => Promise<number>;
  /** Which CLI wrote a conversation of `folder`, or null for neither. */
  agentOf: (folder: string, id: string) => Promise<ConversationAgent | null>;
  /** A conversation of `folder`, as the chat reads it. */
  read: (folder: string, id: string) => Promise<Conversation>;
  /** The settings a conversation last ran with from the chat, or null. */
  storedSettings: (conversation: string) => Promise<ComposerSettings | null>;
  /** The conductor whose own conversation this is, or null. */
  conductorOf: (
    project: string,
    agent: ConversationAgent,
    id: string,
  ) => Promise<string | null>;
  /**
   * Make a conversation just started known to Lanework's session store
   * (FE-112), so the rail lists it without a Pull. Before {@link name}.
   * `launchedBy` marks it the conductor's own (FE-128): the rail still lists
   * it, and the user sees it read-only without `userAccess`.
   */
  register: (
    project: string,
    agent: ConversationAgent,
    id: string,
    folder: string,
    launchedBy?: SessionLauncher,
  ) => Promise<void>;
  /**
   * A session is starting under a conductor: managed before the store has
   * its row ({@link register}), so its first turn is not the user's either.
   */
  launching?: (id: string, launchedBy: SessionLauncher | null) => void;
  /**
   * Let the user work in a session a conductor started, or take that back,
   * where `register` keeps `launchedBy`. False when the store has no such
   * session.
   */
  setUserAccess: (
    agent: ConversationAgent,
    id: string,
    userAccess: boolean,
  ) => boolean;
  /**
   * Whether the user may act on a session (send, stop, answer its
   * permissions): the page's own gate, so exactly one of the user and the
   * conductor answers a request.
   */
  userMayAct: (session: string) => Promise<boolean>;
  /**
   * The newest session of `session`'s thread (an in-place handoff), where
   * its engine runs; itself for one in no thread.
   */
  newestOf?: (session: string) => string;
  /** The head of the thread native session `session` is in; itself if none. */
  headOf?: (session: string) => string;
  /**
   * The conductor let the user into session `session`, or shut them out
   * (`sessions.access`), after the store has it: main tells the user what
   * now waits on them.
   */
  accessChanged?: (
    project: string,
    session: string,
    userAccess: boolean,
  ) => void;
  /** Give a new conversation its name in the rail. */
  name: (agent: ConversationAgent, id: string, title: string) => Promise<void>;
  /** An engine in this folder runs a worker of a run. */
  isWorkerFolder: (folder: string) => boolean;
  /** The control server's endpoint, once it listens. */
  endpoint: () => string | null;
  /** The control CLI's path, for the env and the reports. */
  cliPath: string;
  /** Where the sessions each conductor started are kept. */
  file: string;
  /**
   * Where conductors' chains are kept (FE-180); by default
   * `conductor-chains.json` beside {@link file}.
   */
  chainsFile?: string;
  /** Tell the renderer of a chain (FE-180). */
  emitChain?: (event: ChainEvent) => void;
  /** Runs a chain's check; the shell's by default. For tests. */
  runCheck?: CheckRunner;
  /**
   * Save a new personal conductor of `project`, under an id none has yet
   * (BE-01). Through the leads store, so it is checked and the rail hears.
   */
  createConductor: (
    project: string,
    input: Omit<TeamLeadInput, "id">,
  ) => Promise<TeamLead>;
  /**
   * The Assistant's profile of the user (FE-218), for `memory.*` with
   * `about: "you"`. Absent: those calls are refused.
   */
  profile?: Pick<AssistantProfileStore, "read" | "append" | "write">;
  /** Each conductor's memory of each project (FE-128). */
  memory: Pick<
    ConductorMemoryStore,
    "read" | "appendNotes" | "writeNotes" | "record"
  >;
  /**
   * Make sure `agent`'s model list is read, `model` among it when it is one
   * of OpenCode's, before a session picks a model on it.
   */
  knowModels?: (agent: ConversationAgent, model?: string) => Promise<void>;
  /** A conductor of the project, for its own workers (FE-156); null if gone. */
  leadOf?: (project: string, id: string) => Promise<TeamLead | null>;
  /**
   * Every harness instance with its own quota (FE-197/D7), for
   * `models.list`. Absent: none are listed.
   */
  instances?: () => Promise<RunInstance[]>;
  /**
   * Whether a harness is enabled (FE-202): a disabled one is not offered,
   * and a new session or conductor on it is refused. Absent: every one is.
   */
  harnessEnabled?: (agent: ConversationAgent) => boolean;
  /**
   * The harness instances a session may name (FE-197/D7), by id. Absent:
   * naming one is refused.
   */
  harnessInstances?: {
    all: () => HarnessInstance[];
    find: (id: string) => HarnessInstance | null;
    /** Whether it is signed in; absent: every instance counts as signed in. */
    signedIn?: (instance: HarnessInstance) => Promise<boolean>;
  };
  /**
   * `thread.read` (BE-03) for the caller's own conversation: refused with an
   * error whose message is told to the caller.
   */
  readThread?: (
    project: string,
    conversation: string,
    input: SessionInputs["thread.read"],
  ) => Promise<SessionResults["thread.read"]>;
  /**
   * `conversations.list` and `conversations.message` (PD-06) for the
   * caller's own conversation: refused with an error whose message is told
   * to the caller.
   */
  messaging?: {
    list: (
      project: string,
      conversation: string,
    ) => Promise<SessionResults["conversations.list"]>;
    send: (
      project: string,
      conversation: string,
      input: SessionInputs["conversations.message"],
    ) => Promise<SessionResults["conversations.message"]>;
  };
  /**
   * `loop.next` and `loop.stop` (FE-172) for the caller's own conversation,
   * which must be a running self-paced routine run: refused with an
   * error whose message is told to the caller.
   */
  loop?: {
    next: (
      project: string,
      conversation: string,
      input: SessionInputs["loop.next"],
    ) => SessionResults["loop.next"];
    stop: (
      project: string,
      conversation: string,
      input: SessionInputs["loop.stop"],
    ) => SessionResults["loop.stop"];
  };
}

/** A session a conductor started. */
interface Launch {
  project: string;
  /**
   * The conductor's conversation that hears its reports: the one that
   * started it, then the last one of the same conductor that reached it.
   */
  conductor: string;
  conductorAgent: ConversationAgent;
  /**
   * The conductor (team lead id) whose session it is (FE-128). Absent on a
   * launch saved before, until {@link ConductorSessions.adopt} finds it.
   */
  conductorId?: string;
  session: string;
  agent: ConversationAgent;
  title: string;
  model: string;
  /**
   * The tier that picked its model (BE-15). Absent when the model was
   * named, a specialist's, or chosen before tiers reached sessions.
   */
  tier?: Tier;
  /** The board card `sessions.start` named. */
  taskId?: string;
  /** The worker role `sessions.start` named (FE-179). */
  role?: string;
  /** The chain this session runs a step of (FE-180). */
  chainId?: string;
  /**
   * The conductor's connectors it may use (FE-227/D1): what `sessions.start`
   * named, [] for none. Absent on a launch saved before: it keeps its
   * conductor's whole rule, as it started with.
   */
  connectors?: string[];
  /** The cache TTL `sessions.start` named (BE-26). Absent: 5m or 1h by access. */
  cacheTtl?: CacheTtl;
  createdAt: number;
  /**
   * Its turn the conductor waits to hear about (FE-133), kept so a restart
   * still reports it. Absent on a launch saved before: nothing watched.
   */
  notify?: Notify | null;
  /** The report it owes its conductor, not yet handed over (FE-133). */
  owed?: Owed | null;
  /**
   * Its last report said background jobs still run: one more is owed when
   * they end (BE-11). Absent on a launch saved before: nothing awaited.
   */
  jobs?: Jobs | null;
}

/** Background jobs a report said still run, as saved (BE-11). */
interface Jobs {
  /** When the report said so. */
  since: number;
}

/** A watch, as saved. */
interface Notify {
  started: boolean;
  /** When it was armed. */
  since: number;
}

/** A report owed, as saved. */
interface Owed {
  error: string | null;
  /** The app restarted while the turn ran: it may be incomplete. */
  cut: boolean;
  /** When it became owed. */
  since: number;
  /** Not a turn's end: the background jobs it left running ended (BE-11). */
  jobsDone?: boolean;
}

/** The caller, as the conductor it is. */
interface Conductor {
  project: string;
  /** The caller's own conversation. */
  conversation: string;
  agent: ConversationAgent;
  /** Its team lead's id. */
  id: string;
}

/** A process's credential: the conversation it runs. */
interface Caller {
  project: string;
  conversation: () => string | null;
}

/** A session whose turn the conductor waits to hear about. */
interface Watch {
  launch: Launch;
  /** The turn was seen running: an idle before that is the old one's. */
  started: boolean;
}

/** A report owed to a conductor. */
interface Report {
  launch: Launch;
  error: string | null;
  cut: boolean;
  /** Its saved form: cleared from the launch once handed over. */
  owed: Owed;
  /**
   * Not a turn's end: the session waits on this permission request. Never
   * saved on the launch: the request ends with the app.
   */
  waiting?: SessionWaiting;
  /** Not a turn's end: the background jobs it left running ended (BE-11). */
  jobsDone?: boolean;
}

/**
 * A `sessions.start` waiting on the user's Allow (FE-223): the call as the
 * conductor made it, and what its card shows.
 */
interface PaidStart {
  id: string;
  conductor: Conductor;
  input: SessionInputs["sessions.start"];
  specialist: string;
  agent: ConversationAgent;
  model: string;
  createdAt: number;
}

/** The most starts one conductor may have waiting on the user at once. */
const PAID_STARTS_MAX = 4;

/** The most sessions kept on disk, over every conductor. */
const LAUNCHES_MAX = 400;
/** The most live process tokens; the oldest go first. */
const TOKENS_MAX = 512;
/** The most request ids remembered, so a retry is applied once. */
const REQUESTS_MAX = 200;
/** The most permission requests remembered as told, over every session. */
const TOLD_MAX = 500;
/** A saved watch or report older than this is dropped at startup. */
const OWED_MAX_AGE_MS = 24 * 60 * 60 * 1000;
/** How often the jobs a report said still run are counted again (BE-11). */
const JOBS_CHECK_MS = 30 * 1000;
/**
 * How long jobs a report said still run are awaited. Above the longest a
 * count holds a job running (`SUBAGENT_STALE_MS`, an hour).
 */
const JOBS_MAX_AGE_MS = 2 * 60 * 60 * 1000;

const hash = (token: string) =>
  createHash("sha256").update(token).digest("hex");
const keyOf = (project: string, conversation: string) =>
  `${project}\0${conversation}`;

const isTime = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

function isNotify(value: unknown): value is Notify {
  if (!value || typeof value !== "object") return false;
  const entry = value as Partial<Notify>;
  return typeof entry.started === "boolean" && isTime(entry.since);
}

function isOwed(value: unknown): value is Owed {
  if (!value || typeof value !== "object") return false;
  const entry = value as Partial<Owed>;
  return (
    (entry.error === null || typeof entry.error === "string") &&
    typeof entry.cut === "boolean" &&
    isTime(entry.since)
  );
}

function isJobs(value: unknown): value is Jobs {
  return Boolean(
    value &&
      typeof value === "object" &&
      isTime((value as Partial<Jobs>).since),
  );
}

function refuse(message: string): never {
  throw new ControlInputError(message);
}

/**
 * Run a memory call; a stale version, or a file that cannot be read, is a
 * refusal (BE-62): the caller reads again or tells the user, and a retry with
 * the same input would only fail the same way.
 */
async function refusing<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    if (
      error instanceof StaleNotesError ||
      error instanceof UnreadableFileError
    )
      refuse(error.message);
    throw error;
  }
}

/** The most a role's instructions file may hold (FE-179). */
const ROLE_FILE_BYTES = 64 * 1024;

/**
 * What a session started with a role reads before its prompt (FE-179): the
 * role's instructions, read from the checkout now (inline, or its
 * `instructionsFile`), and the context files to read first.
 *
 * @throws {ControlInputError} When its instructions file is missing,
 *   not a plain file, or too large.
 */
async function roleBlock(
  role: TeamLeadWorker,
  folder: string,
): Promise<string> {
  let instructions = role.instructions ?? "";
  if (role.instructionsFile) {
    const file = role.instructionsFile;
    // NOTE: lstat, and the real path checked: a symlink, the file's or a
    // folder's on the way, could point out of the checkout.
    const path = join(folder, file);
    const info = await lstat(path).catch(() => null);
    const [root, real] = await Promise.all([
      realpath(folder).catch(() => folder),
      realpath(path).catch(() => null),
    ]);
    if (!info?.isFile() || !real?.startsWith(root + sep))
      refuse(
        `specialist "${role.role}"'s instructions file ${file} is not a file in this checkout. Fix the conductor's specialist, or start without it.`,
      );
    if (info.size > ROLE_FILE_BYTES)
      refuse(
        `specialist "${role.role}"'s instructions file ${file} is larger than ${ROLE_FILE_BYTES / 1024} KB.`,
      );
    instructions = (await readFile(path, "utf8")).trim();
  }
  const lines = [`You work as the conductor's "${role.role}" specialist.`];
  if (instructions)
    lines.push("", "Your instructions as this specialist:", "", instructions);
  if (role.contextFiles?.length)
    lines.push(
      "",
      `Before you start, read these files and folders in the project: ${role.contextFiles.join(", ")}.`,
    );
  lines.push("", "---");
  return lines.join("\n");
}

/** `text` cut to `max`, from its start or (for a reply) its end. */
function cut(text: string, max: number, fromEnd = false): string {
  if (text.length <= max) return text;
  return fromEnd ? `…${text.slice(-max)}` : `${text.slice(0, max)}…`;
}

function replyOf(turn: Turn): string {
  if (turn.role !== "assistant") return "";
  return turn.blocks
    .map((block) => (block.type === "text" ? block.text : ""))
    .filter(Boolean)
    .join("\n\n")
    .trim();
}

/** Every prompt with the answer to it, oldest first. */
function exchangesOf(turns: readonly Turn[]): SessionExchange[] {
  const out: SessionExchange[] = [];
  for (const turn of turns) {
    if (turn.role === "user") {
      const prompt = visibleText(turn.text);
      if (prompt) out.push({ prompt, reply: "" });
      continue;
    }
    const last = out[out.length - 1];
    const reply = replyOf(turn);
    if (last && reply)
      last.reply = last.reply ? `${last.reply}\n\n${reply}` : reply;
  }
  return out;
}

/**
 * A permission request as `sessions.read` lists it: what it asks on one
 * line, as the awaiting notice words it (the first question, else the
 * summary), redacted and cut to {@link WAITING_ASK_MAX}.
 */
export function waitingOf(request: PermissionRequest): SessionWaiting {
  const question = request.questions?.[0]?.question;
  const text = redact(
    question ? `Question: ${question}` : request.summary || request.tool,
  )
    .replace(/\s+/g, " ")
    .trim();
  return {
    requestId: request.id,
    tool: request.tool,
    ask:
      text.length > WAITING_ASK_MAX
        ? `${text.slice(0, WAITING_ASK_MAX - 1).trimEnd()}…`
        : text,
  };
}

function outgoing(text: string, settings: ComposerSettings): Outgoing {
  return {
    id: randomUUID(),
    text: visibleText(text),
    attachments: [],
    content: [{ type: "text", text }],
    settings,
  };
}

export class ConductorSessions {
  private launches: Launch[] | null = null;
  /** The cache TTL of a Claude session whose first process is starting. */
  private readonly startingTtl = new Map<string, CacheTtl>();
  private loading: Promise<Launch[]> | null = null;
  private saving: Promise<void> = Promise.resolve();
  /** Token hash → the process it was minted for. */
  private callers = new Map<string, Caller>();
  /** BE-31: an OpenCode folder token's hash → the folder it was minted for. */
  private opencodeFolders = new Map<string, string>();
  /**
   * BE-31: an OpenCode conductor's session id → its folder and the hash of
   * the sessions token its conversation was given.
   */
  private opencodeSessions = new Map<
    string,
    { folder: string; caller: string }
  >();
  /** Request id → its answer, so a retried call is applied once. */
  private requests = new Map<string, Promise<unknown>>();
  /** Session key → the turn its conductor waits on. */
  private watches = new Map<string, Watch>();
  /** Conductor key → the reports it is owed. */
  private reports = new Map<string, Report[]>();
  /**
   * Permission requests a conductor was told its session waits on, by
   * session key and request id ({@link toldKey}): never told twice.
   *
   * NOTE: Marked once the report is handed over, never on sight: a request
   * the user could answer when it came, or whose report was dropped since,
   * is told when it waits on the conductor again.
   */
  private told = new Set<string>();
  /**
   * Requests being looked up, or whose report waits in line, by the same
   * key: an event repeated meanwhile owes nothing more.
   */
  private telling = new Set<string>();
  /** Conductors a report is being sent to now. */
  private sending = new Set<string>();
  /** Session key → its turn was seen running: the memory hears its end. */
  private running = new Set<string>();
  /** Launches whose conversation no conductor holds: not asked again. */
  private unresolved = new Set<Launch>();
  /** The one {@link adopt} pass running now. */
  private adopting: Promise<void> | null = null;
  /** The one {@link restore} pass, run once at startup. */
  private restoring: Promise<void> | null = null;
  /**
   * Conductor conversations the user stopped, by key: a report owed to one
   * waits until it runs again, so it never starts it by itself.
   */
  private held = new Set<string>();
  /** Conductor key → the chain notices it is owed (FE-180). */
  private chainNotices = new Map<string, ChainNotice[]>();
  /** Counts awaited jobs again while any launch has some (BE-11). */
  private jobsTimer: ReturnType<typeof setInterval> | null = null;
  /** The one {@link checkJobs} pass running now. */
  private checkingJobs: Promise<void> | null = null;
  /** Conductors' session chains (FE-180); the page's IPC calls it too. */
  readonly chains: ChainRunner;
  /** Starts waiting on the user's Allow, by approval id (FE-223). */
  private paidStarts = new Map<string, PaidStart>();

  constructor(private readonly deps: ConductorSessionsDeps) {
    this.chains = new ChainRunner({
      file:
        deps.chainsFile ?? join(dirname(deps.file), "conductor-chains.json"),
      ...(deps.runCheck ? { runCheck: deps.runCheck } : {}),
      host: {
        startStep: async (conductor, chainId, input) => {
          const started = await this.start(conductor, input, chainId);
          // A step never waits here: its chain asked the user already.
          if (!("sessionId" in started))
            refuse("the step's specialist waits on the user's approval.");
          return started.sessionId;
        },
        role: (conductor, name) => this.roleOf(conductor, name),
        instance: (id) => {
          this.namedInstance(id);
        },
        working: (conductor) => this.workingCount(conductor),
        state: (project, session) =>
          this.deps.engines().state(project, session),
        waitingOn: (project, session) =>
          this.deps
            .engines()
            .permissions(project, this.newest(session))
            .map(waitingOf),
        lastReply: async (project, session) => {
          const turns = await this.turnsOf({ project, session });
          const last = [...turns].reverse().find((turn) => replyOf(turn));
          return last ? replyOf(last) : "";
        },
        stop: async (project, session) => {
          await this.deps.engines().stop?.(project, this.newest(session));
        },
        folderOf: (project) => this.deps.folderOf(project),
        // NOTE: The conductor's mode as it runs now: bypass already lets
        // every tool of its sessions run unasked, so a check adds nothing.
        bypass: async (conductor) =>
          (await this.settingsOf(conductor.conversation, conductor.agent))
            .permission === "bypassPermissions",
        conductorOf: (project, agent, conversation) =>
          this.deps.conductorOf(project, agent, conversation),
        notify: (project, conversation, notice) =>
          this.oweChainNotice(project, conversation, notice),
        emit: (event) => this.deps.emitChain?.(event),
      },
    });
  }

  // ── Credentials ──

  /** The env one engine process starts with; none for a worker's. */
  envFor(target: EngineTarget): Record<string, string> | null {
    if (this.deps.isWorkerFolder(target.folder)) return null;
    const endpoint = this.deps.endpoint();
    if (!endpoint) return null;
    const token = randomBytes(32).toString("hex");
    const fixed = target.conversation;
    this.callers.set(hash(token), {
      project: target.project,
      conversation: () => fixed ?? target.named?.() ?? null,
    });
    if (this.callers.size > TOKENS_MAX)
      this.callers.delete(this.callers.keys().next().value as string);
    return {
      [CONTROL_ENV.endpoint]: endpoint,
      [SESSIONS_ENV.token]: token,
      [SESSIONS_ENV.cli]: this.deps.cliPath,
    };
  }

  /**
   * The process a token was minted for, or null for a wrong one.
   *
   * BE-31: an OpenCode call's token is its folder's plus the session OpenCode
   * says made it ({@link opencodeCallerToken}). It answers only for a
   * session bound with {@link bindOpenCode} in that same folder, whose
   * conversation is that session: the folder token alone, another folder's,
   * an unbound session (a plain chat, a worker, a sub-agent's child, the
   * user's own) or a revoked token gets nothing, never a wider caller.
   */
  callerOf(token: string): Caller | null {
    if (typeof token !== "string") return null;
    const opencode = parseOpenCodeCallerToken(token);
    if (opencode) {
      const folder = this.opencodeFolders.get(hash(opencode.folderToken));
      const bound = this.opencodeSessions.get(opencode.session);
      if (!folder || !bound || bound.folder !== folder) return null;
      const caller = this.callers.get(bound.caller);
      return caller && caller.conversation() === opencode.session
        ? caller
        : null;
    }
    if (token.length !== 64) return null;
    return this.callers.get(hash(token)) ?? null;
  }

  // ── OpenCode (BE-31) ──

  /**
   * A new token for the lanework-control server registered in an OpenCode
   * folder, and the endpoint; null for a worker's folder or before the
   * control server listens. It answers nothing alone ({@link callerOf}).
   */
  mintOpenCodeFolder(
    folder: string,
  ): { endpoint: string; token: string } | null {
    if (this.deps.isWorkerFolder(folder)) return null;
    const endpoint = this.deps.endpoint();
    if (!endpoint) return null;
    const token = randomBytes(32).toString("hex");
    this.opencodeFolders.set(hash(token), folder);
    return { endpoint, token };
  }

  /** The folder token answers nothing from now on. */
  revokeOpenCodeFolder(token: string): void {
    this.opencodeFolders.delete(hash(token));
  }

  /**
   * Let an OpenCode conductor's session call lanework-control as its
   * conversation: `token` is the sessions token {@link envFor} gave it.
   *
   * @returns False when the token is not a live one.
   */
  bindOpenCode(session: string, folder: string, token: string): boolean {
    const caller = hash(token);
    if (!this.callers.has(caller)) return false;
    this.opencodeSessions.set(session, { folder, caller });
    return true;
  }

  /** The session's calls are refused from now on. */
  unbindOpenCode(session: string): void {
    this.opencodeSessions.delete(session);
  }

  // ── Calls ──

  /**
   * Run one call for `caller`; a request id seen before answers as it did.
   *
   * @throws {ControlInputError} When the call is refused.
   */
  call(
    caller: Caller,
    call: SessionCall,
    requestId: string,
  ): Promise<SessionResults[SessionAction]> {
    // One conversation's ids never answer another's.
    const key = `${keyOf(caller.project, caller.conversation() ?? "")}\0${requestId}`;
    const seen = this.requests.get(key);
    if (seen) return seen as Promise<SessionResults[SessionAction]>;
    const answer = this.run(caller, call);
    this.requests.set(key, answer);
    if (this.requests.size > REQUESTS_MAX)
      this.requests.delete(this.requests.keys().next().value as string);
    // A refusal may be fixed and sent again under the same id.
    answer.catch(() => this.requests.delete(key));
    return answer;
  }

  private async run(
    caller: Caller,
    call: SessionCall,
  ): Promise<SessionResults[SessionAction]> {
    // Any conversation the app started may save a conductor: it is the
    // user's own, and nothing runs until they open it (PD-04).
    if (call.action === "conductors.create")
      return this.createConductor(caller, call.input);
    // Any conversation may ask which models a proposal may name (FE-156);
    // a conductor's own also gets its workers and how its runs went.
    if (call.action === "models.list") return this.models(caller, call.input);
    // PD-06: who may message whom is the messaging deps' to decide.
    if (
      call.action === "conversations.list" ||
      call.action === "conversations.message"
    ) {
      const conversation = caller.conversation();
      if (!conversation)
        refuse("This conversation has no id yet. Try again in a moment.");
      const messaging = this.deps.messaging;
      if (!messaging) refuse("Messaging is not available here.");
      try {
        return call.action === "conversations.list"
          ? await messaging.list(caller.project, conversation)
          : await messaging.send(caller.project, conversation, call.input);
      } catch (error) {
        refuse(error instanceof Error ? error.message : String(error));
      }
    }
    // Any conversation may read back its own thread (BE-03).
    if (call.action === "thread.read") {
      const conversation = caller.conversation();
      if (!conversation)
        refuse("This conversation has no id yet. Try again in a moment.");
      if (!this.deps.readThread) refuse("thread.read is not available here.");
      try {
        return await this.deps.readThread(
          caller.project,
          conversation,
          call.input,
        );
      } catch (error) {
        refuse(error instanceof Error ? error.message : String(error));
      }
    }
    // FE-172: only a self-paced routine's run sets its own pace; the
    // routines runner knows which conversation that is.
    if (call.action === "loop.next" || call.action === "loop.stop") {
      const conversation = caller.conversation();
      if (!conversation)
        refuse("This conversation has no id yet. Try again in a moment.");
      const loop = this.deps.loop;
      if (!loop) refuse("Routines are not available here.");
      try {
        return call.action === "loop.next"
          ? loop.next(caller.project, conversation, call.input)
          : loop.stop(caller.project, conversation, call.input);
      } catch (error) {
        refuse(error instanceof Error ? error.message : String(error));
      }
    }
    const memory =
      call.action === "memory.read" ||
      call.action === "memory.append" ||
      call.action === "memory.write";
    const conductor = await this.conductorOf(
      caller,
      memory
        ? "Only a conductor's own conversation has a memory. Keep what matters in this conversation, or ask the user to hand the work to a conductor."
        : call.action.startsWith("chain.")
          ? "Only a conductor's own conversation can run session chains. Do the work here, or ask the user to hand it to a conductor."
          : "Only a conductor's own conversation can start sessions. Do the work here, or ask the user to hand it to a conductor.",
    );
    // FE-218: the Assistant's profile of the user, its own and no one else's.
    if (
      (call.action === "memory.append" || call.action === "memory.write") &&
      call.input.about
    ) {
      const profile = this.deps.profile;
      const lead = await this.deps
        .leadOf?.(conductor.project, conductor.id)
        .catch(() => null);
      if (!profile || !lead?.assistant)
        refuse(
          'Only the project\'s Assistant remembers the user: leave "about" out to keep it in your notes for this project.',
        );
      const written = await refusing(() =>
        call.action === "memory.append"
          ? profile.append(call.input.text)
          : profile.write(
              call.input.notes,
              { expectedProfileUpdatedAt: call.input.notesUpdatedAt },
              true,
            ),
      );
      return {
        notesLength: written.profileLength,
        updatedAt: written.updatedAt,
        // The profile's own version: what its next write must carry.
        notesUpdatedAt: written.updatedAt,
      };
    }
    // FE-222: notes the user turned off are neither kept nor read back; the
    // ledger and runs stay.
    if (memory) {
      const lead = await this.deps
        .leadOf?.(conductor.project, conductor.id)
        .catch(() => null);
      if (lead && !remembersOn(lead)) {
        if (call.action !== "memory.read")
          refuse(
            "The user turned off your notes on this project: nothing was kept. Keep what matters in this conversation.",
          );
        return this.readMemory(conductor, true);
      }
    }
    switch (call.action) {
      case "sessions.start":
        return this.start(conductor, call.input);
      case "sessions.list":
        return this.list(conductor);
      case "sessions.read":
        return this.read(conductor, call.input);
      case "sessions.send":
        return this.send(conductor, call.input);
      case "sessions.access":
        return this.access(conductor, call.input);
      case "sessions.answer":
        return this.answer(conductor, call.input);
      case "memory.read":
        return this.readMemory(conductor);
      case "memory.append":
        return refusing(() =>
          this.deps.memory.appendNotes(
            conductor.project,
            conductor.id,
            call.input.text,
          ),
        );
      case "memory.write":
        return refusing(() =>
          this.deps.memory.writeNotes(
            conductor.project,
            conductor.id,
            call.input.notes,
            { expectedNotesUpdatedAt: call.input.notesUpdatedAt },
          ),
        );
      case "chain.start":
        return this.chains.start(conductor, call.input);
      case "chain.get":
        return this.chains.get(conductor, call.input.chainId);
      case "chain.continue":
        return this.chains.continue(
          conductor,
          call.input.chainId,
          call.input.extraRounds,
        );
      case "chain.stop":
        return this.chains.stopFor(conductor, call.input.chainId);
      // BE-21: answered in `index.ts` before they reach here.
      case "conductors.stop":
      case "conductors.reset":
      case "conductors.update":
      // FE-234: its routines, answered there too.
      case "routines.list":
      case "routines.create":
      case "routines.update":
      case "routines.set_enabled":
        refuse(
          "Only the project's Assistant may stop, reset or edit a conductor, or manage routines.",
        );
    }
  }

  /** `models.list`: the catalog, or the conductor's own workers. */
  private async models(
    caller: Caller,
    input: SessionInputs["models.list"],
  ): Promise<SessionResults["models.list"]> {
    const conductor = await this.conductorOf(caller, "").catch(() => null);
    await Promise.all(
      (["codex", "opencode"] as const)
        .filter((agent) => this.enabled(agent))
        .map((agent) => this.deps.knowModels?.(agent).catch(() => {})),
    );
    const [lead, memory] = conductor
      ? await Promise.all([
          this.deps.leadOf?.(conductor.project, conductor.id) ?? null,
          this.deps.memory
            .read(conductor.project, conductor.id)
            .catch(() => null),
        ])
      : [null, null];
    return modelsListing({
      input,
      catalog: allModels(),
      lead: lead ?? null,
      runs: memory?.runs ?? [],
      instances: (await this.deps.instances?.().catch(() => [])) ?? [],
      enabled: (agent) => this.enabled(agent),
    });
  }

  /** Whether `agent`'s harness is enabled (FE-202). */
  private enabled(agent: ConversationAgent): boolean {
    return this.deps.harnessEnabled?.(agent) ?? true;
  }

  /**
   * Save a conductor of the caller's project. Its project is the token's,
   * never one the agent names; agent, model and effort default to the
   * caller's own.
   */
  private async createConductor(
    caller: Caller,
    input: SessionInputs["conductors.create"],
  ): Promise<SessionResults["conductors.create"]> {
    const { project } = caller;
    const conversation = caller.conversation();
    const folder = await this.deps.folderOf(project).catch(() => null);
    if (!folder)
      refuse(
        "This project has no folder on this machine any more. Link it again in Lanework, then retry.",
      );
    const callerAgent = conversation
      ? (this.deps.engines().pending(project, conversation)?.agent ??
        (await this.deps.agentOf(folder, conversation).catch(() => null)) ??
        "claude")
      : null;
    const mine = conversation
      ? await this.settingsOf(conversation, callerAgent ?? "claude")
      : DEFAULT_SETTINGS;
    // An OpenCode caller's conductor defaults to Claude unless it names
    // "opencode" (BE-31: a conductor may run there; Antigravity is named
    // too). FE-202: the other one when that harness
    // is disabled and the other is not.
    const usual = callerAgent === "codex" ? "codex" : "claude";
    const other = usual === "codex" ? "claude" : "codex";
    const agent =
      input.agent ??
      (!this.enabled(usual) && this.enabled(other) ? other : usual);
    if (!this.enabled(agent)) refuse(harnessDisabledMessage(agent));
    const same = callerAgent === agent;
    const base = settingsFor(agent, same ? mine : DEFAULT_SETTINGS);
    const model = input.model ?? base.model;
    const offered = allModels().filter(
      (entry) => entry.agent === agent && !entry.legacy,
    );
    if (
      !allModels().some((entry) => entry.id === model && entry.agent === agent)
    )
      refuse(
        `model "${model}" is not a ${agent} model Lanework offers. Use one of: ${offered
          .map((entry) => entry.id)
          .join(", ")}`,
      );
    // NOTE: Never more than the caller may do without asking, as with
    // sessions.start: a conversation cannot hand a looser mode to the
    // conductor it saves.
    const permission = input.permission ?? null;
    if (
      permission &&
      PERMISSIONS.indexOf(permission) > PERMISSIONS.indexOf(mine.permission)
    )
      refuse(
        `permission "${permission}" allows more than this conversation's own "${mine.permission}". Leave it out, or ask the user to set it in the conductor's settings.`,
      );
    let lead: TeamLead;
    try {
      lead = await this.deps.createConductor(project, {
        name: input.name,
        icon: input.icon ?? "Robot02Icon",
        lead: {
          agent,
          model,
          effort: input.effort ?? (same ? mine.effort : null),
        },
        instructions: input.instructions ?? CONDUCTOR_INSTRUCTIONS,
        contextFiles: input.contextFiles ?? [],
        workers: [...CONDUCTOR_DEFAULTS.workers],
        maxWorkers: CONDUCTOR_DEFAULTS.maxWorkers,
        checks: [...CONDUCTOR_DEFAULTS.checks],
        jev: null,
        permission,
      });
    } catch (error) {
      // The store's refusals (a full project, a bad field) do not change
      // on a retry of the same call.
      refuse(error instanceof Error ? error.message : String(error));
    }
    return {
      id: lead.id,
      name: lead.name,
      icon: lead.icon,
      agent: lead.lead.agent as ConductorAgent,
      model: lead.lead.model,
      effort: lead.lead.effort,
      contextFiles: lead.contextFiles,
      permission: lead.permission,
    };
  }

  /** The caller as a conductor, or refused with `refusal`. */
  private async conductorOf(
    caller: Caller,
    refusal: string,
  ): Promise<Conductor> {
    const conversation = caller.conversation();
    if (!conversation)
      refuse("This conversation has no id yet. Try again in a moment.");
    const { project } = caller;
    const agent =
      this.deps.engines().pending(project, conversation)?.agent ??
      (await this.deps
        .agentOf(await this.deps.folderOf(project), conversation)
        .catch(() => null)) ??
      "claude";
    const id = await this.deps
      .conductorOf(project, agent, conversation)
      .catch(() => null);
    if (!id) refuse(refusal);
    return { project, conversation, agent, id };
  }

  /**
   * The conductor's sessions in its project, oldest first: every launch of
   * its lead, and an old one only its conversation names. Each one it
   * reaches reports to this conversation from now on.
   */
  private async mine(conductor: Conductor): Promise<Launch[]> {
    await this.adopt();
    const out: Launch[] = [];
    let moved = false;
    for (const launch of await this.all()) {
      if (launch.project !== conductor.project) continue;
      if (!launch.conductorId && launch.conductor === conductor.conversation) {
        // Saved before FE-128, by the conversation calling now.
        launch.conductorId = conductor.id;
        this.unresolved.delete(launch);
        moved = true;
      }
      if (launch.conductorId !== conductor.id) continue;
      if (launch.conductor !== conductor.conversation) {
        // A Reset gave the conductor a new conversation: it hears now.
        launch.conductor = conductor.conversation;
        launch.conductorAgent = conductor.agent;
        moved = true;
      }
      out.push(launch);
    }
    if (moved) await this.save();
    return out;
  }

  /**
   * The sessions conductor `conductorId` started in `project`, oldest
   * first, whatever conversation of it started them.
   */
  async sessionsOf(project: string, conductorId: string): Promise<string[]> {
    await this.adopt();
    return (await this.all())
      .filter(
        (launch) =>
          launch.project === project && launch.conductorId === conductorId,
      )
      .map((launch) => launch.session);
  }

  /**
   * Before Stop ends a conductor's engines: no turn of its sessions is
   * watched any more, and no report goes to `conversations`, or to any
   * conversation its sessions report to, until that one runs again. The
   * reports owed stay owed: its next turn's end hands them over. The memory
   * still hears each session's end.
   */
  async hold(
    project: string,
    conductorId: string,
    conversations: readonly string[],
  ): Promise<void> {
    await this.adopt();
    for (const conversation of conversations)
      this.held.add(keyOf(project, conversation));
    // FE-223: nor does a start waiting on the user.
    this.dropPaidStarts(project, conductorId);
    // FE-180: no chain starts its next step behind the Stop.
    await this.chains
      .stopAllOf(project, conductorId)
      .catch((error: unknown) =>
        console.error("Unable to stop a conductor's chains", error),
      );
    let moved = false;
    for (const launch of await this.all()) {
      if (launch.project !== project || launch.conductorId !== conductorId)
        continue;
      this.held.add(keyOf(project, launch.conductor));
      const key = keyOf(project, launch.session);
      if (!this.watches.delete(key) && !launch.notify) continue;
      launch.notify = null;
      moved = true;
    }
    if (moved) await this.save();
  }

  /**
   * Hand every launch saved before FE-128 to the conductor its conversation
   * is bound to now, and save what moved. Main runs it once at startup, so
   * a Reset after an upgrade does not cut a conductor off its old sessions;
   * {@link mine} runs it again for any it could not place then.
   */
  adopt(): Promise<void> {
    this.adopting ??= (async () => {
      let moved = false;
      const open = (await this.all()).filter(
        (launch) => !launch.conductorId && !this.unresolved.has(launch),
      );
      // NOTE: Lookups only: asked a few at a time, applied in order.
      const ids = await inPool(open, 8, (launch) =>
        this.deps
          .conductorOf(launch.project, launch.conductorAgent, launch.conductor)
          .catch(() => null),
      );
      for (const [at, launch] of open.entries()) {
        const id = ids[at];
        if (id) {
          launch.conductorId = id;
          moved = true;
        } else this.unresolved.add(launch);
      }
      if (moved) await this.save();
    })().finally(() => {
      this.adopting = null;
    });
    return this.adopting;
  }

  /**
   * The CLI and model a new session runs on: `agent` when given, else the
   * model's CLI, else the conductor's own; the model when given, else the
   * tier's on Claude (BE-15), else the conductor's own on its CLI, else that
   * CLI's default.
   *
   * NOTE: BE-15/D3: a Claude session with no model, specialist or instance
   * runs the standard tier (Sonnet), or the one `tier` names; only the
   * sessions a conductor starts, never the conductor or the Assistant.
   */
  private async pickModel(
    conductor: Conductor,
    base: ComposerSettings,
    asked: SessionInputs["sessions.start"],
    role: TeamLeadWorker | null = null,
  ): Promise<{
    agent: ConversationAgent;
    model: string;
    /** The tier that picked the model; null when none did. */
    tier: Tier | null;
    /** The tier's effort; null when no tier picked the model. */
    effort: Effort | null;
  }> {
    if (role && asked.tier)
      refuse(
        `specialist "${role.role}" fixes its model, so it takes no "tier". Leave "tier" out, or start without a specialist.`,
      );
    // NOTE: A specialist fixes its agent and model (FE-179): naming others
    // is refused rather than ignored, so the conductor learns it cannot swap
    // a specialist's model.
    if (role) {
      if (asked.agent && asked.agent !== role.agent)
        refuse(
          `specialist "${role.role}" runs on ${AGENT_LABELS[role.agent]}: leave "agent" out, or start without a specialist to use ${AGENT_LABELS[asked.agent]}.`,
        );
      if (asked.model && asked.model !== role.model)
        refuse(
          `specialist "${role.role}" runs on model "${role.model}" and a specialist cannot change its model. Leave "model" out, or start without a specialist.`,
        );
    }
    const input: { agent?: ConversationAgent; model?: string } = role
      ? { agent: role.agent, model: role.model }
      : asked;
    const agent =
      input.agent ??
      (input.model ? agentOfModel(input.model) : conductor.agent);
    // FE-202: no new session on a disabled harness.
    if (!this.enabled(agent)) refuse(harnessDisabledMessage(agent));
    await this.deps.knowModels?.(agent, input.model).catch(() => {});
    const offered = () =>
      allModels()
        .filter((entry) => entry.agent === agent && !entry.legacy)
        .map((entry) => entry.id)
        .join(", ");
    if (input.model && agentOfModel(input.model) !== agent)
      refuse(
        `model "${input.model}" is not a ${AGENT_LABELS[agent]} model. Leave it out for ${AGENT_LABELS[agent]}'s default, or use one of: ${offered()}`,
      );
    // A named model or a specialist's wins; an instance alone keeps the
    // old default unless a tier is asked for.
    const tier: Tier | null =
      role || input.model
        ? null
        : (asked.tier ?? (asked.instance ? null : "standard"));
    const tiered = tier ? DEFAULT_TIERS[tier] : null;
    if (tiered && tiered.agent !== agent) {
      if (asked.tier)
        refuse(
          `"tier" picks a ${AGENT_LABELS[tiered.agent]} model, but this session runs on ${AGENT_LABELS[agent]}. Leave "tier" out, or name the model.`,
        );
    } else if (tiered)
      return {
        agent,
        model: tiered.model,
        tier,
        effort: tiered.effort,
      };
    const model = input.model ?? settingsFor(agent, base).model;
    if (!model)
      refuse(
        `Lanework does not know ${AGENT_LABELS[agent]}'s models yet. Pass "model" as provider/model, or try again in a moment.`,
      );
    if (
      !allModels().some((entry) => entry.id === model && entry.agent === agent)
    )
      refuse(
        `model "${model}" is not a ${AGENT_LABELS[agent]} model Lanework offers. Use one of: ${offered()}`,
      );
    return { agent, model, tier: null, effort: null };
  }

  /**
   * The instance `id` names (FE-197/D7).
   *
   * @throws {ControlInputError} When it names none.
   */
  private namedInstance(id: string): HarnessInstance {
    const source = this.deps.harnessInstances;
    if (!source) refuse("Harness instances are not available here.");
    const found = source.find(id);
    if (!found)
      refuse(
        `Unknown harness instance "${id}". Use one of models_list's instances: ${
          source
            .all()
            .map((each) => each.id)
            .join(", ") || "none"
        }`,
      );
    return found;
  }

  /**
   * Refuse an instance that is not signed in: a session on it would only
   * fail at its first turn.
   *
   * @throws {ControlInputError} When it is not.
   */
  private async mustBeSignedIn(instance: HarnessInstance): Promise<void> {
    const check = this.deps.harnessInstances?.signedIn;
    if (!check || (await check(instance))) return;
    refuse(
      `instance "${instance.id}" (${instance.displayName}) is not signed in. Ask the user to sign it in (Settings › Harness › ${AGENT_LABELS[instance.harness]}), or leave "instance" out for the default.`,
    );
  }

  /**
   * The instance a new session on `agent` starts on (FE-197/D7): `named`'s
   * id, else the agent's default (after the conductor's own, see
   * {@link conductorInstance}), never the user's last pick, so a
   * conductor's sessions stay predictable. Null for OpenCode, which has
   * none.
   *
   * @throws {ControlInputError} When `named` is another agent's.
   */
  private instanceOn(
    named: HarnessInstance | null,
    agent: ConversationAgent,
  ): string | null {
    if (named && named.harness !== agent)
      refuse(
        `instance "${named.id}" (${named.displayName}) runs ${AGENT_LABELS[named.harness]}, but this session runs on ${AGENT_LABELS[agent]}. Name a ${AGENT_LABELS[agent]} instance, or leave "instance" out for its default.`,
      );
    if (named) return named.id;
    return agent === "opencode" ? null : defaultInstanceId(agent);
  }

  /**
   * The account a conductor keeps for its own conversation (FE-197), for a
   * session on the same CLI that names none: so a conductor on "Personal"
   * spends Personal's quota. Null when it keeps none, it is another CLI's,
   * gone, or not signed in: the session then runs on the default.
   */
  private async conductorInstance(
    conductor: Conductor,
    agent: ConversationAgent,
  ): Promise<string | null> {
    const source = this.deps.harnessInstances;
    if (!source || agent === "opencode") return null;
    const lead = await this.deps
      .leadOf?.(conductor.project, conductor.id)
      .catch(() => null);
    const found = lead?.instance ? source.find(lead.instance) : null;
    if (!found || found.harness !== agent) return null;
    if (source.signedIn && !(await source.signedIn(found))) return null;
    return found.id;
  }

  /**
   * The conductor's specialist `name` (its worker with that role, FE-179),
   * case-insensitive.
   *
   * @throws {ControlInputError} Naming the specialists it has, when none
   *   matches.
   */
  private async roleOf(
    conductor: Conductor,
    name: string,
  ): Promise<TeamLeadWorker> {
    const lead = conductor.id
      ? await this.deps
          .leadOf?.(conductor.project, conductor.id)
          .catch(() => null)
      : null;
    const roles = (lead?.workers ?? []).filter((worker) => worker.role);
    const wanted = name.toLowerCase();
    const found = roles.find((worker) => worker.role?.toLowerCase() === wanted);
    if (found) return found;
    refuse(
      roles.length
        ? `specialist "${name}" is not one of yours. Your specialists: ${roles.map((worker) => worker.role).join(", ")}.`
        : `specialist "${name}" is not one of yours: this conductor has no specialists. Leave "specialist" out.`,
    );
  }

  /** How many of the conductor's (newest) sessions work now. */
  private async workingCount(conductor: ChainConductor): Promise<number> {
    const engines = this.deps.engines();
    const states = await inPool(
      (await this.mine(conductor)).slice(-SESSIONS_LIST_MAX),
      8,
      (launch) => engines.state(conductor.project, launch.session),
    );
    return states.filter(
      (state) => state.state === "running" || state.state === "starting",
    ).length;
  }

  /**
   * `sessions.start`, and each step of a chain (`chainId`, FE-180): a
   * step's session is marked with its chain, which hears its end.
   *
   * @param approved The user allowed it on its card (FE-223): a specialist
   *   that asks before starting starts now.
   */
  private async start(
    conductor: Conductor,
    input: SessionInputs["sessions.start"],
    chainId?: string,
    approved = false,
  ): Promise<SessionResults["sessions.start"]> {
    const { project } = conductor;
    const engines = this.deps.engines();
    const working = await this.workingCount(conductor);
    if (working >= SESSIONS_RUNNING_MAX)
      refuse(
        `${working} of your sessions are still working, the most at once. Wait for one to finish, or follow one up with sessions.send.`,
      );
    const role = input.role ? await this.roleOf(conductor, input.role) : null;
    const base = await this.settingsOf(conductor.conversation, conductor.agent);
    // FE-197/D7: an instance named without an agent or model picks its
    // agent; a role's agent stays its own.
    const named = input.instance ? this.namedInstance(input.instance) : null;
    const picked = await this.pickModel(
      conductor,
      base,
      named && !role && !input.agent && !input.model
        ? { ...input, agent: named.harness }
        : input,
      role,
    );
    const { agent, model, tier, effort } = picked;
    if (named) await this.mustBeSignedIn(named);
    const instance = named
      ? this.instanceOn(named, agent)
      : ((await this.conductorInstance(conductor, agent)) ??
        this.instanceOn(null, agent));
    // NOTE: The conductor's own permission mode, never another: a session
    // it starts may not do more without asking than the conductor may.
    const settings = checkSettings({
      ...settingsFor(agent, base),
      model,
      // A role's own effort wins; the caller's fills in where it has none,
      // then the tier's (BE-15).
      effort: role?.effort ?? input.effort ?? effort ?? base.effort,
      // The conductor's fast mode is for its own model, not a tier's.
      fast: agent === conductor.agent && !tier ? base.fast : false,
    });
    if (!settings) refuse(`model "${model}" cannot run with these settings.`);
    // NOTE: FE-223: checked above first, so a bad call is refused now
    // rather than after the user allowed it. Under every permission mode,
    // bypass too: it spends the user's money, which no mode answers for. A
    // chain's step has its own card, so it is not asked twice.
    if (role?.paid && !chainId && !approved)
      return this.askPaidStart(conductor, input, role.role ?? "", agent, model);
    const folder = await this.deps.folderOf(project);
    const asked = input.taskId
      ? `Work on ${input.taskId}.\n\n${input.prompt}`
      : input.prompt;
    const text = withSummary(
      input.summary,
      role ? `${await roleBlock(role, folder)}\n\n${asked}` : asked,
    );
    const out = outgoing(text, settings);
    // FE-227/D1: a session gets only the connectors its call names, of the
    // ones its conductor may use; none when it names none. Fixed when its
    // process starts: the first one's rule travels with the first turn (a
    // new Codex conversation is named by its CLI only after its process
    // started), a later one's is read from the launch by the engine.
    // OpenCode runs on the shared service: nothing to apply. A lead that
    // cannot be read leaves the engine to ask.
    const connectors = input.connectors ?? [];
    if (agent !== "opencode") {
      const lead = await this.deps
        .leadOf?.(project, conductor.id)
        .catch(() => null);
      if (lead) {
        const rule = leadConnectorRule(lead);
        const refused = connectorsNotAllowed(rule, connectors);
        if (refused.length)
          refuse(
            `connectors ${refused.map((name) => `"${name}"`).join(", ")} are not yours to use. Name only connectors you may use, or leave "connectors" out.`,
          );
        out.connectors = sessionConnectorRule(rule, connectors);
      }
    }
    const fields: Omit<Launch, "session"> = {
      project,
      conductor: conductor.conversation,
      conductorAgent: conductor.agent,
      conductorId: conductor.id,
      agent,
      title: input.title,
      model,
      ...(tier ? { tier } : {}),
      ...(input.taskId ? { taskId: input.taskId } : {}),
      ...(role?.role ? { role: role.role } : {}),
      ...(chainId ? { chainId } : {}),
      connectors,
      ...(input.cacheTtl ? { cacheTtl: input.cacheTtl } : {}),
      createdAt: Date.now(),
    };
    const launcher: SessionLauncher = {
      conductor: conductor.id,
      project,
      userAccess: input.userAccess,
    };
    let launch: Launch;
    if (agent !== "claude") {
      const session = (
        await engines.startNamed(agent, project, folder, out, null, instance)
      ).conversation;
      // NOTE: Named only once its CLI answered: managed from that moment.
      this.deps.launching?.(session, launcher);
      launch = { ...fields, session };
      // Its first turn was submitted: the memory hears when it ends.
      this.running.add(keyOf(project, session));
      // Its first entry before any turn end can overwrite it.
      await this.note(launch, "working", "");
      if (input.notifyOnComplete) await this.watch(launch, true);
    } else {
      launch = { ...fields, session: randomUUID() };
      this.deps.launching?.(launch.session, launcher);
      if (input.cacheTtl)
        this.startingTtl.set(keyOf(project, launch.session), input.cacheTtl);
      // Watched before it starts: its turn may end before start answers.
      if (input.notifyOnComplete) this.arm(launch, false);
      this.running.add(keyOf(project, launch.session));
      await this.note(launch, "working", "");
      try {
        await engines.start(
          project,
          launch.session,
          folder,
          out,
          instance ?? defaultInstanceId("claude"),
        );
      } catch (error) {
        this.unwatch(keyOf(project, launch.session));
        this.running.delete(keyOf(project, launch.session));
        this.deps.launching?.(launch.session, null);
        await this.note(launch, "failed", "");
        throw error;
      } finally {
        // NOTE: The saved launch answers from `remember` on.
        this.startingTtl.delete(keyOf(project, launch.session));
      }
    }
    const { session } = launch;
    // The store has its row now: it answers from here on, access changes
    // included.
    await this.deps
      .register(project, agent, session, folder, launcher)
      .then(() => this.deps.launching?.(session, null))
      .catch(() => {});
    await this.deps.name(agent, session, input.title).catch(() => {});
    await this.remember(launch);
    // Unwatched, its turn may have ended before it was remembered.
    if (!input.notifyOnComplete)
      this.onState(project, session, await engines.state(project, session));
    // A request asked before it was remembered found no launch.
    await this.askedBefore(launch);
    return {
      sessionId: session,
      title: input.title,
      agent,
      model,
      notifyOnComplete: input.notifyOnComplete,
      userAccess: input.userAccess,
      ...(input.cacheTtl ? { cacheTtl: input.cacheTtl } : {}),
    };
  }

  // ── Starts waiting on the user (FE-223) ──

  /**
   * Keep a `sessions.start` on a specialist that asks before starting until
   * the user answers its card, and tell the conductor it waits.
   *
   * @throws {ControlInputError} When the conductor has
   *   {@link PAID_STARTS_MAX} waiting already.
   */
  private askPaidStart(
    conductor: Conductor,
    input: SessionInputs["sessions.start"],
    specialist: string,
    agent: ConversationAgent,
    model: string,
  ): SessionAwaitingUser {
    const waiting = [...this.paidStarts.values()].filter(
      (entry) =>
        entry.conductor.project === conductor.project &&
        entry.conductor.id === conductor.id,
    );
    if (waiting.length >= PAID_STARTS_MAX)
      refuse(
        `${waiting.length} of your starts already wait on the user's approval, the most at once (${waiting.map((entry) => entry.id).join(", ")}). Wait until they answer.`,
      );
    const entry: PaidStart = {
      id: `ps_${randomBytes(8).toString("hex")}`,
      conductor,
      input,
      specialist,
      agent,
      model,
      createdAt: Date.now(),
    };
    this.paidStarts.set(entry.id, entry);
    this.paidStartChanged(entry);
    return {
      status: "awaiting-user",
      approvalId: entry.id,
      title: input.title,
      specialist,
      agent,
      model,
      notifyOnComplete: input.notifyOnComplete,
      userAccess: input.userAccess,
      ...(input.cacheTtl ? { cacheTtl: input.cacheTtl } : {}),
      message: `Not started: specialist "${specialist}" asks the user before starting, since it spends paid credits. It waits on their approval in Lanework, on a card in this chat, and you cannot approve it. Tell the user it waits on them, then go on with other work: Lanework tells you once they allow or deny it. Do not call sessions_start for it again.`,
    };
  }

  /** A conductor conversation's starts waiting on the user, oldest first. */
  paidStartsOf(project: string, conversation: string): PaidStartInfo[] {
    return [...this.paidStarts.values()]
      .filter(
        (entry) =>
          entry.conductor.project === project &&
          entry.conductor.conversation === conversation,
      )
      .sort((a, b) => a.createdAt - b.createdAt)
      .map((entry) => this.paidStartInfo(entry));
  }

  /** Every start of a project waiting on the user, for its Assistant. */
  paidStartsIn(project: string): PaidStartInfo[] {
    return [...this.paidStarts.values()]
      .filter((entry) => entry.conductor.project === project)
      .sort((a, b) => a.createdAt - b.createdAt)
      .map((entry) => this.paidStartInfo(entry));
  }

  /**
   * The user's answer to a start's card: Allow starts it as `sessions.start`
   * would have, deny drops it. The page's IPC calls it, never a control
   * action, so a conductor cannot approve its own.
   *
   * @throws When it no longer waits, or (on Allow) it cannot start.
   */
  async answerPaidStart(
    project: string,
    approvalId: string,
    allow: boolean,
  ): Promise<PaidStartAnswer> {
    const entry = this.paidStarts.get(approvalId);
    if (!entry || entry.conductor.project !== project)
      throw new Error(
        "This start no longer waits on you: it was answered already, or Lanework restarted since.",
      );
    // NOTE: Taken out before anything is awaited: a second click finds
    // nothing, so it never starts twice.
    this.paidStarts.delete(approvalId);
    this.paidStartChanged(entry);
    const named = `"${entry.input.title}" on specialist "${entry.specialist}" (${entry.id})`;
    if (!allow) {
      this.tellPaidStart(
        entry,
        `The user denied ${named}: it was not started. Do not start it again unless they ask.`,
      );
      return { approvalId, allowed: false, sessionId: null };
    }
    let started: SessionResults["sessions.start"];
    try {
      started = await this.start(entry.conductor, entry.input, undefined, true);
    } catch (error) {
      const why = error instanceof Error ? error.message : String(error);
      this.tellPaidStart(
        entry,
        `The user allowed ${named}, but it could not start: ${why}`,
      );
      throw new Error(`“${entry.input.title}” could not start: ${why}`);
    }
    if (!("sessionId" in started))
      throw new Error(`“${entry.input.title}” could not start.`);
    // NOTE: A watched start is heard at its turn's end, as any session's:
    // telling it now too would cost the conductor a turn for nothing.
    if (!entry.input.notifyOnComplete)
      this.tellPaidStart(
        entry,
        `The user allowed ${named}: it started as session ${started.sessionId}. Lanework does not tell you when its turn ends (notifyOnComplete was false); read it with sessions_read.`,
      );
    return { approvalId, allowed: true, sessionId: started.sessionId };
  }

  /** Drop a conductor's starts waiting on the user: its Stop ends them. */
  private dropPaidStarts(project: string, conductorId: string): void {
    for (const entry of [...this.paidStarts.values()]) {
      if (
        entry.conductor.project !== project ||
        entry.conductor.id !== conductorId
      )
        continue;
      this.paidStarts.delete(entry.id);
      this.paidStartChanged(entry);
    }
  }

  private paidStartInfo(entry: PaidStart): PaidStartInfo {
    return {
      approvalId: entry.id,
      project: entry.conductor.project,
      conductorConversation: entry.conductor.conversation,
      specialist: entry.specialist,
      agent: entry.agent,
      model: entry.model,
      title: entry.input.title,
      prompt: entry.input.prompt,
      createdAt: entry.createdAt,
    };
  }

  private paidStartChanged(entry: PaidStart): void {
    this.deps.emitChain?.({
      type: "paid-start",
      project: entry.conductor.project,
      conductorConversation: entry.conductor.conversation,
      approvalId: entry.id,
    });
  }

  /**
   * Owe the conductor one line on its start's answer, through the report
   * line: a busy conductor hears at its next idle.
   */
  private tellPaidStart(entry: PaidStart, line: string): void {
    const { project, conversation, agent } = entry.conductor;
    // NOTE: The chains' notice line carries it: one queue per conductor
    // conversation, handed over with its sessions' reports.
    this.oweChainNotice(project, conversation, {
      key: `${entry.id}\0answer`,
      agent,
      render: () =>
        `<${SESSIONS_TAG}>\nLanework adds this note: the user did not write it and does not see it. ${line}\n</${SESSIONS_TAG}>`,
      delivered: () => {},
    });
  }

  private async list(
    conductor: Conductor,
  ): Promise<SessionResults["sessions.list"]> {
    const mine = (await this.mine(conductor))
      .slice(-SESSIONS_LIST_MAX)
      .reverse();
    const sessions: SessionSummary[] = await inPool(
      mine,
      8,
      async (launch) => ({
        sessionId: launch.session,
        title: launch.title,
        agent: launch.agent,
        model: launch.model,
        status: await this.status(launch.project, launch.session),
        notifyOnComplete: this.watches.has(
          keyOf(launch.project, launch.session),
        ),
        createdAt: launch.createdAt,
      }),
    );
    return { sessions };
  }

  /**
   * `memory.read`'s answer: the memory, with its notes version, and for the
   * project's Assistant the profile of the user too, read fresh (BE-62).
   * `notesOff`: the user turned the notes off, so they read empty.
   */
  private async readMemory(
    conductor: Conductor,
    notesOff = false,
  ): Promise<SessionResults["memory.read"]> {
    const memory = await refusing(() =>
      this.deps.memory.read(conductor.project, conductor.id),
    );
    const read = notesOff ? { ...memory, notes: "" } : memory;
    const store = this.deps.profile;
    if (!store) return read;
    const lead = await this.deps
      .leadOf?.(conductor.project, conductor.id)
      .catch(() => null);
    if (!lead?.assistant) return read;
    const profile = await refusing(() => store.read());
    return {
      ...read,
      profile: {
        // The user turned it off: not read back, as it is not in the prompt.
        text: profile.enabled ? profile.text : "",
        profileUpdatedAt: profile.updatedAt ?? 0,
      },
    };
  }

  private async read(
    conductor: Conductor,
    input: SessionInputs["sessions.read"],
  ): Promise<SessionResults["sessions.read"]> {
    const launch = await this.own(conductor, input.sessionId);
    const turns = await this.turnsOf(launch);
    const max = input.maxChars || READ_CHARS_DEFAULT;
    return {
      sessionId: launch.session,
      title: launch.title,
      status: await this.status(launch.project, launch.session),
      exchanges: exchangesOf(turns)
        .slice(-input.limit)
        .map((entry) => ({
          prompt: cut(entry.prompt, max),
          reply: cut(entry.reply, max, true),
        })),
      waiting: this.deps
        .engines()
        .permissions(launch.project, this.newest(launch.session))
        .map(waitingOf),
    };
  }

  private async send(
    conductor: Conductor,
    input: SessionInputs["sessions.send"],
  ): Promise<SessionResults["sessions.send"]> {
    const launch = await this.own(conductor, input.sessionId);
    const status = await this.status(launch.project, launch.session);
    if (status === "working")
      refuse(
        `Session ${launch.session} is still working. Send it a follow-up once it is idle.`,
      );
    if (status === "waiting")
      refuse(
        (await this.deps.userMayAct(launch.session))
          ? `Session ${launch.session} is waiting for the user to answer a permission request. Send it a follow-up once it is idle.`
          : `Session ${launch.session} waits on you to answer a permission request. sessions.read lists it; answer it with sessions.answer.`,
      );
    if (status === "terminal")
      refuse(
        `Session ${launch.session} is open in a terminal, which Lanework cannot send to. Ask the user to continue it there.`,
      );
    const engines = this.deps.engines();
    const [settings, folder] = await Promise.all([
      this.settingsOf(launch.session, launch.agent),
      this.deps.folderOf(launch.project),
    ]);
    if (input.notifyOnComplete) this.arm(launch, false);
    try {
      const next = await engines.send(
        launch.project,
        launch.session,
        folder,
        outgoing(withSummary(input.summary, input.prompt), settings),
        launch.agent,
      );
      if (next.state === "terminal")
        refuse(
          `Session ${launch.session} is open in a terminal, which Lanework cannot send to.`,
        );
    } catch (error) {
      this.unwatch(keyOf(launch.project, launch.session));
      throw error;
    }
    return {
      sessionId: launch.session,
      title: launch.title,
      submitted: true,
      notifyOnComplete: input.notifyOnComplete,
    };
  }

  /**
   * `sessions.access`: let the user work in one of the conductor's
   * sessions, or take that back. Only the conductor that started it may: a
   * session another conductor started, or the user did, is not its to open.
   */
  private async access(
    conductor: Conductor,
    input: SessionInputs["sessions.access"],
  ): Promise<SessionResults["sessions.access"]> {
    const launch = await this.own(
      conductor,
      input.sessionId,
      `Session ${input.sessionId} is not one you started, so who may work in it is not yours to change. sessions.list shows yours.`,
    );
    if (
      !this.deps.setUserAccess(launch.agent, launch.session, input.userAccess)
    )
      refuse(
        `Lanework no longer has session ${launch.session}. sessions.list shows the ones it still has.`,
      );
    // NOTE: A request asked while the user had access was theirs, so the
    // conductor was never told: now it is the conductor's, it is told. One
    // granted is left to `flush`, which drops what the user answers now.
    if (!input.userAccess) await this.askedBefore(launch);
    this.deps.accessChanged?.(launch.project, launch.session, input.userAccess);
    return {
      sessionId: launch.session,
      title: launch.title,
      userAccess: input.userAccess,
    };
  }

  /**
   * `sessions.answer`: allow or deny a permission request one of the
   * conductor's sessions waits on. Only the conductor that started it may,
   * and only while the user has no access: with access, the user answers
   * it. A question is the user's to answer: allow alone cannot, so only a
   * deny is taken.
   */
  private async answer(
    conductor: Conductor,
    input: SessionInputs["sessions.answer"],
  ): Promise<SessionResults["sessions.answer"]> {
    const launch = await this.own(
      conductor,
      input.sessionId,
      `Session ${input.sessionId} is not one you started, so its permissions are not yours to answer. sessions.list shows yours.`,
    );
    if (await this.deps.userMayAct(launch.session))
      refuse(
        `The user has access to session ${launch.session} and answers its permissions themselves. Leave it to them, or take access back with sessions.access first.`,
      );
    const engines = this.deps.engines();
    const native = this.newest(launch.session);
    const stale = `Session ${launch.session} does not wait on request ${input.requestId}: it was answered, or its turn ended. sessions.read lists what it waits on now.`;
    const request = engines
      .permissions(launch.project, native)
      .find((entry) => entry.id === input.requestId);
    if (!request) refuse(stale);
    if (request.questions && input.allow)
      refuse(
        `Request ${request.id} is a question (${request.tool}) that waits on an answer, which allow alone cannot give. Deny it with a message that tells the session how to go on, or give the user access with sessions.access so they answer it.`,
      );
    const answer: PermissionAnswer = input.allow
      ? { behavior: "allow" }
      : {
          behavior: "deny",
          // NOTE: Not the engine's default ("The user denied this."): the
          // user never saw it.
          message: input.message ?? "The conductor that started you denied it.",
        };
    try {
      engines.answer(launch.project, native, request.id, answer);
    } catch {
      // Answered, or the engine closed, since it was looked up.
      refuse(stale);
    }
    return {
      sessionId: launch.session,
      title: launch.title,
      requestId: request.id,
      allow: input.allow,
    };
  }

  /** The session a launch's thread runs on now: its newest. */
  private newest(session: string): string {
    return this.deps.newestOf?.(session) ?? session;
  }

  /** One of the conductor's sessions, or refused with `refusal`. */
  private async own(
    conductor: Conductor,
    session: string,
    refusal = `Session ${session} is not one you started. sessions.list shows yours.`,
  ): Promise<Launch> {
    const launch = (await this.mine(conductor)).find(
      (entry) => entry.session === session,
    );
    if (!launch) refuse(refusal);
    return launch;
  }

  private async status(
    project: string,
    session: string,
  ): Promise<SessionStatus> {
    const engines = this.deps.engines();
    const state = await engines.state(project, session);
    if (state.state === "terminal") return "terminal";
    if (engines.permissions(project, this.newest(session)).length)
      return "waiting";
    if (state.state === "running" || state.state === "starting")
      return "working";
    return state.state === "error" ? "failed" : "idle";
  }

  /** A conversation's settings: as it last ran, else its CLI's default. */
  private async settingsOf(
    conversation: string,
    agent: ConversationAgent,
  ): Promise<ComposerSettings> {
    const known =
      this.deps.engines().settingsOf(conversation) ??
      (await this.deps.storedSettings(conversation).catch(() => null));
    return settingsFor(agent, known ?? DEFAULT_SETTINGS);
  }

  private async turnsOf(
    launch: Pick<Launch, "project" | "session">,
  ): Promise<Turn[]> {
    const pending = this.deps.engines().pending(launch.project, launch.session);
    const folder = await this.deps.folderOf(launch.project);
    const read = await this.deps.read(folder, launch.session).catch(() => null);
    return read?.turns.length ? read.turns : (pending?.turns ?? []);
  }

  // ── Reports ──

  /**
   * Watch a session's turn; `started` when it is known to run already. The
   * watch is saved on the launch, so a restart still reports it.
   */
  private arm(launch: Launch, started: boolean, since = Date.now()): void {
    this.watches.set(keyOf(launch.project, launch.session), {
      launch,
      started,
    });
    launch.notify = { started, since };
    void this.save();
  }

  /** Stop watching a session's turn, on disk too. */
  private unwatch(key: string): void {
    const watch = this.watches.get(key);
    if (!watch) return;
    this.watches.delete(key);
    watch.launch.notify = null;
    void this.save();
  }

  /** Watch a session started already: its turn may have ended meanwhile. */
  private async watch(launch: Launch, started: boolean): Promise<void> {
    this.arm(launch, started);
    const engines = this.deps.engines();
    const state = await engines.state(launch.project, launch.session);
    this.onState(launch.project, launch.session, state);
    // A request asked before the watch was armed was not heard.
    await this.askedBefore(launch);
  }

  /**
   * Hear again every request `launch`'s session waits on now: one asked
   * before the session was known here, or while the user had access.
   * {@link onPermission} tells each one once.
   */
  private async askedBefore(launch: Launch): Promise<void> {
    const native = this.newest(launch.session);
    for (const request of this.deps
      .engines()
      .permissions(launch.project, native))
      await this.onPermission(launch.project, native, request);
  }

  /**
   * Owe `launch`'s conductor a report, on disk too. The watch it ends (if
   * any) is cleared in the same write, so a restart never sees both or
   * neither.
   */
  private owe(
    launch: Launch,
    error: string | null,
    cut: boolean,
    jobsDone = false,
  ): void {
    const owed: Owed = {
      error,
      cut,
      since: Date.now(),
      ...(jobsDone ? { jobsDone } : {}),
    };
    const key = keyOf(launch.project, launch.conductor);
    const list = this.reports.get(key) ?? [];
    list.push({ launch, error, cut, owed, ...(jobsDone ? { jobsDone } : {}) });
    this.reports.set(key, list);
    launch.owed = owed;
    void this.save();
  }

  /** Every engine event, as the chat's own listener hears it. */
  onEvent(event: ConversationEvent): void {
    if (typeof event.conversation !== "string") return;
    if (event.type === "permission")
      void this.onPermission(event.project, event.conversation, event.request);
    if (event.type === "permission-done") {
      // FE-180: a chain waiting on its step's request runs on.
      const session =
        this.deps.headOf?.(event.conversation) ?? event.conversation;
      const chainId = this.known(event.project, session)?.chainId;
      if (chainId) this.chains.onPermissionDone(chainId, event.project);
    }
    if (event.type !== "state") return;
    this.onState(event.project, event.conversation, event.engine);
  }

  /**
   * A session asks for a permission. Its conductor is told when the user
   * has no access, so nobody else answers it; watched or not, since
   * notifyOnComplete is about the turn's end and a request left waiting
   * stalls the session for good. Once per request ({@link told}).
   *
   * @param native The session that asks: a thread's newest, named by its
   *   head here.
   */
  private async onPermission(
    project: string,
    native: string,
    request: PermissionRequest,
  ): Promise<void> {
    const session = this.deps.headOf?.(native) ?? native;
    const key = keyOf(project, session);
    const told = `${key}\0${request.id}`;
    if (this.told.has(told) || this.telling.has(told)) return;
    // NOTE: Held before the lookups: an event repeated meanwhile is not
    // owed twice. Let go of below unless a report is owed.
    this.telling.add(told);
    let launch: Launch | undefined;
    try {
      launch =
        this.watches.get(key)?.launch ??
        (await this.all()).find(
          (entry) => entry.project === project && entry.session === session,
        );
      if (
        !launch ||
        (await this.deps.userMayAct(launch.session).catch(() => true))
      )
        launch = undefined;
    } finally {
      if (!launch) this.telling.delete(told);
    }
    if (!launch) return;
    // NOTE: A chain's step waits on its conductor through the chain
    // (FE-180), which tells it once per request; never as a session.
    if (launch.chainId) {
      this.telling.delete(told);
      this.chains.onStepPermission(
        launch.chainId,
        project,
        launch.session,
        request,
      );
      return;
    }
    const target = keyOf(project, launch.conductor);
    const list = this.reports.get(target) ?? [];
    list.push({
      launch,
      error: null,
      cut: false,
      // NOTE: Never set on the launch: `flush` clears only what is.
      owed: { error: null, cut: false, since: Date.now() },
      waiting: waitingOf(request),
    });
    this.reports.set(target, list);
    void this.flush(project, launch.conductor);
  }

  /** A request's key in {@link told} and {@link telling}. */
  private toldKey(launch: Launch, requestId: string): string {
    return `${keyOf(launch.project, launch.session)}\0${requestId}`;
  }

  /**
   * The report is still news: a turn's end always is; a request only while
   * the session waits on it and the user still cannot answer it.
   */
  private async stillOwed(report: Report): Promise<boolean> {
    const { launch, waiting } = report;
    if (!waiting) return true;
    const pending = this.deps
      .engines()
      .permissions(launch.project, this.newest(launch.session))
      .some((entry) => entry.id === waiting.requestId);
    return (
      pending && !(await this.deps.userMayAct(launch.session).catch(() => true))
    );
  }

  private onState(
    project: string,
    conversation: string,
    engine: EngineState,
  ): void {
    const key = keyOf(project, conversation);
    // A stopped conductor that runs again was sent a message: what it is
    // owed goes when that turn ends.
    if (engine.state === "running" || engine.state === "starting")
      this.held.delete(key);
    const watch = this.watches.get(key);
    // The memory hears every turn end of a session a conductor started,
    // watched or not.
    const launch = watch?.launch ?? this.known(project, conversation);
    // FE-180: a step's first events may come before its launch is known.
    if (engine.state === "running" || engine.state === "starting")
      this.chains.sawRunning(conversation);
    // NOTE: A chain hears its step first: the step is never watched, so
    // nothing below tells the conductor of it.
    if (launch?.chainId)
      this.chains.onStepState(launch.chainId, project, launch.session, engine);
    if (launch) {
      if (engine.state === "running" || engine.state === "starting")
        this.running.add(key);
      else if (engine.state === "terminal") this.running.delete(key);
      else if (this.running.delete(key) || watch?.started) {
        void this.noteEnd(launch);
        // BE-11: the CLI starts a turn of its own when a job ends.
        if (launch.jobs) void this.checkJobs();
        // A chain held back by the sessions limit may start its step now.
        if (launch.conductorId)
          this.chains.sessionEnded(project, launch.conductorId);
      }
    }
    if (watch) {
      if (engine.state === "running" || engine.state === "starting") {
        if (!watch.started) {
          watch.started = true;
          // Saved once, as it flips: not on every state event.
          if (watch.launch.notify) {
            watch.launch.notify.started = true;
            void this.save();
          }
        }
      } else if (engine.state === "terminal") this.unwatch(key);
      else if (watch.started) {
        this.watches.delete(key);
        const { launch } = watch;
        launch.notify = null;
        this.owe(
          launch,
          engine.state === "error" ? engine.message : null,
          false,
        );
        void this.flush(launch.project, launch.conductor);
      }
    }
    if (
      (engine.state === "idle" || engine.state === "error") &&
      (this.reports.has(key) || this.chainNotices.has(key))
    )
      void this.flush(project, conversation);
  }

  /**
   * Pick up, once at startup, what the app owed when it last quit (FE-133):
   * every saved report goes back in line, and every saved watch is armed
   * again. A watched session no longer running had its turn end, or cut,
   * while the app was down: it is reported as cut off. One older than
   * {@link OWED_MAX_AGE_MS}, or whose conductor is gone, is dropped. Then
   * each conductor concerned hears, if it is idle.
   *
   * Main runs it after {@link adopt}, once the engines answer state.
   */
  restore(): Promise<void> {
    this.restoring ??= (async () => {
      await this.adopt();
      const engines = this.deps.engines();
      const now = Date.now();
      const conductors = new Map<
        string,
        { project: string; conductor: string }
      >();
      let moved = false;
      for (const launch of [...(await this.all())]) {
        if (!launch.notify && !launch.owed && !launch.jobs) continue;
        const fresh = (since: number) => now - since <= OWED_MAX_AGE_MS;
        if (launch.jobs && now - launch.jobs.since > JOBS_MAX_AGE_MS) {
          launch.jobs = null;
          moved = true;
        }
        if (launch.notify && !fresh(launch.notify.since)) {
          launch.notify = null;
          moved = true;
        }
        if (launch.owed && !fresh(launch.owed.since)) {
          launch.owed = null;
          moved = true;
        }
        if (!launch.notify && !launch.owed && !launch.jobs) continue;
        // NOTE: The conductor must still exist and still hold the
        // conversation the report goes to; a Reset since then hands the
        // session to its new conversation, which reads it with
        // sessions.list.
        const id = launch.conductorId
          ? await this.deps
              .conductorOf(
                launch.project,
                launch.conductorAgent,
                launch.conductor,
              )
              .catch(() => null)
          : null;
        if (!id || id !== launch.conductorId) {
          launch.notify = null;
          launch.owed = null;
          launch.jobs = null;
          moved = true;
          continue;
        }
        const target = keyOf(launch.project, launch.conductor);
        if (launch.owed) {
          const { owed } = launch;
          const list = this.reports.get(target) ?? [];
          list.push({
            launch,
            error: owed.error,
            cut: owed.cut,
            owed,
            ...(owed.jobsDone === true ? { jobsDone: true } : {}),
          });
          this.reports.set(target, list);
          conductors.set(target, {
            project: launch.project,
            conductor: launch.conductor,
          });
        }
        if (!launch.notify) continue;
        const key = keyOf(launch.project, launch.session);
        const state = await engines
          .state(launch.project, launch.session)
          .catch(() => null);
        if (state?.state === "running" || state?.state === "starting") {
          this.arm(launch, true, launch.notify.since);
          this.running.add(key);
        } else {
          // NOTE: Its end was never seen: the app was down when it came, or
          // the restart cut the turn. Open in a terminal, it is the user's
          // now, and a watch that sees `terminal` is dropped as ever.
          launch.notify = null;
          moved = true;
          if (state && state.state !== "terminal") {
            this.owe(
              launch,
              state.state === "error" ? state.message : null,
              true,
            );
            conductors.set(target, {
              project: launch.project,
              conductor: launch.conductor,
            });
          }
        }
        // NOTE: Its ledger entry may still read `working` from before the
        // restart.
        await this.noteEnd(launch);
      }
      if (moved) await this.save();
      // BE-11: jobs a report said still run are awaited across a restart,
      // and counted now: they may have ended while the app was down.
      this.armJobs();
      void this.checkJobs();
      for (const { project, conductor } of conductors.values())
        await this.flush(project, conductor);
      // FE-180: the chains, once the launches their steps run on are read.
      await this.chains
        .restore()
        .catch((error: unknown) =>
          console.error("Unable to restore a conductor's chains", error),
        );
    })();
    return this.restoring;
  }

  /** A session some conductor started, once the launches were read. */
  /** Whether `session` is a step of one of a conductor's chains (FE-180). */
  isChainStep(project: string, session: string): boolean {
    return Boolean(this.known(project, session)?.chainId);
  }

  /**
   * The connectors session `session` may use, as its start named them
   * (FE-227/D1); undefined for one no conductor started, or saved before.
   */
  async connectorsOf(
    project: string,
    session: string,
  ): Promise<string[] | undefined> {
    await this.all();
    return this.known(project, session)?.connectors;
  }

  /**
   * The cache TTL session `session` was started with (BE-26); undefined when
   * none was named. Known from before its first process starts, which the
   * saved launch is not yet.
   */
  async cacheTtlOf(
    project: string,
    session: string,
  ): Promise<CacheTtl | undefined> {
    const starting = this.startingTtl.get(keyOf(project, session));
    if (starting) return starting;
    await this.all();
    return this.known(project, session)?.cacheTtl;
  }

  private known(project: string, session: string): Launch | undefined {
    return this.launches?.find(
      (launch) => launch.project === project && launch.session === session,
    );
  }

  // ── Memory ──

  /**
   * Write a session's ledger entry in its conductor's memory. A launch no
   * conductor can be found for is left out; a failed write is logged.
   */
  private async note(
    launch: Launch,
    status: SessionStatus,
    summary: string,
  ): Promise<void> {
    if (!launch.conductorId) await this.adopt();
    if (!launch.conductorId) return;
    await this.deps.memory
      .record(launch.project, launch.conductorId, {
        sessionId: launch.session,
        // FE-179: the ledger says which role did it; the chat's title stays.
        title: launch.role ? `${launch.title} (${launch.role})` : launch.title,
        agent: launch.agent,
        model: launch.model,
        ...(launch.taskId ? { taskId: launch.taskId } : {}),
        status,
        summary,
      })
      .catch((error: unknown) =>
        console.error("Unable to update a conductor's memory", error),
      );
  }

  /** A session's turn ended: note where it stands and its last reply. */
  private async noteEnd(launch: Launch): Promise<void> {
    try {
      const turns = await this.turnsOf(launch).catch(() => []);
      const last = [...turns].reverse().find((turn) => replyOf(turn));
      const summary = last
        ? cut(replyOf(last), MEMORY_SUMMARY_MAX - 1, true)
        : "";
      await this.note(
        launch,
        await this.status(launch.project, launch.session),
        summary,
      );
    } catch (error) {
      console.error("Unable to update a conductor's memory", error);
    }
  }

  /**
   * Owe a conductor's conversation a chain's notice (FE-180): handed over
   * with its sessions' reports, at its next idle.
   */
  private oweChainNotice(
    project: string,
    conductor: string,
    notice: ChainNotice,
  ): void {
    const key = keyOf(project, conductor);
    const list = this.chainNotices.get(key) ?? [];
    if (list.some((entry) => entry.key === notice.key)) return;
    list.push(notice);
    this.chainNotices.set(key, list);
    void this.flush(project, conductor);
  }

  /** Tell an idle conductor what its sessions did; a busy one hears later. */
  private async flush(project: string, conductor: string): Promise<void> {
    const key = keyOf(project, conductor);
    const owed = this.reports.get(key) ?? [];
    const notices = this.chainNotices.get(key) ?? [];
    if (
      (!owed.length && !notices.length) ||
      this.sending.has(key) ||
      this.held.has(key)
    )
      return;
    this.sending.add(key);
    try {
      const engines = this.deps.engines();
      const state = await engines.state(project, conductor);
      if (state.state !== "idle" && state.state !== "error") return;
      // NOTE: Taken out of line before anything is awaited: a report owed
      // meanwhile starts a new line, never one dropped here.
      const due = owed.splice(0);
      this.reports.delete(key);
      const dueNotices = notices.splice(0);
      this.chainNotices.delete(key);
      // A chain that moved on since renders nothing.
      const chainTexts: { notice: ChainNotice; text: string }[] = [];
      for (const notice of dueNotices) {
        const text = notice.render();
        if (text) chainTexts.push({ notice, text });
      }
      // A request answered, or one the user may answer now, is not news.
      const taken: Report[] = [];
      const owing = await inPool(due, 8, (report) => this.stillOwed(report));
      for (const [at, report] of due.entries()) {
        if (owing[at]) taken.push(report);
        else if (report.waiting)
          this.telling.delete(
            this.toldKey(report.launch, report.waiting.requestId),
          );
      }
      if (!taken.length && !chainTexts.length) return;
      const agent =
        taken[0]?.launch.conductorAgent ??
        chainTexts[0]?.notice.agent ??
        "claude";
      try {
        // NOTE: One turn for all of it: the chains' blocks first, as a
        // conductor's turn is told by its first block (`isConductorTurn`).
        const text = [
          ...chainTexts.map((entry) => entry.text),
          ...(taken.length ? [await this.reportTurn(taken)] : []),
        ].join("\n\n");
        const next = await engines.send(
          project,
          conductor,
          await this.deps.folderOf(project),
          outgoing(text, await this.settingsOf(conductor, agent)),
          agent,
        );
        if (next.state === "terminal")
          throw new Error("its conversation is open in a terminal");
        // NOTE: Handed over: never delivered again, after a restart either.
        // A report owed since by the same launch is left alone.
        for (const { notice } of chainTexts) notice.delivered();
        for (const report of taken) {
          if (report.launch.owed === report.owed) report.launch.owed = null;
          if (!report.waiting) continue;
          const told = this.toldKey(report.launch, report.waiting.requestId);
          this.telling.delete(told);
          this.told.add(told);
          if (this.told.size > TOLD_MAX)
            this.told.delete(this.told.values().next().value as string);
        }
        await this.save();
      } catch (error) {
        // Kept for its next idle.
        this.reports.set(key, [...taken, ...(this.reports.get(key) ?? [])]);
        if (chainTexts.length)
          this.chainNotices.set(key, [
            ...chainTexts.map((entry) => entry.notice),
            ...(this.chainNotices.get(key) ?? []),
          ]);
        console.error("Unable to tell a conductor about its sessions", error);
      }
    } finally {
      this.sending.delete(key);
    }
  }

  /** Count awaited jobs again every {@link JOBS_CHECK_MS}, while any are. */
  private armJobs(): void {
    if (this.jobsTimer || !this.launches?.some((launch) => launch.jobs)) return;
    this.jobsTimer = setInterval(() => void this.checkJobs(), JOBS_CHECK_MS);
    // Never what keeps the process alive.
    this.jobsTimer.unref?.();
  }

  /**
   * Owe a follow-up report for each launch whose awaited jobs all ended
   * (BE-11/D1), through the same line as a turn's end.
   *
   * NOTE: A launch watched again, or owed a report already, waits: that
   * report counts its jobs anew, and awaits them again if any still run.
   */
  private checkJobs(): Promise<void> {
    this.checkingJobs ??= (async () => {
      try {
        const now = Date.now();
        let moved = false;
        const awaited: Launch[] = [];
        for (const launch of this.launches ?? []) {
          if (!launch.jobs) continue;
          if (now - launch.jobs.since > JOBS_MAX_AGE_MS) {
            launch.jobs = null;
            moved = true;
          } else if (
            !launch.owed &&
            !this.watches.has(keyOf(launch.project, launch.session))
          )
            awaited.push(launch);
        }
        const counts = await inPool(awaited, 8, (launch) =>
          this.backgroundOf(launch),
        );
        for (const [at, launch] of awaited.entries()) {
          // Reported meanwhile, or still running.
          if (!launch.jobs || launch.owed || (counts[at] ?? 0) > 0) continue;
          launch.jobs = null;
          moved = true;
          this.owe(launch, null, false, true);
          void this.flush(launch.project, launch.conductor);
        }
        if (moved) await this.save();
      } catch (error) {
        console.error("Unable to count a session's background jobs", error);
      } finally {
        this.checkingJobs = null;
        if (this.jobsTimer && !this.launches?.some((launch) => launch.jobs)) {
          clearInterval(this.jobsTimer);
          this.jobsTimer = null;
        }
      }
    })();
    return this.checkingJobs;
  }

  private async reportTurn(reports: readonly Report[]): Promise<string> {
    const cli = `"$${SESSIONS_ENV.cli}"`;
    const parts: string[] = [];
    const ended = reports.filter((report) => !report.waiting);
    if (ended.length) parts.push(await this.endedPart(ended, cli));
    const waiting = reports.filter((report) => report.waiting);
    if (waiting.length) parts.push(this.waitingPart(waiting, cli));
    return `<${SESSIONS_TAG}>
Lanework adds this note: the user did not write it and does not see it. ${parts.join("\n")}
Use the lanework_control MCP tools (sessions_*, memory_read, memory_append, memory_write); if they are listed by name only, load them first (Claude: ToolSearch). Run ${cli} with the matching action (sessions.read, memory.append, …) only when those tools are truly unavailable. To keep one new fact, prefer memory_append; use memory_write only to rewrite your notes in full, and only after memory_read: pass the notesUpdatedAt it gave you (for about "you", its profile.profileUpdatedAt). A write whose version is old is refused: read again, merge, write again.
</${SESSIONS_TAG}>`;
  }

  /** The sessions waiting on a permission, one line each. */
  private waitingPart(reports: readonly Report[], cli: string): string {
    const bySession = new Map<string, { launch: Launch; tools: string[] }>();
    for (const { launch, waiting } of reports) {
      const entry = bySession.get(launch.session) ?? { launch, tools: [] };
      if (waiting) entry.tools.push(cut(waiting.tool, 80));
      bySession.set(launch.session, entry);
    }
    const lines = [...bySession.values()].map(
      ({ launch, tools }) =>
        `- ${launch.session} "${launch.title}": waits on ${tools.length === 1 ? "a permission request" : `${tools.length} permission requests`} (${[...new Set(tools)].join(", ")})`,
    );
    return `${lines.length === 1 ? "A session you started waits" : "Sessions you started wait"} on you for a permission; the user has no access, so only you can answer:
${lines.join("\n")}
Read what each asks with sessions_read (or ${cli} sessions.read), then answer it with sessions_answer (or ${cli} sessions.answer): allow only what its task needs, deny with a reason otherwise. A question cannot be allowed: deny it, or give the user access with sessions_access.`;
  }

  /** How many background tasks a Claude session still has running. */
  private async backgroundOf(launch: Launch): Promise<number> {
    const count = this.deps.backgroundRunning;
    if (!count || launch.agent !== "claude") return 0;
    try {
      const folder = await this.deps.folderOf(launch.project);
      return await count(folder, this.newest(launch.session));
    } catch {
      return 0;
    }
  }

  /** The sessions whose turn ended, with their last reply. */
  private async endedPart(
    reports: readonly Report[],
    cli: string,
  ): Promise<string> {
    const lines: string[] = [];
    const [turnsEach, jobsEach] = await Promise.all([
      inPool(reports, 8, ({ launch }) =>
        this.turnsOf(launch).catch((): Turn[] => []),
      ),
      inPool(reports, 8, ({ launch }) => this.backgroundOf(launch)),
    ]);
    let awaited = false;
    for (const [at, report] of reports.entries()) {
      const { launch, error, cut: wasCut, jobsDone } = report;
      const turns = turnsEach[at] ?? [];
      const last = [...turns].reverse().find((turn) => replyOf(turn));
      const reply = last ? quoteReply(replyOf(last), "sessions_read") : "";
      const jobs = jobsEach[at] ?? 0;
      // BE-11: what it left running is awaited, and reported once it ends.
      const jobsBefore = launch.jobs ?? null;
      launch.jobs = jobs > 0 ? { since: Date.now() } : null;
      if (jobsBefore || launch.jobs) awaited = true;
      lines.push(
        `- ${launch.session} "${launch.title}": ${wasCut ? `stopped: the app restarted while it ran; its last turn may be incomplete${error ? ` (${cut(error, 300)})` : ""}` : error ? `failed: ${cut(error, 300)}` : jobsDone ? "the background jobs it left running have ended" : "finished its turn"}`,
        reply
          ? `  Its last reply:\n<session_reply>\n${reply}\n</session_reply>`
          : "  It wrote no reply.",
        // NOTE: Its turn ended, but what it left running did not: not done.
        ...(jobs > 0
          ? [
              `  ${jobs} background ${jobs === 1 ? "job it started is" : "jobs it started are"} still running, so its work is not finished. Do not report it done yet: Lanework tells you again when ${jobs === 1 ? "it ends" : "they end"}.`,
            ]
          : []),
      );
    }
    if (awaited) {
      void this.save();
      this.armJobs();
    }
    return `${reports.length === 1 ? "A session you started has" : "Sessions you started have"} ${reports.every((report) => report.jobsDone) ? "no background jobs running any more" : "stopped"}:
${lines.join("\n")}
Review the result (sessions_read, or ${cli} sessions.read, for more), then tell the user in a few lines what was done and what is left. Do not start more work unless they asked for it.`;
  }

  // ── Storage ──

  private async all(): Promise<Launch[]> {
    if (this.launches) return this.launches;
    this.loading ??= readFile(this.deps.file, "utf8")
      .then((text) => {
        const data = JSON.parse(text) as { v?: unknown; launches?: unknown };
        return data?.v === 1 && Array.isArray(data.launches)
          ? (data.launches as (Launch & { workspace?: unknown })[])
              // NOTE: A launch saved before FE-107 names its project
              // `workspace`; it is read as `project` and saved that way.
              .map((raw) => {
                if (!raw || typeof raw !== "object") return raw;
                const { workspace, ...entry } = raw;
                // NOTE: A launch saved before FE-128 has no conductorId:
                // `adopt` finds it.
                if (
                  entry.conductorId !== undefined &&
                  (typeof entry.conductorId !== "string" ||
                    !LEAD_REF_PATTERN.test(entry.conductorId))
                )
                  delete entry.conductorId;
                if (
                  entry.taskId !== undefined &&
                  typeof entry.taskId !== "string"
                )
                  delete entry.taskId;
                if (entry.role !== undefined && typeof entry.role !== "string")
                  delete entry.role;
                if (
                  entry.chainId !== undefined &&
                  typeof entry.chainId !== "string"
                )
                  delete entry.chainId;
                // NOTE: A launch saved before FE-133 has neither: nothing
                // is watched or owed. A malformed one is read the same.
                if (!isNotify(entry.notify)) delete entry.notify;
                if (!isOwed(entry.owed)) delete entry.owed;
                if (!isJobs(entry.jobs)) delete entry.jobs;
                if (
                  entry.connectors !== undefined &&
                  !(
                    Array.isArray(entry.connectors) &&
                    entry.connectors.every((name) => typeof name === "string")
                  )
                )
                  delete entry.connectors;
                if (
                  entry.cacheTtl !== undefined &&
                  entry.cacheTtl !== "5m" &&
                  entry.cacheTtl !== "1h"
                )
                  delete entry.cacheTtl;
                return entry.project === undefined &&
                  typeof workspace === "string"
                  ? { ...entry, project: workspace }
                  : entry;
              })
              .filter(
                (entry) =>
                  typeof entry?.session === "string" &&
                  typeof entry.conductor === "string" &&
                  typeof entry.project === "string",
              )
          : [];
      })
      .catch(() => []);
    this.launches = await this.loading;
    return this.launches;
  }

  private async remember(launch: Launch): Promise<void> {
    const all = await this.all();
    all.push(launch);
    if (all.length > LAUNCHES_MAX) all.splice(0, all.length - LAUNCHES_MAX);
    await this.save();
  }

  /** Write every launch as it stands now, after any write before it. */
  private async save(): Promise<void> {
    const all = await this.all();
    const text = `${JSON.stringify({ v: 1, launches: all }, null, 2)}\n`;
    this.saving = this.saving
      .catch(() => {})
      .then(async () => {
        await mkdir(dirname(this.deps.file), { recursive: true });
        const temp = `${this.deps.file}.${process.pid}.tmp`;
        await writeFile(temp, text, { mode: 0o600 });
        await rename(temp, this.deps.file);
      });
    await this.saving.catch((error: unknown) =>
      console.error("Unable to save a conductor's sessions", error),
    );
  }
}
