// The main process's side of the terminal: starting the pty host, answering
// the panel's requests, and handing windows a port to it.
import { stat } from "node:fs/promises";
import { join } from "node:path";
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  MessageChannelMain,
  type UtilityProcess,
  utilityProcess,
} from "electron";
import type { HarnessInstance, InstanceSwitch } from "../../../shared/accounts";
import {
  imageAttachmentsTitle,
  mentionsAsNames,
  withoutAttachmentPlaceholders,
} from "../../../shared/conversation";
import type { HarnessAgent } from "../../../shared/harness";
import {
  AGENT_SESSION_LIMIT,
  type AgentFacts,
  type AgentFileMarks,
  type AgentFiles,
  type AgentPullProgress,
  type AgentPullResult,
  type AgentSession,
  type AgentUsage,
  type AgentWorkspace,
  type AgentWrite,
  type ArchivedAgentSession,
  type BackgroundTask,
  type BackgroundTaskOutput,
  type CardBrief,
  clampGeometry,
  isAgentPullList,
  isAgentSessionId,
  isAgentSessionIdOf,
  isBoardId,
  isCardBrief,
  isManaged,
  isSessionAgent,
  isTerminalAgent,
  isTerminalKind,
  type ListeningPort,
  type ReopenOffer,
  type ReopenTab,
  SESSION_AGENTS,
  type SessionLauncher,
  type SubagentTranscript,
  TERMINAL_LIMITS,
  type TerminalAgent,
  type TerminalCommand,
  type TerminalKind,
  type TerminalSession,
  terminalChannels,
  userMayAct,
} from "../../../shared/terminal";
import {
  openSessionStore,
  type SessionStore,
  sessionKey,
} from "../../session-store";
import {
  assignConversation,
  conversationInstance,
  findInstance,
  hasInstances,
  instanceEnv,
  newConversationInstance,
  onInstanceRemoval,
  registerInstanceSwitcher,
  registerTabInstanceReader,
  resolveInstance,
} from "../accounts/instances";
import { readAntigravityConversation } from "../conversation/antigravity-log";
import { sharedContextUsageStore } from "../conversation/context-usage-store";
import { reportDatabaseError } from "../database-error";
import { worktreeDirectory } from "../git/worktree-ipc";
import { assertTrustedSender, broadcast, handle } from "../ipc";
import type { KitChat, KitChatsMoved } from "../kit-socket";
import { workerFolderOf } from "../orchestration";
import { isTeamLeadKept, onTeamLeadsChanged } from "../orchestration/leads";
import { agentTabsPath, appHomeDir, sessionStorePath } from "../paths";
import {
  knownProject,
  menuBarProjects,
  movedProjectTarget,
  projectFolders,
  staleVerifyFor,
  terminalFolder,
} from "../projects";
import { onQuit } from "../quit";
import {
  allCodexRollouts,
  claudeTranscriptOf,
  healStuckBackground,
  type IngestSource,
  pullIntoStore,
} from "../sessions";
import { agentHomeDir } from "../test-seams";
import { STALE_MS, SUBAGENT_STALE_MS } from "../transcripts/activity";
import { type Watch, watchPath } from "../watch";
import { ingestSession, watchAgentActivity } from "./agent-activity";
import {
  archiveAgentTranscript,
  deleteArchivedTranscript,
  isFolderChat,
  listArchivedAgentSessions,
  unarchiveAgentTranscript,
} from "./agent-archive";
import { agentBindings } from "./agent-binding";
import { deleteAgentTranscript } from "./agent-delete";
import { factsRequest, readAgentFacts, readAgentUsage } from "./agent-facts";
import {
  agentFileMarks,
  agentFilesRequest,
  readAgentFiles,
} from "./agent-files";
import {
  bindConductor,
  conductorIn,
  importLegacyMarksOnce,
  nameSession,
  pinSession,
  releaseConductor,
  unreadSession,
} from "./agent-marks";
import { notifyAgentCompleted } from "./agent-notifications";
import { agentKey } from "./agent-sessions";
import { readAgentWorkspace } from "./agent-workspace";
import {
  backgroundRequest,
  readBackgroundTasksWithPids,
  readTaskOutput,
  stopBackgroundTask,
  taskOutputRequest,
} from "./background-tasks";
import { runOpencode } from "./opencode-cli";
import { opencodeDataDirOf, opencodeOwns } from "./opencode-sessions";
import { listPorts, stopPort } from "./ports";
import { createTabKeeper, type SavedTab, type TabKeeper } from "./reopen-tabs";
import { readSubagentTranscript, subagentRequest } from "./subagent-transcript";
import { foldThreads, type RailThreads } from "./thread-rail";
import { registerUsage, runCodex } from "./usage";

let host: UtilityProcess | null = null;
/**
 * INF-11: the updater already asked about live work before it restarts the
 * app, so `before-quit` must not ask again. Set by {@link quitForUpdate}.
 */
let updateConfirmed = false;

/**
 * The agent tabs to reopen after a restart (FE-183); made by
 * {@link registerTerminal}.
 */
let tabKeeper: TabKeeper | null = null;

/**
 * Let the next quit through without the "terminals still running" prompt.
 *
 * Saves the open agent tabs first (FE-183), then stops saving: the quit that
 * follows kills them.
 */
export async function quitForUpdate(): Promise<void> {
  updateConfirmed = true;
  await tabKeeper?.save().catch(() => undefined);
  tabKeeper?.freeze();
}
/**
 * The argument an unpackaged build forks the pty host with. `host.ts` spells
 * the same string: it cannot import this module, which is main-only.
 */
const UNPACKAGED_HOST_ARG = "--lanework-unpackaged";
let nextRequest = 1;
const runningListeners = new Set<() => void>();
export function onRunningChanged(listener: () => void): () => void {
  runningListeners.add(listener);
  return () => {
    runningListeners.delete(listener);
  };
}
const waiting = new Map<
  number,
  {
    resolve: (value: unknown) => void;
    reject: (error: Error) => void;
    timer: NodeJS.Timeout;
  }
>();

/**
 * The pty host, started on first use.
 *
 * Lazy because most sessions of this app never open a terminal, and a
 * utility process holding a native module costs memory nobody asked for.
 */
function ensureHost(): UtilityProcess {
  if (host) return host;
  // INF-05 (SW-06): the host cannot ask `app.isPackaged` itself, so main
  // tells it. Only an unpackaged host honours the test seams.
  const args = app.isPackaged ? [] : [UNPACKAGED_HOST_ARG];
  const child = utilityProcess.fork(join(__dirname, "pty-host.cjs"), args, {
    serviceName: "Lanework Terminal",
    stdio: "inherit",
  });
  child.on("message", (message: unknown) => {
    const reply = message as {
      t?: string;
      reqId?: number;
      ok?: boolean;
      value?: unknown;
      error?: string;
    } | null;
    if (reply?.t === "changed") {
      for (const listener of runningListeners) listener();
      return;
    }
    if (reply?.t !== "reply" || typeof reply.reqId !== "number") return;
    const entry = waiting.get(reply.reqId);
    if (!entry) return;
    waiting.delete(reply.reqId);
    clearTimeout(entry.timer);
    if (reply.ok) entry.resolve(reply.value);
    else entry.reject(new Error(reply.error ?? "The terminal failed"));
  });
  child.on("exit", () => {
    if (host === child) host = null;
    for (const entry of waiting.values()) {
      clearTimeout(entry.timer);
      entry.reject(new Error("The terminal host stopped."));
    }
    waiting.clear();
    // Every window's port died with it; they reconnect on the next use.
    broadcast(terminalChannels.hostExited, null);
    for (const listener of runningListeners) listener();
  });
  host = child;
  watchMoves();
  return child;
}

function request<T>(
  message: Record<string, unknown>,
  timeoutMs = 10_000,
): Promise<T> {
  const child = ensureHost();
  const reqId = nextRequest++;
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      waiting.delete(reqId);
      reject(new Error("The terminal host did not answer."));
    }, timeoutMs);
    waiting.set(reqId, {
      resolve: resolve as (value: unknown) => void,
      reject,
      timer,
    });
    child.postMessage({ ...message, reqId });
  });
}

/** A project key or session id off the wire. */
function key(value: unknown, what: string): string {
  if (typeof value !== "string" || !value.trim() || value.length > 200)
    throw new Error(`A valid ${what} is required`);
  return value;
}

/**
 * The card a new agent tab is for, with the board it is on (FE-34/D3).
 *
 * NOTE: The board is the PROJECT's own id, looked up here, never one the
 * renderer names. A page can only start an agent on the board of the project
 * it is already allowed to open a terminal for.
 *
 * @throws when the card is malformed or the project has no board.
 */
async function cardFor(
  project: string,
  value: unknown,
): Promise<CardBrief & { boardId: string; stale?: string[] }> {
  if (!isCardBrief(value)) throw new Error("Unknown card");
  const { project: known } = await knownProject(project);
  if (!isBoardId(known.id))
    throw new Error("This project has no board to take a card from.");
  // NOTE: Copied field by field, as `isCardBrief` checked them: the dial's
  // knobs (PD-08) become a CLI flag and fixed words in the host.
  const { autonomy } = value;
  // BE-33: ticked verify items whose code changed, worded in the prompt like
  // the chat start's. One git read per start; a failed one is no keys.
  const stale = await staleVerifyFor(known.id, value.card)
    .then((items) => items.map((item) => item.key))
    .catch(() => [] as string[]);
  return {
    boardId: known.id,
    card: value.card,
    mode: value.mode,
    ...(stale.length ? { stale } : {}),
    ...(autonomy
      ? {
          autonomy: {
            permission: autonomy.permission,
            commit: autonomy.commit,
            toReview: autonomy.toReview,
          },
        }
      : {}),
  };
}

/**
 * Where Claude and Codex keep their conversations: the user's home.
 *
 * NOTE: A test seam, guarded the way `LANEWORK_TEST_USER_DATA` is: a spec
 * points it at fixtures instead of reading the developer's own history.
 */
function agentHome(): string {
  return agentHomeDir();
}

// ── Lanework's session store (FE-112) ───────────────────────────────────────

/** The file Lanework kept its names and pins in before FE-112. */
function legacyMarksFile(): string {
  return join(appHomeDir(), "agent-sessions.json");
}

let store: SessionStore | null = null;
let storeClosed = false;

/**
 * Lanework's session store, `<home>/lw.db`: opened on first use, closed when
 * the app quits.
 *
 * Its first open carries `agent-sessions.json` over, once
 * (`importLegacyMarksOnce`).
 *
 * @throws When it cannot be opened (a newer build's file), or once the app
 *   is quitting.
 */
export function sessionStore(): SessionStore {
  if (store) return store;
  if (storeClosed) throw new Error("Lanework is quitting.");
  let opened: SessionStore;
  try {
    opened = openSessionStore({ path: sessionStorePath() });
  } catch (error) {
    reportDatabaseError(error);
    throw error;
  }
  importLegacyMarksOnce(opened, legacyMarksFile());
  store = opened;
  // Rows left counting a background task their transcript never ended.
  void healStuckBackground(opened)
    .then((projects) => {
      for (const project of projects) touchRail(project);
    })
    .catch(() => undefined);
  return opened;
}

function closeSessionStore(): void {
  storeClosed = true;
  store?.close();
  store = null;
}

/**
 * Ask every window showing `project`'s rail to list it again.
 *
 * NOTE: A broadcast, not the pty host's `touch` (FE-153): the host runs only
 * once a terminal opened, and a window hears it only once its port is
 * connected, so a chat archived from outside (`lwk chats archive`) stayed on
 * a rail that never opened a terminal.
 */
function touchRail(project: string): void {
  broadcast(terminalChannels.railChanged, project);
}

/**
 * Hand project `from`'s conversations to project `to` (FE-142): a local board
 * synced to the cloud keeps its rail. The old key's watcher stops, so no
 * write puts a conversation back under it.
 */
export function moveProjectSessions(from: string, to: string): void {
  watching.get(from)?.stop();
  watching.delete(from);
  const moved = sessionStore().moveProject(from, to);
  if (moved > 0) {
    touchRail(from);
    touchRail(to);
  }
}

/**
 * Read one conversation's new bytes into the store, and have the rail list
 * it again when that gave it its first title.
 *
 * @param create Read it in though the store has no row for it.
 */
async function readInto(
  project: string,
  folder: string,
  key: string,
  source: IngestSource,
  create = false,
): Promise<void> {
  const read = await ingestSession(sessionStore(), key, source, {
    project,
    folder,
    home: agentHome(),
    create,
  });
  if (read.appeared) touchRail(project);
}

/**
 * Make a conversation Lanework starts or resumes known to its session store
 * (FE-112).
 *
 * The rail then lists it without a Pull, once its first prompt is in, and
 * the transcript watcher reads its writes. A row the store already has is
 * left as it is; a stub a legacy mark made, with no project yet, is placed
 * in this one. Then its transcript is read, if there is one yet.
 *
 * NOTE: The id is main's own, the host's or the CLI's, never the page's.
 *
 * @param folder The folder it runs in; looked up when not given.
 * @param source Its transcript, when known. A Claude one's is worked out.
 * @throws When `id` is not `agent`'s, or the store cannot be opened.
 */
export async function registerAgentSession(
  projectKey: string,
  agent: HarnessAgent,
  id: string,
  folder?: string | null,
  source?: string | null,
  launchedBy?: SessionLauncher | null,
): Promise<void> {
  if (!isAgentSessionIdOf(agent, id))
    throw new Error("A valid conversation is required");
  // Started from a synced board's old key: it belongs to the cloud board.
  const project = movedProjectTarget(projectKey) ?? projectKey;
  const where =
    folder === undefined
      ? await terminalFolder(project).catch(() => null)
      : folder;
  const sessions = sessionStore();
  const key = sessionKey(agent, id);
  const file =
    source ??
    (agent === "claude" && where
      ? claudeTranscriptOf(agentHome(), where, id)
      : null);
  const row = sessions.getSession(key);
  if (!row || row.project === null)
    sessions.upsertSession({
      agent,
      id,
      project,
      folder: where,
      // Untitled until its first prompt is read: the rail shows its tab as
      // new until then.
      cliTitle: "",
      updatedAt: new Date().toISOString(),
      origin: "lanework",
      sourcePath: file,
    });
  // A conductor's own session (FE-128), marked before anything reads it in,
  // so the rail never lists it under Agents first.
  if (launchedBy) {
    sessions.setLaunchedBy(key, launchedBy);
    // Its conductor's panel and banner list it from the rail: say so now,
    // not when a transcript read first finds a title.
    touchRail(project);
  }
  if (agent === "antigravity") {
    // No watcher reads agy's history in: its title is its log's.
    await settleAntigravitySession(project, id);
    return;
  }
  if (!where) return;
  watchProject(project, where);
  const read = sourceOf(agent, id, file);
  if (read) await readInto(project, where, key, read);
}

/**
 * What a read of conversation `id` reads: its transcript, or for OpenCode,
 * which keeps none as a file, its id. Null without a transcript to read.
 */
function sourceOf(
  agent: HarnessAgent,
  id: string,
  file: string | null,
): IngestSource | null {
  if (agent === "opencode") return { agent: "opencode", id };
  // Antigravity's row is written by its chat engine (`settleAntigravitySession`).
  if (agent === "antigravity") return null;
  if (!file) return null;
  return agent === "claude"
    ? { agent: "claude", file }
    : { agent: "codex", file };
}

/** How long {@link settleOpencodeSession} waits to read a turn again. */
const SETTLE_AGAIN_MS = 2000;

/**
 * Read an OpenCode conversation whose turn the chat's engine just ended into
 * the store, and tell the rail where it stands.
 *
 * NOTE: The engine knows when its turn ends; the folder watch on OpenCode's
 * database may never hear the last write (FE-128: a conductor's session
 * stayed working on the rail after it finished). Only a row the store has in
 * `project` is read; OpenCode keeps no cards, so none is said.
 */
export async function settleOpencodeSession(
  project: string,
  id: string,
): Promise<void> {
  if (!isAgentSessionIdOf("opencode", id)) return;
  const key = sessionKey("opencode", id);
  const row = sessionStore().getSession(key);
  if (!row || row.project !== project) return;
  const folder =
    row.folder ?? (await terminalFolder(project).catch(() => null));
  if (!folder) return;
  await readInto(project, folder, key, { agent: "opencode", id });
  // Its service may say idle a moment before the last row is committed.
  if (sessionStore().getSession(key)?.working) {
    await new Promise((done) => setTimeout(done, SETTLE_AGAIN_MS));
    await readInto(project, folder, key, { agent: "opencode", id });
  }
  broadcast(terminalChannels.agentActivity, {
    project,
    agent: "opencode",
    id,
    working: sessionStore().getSession(key)?.working ?? false,
    card: null,
    subagent: null,
    at: Date.now(),
  });
}

/** The most of a first prompt an Antigravity row is titled by. */
const AGY_TITLE_MAX = 100;

/** How often a running agy turn's row is written again (well under `STALE_MS`). */
const AGY_ALIVE_MS = 60_000;

/**
 * Write an Antigravity conversation's row from Lanework's own log of it, and
 * tell the rail where it stands (BE-25).
 *
 * NOTE: agy keeps its history in a database Lanework does not read, so no
 * Pull or transcript watcher ever reads one in; the chat engine says when a
 * turn starts (`said` true) and when it ends (false), and the log gives the
 * title (its first prompt) and when it was last written. Without `said` the
 * row keeps its state: a row just registered. Only a row the store has in
 * `project` is written. agy names no cards.
 */
export async function settleAntigravitySession(
  project: string,
  id: string,
  said?: boolean,
): Promise<void> {
  if (!isAgentSessionIdOf("antigravity", id)) return;
  const key = sessionKey("antigravity", id);
  const sessions = sessionStore();
  const row = sessions.getSession(key);
  if (!row || row.project !== project) return;
  // Said again while the turn runs (a retry, or its updates): the row stays
  // working. FE-229/D5: its `updatedAt` is refreshed now and then, or
  // `railOf` would age the dot out after `STALE_MS` of a long turn.
  if (row.working && said) {
    if (Date.now() - Date.parse(row.updatedAt) > AGY_ALIVE_MS)
      sessions.upsertSession({
        agent: "antigravity",
        id,
        project,
        cliTitle: row.cliTitle,
        updatedAt: new Date().toISOString(),
        working: true,
      });
    return;
  }
  const folder =
    row.folder ?? (await terminalFolder(project).catch(() => null));
  const read = folder
    ? await readAntigravityConversation(folder, id).catch(() => null)
    : null;
  let line = "";
  let imageFallback = "";
  for (const turn of read?.turns ?? []) {
    if (turn.role !== "user") continue;
    const cleaned = withoutAttachmentPlaceholders(
      mentionsAsNames(turn.text),
      turn.attachments,
    )
      .replace(/\s+/g, " ")
      .trim();
    if (cleaned) {
      line = cleaned;
      break;
    }
    if (!imageFallback && turn.attachments.length)
      imageFallback = imageAttachmentsTitle(turn.attachments.length);
  }
  const raw = line || imageFallback;
  const title = !raw
    ? row.cliTitle
    : raw.length > AGY_TITLE_MAX
      ? `${raw.slice(0, AGY_TITLE_MAX - 1)}…`
      : raw;
  // NOTE: Read again after the log's: a state change told while it was read
  // (the turn ended) must not be overwritten with the row as it was.
  const working = said ?? sessions.getSession(key)?.working ?? row.working;
  // A turn that starts is the newest write; one that ended, its end.
  const last = read?.turns.at(-1);
  const updatedAt = working
    ? new Date().toISOString()
    : !last
      ? row.updatedAt
      : last.role === "assistant"
        ? (last.endedAt ?? last.at)
        : last.at;
  sessions.upsertSession({
    agent: "antigravity",
    id,
    project,
    cliTitle: title,
    updatedAt,
    working,
  });
  touchRail(project);
  broadcast(terminalChannels.agentActivity, {
    project,
    agent: "antigravity",
    id,
    working,
    card: null,
    subagent: null,
    at: Date.now(),
  });
}

/**
 * Make a conversation main just started a conductor's own in `project`
 * (FE-95).
 *
 * NOTE: Not through `markable`: a conversation this new has no title the
 * rail could show yet. The id is main's (`conversation.start`), never the
 * page's.
 */
export async function bindConductorConversation(
  project: string,
  agent: HarnessAgent,
  id: string,
  conductor: string,
): Promise<void> {
  await registerAgentSession(project, agent, id);
  bindConductor(sessionStore(), sessionKey(agent, id), {
    id: conductor,
    project,
  });
  // BE-54: one a phone made has no process to announce it; the Mac's
  // conductor page and rail hear of it here.
  touchRail(project);
}

/**
 * Let the user work in session `id` a conductor started, or take that back
 * (`sessions.access`). The rail hears at once.
 *
 * @returns False when the store has no such session a conductor started.
 */
export function setSessionUserAccess(
  agent: HarnessAgent,
  id: string,
  userAccess: boolean,
): boolean {
  if (!isAgentSessionIdOf(agent, id)) return false;
  const sessions = sessionStore();
  const key = sessionKey(agent, id);
  if (!sessions.setUserAccess(key, userAccess)) return false;
  const project = sessions.getSession(key)?.project;
  if (project) touchRail(project);
  return true;
}

/**
 * The conductor that started conversation `id` with `sessions.start`, and
 * whether the user may work in it; null for one the user started.
 *
 * NOTE: By id alone: the page names a conversation without its agent, and
 * Claude's and Codex's ids share a shape, so each agent's key is tried.
 */
function launcherOf(id: string): SessionLauncher | null {
  const starting = launching.get(id);
  if (starting) return starting;
  const sessions = sessionStore();
  for (const agent of SESSION_AGENTS) {
    if (!isAgentSessionIdOf(agent, id)) continue;
    const launchedBy = sessions.getSession(sessionKey(agent, id))?.launchedBy;
    if (launchedBy) return launchedBy;
  }
  return null;
}

/**
 * Sessions a conductor is starting, by id, until the store has their row.
 *
 * NOTE: The store hears of a started session once its first turn is under
 * way. Until then the user was let in: the composer showed while that turn
 * ran, and main took the user's send and Stop.
 */
const launching = new Map<string, SessionLauncher>();

/** A conductor starts session `id`: it is managed from now on. */
export function noteLaunching(id: string, launchedBy: SessionLauncher): void {
  launching.set(id, launchedBy);
}

/** Session `id` is in the store now, or never started: forget it here. */
export function doneLaunching(id: string): void {
  launching.delete(id);
}

/** Who started conversation `id`, whatever access it gives: for the page. */
export function launcherOfConversation(id: string): SessionLauncher | null {
  return launcherOf(id);
}

/**
 * The conductor that keeps the user out of a session it started, or null
 * when the user may act on it: send to it, stop it, answer its permissions.
 *
 * NOTE: A session whose conductor is gone is the user's again: nobody is
 * left to let them in, and the rail lists it under Agents once more. A
 * conductor that cannot be looked up still counts.
 */
export async function managerOf(
  launchedBy: SessionLauncher | null | undefined,
): Promise<SessionLauncher | null> {
  if (!launchedBy || launchedBy.userAccess) return null;
  const kept = await isTeamLeadKept(
    launchedBy.project,
    launchedBy.conductor,
  ).catch(() => true);
  return isManaged(launchedBy, () => kept) ? launchedBy : null;
}

/**
 * `rows` with `managed` on each a conductor started, by the rule
 * {@link managerOf} gates the user's calls with: the page shows or hides
 * its controls by it, never by `launchedBy` alone. Each conductor is
 * looked up once.
 */
/** Whether a session is a step of a conductor's chain (FE-180). */
let chainStepOf: ((project: string, id: string) => boolean) | null = null;

/** Tell the rail which sessions are chain steps. */
export function setChainSteps(
  lookup: ((project: string, id: string) => boolean) | null,
): void {
  chainStepOf = lookup;
}

async function withManaged(rows: AgentSession[]): Promise<AgentSession[]> {
  const kept = new Map<string, Promise<boolean>>();
  const keptOf = (launcher: SessionLauncher) => {
    const key = `${launcher.project}\0${launcher.conductor}`;
    let found = kept.get(key);
    if (!found) {
      found = isTeamLeadKept(launcher.project, launcher.conductor).catch(
        () => true,
      );
      kept.set(key, found);
    }
    return found;
  };
  return Promise.all(
    rows.map(async (row) => {
      const launcher = row.launchedBy;
      if (!launcher) return row;
      const isKept = userMayAct(launcher) || (await keptOf(launcher));
      const chainStep = chainStepOf?.(launcher.project, row.id) ?? false;
      return {
        ...row,
        managed: isManaged(launcher, () => isKept),
        ...(chainStep ? { chainStep } : {}),
      };
    }),
  );
}

/** {@link managerOf} the session conversation `id` names. */
export function managerOfConversation(
  id: string,
): Promise<SessionLauncher | null> {
  return managerOf(launcherOf(id));
}

/**
 * The conductor whose own conversation `id` is in `project`, or null.
 */
export async function conductorOfConversation(
  project: string,
  agent: HarnessAgent,
  id: string,
): Promise<string | null> {
  return conductorIn(sessionStore(), sessionKey(agent, id), project);
}

/**
 * Name a conversation main just started, as the rail's Rename would.
 *
 * @throws When the name is not one line of at most `AGENT_NAME_MAX`, or the
 *   store has no such conversation (`registerAgentSession` first).
 */
export async function nameConversation(
  agent: HarnessAgent,
  id: string,
  name: string,
): Promise<void> {
  if (!isAgentSessionIdOf(agent, id))
    throw new Error("A valid conversation is required");
  if (!nameSession(sessionStore(), sessionKey(agent, id), name))
    throw new Error("That conversation is not one Lanework has.");
}

/**
 * One transcript watcher per project that has been listed, restarted when
 * its folder changes (FE-25/D3).
 *
 * Started by the LISTING, not by a subscribe call: the rail lists a project
 * as soon as it shows it, which is when its rows need to be able to spin.
 * Also by a conversation Lanework starts in a project (FE-112), whose row
 * only the watcher fills in. Capped at {@link WATCH_LIMIT}, the project
 * least recently listed let go first, because every project somebody has
 * looked at in this run would otherwise keep a watcher.
 */
const watching = new Map<string, { folder: string; stop: () => void }>();
const WATCH_LIMIT = 8;

function watchProject(project: string, folder: string): void {
  const current = watching.get(project);
  watching.delete(project);
  if (current?.folder === folder) {
    // Listed again: the newest in the cap's order.
    watching.set(project, current);
    return;
  }
  current?.stop();
  if (watching.size >= WATCH_LIMIT) {
    const [oldest] = watching.keys();
    if (oldest !== undefined) {
      watching.get(oldest)?.stop();
      watching.delete(oldest);
    }
  }
  const stop = watchAgentActivity(
    agentHome(),
    folder,
    (agent, id, working, card, subagent) =>
      broadcast(terminalChannels.agentActivity, {
        project,
        agent,
        id,
        working,
        card,
        subagent,
        at: Date.now(),
      }),
    // NOTE: EVERY write, not only a turn that changed state: a new Codex's
    // first rollout can be caught before its `session_meta` is whole, and
    // the next writes of that turn are no news (FE-31/D5).
    (agent, id) => {
      rebind(project);
      // Also for a view showing its numbers, which move on every write of a
      // turn, most of which change no state.
      broadcast(terminalChannels.agentWritten, {
        project,
        agent,
        id,
        at: Date.now(),
      } satisfies AgentWrite);
    },
    (agent, id) => {
      // Only a conversation Lanework holds for this project notifies, as
      // only those are on its rail (FE-112): one never pulled stays quiet.
      const row = sessionStore().getSession(sessionKey(agent, id));
      if (!row || row.project !== project || row.archivedAt !== null) return;
      void knownProject(project)
        .then(async ({ project: found }) => {
          const tabs = host
            ? await agentTerminals(project).catch((): TerminalSession[] => [])
            : [];
          const tab = tabs.find(
            (entry) =>
              entry.kind === agent && !entry.exit && entry.resume === id,
          );
          // A project removed or rebound since must not deliver a late
          // notification.
          if (watching.get(project)?.folder === folder)
            notifyAgentCompleted(agent, found, id, tab?.id ?? null);
        })
        .catch(() => {});
    },
    // FE-112: a settled write of a conversation the store has is read into
    // it. One that only now has a title is new to the rail: a tab's first
    // prompt, say, which the activity watcher may not count as news.
    {
      store: sessionStore,
      project,
      onIngested: (_key, appeared) => {
        if (appeared) touchRail(project);
      },
    },
  );
  watching.set(project, { folder, stop });
}

/**
 * `project`'s rail as Lanework's session store lists it, ready to show.
 *
 * - A conversation nothing was typed in yet, registered when Lanework
 *   started it, is left out: the rail shows its tab as new until then. A
 *   conductor's own is kept untitled: its conductor finds it by its row.
 *   So is a session a conductor started, typed in by `sessions.start`.
 * - The newest {@link AGENT_SESSION_LIMIT} of the rest, every pinned and
 *   conductor's one besides.
 * - `working` is what the last read found, and nothing ages it: one not
 *   written for `STALE_MS` is not working, whatever that read said, so a row
 *   never spins for good. Its card goes with it; a sub-agent's the same, past
 *   `SUBAGENT_STALE_MS`.
 *
 * @param listed `listRail`'s rows, newest first.
 */
function railOf(listed: AgentSession[], now = Date.now()): AgentSession[] {
  const out: AgentSession[] = [];
  let rest = 0;
  for (const session of listed) {
    // A conductor's own conversation stays untitled until a prompt of it is
    // read for one, but it was typed in: its row is how its conductor finds
    // it (FE-128). So is a session a conductor started: its prompt went in
    // with `sessions.start`, and its panel and banner read it from this list
    // before its transcript has given it a title.
    if (
      !session.cliTitle &&
      session.conductor === null &&
      session.launchedBy === undefined &&
      session.formerConductor === undefined
    )
      continue;
    // A session a conductor started (FE-128) never takes a place the user's
    // own sessions would have.
    const kept =
      session.pinnedAt !== null ||
      session.conductor !== null ||
      session.launchedBy !== undefined ||
      session.formerConductor !== undefined;
    if (!kept && rest >= AGENT_SESSION_LIMIT) continue;
    if (!kept) rest += 1;
    const working =
      session.working && now - Date.parse(session.updatedAt) <= STALE_MS;
    out.push({
      ...session,
      working,
      card: working ? session.card : null,
      subagents: session.subagents.map((sub) =>
        sub.working && now - Date.parse(sub.updatedAt) > SUBAGENT_STALE_MS
          ? { ...sub, working: false }
          : sub,
      ),
    });
  }
  return out;
}

/**
 * The threads the conversation view joined (`conversation.switchAgent`),
 * once it registered: injected, so this feature never imports that one.
 */
let railThreads: RailThreads | null = null;

/** Tell the rail how sessions are joined into threads. */
export function setRailThreads(threads: RailThreads | null): void {
  railThreads = threads;
}

/** A thread of `project` changed: its rail lists it again. */
export function threadsChanged(project: string): void {
  touchRail(movedProjectTarget(project) ?? project);
}

/** One stored row as the rail lists it; null when gone or archived. */
function railRowOf(agent: HarnessAgent, id: string): AgentSession | null {
  const row = sessionStore().getSession(sessionKey(agent, id));
  if (!row || row.archivedAt !== null) return null;
  return {
    id: row.id,
    agent: row.agent,
    title: row.name ?? row.cliTitle,
    cliTitle: row.cliTitle,
    updatedAt: row.updatedAt,
    pinnedAt: row.pinnedAt,
    unreadAt: row.unreadAt,
    conductor: row.conductor?.id ?? null,
    ...(row.formerConductor ? { formerConductor: row.formerConductor.id } : {}),
    working: row.working,
    card: row.card,
    subagents: row.subagents,
    background: row.background,
    ...(row.launchedBy ? { launchedBy: row.launchedBy } : {}),
  };
}

/**
 * Conductor `id`'s own conversation in `project` (PD-06), as the rail lists
 * it: its head's id and agent, and its title; null when it has none yet.
 */
export function conductorConversationOf(
  project: string,
  id: string,
): { agent: HarnessAgent; id: string; title: string } | null {
  const row = storedRail(project).find((entry) => entry.conductor === id);
  return row ? { agent: row.agent, id: row.id, title: row.title } : null;
}

/**
 * What the rail calls conversation `id` (PD-06): its name, else the CLI's
 * title; null when the store has no such conversation.
 */
export function sessionTitleOf(id: string): string | null {
  for (const agent of SESSION_AGENTS) {
    const row = sessionStore().getSession(sessionKey(agent, id));
    if (row) return row.name || row.cliTitle || null;
  }
  return null;
}

/** Every conductor's own conversation in `project` (PD-06), by conductor. */
export function conductorConversationsIn(
  project: string,
): { conductor: string; agent: HarnessAgent; id: string; title: string }[] {
  return storedRail(project).flatMap((entry) =>
    entry.conductor
      ? [
          {
            conductor: entry.conductor,
            agent: entry.agent,
            id: entry.id,
            title: entry.title,
          },
        ]
      : [],
  );
}

/** `project`'s rows as the store has them, before {@link railOf}. */
function storedRail(project: string): AgentSession[] {
  // Twice the limit: rows nothing was typed in yet take no place on it.
  // NOTE: One row per thread: a session that continues one in place is
  // its head's row, never its own (`foldThreads`).
  return foldThreads(
    sessionStore().listRail(project, AGENT_SESSION_LIMIT * 2),
    railThreads,
    railRowOf,
  );
}

/**
 * The conversations Lanework lists for `project` (FE-112), with its names
 * and pins; none without a folder here, where nothing could resume them.
 *
 * NOTE: A SELECT, no CLI file read: a conversation started outside Lanework
 * joins through a Pull. Listing starts the project's watcher, which keeps
 * the rows it has up to date.
 */
export async function agentSessionsOf(
  project: string,
): Promise<AgentSession[]> {
  // A synced board's conversations list under its cloud board (FE-142).
  if (movedProjectTarget(project)) return [];
  const folder = await terminalFolder(project);
  if (!folder) return [];
  watchProject(project, folder);
  return withManaged(railOf(storedRail(project)));
}

/** `project`'s listed conversations as `agent:id`; none when unreadable. */
function railKeys(project: string): Set<string> {
  try {
    return new Set(railOf(storedRail(project)).map(agentKey));
  } catch {
    return new Set();
  }
}

/** Projects with a re-check in flight: true when another was asked for. */
const rebinding = new Map<string, boolean>();
/**
 * Re-check which conversation `project`'s agent tabs are on (FE-31/D5).
 *
 * The host tells every window if one moved. One run at a time per
 * project, and at most one more queued behind it: a turn writes its
 * transcript many times a second.
 */
function rebind(project: string): void {
  if (!host) return;
  if (rebinding.has(project)) {
    rebinding.set(project, true);
    return;
  }
  rebinding.set(project, false);
  void agentTerminals(project)
    .catch(() => undefined)
    .finally(() => {
      const again = rebinding.get(project);
      rebinding.delete(project);
      // One run for all that queued: the first starts it, the rest join.
      if (again) rebind(project);
    });
}

let movesWatch: Watch | null = null;
let movesTimer: NodeJS.Timeout | null = null;
/**
 * Watch Claude's own record of which conversation each of its processes is
 * on, and re-check every listed project when it changes.
 *
 * `/resume` moves a tab by changing only that record, writing nothing to
 * any transcript. Started once the host runs.
 */
function watchMoves(): void {
  if (movesWatch) return;
  // Null: no Claude on this machine, or it has never run. Nothing to follow.
  movesWatch = watchPath(
    join(agentHome(), ".claude", "sessions"),
    {
      onError: () => {
        movesWatch = null;
      },
    },
    () => {
      if (movesTimer) return;
      movesTimer = setTimeout(() => {
        movesTimer = null;
        for (const project of watching.keys()) rebind(project);
      }, 300);
    },
  );
}

/** The pty pids of `project`'s open terminals; none before any started. */
async function liveTerminalPids(project: string): Promise<number[]> {
  if (!host) return [];
  const listed = await request<TerminalSession[]>({ t: "list", project });
  return listed.filter((entry) => !entry.exit).map((entry) => entry.pid);
}

/**
 * `project`'s tabs, each agent tab on the conversation it is on NOW.
 *
 * A tab that moved is moved in the host too, which tells every window, so
 * the rail regroups without polling (FE-31/D5). The conversation it moved to
 * is one Lanework runs, so the store gets its row (FE-112): a new Codex
 * tab's, or the one a Claude `/clear` started. Best effort: a folder that
 * cannot be read keeps what the host had.
 */
async function agentTerminals(project: string): Promise<TerminalSession[]> {
  const listed = await request<TerminalSession[]>({ t: "list", project });
  if (!listed.some((entry) => entry.kind !== "shell" && !entry.exit))
    return listed;
  const folder = await terminalFolder(project);
  if (!folder) return listed;
  const rollouts = new Map<string, string>();
  const bindings = await agentBindings(
    agentHome(),
    folder,
    listed,
    rollouts,
  ).catch(() => []);
  if (bindings.length === 0) return listed;
  await request({ t: "bind", project, bindings });
  const moved = new Map(bindings.map((entry) => [entry.id, entry.resume]));
  for (const entry of listed) {
    const to = moved.get(entry.id);
    // FE-197: the conversation the tab moved to runs on the tab's instance,
    // in a chat too.
    if (to && entry.kind !== "shell" && entry.instance)
      assignConversation(entry.kind, to, entry.instance);
    if (to && entry.kind !== "shell")
      void registerAgentSession(
        project,
        entry.kind,
        to,
        folder,
        rollouts.get(to),
      ).catch(() => undefined);
  }
  return listed.map((entry) => ({
    ...entry,
    resume: moved.get(entry.id) ?? entry.resume,
  }));
}

/** Whether a live tab of `project` is running conversation `id`. */
async function runningInTab(
  project: string,
  agent: HarnessAgent,
  id: string,
): Promise<boolean> {
  // Antigravity runs only as a chat (BE-25): never in a tab.
  if (!host || !isTerminalAgent(agent)) return false;
  const terminals = await request<TerminalSession[]>({ t: "list", project });
  return terminals.some(
    (entry) => entry.resume === id && entry.kind === agent && !entry.exit,
  );
}

/**
 * The conversation a rename, pin, archive, delete or forget names, checked
 * against Lanework's session store (FE-112).
 *
 * NOTE: The same rule a resume follows: an id the store does not list for
 * this project (none, another project's, or archived) is refused, so nothing
 * can be done to a conversation the rail was never shown.
 *
 * @throws when the arguments are malformed or the id is not listed here.
 */
function markable(args: unknown[]): {
  project: string;
  agent: HarnessAgent;
  id: string;
  key: string;
} {
  const project = key(args[0], "project");
  const agent = args[1];
  const id = args[2];
  if (!isSessionAgent(agent)) throw new Error("A valid agent is required");
  if (!isAgentSessionIdOf(agent, id))
    throw new Error("A valid conversation is required");
  const mark = sessionKey(agent, id);
  const row = sessionStore().getSession(mark);
  if (!row || row.project !== project || row.archivedAt !== null)
    throw new Error("That conversation is not one of this project's");
  return { project, agent, id, key: mark };
}

/** The project's archived conversations, with Lanework's names. */
async function archivedOf(project: string): Promise<ArchivedAgentSession[]> {
  const folder = await terminalFolder(project);
  if (!folder) return [];
  const archived = await listArchivedAgentSessions(agentHome(), folder);
  const sessions = sessionStore();
  return archived.map((entry) => ({
    ...entry,
    title: sessions.getSession(agentKey(entry))?.name ?? entry.title,
  }));
}

/**
 * The archived conversation an unarchive or a delete names.
 *
 * Checked against Lanework's session store (FE-112): one it archived for
 * this project. One archived some other way (before the store, or by the
 * CLI itself) is checked against the project's archived list instead,
 * {@link markable}'s rule for the archive; another project's never.
 *
 * @throws when the arguments are malformed or the id is not archived here.
 */
async function archivedOne(args: unknown[]): Promise<{
  project: string;
  folder: string;
  agent: TerminalAgent;
  id: string;
}> {
  if (args.length !== 3)
    throw new Error("A project and a conversation are required");
  const project = key(args[0], "project");
  const agent = args[1];
  const id = args[2];
  if (agent !== "claude" && agent !== "codex")
    throw new Error("A valid agent is required");
  if (!isAgentSessionId(id))
    throw new Error("A valid conversation is required");
  const folder = await terminalFolder(project);
  if (!folder) throw new Error("This project has no folder here.");
  const row = sessionStore().getSession(sessionKey(agent, id));
  const known =
    row?.project === project && row.archivedAt !== null
      ? true
      : row?.project && row.project !== project
        ? false
        : (await listArchivedAgentSessions(agentHome(), folder)).some(
            (entry) => entry.agent === agent && entry.id === id,
          );
  if (!known)
    throw new Error("That conversation is not in this project's archive");
  return { project, folder, agent, id };
}

/** Where Codex keeps conversation `id`'s rollout, if it has it at all. */
async function codexRolloutOfId(id: string): Promise<string | null> {
  const all = await allCodexRollouts(join(agentHome(), ".codex", "sessions"));
  return all.find((file) => file.endsWith(`-${id}.jsonl`)) ?? null;
}

/**
 * Read a conversation just brought back from the archive into the store
 * when the store had no row for it (archived before Lanework kept one, or
 * by the CLI itself), so the rail lists it again without a Pull.
 */
async function readBackIn(
  project: string,
  folder: string,
  agent: TerminalAgent,
  id: string,
): Promise<void> {
  const file =
    agent === "claude"
      ? claudeTranscriptOf(agentHome(), folder, id)
      : await codexRolloutOfId(id);
  const read = sourceOf(agent, id, file);
  if (read)
    await readInto(project, folder, sessionKey(agent, id), read, true).catch(
      () => undefined,
    );
}

/** The project whose own folder is `folder`, if one is: its rail key. */
async function projectOfFolder(folder: string): Promise<string | null> {
  for (const entry of await menuBarProjects().catch(() => [])) {
    const project = entry.id ?? entry.slug;
    if (movedProjectTarget(project)) continue;
    if ((await terminalFolder(project).catch(() => null)) === folder)
      return project;
  }
  return null;
}

/**
 * Archive or restore chats `lwk` named over the kit socket (FE-153), the way
 * the rail's own Archive and Unarchive do: the CLI's files move
 * (`agent-archive.ts`), the session store follows (FE-112), and the rail is
 * told to list again.
 *
 * The socket has checked the switch and that each chat's `cwd` lies inside
 * the caller's scope. Here each one is checked again before anything moves:
 * an agent with an archive, a chat id, really `cwd`'s chat (its transcript
 * says so), and not running in a tab of ours (FE-72/D5). One that fails is
 * answered under `failed`; the others still go.
 */
export async function moveChatsForKit(
  action: "archive" | "restore",
  chats: KitChat[],
): Promise<KitChatsMoved> {
  const out: KitChatsMoved = { done: [], failed: [] };
  const fail = (chat: KitChat, message: string) =>
    out.failed.push({ agent: chat.agent, id: chat.id, message });
  for (const chat of chats) {
    const { agent, id, cwd: folder } = chat;
    if (agent === "opencode") {
      fail(
        chat,
        "OpenCode chats are not archived or restored through Lanework.",
      );
      continue;
    }
    if (agent !== "claude" && agent !== "codex") {
      fail(chat, `Unknown agent: ${agent}`);
      continue;
    }
    if (!isAgentSessionId(id)) {
      fail(chat, "Not a chat id.");
      continue;
    }
    try {
      const row = sessionStore().getSession(sessionKey(agent, id));
      if (action === "archive") {
        const rollout = agent === "codex" ? await codexRolloutOfId(id) : null;
        if (
          !(await isFolderChat(agentHome(), folder, agent, id, "live", rollout))
        ) {
          fail(chat, `No active chat with this id in ${folder}.`);
          continue;
        }
        if (row?.project && (await runningInTab(row.project, agent, id))) {
          fail(chat, "It is running in a Lanework tab: stop it first.");
          continue;
        }
        await archiveAgentTranscript(
          agentHome(),
          folder,
          agent,
          id,
          runCodex,
          sessionStore(),
        );
        if (row?.project) touchRail(row.project);
      } else {
        if (!(await isFolderChat(agentHome(), folder, agent, id, "archive"))) {
          fail(chat, `No archived chat with this id in ${folder}.`);
          continue;
        }
        const had = await unarchiveAgentTranscript(
          agentHome(),
          folder,
          agent,
          id,
          runCodex,
          sessionStore(),
        );
        const project =
          had && row?.project ? row.project : await projectOfFolder(folder);
        if (project) {
          if (!had) await readBackIn(project, folder, agent, id);
          touchRail(project);
        }
      }
      out.done.push({ agent, id });
    } catch (error) {
      fail(chat, error instanceof Error ? error.message : String(error));
    }
  }
  return out;
}

// ── Pull (FE-112) ───────────────────────────────────────────────────────────

/** The Pull running now: one at a time. */
let pullRun: AbortController | null = null;

/**
 * What the terminals and the agent sessions are doing now, noted beside each
 * sample of the resource log (FE-115).
 *
 * Never starts the pty host or opens the session store to answer: a count
 * is not worth either. Unread parts count as zero.
 */
export async function terminalActivity(): Promise<{
  terminals: number;
  working: number;
  background: number;
  pulling: boolean;
  watched: number;
}> {
  const terminals = host
    ? await request<number>({ t: "count" }, 2_000).catch(() => 0)
    : 0;
  let counts = { working: 0, background: 0 };
  try {
    if (store) counts = store.activityCounts();
  } catch {
    // A store closing under the sample: the counts stay zero.
  }
  return {
    terminals,
    ...counts,
    pulling: pullRun !== null,
    watched: watching.size,
  };
}

/** The CLIs a Pull reads, off the wire. */
function pullAgents(value: unknown): TerminalAgent[] {
  if (!isAgentPullList(value))
    throw new Error("Pick at least one agent to pull from.");
  return [...value];
}

/** What a failure says, for a person to read. */
function said(error: unknown): string {
  return error instanceof Error && error.message
    ? error.message
    : "It stopped for no reason it gave.";
}

/**
 * Pull the conversations of each `{project, folder}` into the store, one
 * project at a time.
 *
 * Every agent of every project ends on `done`, `failed` or `cancelled`, told
 * to every window on `agentPullProgress`; one cancelled before its turn
 * came ends `cancelled` at nought. One project failing does not stop the
 * next.
 *
 * @param targets Resolved once this Pull holds the lock.
 * @param alone One project's Pull: its failure is the Pull's.
 * @throws Readably, when another Pull runs, the projects or the store
 *   cannot be read, or nothing could be pulled.
 */
async function pullInto(
  targets: () => Promise<{ project: string; folder: string }[]>,
  agents: TerminalAgent[],
  alone: boolean,
): Promise<AgentPullResult> {
  if (pullRun)
    throw new Error(
      "A Pull is already running. Wait for it to finish, or cancel it.",
    );
  const run = new AbortController();
  pullRun = run;
  const progress = (step: AgentPullProgress) =>
    broadcast(terminalChannels.agentPullProgress, step);
  try {
    const sessions = sessionStore();
    const list = await targets();
    let pulled = 0;
    let failure: unknown = null;
    for (const [at, target] of list.entries()) {
      if (run.signal.aborted) {
        for (const { project } of list.slice(at))
          for (const agent of agents)
            progress({ project, agent, done: 0, total: 0, phase: "cancelled" });
        break;
      }
      try {
        const outcome = await pullIntoStore(sessions, {
          project: target.project,
          folder: target.folder,
          agents,
          home: agentHome(),
          signal: run.signal,
          onProgress: progress,
        });
        pulled += outcome.pulled;
        // Another window showing it lists it again too.
        if (outcome.pulled > 0) touchRail(target.project);
      } catch (error) {
        failure ??= error;
      }
    }
    if (failure !== null && (alone || pulled === 0))
      throw new Error(`Couldn't pull the sessions: ${said(failure)}`);
    return { pulled };
  } finally {
    if (pullRun === run) pullRun = null;
  }
}

/** Tell the focused window the View menu asked for something. */
export function sendTerminalCommand(command: TerminalCommand): void {
  const window =
    BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
  if (!window) return;
  const send = () => window.webContents.send(terminalChannels.command, command);
  if (window.webContents.isLoadingMainFrame())
    window.webContents.once("did-finish-load", send);
  else send();
}

/**
 * Which projects the running terminals belong to, one line each —
 * `fuongz/may: claude, zsh` — for the quit prompt: they may all be in
 * projects other than the one on screen. Empty when they cannot be read.
 */
async function liveTerminalsText(): Promise<string> {
  const tabs = await request<TerminalSession[]>({ t: "list" }, 2_000).catch(
    (): TerminalSession[] => [],
  );
  const byProject = new Map<string, string[]>();
  for (const tab of tabs) {
    if (tab.exit) continue;
    const kinds = byProject.get(tab.project) ?? [];
    kinds.push(tab.kind === "shell" ? tab.shell : tab.kind);
    byProject.set(tab.project, kinds);
  }
  const lines = await Promise.all(
    [...byProject].map(async ([key, kinds]) => {
      const name = await knownProject(key)
        .then(({ project }) => project.name)
        .catch(() => key);
      return `${name}: ${kinds.join(", ")}`;
    }),
  );
  return lines.length > 0 ? `${lines.join("\n")}\n\n` : "";
}

/**
 * Quitting with shells still running asks first (FE-19/D8).
 *
 * NOTE: Skipped only in an unpackaged app booted by the test suite, which
 * cannot answer a native dialog, and whose quit would otherwise wait on it
 * forever.
 *
 * @returns whether to go on quitting; every terminal is killed when true.
 */
async function confirmQuit(): Promise<boolean> {
  const live = await request<number>({ t: "count" }, 2_000).catch(() => 0);
  const unattended =
    !app.isPackaged && Boolean(process.env.LANEWORK_TEST_USER_DATA);
  if (live > 0 && !unattended) {
    const { response } = await dialog.showMessageBox({
      type: "warning",
      buttons: ["Quit", "Cancel"],
      defaultId: 0,
      cancelId: 1,
      message:
        live === 1
          ? "A terminal is still running."
          : `${live} terminals are still running.`,
      detail: `${await liveTerminalsText()}Quitting Lanework stops them.`,
    });
    if (response !== 0) return false;
  }
  // FE-183: what is open now is what the next launch offers to reopen.
  await tabKeeper?.save().catch(() => undefined);
  tabKeeper?.freeze();
  await request({ t: "killAll" }, 2_000).catch(() => undefined);
  return true;
}

/**
 * What reopening one saved agent tab would do (FE-183), checked now: its
 * project and folder are still here, and its conversation can still be
 * resumed the way the rail resumes it.
 *
 * NOTE: Checked again by the spawn it leads to; a refusal there falls back
 * to a shell in the renderer.
 */
async function reopenTabOf(tab: SavedTab): Promise<ReopenTab> {
  const project = movedProjectTarget(tab.project) ?? tab.project;
  const base = {
    project,
    projectName: project,
    agent: tab.agent,
    resume: tab.resume,
    title: null,
    folder: tab.folder,
    // FE-197: the instance it ran on, unless it was its harness's default.
    instance: (() => {
      const found = resolveInstance(tab.agent, tab.instance ?? null);
      return found && !found.isDefault ? found.id : null;
    })(),
  };
  const name = await knownProject(project)
    .then((known) => known.project.name)
    .catch(() => null);
  if (name === null)
    return {
      ...base,
      plan: "skip",
      reason: "Lanework cannot find its project now.",
    };
  const folder = await terminalFolder(project).catch(() => null);
  if (!folder)
    return {
      ...base,
      projectName: name,
      plan: "skip",
      reason: "Its project has no folder on this machine now.",
    };
  const found = { ...base, projectName: name, folder };
  if (tab.resume === null) return { ...found, plan: "new", reason: null };
  let row: ReturnType<SessionStore["getSession"]> = null;
  try {
    row = sessionStore().getSession(sessionKey(tab.agent, tab.resume));
  } catch {
    // An unreadable store: as good as a conversation it does not have.
  }
  const title = row ? row.name || row.cliTitle || null : null;
  const shell = (reason: string): ReopenTab => ({
    ...found,
    title,
    plan: "shell",
    reason,
  });
  if (!row || row.project !== project)
    return shell("Its conversation is no longer in this project.");
  if (row.archivedAt !== null) return shell("Its conversation was archived.");
  if (await managerOf(row.launchedBy))
    return {
      ...found,
      title,
      plan: "skip",
      reason: "A conductor manages its conversation.",
    };
  if (!(await transcriptKept(tab.agent, tab.resume, folder, row.sourcePath)))
    // Untitled and no transcript: a tab nobody typed into, so there was
    // nothing to lose. It opens afresh.
    return row.cliTitle
      ? shell("Its transcript is gone.")
      : { ...found, plan: "new", reason: null };
  return { ...found, title, plan: "resume", reason: null };
}

/**
 * Whether the CLI still has conversation `id` to resume in `folder`: Claude's
 * transcript under that folder, Codex's rollout, OpenCode's row.
 */
async function transcriptKept(
  agent: TerminalAgent,
  id: string,
  folder: string,
  source: string | null,
): Promise<boolean> {
  const isFile = (file: string) =>
    stat(file).then(
      (found) => found.isFile(),
      () => false,
    );
  if (agent === "claude")
    return isFile(claudeTranscriptOf(agentHome(), folder, id));
  if (agent === "codex")
    return (
      (source !== null && (await isFile(source))) ||
      (await codexRolloutOfId(id)) !== null
    );
  return opencodeOwns(opencodeDataDirOf(agentHome()), folder, id);
}

/** The offer for this launch, planned tab by tab; null when there is none. */
async function reopenOffer(): Promise<ReopenOffer | null> {
  const saved = tabKeeper?.offer();
  if (!saved) return null;
  const tabs = await Promise.all(saved.tabs.map(reopenTabOf));
  return { savedAt: saved.savedAt, tabs };
}

/**
 * The live agent tab (Claude or Codex) on `conversation`, if any — so the
 * chat's composer never writes a conversation a tab is writing too (FE-62).
 *
 * NOTE: Codex refuses a second writer outright ("thread … already has an
 * active writer"), so a `codex resume` tab must count as well.
 */
export async function agentTerminalOn(
  project: string,
  conversation: string,
): Promise<string | null> {
  if (!host) return null;
  const tabs = await agentTerminals(project).catch((): TerminalSession[] => []);
  return (
    tabs.find(
      (entry) =>
        entry.kind !== "shell" && !entry.exit && entry.resume === conversation,
    )?.id ?? null
  );
}

/** Stop one tab from main, as the renderer's Stop does (FE-62 take-over). */
export async function killTerminal(id: string): Promise<void> {
  if (host) await request({ t: "kill", id });
}

/** Whether process `pid` is still running. */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * Wait, a little, for a stopped tab's CLI to be gone: it may still be
 * writing the conversation its replacement is about to resume.
 */
async function exited(pid: number, timeoutMs = 3_000): Promise<void> {
  const until = Date.now() + timeoutMs;
  while (alive(pid) && Date.now() < until)
    await new Promise((resolve) => setTimeout(resolve, 100));
}

/**
 * Move live agent tab `id` to harness instance `instance` (FE-197/D3): stop
 * it and start a new tab resuming its conversation on the instance. The
 * instances share the transcripts by link, so `claude --resume <id>` and
 * `codex resume <id>` find it.
 *
 * NOTE: The tab is planned exactly as reopening it after a restart would
 * be (`reopenTabOf`, FE-183): a conversation the CLI still has is resumed,
 * a tab nobody typed into starts afresh. Any other tab (its transcript gone,
 * a conductor manages it) keeps running where it is, and the answer says
 * why. The new tab takes the old one's place in the project's order.
 *
 * @throws When the tab is gone, is a shell, or is another harness's.
 */
async function switchTab(
  id: string,
  instance: HarnessInstance,
): Promise<InstanceSwitch> {
  if (!host) throw new Error("That tab is not running.");
  const all = await request<TerminalSession[]>({ t: "list" });
  const listed = all.find((entry) => entry.id === id);
  if (!listed || listed.exit || listed.kind === "shell")
    throw new Error("That tab is not running an agent.");
  if (listed.kind !== instance.harness)
    throw new Error("That instance is another harness's.");
  const { project } = listed;
  const agent: TerminalAgent = listed.kind;
  const tabs = await agentTerminals(project);
  const tab = tabs.find((entry) => entry.id === id) ?? listed;
  const answer = { instance, restarted: null, kept: null };
  // A tab from before FE-197 has none: it runs on its harness's default.
  if (resolveInstance(agent, tab.instance ?? null)?.id === instance.id) {
    if (tab.resume) assignConversation(agent, tab.resume, instance.id);
    return answer;
  }
  const plan = await reopenTabOf({
    project,
    agent,
    resume: tab.resume,
    folder: tab.cwd,
    instance: instance.id,
  }).catch(
    (): ReopenTab => ({
      project,
      projectName: project,
      agent,
      resume: tab.resume,
      title: null,
      folder: tab.cwd,
      instance: instance.id,
      plan: "skip",
      reason: "Lanework could not check its conversation.",
    }),
  );
  if (plan.plan !== "resume" && plan.plan !== "new")
    return {
      ...answer,
      kept: {
        project,
        id: tab.id,
        title: plan.title,
        reason: plan.reason ?? "It cannot be resumed.",
      },
    };
  const resume = plan.plan === "resume" ? tab.resume : null;
  // Stored first: the conversation runs on it, in a chat too.
  if (resume) assignConversation(agent, resume, instance.id);
  await request({ t: "kill", id: tab.id });
  await exited(tab.pid);
  let session: TerminalSession;
  try {
    session = await request<TerminalSession>({
      t: "spawn",
      project,
      cwd: plan.folder,
      cols: 80,
      rows: 24,
      kind: agent,
      resume: resume ?? undefined,
      instance: instance.id,
      env: instanceEnv(instance.id),
    });
  } catch (error) {
    console.error("[terminal] could not restart an agent tab:", error);
    throw new Error(
      "Lanework stopped the tab but could not start it on the new instance.",
    );
  }
  if (session.resume) {
    assignConversation(agent, session.resume, instance.id);
    if (plan.folder)
      void registerAgentSession(
        project,
        agent,
        session.resume,
        plan.folder,
      ).catch(() => undefined);
  }
  const order = tabs.map((entry) =>
    entry.id === tab.id ? session.id : entry.id,
  );
  await request({ t: "reorder", project, ids: order }).catch(() => undefined);
  tabKeeper?.changed();
  return {
    ...answer,
    restarted: {
      project,
      from: tab.id,
      to: session.id,
      resume,
      title: plan.plan === "resume" ? plan.title : null,
    },
  };
}

/** One move at a time: a second waits for the first to finish. */
let switching: Promise<unknown> = Promise.resolve();

/** The instance a live agent tab runs on; null for a shell or one gone. */
async function tabInstance(id: string): Promise<HarnessInstance | null> {
  if (!host) return null;
  const all = await request<TerminalSession[]>({ t: "list" }).catch(
    (): TerminalSession[] => [],
  );
  const tab = all.find((entry) => entry.id === id);
  if (!tab || tab.kind === "shell") return null;
  return resolveInstance(tab.kind, tab.instance ?? null);
}

/**
 * The instance a tab spawned from the page runs on (FE-197/D2a): the one
 * the page named when it is the tab's harness's; else, resuming, its
 * conversation's; else the harness's last picked. Null for a shell or a
 * harness without instances.
 *
 * @throws When the page named something that is not an instance id.
 */
function spawnInstance(
  kind: TerminalKind,
  resume: string | undefined,
  requested: unknown,
): string | null {
  if (kind === "shell" || !hasInstances(kind)) return null;
  if (requested !== undefined && requested !== null) {
    const found = findInstance(requested);
    if (!found || found.harness !== kind)
      throw new Error("Unknown harness instance");
    return found.id;
  }
  return resume
    ? conversationInstance(kind, resume)
    : newConversationInstance(kind);
}

/** Register the terminal's IPC handlers and the prompt before quitting. */
export function registerTerminal(devUrl?: string): void {
  // FE-197/D3: a tab moved to another harness instance restarts on it.
  registerInstanceSwitcher("tab", (target, instance) => {
    if (target.kind !== "tab") throw new Error("Not a tab");
    const next = switching.then(() => switchTab(target.id, instance));
    switching = next.catch(() => undefined);
    return next;
  });
  registerTabInstanceReader(tabInstance);
  // FE-197: an account removed with tabs on it moves them to the default.
  onInstanceRemoval(async (instance, fallback) => {
    if (!host) return;
    const all = await request<TerminalSession[]>({ t: "list" });
    const on = all.filter(
      (tab) =>
        !tab.exit &&
        tab.kind === instance.harness &&
        resolveInstance(tab.kind, tab.instance ?? null)?.id === instance.id,
    );
    for (const tab of on) {
      const next = switching.then(() => switchTab(tab.id, fallback));
      switching = next.catch(() => undefined);
      await next;
    }
  });
  // FE-183: the agent tabs open when the app last quit are the offer; from
  // now on the file follows the tabs open in this run.
  tabKeeper = createTabKeeper({
    file: agentTabsPath(),
    list: () =>
      host
        ? request<TerminalSession[]>({ t: "list" }, 2_000)
        : Promise.resolve(null),
  });
  onRunningChanged(() => tabKeeper?.changed());
  handle(
    terminalChannels.reopenOffer,
    devUrl,
    async (args): Promise<ReopenOffer | null> => {
      if (args.length !== 0) throw new Error("No arguments are taken");
      return reopenOffer();
    },
  );
  handle(terminalChannels.reopenDone, devUrl, async (args): Promise<void> => {
    if (args.length !== 0) throw new Error("No arguments are taken");
    await tabKeeper?.answer();
  });
  // A conductor deleted hands its sessions back to the user (`managerOf`):
  // the rail lists them again, now `managed: false`.
  onTeamLeadsChanged((project) => {
    for (const each of project === null ? [...watching.keys()] : [project])
      touchRail(each);
  });
  // Claude's and Codex's limits: their IPC, and the poll that starts now so
  // Claude's are known before the footer first asks.
  registerUsage(devUrl, {
    projects: () => watching.keys(),
    keysOf: railKeys,
  });
  // NOTE: Not `handle()`: the port goes back to THIS sender, so the handler
  // needs the event. The sender check is the same one `handle()` applies.
  ipcMain.handle(terminalChannels.connect, (event) => {
    if (!assertTrustedSender(event, devUrl)) return false;
    const { port1, port2 } = new MessageChannelMain();
    ensureHost().postMessage({ t: "connect" }, [port1]);
    event.sender.postMessage(terminalChannels.port, null, [port2]);
    return true;
  });
  handle(
    terminalChannels.list,
    devUrl,
    async (args): Promise<TerminalSession[]> => {
      if (args.length !== 1) throw new Error("A project is required");
      const project = key(args[0], "project");
      // Nothing was ever started: no reason to start a process to say so.
      if (!host) return [];
      return agentTerminals(project);
    },
  );
  handle(
    terminalChannels.spawn,
    devUrl,
    async (args): Promise<TerminalSession> => {
      if (args.length < 3 || args.length > 7)
        throw new Error("A project and a size are required");
      const project = key(args[0], "project");
      const cols = clampGeometry(args[1], 80);
      const rows = clampGeometry(args[2], 24);
      // NOTE: One of three names, checked here: what an agent tab types is
      // decided by the host from the name, never sent (FE-19/D8).
      const kind = args[3] ?? "shell";
      if (!isTerminalKind(kind)) throw new Error("Unknown kind of terminal");
      // NOTE: A resume id is one Lanework's session store lists for this
      // project, for that agent, not merely one shaped right (FE-23,
      // FE-112). The host checks the shape again. `null` is "none", sent
      // only to put a card behind it.
      const resume = (args[4] ?? undefined) as string | undefined;
      if (resume !== undefined) {
        if (kind === "shell" || !isAgentSessionIdOf(kind, resume))
          throw new Error("Unknown conversation");
        const row = sessionStore().getSession(sessionKey(kind, resume));
        if (!row || row.project !== project || row.archivedAt !== null)
          throw new Error("That conversation is not in this project.");
        // A terminal is the user typing into it: a session a conductor
        // started is the conductor's until it lets the user in.
        if (await managerOf(row.launchedBy))
          throw new Error(
            "A conductor manages this session. Ask it to give you access first.",
          );
      }
      // The sixth is the card, or `null` before an instance.
      const card =
        args.length >= 6 && args[5] !== null
          ? await cardFor(project, args[5])
          : null;
      // FE-197: the seventh names the harness instance it runs on.
      const instance = spawnInstance(kind, resume, args[6]);
      if (card && (kind === "shell" || resume !== undefined))
        throw new Error("A card starts a new agent.");
      const cwd = await terminalFolder(project);
      const session = await request<TerminalSession>({
        t: "spawn",
        project,
        cwd,
        cols,
        rows,
        kind,
        resume,
        card,
        // FE-197: the instance's variables; none for a default instance
        // or a shell.
        instance,
        env: instanceEnv(instance),
      });
      // FE-112: a conversation Lanework starts is listed without a Pull.
      // Claude's and OpenCode's are named at spawn; a new Codex's once a
      // write binds its tab (`agentTerminals`).
      const agent = session.kind;
      // FE-197: the conversation runs on the tab's instance, in a chat too.
      if (agent !== "shell" && session.resume)
        assignConversation(agent, session.resume, instance);
      if (agent !== "shell" && session.resume && cwd)
        void registerAgentSession(project, agent, session.resume, cwd).catch(
          () => undefined,
        );
      return session;
    },
  );
  // Files' Open in Terminal: a shell, in a folder main resolves and checks
  // inside the repository, never a path taken as is.
  handle(
    terminalChannels.spawnAt,
    devUrl,
    async (args): Promise<TerminalSession> => {
      if (args.length !== 5)
        throw new Error("A project, a size and a folder are required");
      const project = key(args[0], "project");
      const cols = clampGeometry(args[1], 80);
      const rows = clampGeometry(args[2], 24);
      if (typeof args[3] !== "string" || args[3].length > 4_096)
        throw new Error("Choose a folder in this repository.");
      const folder = args[4];
      if (typeof folder !== "number" || !Number.isInteger(folder) || folder < 0)
        throw new Error("Choose one of this project's folders.");
      const cwd = await worktreeDirectory(project, folder, args[3]);
      return request<TerminalSession>({
        t: "spawn",
        project,
        cwd,
        cols,
        rows,
        kind: "shell",
        resume: undefined,
        card: null,
        instance: null,
        env: instanceEnv(null),
      });
    },
  );
  // Asked from the panel's + menu, which only exists beside a running
  // terminal — so starting the host here starts nothing it did not have.
  handle(
    terminalChannels.agents,
    devUrl,
    async (args): Promise<TerminalAgent[]> => {
      if (args.length !== 0) throw new Error("No arguments are taken");
      return request<TerminalAgent[]>({ t: "agents" });
    },
  );
  // Read in MAIN, not the pty host: a query of Lanework's session store
  // (FE-112), and the rail asks for this on every project, most of which
  // never open a terminal.
  handle(
    terminalChannels.agentSessions,
    devUrl,
    async (args): Promise<AgentSession[]> => {
      if (args.length !== 1) throw new Error("A project is required");
      return agentSessionsOf(key(args[0], "project"));
    },
  );
  handle(
    terminalChannels.agentSessionRename,
    devUrl,
    async (args): Promise<AgentSession[]> => {
      if (args.length !== 4)
        throw new Error("A project, a conversation and a name are required");
      const { project, key: mark } = markable(args);
      // Empty is "back to the CLI's own title".
      nameSession(sessionStore(), mark, args[3]);
      return agentSessionsOf(project);
    },
  );
  handle(
    terminalChannels.agentSessionPin,
    devUrl,
    async (args): Promise<AgentSession[]> => {
      if (args.length !== 4 || typeof args[3] !== "boolean")
        throw new Error("A project, a conversation and a pin are required");
      const { project, key: mark } = markable(args);
      pinSession(sessionStore(), mark, args[3]);
      return agentSessionsOf(project);
    },
  );
  handle(
    terminalChannels.agentSessionUnread,
    devUrl,
    async (args): Promise<AgentSession[]> => {
      if (args.length !== 4 || typeof args[3] !== "boolean")
        throw new Error(
          "A project, a conversation and an unread flag are required",
        );
      const { project, key: mark } = markable(args);
      unreadSession(sessionStore(), mark, args[3]);
      return agentSessionsOf(project);
    },
  );
  handle(
    terminalChannels.agentSessionConductor,
    devUrl,
    async (args): Promise<AgentSession[]> => {
      if (args.length !== 3)
        throw new Error("A project and a conversation are required");
      const { project, key: mark } = markable(args);
      releaseConductor(sessionStore(), mark);
      return agentSessionsOf(project);
    },
  );
  // NOTE: Deletes the CLI's own files for good (FE-57), and the store's row
  // with them. The id must be one this project lists (`markable`), and a
  // conversation a tab of ours is running is refused: the CLI would only
  // write it again.
  handle(
    terminalChannels.agentSessionDelete,
    devUrl,
    async (args): Promise<AgentSession[]> => {
      if (args.length !== 3)
        throw new Error("A project and a conversation are required");
      const { project, agent, id } = markable(args);
      // NOTE: agy keeps its history in its own profile's database, which
      // Lanework does not write (BE-25): Remove takes it off the rail.
      if (!isTerminalAgent(agent))
        throw new Error(
          "An Antigravity chat cannot be deleted here. Remove it from Lanework instead.",
        );
      if (await runningInTab(project, agent, id))
        throw new Error("Stop this conversation before deleting it.");
      const folder = await terminalFolder(project);
      if (!folder) throw new Error("This project has no folder here.");
      await deleteAgentTranscript(
        agentHome(),
        folder,
        agent,
        id,
        runOpencode,
        sessionStore(),
      );
      // FE-224: its last context count goes with it.
      if (agent === "claude")
        await sharedContextUsageStore()
          ?.forget(id)
          .catch(() => undefined);
      return agentSessionsOf(project);
    },
  );
  // NOTE: Takes a conversation off Lanework only (FE-112): its row, name and
  // pin go, and the CLI's files are not touched, so a later Pull finds it
  // again. `markable` first, and refused while a tab of ours runs it, as
  // Delete is: its writes would be read into nothing.
  handle(
    terminalChannels.agentSessionForget,
    devUrl,
    async (args): Promise<AgentSession[]> => {
      if (args.length !== 3)
        throw new Error("A project and a conversation are required");
      const { project, agent, id, key: mark } = markable(args);
      if (await runningInTab(project, agent, id))
        throw new Error("Stop this conversation before removing it.");
      sessionStore().removeSession(mark);
      return agentSessionsOf(project);
    },
  );
  // NOTE: Reads the CLIs' own files into Lanework's session store (FE-112),
  // in a worker thread, one Pull at a time. Only agents by name and a
  // project come off the wire: the folder is the one main wrote down for it,
  // so a page names no file to read.
  handle(
    terminalChannels.agentSessionsPull,
    devUrl,
    async (args): Promise<AgentPullResult> => {
      if (args.length !== 2)
        throw new Error("A project and the agents to pull from are required");
      const project = key(args[0], "project");
      const agents = pullAgents(args[1]);
      return pullInto(
        async () => {
          if (movedProjectTarget(project))
            throw new Error(
              "This board moved to the cloud. Pull from the cloud project.",
            );
          const folder = await terminalFolder(project);
          if (!folder)
            throw new Error("This project has no folder here to pull from.");
          return [{ project, folder }];
        },
        agents,
        true,
      );
    },
  );
  // Every project with a folder here, one after the other.
  handle(
    terminalChannels.agentSessionsPullAll,
    devUrl,
    async (args): Promise<AgentPullResult> => {
      if (args.length !== 1)
        throw new Error("The agents to pull from are required");
      const agents = pullAgents(args[0]);
      return pullInto(
        async () => {
          const targets: { project: string; folder: string }[] = [];
          for (const entry of await menuBarProjects()) {
            // The key the rail lists it by (`useProjectKey`).
            const project = entry.id ?? entry.slug;
            // Its conversations are its cloud board's (FE-142).
            if (movedProjectTarget(project)) continue;
            const folder = await terminalFolder(project).catch(() => null);
            if (folder) targets.push({ project, folder });
          }
          if (targets.length === 0)
            throw new Error("No project has a folder here to pull from.");
          return targets;
        },
        agents,
        false,
      );
    },
  );
  // What it read so far stays; the Pull's own answer says it was cancelled.
  handle(
    terminalChannels.agentSessionsPullCancel,
    devUrl,
    async (args): Promise<void> => {
      if (args.length !== 0) throw new Error("No arguments are taken");
      pullRun?.abort();
    },
  );
  // NOTE: Into the CLI's own archive. `markable` first, and refused while a
  // tab of ours runs it (FE-72/D5), as Delete is. The store marks it
  // archived, which drops the pin (FE-72/D3); the name stays, for the
  // archived list and for when it comes back.
  handle(
    terminalChannels.agentSessionArchive,
    devUrl,
    async (args): Promise<AgentSession[]> => {
      if (args.length !== 3)
        throw new Error("A project and a conversation are required");
      const { project, agent, id } = markable(args);
      // agy has no archive of its own to move it into (BE-25).
      if (!isTerminalAgent(agent))
        throw new Error("An Antigravity chat cannot be archived here.");
      if (await runningInTab(project, agent, id))
        throw new Error("Stop this conversation before archiving it.");
      const folder = await terminalFolder(project);
      if (!folder) throw new Error("This project has no folder here.");
      await archiveAgentTranscript(
        agentHome(),
        folder,
        agent,
        id,
        runCodex,
        sessionStore(),
      );
      return agentSessionsOf(project);
    },
  );
  handle(
    terminalChannels.agentArchivedSessions,
    devUrl,
    async (args): Promise<ArchivedAgentSession[]> => {
      if (args.length !== 1) throw new Error("A project is required");
      return archivedOf(key(args[0], "project"));
    },
  );
  handle(
    terminalChannels.agentSessionUnarchive,
    devUrl,
    async (args): Promise<ArchivedAgentSession[]> => {
      const { project, folder, agent, id } = await archivedOne(args);
      const had = await unarchiveAgentTranscript(
        agentHome(),
        folder,
        agent,
        id,
        runCodex,
        sessionStore(),
      );
      // Archived before the store kept it (FE-112): read in now, so the rail
      // lists it again without a Pull.
      if (!had) await readBackIn(project, folder, agent, id);
      return archivedOf(project);
    },
  );
  handle(
    terminalChannels.agentArchivedDelete,
    devUrl,
    async (args): Promise<ArchivedAgentSession[]> => {
      const { project, folder, agent, id } = await archivedOne(args);
      await deleteArchivedTranscript(
        agentHome(),
        folder,
        agent,
        id,
        sessionStore(),
      );
      return archivedOf(project);
    },
  );
  // NOTE: By ids alone (FE-35/D10): `subagentRequest` refuses any of another
  // shape, and the path is built from them inside the CLI's folder for this
  // project's own folder. A page cannot name a file to read.
  handle(
    terminalChannels.agentSubagent,
    devUrl,
    async (args): Promise<SubagentTranscript> => {
      const { project, ...which } = subagentRequest(args);
      const folder = await terminalFolder(project);
      if (!folder) throw new Error("This project has no folder here.");
      return readSubagentTranscript(agentHome(), folder, which);
    },
  );
  // NOTE: By ids alone, as a sub-agent is (FE-42): the transcript's path is
  // built inside Claude's folder, and an output's path is the one that
  // transcript recorded, read only inside the CLI's task folder.
  handle(
    terminalChannels.agentBackgroundTasks,
    devUrl,
    async (args): Promise<BackgroundTask[]> => {
      const { project, conversation } = backgroundRequest(args);
      const folder = await terminalFolder(project);
      if (!folder) throw new Error("This project has no folder here.");
      return readBackgroundTasksWithPids(agentHome(), folder, conversation);
    },
  );
  handle(
    terminalChannels.agentTaskOutput,
    devUrl,
    async (args): Promise<BackgroundTaskOutput> => {
      const { project, conversation, task } = taskOutputRequest(args);
      const folder = await terminalFolder(project);
      if (!folder) throw new Error("This project has no folder here.");
      return readTaskOutput(agentHome(), folder, conversation, task);
    },
  );
  handle(
    terminalChannels.agentStopTask,
    devUrl,
    async (args): Promise<{ stopped: number }> => {
      const { project, conversation, task } = taskOutputRequest(args);
      const folder = await terminalFolder(project);
      if (!folder) throw new Error("This project has no folder here.");
      return stopBackgroundTask(agentHome(), folder, conversation, task);
    },
  );
  // NOTE: By project alone (FE-68): the folders and the terminals whose
  // processes count are main's to resolve; Stop names a pid, and main checks
  // it still listens in this project before anything is signalled.
  handle(
    terminalChannels.ports,
    devUrl,
    async (args): Promise<ListeningPort[]> => {
      if (args.length !== 1) throw new Error("A project is required");
      const project = key(args[0], "project");
      return listPorts(
        await projectFolders(project),
        await liveTerminalPids(project),
      );
    },
  );
  handle(
    terminalChannels.stopPort,
    devUrl,
    async (args): Promise<{ stopped: number }> => {
      if (args.length !== 3)
        throw new Error("A project and a pid are required");
      const project = key(args[0], "project");
      return stopPort(
        await projectFolders(project),
        await liveTerminalPids(project),
        args[1] as number,
        args[2] as string,
      );
    },
  );
  // NOTE: By ids alone, as a sub-agent is read (FE-38): `factsRequest` refuses
  // any other shape, and the path is built inside the CLI's folder for this
  // project's own folder. Never part of the listing: the rail would pay
  // for every row's numbers to show none of them.
  handle(
    terminalChannels.agentFacts,
    devUrl,
    async (args): Promise<AgentFacts> => {
      const { project, agent, id } = factsRequest(args);
      const folder = await terminalFolder(project);
      if (!folder) throw new Error("This project has no folder here.");
      return readAgentFacts(agentHome(), folder, agent, id);
    },
  );
  // Asked by Settings when it shows the project, and only then (FE-38/D6):
  // it reads the end of every transcript the folder had this month.
  handle(
    terminalChannels.agentUsage,
    devUrl,
    async (args): Promise<AgentUsage | null> => {
      if (args.length !== 1) throw new Error("A project is required");
      const folder = await terminalFolder(key(args[0], "project"));
      if (!folder) return null;
      return readAgentUsage(agentHome(), folder);
    },
  );
  /**
   * The folder a conversation's transcript is filed under: an orchestration
   * worker's own worktree (its transcript names that `cwd`, not the
   * project's, so read under the project it matched nothing and the
   * Sessions panel of a worker's chat stayed empty), else the project's.
   */
  const transcriptFolder = async (
    project: string,
    conversation: string,
  ): Promise<string | null> =>
    workerFolderOf(project, conversation) ?? (await terminalFolder(project));
  // NOTE: By ids alone, as a sub-agent is (FE-39): `agentFilesRequest` refuses
  // any other shape, and every transcript's path is built inside the CLI's
  // folder for this project's own folder.
  handle(
    terminalChannels.agentFiles,
    devUrl,
    async (args): Promise<AgentFiles> => {
      const { project, ...which } = agentFilesRequest(args);
      const folder = await transcriptFolder(project, which.id);
      if (!folder) throw new Error("This project has no folder here.");
      return readAgentFiles(agentHome(), folder, which);
    },
  );
  // By ids alone, like agentFiles; a missing folder is an empty answer.
  handle(
    terminalChannels.agentWorkspace,
    devUrl,
    async (args): Promise<AgentWorkspace> => {
      const { project, ...which } = agentFilesRequest(args);
      const folder = await transcriptFolder(project, which.id);
      if (!folder)
        return { cwd: null, branch: null, worktree: null, commits: [] };
      return readAgentWorkspace(agentHome(), folder, which);
    },
  );
  // Only the conversations Lanework lists for this project (FE-39/D2,
  // FE-112).
  handle(
    terminalChannels.agentFilesForWorktree,
    devUrl,
    async (args): Promise<AgentFileMarks> => {
      if (args.length !== 1) throw new Error("A project is required");
      const project = key(args[0], "project");
      const folder = await terminalFolder(project);
      if (!folder) return { files: {}, partial: false };
      return agentFileMarks(
        agentHome(),
        folder,
        await agentSessionsOf(project),
      );
    },
  );
  handle(terminalChannels.reorder, devUrl, async (args): Promise<void> => {
    if (args.length !== 2)
      throw new Error("A project and an order are required");
    const project = key(args[0], "project");
    const ids = args[1];
    if (
      !Array.isArray(ids) ||
      ids.length > TERMINAL_LIMITS.perProject ||
      !ids.every((id) => typeof id === "string" && id.length <= 200)
    )
      throw new Error("A valid order is required");
    if (!host) return;
    await request({ t: "reorder", project, ids });
  });
  handle(terminalChannels.kill, devUrl, async (args): Promise<void> => {
    if (args.length !== 1) throw new Error("A terminal is required");
    const id = key(args[0], "terminal");
    if (!host) return;
    await request({ t: "kill", id });
  });

  let quitting = false;
  app.on("before-quit", (event) => {
    if (quitting || updateConfirmed || !host) return;
    event.preventDefault();
    void confirmQuit().then((go) => {
      if (!go) return;
      quitting = true;
      app.quit();
    });
  });
  onQuit("terminal", () => {
    // Whatever way the quit came, the tabs it kills stay on the list.
    tabKeeper?.freeze();
    pullRun?.abort();
    for (const entry of watching.values()) entry.stop();
    watching.clear();
    closeSessionStore();
    host?.kill();
  });
  // NOTE: The dev launcher restarts the app with SIGTERM on every
  // main-process save, and WAITS for it to exit. Behind the "a terminal is
  // still running" prompt that exit never comes: the old build keeps
  // running, unseen, and a change looks like it did nothing. A signal is not
  // a person quitting, so an unpackaged run stops without asking.
  if (!app.isPackaged)
    process.once("SIGTERM", () => {
      quitting = true;
      tabKeeper?.freeze();
      host?.kill();
      app.exit(0);
    });
}
