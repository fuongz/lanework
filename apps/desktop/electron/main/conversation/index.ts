// The main process's side of the conversation view: an agent conversation
// read as a chat, and the composer's headless engine.
//
// NOTE: As with the terminal, the page names a PROJECT and a conversation
// id, never a folder or a command:
// - the folder is the one main wrote down for the project
//   (`terminalFolder`);
// - the id is a UUID whose transcript is in the CLI's folder for it, or an
//   OpenCode `ses_` id its database has for that folder (FE-104);
// - settings come from the fixed lists.
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { app, BrowserWindow, dialog, shell, type WebContents } from "electron";
import { defaultInstanceId, isInstanceId } from "../../../shared/accounts";
import {
  assistantAskPlan,
  conductorRole,
  DEFAULT_ASSISTANT_POLICY,
  isAssistantLead,
  reportsToAssistant,
} from "../../../shared/assistant";
import {
  type ChainInfo,
  chainChannels,
} from "../../../shared/conductor-chains";
import {
  compactedSinceRules,
  conductorSettings,
  conductorTurn,
  DEFAULT_MAX_WORKERS,
  enabledConnectorNames,
  wrapUpPrompt,
} from "../../../shared/conductor-prompt";
import {
  type PaidStartAnswer,
  type PaidStartInfo,
  paidStartChannels,
  type SessionAction,
  type SessionCall,
  type SessionInputs,
  type SessionResults,
  type SessionStatus,
} from "../../../shared/conductor-sessions";
import {
  type ContextUsage,
  readContextUsage,
} from "../../../shared/context-usage";
import {
  AGENT_LABELS,
  type AgentModel,
  ANSWER_MAX,
  ANSWERS_MAX,
  type AssistantTurn,
  type Awaiting,
  agentOfModel,
  allModels,
  CONVERSATION_PAGE_TURNS_MAX,
  CONVERSATION_STATUS_MS,
  CONVERSATION_WINDOW_BYTES,
  CONVERSATION_WINDOW_TURNS,
  type ComposerSettings,
  type Conversation,
  type ConversationAgent,
  type ConversationEvent,
  type ConversationFacts,
  type ConversationHandoff,
  type ConversationHandoffLinks,
  type ConversationPage,
  type ConversationReplay,
  type ConversationSummary,
  type CustomModel,
  checkSettings,
  conversationChannels,
  DEFAULT_SETTINGS,
  type EarlierProposal,
  type EngineRetry,
  type EngineState,
  factsOf,
  type HandoffTurn,
  type ImagePreview,
  isOpenableUrl,
  isPermission,
  type LinkPreview,
  limitOver,
  type McpServersResult,
  type ModelPick,
  type NewChatPick,
  type OutgoingAttachment,
  type PeerTurn,
  type PermissionAnswer,
  type PermissionRequest,
  type PowerSettings,
  type SendRequest,
  type SessionTokens,
  type Suggestion,
  type SwitchAgentRequest,
  setAntigravityModels,
  setClaudeModels,
  setCodexModels,
  setCustomModels,
  setOpenCodeModels,
  settingsFor,
  splitSummary,
  type ToolOutput,
  type Turn,
  type TurnSession,
  turnBytes,
  type UsageLimitsState,
  windowStart,
  withSummary,
} from "../../../shared/conversation";
import {
  ControlInputError,
  canConduct,
  LEAD_REF_PATTERN,
  leadConnectorRule,
  parseTeamLead,
  sessionConnectorRule,
  type TeamLead,
} from "../../../shared/orchestration";
import {
  deriveProposals,
  latestReadyProposal,
  readConductorEnvelope,
  readEnvelope,
} from "../../../shared/orchestration-proposals";
import type { PermissionPreview } from "../../../shared/permission-preview";
import {
  isAgentSessionId,
  isAgentSessionIdOf,
  isCardRef,
  SESSION_AGENTS,
  type SessionLauncher,
} from "../../../shared/terminal";
import { controlCliPath } from "../../control/install";
import { sessionKey } from "../../session-store";
import {
  assignConversation,
  conversationInstance,
  findInstance,
  instanceStore,
  isSignedIn,
  onInstanceRemoval,
  registerInstanceSwitcher,
} from "../accounts/instances";
import { instanceQuota } from "../accounts/quota";
import { agyCli } from "../antigravity/installation";
import {
  AGY_DEFAULT_INSTANCE_ID,
  hasProfile as hasAgyProfile,
} from "../antigravity/paths";
import { settingSlot } from "../app-db/settings";
import { AssistantProfileStore } from "../assistant/profile";
import { assistantConversationOf, assistantLeadOf } from "../assistant/project";
import {
  grantReply,
  hasReply,
  markTold,
  spendReply,
} from "../assistant/reports";
import { routineToolCall } from "../assistant/routine-tools";
import { assistantPolicyOf } from "../autonomy/service";
import { activeClaude } from "../connectors/active-claude";
import { connectorInventory } from "../connectors/inventory";
import { setAntigravityModelSource } from "../harness/antigravity-ipc";
import { assertHarnessEnabled, isHarnessEnabled } from "../harness/enabled";
import { belowMinimumNow } from "../harness/minimums";
import { broadcast, handle, hearInMain, sendTo, windowContents } from "../ipc";
import { latestPerWindow } from "../lwk-search";
import { setLwkMode } from "../lwk-serve";
import { notify } from "../notifications";
import {
  controlEndpoint,
  isWorkerConversation,
  isWorkerFolder,
  orchestrationMain,
  visibleText,
  workerFolderOf,
} from "../orchestration";
import {
  type EngineTarget,
  setConnectorSource,
  setSessionsEnv,
} from "../orchestration/engine-tap";
import {
  createConductor,
  leadsMain,
  onTeamLeadsChanged,
  teamLeadOf,
} from "../orchestration/leads";
import { readInstances } from "../orchestration/quota";
import { assistantProfileFile, conductorMemoryFile } from "../paths";
import { addsOfCard } from "../permission-preview";
import { setPermissionConductors } from "../permissions/gate";
import { knownProject, projectFolders, terminalFolder } from "../projects";
import { watchProjectTurns } from "../projects/move-turns";
import { accountDir, isSlug } from "../projects/store";
import { onQuit } from "../quit";
import { routineFolderOf, routineLoop, routines } from "../routines";
import {
  agentSessionsOf,
  bindConductorConversation,
  conductorConversationOf,
  conductorConversationsIn,
  conductorOfConversation,
  doneLaunching,
  launcherOfConversation,
  managerOf,
  managerOfConversation,
  nameConversation,
  noteLaunching,
  registerAgentSession,
  sessionStore,
  sessionTitleOf,
  setChainSteps,
  setRailThreads,
  setSessionUserAccess,
  settleAntigravitySession,
  settleOpencodeSession,
  threadsChanged,
} from "../terminal";
import { readAgentFacts } from "../terminal/agent-facts";
import { releaseConductor } from "../terminal/agent-marks";
import { runningBackgroundCount } from "../terminal/background-tasks";
import { opencodeDataDir } from "../terminal/opencode-sessions";
import {
  opencodeGoKey,
  opencodeServiceUsage,
} from "../terminal/opencode-usage";
import { onCodexReset, usageWindowsOf } from "../terminal/usage";
import { agentHomeDir } from "../test-seams";
import { markTurnCut } from "../transcripts/activity";
import { claudeSessionTokens } from "../transcripts/tokens";
import { probeAntigravityOptions } from "./antigravity-engine";
import {
  isAntigravityConversation,
  readAntigravityConversation,
} from "./antigravity-log";
import {
  createAntigravityModels,
  keptAntigravityModels,
} from "./antigravity-models";
import { awaitingNotice, createAwaitingLedger } from "./awaiting";
import { markCardRun } from "./card-runs";
import { createAgentCli, createClaudeCli } from "./claude-cli";
import { cachedOf, createClaudeModels } from "./claude-models";
import { claudeJsonFor, isClaudeTrusted } from "./claude-trust";
import { createCodexModels } from "./codex-models";
import {
  codexFacts,
  codexRolloutPath,
  latestCodexProposal,
  readCodexConversation,
} from "./codex-transcript";
import { compactEnv } from "./compact-window";
import {
  CONTINUE_REQUEST,
  conductorRunsOf,
  createManageCap,
  planConductorUpdate,
  refuse,
  resetConductor,
  updateResult,
  wrapReplyOf,
} from "./conductor-manage";
import { ConductorMemoryStore } from "./conductor-memory";
import { ConductorSessions } from "./conductor-sessions";
import { type ConductorStopDeps, stopConductor } from "./conductor-stop";
import { createContextUsageStore } from "./context-usage-store";
import { createEngines } from "./engine";
import { forkConversation } from "./fork";
import {
  buildHandoff,
  type ChainSession,
  createHandoffStore,
  handoffBudget,
  handoffTitle,
} from "./handoff";
import { type ImageScope, openableImage, previewImage } from "./image-preview";
import { createLinkPreviews } from "./link-preview";
import { claudePidsOn } from "./live-claude";
import { controlShimPath } from "./mcp-args";
import {
  boardFor,
  claudeLaneworkEntry,
  codexHasDeveloperInstructions,
  codexHasLaneworkTable,
  codexLaneworkTakesHeaders,
  localMcpFor,
} from "./mcp-binding";
import { describeServers, userMcpEntries } from "./mcp-probe";
import {
  claudePeerAdapter,
  type Endpoint,
  laneworkAdapter,
  MessageGateway,
  MessagingError,
} from "./messaging/gateway";
import {
  allowedPairsOf,
  type Consent,
  conductorPairOf,
  createMessagingPolicy,
} from "./messaging/policy";
import { unopenedConductors } from "./messaging/unopened";
import { openCodeClient } from "./opencode-client";
import { OpenCodeControl } from "./opencode-control";
import { createOpenCodeModels, openCodeModelsOfIds } from "./opencode-models";
import {
  createOpenCodeService,
  listOpenCodeModelIds,
} from "./opencode-service";
import {
  isOpenCodeConversation,
  readOpenCodeConversation,
} from "./opencode-transcript";
import { contentOf, isMessageId, sendRequest } from "./outgoing";
import { reportOf } from "./peer-report";
import { createPhoneTurns, isEnvelope } from "./phone-turn";
import {
  appCompactWindow,
  idleLimitMs,
  readPowerSettings,
  warmCap,
  writePowerSettings,
} from "./power";
import type { Outgoing } from "./queue";
import { createSettingsStore } from "./settings-store";
import {
  listCommands,
  projectFiles,
  rankCommands,
  suggestFiles,
} from "./suggest";
import { indexTurns, readThread, type ThreadSession } from "./thread-read";
import {
  claudeFacts,
  latestClaudeProposal,
  readConversation,
  readToolOutput,
  transcriptPath,
} from "./transcript";
import { createUsageLimits, keptOf } from "./usage-limits";

/**
 * How the composer finds and stops a pty running Claude on a conversation.
 *
 * The terminal's own list is the exact answer; Claude's pid files
 * (`live-claude.ts`) catch a Claude in any other terminal app (FE-62/D3).
 */
interface TerminalBridge {
  terminalOn: (
    project: string,
    conversation: string,
    ours: ReadonlySet<number>,
  ) => Promise<string | null>;
  kill: (terminalId: string) => Promise<void>;
  /**
   * Calls `listener` whenever a terminal starts or stops, until the returned
   * function is called. Injected (FE-80, AM-10) so this feature does not
   * import the terminal's; the pid-file bridge has no terminals to watch.
   */
  onRunningChanged?: (listener: () => void) => () => void;
}

/**
 * Where Claude keeps its conversations, with the terminal's test seam
 * (`agentHomeDir`, unpackaged only).
 */
function agentHome(): string {
  return agentHomeDir();
}

/**
 * Where OpenCode keeps its database, under the test seam's home too.
 *
 * NOTE: OpenCode's own variables count only for the real home, as the rail
 * reads them (`terminal/agent-sessions.ts`).
 */
function opencodeData(): string {
  const home = agentHome();
  return opencodeDataDir(home, process.env, home === homedir());
}

/** A conversation id of any CLI: a UUID, or OpenCode's `ses_` (FE-104). */
function isConversationId(value: unknown): value is string {
  return isAgentSessionId(value) || isAgentSessionIdOf("opencode", value);
}

/**
 * The transcript's turns with the engine's running ones over them.
 *
 * OpenCode writes a step to its database only as the step ends: mid-turn,
 * what the engine drew from its events is newer. From the first turn the
 * engine holds, its turns stand in for the database's.
 */
function withLive(turns: Turn[], live: Turn[]): Turn[] {
  if (!live.length) return turns;
  const ids = new Set(live.map((turn) => turn.id));
  const first = turns.findIndex((turn) => ids.has(turn.id));
  const kept = first >= 0 ? turns.slice(0, first) : turns;
  return [...kept.filter((turn) => !ids.has(turn.id)), ...live];
}

/** The most team leads one ask for a latest proposal may carry. */
const PROPOSAL_LEADS_MAX = 256;

/**
 * The team leads the page sent with an ask for a latest proposal: each
 * checked as a lead from the page is, and one that fails left out (its
 * proposal is then checked against the whole catalog, as the card does
 * while the list is still being read).
 *
 * @throws When `value` is not a list.
 */
function proposalLeads(value: unknown): TeamLead[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > PROPOSAL_LEADS_MAX)
    throw new Error("A list of team leads is required");
  const out: TeamLead[] = [];
  for (const lead of value) {
    const source = (lead as { source?: unknown } | null)?.source;
    try {
      out.push(parseTeamLead(lead, source === "repo" ? "repo" : "personal"));
    } catch {
      // Not a lead this app wrote: never trusted.
    }
  }
  return out;
}

/** A conductor's sessions, once the conversation view registered. */
let sessions: ConductorSessions | null = null;

/**
 * What a conductor's Stop asks of the chat's engines, once the conversation
 * view registered.
 */
let stoppable: Omit<ConductorStopDeps, "runsOf" | "stopRun"> | null = null;

/**
 * The chat's side of a conductor's Stop: its engines, its sessions, its
 * held reports. The runs are orchestration's, added by `main/index.ts`.
 * Refused before the conversation view registered.
 */
export const conductorEngines: Omit<ConductorStopDeps, "runsOf" | "stopRun"> = {
  alive: (project) => ready().alive(project),
  working: (project, conversation) => ready().working(project, conversation),
  conductorOf: (project, conversation) =>
    ready().conductorOf(project, conversation),
  sessionsOf: (project, lead) => ready().sessionsOf(project, lead),
  hold: (project, lead, conversations) =>
    ready().hold(project, lead, conversations),
  close: (project, conversation) => ready().close(project, conversation),
};

function ready(): Omit<ConductorStopDeps, "runsOf" | "stopRun"> {
  if (!stoppable) throw new Error("Conversations are not ready yet.");
  return stoppable;
}

/** A card a conversation shows now, with where it runs (FE-165). */
export interface PendingPermissionCard {
  /** The project and native session the card belongs to. */
  project: string;
  conversation: string;
  agent: ConversationAgent;
  /** Its checkout: a worker's own worktree. */
  folder: string;
  request: PermissionRequest;
}

let pendingCards:
  | ((
      project: unknown,
      conversation: unknown,
      id: string,
    ) => Promise<PendingPermissionCard | null>)
  | null = null;

/**
 * Card `id` of conversation `conversation` (a thread's head names its newest
 * session), for "Always allow"; null when it is no longer shown.
 *
 * @throws When the conversation view has not registered yet, or the
 *   project or conversation is not valid.
 */
export function pendingPermission(
  project: unknown,
  conversation: unknown,
  id: string,
): Promise<PendingPermissionCard | null> {
  if (!pendingCards) throw new Error("Conversations are not ready yet.");
  return pendingCards(project, conversation, id);
}

// ─── The project Assistant's reach (FE-206) ─────────────────────────────────
//
// What `assistant/` needs of the chat: what waits on the user, the page's
// own answer to a permission card, a conductor's chains, a conversation's
// turns, and a hidden turn sent to the Assistant. Every call is the one the
// page's IPC makes, never a copy of it.

/** A conversation whose engine waits on the user, with what it asks. */
export interface AwaitingConversation {
  /** The thread's head, as the page names it. */
  conversation: string;
  agent: ConversationAgent;
  /** Its conductor answers it (a managed session), not the user. */
  managed: boolean;
  /** Epoch ms its first open request was asked. */
  since: number;
  /** Its open requests, in full, oldest first. */
  requests: PermissionRequest[];
}

export interface AssistantConversationBridge {
  /** Every conversation of `project` an engine waits on the user in. */
  awaiting(project: string): AwaitingConversation[];
  /**
   * Answer a permission or question card as the page's `answerPermission`
   * does, its gate included.
   *
   * @throws When a conductor manages the session, or it was answered.
   */
  answer(
    project: string,
    conversation: string,
    id: string,
    answer: PermissionAnswer,
  ): Promise<void>;
  /** A project's chains waiting on the user (`ChainRunner.waitingOnUser`). */
  chainsWaiting(project: string): Promise<ChainInfo[]>;
  /** The page's approve or deny of a chain's check (`chain:approve-check`). */
  approveCheck(
    project: string,
    chainId: string,
    allow: boolean,
  ): Promise<ChainInfo>;
  /** The user's OK on a paid step or more rounds. */
  continueChain(project: string, chainId: string): Promise<ChainInfo>;
  /** A project's `sessions.start` calls waiting on the user (FE-223). */
  paidStartsWaiting(project: string): PaidStartInfo[];
  /** The chat card's Allow or Deny of one (`paidStartChannels.answer`). */
  answerPaidStart(
    project: string,
    approvalId: string,
    allow: boolean,
  ): Promise<PaidStartAnswer>;
  /** The page's Stop of a chain (`chain:stop`). */
  stopChain(project: string, chainId: string): Promise<ChainInfo>;
  /** Every turn of a conversation, as `read` with `full` answers it. */
  read(project: string, conversation: string): Promise<Conversation>;
  /** Whether a process runs for the conversation's newest session now. */
  alive(project: string, conversation: string): boolean;
  /** Whether its newest session runs a turn now. */
  working(project: string, conversation: string): boolean;
  /** The thread's head of native session `conversation`. */
  headOf(conversation: string): string;
  /** The conductor whose own conversation it is, or null. */
  conductorOf(project: string, conversation: string): Promise<string | null>;
  /**
   * Send `text` to a conductor's conversation as main tells a conductor of
   * its sessions: one turn, on its own settings. Starts its process when
   * none runs.
   */
  sendHidden(
    project: string,
    conversation: string,
    text: string,
  ): Promise<EngineState>;
  /**
   * Start a short headless conversation of its own, as a routine's run does
   * (FE-234/D3c): `conversation` is a new id, `text` its only turn, `settings`
   * what it runs on. Heard through the engine events like any other.
   */
  startRun(
    project: string,
    conversation: string,
    folder: string,
    text: string,
    settings: ComposerSettings,
  ): Promise<EngineState>;
  /** End the process of a conversation `startRun` started. */
  closeRun(project: string, conversation: string): Promise<void>;
}

let assistantReach: AssistantConversationBridge | null = null;

/**
 * The chat's side of the project Assistant (FE-206).
 *
 * @throws Before the conversation view registered.
 */
export function assistantBridge(): AssistantConversationBridge {
  if (!assistantReach) throw new Error("Conversations are not ready yet.");
  return assistantReach;
}

// ─── The mobile gateway's reach (BE-39) ─────────────────────────────────────
//
// What `mobile/rpc.ts` needs of the chat to show a paired phone its sessions,
// read only: a project's list, a transcript window with its `seq`, older
// turns, the events after a cursor, and every numbered event as it happens.
// User-grade, like the page's own IPC: nothing here sends, stops or answers,
// and nothing is the conductor's `sendHidden`.

/** An event as the stream numbers it (a thread's events are its head's). */
export type RemoteEvent = ConversationEvent & { seq: number };

/** One row of a project's session list, named by its thread's head. */
export interface RemoteSessionRow {
  conversation: string;
  agent: ConversationAgent;
  title: string;
  model: string;
  /** ISO. */
  updatedAt: string;
  /** A conductor runs it and keeps the user out: view only. */
  managed: boolean;
  status: SessionStatus;
  /** Requests an engine waits on in it, the conductor's included. */
  waitingCount: number;
}

/** A conversation read the way `read` answers it, windowed, with its `seq`. */
export interface RemoteTranscript {
  /** The thread's head. */
  conversation: string;
  /** The newest turns; `earlier` more come before them. */
  turns: Turn[];
  earlier: number;
  /** Taken with nothing awaited after the read: see `read`'s IPC. */
  seq: number;
  engine: EngineState;
  managed: boolean;
}

/** A conversation an engine waits on a person in. */
export interface RemoteWaiting {
  project: string;
  conversation: string;
  title: string;
  /** ISO of its first open request. */
  since: string;
  /** Its conductor answers it, not the user. */
  managed: boolean;
  count: number;
}

export interface RemoteConversationBridge {
  /** Whether `conversation` is a listed session of `project`. */
  has(project: string, conversation: string): Promise<boolean>;
  /** The thread's head `conversation` belongs to. */
  headOf(project: string, conversation: string): Promise<string>;
  /**
   * Up to `limit` sessions of `project`, newest first, after the row
   * (`updatedAt`, `id`) when given; `more` when there are further rows.
   */
  list(
    project: string,
    after: { updatedAt: string; id: string } | null,
    limit: number,
  ): Promise<{ rows: RemoteSessionRow[]; more: boolean }>;
  read(project: string, conversation: string): Promise<RemoteTranscript>;
  /**
   * The turns before `before`, the IPC's `readBefore`; null when `before` is
   * not in the conversation (it changed: read it again).
   */
  earlier(
    project: string,
    conversation: string,
    before: string,
    limit: number,
  ): Promise<ConversationPage | null>;
  /** The events after `after`, or null events when main no longer holds them. */
  replaySince(
    project: string,
    conversation: string,
    after: number | null,
  ): Promise<ConversationReplay>;
  /** Every numbered event, as a window hears it; returns the removal. */
  addTap(listener: (event: RemoteEvent) => void): () => void;
  /**
   * The project Assistant's conversation, as the wire names it (its thread's
   * head), or null while the user never opened it on the Mac. It never
   * creates it: `startAssistant` does.
   */
  assistant(project: string): Promise<string | null>;
  /**
   * The project Assistant's conversation, made when it has none (BE-54):
   * a Claude id kept on the rail for the Assistant, with no process and no
   * turn, so it costs nothing until the first send (the phone's or the
   * Mac's) starts it fresh under that id. `created` is false for one that
   * was there. Racing calls make one. Throws when the Assistant's model is
   * not Claude's: only Claude takes an id it is given.
   */
  startAssistant(
    project: string,
  ): Promise<{ conversation: string; created: boolean }>;
  /**
   * Clear the project Assistant's conversation (BE-55): the Mac's reset of a
   * conductor, then a new id reserved as `startAssistant` makes one.
   * `previous` is the one let go, `conversation` the new one.
   *
   * @throws {ManageRefusal} While it answers or another change holds it
   *   (`busy`), after three resets this hour (`capped`), with no conversation
   *   (`gone`).
   */
  clearAssistant(
    project: string,
  ): Promise<{ conversation: string; previous: string }>;
  /**
   * Wrap up the project Assistant's conversation (BE-55): the Mac's Wrap up,
   * so it is asked for a handoff, waited for, and its next conversation
   * starts from it. Answers once the wrap-up is asked, with `finished` for
   * the rest: `summary` is the handoff.
   *
   * @throws {ManageRefusal} As `clearAssistant`, before anything is asked.
   *   `finished` rejects with `failed` when the turn ended without a handoff
   *   (the conversation is kept).
   */
  wrapupAssistant(project: string): Promise<{
    finished: Promise<{
      conversation: string;
      previous: string;
      summary: string;
    }>;
  }>;
  /** The conversations of `projects` an engine waits on a person in. */
  waiting(projects: readonly string[]): Promise<RemoteWaiting[]>;
  /** The engine's state for the thread `conversation` belongs to. */
  state(project: string, conversation: string): Promise<EngineState>;
  /**
   * Why the user may not send to or stop `conversation` from a phone, or
   * null when they may: the checks `send` and `stop` run first.
   */
  refusal(project: string, conversation: string): Promise<RemoteRefusal | null>;
  /**
   * A prompt as the user's own: the page's send path, with the
   * conversation's last settings and no attachments.
   */
  send(
    project: string,
    conversation: string,
    text: string,
  ): Promise<RemoteOutcome>;
  /** Stop the conversation's turn as the user; an idle one is fine. */
  stop(project: string, conversation: string): Promise<RemoteOutcome>;
  /** The cards still waiting in the thread `conversation` belongs to, oldest first. */
  permissions(
    project: string,
    conversation: string,
  ): Promise<RemotePermission[]>;
  /** Every card waiting in `projects`, oldest first, conductors' included. */
  cards(projects: readonly string[]): Promise<RemotePermission[]>;
  /**
   * Whether `requestId` waits in the thread, and what a plain `git add` in
   * its command would stage (the Mac card's preview); null for none.
   */
  adds(
    project: string,
    conversation: string,
    requestId: string,
  ): Promise<PermissionPreview | null>;
  /**
   * Answer a card as the user: the page's `answerAsUser` path with an
   * answer main builds from `answer`. First answer wins; one that comes
   * second, or after the Mac's, is `gone`.
   */
  answer(
    project: string,
    conversation: string,
    requestId: string,
    answer: RemoteAnswer,
  ): Promise<RemoteAnswerOutcome>;
}

/**
 * A card that waits on the user in a conversation, as the gateway gets it:
 * the engine's own request, with where it was asked. The gateway maps it to
 * the phone's view (`mobile/wire.ts`); this object never leaves main.
 */
export interface RemotePermission {
  /** The engine's project key. */
  project: string;
  /** The thread's head, as the page names it. */
  conversation: string;
  request: PermissionRequest;
  /** A conductor answers it: the phone only watches. */
  managed: boolean;
  /** ISO of when it was asked. */
  askedAt: string;
}

/**
 * What a phone may answer, already narrowed: allow once or deny, a deny's
 * words, a question card's answers. Never a mode or a rule.
 */
export type RemoteAnswer =
  | { decision: "allow_once"; answers?: Record<string, string> }
  | { decision: "deny"; message?: string };

/** What a phone's answer did: applied, or why not. */
export type RemoteAnswerOutcome =
  | { ok: true }
  | { ok: false; refused: "gone" | RemoteRefusal };

/** Why a phone may not drive a session: the contract's `managed`, `worker`, `terminal`. */
export type RemoteRefusal = "managed" | "worker" | "terminal";

/** What a phone's send or stop did: the engine after it, or why not. */
export type RemoteOutcome =
  | { ok: true; engine: EngineState }
  | { ok: false; refused: RemoteRefusal };

let remoteReach: RemoteConversationBridge | null = null;

/**
 * The chat's side of the mobile gateway (BE-39).
 *
 * @throws Before the conversation view registered.
 */
export function remoteBridge(): RemoteConversationBridge {
  if (!remoteReach) throw new Error("Conversations are not ready yet.");
  return remoteReach;
}

type EventListener = (event: ConversationEvent) => void;
const eventListeners = new Set<EventListener>();

/**
 * Hear every engine event in main, as the chat's own listener does (FE-206:
 * the Assistant is told when a conductor's turn ends). Returns the
 * unsubscribe.
 */
export function onConversationEvent(listener: EventListener): () => void {
  eventListeners.add(listener);
  return () => eventListeners.delete(listener);
}

/** A control call a conversation's process made, and what it answered. */
export interface ConductorCallDone {
  project: string;
  /** The caller's own conversation; null before it has an id. */
  conversation: string | null;
  call: SessionCall;
  result: SessionResults[SessionAction];
}
type CallListener = (done: ConductorCallDone) => void;
const callListeners = new Set<CallListener>();

/**
 * Hear every control call that succeeded (FE-206: the Assistant's activity
 * log records what it started and whom it messaged). Returns the
 * unsubscribe.
 */
export function onConductorCall(listener: CallListener): () => void {
  callListeners.add(listener);
  return () => callListeners.delete(listener);
}

/** The most conversations {@link registerConversation} remembers a conductor of. */
const CONDUCTOR_SEEN_MAX = 256;
/** The most permission requests remembered as notified to the person. */
const NOTIFIED_ASKS_MAX = 500;
/** How long one retry notice covers a conversation's later tries. */
const RETRY_NOTICE_MS = 15 * 60_000;
/**
 * What a switch of a thread carries when its newest session was handed a
 * block that named its turns (BE-04): only that session's turns, and the
 * earlier sessions with their turn counts for the pointer to `thread.read`.
 * Null for a lone conversation, or a thread whose last link is older than
 * that (rebuilt whole, BE-04/D2).
 *
 * @param turns The whole thread's, stitched (`readWhole`).
 * @param newest The newest session, the source of the switch.
 */
function deltaOf(
  chain: readonly ChainSession[],
  turns: readonly Turn[],
  newest: string,
): {
  turns: Turn[];
  earlier: { conversation: string; agent: ConversationAgent; turns: number }[];
} | null {
  if (chain.length < 2 || !chain.at(-1)?.link?.carried.through) return null;
  const counts = new Map<string, number>();
  for (const entry of indexTurns(turns, newest))
    if (entry) counts.set(entry.session, entry.index + 1);
  return {
    turns: turns.filter(
      (turn) =>
        turn.role !== "handoff" &&
        (turn.session?.conversation ?? newest) === newest,
    ),
    earlier: chain
      .filter((entry) => entry.conversation !== newest)
      .map((entry) => ({
        conversation: entry.conversation,
        agent: entry.agent,
        turns: counts.get(entry.conversation) ?? 0,
      })),
  };
}

/**
 * The most context, in tokens, an earlier session may hold to be forked
 * for a switch back to its CLI (BE-05/D3): its last turn's size plus the
 * turns since. Conservative, as the app knows no model's window; a session
 * past it gets a fresh one and the handoff block, as before.
 */
const FORK_CONTEXT_MAX = 150_000;

/**
 * A session's own turns: a fork's (BE-05) without the copy of the earlier
 * session it starts with, which the thread reads under that one.
 *
 * @param link The handoff that started the session; null for the head.
 */
function ownTurns(
  link: ConversationHandoff | null | undefined,
  turns: Turn[],
): Turn[] {
  const forked = link?.forked;
  if (!forked) return turns;
  const at = forked.lastTurn
    ? turns.findIndex((turn) => turn.id === forked.lastTurn)
    : -1;
  return turns.slice(at >= 0 ? at + 1 : Math.min(forked.turns, turns.length));
}

/**
 * About how many tokens of context `turns` hold: the last answer's usage
 * (its input, cached and output), else their text at 4 bytes a token.
 */
function contextOf(turns: readonly Turn[]): number {
  for (let at = turns.length - 1; at >= 0; at--) {
    const turn = turns[at];
    if (turn?.role === "assistant" && turn.usage)
      return turn.usage.input + turn.usage.cached + turn.usage.output;
  }
  return Math.ceil(Buffer.byteLength(JSON.stringify(turns)) / 4);
}

/** The most sessions `thread.read` follows back through handoffs (BE-03). */
const THREAD_SESSIONS_MAX = 16;

/**
 * Where conductor `conductorId` keeps its memory of `project` (FE-128): in
 * the project's own folder under `<home>/projects`, as `projects/store.ts`
 * names it.
 */
async function conductorMemoryPath(
  project: string,
  conductorId: string,
): Promise<string> {
  const { record, project: found } = await knownProject(project);
  if (!isSlug(found.slug)) throw new Error("That project key is not valid.");
  return conductorMemoryFile(join(accountDir(record), found.slug), conductorId);
}

/**
 * Every conductor's memory, one store for the conductor's own calls and the
 * page's (`leads.memory`, `leads.saveMemoryNotes`): writes to one file never
 * cross.
 */
export const conductorMemory = new ConductorMemoryStore({
  fileOf: conductorMemoryPath,
});

/**
 * The Assistant's profile of the user (FE-218): one store for its own
 * `memory.*` calls and the settings page.
 */
export const assistantProfile = new AssistantProfileStore(() =>
  assistantProfileFile(),
);

/**
 * What the control server asks of a conductor's sessions: who a token is,
 * and one call for it. Refused before the conversation view registered.
 */
/** Control calls already passed to {@link onConductorCall}'s listeners. */
const heardCalls = new WeakSet<Promise<unknown>>();

/**
 * The project Assistant's calls on the project's other conductors (BE-21),
 * answered here rather than by {@link ConductorSessions}: their reach is
 * the chat's (engines, the rail's store, the leads).
 */
const MANAGE_ACTIONS: ReadonlySet<SessionAction> = new Set([
  "conductors.stop",
  "conductors.reset",
  "conductors.update",
  // FE-234: its routines, answered in `assistant/routine-tools.ts`.
  "routines.list",
  "routines.create",
  "routines.update",
  "routines.set_enabled",
]);
type RoutineCall = Extract<SessionCall, { action: `routines.${string}` }>;
type ConductorManageCall = Extract<
  SessionCall,
  { action: "conductors.stop" | "conductors.reset" | "conductors.update" }
>;
type ManageCall = ConductorManageCall | RoutineCall;
let manage:
  | ((
      project: string,
      conversation: string | null,
      call: ManageCall,
    ) => Promise<SessionResults[ManageCall["action"]]>)
  | null = null;
/**
 * {@link MANAGE_ACTIONS} calls by `project\0conversation\0requestId`: a wrap-up
 * outlasts the control server's wait, and its retry under the same id must
 * answer the same call, never run it twice.
 */
const manageRequests = new Map<
  string,
  Promise<SessionResults[SessionAction]>
>();
const MANAGE_REQUESTS_MAX = 256;

function manageCall(
  caller: { project: string; conversation: () => string | null },
  call: ManageCall,
  requestId: string,
): Promise<SessionResults[SessionAction]> {
  const conversation = caller.conversation();
  const key = `${caller.project}\0${conversation ?? ""}\0${requestId}`;
  const seen = manageRequests.get(key);
  if (seen) return seen;
  if (!manage) throw new Error("Conversations are not ready yet.");
  const answer = manage(caller.project, conversation, call);
  manageRequests.set(key, answer);
  if (manageRequests.size > MANAGE_REQUESTS_MAX)
    manageRequests.delete(manageRequests.keys().next().value as string);
  // A refusal may be fixed and sent again under the same id.
  answer.catch(() => manageRequests.delete(key));
  return answer;
}

export const conductorSessionsControl = {
  callerOf: (token: string) => sessions?.callerOf(token) ?? null,
  call: (
    caller: NonNullable<ReturnType<ConductorSessions["callerOf"]>>,
    call: SessionCall,
    requestId: string,
  ): Promise<SessionResults[SessionAction]> => {
    if (!sessions) throw new Error("Conversations are not ready yet.");
    const answer = MANAGE_ACTIONS.has(call.action)
      ? manageCall(caller, call as ManageCall, requestId)
      : sessions.call(caller, call, requestId);
    // NOTE: A retry under the same request id answers the same promise:
    // heard once.
    if (heardCalls.has(answer)) return answer;
    heardCalls.add(answer);
    // FE-206: heard once it succeeded; a listener never changes the answer.
    void answer.then(
      (result) => {
        const done: ConductorCallDone = {
          project: caller.project,
          conversation: caller.conversation(),
          call,
          result,
        };
        for (const listener of callListeners) {
          try {
            listener(done);
          } catch (error) {
            console.error("A control call listener failed", error);
          }
        }
      },
      () => undefined,
    );
    return answer;
  },
};

/** How long a project's `/` commands are reused before they are read again. */
const COMMANDS_MS = 30_000;

/** The last `/` commands read, by project. */
const commandCache = new Map<
  string,
  { at: number; all: Promise<Suggestion[]> }
>();

/**
 * Every `/` command `project` offers, for each key the composer sends.
 *
 * Read once and kept (FE-92): finding the project's folder may wait on the
 * network, and `/` must open at once. Older than {@link COMMANDS_MS}, the
 * list kept still answers while a new one is read behind it.
 */
function commandsOf(
  project: string,
  agent: ConversationAgent = "claude",
): Promise<Suggestion[]> {
  const read = () =>
    terminalFolder(project).then((folder) =>
      listCommands(agentHome(), folder, agent),
    );
  // By agent too: OpenCode's list is not Claude's (FE-105/D3).
  const cacheKey = `${project}\0${agent}`;
  const cached = commandCache.get(cacheKey);
  if (!cached) {
    const all = read();
    commandCache.set(cacheKey, { at: Date.now(), all });
    all.catch(() => commandCache.delete(cacheKey));
    if (commandCache.size > 16)
      commandCache.delete(commandCache.keys().next().value as string);
    return all;
  }
  if (Date.now() - cached.at > COMMANDS_MS) {
    cached.at = Date.now();
    const next = read();
    next
      .then(() => commandCache.set(cacheKey, { at: Date.now(), all: next }))
      .catch(() => {});
  }
  return cached.all;
}

/**
 * A {@link TerminalBridge} that finds any live Claude on the conversation by
 * its pid file, with `pid:<n>` as its id.
 */
export function pidFileBridge(): TerminalBridge {
  return {
    async terminalOn(_project, conversation, ours) {
      const [pid] = await claudePidsOn(agentHome(), conversation, ours);
      return pid ? `pid:${pid}` : null;
    },
    async kill(terminalId) {
      const pid = Number(/^pid:(\d+)$/.exec(terminalId)?.[1]);
      if (!Number.isInteger(pid) || pid <= 0) return;
      try {
        // What a pty's own kill sends.
        process.kill(pid, "SIGHUP");
      } catch {
        // Gone already.
      }
    },
  };
}

/**
 * A short non-empty string the page sent, checked.
 *
 * @param what Names the value in the error.
 * @throws When `value` is not a non-empty string of at most 200 characters.
 */
function key(value: unknown, what: string): string {
  if (typeof value !== "string" || !value.trim() || value.length > 200)
    throw new Error(`A valid ${what} is required`);
  return value;
}

/**
 * A conversation's address from an IPC call's first two arguments.
 *
 * @throws When either is missing or invalid.
 */
function conversationOf(args: unknown[]): {
  project: string;
  conversation: string;
} {
  if (args.length < 2)
    throw new Error("A project and a conversation are required");
  const project = key(args[0], "project");
  if (!isConversationId(args[1]))
    throw new Error("A valid conversation is required");
  return { project, conversation: args[1] };
}

/**
 * A queued message's address: its conversation, and its own id.
 *
 * @throws When the call does not have exactly those three arguments.
 */
function queuedOf(args: unknown[]): {
  project: string;
  conversation: string;
  message: string;
} {
  if (args.length !== 3)
    throw new Error("A project, a conversation and a message are required");
  const { project, conversation } = conversationOf(args);
  if (!isMessageId(args[2])) throw new Error("A valid message is required");
  return { project, conversation, message: args[2] };
}

/**
 * A `seq` the page sent to replay from: null for none.
 *
 * @throws When it is neither null nor a whole number from 0.
 */
function afterOf(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0)
    throw new Error("A valid seq is required");
  return value;
}

/** How many of a conversation's latest events main keeps to replay. */
const REPLAY_EVENTS = 128;
/** How many conversations' events are kept; the longest quiet goes first. */
const REPLAY_CONVERSATIONS = 32;

/** An event as it goes out: numbered. */
type Numbered = ConversationEvent & { seq: number };

/**
 * Where conversation events go: in full to the windows subscribed to their
 * conversation, as status to the others.
 *
 * NOTE: Sent to every window, each `delta` and each `turn` (a whole turn,
 * structured-cloned per line) of every running conversation reaches the
 * rail and every window on another chat, only to be filtered there. So
 * only a window whose page shows the conversation (`subscribe`) gets
 * those; the rest hear its status, which is all the rail, the island and
 * the stores use ({@link ConversationEvent}).
 *
 * NOTE: Each event is numbered per conversation (`seq`) and the last
 * {@link REPLAY_EVENTS} are kept, so a page that skipped some (it
 * resubscribed, or one went missing) is sent just those, not the whole
 * conversation again; past them it reads the conversation anew.
 */
function createConversationStream(channel: string) {
  const keyOf = (project: string, conversation: string) =>
    `${project}\0${conversation}`;
  /** Each conversation's last `seq`. Never dropped: a page may still hold one. */
  const seqs = new Map<string, number>();
  /** The last events of the most recently active conversations, oldest first. */
  const rings = new Map<string, Numbered[]>();
  /** The pages subscribed to each conversation, each with its count. */
  const subscribed = new Map<string, Map<WebContents, number>>();
  /** The conversations each page subscribed to, to let go of it at once. */
  const byPage = new Map<WebContents, Set<string>>();
  /** The pages main listens to for going away. */
  const hooked = new WeakSet<WebContents>();
  /** What waits to go to the windows not subscribed, per conversation. */
  const pending = new Map<
    string,
    {
      state?: Numbered;
      moved?: Numbered;
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  /** The `engine.state` those windows last heard, per conversation. */
  const heard = new Map<string, EngineState["state"]>();
  /** What listens to every numbered event, no window involved (BE-39). */
  const taps = new Set<(event: Numbered) => void>();

  const remember = (key: string, event: Numbered) => {
    const ring = rings.get(key) ?? [];
    // NOTE: Re-set, so the Map's order stays most recently active last.
    rings.delete(key);
    rings.set(key, ring);
    // NOTE: One whole turn per turn id: each line of a running turn sends
    // all of it again, and 128 copies of a long turn are megabytes. An
    // older copy becomes a `moved` under its own `seq`, so the numbers stay
    // whole; the newest copy, replayed after it, is what the page keeps.
    if (event.type === "turn")
      for (let at = 0; at < ring.length; at++) {
        const old = ring[at];
        if (old?.type === "turn" && old.turn.id === event.turn.id)
          ring[at] = {
            type: "moved",
            project: old.project,
            conversation: old.conversation,
            seq: old.seq,
          };
      }
    ring.push(event);
    if (ring.length > REPLAY_EVENTS) ring.shift();
    if (rings.size > REPLAY_CONVERSATIONS)
      rings.delete(rings.keys().next().value as string);
  };

  /** Send to every window but those subscribed to `key`. */
  const toOthers = (key: string, event: Numbered) => {
    const pages = subscribed.get(key);
    for (const contents of windowContents())
      if (!pages?.has(contents)) sendTo(contents, channel, event);
  };

  /** Send what waits for `key` now, oldest first; `drop` the state waiting. */
  const flush = (key: string, drop = false) => {
    const waiting = pending.get(key);
    if (!waiting) return;
    pending.delete(key);
    clearTimeout(waiting.timer);
    const out = [drop ? undefined : waiting.state, waiting.moved]
      .filter((event): event is Numbered => event !== undefined)
      .sort((a, b) => a.seq - b.seq);
    for (const event of out) toOthers(key, event);
  };

  const later = (key: string, slot: "state" | "moved", event: Numbered) => {
    const waiting = pending.get(key);
    if (waiting) {
      waiting[slot] = event;
      return;
    }
    pending.set(key, {
      [slot]: event,
      timer: setTimeout(() => flush(key), CONVERSATION_STATUS_MS),
    });
  };

  /**
   * The event's status, to the windows not subscribed.
   *
   * NOTE: A change of `engine.state` (running to idle, starting, error) and
   * a permission asked or answered go at once: the rail's dot, the island
   * and a notification follow them. A `state` that changes only the queue
   * waits, and so does a summary of `turn`s and `moved`s (a `moved`: read it
   * again), at most one of each per {@link CONVERSATION_STATUS_MS}. A
   * `delta` is never status.
   */
  const status = (key: string, event: Numbered) => {
    switch (event.type) {
      case "delta":
        return;
      case "turn":
      case "moved":
        later(key, "moved", {
          type: "moved",
          project: event.project,
          conversation: event.conversation,
          seq: event.seq,
        });
        return;
      case "state":
        if (heard.get(key) === event.engine.state) {
          later(key, "state", event);
          return;
        }
        heard.set(key, event.engine.state);
        // The state waiting is older than this one: dropped, not sent.
        flush(key, true);
        toOthers(key, event);
        return;
      default:
        flush(key);
        toOthers(key, event);
    }
  };

  /** Main's `seq` for `key`, and the events after `after` when it has them. */
  const replayOf = (key: string, after: number | null): ConversationReplay => {
    const seq = seqs.get(key) ?? 0;
    if (after === null || after > seq) return { seq, events: null };
    if (after === seq) return { seq, events: [] };
    const ring = rings.get(key) ?? [];
    const first = ring[0]?.seq;
    if (first === undefined || first > after + 1) return { seq, events: null };
    return { seq, events: ring.filter((event) => event.seq > after) };
  };

  /** Let go of everything `contents` subscribed to. */
  const forget = (contents: WebContents) => {
    const keys = byPage.get(contents);
    byPage.delete(contents);
    for (const key of keys ?? []) {
      const pages = subscribed.get(key);
      pages?.delete(contents);
      if (pages?.size === 0) subscribed.delete(key);
    }
  };

  const hook = (contents: WebContents) => {
    if (hooked.has(contents)) return;
    hooked.add(contents);
    // NOTE: A page that goes away never unsubscribes: a closed window, a
    // crashed or reloaded renderer; the new page subscribes for itself.
    // `did-navigate`, not `did-start-navigation`: the window refuses an
    // untrusted link in `will-navigate`, after a start was already told,
    // and the page that stays must keep its subscriptions. In-page
    // (router) moves are `did-navigate-in-page`.
    contents.once("destroyed", () => forget(contents));
    contents.on("render-process-gone", () => forget(contents));
    contents.on("did-navigate", () => forget(contents));
  };

  return {
    /** Number `event`, keep it, and send it where it goes; answers it numbered. */
    publish(event: ConversationEvent): Numbered {
      const key = keyOf(event.project, event.conversation);
      const seq = (seqs.get(key) ?? 0) + 1;
      seqs.set(key, seq);
      const numbered = { ...event, seq } as Numbered;
      remember(key, numbered);
      hearInMain(channel, numbered);
      for (const contents of subscribed.get(key)?.keys() ?? [])
        sendTo(contents, channel, numbered);
      status(key, numbered);
      // NOTE: After the windows were served, so a slow or failing tap never
      // delays what the renderer hears.
      for (const tap of taps) {
        try {
          tap(numbered);
        } catch (error) {
          console.error("A conversation stream tap failed", error);
        }
      }
      return numbered;
    },
    /**
     * Hear every event as it is numbered, for a listener that is not a
     * window (the mobile gateway). Returns the removal.
     *
     * NOTE: `onConversationEvent` listeners hear an event before it has a
     * `seq`; a tap hears the same one a window does.
     */
    addTap(listener: (event: Numbered) => void): () => void {
      taps.add(listener);
      return () => taps.delete(listener);
    },
    /** The conversation's last `seq`, 0 before its first event. */
    seq: (project: string, conversation: string): number =>
      seqs.get(keyOf(project, conversation)) ?? 0,
    subscribe(
      contents: WebContents,
      project: string,
      conversation: string,
      after: number | null,
    ): ConversationReplay {
      const key = keyOf(project, conversation);
      const pages = subscribed.get(key) ?? new Map<WebContents, number>();
      pages.set(contents, (pages.get(contents) ?? 0) + 1);
      subscribed.set(key, pages);
      const keys = byPage.get(contents) ?? new Set<string>();
      keys.add(key);
      byPage.set(contents, keys);
      hook(contents);
      return replayOf(key, after);
    },
    unsubscribe(contents: WebContents, project: string, conversation: string) {
      const key = keyOf(project, conversation);
      const pages = subscribed.get(key);
      const count = pages?.get(contents) ?? 0;
      if (!pages || count === 0) return;
      if (count > 1) {
        pages.set(contents, count - 1);
        return;
      }
      pages.delete(contents);
      if (pages.size === 0) subscribed.delete(key);
      byPage.get(contents)?.delete(key);
    },
    replay: (project: string, conversation: string, after: number | null) =>
      replayOf(keyOf(project, conversation), after),
  };
}

/** A checked request as the message an engine sends, or holds. */
async function outgoingOf(request: SendRequest): Promise<Outgoing> {
  return {
    id: request.id ?? randomUUID(),
    text: request.text,
    attachments: request.attachments,
    content: await contentOf(request.text, request.attachments),
    settings: request.settings,
    ...(request.delivery ? { delivery: request.delivery } : {}),
  };
}

/**
 * The proposals planned before each windowed conversation's window, kept
 * while the turns they were read from are the same objects.
 *
 * NOTE: Deriving them reads every reply's text before the window, on every
 * read. A Claude transcript's turns are its fold's own objects, the same
 * from one read to the next until a line changes them, so the last turn
 * before the window and the count tell when the answer still holds. Codex's
 * and OpenCode's turns are read anew each time and never match.
 */
const earlierProposals = new Map<
  string,
  {
    last: Turn;
    count: number;
    proposals: EarlierProposal[];
    anchor: Turn[];
  }
>();

/** The most of {@link ConversationSummary.anchor}, by `turnBytes`. */
const ANCHOR_BYTES = CONVERSATION_WINDOW_BYTES / 4;

/**
 * The turns proposal `id` is read from in `turns`: its planning turn, any
 * repair of it, and the replies after each, those with their text only.
 *
 * @returns Empty past {@link ANCHOR_BYTES}: its card is then shown once
 *   paged in, as before.
 */
function anchorOf(turns: readonly Turn[], id: string): Turn[] {
  const out: Turn[] = [];
  let bytes = 0;
  for (let at = 0; at < turns.length; at++) {
    const turn = turns[at];
    if (turn?.role !== "user") continue;
    const envelope =
      readEnvelope(turn.text) ?? readConductorEnvelope(turn.text);
    if (envelope?.id !== id) continue;
    out.push(turn);
    bytes += turnBytes(turn);
    for (let next = at + 1; next < turns.length; next++) {
      const reply = turns[next];
      if (reply?.role !== "assistant") break;
      // `deriveProposals` reads a reply's text and whether it is open.
      const slim: Turn = {
        ...reply,
        blocks: reply.blocks.filter((block) => block.type === "text"),
      };
      out.push(slim);
      bytes += turnBytes(slim);
    }
    if (bytes > ANCHOR_BYTES) return [];
  }
  return out;
}
const EARLIER_PROPOSALS_MAX = 32;

/** A board card's task id, e.g. `BE-50`; a uuid is not one. */
const TASK_ID = /^[A-Z][A-Z0-9]*-\d+$/;

/**
 * The task id of the card the agent of `heads` last named to the Lanework
 * MCP, as the rail has it (the first with one), or null for none.
 */
function cardOfConversation(...heads: string[]): string | null {
  for (const id of heads)
    for (const agent of SESSION_AGENTS) {
      const card = sessionStore().getSession(sessionKey(agent, id))?.card?.card;
      if (card && TASK_ID.test(card)) return card;
    }
  return null;
}

/**
 * What a chat holding only `turns[start…]` would miss of the rest: see
 * {@link ConversationSummary}.
 */
function summaryOf(
  conversation: string,
  turns: readonly Turn[],
  start: number,
): ConversationSummary {
  let conductorContext: string | null = null;
  let model: string | null = null;
  for (let at = turns.length - 1; at >= 0; at--) {
    const turn = turns[at];
    if (conductorContext === null && turn?.role === "user")
      conductorContext = readConductorEnvelope(turn.text)?.context ?? null;
    else if (model === null && turn?.role === "assistant" && turn.model)
      model = turn.model;
    if (conductorContext !== null && model !== null) break;
  }
  // A planning turn's replies run up to the next prompt: a window cut by
  // its size alone may start inside them.
  let end = start;
  while (end < turns.length && turns[end]?.role === "assistant") end++;
  const last = turns[end - 1] as Turn;
  const known = earlierProposals.get(conversation);
  let proposals: EarlierProposal[];
  let anchor: Turn[];
  if (known && known.last === last && known.count === end) {
    proposals = known.proposals;
    anchor = known.anchor;
  } else {
    // NOTE: Not working, and no leads: only an id, a title and a place are
    // kept of each, for its run. The newest goes as its turns too
    // (`anchor`): it may be the conversation's latest proposal, whose card
    // the chat draws whole, checked against the page's own leads.
    const before = turns.slice(0, end);
    const derived = deriveProposals(before, false);
    proposals = derived.map((proposal) => ({
      id: proposal.id,
      title: proposal.title,
      afterTurn: proposal.afterTurn,
    }));
    const newest = derived.at(-1);
    // A repair of it inside the window is one the page holds already.
    anchor = newest ? anchorOf(before, newest.id) : [];
    earlierProposals.delete(conversation);
    earlierProposals.set(conversation, {
      last,
      count: end,
      proposals,
      anchor,
    });
    if (earlierProposals.size > EARLIER_PROPOSALS_MAX)
      earlierProposals.delete(earlierProposals.keys().next().value as string);
  }
  return {
    conductorContext,
    compactedSinceRules: compactedSinceRules(turns),
    model,
    proposals,
    anchor,
  };
}

/**
 * How `read` was asked to read: nothing, or `{ full: true }`.
 *
 * @throws When it is something else.
 */
function readOptions(value: unknown): { full: boolean } {
  if (value === undefined || value === null) return { full: false };
  if (typeof value !== "object" || Array.isArray(value))
    throw new Error("Valid read options are required");
  const full = (value as { full?: unknown }).full;
  if (full !== undefined && typeof full !== "boolean")
    throw new Error("Valid read options are required");
  return { full: full === true };
}

/**
 * A turn's or a tool call's id as the page sent it.
 *
 * @throws When it is not a short string.
 */
function turnRef(value: unknown): string {
  if (
    typeof value !== "string" ||
    !value ||
    value.length > 256 ||
    value.includes("\0")
  )
    throw new Error("A valid turn is required");
  return value;
}

/**
 * How many user turns a `readBefore` page may hold.
 *
 * @throws When it is neither absent nor a whole number in range.
 */
function pageLimit(value: unknown): number {
  if (value === undefined || value === null) return CONVERSATION_WINDOW_TURNS;
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < 1 ||
    value > CONVERSATION_PAGE_TURNS_MAX
  )
    throw new Error("A valid page size is required");
  return value;
}

/**
 * The tool names `readToolCalls` was asked for.
 *
 * @throws When they are not 1 to 32 short strings.
 */
function toolNames(value: unknown): Set<string> {
  if (
    !Array.isArray(value) ||
    value.length === 0 ||
    value.length > 32 ||
    value.some((name) => typeof name !== "string" || !name || name.length > 128)
  )
    throw new Error("Valid tool names are required");
  return new Set(value as string[]);
}

/**
 * The folder main wrote down for `project`.
 *
 * @throws When the project has no folder on this machine.
 */
async function folderOf(project: string): Promise<string> {
  const folder = await terminalFolder(project);
  if (!folder) throw new Error("This project has no folder here.");
  return folder;
}

/** The tokens an Antigravity conversation's logged turns used, or null. */
async function antigravityTokens(
  folder: string,
  conversation: string,
): Promise<SessionTokens | null> {
  const read = await readAntigravityConversation(folder, conversation).catch(
    () => null,
  );
  const sum = { input: 0, output: 0, cacheRead: 0, turns: 0 };
  for (const turn of read?.turns ?? []) {
    if (turn.role !== "assistant" || !turn.usage) continue;
    sum.input += turn.usage.input;
    sum.output += turn.usage.output;
    sum.cacheRead += turn.usage.cached;
    sum.turns += 1;
  }
  if (!sum.turns) return null;
  return {
    input: sum.input,
    output: sum.output,
    cacheRead: sum.cacheRead,
    cacheWrite: null,
    subagents: false,
  };
}

/**
 * The tokens a thread's sessions used (FE-226), from each one's transcript.
 *
 * - Claude: every answer in the transcript, counted once by its message id,
 *   and its sub-agents' transcripts (`claudeSessionTokens`). Read on from
 *   where the last read ended, never the whole file again.
 * - Codex and OpenCode: the totals their own records keep, as the agent
 *   view reads them; neither says what it wrote to the cache. Codex's input
 *   counts its cached part, which is taken out here.
 *
 * - Antigravity: the turns Lanework's own log kept (BE-25); agy's input
 *   leaves out its cache reads already.
 *
 * A session whose numbers cannot be read adds nothing.
 *
 * @returns null when none of them could be read.
 */
async function threadTokens(
  folder: string,
  sessions: { conversation: string; agent: ConversationAgent }[],
): Promise<SessionTokens | null> {
  let total: SessionTokens | null = null;
  for (const { conversation, agent } of sessions) {
    let part: SessionTokens | null = null;
    if (agent === "claude") {
      const read = await claudeSessionTokens(
        dirname(transcriptPath(agentHome(), folder, conversation)),
        conversation,
      ).catch(() => null);
      if (read) part = { ...read.usage, subagents: read.subagents };
    } else if (agent === "antigravity") {
      part = await antigravityTokens(folder, conversation);
    } else {
      const facts = await readAgentFacts(
        agentHome(),
        folder,
        agent,
        conversation,
      ).catch(() => null);
      const tokens = facts?.tokens ?? null;
      if (tokens)
        part = {
          input: Math.max(0, tokens.input - tokens.cached),
          output: tokens.output,
          cacheRead: tokens.cached,
          cacheWrite: null,
          subagents: false,
        };
    }
    if (!part) continue;
    total = total
      ? {
          input: total.input + part.input,
          output: total.output + part.output,
          cacheRead: total.cacheRead + part.cacheRead,
          cacheWrite:
            total.cacheWrite === null && part.cacheWrite === null
              ? null
              : (total.cacheWrite ?? 0) + (part.cacheWrite ?? 0),
          subagents: total.subagents || part.subagents,
        }
      : part;
  }
  return total;
}

/**
 * Which CLI wrote conversation `id` of `folder`.
 *
 * OpenCode's when it is a `ses_` id OpenCode's database has for that folder;
 * else Claude's when its file is in Claude's folder for it, Antigravity's
 * when Lanework's own log of it names that folder (BE-25), Codex's when a
 * rollout of that folder has the id.
 *
 * @returns null when no CLI has written it down.
 */
async function agentOf(
  folder: string,
  id: string,
): Promise<ConversationAgent | null> {
  if (isAgentSessionIdOf("opencode", id))
    return (await isOpenCodeConversation(opencodeData(), folder, id))
      ? "opencode"
      : null;
  if (!isAgentSessionId(id)) return null;
  const file = transcriptPath(agentHome(), folder, id);
  if ((await stat(file).catch(() => null))?.isFile()) return "claude";
  if (await isAntigravityConversation(folder, id).catch(() => false))
    return "antigravity";
  if (await codexRolloutPath(agentHome(), folder, id).catch(() => null))
    return "codex";
  return null;
}

/** Conversation `id` of `folder`, read from whichever CLI wrote it. */
async function readAny(folder: string, id: string): Promise<Conversation> {
  switch (await agentOf(folder, id)) {
    case "opencode":
      return readOpenCodeConversation(opencodeData(), folder, id);
    case "codex":
      return readCodexConversation(agentHome(), folder, id);
    case "antigravity":
      return readAntigravityConversation(folder, id);
    default:
      return readConversation(agentHome(), folder, id);
  }
}

/**
 * The path a chat badge names, and what its image may be read from.
 *
 * The scope is the project's folder, the images attached to the
 * conversation, and the files its tool calls read or wrote by absolute path
 * (a screenshot under `/tmp`). They are read from its transcript here, never
 * taken from the page; `openableImage` still keeps only images.
 *
 * @throws When the arguments are not a conversation and a valid path.
 */
async function imageScope(
  args: unknown[],
  turnsOf: (project: string, conversation: string) => Promise<Turn[]>,
): Promise<{
  path: string;
  scope: ImageScope;
}> {
  if (args.length !== 3)
    throw new Error("A project, a conversation and a path are required");
  const { project, conversation } = conversationOf(args);
  const path = args[2];
  if (
    typeof path !== "string" ||
    !path.trim() ||
    path.length > 1024 ||
    path.includes("\0")
  )
    throw new Error("A valid path is required");
  // NOTE: A thread's every session: an image attached before a handoff is
  // still the conversation's own.
  const [folder, turns] = await Promise.all([
    folderOf(project),
    turnsOf(project, conversation).catch(() => []),
  ]);
  const attachments = turns.flatMap((turn) =>
    turn.role === "user"
      ? turn.attachments.flatMap((entry) => (entry.path ? [entry.path] : []))
      : turn.role === "compaction" ||
          turn.role === "handoff" ||
          turn.role === "peer"
        ? []
        : turn.blocks.flatMap((block) =>
            block.type === "tools"
              ? block.calls.flatMap((call) =>
                  call.filePath && isAbsolute(call.filePath)
                    ? [call.filePath]
                    : [],
                )
              : [],
          ),
  );
  return {
    path: path.trim(),
    scope: { folder, attachments, files: () => projectFiles(folder) },
  };
}

/**
 * A permission answer the page sent, checked.
 *
 * @throws When it is neither a valid allow nor a valid deny.
 */
function permissionAnswer(value: unknown): PermissionAnswer {
  const v = (value ?? {}) as Record<string, unknown>;
  if (v.behavior === "allow") {
    if (v.answers !== undefined) {
      const answers = v.answers as Record<string, unknown> | null;
      if (!answers || typeof answers !== "object" || Array.isArray(answers))
        throw new Error("Answers must be an object");
      const entries = Object.entries(answers);
      if (
        entries.length > ANSWERS_MAX ||
        entries.some(
          ([question, value]) =>
            question.length > ANSWER_MAX ||
            typeof value !== "string" ||
            value.length > ANSWER_MAX,
        )
      )
        throw new Error("Answers are too long");
      return {
        behavior: "allow",
        answers: Object.fromEntries(entries) as Record<string, string>,
      };
    }
    if (v.mode === undefined) return { behavior: "allow" };
    if (!isPermission(v.mode)) throw new Error("Unknown mode");
    return { behavior: "allow", mode: v.mode };
  }
  if (v.behavior === "deny") {
    if (v.message === undefined) return { behavior: "deny" };
    if (typeof v.message !== "string" || v.message.length > 2000)
      throw new Error("A valid message is required");
    return { behavior: "deny", message: v.message };
  }
  throw new Error("Allow or deny");
}

/**
 * Register the conversation view's IPC handlers.
 *
 * @param bridge How a pty running Claude on a conversation is found and
 *   stopped; by default, by Claude's pid files only.
 */
export function registerConversation(
  devUrl?: string,
  bridge: TerminalBridge = pidFileBridge(),
): void {
  const store = createSettingsStore(
    join(app.getPath("userData"), "conversation-settings.json"),
  );
  // Beside the settings: the links old -> new of every handoff made here.
  const handoffs = createHandoffStore(
    join(app.getPath("userData"), "conversation-handoffs.json"),
  );
  // Read at once: an event's thread is looked up without waiting
  // (`placeNow`), and the rail folds threads from what is loaded
  // (`setRailThreads` below).
  void handoffs.ready().catch(() => undefined);
  /**
   * The conductor whose own conversation native session `conversation` is,
   * or null. A conductor is bound to its thread's head: after an in-place
   * handoff (`switchAgent`) its engine runs a newer session, under another
   * id and maybe another agent, that is still the conductor's own.
   */
  const conductorOfThread = async (
    project: string,
    agent: ConversationAgent,
    conversation: string,
  ): Promise<string | null> => {
    const own = await conductorOfConversation(
      project,
      agent,
      conversation,
    ).catch(() => null);
    if (own) return own;
    const head = (await handoffs.chainOf(project, conversation))[0];
    if (!head || head.conversation === conversation) return null;
    return conductorOfConversation(project, head.agent, head.conversation);
  };
  const previews = createLinkPreviews({
    dir: join(app.getPath("userData"), "link-previews"),
  });
  const testing =
    !app.isPackaged && Boolean(process.env.LANEWORK_TEST_USER_DATA);
  const claudeCli = createClaudeCli(() =>
    testing ? process.env.LANEWORK_CLAUDE_BIN : undefined,
  );
  // FE-135: Claude's models as its own CLI lists them, kept between runs.
  // Never asked under test: the specs run on the fixed list.
  const claudeList = createClaudeModels({
    cache: settingSlot("claude-models", cachedOf, null),
    cli: claudeCli,
    onChange: setClaudeModels,
  });
  const claudeModels = async (): Promise<AgentModel[]> => {
    if (!testing) {
      const models = await claudeList.read();
      if (models) setClaudeModels(models);
    }
    return allModels().filter((entry) => entry.agent === "claude");
  };
  // NOTE: Read before any settings are checked. A Codex model is only known
  // once its list is, and a stored one not on the fallback would be dropped.
  // So is a Claude one: the kept list is only a settings read away, and asking
  // the CLI again happens behind it.
  const readCodexModels = createCodexModels(agentHome);
  const codexModels = async (): Promise<AgentModel[]> => {
    const models = await readCodexModels().catch(() => []);
    setCodexModels(models);
    return models;
  };
  // FE-104: OpenCode's models are its service's. Found through the user's
  // own `opencode`; LANEWORK_OPENCODE_BIN is the test seam.
  const opencodeCli = createAgentCli("opencode", () =>
    testing ? process.env.LANEWORK_OPENCODE_BIN : undefined,
  );
  const opencode = createOpenCodeService(opencodeCli);
  // Go puts OpenCode Go's models first: the subscription the user pays for.
  // The account signed in on opencode.ai has it when the service's limits
  // name `go` (it has no key of its own, FE-105); else a Go key. Only the
  // real home's counts, as for the usage it gates.
  const realHome = () => agentHomeDir() === homedir();
  const readOpenCodeModels = createOpenCodeModels(
    // NOTE: Never started for the menu: only a chat on OpenCode starts it.
    async () =>
      openCodeClient(await opencode.service(false, { start: false }), null),
    async (client) => {
      if (!realHome()) return false;
      const limits = await client
        .request("GET", "/api/experimental/usage/limits", undefined, 5_000)
        .catch(() => null);
      if (opencodeServiceUsage(limits)) return true;
      return Boolean(
        await opencodeGoKey(opencodeDataDir(agentHomeDir(), process.env, true)),
      );
    },
    30_000,
    // Its service down: the ids from a private server that exits at once.
    async () => openCodeModelsOfIds(await listOpenCodeModelIds(opencodeCli)),
  );
  const opencodeModels = async (fresh = false): Promise<AgentModel[]> => {
    const models = await readOpenCodeModels(fresh);
    setOpenCodeModels(models);
    return models;
  };
  /**
   * OpenCode's models, asked again only when `model` looks like one of
   * OpenCode's (`provider/model`) that is not listed yet: a send on any
   * other CLI never waits on OpenCode's service.
   */
  const knowModel = async (model: unknown): Promise<void> => {
    if (
      typeof model === "string" &&
      model.includes("/") &&
      !(await readOpenCodeModels()).some((entry) => entry.id === model)
    )
      await opencodeModels(true);
  };
  // BE-25: Antigravity's models are its sessions' config options, kept
  // between runs. A throwaway session asks for them only when none are kept,
  // and only once agy has a profile here: signed in, or used before. The
  // binary is `agyCli`'s, the one resolver Settings and sign-in use too
  // (LANEWORK_AGY_BIN pins it in a test run, and only then is it asked there).
  const antigravityCli = agyCli;
  const antigravityList = createAntigravityModels({
    cache: settingSlot("antigravity-models", keptAntigravityModels, []),
    probe: async () =>
      (!testing || Boolean(process.env.LANEWORK_AGY_BIN)) && hasAgyProfile()
        ? probeAntigravityOptions({
            cli: antigravityCli,
            instance: AGY_DEFAULT_INSTANCE_ID,
          })
        : [],
    onChange: setAntigravityModels,
  });
  setAntigravityModels(antigravityList.now());
  const antigravityModels = async (fresh = false): Promise<AgentModel[]> => {
    const models = await antigravityList.read(fresh);
    setAntigravityModels(models);
    return models;
  };
  // BE-25: Settings → Harness → Antigravity lists the same models.
  setAntigravityModelSource(() => antigravityModels());
  // NOTE: A stored OpenCode model is only known once its list is. A missing
  // or slow OpenCode (or agy) does not hold the first read up for long.
  const ready = Promise.all([
    claudeModels(),
    codexModels(),
    Promise.race([
      opencodeModels(),
      new Promise((resolve) => setTimeout(resolve, 5_000)),
    ]),
    Promise.race([
      antigravityModels(),
      new Promise((resolve) => setTimeout(resolve, 5_000)),
    ]),
  ]);
  // FE-97: what every engine waits on the person for, followed from the
  // same events the page gets.
  const awaiting = createAwaitingLedger();
  /**
   * The conductor each conversation was seen running for, by project and
   * id. A Reset lets a conversation go from its conductor, not its engine:
   * the conductor's Stop still ends it.
   */
  const conductorSeen = new Map<string, string>();
  const seenKey = (project: string, conversation: string) =>
    `${project}\0${conversation}`;
  const sawConductor = (
    project: string,
    conversation: string,
    conductor: string,
  ) => {
    const key = seenKey(project, conversation);
    conductorSeen.delete(key);
    conductorSeen.set(key, conductor);
    if (conductorSeen.size > CONDUCTOR_SEEN_MAX)
      conductorSeen.delete(conductorSeen.keys().next().value as string);
  };
  /** The conductor whose own conversation this is now, or null. */
  const conductorNow = (project: string, conversation: string) =>
    conductorOfThread(
      project,
      engines.pending(project, conversation)?.agent ?? "claude",
      conversation,
    ).catch(() => null);
  /** Note the conductor a conversation runs for, the first time it is seen. */
  const learnConductor = async (project: string, conversation: string) => {
    if (conductorSeen.has(seenKey(project, conversation))) return;
    const conductor = await conductorNow(project, conversation);
    if (conductor) sawConductor(project, conversation, conductor);
  };
  const stream = createConversationStream(conversationChannels.event);

  // ─── Threads ──────────────────────────────────────────────────────────────
  //
  // NOTE: A thread is the chain head -> ... -> newest of native sessions an
  // in-place handoff (`switchAgent`) joined. The page names it by its
  // head's id (the first session's) everywhere; main reads it as all its
  // sessions stitched in order, and sends, stops, answers and reads the
  // engine of its NEWEST session. An engine only ever knows its own native
  // session: the id is swapped at this boundary, on the way in (`threadOf`)
  // and out (`placeNow`), so nothing below it changes.

  /**
   * Sessions a `switchAgent` is starting, by native id, before their link
   * is recorded: their first events already belong to the thread.
   */
  const joining = new Map<
    string,
    {
      head: string;
      session: TurnSession;
      /** The thread with it, head first, as the rail folds it. */
      rail: { conversation: string; agent: ConversationAgent }[];
    }
  >();
  // NOTE: A session still joining (its link not written yet) is already
  // its thread's on the rail: its first prompt may list it before then.
  setRailThreads({
    chainOf: (id) => joining.get(id)?.rail ?? handoffs.now.chainOf(id),
  });
  /** Threads a `switchAgent` is running on, by head: one at a time. */
  const switching = new Set<string>();
  const tagOf = (session: ChainSession): TurnSession => ({
    conversation: session.conversation,
    agent: session.agent,
    model: session.model,
  });

  /**
   * Where native session `conversation`'s events go: its thread's head,
   * whether it is the newest session (only its state is the thread's), and
   * the tag its turns carry; null for a session in no thread.
   */
  const placeNow = (
    conversation: string,
  ): { head: string; newest: boolean; session: TurnSession } | null => {
    const starting = joining.get(conversation);
    if (starting)
      return { head: starting.head, newest: true, session: starting.session };
    const chain = handoffs.now.chainOf(conversation);
    const at = chain.findIndex((entry) => entry.conversation === conversation);
    const head = chain[0];
    const me = chain[at];
    if (!head || !me) return null;
    return {
      head: head.conversation,
      // While a session joins, the one before it is no longer the newest.
      newest: at === chain.length - 1 && !switching.has(head.conversation),
      session: tagOf(me),
    };
  };

  /**
   * `event` as the thread's page hears it: named by the head, its turn
   * tagged; null for a state of a session that is no longer the newest
   * (its engine closing must not read as the thread's).
   */
  const threadEvent = (event: ConversationEvent): ConversationEvent | null => {
    if (typeof event.conversation !== "string") return event;
    const place = placeNow(event.conversation);
    if (!place) return event;
    if (event.type === "state" && !place.newest) return null;
    if (event.type === "turn")
      return {
        ...event,
        conversation: place.head,
        turn: { ...event.turn, session: place.session },
      };
    return { ...event, conversation: place.head };
  };

  /**
   * The thread page id `id` names: its head, its newest session, and its
   * sessions head first (empty for a conversation in no thread, whose head
   * and newest are `id` itself). Any session's id names its thread.
   */
  const threadOf = async (
    project: string,
    id: string,
  ): Promise<{ head: string; newest: string; chain: ChainSession[] }> => {
    const chain = await handoffs.chainOf(project, id);
    const head = chain[0]?.conversation ?? id;
    const newest = chain.at(-1)?.conversation ?? id;
    return { head, newest, chain };
  };
  /** A conversation's address from IPC arguments, named by its newest session. */
  const nativeOf = async (
    args: unknown[],
  ): Promise<{ project: string; conversation: string; head: string }> => {
    const { project, conversation } = conversationOf(args);
    const thread = await threadOf(project, conversation);
    return { project, conversation: thread.newest, head: thread.head };
  };
  /**
   * Refuse the user's own call on a thread a conductor started and did not
   * let them work in (`sessions.access`). Its head and its newest session
   * are asked: either one may be the session `sessions.start` marked. One
   * whose conductor is gone is the user's again (`managerOf`).
   *
   * NOTE: The page's IPC only. The conductor's `sessions.send` and every
   * orchestration path reach the engines without passing here.
   */
  const assertUserMayAct = async (thread: {
    head: string;
    newest: string;
  }): Promise<void> => {
    for (const id of new Set([thread.head, thread.newest])) {
      if (await managerOfConversation(id))
        throw new Error(
          "A conductor manages this session: it takes its instructions from the conductor. Ask the conductor, or ask it to give you access.",
        );
    }
  };
  /**
   * As {@link nativeOf}, for a call the user makes on the conversation:
   * refused on a session a conductor manages ({@link assertUserMayAct}).
   */
  const userNativeOf = async (
    args: unknown[],
  ): Promise<{ project: string; conversation: string; head: string }> => {
    const native = await nativeOf(args);
    await assertUserMayAct({ head: native.head, newest: native.conversation });
    return native;
  };
  /**
   * The native session `id`'s thread sends to and stops, its newest, for a
   * call the user makes: refused as {@link userNativeOf} is.
   */
  const userNewestOf = async (project: string, id: string): Promise<string> => {
    const thread = await threadOf(project, id);
    await assertUserMayAct(thread);
    return thread.newest;
  };
  /** A conversation's address from IPC arguments, named by its thread. */
  const headOf = async (
    args: unknown[],
  ): Promise<{ project: string; conversation: string }> => {
    const { project, conversation } = conversationOf(args);
    return {
      project,
      conversation: (await threadOf(project, conversation)).head,
    };
  };

  /**
   * Whether `conversation`'s permissions are its conductor's to answer: a
   * session one started without letting the user in. Synchronous, from the
   * store, so an event is marked before it goes out.
   */
  const managedNow = (conversation: string): boolean => {
    const launcher =
      launcherOfConversation(handoffs.now.headOf(conversation)) ??
      launcherOfConversation(conversation);
    return !!launcher && !launcher.userAccess;
  };
  /**
   * When each open card was asked, by project and request id, for the mobile
   * gateway's `askedAt`. The ledger keeps only a conversation's first.
   */
  const askedAt = new Map<string, number>();
  const askedKey = (project: string, id: string) => `${project}\0${id}`;
  const tell = (raw: ConversationEvent) => {
    // A routine's run answers this ask itself, at once: nobody is waited
    // on, so no window, island, notification or phone hears of it.
    if (routines.answersAlone(raw)) {
      routines.onEvent(raw);
      return;
    }
    if (raw.type === "permission") {
      const at = askedKey(raw.project, raw.request.id);
      if (!askedAt.has(at)) {
        askedAt.set(at, Date.now());
        if (askedAt.size > 500)
          askedAt.delete(askedAt.keys().next().value as string);
      }
    } else if (raw.type === "permission-done")
      askedAt.delete(askedKey(raw.project, raw.id));
    // A managed session's request is its conductor's: the island skips it.
    const event =
      raw.type === "permission" && managedNow(raw.conversation)
        ? { ...raw, managed: true }
        : raw;
    // NOTE: Numbered on the thread's own counter (its head's key), so `seq`
    // stays monotonic across every session of the thread.
    const shown = threadEvent(event);
    if (shown) stream.publish(shown);
    sessions?.onEvent(event);
    // FE-99: a routine's run ends when its turn does.
    routines.onEvent(event);
    // FE-206: the project Assistant hears its conductors' turns.
    for (const listener of eventListeners) {
      try {
        listener(event);
      } catch (error) {
        console.error("A conversation event listener failed", error);
      }
    }
    if (event.type === "state" && typeof event.conversation === "string")
      void learnConductor(event.project, event.conversation);
    // A refused request Codex waits minutes to retry (a 429): say so, or
    // the session looks hung to someone not watching its chat.
    if (event.type === "state" && event.engine.state === "running")
      if (event.engine.retry)
        void notifyRetry(event.project, event.conversation, event.engine.retry);
    // An OpenCode turn that ended is read in now: the rail must not wait on
    // a database write its watch may never hear (FE-128).
    if (
      event.type === "state" &&
      event.engine.state !== "running" &&
      event.engine.state !== "starting"
    )
      void settleOpencodeSession(event.project, event.conversation).catch(
        () => undefined,
      );
    // agy's row is the engine's to write (BE-25): no watcher reads agy's
    // history, so the rail hears a turn start and end from here.
    if (event.type === "state" && event.engine.state !== "starting")
      void settleAntigravitySession(
        event.project,
        event.conversation,
        event.engine.state === "running",
      ).catch(() => undefined);
    // FE-229/D5: agy's row keeps its working dot while the turn's updates
    // arrive (a turn past 10 min), and takes its title the moment the prompt
    // is logged (`moved`), not at the first chunk.
    if (
      (event.type === "delta" ||
        event.type === "turn" ||
        event.type === "moved") &&
      typeof event.conversation === "string" &&
      isAgentSessionIdOf("antigravity", event.conversation)
    )
      void settleAntigravitySession(
        event.project,
        event.conversation,
        event.type === "moved" ? undefined : true,
      ).catch(() => undefined);
    // Read once the event's other listeners ran: orchestration learns a new
    // Codex worker's id from this same event (FE-100/O1).
    queueMicrotask(() => {
      // A worker of an orchestration run asks its lead, never the person:
      // no island, no notification, no ping (FE-100/O1).
      if (
        typeof event.conversation === "string" &&
        isWorkerConversation(event.project, event.conversation)
      ) {
        awaiting.clear(event.project, event.conversation);
        return;
      }
      // What waits on the person is the thread's: the island and a
      // notification open the thread, and its answer goes to the newest.
      if (!shown) return;
      const asked = awaiting.apply(
        shown,
        () =>
          engines.pending(event.project, event.conversation)?.agent ?? "claude",
      );
      if (asked && shown.type === "permission")
        void notifyAsked(shown.project, shown.conversation, asked);
    });
  };
  /** Conversation → when its last retry was told: one per wait, not per try. */
  const toldRetries = new Map<string, number>();
  /**
   * Tell the person a turn waits to retry what the model's service refused
   * (Codex backing off a 429 for minutes). Once per conversation per
   * {@link RETRY_NOTICE_MS}: its later tries say nothing new. A focused
   * window on the chat already shows it, with a countdown.
   */
  const notifyRetry = async (
    project: string,
    conversation: string,
    retry: EngineRetry,
  ): Promise<void> => {
    const now = Date.now();
    const last = toldRetries.get(conversation);
    if (last !== undefined && now - last < RETRY_NOTICE_MS) return;
    toldRetries.set(conversation, now);
    if (toldRetries.size > NOTIFIED_ASKS_MAX)
      toldRetries.delete(toldRetries.keys().next().value as string);
    const { project: found } = await knownProject(project).catch(() => ({
      project: null,
    }));
    if (!found) return;
    const title = sessionTitleOf(conversation) ?? "A Codex session";
    const wait =
      retry.at === null
        ? "soon"
        : `in ${Math.max(1, Math.round((retry.at - now) / 60_000))} min`;
    const tries =
      retry.attempt !== null && retry.of !== null
        ? ` (attempt ${retry.attempt} of ${retry.of})`
        : "";
    await notify({
      kind: "sessions",
      title: retry.reason.startsWith("Rate limited")
        ? "Codex is rate limited"
        : "Codex is retrying",
      body: `${title}: ${retry.reason}. Codex tries again ${wait}${tries}.`,
      target: { kind: "session", slug: found.slug, conversation },
    }).catch(() => {});
  };

  /**
   * Tell the person an agent waits on them. A click opens its conversation;
   * a focused window already on it is not told.
   */
  const notifyAsked = async (
    project: string,
    conversation: string,
    request: PermissionRequest,
  ): Promise<void> => {
    const asked = `${project}\0${conversation}\0${request.id}`;
    if (notifiedAsks.has(asked)) return;
    const { project: found } = await knownProject(project).catch(() => ({
      project: null,
    }));
    // Answered, or the engine closed, while the project was looked up.
    const still = awaiting
      .list()
      .find(
        (entry) =>
          entry.project === project && entry.conversation === conversation,
      );
    if (!found || !still?.requests.some((entry) => entry.id === request.id))
      return;
    // A session its conductor manages waits on that conductor, which is
    // told itself: the user could not answer it. Not marked: once handed
    // back ({@link notifyHandedBack}), the user is told.
    if (await managerOfConversation(conversation)) return;
    if (notifiedAsks.has(asked)) return;
    notifiedAsks.add(asked);
    if (notifiedAsks.size > NOTIFIED_ASKS_MAX)
      notifiedAsks.delete(notifiedAsks.values().next().value as string);
    await notify({
      kind: "input",
      ...awaitingNotice(still.agent, request),
      target: { kind: "session", slug: found.slug, conversation },
      // BE-50: the banner's Allow and Deny answer once, as the in-app card
      // does. A question card has answers to pick, not a yes or no.
      ...(request.questions
        ? {}
        : { respond: answerFromBanner(project, conversation, request.id) }),
    }).catch(() => {});
  };
  /**
   * The banner's Allow or Deny of one request (BE-50/D3): one time only,
   * through {@link answerAsUser} like the in-app card. A request no longer
   * waiting, answered or expired, is left alone.
   */
  const answerFromBanner =
    (project: string, conversation: string, id: string) =>
    async (allow: boolean): Promise<void> => {
      const waiting = awaiting
        .list()
        .some(
          (entry) =>
            entry.project === project &&
            entry.conversation === conversation &&
            entry.requests.some((request) => request.id === id),
        );
      if (!waiting) return;
      await answerAsUser(
        project,
        conversation,
        id,
        allow ? { behavior: "allow" } : { behavior: "deny" },
      ).catch((cause: unknown) =>
        console.warn("A notification's answer was refused", cause),
      );
    };
  /**
   * Requests the person was notified of, by project, conversation and id:
   * one {@link notifyHandedBack} goes over again is not notified twice.
   */
  const notifiedAsks = new Set<string>();
  /**
   * Notify the person of what waits on them that a conductor kept until
   * now: it let them in (`sessions.access`), or it was deleted. Every
   * window holds the request already (a permission event goes to all of
   * them), and the island and the page show it once the rail row says
   * `managed: false`; only the desktop notification was never sent.
   *
   * @param project Null for every project.
   * @param conversation One thread only, named by its head.
   */
  const notifyHandedBack = (
    project: string | null,
    conversation?: string,
  ): void => {
    for (const entry of awaiting.list()) {
      if (project !== null && entry.project !== project) continue;
      if (conversation && entry.conversation !== conversation) continue;
      const native = handoffs.now.newestOf(entry.conversation);
      for (const request of engines.permissions(entry.project, native))
        void notifyAsked(entry.project, entry.conversation, request);
    }
  };
  onTeamLeadsChanged((project) => notifyHandedBack(project));
  // Usage limits: a turn refused for one stops every running turn of that
  // agent, and an opted-in conversation continues once it resets.
  /**
   * The limits' state as the page knows conversations: by thread.
   *
   * NOTE: The limits keep native sessions (an engine's turn is what a limit
   * stops), so each is named by its thread's head here; an opt-in left on
   * a session the thread has moved on from is not the thread's.
   */
  const threadLimits = (state: UsageLimitsState): UsageLimitsState => ({
    ...state,
    stopped: state.stopped.map((entry) => ({
      ...entry,
      conversation: handoffs.now.headOf(entry.conversation),
    })),
    autoContinue: state.autoContinue.flatMap((entry) =>
      handoffs.now.newestOf(entry.conversation) === entry.conversation
        ? [{ ...entry, conversation: handoffs.now.headOf(entry.conversation) }]
        : [],
    ),
  });
  const limits = createUsageLimits({
    emit: (state) =>
      broadcast(conversationChannels.usageLimitsEvent, threadLimits(state)),
    running: (agent) => engines.running(agent),
    stop: (project, conversation) => engines.stop(project, conversation),
    send: async (project, conversation, text) => {
      const settings =
        engines.settingsOf(conversation) ??
        (await store.of(conversation)) ??
        (await store.last());
      await sendTo(
        sendRequest({ project, conversation, text, attachments: [], settings }),
      );
    },
    windows: usageWindowsOf,
    // Beside the settings: a continue planned before a quit still goes.
    kept: settingSlot("usage-limits", keptOf, {}),
  });
  // A banked reset spent: Codex runs again now, not at the old reset time.
  onCodexReset(() => limits.lifted("codex"));
  // FE-224: each Claude conversation's last count of its window, kept past
  // its process.
  const usageStore = createContextUsageStore(
    join(app.getPath("userData"), "conversation-context-usage.json"),
  );
  // BE-31: the folders where an OpenCode conductor has lanework-control.
  const opencodeControl = new OpenCodeControl({
    mint: (folder) => sessions?.mintOpenCodeFolder(folder) ?? null,
    revoke: (token) => sessions?.revokeOpenCodeFolder(token),
    shim: () => (existsSync(controlShimPath()) ? controlShimPath() : null),
    cli: () => controlCliPath(),
  });
  const engines = createEngines({
    cli: claudeCli,
    noteUsage: (_project, conversation, reply) => {
      const usage = readContextUsage(reply);
      if (usage) void usageStore.remember(conversation, usage);
    },
    codexCli: createAgentCli("codex", () =>
      testing ? process.env.LANEWORK_CODEX_BIN : undefined,
    ),
    // BE-25: agy's sign-in method is Settings → Agents' (W2); absent, the
    // engine signs in with a Google account.
    antigravityCli,
    antigravityModels: (options) => antigravityList.learn(options),
    emit: tell,
    // FE-126: Settings → Power saver.
    idleLimit: idleLimitMs,
    warmCap,
    terminalOn: bridge.terminalOn,
    killTerminal: bridge.kill,
    remember: (id, settings) => void store.remember(id, settings),
    // FE-104: a service that moved or restarted is asked for again.
    opencode: (fresh) => {
      if (fresh) opencode.forget();
      return opencode.service(fresh);
    },
    // BE-31: an OpenCode conductor's lanework-control, by its session id.
    opencodeControl: {
      registry: opencodeControl,
      bind: (session, folder, token) =>
        sessions?.bindOpenCode(session, folder, token) ?? false,
      unbind: (session) => sessions?.unbindOpenCode(session),
    },
    // FE-77/D3: Claude's trust record, under the test seam's home too.
    trusted: (folder, env) =>
      isClaudeTrusted(folder, claudeJsonFor(env, agentHome())),
    // FE-121/D9: a local project's chat reaches its local board, signed in.
    localMcp: localMcpFor,
    board: boardFor,
    codexLanework: codexHasLaneworkTable,
    codexInstructions: codexHasDeveloperInstructions,
    // BE-18: what a worker's process needs to ask for the board's worker
    // role, read at its start only.
    codexWorkerHeaders: codexLaneworkTakesHeaders,
    claudeLanework: (env) =>
      claudeLaneworkEntry(claudeJsonFor(env, agentHome())),
    // A turn the CLI died in (a crash, a kill after an unanswered Stop) left
    // its transcript open: recorded as cut off, so every "working" read lets
    // it go; the watchers hear it, and the chat reads again at once.
    // FE-169/D3: another Claude session messaged a conversation: the user
    // is told, unless a focused window already shows it (`notify`).
    peerMessage: (project, conversation, message) =>
      void (async () => {
        const { project: found } = await knownProject(project);
        if (!found) return;
        // BE-06: a titled message is told by its title.
        const titled = splitSummary(message.text);
        const line =
          titled?.summary ??
          message.text.split("\n").find((text) => text.trim()) ??
          "";
        await notify({
          kind: "sessions",
          title: `Message from ${message.name ?? "another Claude session"}`,
          body: line.length > 160 ? `${line.slice(0, 157)}...` : line,
          target: {
            kind: "session",
            slug: found.slug,
            conversation: handoffs.now.headOf(conversation),
          },
        });
      })().catch(() => {}),
    processEnded: (agent, project, folder, conversation) =>
      void (async () => {
        const file =
          agent === "codex"
            ? await codexRolloutPath(agentHome(), folder, conversation)
            : transcriptPath(agentHome(), folder, conversation);
        if (file && (await markTurnCut(file, agent)))
          tell({ type: "moved", project, conversation });
      })().catch(() => {}),
    outcome: (outcome) => limits.report(outcome),
    // BE-16: a conductor's process keeps its role whoever starts it (a
    // peer's message, a routine, a resume), as `ownConductorOf` reads it.
    ownConductor: (project, agent, conversation) =>
      launcherOfConversation(conversation)
        ? Promise.resolve(null)
        : conductorOfThread(project, agent, conversation),
    // FE-258/D2: the conductor's own limit, else the app's; read at each
    // start, so a change applies from its next process on (D8). A lead that
    // cannot be read takes the app's.
    compactWindow: async (target, agent) => {
      const id = await ownConductorOf(target, agent).catch(() => null);
      const lead = id
        ? await teamLeadOf(target.project, id).catch(() => null)
        : null;
      return lead?.compactWindow ?? appCompactWindow();
    },
  });
  // FE-197/D3: a chat moved to another harness instance. Conductor,
  // session, chain-step and worker turns all run on these engines: the
  // conversation's engine restarts on the instance and resumes it before
  // its next turn.
  registerInstanceSwitcher("chat", async (target, instance) => {
    if (target.kind !== "chat" || target.harness === "opencode")
      throw new Error("Only a Claude or Codex chat runs on an instance.");
    // NOTE: agy keeps a session in its instance's own profile (BE-25): on
    // another instance it would not find it to resume.
    if (target.harness === "antigravity")
      throw new Error(
        "An Antigravity chat stays on the account it started on.",
      );
    await engines.setInstance(
      target.project,
      target.conversation,
      target.harness,
      instance.id,
    );
    return { instance, restarted: null, kept: null };
  });

  // FE-197: an account removed with chats on it moves them to the default;
  // each restarts there and resumes before its next turn.
  onInstanceRemoval(async (instance, fallback) => {
    // NOTE: An Antigravity chat cannot move (see above): it stays put.
    if (instance.harness === "opencode" || instance.harness === "antigravity")
      return;
    const agent = instance.harness;
    for (const live of engines.liveOn(agent, instance.id))
      await engines.setInstance(
        live.project,
        live.conversation,
        agent,
        fallback.id,
      );
  });

  /**
   * `registerAgentSession`, then for agy (BE-25) the turn its engine runs
   * now: a session it started said "running" before its row was there.
   */
  const registerStarted = async (
    project: string,
    agent: ConversationAgent,
    id: string,
    folder: string,
    launchedBy?: SessionLauncher | null,
  ): Promise<void> => {
    await registerAgentSession(project, agent, id, folder, null, launchedBy);
    if (agent === "antigravity")
      await settleAntigravitySession(
        project,
        id,
        engines.pending(project, id)?.working ?? false,
      );
  };
  sessions = new ConductorSessions({
    engines: () => engines,
    folderOf,
    // What a finished turn left running: its report says it is not done.
    backgroundRunning: (folder, id) =>
      runningBackgroundCount(agentHomeDir(), folder, id),
    agentOf,
    read: readAny,
    storedSettings: (conversation) => store.of(conversation),
    conductorOf: conductorOfThread,
    name: nameConversation,
    register: registerStarted,
    launching: (id, launchedBy) =>
      launchedBy ? noteLaunching(id, launchedBy) : doneLaunching(id),
    setUserAccess: setSessionUserAccess,
    // A request the conductor kept from the user is theirs now: the rail
    // hears from `setSessionUserAccess`, the desktop notification here.
    accessChanged: (project, session, userAccess) => {
      if (userAccess) notifyHandedBack(project, session);
    },
    // NOTE: The page's own gate (`assertUserMayAct`), so a request is the
    // user's or the conductor's to answer, never both or neither.
    userMayAct: async (id) => !(await managerOfConversation(id)),
    newestOf: (id) => handoffs.now.newestOf(id),
    headOf: (id) => handoffs.now.headOf(id),
    isWorkerFolder,
    endpoint: controlEndpoint,
    cliPath: controlCliPath(),
    file: join(app.getPath("userData"), "conductor-sessions.json"),
    // FE-180: a chain's check to approve, and every move of a chain.
    emitChain: (event) => broadcast(chainChannels.event, event),
    createConductor,
    memory: conductorMemory,
    profile: assistantProfile,
    leadOf: (project, id) => teamLeadOf(project, id).catch(() => null),
    // FE-197/D7: models.list names every harness instance, with its quota.
    instances: () =>
      readInstances({ all: () => instanceStore().all(), quota: instanceQuota }),
    // FE-202: a disabled harness is neither offered nor started.
    harnessEnabled: isHarnessEnabled,
    // FE-197/D7: the instance a session or chain step names.
    harnessInstances: {
      all: () => instanceStore().all(),
      find: (id) => findInstance(id),
      signedIn: isSignedIn,
    },
    readThread: async (project, conversation, input) => {
      const { conversation: other, ...rest } = input;
      // FE-206: the project's Assistant reads any conductor conversation of
      // its own project, by the id conversations.list gives it.
      if (other) {
        const { out, assistant } = await reachableFrom(project, conversation);
        const target = assistant
          ? out.find((entry) => entry.to === other)
          : undefined;
        if (!target)
          throw new Error(
            assistant
              ? `"${other}" is no conductor conversation of this project. Call conversations.list for their ids.`
              : "Only the project's Assistant may read another conversation.",
          );
        conversation = handoffs.now.newestOf(target.head);
        input = rest;
      }
      const sessions = await threadSessions(project, conversation);
      return readThread(
        {
          sessions: async () => sessions,
          turns: async (id) =>
            ownTurns(
              sessions.find((session) => session.conversation === id)?.link,
              (await readSession(project, id)).turns,
            ),
        },
        input,
      );
    },
    messaging: {
      list: (project, conversation) => messagingList(project, conversation),
      send: (project, conversation, input) =>
        messagingSend(project, conversation, input),
    },
    // FE-172: a self-paced routine run's schedule_next / schedule_stop.
    loop: routineLoop,
    knowModels: async (agent, model) => {
      await ready.catch(() => {});
      if (agent === "codex") await codexModels();
      else if (agent === "opencode")
        await (model ? knowModel(model) : opencodeModels());
      else if (agent === "antigravity") await antigravityModels();
    },
  });
  const conductors = sessions;
  setChainSteps((project, id) => conductors.isChainStep(project, id));

  /**
   * The page's answer to a permission or question card: its gate (a session
   * a conductor manages is refused), then the engine. `answerPermission`
   * and the Assistant's attention list (FE-206) both run this.
   */
  const answerAsUser = async (
    project: unknown,
    conversation: unknown,
    request: unknown,
    raw: unknown,
  ): Promise<void> => {
    const id = key(request, "request");
    const answer = permissionAnswer(raw);
    const native = await userNativeOf([project, conversation]);
    engines.answer(native.project, native.conversation, id, answer);
  };
  // BE-39: the mobile gateway's read-only reach, built from the same closures
  // as the IPC `read`, `readBefore`, `replay` and `awaiting` handlers.
  const remoteSessions = async (project: string) =>
    (await agentSessionsOf(project)).filter((row) => !row.chainStep);
  const remoteHead = (id: string): string => handoffs.now.headOf(id);
  /**
   * Why a phone may not send to or stop `conversation`: a conductor runs it,
   * it is an orchestration worker, or a terminal runs it. The same refusals
   * the page's send reaches, named for the contract.
   */
  const remoteRefusal = async (
    project: string,
    conversation: string,
  ): Promise<RemoteRefusal | null> => {
    await ready;
    const thread = await threadOf(project, conversation);
    if (managedNow(thread.head) || managedNow(thread.newest)) return "managed";
    try {
      await assertUserMayAct(thread);
    } catch {
      return "managed";
    }
    if (
      workerFolderOf(project, thread.newest) ||
      workerFolderOf(project, thread.head)
    )
      return "worker";
    const engine = await engines
      .state(project, thread.newest)
      .catch(() => null);
    return engine?.state === "terminal" ? "terminal" : null;
  };
  /** The cards a thread's newest session waits on, as the gateway has them. */
  const remoteCards = async (
    project: string,
    thread: { head: string; newest: string },
  ): Promise<RemotePermission[]> => {
    // A worker asks its lead, never a person: no card reaches a phone.
    if (
      workerFolderOf(project, thread.newest) ||
      workerFolderOf(project, thread.head)
    )
      return [];
    const managed = managedNow(thread.head) || managedNow(thread.newest);
    return engines.permissions(project, thread.newest).map((request) => ({
      project,
      conversation: thread.head,
      request,
      managed,
      askedAt: new Date(
        askedAt.get(askedKey(project, request.id)) ?? Date.now(),
      ).toISOString(),
    }));
  };
  /**
   * A phone's answer, as the page's `answerAsUser` takes it. Built here from
   * two words and a few strings: nothing else of a phone reaches the engine.
   */
  const remoteAnswerOf = (answer: RemoteAnswer): PermissionAnswer => {
    if (answer.decision === "allow_once")
      return answer.answers
        ? { behavior: "allow", answers: answer.answers }
        : { behavior: "allow" };
    const message = answer.message?.trim().slice(0, 1000);
    return message ? { behavior: "deny", message } : { behavior: "deny" };
  };
  /**
   * The settings the Assistant's reserved conversation starts with.
   *
   * @throws When its model is not Claude's: only Claude takes a given id.
   */
  const assistantReserveSettings = async (lead: TeamLead) => {
    const settings = await conductorStartSettings(lead);
    if (agentOfModel(settings.model) !== "claude")
      throw new Error(
        "The Assistant runs on a model other than Claude's: open its conversation on the Mac first.",
      );
    assertHarnessEnabled("claude");
    return settings;
  };
  /**
   * A new Claude id kept on the rail as `lead`'s conversation, with no
   * process and no turn (BE-54): its first send starts it under that id.
   */
  const reserveAssistant = async (
    project: string,
    lead: TeamLead,
    settings: Awaited<ReturnType<typeof conductorStartSettings>>,
  ): Promise<string> => {
    const conversation = randomUUID();
    const folder = await folderOf(project);
    // Its first send reads these, as the page's start would pick them.
    await store.remember(conversation, settings);
    await registerStarted(project, "claude", conversation, folder);
    await bindConductorConversation(project, "claude", conversation, lead.id);
    return conversation;
  };
  /** The Assistant's own conversation as a reset names it, and its head. */
  const assistantOwnOf = async (project: string, lead: TeamLead) => {
    const own = conductorConversationOf(project, lead.id);
    if (!own) return null;
    const { head } = await threadOf(project, own.id);
    return { id: own.id, agent: own.agent, head };
  };
  /** A phone's `startAssistant` per project while it runs (BE-54). */
  const assistantStarting = new Map<
    string,
    Promise<{ conversation: string; created: boolean }>
  >();
  remoteReach = {
    has: async (project, conversation) => {
      await ready;
      if (!isConversationId(conversation)) return false;
      const { head } = await threadOf(project, conversation);
      return (await remoteSessions(project)).some(
        (row) => remoteHead(row.id) === head,
      );
    },
    headOf: async (project, conversation) =>
      (await threadOf(project, conversation)).head,
    list: async (project, after, limit) => {
      await ready;
      const rows = (await remoteSessions(project))
        .filter(
          (row) =>
            !after ||
            row.updatedAt < after.updatedAt ||
            (row.updatedAt === after.updatedAt && row.id < after.id),
        )
        .sort((a, b) =>
          a.updatedAt === b.updatedAt
            ? b.id.localeCompare(a.id)
            : b.updatedAt.localeCompare(a.updatedAt),
        );
      const page = rows.slice(0, limit);
      const waiting = awaiting
        .list()
        .filter((entry) => entry.project === project);
      const out: RemoteSessionRow[] = [];
      for (const row of page) {
        const head = remoteHead(row.id);
        const native = handoffs.now.newestOf(row.id);
        const engine = await engines.state(project, native).catch(() => null);
        const waitingCount = waiting
          .filter((entry) => remoteHead(entry.conversation) === head)
          .reduce((sum, entry) => sum + entry.requests.length, 0);
        const status: SessionStatus =
          engine?.state === "terminal"
            ? "terminal"
            : waitingCount > 0
              ? "waiting"
              : engine?.state === "error"
                ? "failed"
                : engine?.state === "running" ||
                    engine?.state === "starting" ||
                    row.working
                  ? "working"
                  : "idle";
        const settings =
          engines.settingsOf(native) ??
          (await store.of(native).catch(() => null));
        out.push({
          conversation: head,
          agent: row.agent as ConversationAgent,
          title: row.title,
          model: settings?.model ?? "",
          updatedAt: row.updatedAt,
          managed: row.managed === true,
          status,
          waitingCount,
        });
      }
      return { rows: out, more: rows.length > page.length };
    },
    read: async (project, conversation) => {
      await ready;
      const thread = await threadOf(project, conversation);
      const head = thread.head;
      const launchedBy = launcherOfConversation(head);
      const managed = (await managerOf(launchedBy)) !== null;
      // NOTE: The engine's state is asked before the read, so `seq` can be
      // taken last with nothing awaited after it. A `state` event numbered in
      // between is in the ring: it wins over the state read first.
      const before = stream.seq(project, head);
      let engine = await engines.state(project, thread.newest);
      const read = await readWhole(project, head);
      const seq = stream.seq(project, head);
      if (seq > before)
        for (const event of stream.replay(project, head, before).events ?? [])
          if (event.type === "state") engine = event.engine;
      const start = windowStart(read.turns);
      return {
        conversation: head,
        turns: read.turns.slice(start),
        earlier: start,
        seq,
        engine,
        managed,
      };
    },
    earlier: async (project, conversation, before, limit) => {
      await ready;
      const { turns } = await readWhole(project, conversation);
      let end = turns.length - 1;
      while (end >= 0 && turns[end]?.id !== before) end--;
      if (end < 0) return null;
      const start = windowStart(turns, end, limit);
      return { turns: turns.slice(start, end), earlier: start };
    },
    replaySince: async (project, conversation, after) => {
      const { head } = await threadOf(project, conversation);
      return stream.replay(project, head, after);
    },
    addTap: (listener) => stream.addTap(listener),
    assistant: async (project) => {
      await ready;
      const own = await assistantConversationOf(project);
      if (!own) return null;
      const { head } = await threadOf(project, own);
      // Only one the session list shows: the phone reads it by this id.
      return (await remoteSessions(project)).some(
        (row) => remoteHead(row.id) === head,
      )
        ? head
        : null;
    },
    startAssistant: (project) => {
      const running = assistantStarting.get(project);
      if (running) return running;
      const work = (async () => {
        await ready;
        const own = await assistantConversationOf(project);
        if (own)
          return {
            conversation: (await threadOf(project, own)).head,
            created: false,
          };
        const lead = await assistantLeadOf(project);
        const settings = await assistantReserveSettings(lead);
        const conversation = await reserveAssistant(project, lead, settings);
        return { conversation, created: true };
      })();
      assistantStarting.set(project, work);
      void work
        .finally(() => assistantStarting.delete(project))
        .catch(() => undefined);
      return work;
    },
    clearAssistant: async (project) => {
      await ready;
      const lead = await assistantLeadOf(project);
      return exclusive(project, lead, async () => {
        const own = await assistantOwnOf(project, lead);
        // Checked before the reset, so a refused reserve lets nothing go.
        const settings = own ? await assistantReserveSettings(lead) : null;
        await resetLead(project, lead, own, false);
        if (!own || !settings) throw new Error("Unreachable: reset refused.");
        const conversation = await reserveAssistant(project, lead, settings);
        return { conversation, previous: own.head };
      });
    },
    wrapupAssistant: async (project) => {
      await ready;
      const lead = await assistantLeadOf(project);
      let asking = (): void => undefined;
      let refused = (_error: unknown): void => undefined;
      const begun = new Promise<void>((resolve, reject) => {
        asking = resolve;
        refused = reject;
      });
      const finished = exclusive(project, lead, async () => {
        const own = await assistantOwnOf(project, lead);
        let summary: string | null = null;
        const result = await resetLead(
          project,
          lead,
          own,
          true,
          (handoff) => {
            summary = handoff;
          },
          asking,
        );
        if (!own || !result.conversation || summary === null)
          throw new Error("The wrap-up ended without its next conversation.");
        const { head } = await threadOf(project, result.conversation);
        return { conversation: head, previous: own.head, summary };
      });
      // A refusal before the ask rejects `begun`; after it, it is a no-op.
      finished.catch(refused);
      await begun;
      return { finished };
    },
    waiting: async (projects) => {
      const out: RemoteWaiting[] = [];
      for (const project of projects) {
        const entries = awaiting
          .list()
          .filter((entry) => entry.project === project);
        if (entries.length === 0) continue;
        const rows = await remoteSessions(project).catch(() => []);
        for (const entry of entries)
          out.push({
            project,
            conversation: remoteHead(entry.conversation),
            title:
              rows.find(
                (row) => remoteHead(row.id) === remoteHead(entry.conversation),
              )?.title ?? "",
            since: entry.since,
            managed: managedNow(entry.conversation),
            count: entry.requests.length,
          });
      }
      return out;
    },
    state: async (project, conversation) => {
      await ready;
      return engines.state(
        project,
        (await threadOf(project, conversation)).newest,
      );
    },
    refusal: (project, conversation) => remoteRefusal(project, conversation),
    send: async (project, conversation, text) => {
      const refused = await remoteRefusal(project, conversation);
      if (refused) return { ok: false, refused };
      const thread = await threadOf(project, conversation);
      // NOTE: The conversation's last settings, as `sendHidden` and the
      // usage-limit continue use: a phone sends text only, so it can never
      // pick a model, an effort or a permission mode.
      const settings =
        engines.settingsOf(thread.newest) ??
        (await store.of(thread.newest)) ??
        (await store.last());
      // NOTE: Text already in an envelope is the gateway's to refuse (it
      // answers `invalid`); this is the second lock, so a conversation is
      // never handed an envelope a phone wrote.
      if (isEnvelope(text)) throw new Error("A phone sends plain text only.");
      // One send at a time per conversation: the second wrap reads what the
      // first noted, so only one of two quick sends carries the rules.
      return phoneTurns.serial(
        `${project}\0${thread.head}`,
        async (): Promise<RemoteOutcome> => {
          const wrapped = await phoneWrap(project, thread.head, text);
          try {
            const engine = await sendAsUser(
              sendRequest({
                project,
                conversation: thread.head,
                text: wrapped?.text ?? text,
                attachments: [],
                settings,
              }),
            );
            return { ok: true, engine };
          } catch (error) {
            wrapped?.undo();
            throw error;
          }
        },
      );
    },
    stop: async (project, conversation) => {
      const refused = await remoteRefusal(project, conversation);
      if (refused) return { ok: false, refused };
      await stopAsUser(project, conversation);
      const thread = await threadOf(project, conversation);
      return { ok: true, engine: await engines.state(project, thread.newest) };
    },
    permissions: async (project, conversation) => {
      await ready;
      return remoteCards(project, await threadOf(project, conversation));
    },
    cards: async (projects) => {
      await ready;
      const out: RemotePermission[] = [];
      for (const project of projects) {
        const heads = new Set<string>();
        for (const entry of awaiting.list())
          if (entry.project === project)
            heads.add(remoteHead(entry.conversation));
        for (const head of heads)
          out.push(
            ...(await remoteCards(project, await threadOf(project, head))),
          );
      }
      return out.sort((a, b) => a.askedAt.localeCompare(b.askedAt));
    },
    adds: async (project, conversation, requestId) => {
      await ready;
      const thread = await threadOf(project, conversation);
      return addsOfCard(
        (await pendingCards?.(project, thread.newest, requestId)) ?? null,
      );
    },
    answer: async (project, conversation, requestId, answer) => {
      // NOTE: The same gates as a send: a conductor's session is view only,
      // a worker's is its lead's. A terminal runs no engine, so it has no
      // card to answer.
      const refused = await remoteRefusal(project, conversation);
      if (refused === "managed" || refused === "worker")
        return { ok: false, refused };
      const thread = await threadOf(project, conversation);
      const waiting = () =>
        engines
          .permissions(project, thread.newest)
          .some((request) => request.id === requestId);
      if (refused === "terminal" || !waiting())
        return { ok: false, refused: "gone" };
      try {
        await answerAsUser(
          project,
          thread.head,
          requestId,
          remoteAnswerOf(answer),
        );
      } catch (error) {
        // NOTE: The engine answers a card once and throws on the second:
        // first answer wins, and the loser (the Mac, another phone, a turn
        // that ended) is told `gone`. Any other failure is the caller's.
        if (!waiting()) return { ok: false, refused: "gone" };
        throw error;
      }
      return { ok: true };
    },
  };

  assistantReach = {
    awaiting: (project) =>
      awaiting
        .list()
        .filter((entry) => entry.project === project)
        .map((entry) => {
          const native = handoffs.now.newestOf(entry.conversation);
          return {
            conversation: entry.conversation,
            agent: entry.agent,
            managed: managedNow(entry.conversation),
            since: Date.parse(entry.since) || Date.now(),
            requests: engines.permissions(project, native),
          };
        }),
    answer: (project, conversation, id, answer) =>
      answerAsUser(project, conversation, id, answer),
    chainsWaiting: (project) => conductors.chains.waitingOnUser(project),
    approveCheck: (project, chainId, allow) =>
      conductors.chains.approveCheck(project, chainId, allow),
    continueChain: (project, chainId) =>
      conductors.chains.continueByUser(project, chainId),
    paidStartsWaiting: (project) => conductors.paidStartsIn(project),
    answerPaidStart: (project, approvalId, allow) =>
      conductors.answerPaidStart(project, approvalId, allow),
    stopChain: (project, chainId) =>
      conductors.chains.stopByUser(project, chainId),
    read: (project, conversation) => readWhole(project, conversation),
    alive: (project, conversation) =>
      engines.alive(project).includes(handoffs.now.newestOf(conversation)),
    working: (project, conversation) =>
      engines.pending(project, handoffs.now.newestOf(conversation))?.working ??
      false,
    headOf: (conversation) => handoffs.now.headOf(conversation),
    conductorOf: (project, conversation) => conductorNow(project, conversation),
    sendHidden: async (project, conversation, text) => {
      const native = handoffs.now.newestOf(conversation);
      const folder = await folderOf(project);
      const agent =
        engines.pending(project, native)?.agent ??
        (await agentOf(folder, native).catch(() => null)) ??
        "claude";
      const known =
        engines.settingsOf(native) ??
        (await store.of(native).catch(() => null));
      return engines.send(
        project,
        native,
        folder,
        {
          id: randomUUID(),
          text: visibleText(text),
          attachments: [],
          content: [{ type: "text", text }],
          settings: settingsFor(agent, known ?? DEFAULT_SETTINGS),
        },
        agent,
      );
    },
    startRun: (project, conversation, folder, text, settings) =>
      engines.start(
        project,
        conversation,
        folder,
        {
          id: randomUUID(),
          text,
          attachments: [],
          content: [{ type: "text", text }],
          settings,
        },
        undefined,
      ),
    closeRun: (project, conversation) =>
      engines.close(project, conversation).catch(() => {}),
  };

  // ─── A conductor's session chains, as the page sees them (FE-180) ─────────

  handle(chainChannels.list, devUrl, async (args): Promise<ChainInfo[]> => {
    if (args.length !== 2)
      throw new Error("A project and a conductor conversation are required");
    return conductors.chains.list(
      key(args[0], "project"),
      key(args[1], "conversation"),
    );
  });
  // NOTE: The user's answer to the check-approval prompt: only the page
  // approves a check, never the conductor (`chain.continue` refuses it).
  handle(
    chainChannels.approveCheck,
    devUrl,
    async (args): Promise<ChainInfo> => {
      if (args.length !== 3 || typeof args[2] !== "boolean")
        throw new Error("A project, a chain and allow or deny are required");
      return conductors.chains.approveCheck(
        key(args[0], "project"),
        key(args[1], "chain"),
        args[2],
      );
    },
  );
  // NOTE: FE-223: the user's Allow on a step whose specialist asks before
  // starting. Only the page answers it; `chain.continue` refuses it.
  handle(
    chainChannels.approvePaidStep,
    devUrl,
    async (args): Promise<ChainInfo> => {
      if (args.length !== 3 || typeof args[2] !== "boolean")
        throw new Error("A project, a chain and allow or deny are required");
      return conductors.chains.approvePaidStep(
        key(args[0], "project"),
        key(args[1], "chain"),
        args[2],
      );
    },
  );
  // ─── A conductor's starts waiting on the user (FE-223) ────────────────────

  handle(
    paidStartChannels.list,
    devUrl,
    async (args): Promise<PaidStartInfo[]> => {
      if (args.length !== 2)
        throw new Error("A project and a conductor conversation are required");
      return conductors.paidStartsOf(
        key(args[0], "project"),
        key(args[1], "conversation"),
      );
    },
  );
  // NOTE: Only the page approves a paid start: no control action reaches
  // `answerPaidStart`, so a conductor cannot allow its own.
  handle(
    paidStartChannels.answer,
    devUrl,
    async (args): Promise<PaidStartAnswer> => {
      if (args.length !== 3 || typeof args[2] !== "boolean")
        throw new Error("A project, a start and allow or deny are required");
      return conductors.answerPaidStart(
        key(args[0], "project"),
        key(args[1], "start"),
        args[2],
      );
    },
  );
  handle(chainChannels.stop, devUrl, async (args): Promise<ChainInfo> => {
    if (args.length !== 2)
      throw new Error("A project and a chain are required");
    return conductors.chains.stopByUser(
      key(args[0], "project"),
      key(args[1], "chain"),
    );
  });
  /**
   * The sessions `thread.read` lets `conversation` read, oldest first: its
   * thread's, and those of every conversation handed off into it (a
   * handoff to a NEW conversation is no thread's), followed back.
   */
  // ─── Messaging between conversations (PD-06) ──────────────────────────────

  /** `native`'s end as the gateway sees it, named as the other end calls it. */
  const endpointOf = async (
    project: string,
    native: string,
    name: string,
  ): Promise<Endpoint> => {
    const folder = await folderOf(project);
    const agent =
      engines.pending(project, native)?.agent ??
      (await agentOf(folder, native).catch(() => null)) ??
      "claude";
    return {
      project,
      conversation: native,
      head: handoffs.now.headOf(native),
      agent,
      name,
      pid: engines.pidOf(project, native),
    };
  };
  /** A conductor's display name: its lead's, else its conversation's title. */
  const conductorName = async (project: string, id: string, fallback = id) =>
    (await teamLeadOf(project, id).catch(() => null))?.name ?? fallback;
  /**
   * Who `native` is to the others: a conductor (its id), or a session one
   * started (its conductor), or neither.
   */
  const roleOf = async (project: string, native: string) => {
    const head = handoffs.now.headOf(native);
    const agent =
      engines.pending(project, native)?.agent ??
      (await agentOf(await folderOf(project), native).catch(() => null)) ??
      "claude";
    const conductor = await conductorOfThread(project, agent, native).catch(
      () => null,
    );
    const launcher =
      launcherOfConversation(head) ?? launcherOfConversation(native);
    return {
      conductor,
      manager:
        launcher && launcher.project === project ? launcher.conductor : null,
    };
  };
  /** The conductors `native` may message, with their conversations. */
  const reachableFrom = async (project: string, native: string) => {
    const { conductor, manager } = await roleOf(project, native);
    if (!conductor && !manager)
      throw new MessagingError(
        "Only a conductor, or a session a conductor started, may message another conversation.",
      );
    const all = conductorConversationsIn(project);
    const out: {
      to: string;
      conductor: string;
      name: string;
      agent: ConversationAgent;
      head: string;
    }[] = [];
    // FE-206: the project's Assistant reaches every conductor conversation
    // of its project, each by its own id: a conductor may have several.
    const assistant =
      conductor !== null &&
      isAssistantLead(await teamLeadOf(project, conductor).catch(() => null));
    for (const entry of all) {
      if (assistant && entry.conductor !== conductor)
        out.push({
          to: entry.id,
          conductor: entry.conductor,
          name: await conductorName(project, entry.conductor, entry.title),
          agent: entry.agent,
          head: entry.id,
        });
      else if (assistant) continue;
      else if (conductor && entry.conductor !== conductor)
        out.push({
          to: entry.conductor,
          conductor: entry.conductor,
          name: await conductorName(project, entry.conductor, entry.title),
          agent: entry.agent,
          head: entry.id,
        });
      else if (!conductor && entry.conductor === manager)
        out.push({
          to: "conductor",
          conductor: entry.conductor,
          name: await conductorName(project, entry.conductor, entry.title),
          agent: entry.agent,
          head: entry.id,
        });
    }
    return { conductor, manager, out, assistant };
  };
  /** Where a conversation stands, for the Assistant's list (FE-206). */
  const statusOf = (project: string, native: string) =>
    engines.pending(project, native)?.working
      ? ("running" as const)
      : awaiting
            .list()
            .some(
              (entry) =>
                entry.project === project && entry.conversation === native,
            )
        ? ("waiting" as const)
        : ("idle" as const);
  const messagingPolicy = createMessagingPolicy({
    allowed: settingSlot("messaging", allowedPairsOf, allowedPairsOf(null)),
    ask: async (from, to, preview): Promise<Consent> => {
      const window =
        BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
      const options = {
        type: "question" as const,
        message: `${from.name} wants to message ${to.name}`,
        // BE-17: a conductor with no conversation yet is started by it.
        detail: `${preview.slice(0, 400)}${preview.length > 400 ? "..." : ""}\n\n${
          to.conversation
            ? `The message reaches ${to.name} as one from another conversation, and shows in both chats.`
            : `${to.name} has no conversation yet: allowing starts one on its own model, with this message as its first turn. Nothing starts if you don't allow it.`
        }`,
        buttons: ["Allow once", "Always allow", "Don't allow"],
        defaultId: 0,
        cancelId: 2,
      };
      const { response } = window
        ? await dialog.showMessageBox(window, options)
        : await dialog.showMessageBox(options);
      return response === 0 ? "once" : response === 1 ? "always" : "deny";
    },
  });
  const lanework = laneworkAdapter({
    body: (message) => withSummary(message.summary, message.text),
    deliver: async (to, text) => {
      const queued =
        engines.pending(to.project, to.conversation)?.working ?? false;
      const settings =
        (await store.of(to.conversation)) ?? (await store.last());
      await sendTo(
        sendRequest({
          project: to.project,
          conversation: to.conversation,
          text,
          attachments: [],
          settings,
        }),
      );
      return { queued };
    },
  });
  const messagingGateway = new MessageGateway([
    claudePeerAdapter({
      socketOf: async (pid) => {
        const path = `/tmp/cc-socks/${pid}.sock`;
        const info = await stat(path).catch(() => null);
        return info?.isSocket() ? path : null;
      },
      arrived: async (to, fromPid, since) => {
        const read = await readSession(to.project, to.conversation);
        return read.turns.some(
          (turn) =>
            turn.role === "peer" &&
            turn.pid === fromPid &&
            Date.parse(turn.at) >= since - 5_000,
        );
      },
      fallback: (message) => lanework.deliver(message),
    }),
    lanework,
  ]);
  const messagingList = async (
    project: string,
    native: string,
  ): Promise<SessionResults["conversations.list"]> => {
    const { conductor, out, assistant } = await reachableFrom(project, native);
    const roles = new Map<string, string>();
    if (assistant)
      for (const entry of out)
        if (!roles.has(entry.conductor))
          roles.set(
            entry.conductor,
            conductorRole(
              (await teamLeadOf(project, entry.conductor).catch(
                () => null,
              )) ?? {
                instructions: "",
              },
            ),
          );
    return {
      you: {
        name: conductor
          ? await conductorName(project, conductor)
          : (sessionTitleOf(native) ?? "A session"),
        conductor,
      },
      reachable: [
        ...out.map((entry) => ({
          to: entry.to,
          name: entry.name,
          agent: entry.agent,
          busy:
            engines.pending(project, handoffs.now.newestOf(entry.head))
              ?.working ?? false,
          ...(assistant
            ? {
                conductor: entry.conductor,
                role: roles.get(entry.conductor) ?? "",
                status: statusOf(project, handoffs.now.newestOf(entry.head)),
              }
            : {}),
        })),
        // BE-19/D3: only the project's Assistant sees conductors that have
        // no conversation yet; `start: true` takes their `to` as is.
        ...(assistant && conductor
          ? unopenedConductors(
              (await leadsMain.list(project)).leads,
              new Set(
                conductorConversationsIn(project).map((c) => c.conductor),
              ),
              conductor,
              (lead) => {
                const agent = agentOfModel(lead.lead.model);
                return canConduct(agent) ? agent : "claude";
              },
            )
          : []),
      ],
    };
  };
  /**
   * The conductor conversations the project's Assistant started (BE-17/D12),
   * by project: the cap counts those whose process is alive. Kept for the
   * app's run only, as the processes are.
   */
  const assistantStarts = new Map<string, Set<string>>();
  /** Starts under way, `project\0conductor`: one at a time per conductor. */
  const startingConductors = new Set<string>();
  /** The project's folders, its primary one apart; none it cannot read. */
  const rootsOf = async (project: string) => {
    try {
      const [primary, all] = await Promise.all([
        terminalFolder(project),
        projectFolders(project),
      ]);
      return { primary, others: all.filter((folder) => folder !== primary) };
    } catch {
      return { primary: null, others: [] as string[] };
    }
  };
  /**
   * `lead` with its context files as they are now (`withLiveContext`): a
   * missing one left out, a folder marked with its `/`.
   */
  const liveLeadOf = async (
    project: string,
    lead: TeamLead,
  ): Promise<TeamLead> => {
    if (!lead.contextFiles.length) return lead;
    const entries = await leadsMain
      .inspectContext(project, lead.contextFiles)
      .catch(() => []);
    return {
      ...lead,
      contextFiles: entries.flatMap((entry) =>
        entry.kind === "missing"
          ? []
          : [entry.kind === "folder" ? `${entry.path}/` : entry.path],
      ),
    };
  };
  /**
   * The first turn of `lead`'s new conversation, as the composer builds it
   * (`conductorFirstTurn`, BE-17/D4): its rules with its live context files,
   * its memory, the checkout, its connectors and, for an Assistant, its
   * profile. A part main cannot read goes without, as the page's does.
   * `handoff` (BE-21): the summary a wrap-up left, as the page's Start
   * fresh sends it.
   */
  const conductorFirstTurnIn = async (
    project: string,
    lead: TeamLead,
    request: string,
    agent: ConversationAgent,
    handoff: string | null = null,
  ): Promise<string> => {
    const { live, memory, roots, connectors, profile } = await conductorPartsIn(
      project,
      lead,
      agent,
    );
    return conductorTurn(
      request,
      live,
      agent,
      roots.primary,
      null,
      memory,
      roots.others,
      connectors,
      handoff,
      null,
      null,
      profile,
    );
  };
  /**
   * What a conductor's turn is built from, read live in main as the page
   * reads it: the lead with its context files as they are, its memory, the
   * checkout, its connectors and, for an Assistant, its profile. A part main
   * cannot read goes without.
   */
  const conductorPartsIn = async (
    project: string,
    lead: TeamLead,
    agent: ConversationAgent,
  ) => {
    const readConnectors = async () => {
      const folder = await terminalFolder(project);
      if (!folder) return [];
      // NOTE: agy's own servers are not inventoried: it has no list.
      if (agent === "antigravity") return [];
      const { where, account } = activeClaude();
      const inventory = await connectorInventory(folder, agent, where, account);
      return enabledConnectorNames(inventory, agent, lead);
    };
    const [live, memory, roots, connectors, profile] = await Promise.all([
      liveLeadOf(project, lead),
      conductorMemory.read(project, lead.id).catch(() => null),
      rootsOf(project),
      readConnectors().catch(() => [] as string[]),
      lead.assistant
        ? assistantProfile.read().catch(() => null)
        : Promise.resolve(null),
    ]);
    return { live, memory, roots, connectors, profile };
  };
  /**
   * A phone's message to a conductor's conversation, wrapped as the page
   * wraps its own (`conversation-view.tsx` `send`): see `phone-turn.ts`.
   */
  const phoneTurns = createPhoneTurns();
  /**
   * `typed` as a conductor's turn when `head` is a conductor's conversation
   * (the Assistant included), else null: a plain conversation is sent bare,
   * as the page sends it.
   */
  const phoneWrap = async (
    project: string,
    head: string,
    typed: string,
  ): Promise<{ text: string; undo: () => void } | null> => {
    const id = await conductorNow(project, head);
    if (!id) return null;
    const lead = await teamLeadOf(project, id).catch(() => null);
    if (!lead) return null;
    const native = handoffs.now.newestOf(head);
    const agent =
      engines.pending(project, native)?.agent ??
      (await agentOf(await folderOf(project), native).catch(() => null)) ??
      "claude";
    const [parts, whole] = await Promise.all([
      conductorPartsIn(project, lead, agent),
      readWhole(project, head).catch(() => null),
    ]);
    return phoneTurns.wrap(`${project}\0${head}`, {
      typed,
      lead: parts.live,
      agent,
      cwd: parts.roots.primary,
      others: parts.roots.others,
      memory: parts.memory,
      connectors: parts.connectors,
      profile: parts.profile,
      turns: whole?.turns ?? [],
    });
  };
  /**
   * The settings `lead`'s new conversation starts on: its own model and
   * permission, the rest as last picked (`conductorSettings`).
   */
  const conductorStartSettings = async (
    lead: TeamLead,
  ): Promise<ComposerSettings> => {
    // A model Codex listed since the last read is known now, as the
    // composer's start has it.
    await codexModels();
    await knowModel(lead.lead.model);
    const settings = conductorSettings(await store.last(), lead);
    // A conductor may run on OpenCode too (BE-31); a worker-only pick may not.
    return canConduct(agentOfModel(settings.model))
      ? settings
      : {
          ...settings,
          model: DEFAULT_SETTINGS.model,
          effort: DEFAULT_SETTINGS.effort,
        };
  };
  /**
   * The project's Assistant (`assistant`, from `native`) starts conductor
   * `input.to`'s conversation, with its message as the first turn (BE-17).
   *
   * In order, so a refusal starts nothing: the conductor is checked, then
   * the cap (D12), then the user's consent for the pair (D6). The process
   * then starts as the composer's start does, on the conductor's own model
   * and account (D4), and shows on the rail by itself; nothing navigates
   * (D9). Its idle limit is any conductor's (D15).
   */
  const startConductorFor = async (
    project: string,
    native: string,
    assistant: string,
    input: SessionInputs["conversations.message"],
  ): Promise<SessionResults["conversations.message"]> => {
    const lead = await teamLeadOf(project, input.to).catch(() => null);
    if (!lead || lead.id === assistant || isAssistantLead(lead))
      throw new MessagingError(
        `"${input.to}" is no other conductor of this project. Call conversations.list for whom you may message, or ask the user for the conductor's id.`,
      );
    const busy = `${project}\0${lead.id}`;
    if (startingConductors.has(busy))
      throw new MessagingError(
        `${lead.name}'s conversation is starting: message it again in a moment.`,
      );
    const alive = new Set(engines.alive(project));
    const started = assistantStarts.get(project) ?? new Set<string>();
    const open =
      [...started].filter((id) => alive.has(handoffs.now.newestOf(id))).length +
      [...startingConductors].filter((key) => key.startsWith(`${project}\0`))
        .length;
    if (open >= DEFAULT_MAX_WORKERS)
      throw new MessagingError(
        `${open} conductor conversations you started are open already, the most at once: message one that is already open, or ask the user.`,
      );
    startingConductors.add(busy);
    try {
      const settings = await conductorStartSettings(lead);
      const agent = agentOfModel(settings.model);
      const assistantName = await conductorName(project, assistant);
      const from = await endpointOf(project, native, assistantName);
      const to: Endpoint = {
        project,
        conversation: "",
        head: "",
        agent,
        name: lead.name,
        pid: null,
      };
      await messagingPolicy.admit(
        from,
        to,
        input.summary ? `${input.summary}\n\n${input.text}` : input.text,
        conductorPairOf(project, assistant, lead.id),
      );
      // NOTE: A user turn, so the chat and the next send read its context;
      // the first line says who wrote it, which the user did not.
      // BE-38: a conductor that does not report is not told to answer.
      const request = [
        reportsToAssistant(lead)
          ? `From ${assistantName}, the project's Assistant, not the user. Answer it with conversation_message, "to":"${assistant}".`
          : `From ${assistantName}, the project's Assistant, not the user.`,
        withSummary(input.summary, input.text),
      ].join("\n\n");
      const text = await conductorFirstTurnIn(project, lead, request, agent);
      const { conversation } = await startNew(
        sendRequest({
          project,
          conversation: randomUUID(),
          text,
          attachments: [],
          settings,
        }),
        lead.id,
        undefined,
        lead.instance ?? null,
      );
      started.add(conversation);
      assistantStarts.set(project, started);
      grantReply(project, handoffs.now.headOf(conversation));
      return {
        to: input.to,
        name: lead.name,
        channel: "lanework",
        status: "delivered",
        queued: false,
        started: true,
        conversation,
      };
    } finally {
      startingConductors.delete(busy);
    }
  };
  const messagingSend = async (
    project: string,
    native: string,
    input: SessionInputs["conversations.message"],
  ): Promise<SessionResults["conversations.message"]> => {
    const { conductor, out, assistant } = await reachableFrom(project, native);
    // BE-17/D19: only the project's Assistant starts a conductor's
    // conversation; a conductor or a session is refused, whatever it names.
    if (input.start && !assistant)
      throw new MessagingError(
        "Only the project's Assistant may start a conductor's conversation (start).",
      );
    // FE-206: the Assistant may also name a conductor: its newest listed one.
    const target =
      out.find((entry) => entry.to === input.to) ??
      (assistant
        ? out.find((entry) => entry.conductor === input.to)
        : undefined);
    // BE-17/D1: a conductor with no conversation, named with start.
    if (!target && input.start && assistant && conductor)
      return startConductorFor(project, native, conductor, input);
    if (!target)
      throw new MessagingError(
        conductor
          ? `"${input.to}" is no other conductor of this project with a conversation. Call conversations.list for whom you may message.`
          : 'A session may message only its own conductor: "to":"conductor".',
      );
    const [from, to] = await Promise.all([
      (conductor
        ? conductorName(project, conductor)
        : Promise.resolve(sessionTitleOf(native) ?? "A session")
      ).then((name) => endpointOf(project, native, name)),
      endpointOf(project, handoffs.now.newestOf(target.head), target.name),
    ]);
    // BE-38: a conductor switched off may answer the Assistant only once per
    // message the Assistant wrote to it; anything else is refused here.
    const senderHead = handoffs.now.headOf(native);
    const reporting =
      !assistant &&
      conductor !== null &&
      isAssistantLead(
        await teamLeadOf(project, target.conductor).catch(() => null),
      );
    if (reporting && conductor !== null) {
      const own = await teamLeadOf(project, conductor).catch(() => null);
      if (!reportsToAssistant(own) && !hasReply(project, senderHead))
        throw new MessagingError(
          "refused: this conductor does not report to the Assistant (its setting is off); answer only when the Assistant writes to you.",
        );
    }
    // BE-17/D6: the Assistant's pair is keyed by the two conductors, so the
    // user's answer holds for that conductor's later conversations too.
    await messagingPolicy.admit(
      from,
      to,
      input.summary ? `${input.summary}\n\n${input.text}` : input.text,
      assistant && conductor
        ? conductorPairOf(project, conductor, target.conductor)
        : undefined,
    );
    const delivery = await messagingGateway.send({
      from,
      to,
      text: input.text,
      ...(input.summary ? { summary: input.summary } : {}),
    });
    if (reporting) {
      spendReply(project, senderHead);
      markTold(project, senderHead);
    } else if (assistant) grantReply(project, handoffs.now.headOf(target.head));
    return delivery.status === "send-it"
      ? {
          to: input.to,
          name: target.name,
          channel: "claude-peer",
          status: "send-it",
          address: delivery.address,
          next: `NOT SENT YET. Call SendMessage now with to "${delivery.address}" and your text as the message${input.summary ? ` (summary "${input.summary}")` : ""}, before you end your turn. If it does not arrive, Lanework delivers it in about 2 minutes.`,
        }
      : {
          to: input.to,
          name: target.name,
          channel: delivery.channel,
          status: "delivered",
          queued: delivery.queued,
        };
  };

  const threadSessions = async (
    project: string,
    conversation: string,
  ): Promise<(ThreadSession & { link?: ConversationHandoff | null })[]> => {
    const folder = await folderOf(project);
    const seen = new Set<string>();
    const out: (ThreadSession & { link?: ConversationHandoff | null })[] = [];
    let at: string | null = conversation;
    while (at && !seen.has(at) && out.length < THREAD_SESSIONS_MAX) {
      const chain = await handoffs.chainOf(project, at);
      const sessions: (ThreadSession & {
        link?: ConversationHandoff | null;
      })[] = chain.length
        ? chain.map((entry) => ({
            conversation: entry.conversation,
            agent: entry.agent,
            model: entry.model,
            link: entry.link,
          }))
        : [
            {
              conversation: at,
              agent:
                (await agentOf(folder, at).catch(() => null)) ??
                engines.pending(project, at)?.agent ??
                "claude",
              model: null,
            },
          ];
      for (const session of sessions) seen.add(session.conversation);
      out.unshift(...sessions);
      const head: string = sessions[0]?.conversation ?? at;
      const { from } = await handoffs.links(project, head);
      at = from && !from.thread ? from.from.conversation : null;
    }
    return out;
  };
  setSessionsEnv((target) => conductors.envFor(target));
  /**
   * The conductor whose own conversation `target` runs, or null (also for a
   * session one started). A new conversation's first process is told it
   * (`target.conductor`): `startNew` binds it in the store only after that
   * process started, so the store has no answer yet (FE-225).
   */
  const ownConductorOf = async (
    target: EngineTarget,
    agent: ConversationAgent,
  ): Promise<string | null> => {
    if (target.conductor) return target.conductor;
    const conversation = target.conversation ?? target.named?.() ?? null;
    if (!conversation || launcherOfConversation(conversation)) return null;
    return conductorOfThread(target.project, agent, conversation);
  };
  // FE-166, FE-220: the connector rule a process starts under. Read at each
  // start from stored names; nothing scans, polls or watches here.
  setConnectorSource({
    // A conductor's own conversation, or a session one started (found by
    // `launchedBy`): both are in-memory lookups, so a conversation no
    // conductor owns costs nothing. The lead is read only for those. A lead
    // that cannot be read starts the process as it always did.
    // FE-227/D1: a session gets only what its start named, of its
    // conductor's; one started before keeps its conductor's whole rule.
    rule: async (target, agent) => {
      const conversation = target.conversation ?? target.named?.() ?? null;
      const launcher = conversation
        ? launcherOfConversation(conversation)
        : null;
      const id = launcher?.conductor ?? (await ownConductorOf(target, agent));
      if (!id) return null;
      const lead = await teamLeadOf(target.project, id).catch(() => null);
      if (!lead) return null;
      const rule = leadConnectorRule(lead);
      if (!launcher || !conversation || !sessions) return rule;
      const named = await sessions
        .connectorsOf(target.project, conversation)
        .catch(() => undefined);
      return named ? sessionConnectorRule(rule, named) : rule;
    },
    // FE-227/D3: a session a conductor started, by `launchedBy`.
    launched: (target) => {
      const conversation = target.conversation ?? target.named?.() ?? null;
      return Boolean(conversation && launcherOfConversation(conversation));
    },
    // BE-26: the cache TTL its start named, and whether the user has access
    // now (read at each process start, so a later grant counts next time).
    launchTtl: async (target) => {
      const conversation = target.conversation ?? target.named?.() ?? null;
      const launcher = conversation
        ? launcherOfConversation(conversation)
        : null;
      if (!conversation || !launcher) return null;
      const cacheTtl = await sessions
        ?.cacheTtlOf(target.project, conversation)
        .catch(() => undefined);
      return {
        ...(cacheTtl ? { cacheTtl } : {}),
        userAccess: launcher.userAccess,
      };
    },
    // FE-179: only the conductor's own conversation: a session it started
    // (`launchedBy`) is how it does what the policy denies it.
    denied: async (target, agent) => {
      const id = await ownConductorOf(target, agent);
      if (!id) return [];
      const lead = await teamLeadOf(target.project, id).catch(() => null);
      return lead?.toolPolicy?.deny ?? [];
    },
    // FE-206: the project Assistant's own conversation only, as `denied`.
    // A policy that cannot be read is the defaults, never none.
    asks: async (target, agent) => {
      const id = await ownConductorOf(target, agent);
      if (!id) return null;
      const lead = await teamLeadOf(target.project, id).catch(() => null);
      if (!isAssistantLead(lead)) return null;
      return assistantAskPlan(
        await assistantPolicyOf(target.project).catch(() => ({
          ...DEFAULT_ASSISTANT_POLICY,
        })),
      );
    },
    // A run worker: the project's cached connectors, Lanework's left out.
    all: async (project, agent) => {
      const folder = await terminalFolder(project).catch(() => null);
      if (!folder) return [];
      const { where, account } = activeClaude();
      const inventory = await connectorInventory(folder, agent, where, account);
      return inventory.connectors
        .filter((entry) => !entry.lanework)
        .map((entry) => entry.name);
    },
    // FE-225: a claude.ai Lanework connector keeps the claude.ai set loaded.
    // An unknown folder answers true, so nothing is unloaded blind.
    laneworkClaudeAi: async (project) => {
      const folder = await terminalFolder(project).catch(() => null);
      if (!folder) return true;
      const { where, account } = activeClaude();
      const inventory = await connectorInventory(
        folder,
        "claude",
        where,
        account,
      );
      return inventory.connectors.some(
        (entry) => entry.lanework && entry.source === "claude-ai",
      );
    },
  });
  // FE-122: a move to the cloud waits for the project's running turns
  // before its cutover, and afterwards lets the idle processes go, so the
  // next turn picks the cloud board's binding (FE-121/D9). Never a Stop.
  const keysOf = (keys: readonly string[]) => [...new Set(keys)];
  const workingIn = (project: string) =>
    engines
      .alive(project)
      .filter((id) => engines.pending(project, id)?.working ?? false);
  const letGo = async (project: string, conversation: string) => {
    await engines.close(project, conversation);
    awaiting.clear(project, conversation);
  };
  watchProjectTurns({
    running: (keys) =>
      keysOf(keys).reduce((sum, key) => sum + workingIn(key).length, 0),
    rebind: async (keys) => {
      for (const project of keysOf(keys)) {
        for (const conversation of engines.alive(project)) {
          // NOTE: An orchestration worker's process belongs to its run;
          // the run ends it. Only chats are let go here.
          if (isWorkerConversation(project, conversation)) continue;
          if (!(engines.pending(project, conversation)?.working ?? false)) {
            await letGo(project, conversation).catch(() => undefined);
            continue;
          }
          // A turn that runs keeps its binding: its process goes once the
          // turn ends, before the next one could reuse it.
          void (async () => {
            while (engines.pending(project, conversation)?.working)
              await new Promise((resolve) => setTimeout(resolve, 1_000));
            if (engines.alive(project).includes(conversation))
              await letGo(project, conversation);
          })().catch(() => undefined);
        }
      }
    },
  });
  // FE-165: a rule's `conductor`, and the card "Always allow" reads.
  setPermissionConductors((project, agent, conversation) =>
    conductorOfThread(project, agent, conversation).catch(() => null),
  );
  pendingCards = async (project, conversation, id) => {
    const native = await nativeOf([project, conversation]);
    const request = engines
      .permissions(native.project, native.conversation)
      .find((entry) => entry.id === id);
    if (!request) return null;
    return {
      project: native.project,
      conversation: native.conversation,
      agent:
        engines.pending(native.project, native.conversation)?.agent ?? "claude",
      folder:
        workerFolderOf(native.project, native.conversation) ??
        routineFolderOf(native.conversation) ??
        (await folderOf(native.project)),
      request,
    };
  };
  stoppable = {
    alive: (project) =>
      engines.alive(project).filter((id) => !isWorkerConversation(project, id)),
    working: (project, conversation) =>
      engines.pending(project, conversation)?.working ?? false,
    conductorOf: async (project, conversation) =>
      (await conductorNow(project, conversation)) ??
      conductorSeen.get(seenKey(project, conversation)) ??
      null,
    sessionsOf: (project, lead) => conductors.sessionsOf(project, lead),
    hold: (project, lead, conversations) =>
      conductors.hold(project, lead, conversations),
    // As `conversation.close`.
    close: async (project, conversation) => {
      await engines.close(project, conversation);
      awaiting.clear(project, conversation);
    },
  };

  /** The chat's side of a conductor's Stop, for the Assistant's (BE-21). */
  const stopEngines: Omit<ConductorStopDeps, "runsOf" | "stopRun"> = stoppable;

  // ─── The Assistant manages the project's conductors (BE-21) ──────────────
  //
  // conductors.stop, .reset and .update: only the project's Assistant calls
  // them (D1), on any other conductor of its project; a session a conductor
  // started takes only a stop, and the user's own conversations none (D6).
  // Reset and edits are capped per conductor per hour (D20); nothing here
  // navigates (D9). The calls' own logic is `conductor-manage.ts`.

  /** Resets, refreshes and edits of each conductor this hour (D20). */
  const manageCap = createManageCap();
  /** Conductors being reset or edited now, `project\0conductor`. */
  const managing = new Set<string>();
  /** How long a sent wrap-up may take to show its turn. */
  const WRAP_START_MS = 60_000;
  /** How long a wrap-up's turn may run before it is given up on. */
  const WRAP_TURN_MS = 15 * 60_000;
  /** What a call names: a conductor, or one session a conductor started. */
  type ManageTarget =
    | {
        kind: "conductor";
        lead: TeamLead;
        /** Its own conversation's head; null when it has none. */
        conversation: { id: string; agent: ConversationAgent } | null;
      }
    | { kind: "session"; lead: TeamLead; session: string };
  const leadOrNull = (project: string, id: string) =>
    teamLeadOf(project, id).catch(() => null);
  /**
   * The caller as the project's Assistant: its lead.
   *
   * @throws {ControlInputError} For any other conversation (D1). The role
   *   env only lists the tools; this is the check.
   */
  const assistantOfCaller = async (
    project: string,
    native: string | null,
  ): Promise<TeamLead> => {
    if (!native)
      refuse("This conversation has no id yet. Try again in a moment.");
    const id = await conductorNow(project, native);
    const lead = id ? await leadOrNull(project, id) : null;
    if (!lead || !isAssistantLead(lead))
      refuse(
        "Only the project's Assistant may stop, reset or edit a conductor. Ask the user instead.",
      );
    return lead;
  };
  /**
   * What `to` names for `assistant`: a conductor by its id, a conductor's
   * own conversation, or a session a conductor started (D6).
   *
   * @throws {ControlInputError} For the Assistant itself, the user's own
   *   conversations, and anything else.
   */
  const manageTargetOf = async (
    project: string,
    assistant: TeamLead,
    to: string,
  ): Promise<ManageTarget> => {
    const yourself =
      "That is you, the project's Assistant: you cannot stop, reset or edit yourself. Ask the user.";
    const byId = LEAD_REF_PATTERN.test(to)
      ? await leadOrNull(project, to)
      : null;
    if (byId) {
      if (byId.id === assistant.id || isAssistantLead(byId)) refuse(yourself);
      const own = conductorConversationOf(project, byId.id);
      return {
        kind: "conductor",
        lead: byId,
        conversation: own ? { id: own.id, agent: own.agent } : null,
      };
    }
    const head = handoffs.now.headOf(to);
    const own = conductorConversationsIn(project).find(
      (entry) => entry.id === head || entry.id === to,
    );
    if (own) {
      const lead = await leadOrNull(project, own.conductor);
      if (!lead || lead.id === assistant.id || isAssistantLead(lead))
        refuse(lead ? yourself : `"${to}" is no conductor of this project.`);
      return {
        kind: "conductor",
        lead,
        conversation: { id: own.id, agent: own.agent },
      };
    }
    const launcher = launcherOfConversation(head) ?? launcherOfConversation(to);
    if (launcher && launcher.project === project) {
      const lead = await leadOrNull(project, launcher.conductor);
      if (lead) return { kind: "session", lead, session: head };
    }
    refuse(
      `"${to}" is no conductor of this project, nor a conversation or session of one. The user's own conversations are theirs. Call conversations_list for the ids.`,
    );
  };
  /** One at a time per conductor; `run` with it held. */
  const exclusive = async <T>(
    project: string,
    lead: TeamLead,
    run: () => Promise<T>,
  ): Promise<T> => {
    const busy = `${project}\0${lead.id}`;
    if (managing.has(busy) || startingConductors.has(busy))
      refuse(
        `${lead.name} is being changed already: try again in a moment.`,
        "busy",
      );
    managing.add(busy);
    try {
      return await run();
    } finally {
      managing.delete(busy);
    }
  };
  /**
   * Send `text` to conversation `head` as the page's send does, and wait for
   * that turn to end: its reply's text, or null when it ended with none.
   */
  const askTurn = async (
    project: string,
    head: string,
    text: string,
  ): Promise<string | null> => {
    const native = handoffs.now.newestOf(head);
    const folder = await folderOf(project);
    const agent =
      engines.pending(project, native)?.agent ??
      (await agentOf(folder, native).catch(() => null)) ??
      "claude";
    const known =
      engines.settingsOf(native) ?? (await store.of(native).catch(() => null));
    const before = new Set(
      ((await readWhole(project, head).catch(() => null))?.turns ?? [])
        .filter((turn) => turn.role === "user")
        .map((turn) => turn.id),
    );
    const envelope = readConductorEnvelope(text)?.id ?? null;
    await sendTo(
      sendRequest({
        project,
        conversation: native,
        text,
        attachments: [],
        settings: settingsFor(agent, known ?? DEFAULT_SETTINGS),
      }),
    );
    const sent = Date.now();
    let seen = false;
    for (;;) {
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      const now = handoffs.now.newestOf(head);
      if (engines.pending(project, now)?.working) {
        seen = true;
        if (Date.now() - sent > WRAP_TURN_MS)
          throw new Error("Its turn ran past 15 minutes.");
        continue;
      }
      const read = await readWhole(project, head).catch(() => null);
      const reply = wrapReplyOf(
        read?.turns ?? [],
        (turnText) =>
          envelope !== null && readConductorEnvelope(turnText)?.id === envelope,
        before,
      );
      if (reply.state === "done") return reply.text;
      if (seen && reply.state === "waiting") return null;
      if (Date.now() - sent > WRAP_START_MS)
        throw new Error(
          seen
            ? "Its reply was not read back."
            : "The wrap-up turn did not start.",
        );
    }
  };
  /** Stop: every engine of the conductor, or one session it started. */
  const manageStop = async (
    project: string,
    target: ManageTarget,
    input: SessionInputs["conductors.stop"],
  ): Promise<SessionResults["conductors.stop"]> => {
    const { lead } = target;
    const engine = stopEngines;
    const named =
      target.kind === "session" ? target.session : (input.session ?? null);
    if (named) {
      if (target.kind === "session" && input.session !== undefined) {
        if (handoffs.now.headOf(input.session) !== target.session)
          refuse(
            `"${input.session}" is not the session "to" names: name it once, as "to" or as "session".`,
          );
      }
      const head = handoffs.now.headOf(named);
      const launched = new Set(await conductors.sessionsOf(project, lead.id));
      if (
        !launched.has(named) &&
        !launched.has(head) &&
        !(launcherOfConversation(head)?.conductor === lead.id)
      )
        refuse(`"${named}" is no session ${lead.name} started.`);
      const native = handoffs.now.newestOf(head);
      const alive = engine.alive(project).includes(native);
      if (alive) await engine.close(project, native);
      return {
        id: lead.id,
        name: lead.name,
        session: head,
        stopped: { conversations: 0, sessions: alive ? 1 : 0, run: false },
      };
    }
    const summary = await stopConductor(
      {
        ...engine,
        runsOf: (at, id) => conductorRunsOf(orchestrationMain, at, id),
        stopRun: (at, runId) => orchestrationMain.stop(at, runId),
      },
      project,
      lead.id,
    );
    return {
      id: lead.id,
      name: lead.name,
      stopped: {
        conversations: summary.conversations,
        sessions: summary.sessions,
        run: summary.run !== null,
      },
    };
  };
  /** Reset, or wrap up and refresh (D4). */
  const manageReset = async (
    project: string,
    target: ManageTarget,
    input: SessionInputs["conductors.reset"],
  ): Promise<SessionResults["conductors.reset"]> => {
    if (target.kind !== "conductor")
      refuse(
        "A session a conductor started takes only conductors_stop: reset its conductor instead.",
      );
    return exclusive(project, target.lead, () =>
      resetLead(
        project,
        target.lead,
        target.conversation,
        input.wrapUp === true,
      ),
    );
  };
  /**
   * Reset `lead` with its lock held (`exclusive`): the cap, the working check,
   * the wrap-up and the refresh, as `conductors_reset` and the phone's
   * `assistant.clear`/`assistant.wrapup` (BE-55) share them. `onAsking` hears
   * that every refusal before the wrap-up's turn passed; `onHandoff` hears
   * its handoff before the next conversation starts.
   */
  const resetLead = async (
    project: string,
    lead: TeamLead,
    conversation: { id: string; agent: ConversationAgent } | null,
    wrapUp: boolean,
    onHandoff?: (handoff: string) => void,
    onAsking?: () => void,
  ): Promise<SessionResults["conductors.reset"]> => {
    const giveBack = manageCap.take(project, lead.id, lead.name);
    // A wrap-up the conductor already answered counts, handoff or not:
    // asking again and again is what the cap is for.
    let asked = false;
    try {
      const result = await resetConductor(
        {
          working: (at, head) =>
            engines.pending(at, handoffs.now.newestOf(head))?.working ?? false,
          close: async (at, head) => {
            const native = handoffs.now.newestOf(head);
            await engines.close(at, native);
            awaiting.clear(at, native);
          },
          release: async (at, head) => {
            releaseConductor(
              sessionStore(),
              sessionKey(conversation?.agent ?? "claude", head),
            );
            threadsChanged(at);
          },
          wrapUpPrompt: async (at, which) => {
            const [live, roots] = await Promise.all([
              liveLeadOf(at, which),
              rootsOf(at),
            ]);
            return wrapUpPrompt(live, roots.primary, roots.others);
          },
          ask: (at, head, text) => {
            asked = true;
            onAsking?.();
            return askTurn(at, head, text);
          },
          startFresh: async (at, which, handoff) => {
            onHandoff?.(handoff);
            const settings = await conductorStartSettings(which);
            const agent = agentOfModel(settings.model);
            const text = await conductorFirstTurnIn(
              at,
              which,
              CONTINUE_REQUEST,
              agent,
              handoff,
            );
            const started = await startNew(
              sendRequest({
                project: at,
                conversation: randomUUID(),
                text,
                attachments: [],
                settings,
              }),
              which.id,
              undefined,
              which.instance ?? null,
            );
            return started.conversation;
          },
        },
        project,
        lead,
        conversation?.id ?? null,
        wrapUp,
      );
      // D12: a refresh takes the old conversation's place among those the
      // Assistant started, if it held one; it never adds a start.
      const started = assistantStarts.get(project);
      if (
        result.conversation &&
        result.previous &&
        started?.has(result.previous)
      ) {
        started.delete(result.previous);
        started.add(result.conversation);
      }
      return result;
    } catch (error) {
      if (!asked) giveBack();
      throw error;
    }
  };
  /** Edit (D17): what may only go down goes down; a repo's takes connectors. */
  const manageUpdate = async (
    project: string,
    target: ManageTarget,
    input: SessionInputs["conductors.update"],
  ): Promise<SessionResults["conductors.update"]> => {
    if (target.kind !== "conductor")
      refuse(
        "A session a conductor started takes only conductors_stop: edit its conductor instead.",
      );
    const { lead } = target;
    if (input.model !== undefined) {
      await codexModels();
      await knowModel(input.model);
    }
    const permission = lead.permission ?? (await store.last()).permission;
    const plan = planConductorUpdate(lead, input, permission, (model) => {
      const entry = allModels().find(
        (known) => known.id === model && !known.legacy,
      );
      return entry && canConduct(entry.agent) && isHarnessEnabled(entry.agent)
        ? entry.agent
        : null;
    });
    const save = plan.save;
    if (!save) return updateResult(plan, input);
    return exclusive(project, lead, async () => {
      const giveBack = manageCap.take(project, lead.id, lead.name);
      try {
        // NOTE: A project's conductor saves its connector overlay only, as
        // the page's Connectors dialog sends it (`parseRepoOverlay`).
        await leadsMain.savePersonal(
          project,
          save.kind === "overlay"
            ? (save.input as TeamLead)
            : parseTeamLead(save.input, "personal"),
        );
      } catch (error) {
        giveBack();
        if (error instanceof ControlInputError) throw error;
        refuse(error instanceof Error ? error.message : String(error));
      }
      return updateResult(plan, input);
    });
  };
  manage = async (project, native, call) => {
    const assistant = await assistantOfCaller(project, native);
    if (call.action.startsWith("routines."))
      try {
        return await routineToolCall(project, call as RoutineCall);
      } catch (error) {
        refuse(error instanceof Error ? error.message : String(error));
      }
    return manageConductor(project, assistant, call as ConductorManageCall);
  };
  const manageConductor = async (
    project: string,
    assistant: TeamLead,
    call: ConductorManageCall,
  ) => {
    const to =
      call.action === "conductors.update" ? call.input.id : call.input.to;
    const target = await manageTargetOf(project, assistant, to);
    switch (call.action) {
      case "conductors.stop":
        return manageStop(project, target, call.input);
      case "conductors.reset":
        return manageReset(project, target, call.input);
      case "conductors.update":
        return manageUpdate(project, target, call.input);
    }
  };
  // Launches saved before FE-128 go to their conductor while its
  // conversation is still bound, before a Reset could let it go.
  void conductors
    .adopt()
    .catch((error: unknown) =>
      console.error("Unable to place a conductor's old sessions", error),
    )
    // FE-133: the reports owed when the app last quit, and the sessions it
    // still watched, once the launches are placed.
    .then(() => conductors.restore())
    .catch((error: unknown) =>
      console.error("Unable to restore a conductor's owed reports", error),
    );

  // The conversations whose engine last answered `terminal`: when a tab
  // stops, the composer hears it may write again, without polling.
  const paused = new Map<string, { project: string; conversation: string }>();
  const noted = async (
    project: string,
    conversation: string,
    state: Promise<EngineState>,
  ): Promise<EngineState> => {
    const now = await state;
    const id = `${project}\0${conversation}`;
    if (now.state === "terminal") {
      paused.set(id, { project, conversation });
      if (paused.size > 64) paused.delete(paused.keys().next().value as string);
    } else paused.delete(id);
    return now;
  };
  bridge.onRunningChanged?.(() => {
    for (const [id, which] of [...paused]) {
      void engines.state(which.project, which.conversation).then((engine) => {
        if (engine.state === "terminal") return;
        paused.delete(id);
        tell({ type: "state", ...which, engine });
      });
    }
  });

  /**
   * Set `report` on each peer turn of the Assistant's own conversation that
   * a conductor's conversation sent (FE-244). Any other receiver, and any
   * other sender, leaves its turns as they are.
   */
  const tagReports = async (
    project: string,
    agent: ConversationAgent,
    conversation: string,
    turns: Turn[],
  ): Promise<void> => {
    const senders = turns.filter(
      (turn): turn is PeerTurn =>
        turn.role === "peer" && !turn.report && turn.sender !== null,
    );
    if (!senders.length) return;
    const own = await conductorOfThread(project, agent, conversation).catch(
      () => null,
    );
    if (
      !own ||
      !isAssistantLead(await teamLeadOf(project, own).catch(() => null))
    )
      return;
    const conductors = conductorConversationsIn(project);
    for (const turn of senders) {
      const head = turn.sender?.conversation ?? "";
      const from = conductors.find((entry) => entry.id === head);
      if (!from || from.conductor === own) continue;
      turn.report = reportOf(
        await conductorName(project, from.conductor, from.title),
        cardOfConversation(head, handoffs.now.newestOf(head)),
        turn.text,
      );
    }
  };

  /**
   * Native session `conversation` of `project` with every turn main holds:
   * one session of a thread, or a conversation in none.
   */
  const readSession = async (
    project: string,
    conversation: string,
  ): Promise<Conversation> => {
    // A worker of an orchestration run (FE-87) keeps its transcript under
    // its own worktree, not the project's folder.
    const folder =
      workerFolderOf(project, conversation) ??
      routineFolderOf(conversation) ??
      (await folderOf(project));
    const agent = await agentOf(folder, conversation);
    // A conversation started here whose first line the CLI has not
    // written yet: what its engine holds so far.
    const pending = engines.pending(project, conversation);
    if (pending && !agent)
      return {
        id: conversation,
        agent: pending.agent,
        cwd: folder,
        branch: null,
        turns: pending.turns,
        working: pending.working,
        card: null,
        settings: await store.of(conversation),
        truncated: false,
      };
    // BE-54: a conductor's id kept for its first send reads as empty.
    if (!agent && reservedConductor({ project, conversation }))
      return {
        id: conversation,
        agent: "claude",
        cwd: folder,
        branch: null,
        turns: [],
        working: false,
        card: null,
        settings: await store.of(conversation),
        truncated: false,
      };
    // NOTE: The settings first, the read last: a Claude read shares its
    // turns with the fold kept for the next one (`readConversation`), and
    // nothing may wait between the read and the answer going out, or a
    // read of new lines would change what this one answers.
    const settings = await store.of(conversation);
    let read = await readAny(folder, conversation);
    // A Claude turn no process holds is cut off. After a restart no engine
    // of ours holds it, and the cut `processEnded` records died with the
    // app (quit kills the CLI mid-turn, e.g. while AskUserQuestion waits):
    // the transcript still ends on a tool call and read as working, so the
    // chat spun with nothing to answer. A live or warm engine records its
    // own cut, hence `!pending`; a Claude in a terminal (its pid file)
    // reads as one there, not idle.
    if (agent === "claude" && read.working && !pending) {
      const now = await engines.state(project, conversation);
      if (
        now.state === "idle" &&
        (await markTurnCut(
          transcriptPath(agentHome(), folder, conversation),
          "claude",
        ))
      ) {
        read = await readAny(folder, conversation);
        // The rail and the tab read the session list, not this read: tell
        // them, as `processEnded` does, or they spin on.
        tell({ type: "moved", project, conversation });
      }
    }
    // FE-169/D2: a message from another Claude session names the Lanework
    // conversation that sent it, while its engine runs. Set on the turn
    // itself, so a fold's turn objects stay the same ones (`tagged`).
    for (const turn of read.turns) {
      // PD-06: Lanework's own channel names the sending thread outright.
      if (
        turn.role === "peer" &&
        !turn.sender &&
        turn.from.startsWith("lanework:")
      )
        turn.sender = { conversation: turn.from.slice(9), title: null };
      if (turn.role === "peer" && turn.pid !== null && !turn.sender) {
        const from = engines.byPid(turn.pid);
        if (from && from.project === project)
          turn.sender = {
            conversation: handoffs.now.headOf(from.conversation),
            title: null,
          };
      }
    }
    // FE-244: a conductor's message to the Assistant carries its report
    // line, set here from the sender's own name and card, never the text.
    if (read.turns.some((turn) => turn.role === "peer" && !turn.report))
      await tagReports(project, agent ?? "claude", conversation, read.turns);
    // OpenCode's running turn, newer than its database (FE-104); agy's,
    // whose log has its assistant turns only once they end (BE-25).
    if ((agent === "opencode" || agent === "antigravity") && pending?.working)
      return {
        ...read,
        turns: withLive(read.turns, pending.turns),
        working: true,
        settings,
      };
    return { ...read, settings };
  };

  // NOTE: The same tagged copy of the same turn object, read after read: a
  // Claude transcript's turns are its fold's own objects until a line
  // changes them, and `summaryOf` keeps its answer while they are the same.
  const tagged = new WeakMap<Turn, Turn>();
  const tag = (turn: Turn, session: TurnSession): Turn => {
    const known = tagged.get(turn);
    if (known?.session?.conversation === session.conversation) return known;
    const out = { ...turn, session } as Turn;
    tagged.set(turn, out);
    return out;
  };
  const markers = new WeakMap<object, HandoffTurn>();
  /** The `handoff` turn drawn before session `chain[at]` (at >= 1). */
  const markerOf = (chain: ChainSession[], at: number): HandoffTurn | null => {
    const session = chain[at];
    const link = session?.link;
    if (!session || !link) return null;
    const known = markers.get(link);
    if (known) return known;
    const side = (entry: ChainSession) => ({
      conversation: entry.conversation,
      agent: entry.agent,
      model: entry.model,
    });
    const marker: HandoffTurn = {
      role: "handoff",
      id: `handoff:${session.conversation}`,
      from: chain.slice(0, at).map(side),
      to: side(session),
      at: link.at,
      carried: link.carried,
      session: tagOf(session),
    };
    markers.set(link, marker);
    return marker;
  };

  /**
   * Conversation `conversation` of `project` with every turn main holds: what
   * `read` answers with `{ full: true }`, and what its window and pages are
   * cut from.
   *
   * For a thread: every session's turns in order, each tagged with its
   * session, a `handoff` turn before each later session; named by its head,
   * and its agent, working, settings and the rest its newest session's.
   */
  const readWhole = async (
    project: string,
    conversation: string,
  ): Promise<Conversation> => {
    const { chain } = await threadOf(project, conversation);
    const newest = chain.at(-1);
    const head = chain[0];
    if (!head || !newest) return readSession(project, conversation);
    const turns: Turn[] = [];
    let truncated = false;
    for (let at = 0; at < chain.length - 1; at++) {
      const session = chain[at] as ChainSession;
      if (at > 0) {
        const marker = markerOf(chain, at);
        if (marker) turns.push(marker);
      }
      // NOTE: A session whose transcript is gone (deleted, archived, or a
      // start that never wrote a line) leaves its marker only: the thread
      // still reads, without what it said.
      const read = await readSession(project, session.conversation).catch(
        () => null,
      );
      if (!read) continue;
      truncated ||= read.truncated;
      const sessionTag = tagOf(session);
      for (const turn of ownTurns(session.link, read.turns))
        turns.push(tag(turn, sessionTag));
    }
    const marker = markerOf(chain, chain.length - 1);
    if (marker) turns.push(marker);
    // NOTE: The newest session last, with nothing awaited after it, as
    // `readSession` reads its own transcript (see its NOTE).
    const last = await readSession(project, newest.conversation);
    const newestTag = tagOf(newest);
    for (const turn of ownTurns(newest.link, last.turns))
      turns.push(tag(turn, newestTag));
    return {
      ...last,
      id: head.conversation,
      turns,
      truncated: truncated || last.truncated,
    };
  };

  /** Every turn an image badge may name, a thread's every session's. */
  const imageTurns = async (project: string, conversation: string) =>
    (await readWhole(project, conversation)).turns;

  // NOTE: The newest turns only, unless asked for all (`windowStart`): the
  // answer is structured-cloned into the page on every read, after every
  // turn, and a long conversation's turns are megabytes. The rest comes a
  // page at a time (`readBefore`), from the same fold.
  handle(
    conversationChannels.read,
    devUrl,
    async (args): Promise<Conversation> => {
      await ready;
      if (args.length !== 2 && args.length !== 3)
        throw new Error("A project and a conversation are required");
      const full = readOptions(args[2]).full;
      // A thread's id is its head's, and so is its counter.
      const { project, conversation } = await headOf(args);
      // Who started it, and whether that conductor keeps the user out now
      // (`managerOf`, the rule the rail rows carry too): the page knows a
      // managed session from its first read, before the rail lists it.
      // Asked before the read: nothing may be awaited after `seq`.
      const launchedBy = launcherOfConversation(conversation);
      const managed = (await managerOf(launchedBy)) !== null;
      const read = await readWhole(project, conversation);
      // NOTE: Taken once read, with nothing awaited after: every event up to
      // it went out before this answer (one pipe, in order), so a page drops
      // a replayed one at or below it that the read already holds.
      const seq = stream.seq(project, conversation);
      if (full) return { ...read, earlier: 0, seq, launchedBy, managed };
      const start = windowStart(read.turns);
      return start > 0
        ? {
            ...read,
            turns: read.turns.slice(start),
            earlier: start,
            summary: summaryOf(conversation, read.turns, start),
            seq,
            launchedBy,
            managed,
          }
        : { ...read, earlier: 0, seq, launchedBy, managed };
    },
  );

  // A page that shows a conversation takes its events in full; every other
  // window hears its status only (`createConversationStream`).
  handle(
    conversationChannels.subscribe,
    devUrl,
    async (args, sender): Promise<ConversationReplay> => {
      if (args.length !== 3)
        throw new Error("A project, a conversation and a seq are required");
      const after = afterOf(args[2]);
      // A thread's events are all its head's (`tell`).
      const { project, conversation } = await headOf(args);
      return stream.subscribe(sender, project, conversation, after);
    },
  );

  handle(
    conversationChannels.unsubscribe,
    devUrl,
    async (args, sender): Promise<void> => {
      if (args.length !== 2)
        throw new Error("A project and a conversation are required");
      const { project, conversation } = await headOf(args);
      stream.unsubscribe(sender, project, conversation);
    },
  );

  handle(
    conversationChannels.replay,
    devUrl,
    async (args): Promise<ConversationReplay> => {
      if (args.length !== 3)
        throw new Error("A project, a conversation and a seq are required");
      const after = afterOf(args[2]);
      const { project, conversation } = await headOf(args);
      return stream.replay(project, conversation, after);
    },
  );

  handle(
    conversationChannels.readBefore,
    devUrl,
    async (args): Promise<ConversationPage> => {
      await ready;
      if (args.length !== 3 && args.length !== 4)
        throw new Error("A project, a conversation and a turn are required");
      const { project, conversation } = conversationOf(args);
      const before = turnRef(args[2]);
      const limit = pageLimit(args[3]);
      const { turns } = await readWhole(project, conversation);
      // From the end: the turn asked from is the oldest the page holds,
      // nearer the end than the start.
      let end = turns.length - 1;
      while (end >= 0 && turns[end]?.id !== before) end--;
      if (end < 0)
        throw new Error(
          "That part of the conversation changed. Read it again.",
        );
      const start = windowStart(turns, end, limit);
      return { turns: turns.slice(start, end), earlier: start };
    },
  );

  // A summary for a panel that looks through the whole conversation for some
  // tool calls (the web pages it read): only those go out, not the turns.
  handle(
    conversationChannels.readToolCalls,
    devUrl,
    async (args): Promise<AssistantTurn[]> => {
      await ready;
      if (args.length !== 3)
        throw new Error("A project, a conversation and tools are required");
      const { project, conversation } = conversationOf(args);
      const tools = toolNames(args[2]);
      const { turns } = await readWhole(project, conversation);
      const out: AssistantTurn[] = [];
      for (const turn of turns) {
        if (turn.role !== "assistant") continue;
        const calls = turn.blocks.flatMap((block) =>
          block.type === "tools"
            ? block.calls.filter((call) => tools.has(call.tool))
            : [],
        );
        if (calls.length)
          out.push({ ...turn, blocks: [{ type: "tools", calls }] });
      }
      return out;
    },
  );

  // Small facts of the whole conversation, for a panel that wants only them
  // (the web pages it read): from the fold `read` keeps, and kept with it.
  // NOTE: Never the turns over IPC, and for a Claude or Codex transcript
  // never a read of the file either when nothing was written since.
  handle(
    conversationChannels.summary,
    devUrl,
    async (args): Promise<ConversationFacts> => {
      await ready;
      if (args.length !== 2)
        throw new Error("A project and a conversation are required");
      const { project, conversation } = conversationOf(args);
      return withSenders(project, await factsFor(project, conversation));
    },
  );

  /** A conversation's facts (`summary`): read as `read` reads it. */
  async function factsFor(
    project: string,
    conversation: string,
  ): Promise<ConversationFacts> {
    // NOTE: A thread's facts are every session's: read stitched, without
    // the per-transcript fold a lone conversation keeps its answer in.
    const { chain } = await threadOf(project, conversation);
    if (chain.length) {
      const turns = (await readWhole(project, conversation)).turns;
      // FE-170: each session's own turns, as `thread.read` numbers them.
      const counts = new Map<string, number>();
      const firsts = new Map<string, string>();
      for (const entry of indexTurns(turns, chain.at(-1)?.conversation ?? ""))
        if (entry) {
          counts.set(entry.session, entry.index + 1);
          if (entry.index === 0) firsts.set(entry.session, entry.turn.id);
        }
      return {
        ...factsOf(turns),
        thread: chain.map((entry) => ({
          conversation: entry.conversation,
          agent: entry.agent,
          model: entry.model,
          turns: counts.get(entry.conversation) ?? 0,
          forkOf: entry.link?.forked?.from ?? null,
          firstTurn: firsts.get(entry.conversation) ?? null,
        })),
      };
    }
    const folder =
      workerFolderOf(project, conversation) ??
      routineFolderOf(conversation) ??
      (await folderOf(project));
    const agent = await agentOf(folder, conversation);
    const pending = engines.pending(project, conversation);
    if (pending && !agent) return factsOf(pending.turns);
    switch (agent) {
      case "opencode": {
        // No file to fold: the database is read, as `read` does.
        const read = await readOpenCodeConversation(
          opencodeData(),
          folder,
          conversation,
        );
        return factsOf(
          pending?.working ? withLive(read.turns, pending.turns) : read.turns,
        );
      }
      case "antigravity": {
        // Lanework's own log, as `read` does (BE-25).
        const read = await readAntigravityConversation(folder, conversation);
        return factsOf(
          pending?.working ? withLive(read.turns, pending.turns) : read.turns,
        );
      }
      case "codex":
        return codexFacts(agentHome(), folder, conversation);
      default:
        return claudeFacts(agentHome(), folder, conversation);
    }
  }

  /**
   * `facts` with each other session that is one of the app's conversations
   * named (FE-169/D2): a copy, never the fold's cached answer.
   */
  function withSenders(
    project: string,
    facts: ConversationFacts,
  ): ConversationFacts {
    if (!facts.contacts?.peers.length) return facts;
    return {
      ...facts,
      contacts: {
        ...facts.contacts,
        peers: facts.contacts.peers.map((peer) => {
          const from = peer.pid === null ? null : engines.byPid(peer.pid);
          return from && from.project === project
            ? {
                ...peer,
                sender: {
                  conversation: handoffs.now.headOf(from.conversation),
                },
              }
            : peer;
        }),
      },
    };
  }

  handle(
    conversationChannels.toolOutput,
    devUrl,
    async (args): Promise<ToolOutput> => {
      await ready;
      if (args.length !== 3)
        throw new Error("A project, a conversation and a call are required");
      const { project, conversation } = conversationOf(args);
      const call = turnRef(args[2]);
      const folder =
        workerFolderOf(project, conversation) ??
        routineFolderOf(conversation) ??
        (await folderOf(project));
      // NOTE: In a thread the call is one session's: the newest first (the
      // likeliest), then back. Each is asked of its own transcript.
      const { chain } = await threadOf(project, conversation);
      const candidates = chain.length
        ? chain.map((entry) => entry.conversation).reverse()
        : [conversation];
      for (const session of candidates) {
        // Only a Claude transcript says where a long result lies (`outputCut`).
        if ((await agentOf(folder, session)) !== "claude") continue;
        if (candidates.length === 1)
          return readToolOutput(agentHome(), folder, session, call);
        const found = await readToolOutput(
          agentHome(),
          folder,
          session,
          call,
        ).catch(() => null);
        if (found) return found;
      }
      throw new Error("That tool result is not in the transcript.");
    },
  );

  // The rail's dot (FE-95/D4): only the id of the latest proposal that
  // waits on the user, never the conversation. NOTE: Reads what `read`
  // answers (a pending start's turns, OpenCode's live ones), but a Claude
  // transcript from the fold `read` keeps too, and a Codex rollout from its
  // own fold: the rail asks after every turn of every conductor.
  handle(
    conversationChannels.latestProposal,
    devUrl,
    async (args): Promise<string | null> => {
      await ready;
      if (args.length !== 2 && args.length !== 3)
        throw new Error("A project and a conversation are required");
      const { project, conversation } = conversationOf(args);
      const leads = proposalLeads(args[2]);
      // NOTE: A thread's proposals may be planned in one session and run in
      // the next: read stitched (no per-transcript fold for it).
      if ((await threadOf(project, conversation)).chain.length)
        return latestReadyProposal(
          (await readWhole(project, conversation)).turns,
          leads,
        );
      const folder =
        workerFolderOf(project, conversation) ??
        routineFolderOf(conversation) ??
        (await folderOf(project));
      const agent = await agentOf(folder, conversation);
      const pending = engines.pending(project, conversation);
      // BE-57: no transcript yet (a new chat, a reserved conductor): no
      // proposal waits, rather than the fold's "no transcript" error.
      if (!agent)
        return pending ? latestReadyProposal(pending.turns, leads) : null;
      switch (agent) {
        case "opencode": {
          const read = await readOpenCodeConversation(
            opencodeData(),
            folder,
            conversation,
          );
          return latestReadyProposal(
            pending?.working ? withLive(read.turns, pending.turns) : read.turns,
            leads,
          );
        }
        case "antigravity": {
          const read = await readAntigravityConversation(folder, conversation);
          return latestReadyProposal(
            pending?.working ? withLive(read.turns, pending.turns) : read.turns,
            leads,
          );
        }
        case "codex":
          return latestCodexProposal(agentHome(), folder, conversation, leads);
        default:
          return latestClaudeProposal(agentHome(), folder, conversation, leads);
      }
    },
  );

  handle(
    conversationChannels.start,
    devUrl,
    async (args): Promise<{ conversation: string; engine: EngineState }> => {
      // A model Codex or OpenCode listed since the last read is known now.
      await codexModels();
      if (args.length !== 1) throw new Error("A request is required");
      await knowModel(
        (args[0] as { settings?: { model?: unknown } } | null)?.settings?.model,
      );
      // NOTE: The id is main's own, never the page's, so a new one cannot
      // name a conversation that already exists.
      const conversation = randomUUID();
      const raw = (args[0] ?? {}) as {
        conductor?: unknown;
        card?: unknown;
        instance?: unknown;
      };
      const request = sendRequest({ ...raw, conversation });
      // FE-197: the harness instance it runs on; left out, its harness's
      // last picked. One of another harness's is ignored the same way.
      // Null: the harness's default account, as a conductor that keeps none.
      if (
        raw.instance !== undefined &&
        raw.instance !== null &&
        !isInstanceId(raw.instance)
      )
        throw new Error("Unknown harness instance");
      // FE-175: marked before it starts, so its first board call is known.
      if (raw.card !== undefined) {
        if (!isCardRef(raw.card)) throw new Error("Unknown card");
        markCardRun(request.project, conversation);
      }
      // The conductor whose own conversation this starts (FE-95).
      const conductor = raw.conductor ?? null;
      if (
        conductor !== null &&
        (typeof conductor !== "string" || !LEAD_REF_PATTERN.test(conductor))
      )
        throw new Error("A valid conductor is required");
      if (!request.text.trim() && request.attachments.length === 0)
        throw new Error("Write something first.");
      // FE-197: a conductor's own conversation starts on the account it
      // keeps, unless the page named one.
      const kept =
        raw.instance === undefined && typeof conductor === "string"
          ? ((await teamLeadOf(request.project, conductor).catch(() => null))
              ?.instance ?? null)
          : null;
      // Checked just above: a lead ref, or none.
      return startNew(
        request,
        conductor as string | null,
        undefined,
        raw.instance === null
          ? defaultAccountOf(agentOfModel(request.settings.model))
          : ((raw.instance as string | undefined) ?? kept),
      );
    },
  );

  /** A harness's default account; null for OpenCode, which has none. */
  const defaultAccountOf = (agent: ConversationAgent): string | null =>
    agent === "opencode" ? null : defaultInstanceId(agent);

  /**
   * Start the NEW conversation `request.conversation` names (an id main
   * just made) with `request` as its first message: the page's start, a
   * handoff's, and a `switchAgent`'s new session.
   *
   * @param conductor Makes it that conductor's own conversation (FE-95).
   * @param named Told the native id as soon as the CLI named it, before
   *   anything else is awaited: a session joining a thread is placed in it
   *   before its next events go out.
   * @param own The conductor its first process starts as (FE-225): it is
   *   bound only after that process started. A thread's new session runs
   *   for the thread's conductor without being bound itself.
   */
  async function startNew(
    request: SendRequest,
    conductor: string | null,
    named?: (conversation: string) => void,
    instance: string | null = null,
    own: string | null = conductor,
  ): Promise<{ conversation: string; engine: EngineState }> {
    // FE-202: no new session on a disabled harness; its past ones still
    // read and continue.
    assertHarnessEnabled(agentOfModel(request.settings.model));
    const [folder, out] = await Promise.all([
      folderOf(request.project),
      outgoingOf(request),
    ]);
    if (own) out.conductor = own;
    // The model picks the CLI: Codex and OpenCode name their conversation
    // themselves.
    const agent = agentOfModel(request.settings.model);
    const started =
      agent !== "claude"
        ? await engines.startNamed(
            agent,
            request.project,
            folder,
            out,
            null,
            instance,
          )
        : {
            conversation: request.conversation,
            engine: await engines.start(
              request.project,
              request.conversation,
              folder,
              out,
              instance,
            ),
          };
    named?.(started.conversation);
    // FE-112: listed without a Pull, once its first prompt is read in.
    await registerStarted(
      request.project,
      agent,
      started.conversation,
      folder,
    ).catch(() => undefined);
    if (conductor) {
      await bindConductorConversation(
        request.project,
        agent,
        started.conversation,
        conductor,
      );
      // Its first state events came before it was bound.
      sawConductor(request.project, started.conversation, conductor);
    }
    return started;
  }

  /**
   * The fork a switch of a thread to `target` starts from (BE-05), or null
   * for a fresh session: the target CLI's newest earlier session of the
   * thread, read whole (not truncated) and small enough with the turns
   * since (D3), Claude or Codex only (D2: OpenCode cannot fork by id). Its
   * block carries only the turns after that session.
   */
  async function forkPlan(
    project: string,
    source: Awaited<ReturnType<typeof handoffSource>>,
    from: string,
    target: ConversationAgent,
    text: string,
    budget: number,
    head: string,
  ): Promise<{
    prior: string;
    built: ReturnType<typeof buildHandoff>;
    forked: NonNullable<ConversationHandoff["forked"]>;
  } | null> {
    // FE-168/D2: an older CLI than Lanework's floor gets a fresh session;
    // so do OpenCode and agy, which Lanework cannot fork (BE-25).
    if (
      target === "opencode" ||
      target === "antigravity" ||
      belowMinimumNow(target)
    )
      return null;
    const chain = source.thread.chain;
    let at = -1;
    for (let index = chain.length - 1; index >= 0; index--) {
      const entry = chain[index];
      if (entry && entry.conversation !== from && entry.agent === target) {
        at = index;
        break;
      }
    }
    const prior = chain[at];
    if (!prior) return null;
    // Its transcript as the fork copies it: every line, its own copy of an
    // earlier session included.
    const raw = await readSession(project, prior.conversation).catch(
      () => null,
    );
    if (!raw || raw.truncated) return null;
    const after = new Set(
      chain.slice(at + 1).map((entry) => entry.conversation),
    );
    const turns = source.turns.filter(
      (turn) =>
        turn.role !== "handoff" &&
        after.has(turn.session?.conversation ?? from),
    );
    const built = buildHandoff(
      {
        agent: source.from,
        conversation: from,
        model: source.model,
        turns,
        truncated: false,
        sessions: source.sessions,
        thread: head,
        resumed: prior.conversation,
      },
      text,
      budget,
    );
    if (
      contextOf(raw.turns) + Math.ceil(built.carried.bytes / 4) >
      FORK_CONTEXT_MAX
    )
      return null;
    return {
      prior: prior.conversation,
      built,
      forked: {
        from: prior.conversation,
        lastTurn: raw.turns.at(-1)?.id ?? null,
        turns: raw.turns.length,
      },
    };
  }

  /**
   * Start a switch's new session as a fork of `prior` (BE-05): Claude's by
   * copying its transcript to a new id main picks (`forkConversation`),
   * Codex's by `thread/fork`. `join` places it in the thread before its
   * first events go out.
   *
   * @throws When the CLI cannot fork it; the caller starts a fresh one.
   */
  async function startFork(
    request: SendRequest,
    prior: string,
    folder: string,
    join: (native: string) => void,
    own: string | null,
  ): Promise<{ conversation: string; engine: EngineState; forked: true }> {
    const agent = agentOfModel(request.settings.model);
    // FE-202: a fork is a new session too.
    assertHarnessEnabled(agent);
    let started: { conversation: string; engine: EngineState };
    if (agent === "claude") {
      const fork = await forkConversation(agentHome(), folder, prior, {
        title: false,
      });
      join(fork);
      // FE-197: a fork runs on the instance its parent runs on.
      assignConversation("claude", fork, conversationInstance("claude", prior));
      const out = await outgoingOf({ ...request, conversation: fork });
      if (own) out.conductor = own;
      started = {
        conversation: fork,
        engine: await engines.send(request.project, fork, folder, out, agent),
      };
    } else if (agent === "codex") {
      const out = await outgoingOf(request);
      if (own) out.conductor = own;
      started = await engines.startNamed(
        agent,
        request.project,
        folder,
        out,
        prior,
      );
      join(started.conversation);
    } else throw new Error("OpenCode cannot fork a session.");
    await registerAgentSession(
      request.project,
      agent,
      started.conversation,
      folder,
    ).catch(() => undefined);
    return { ...started, forked: true };
  }

  /**
   * What a handoff of `id` carries: its thread's turns (a lone
   * conversation's own), and who wrote its newest session.
   *
   * @throws When the conversation is not in this project.
   */
  async function handoffSource(project: string, id: string) {
    const [folder, thread] = await Promise.all([
      folderOf(project),
      threadOf(project, id),
    ]);
    const newest = thread.newest;
    const pending = engines.pending(project, newest);
    const written = await agentOf(folder, newest);
    const from = written ?? pending?.agent;
    if (!from) throw new Error("That conversation is not in this project.");
    const before = await store.of(newest);
    const model = engines.settingsOf(newest)?.model ?? before?.model ?? null;
    // What `read` answers: a pending start's turns, OpenCode's live ones,
    // and for a thread every session's, stitched.
    let turns: Turn[];
    let truncated = false;
    if (thread.chain.length) {
      const read = await readWhole(project, id);
      turns = read.turns;
      truncated = read.truncated;
    } else if (pending && !written) turns = pending.turns;
    else {
      const read = await readAny(folder, newest);
      turns =
        (from === "opencode" || from === "antigravity") && pending?.working
          ? withLive(read.turns, pending.turns)
          : read.turns;
      truncated = read.truncated;
    }
    // The newest session's model as it runs now, the others' as handed to.
    const sessions = thread.chain.map((entry) => ({
      conversation: entry.conversation,
      agent: entry.agent,
      model:
        entry.conversation === newest ? (model ?? entry.model) : entry.model,
    }));
    return { folder, thread, from, before, model, turns, truncated, sessions };
  }

  /**
   * The settings a handoff's new session runs with, checked.
   *
   * @param before The newest session's last settings, for its permission.
   * @throws When they are not valid settings.
   */
  async function handoffSettings(
    raw: Record<string, unknown>,
    before: ComposerSettings | null,
  ): Promise<ComposerSettings> {
    if (raw.fast !== undefined && typeof raw.fast !== "boolean")
      throw new Error("Unknown settings");
    const settings = checkSettings({
      model: raw.model,
      effort: raw.effort,
      fast: raw.fast ?? false,
      permission:
        raw.permission ?? before?.permission ?? (await store.last()).permission,
    });
    if (!settings) throw new Error("Unknown settings");
    return settings;
  }

  // Handoff: continue a conversation in a new one on another agent, its
  // first message the source's context block and the person's text.
  // NOTE: Still a NEW conversation of its own, as before `switchAgent`: its
  // link is no thread's (`thread` unset), so both keep their own rows. Of
  // a thread, it carries the whole thread and links from its newest session.
  handle(
    conversationChannels.handoff,
    devUrl,
    async (args): Promise<string> => {
      await ready;
      // A model Codex or OpenCode listed since the last read is known now.
      await codexModels();
      if (args.length !== 1) throw new Error("A request is required");
      const raw = (args[0] ?? {}) as Record<string, unknown>;
      const { project, conversation } = conversationOf([
        raw.project,
        raw.conversation,
      ]);
      await knowModel(raw.model);
      // A worker's transcript is in its own worktree, and its lead talks
      // to it (FE-87): a new conversation in the project's folder is not
      // its continuation.
      if (workerFolderOf(project, conversation))
        throw new Error(
          "This conversation is a worker of an orchestration run. Hand off its lead instead.",
        );
      const target = raw.agent;
      if (
        target !== "claude" &&
        target !== "codex" &&
        target !== "opencode" &&
        target !== "antigravity"
      )
        throw new Error("A valid agent is required");
      const text = raw.text;
      if (typeof text !== "string" || !text.trim())
        throw new Error("Write something first.");
      if (raw.fast !== undefined && typeof raw.fast !== "boolean")
        throw new Error("Unknown settings");
      // Continued elsewhere on the user's say: their call to make only in a
      // session they may work in.
      await userNewestOf(project, conversation);
      const source = await handoffSource(project, conversation);
      const settings = await handoffSettings(raw, source.before);
      if (agentOfModel(settings.model) !== target)
        throw new Error(
          `Pick ${target === "opencode" || target === "antigravity" ? "an" : "a"} ${AGENT_LABELS[target]} model to hand off to.`,
        );
      const from = source.thread.newest;
      // The person's own message and attachments, checked as a send's are
      // before anything is built on them.
      const { attachments } = sendRequest({
        project,
        conversation: from,
        text,
        attachments: raw.attachments ?? [],
        settings,
      });
      const built = buildHandoff(
        {
          agent: source.from,
          conversation: from,
          model: source.model,
          turns: source.turns,
          truncated: source.truncated,
          ...(source.sessions.length
            ? { sessions: source.sessions, thread: source.thread.head }
            : {}),
        },
        text,
        handoffBudget({ text, attachments }),
      );
      const request = sendRequest({
        project,
        conversation: randomUUID(),
        text: built.text,
        attachments,
        settings,
      });
      const started = await startNew(request, null);
      // Continued on another agent: the old conversation's continue after
      // its limit resets would run a second agent on the same work.
      limits.sent(project, from);
      await handoffs.record({
        project,
        from: { conversation: from, agent: source.from, model: source.model },
        to: {
          conversation: started.conversation,
          agent: target,
          model: settings.model,
        },
        at: new Date().toISOString(),
        carried: built.carried,
        limit: limitOver(limits.state().limits, source.from, source.model),
      });
      // Titled by the person's message, not the context block before it.
      const title = handoffTitle(text);
      if (title)
        await nameConversation(target, started.conversation, title).catch(
          () => undefined,
        );
      return started.conversation;
    },
  );

  // Switch agent: continue a thread on another agent IN PLACE. A new
  // native session starts with the whole thread's context block and the
  // person's text, and joins the thread as its newest session; the page
  // stays on the thread's id (its head's), which this answers.
  handle(
    conversationChannels.switchAgent,
    devUrl,
    async (args): Promise<string> => {
      await ready;
      // A model Codex or OpenCode listed since the last read is known now.
      await codexModels();
      if (args.length !== 3)
        throw new Error("A project, a conversation and a request are required");
      const { project, conversation } = conversationOf(args);
      const value = args[2];
      if (!value || typeof value !== "object" || Array.isArray(value))
        throw new Error("A request is required");
      const raw = value as Partial<Record<keyof SwitchAgentRequest, unknown>>;
      await knowModel(raw.model);
      // A worker's transcript is in its own worktree, and its lead talks to
      // it (FE-87): never a thread of the project's folder.
      if (workerFolderOf(project, conversation))
        throw new Error(
          "This conversation is a worker of an orchestration run. Switch its lead instead.",
        );
      const text = raw.text;
      if (typeof text !== "string" || !text.trim())
        throw new Error("Write something first.");
      const thread = await threadOf(project, conversation);
      await assertUserMayAct(thread);
      const head = thread.head;
      // NOTE: One switch per thread at a time: two at once would both
      // start from the same newest session and fork the chain.
      if (switching.has(head))
        throw new Error("This conversation is already switching agents.");
      switching.add(head);
      /** The sessions placed in the thread before their link was written. */
      const joined: string[] = [];
      let done = false;
      try {
        const source = await handoffSource(project, conversation);
        const from = source.thread.newest;
        // NOTE: Not while its newest session runs a turn (or a terminal
        // runs it): the new agent would work beside it on the same files.
        const now = await engines.state(project, from);
        if (
          now.state === "running" ||
          now.state === "starting" ||
          now.state === "terminal" ||
          engines.pending(project, from)?.working
        )
          throw new Error("Stop the running turn first, then switch agents.");
        const settings = await handoffSettings(raw, source.before);
        const target = agentOfModel(settings.model);
        const { attachments } = sendRequest({
          project,
          conversation: from,
          text,
          attachments: raw.attachments ?? [],
          settings,
        });
        const sessions = source.sessions.length
          ? source.sessions
          : [{ conversation: from, agent: source.from, model: source.model }];
        const budget = handoffBudget({ text, attachments });
        // BE-05: back to a CLI the thread already ran on, its newest
        // session there is forked (its history whole) and told only what
        // came since; else a fresh session gets the block (BE-04 delta).
        const fork = await forkPlan(
          project,
          source,
          from,
          target,
          text,
          budget,
          head,
        );
        /** A fresh session's block: the delta, or the whole thread. */
        const freshBlock = () => {
          const delta = deltaOf(source.thread.chain, source.turns, from);
          return buildHandoff(
            {
              agent: source.from,
              conversation: from,
              model: source.model,
              turns: delta?.turns ?? source.turns,
              truncated: source.truncated,
              sessions,
              thread: head,
              ...(delta ? { earlier: delta.earlier } : {}),
            },
            text,
            budget,
          );
        };
        const join = (native: string) => {
          joined.push(native);
          joining.set(native, {
            head,
            session: {
              conversation: native,
              agent: target,
              model: settings.model,
            },
            rail: [
              ...sessions.map(({ conversation, agent }) => ({
                conversation,
                agent,
              })),
              { conversation: native, agent: target },
            ],
          });
        };
        const requestOf = (block: string) =>
          sendRequest({
            project,
            conversation: randomUUID(),
            text: block,
            attachments,
            settings,
          });
        // FE-225: the thread's conductor, for the new session's first
        // process: its link to the thread is written only after it started.
        const own = await conductorOfThread(project, source.from, from).catch(
          () => null,
        );
        const forkedStart = fork
          ? await startFork(
              requestOf(fork.built.text),
              fork.prior,
              source.folder,
              join,
              own,
            ).catch(() => null)
          : null;
        // NOTE: A fork that could not start gets the fresh block, never the
        // fork's: that one assumes the earlier session's history is held.
        const built = forkedStart && fork ? fork.built : freshBlock();
        const started =
          forkedStart ??
          (await (async () => {
            const request = requestOf(built.text);
            // Claude's id is main's own: its very first event is the
            // thread's. Codex and OpenCode name theirs, placed as soon as
            // they do.
            if (target === "claude") join(request.conversation);
            return startNew(
              request,
              null,
              (native) => {
                if (!joined.includes(native)) join(native);
              },
              null,
              own,
            );
          })());
        const forked = forkedStart && fork ? fork.forked : null;
        await handoffs.record({
          project,
          from: { conversation: from, agent: source.from, model: source.model },
          to: {
            conversation: started.conversation,
            agent: target,
            model: settings.model,
          },
          at: new Date().toISOString(),
          carried: built.carried,
          limit: limitOver(limits.state().limits, source.from, source.model),
          thread: true,
          ...(forked ? { forked } : {}),
        });
        done = true;
        // The settings follow the newest session: a Codex or OpenCode
        // engine remembers none before it is named.
        await store.remember(started.conversation, settings);
        // Continued on another agent: the old session's continue after its
        // limit resets would run a second agent on the same work.
        limits.sent(project, from);
        // NOTE: Nothing addresses the old session any more (every call on
        // the thread goes to its newest), so its idle engine is let go of
        // now rather than at the idle limit. Its state is no longer the
        // thread's (`threadEvent`).
        void engines.close(project, from).catch(() => undefined);
        awaiting.clear(project, from);
        return head;
      } finally {
        switching.delete(head);
        for (const native of joined) joining.delete(native);
        if (!done) {
          // The old newest session's state went unheard while it switched.
          void engines
            .state(project, thread.newest)
            .then((engine) =>
              tell({
                type: "state",
                project,
                conversation: thread.newest,
                engine,
              }),
            )
            .catch(() => undefined);
        } else threadsChanged(project);
      }
    },
  );

  handle(
    conversationChannels.handoffLinks,
    devUrl,
    async (args): Promise<ConversationHandoffLinks> => {
      if (args.length !== 2)
        throw new Error("A project and a conversation are required");
      const { project, conversation } = conversationOf(args);
      const { chain } = await threadOf(project, conversation);
      if (!chain.length) return handoffs.links(project, conversation);
      // NOTE: A thread's links to and from other conversations: into its
      // head, and out of any of its sessions. Its own (in-place) links are
      // its `handoff` turns, not these.
      const all = await Promise.all(
        chain.map((entry) => handoffs.links(project, entry.conversation)),
      );
      return {
        from: all[0]?.from?.thread ? null : (all[0]?.from ?? null),
        to: all.flatMap((links) => links.to.filter((link) => !link.thread)),
      };
    },
  );

  /**
   * Send a checked request to an existing conversation: the page's send, and
   * the continue after a usage limit (`usage-limits.ts`).
   */
  async function sendTo(request: SendRequest): Promise<EngineState> {
    // A worker is the lead's to talk to; a send from here would start a
    // second engine on its conversation in the project's folder (FE-87).
    if (workerFolderOf(request.project, request.conversation))
      throw new Error(
        "This conversation is a worker of an orchestration run. Message it through its lead.",
      );
    // FE-172: a routine run in a worktree goes on there, where its
    // transcript and its changes are, while the worktree is kept.
    const tree = routineFolderOf(request.conversation);
    if (tree && !(await stat(tree).catch(() => null))?.isDirectory())
      throw new Error(
        "The worktree this routine run worked in is gone (it changed nothing, or was removed). Start a new conversation instead.",
      );
    const folder = tree ?? (await folderOf(request.project));
    // NOTE: Only a conversation this folder has: its transcript is where
    // the CLI keeps this folder's, under the id it was asked for.
    const agent =
      (await agentOf(folder, request.conversation)) ??
      engines.pending(request.project, request.conversation)?.agent;
    if (!agent) {
      // BE-54: a conductor's id kept with no transcript yet (a phone's
      // `assistant.start`) starts fresh under that id on its first send.
      const reserved = tree ? null : reservedConductor(request);
      if (!reserved)
        throw new Error("That conversation is not in this project.");
      return startReserved(request, reserved);
    }
    // A conversation stays on the CLI that wrote it.
    if (agentOfModel(request.settings.model) !== agent)
      throw new Error(
        `Pick ${agent === "opencode" || agent === "antigravity" ? "an" : "a"} ${AGENT_LABELS[agent]} model for this conversation.`,
      );
    // FE-112: one Lanework resumes is one it lists. A row the store has is
    // left as it is.
    void registerAgentSession(
      request.project,
      agent,
      request.conversation,
      folder,
    ).catch(() => undefined);
    return noted(
      request.project,
      request.conversation,
      engines.send(
        request.project,
        request.conversation,
        folder,
        await outgoingOf(request),
        agent,
      ),
    );
  }

  /**
   * The conductor whose kept Claude id `request.conversation` is (BE-54):
   * on the rail, bound to it, with no transcript and no engine yet; null
   * for any other conversation.
   */
  const reservedConductor = (request: {
    project: string;
    conversation: string;
  }): string | null =>
    conductorConversationsIn(request.project).find(
      (row) => row.id === request.conversation && row.agent === "claude",
    )?.conductor ?? null;

  /** Reserved ids starting their first process, so a second send waits. */
  const reservedStarting = new Map<string, Promise<unknown>>();

  /**
   * The first send to a reserved id (`reservedConductor`): started as the
   * page's start does, under that id, for `conductor` on the account it
   * keeps. A send that comes while it starts goes after it, to its engine.
   */
  async function startReserved(
    request: SendRequest,
    conductor: string,
  ): Promise<EngineState> {
    const key = `${request.project}\0${request.conversation}`;
    const running = reservedStarting.get(key);
    if (running) {
      await running.catch(() => undefined);
      return sendTo(request);
    }
    if (agentOfModel(request.settings.model) !== "claude")
      throw new Error("Pick a Claude model for this conversation.");
    const work = (async () => {
      const lead = await teamLeadOf(request.project, conductor).catch(
        () => null,
      );
      return startNew(request, conductor, undefined, lead?.instance ?? null);
    })();
    reservedStarting.set(key, work);
    try {
      const { engine } = await work;
      return noted(
        request.project,
        request.conversation,
        Promise.resolve(engine),
      );
    } finally {
      reservedStarting.delete(key);
    }
  }

  /**
   * The user's send: the page's, and a phone's (`remoteBridge`). The engine
   * key is the project's slug.
   *
   * NOTE: A thread's turn goes to its newest session, the one whose agent
   * the composer shows (`read` answers its agent and settings). The person
   * wrote first, so a continue waiting on a usage limit is not needed any
   * more.
   */
  async function sendAsUser(asked: SendRequest): Promise<EngineState> {
    const request = {
      ...asked,
      conversation: await userNewestOf(asked.project, asked.conversation),
    };
    limits.sent(request.project, request.conversation);
    return sendTo(request);
  }

  /** The user's stop, the page's and a phone's: an idle session is fine. */
  async function stopAsUser(
    project: string,
    conversation: string,
  ): Promise<void> {
    const native = await userNativeOf([project, conversation]);
    await engines.stop(native.project, native.conversation);
  }

  handle(
    conversationChannels.send,
    devUrl,
    async (args): Promise<EngineState> => {
      await codexModels();
      if (args.length !== 1) throw new Error("A request is required");
      await knowModel(
        (args[0] as { settings?: { model?: unknown } } | null)?.settings?.model,
      );
      return sendAsUser(sendRequest(args[0]));
    },
  );

  // NOTE: No arguments. The state names projects and conversations only,
  // never a message of theirs beyond the CLI's limit notice.
  handle(
    conversationChannels.usageLimits,
    devUrl,
    async (args): Promise<UsageLimitsState> => {
      if (args.length !== 0) throw new Error("No arguments are accepted");
      await handoffs.ready();
      return threadLimits(limits.state());
    },
  );

  handle(
    conversationChannels.setAutoContinue,
    devUrl,
    async (args): Promise<UsageLimitsState> => {
      if (args.length !== 3)
        throw new Error("A project, a conversation and a boolean are required");
      if (typeof args[2] !== "boolean")
        throw new Error("A boolean is required");
      // The thread's newest session is the one a continue would go to.
      const { project, conversation } = await userNativeOf(args);
      return threadLimits(
        limits.setAutoContinue(project, conversation, args[2]),
      );
    },
  );

  // NOTE: From here, every call on a conversation's engine is made on its
  // thread's newest session (`nativeOf`): the only one that still runs.
  handle(conversationChannels.stop, devUrl, async (args): Promise<void> => {
    if (args.length !== 2)
      throw new Error("A project and a conversation are required");
    // NOTE: `userNativeOf` checks both arguments' types.
    await stopAsUser(args[0] as string, args[1] as string);
  });

  handle(
    conversationChannels.clearQueue,
    devUrl,
    async (args): Promise<number> => {
      if (args.length !== 2)
        throw new Error("A project and a conversation are required");
      const { project, conversation } = await userNativeOf(args);
      return engines.clearQueue(project, conversation);
    },
  );

  handle(
    conversationChannels.takeQueued,
    devUrl,
    async (
      args,
    ): Promise<{ text: string; attachments: OutgoingAttachment[] } | null> => {
      const { project, conversation, message } = queuedOf(args);
      const taken = engines.takeQueued(
        project,
        await userNewestOf(project, conversation),
        message,
      );
      return taken
        ? { text: taken.text, attachments: taken.attachments }
        : null;
    },
  );

  handle(
    conversationChannels.removeQueued,
    devUrl,
    async (args): Promise<boolean> => {
      const { project, conversation, message } = queuedOf(args);
      return (
        engines.takeQueued(
          project,
          await userNewestOf(project, conversation),
          message,
        ) !== null
      );
    },
  );

  handle(
    conversationChannels.steerQueued,
    devUrl,
    async (args): Promise<boolean> => {
      const { project, conversation, message } = queuedOf(args);
      return engines.steerQueued(
        project,
        await userNewestOf(project, conversation),
        message,
      );
    },
  );

  handle(
    conversationChannels.resumeQueue,
    devUrl,
    async (args): Promise<void> => {
      if (args.length !== 2)
        throw new Error("A project and a conversation are required");
      const { project, conversation } = await userNativeOf(args);
      engines.resumeQueue(project, conversation);
    },
  );

  handle(
    conversationChannels.answerPermission,
    devUrl,
    async (args): Promise<void> => {
      if (args.length !== 4)
        throw new Error("A conversation, a request and an answer are required");
      await answerAsUser(args[0], args[1], args[2], args[3]);
    },
  );

  handle(conversationChannels.fork, devUrl, async (args): Promise<string> => {
    if (args.length !== 2)
      throw new Error("A project and a conversation are required");
    // NOTE: Of a thread, its newest session is forked: only its transcript
    // is the CLI's to copy. The fork is a conversation of its own.
    const { project, conversation } = await nativeOf(args);
    const folder = await folderOf(project);
    const agent = await agentOf(folder, conversation);
    if (agent === "codex" || agent === "opencode" || agent === "antigravity")
      throw new Error(
        `${agent === "codex" ? "A" : "An"} ${AGENT_LABELS[agent]} conversation cannot be forked here yet.`,
      );
    const [fork, settings] = await Promise.all([
      forkConversation(agentHome(), folder, conversation),
      store.of(conversation),
    ]);
    if (settings) await store.remember(fork, settings);
    // FE-112: the fork is Lanework's own, titled from the start, so it is
    // listed as soon as this answers.
    await registerAgentSession(project, "claude", fork, folder).catch(
      () => undefined,
    );
    return fork;
  });

  handle(
    conversationChannels.takeOver,
    devUrl,
    async (args): Promise<EngineState> => {
      if (args.length !== 2)
        throw new Error("A project and a conversation are required");
      const { project, conversation } = await userNativeOf(args);
      await folderOf(project);
      return noted(
        project,
        conversation,
        engines.takeOver(project, conversation),
      );
    },
  );

  handle(conversationChannels.close, devUrl, async (args): Promise<void> => {
    if (args.length !== 2)
      throw new Error("A project and a conversation are required");
    const { project, conversation, head } = await nativeOf(args);
    // A managed session's turn is the conductor's to stop: closing it then
    // would cut the turn off. Between turns, closing only frees its engine
    // (the rail does so before Archive or Delete).
    if (engines.pending(project, conversation)?.working)
      await assertUserMayAct({ head, newest: conversation });
    await engines.close(project, conversation);
    // What waits on the person is kept by thread (`tell`).
    awaiting.clear(project, head);
  });

  handle(
    conversationChannels.alive,
    devUrl,
    async (args): Promise<string[]> => {
      if (args.length !== 1) throw new Error("A project is required");
      await handoffs.ready();
      // By thread: a session that continues one is its head to the page.
      return [
        ...new Set(
          engines.alive(key(args[0], "project")).map(handoffs.now.headOf),
        ),
      ];
    },
  );

  handle(conversationChannels.keep, devUrl, async (args): Promise<void> => {
    if (args.length !== 3 || typeof args[2] !== "boolean")
      throw new Error("A project, a conversation and on or off are required");
    const { project, conversation } = await nativeOf(args.slice(0, 2));
    engines.keep(project, conversation, args[2]);
  });

  handle(conversationChannels.kept, devUrl, async (args): Promise<string[]> => {
    if (args.length !== 1) throw new Error("A project is required");
    await handoffs.ready();
    return [
      ...new Set(
        engines.kept(key(args[0], "project")).map(handoffs.now.headOf),
      ),
    ];
  });

  handle(
    conversationChannels.powerGet,
    devUrl,
    // FE-258/D6: with what the environment sets, which is never saved.
    async (): Promise<PowerSettings> => ({
      ...(await readPowerSettings()),
      compactEnv: compactEnv(),
    }),
  );

  handle(
    conversationChannels.powerSet,
    devUrl,
    async (args): Promise<PowerSettings> => {
      if (args.length !== 1) throw new Error("The settings are required");
      const saved = await writePowerSettings(args[0]);
      // FE-158: the search engine's mode applies at once, no restart.
      setLwkMode(saved.lwkMode);
      return { ...saved, compactEnv: compactEnv() };
    },
  );

  // FE-245: read-only. Main asks each server itself and strips every token,
  // header and env value, so the page gets names, states and text only.
  handle(
    conversationChannels.mcpServers,
    devUrl,
    async (args): Promise<McpServersResult> => {
      if (args.length !== 3)
        throw new Error("A project, an agent and a conversation are required");
      const [project, agent, conversation] = args;
      if (typeof project !== "string" || typeof conversation !== "string")
        throw new Error("A project and a conversation are required");
      // Only Claude lists its servers (D3); the others have no such list.
      if (agent !== "claude") return { started: false, servers: [] };
      const native = await nativeOf([project, conversation]);
      const session = engines.mcpSession(native.project, native.conversation);
      if (!session?.init) return { started: false, servers: [] };
      const user = await userMcpEntries(
        claudeJsonFor(session.env, agentHome()),
        session.folder,
      );
      return {
        started: true,
        servers: await describeServers(
          session.init,
          { ...user, ...session.config },
          session.env,
        ),
      };
    },
  );

  handle(conversationChannels.release, devUrl, async (args): Promise<void> => {
    if (args.length !== 2)
      throw new Error("A project and a conversation are required");
    // Released to a terminal, where the user would type into it.
    const { project, conversation, head } = await userNativeOf(args);
    await engines.release(project, conversation);
    awaiting.clear(project, head);
  });

  handle(
    conversationChannels.engineState,
    devUrl,
    async (args): Promise<EngineState> => {
      if (args.length !== 2)
        throw new Error("A project and a conversation are required");
      const { project, conversation } = await nativeOf(args);
      return noted(project, conversation, engines.state(project, conversation));
    },
  );

  // FE-224: `live` (the context popover opening) asks the running CLI, and
  // answers its count when it does; else, or without `live` (a ring as its
  // conversation opens), the one kept as a turn last ended (`live: false`);
  // else null, and the popover keeps its own view. Never starts a process.
  handle(
    conversationChannels.contextUsage,
    devUrl,
    async (args): Promise<ContextUsage | null> => {
      if (args.length !== 2 && args.length !== 3)
        throw new Error("A project and a conversation are required");
      const ask = args[2] === undefined || args[2] === true;
      if (args[2] !== undefined && typeof args[2] !== "boolean")
        throw new Error("Whether to ask the CLI must be true or false");
      const { project, conversation } = await nativeOf(args.slice(0, 2));
      if (!ask) return usageStore.of(conversation);
      const reply = await engines
        .contextUsage(project, conversation)
        .catch(() => null);
      const live = readContextUsage(reply);
      if (live) {
        void usageStore.remember(conversation, live);
        return live;
      }
      return usageStore.of(conversation);
    },
  );

  handle(
    conversationChannels.permissions,
    devUrl,
    async (args): Promise<PermissionRequest[]> => {
      if (args.length !== 2)
        throw new Error("A project and a conversation are required");
      const { project, conversation } = await nativeOf(args);
      return engines.permissions(project, conversation);
    },
  );

  handle(
    conversationChannels.awaiting,
    devUrl,
    async (args): Promise<Awaiting[]> => {
      if (args.length !== 0) throw new Error("No arguments are taken");
      return awaiting
        .list()
        .map((entry) =>
          managedNow(entry.conversation) ? { ...entry, managed: true } : entry,
        );
    },
  );

  handle(
    conversationChannels.lastSettings,
    devUrl,
    async (args): Promise<ComposerSettings> => {
      await ready;
      if (args.length !== 0) throw new Error("No arguments are taken");
      return store.last();
    },
  );

  handle(conversationChannels.newChatDefaults, devUrl, async (args) => {
    await ready;
    if (args.length !== 0) throw new Error("No arguments are taken");
    return store.newChatDefaults();
  });

  handle(conversationChannels.newChatConfig, devUrl, async (args) => {
    await ready;
    if (args.length !== 1 || typeof args[0] !== "string" || !args[0])
      throw new Error("A project is required");
    return store.newChatConfig(args[0]);
  });

  handle(conversationChannels.setProjectDefault, devUrl, async (args) => {
    await ready;
    if (args.length !== 2 || typeof args[0] !== "string" || !args[0])
      throw new Error("A project and pick (or null) are required");
    const pick = args[1] as NewChatPick | null;
    return store.setProjectDefault(args[0], pick);
  });

  handle(conversationChannels.setHarnessDefault, devUrl, async (args) => {
    await ready;
    if (args.length !== 2 || typeof args[0] !== "string")
      throw new Error("An agent and pick (or null) are required");
    const pick = args[1] as ModelPick | null;
    return store.setHarnessDefault(args[0] as ConversationAgent, pick);
  });

  handle(conversationChannels.recordNewChatStart, devUrl, async (args) => {
    await ready;
    if (args.length !== 2 || typeof args[0] !== "string" || !args[0])
      throw new Error("A project and settings are required");
    const settings = checkSettings(args[1]);
    if (settings) await store.recordNewChatStart(args[0], settings);
  });

  handle(conversationChannels.clearModelDefaults, devUrl, async (args) => {
    await ready;
    if (args.length !== 1 || typeof args[0] !== "string" || !args[0])
      throw new Error("A model id is required");
    return store.clearModelDefaults(args[0]);
  });

  handle(conversationChannels.clearHarnessDefaults, devUrl, async (args) => {
    await ready;
    if (args.length !== 1 || typeof args[0] !== "string" || !args[0])
      throw new Error("An agent is required");
    return store.clearHarnessDefaults(args[0] as ConversationAgent);
  });

  handle(
    conversationChannels.settings,
    devUrl,
    async (args): Promise<ComposerSettings | null> => {
      await ready;
      if (args.length !== 2)
        throw new Error("A project and a conversation are required");
      const { conversation } = await nativeOf(args);
      return engines.settingsOf(conversation) ?? (await store.of(conversation));
    },
  );

  // Asked by the Sessions panel with `settings`, when a session starts or
  // ends a turn: never on a timer (FE-226). Every session of the thread, a
  // handoff's earlier ones too.
  handle(
    conversationChannels.tokens,
    devUrl,
    async (args): Promise<SessionTokens | null> => {
      await ready;
      if (args.length !== 2)
        throw new Error("A project and a conversation are required");
      const { project, conversation } = conversationOf(args);
      const folder = await folderOf(project);
      const { chain } = await threadOf(project, conversation);
      const sessions =
        chain.length > 0
          ? chain.map(({ conversation, agent }) => ({ conversation, agent }))
          : await agentOf(folder, conversation).then((agent) =>
              agent ? [{ conversation, agent }] : [],
            );
      return threadTokens(folder, sessions);
    },
  );

  // The user's own models (FE-146). Each id is checked against its CLI's
  // shape in `setCustomModels`, as any model a turn is sent with is.
  handle(
    conversationChannels.customModels,
    devUrl,
    async (args): Promise<void> => {
      if (args.length !== 1 || !Array.isArray(args[0]))
        throw new Error("A list of models is required");
      setCustomModels(args[0] as CustomModel[]);
    },
  );

  handle(
    conversationChannels.claudeModels,
    devUrl,
    async (args): Promise<AgentModel[]> => {
      if (args.length !== 0) throw new Error("No arguments are taken");
      return claudeModels();
    },
  );

  handle(
    conversationChannels.codexModels,
    devUrl,
    async (args): Promise<AgentModel[]> => {
      if (args.length !== 0) throw new Error("No arguments are taken");
      return codexModels();
    },
  );

  handle(
    conversationChannels.opencodeModels,
    devUrl,
    async (args): Promise<AgentModel[]> => {
      if (args.length !== 0) throw new Error("No arguments are taken");
      return opencodeModels();
    },
  );

  handle(
    conversationChannels.linkPreview,
    devUrl,
    async (args): Promise<LinkPreview> => {
      if (args.length !== 1) throw new Error("A link is required");
      return previews(args[0]);
    },
  );

  handle(conversationChannels.openLink, devUrl, async (args): Promise<void> => {
    if (args.length !== 1 || !isOpenableUrl(args[0]))
      throw new Error("An http(s) link is required");
    await shell.openExternal(args[0]);
  });

  handle(
    conversationChannels.image,
    devUrl,
    async (args): Promise<ImagePreview> => {
      const { path, scope } = await imageScope(args, imageTurns);
      return previewImage(path, scope);
    },
  );

  handle(
    conversationChannels.openImage,
    devUrl,
    async (args): Promise<void> => {
      const { path, scope } = await imageScope(args, imageTurns);
      const file = await openableImage(path, scope);
      if (!file) throw new Error("The image is not there.");
      const failed = await shell.openPath(file);
      if (failed) throw new Error(failed);
    },
  );

  // FE-159: the composer's typing asks per keystroke; each one aborts the
  // window's `@` query before it. Lookups of known tokens never do.
  const suggestLane = latestPerWindow();
  handle(
    conversationChannels.suggest,
    devUrl,
    async (args, sender): Promise<Suggestion[]> => {
      if (args.length < 3 || args.length > 5)
        throw new Error("A project, a kind and a query are required");
      const project = key(args[0], "project");
      const [, kind, query, agent = null, opts = null] = args;
      if (typeof query !== "string" || query.length > 200)
        throw new Error("A valid query is required");
      if (
        agent !== null &&
        agent !== "claude" &&
        agent !== "codex" &&
        agent !== "opencode" &&
        agent !== "antigravity"
      )
        throw new Error("A valid agent is required");
      if (kind === "command")
        return rankCommands(
          await commandsOf(project, agent ?? undefined),
          query,
        );
      const supersede =
        opts !== null &&
        typeof opts === "object" &&
        (opts as Record<string, unknown>).supersede === true;
      if (kind === "file") {
        if (!supersede) return suggestFiles(await folderOf(project), query);
        const controller = suggestLane.begin(sender);
        try {
          const folder = await folderOf(project);
          if (controller.signal.aborted) return [];
          return await suggestFiles(folder, query, controller.signal);
        } finally {
          suggestLane.end(sender, controller);
        }
      }
      throw new Error("Unknown kind");
    },
  );

  onQuit("conversation", () => {
    limits.dispose();
    engines.killAll();
    // BE-31: OpenCode outlives the app; its registrations go with it.
    void opencodeControl.releaseAll();
  });
  if (!app.isPackaged) process.once("SIGTERM", () => engines.killAll());
}
