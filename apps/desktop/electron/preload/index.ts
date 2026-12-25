import { contextBridge, ipcRenderer, webFrame, webUtils } from "electron";
import {
  type DesktopInstancesApi,
  type InstancesList,
  instanceChannels,
} from "../../shared/accounts";
import {
  agentConfigChannels,
  type DesktopAgentConfigApi,
} from "../../shared/agent-config";
import {
  agentSetupChannels,
  type DesktopAgentSetupApi,
} from "../../shared/agent-setup";
import {
  type AgyLoginView,
  type AgyState,
  antigravityChannels,
  type DesktopAntigravityApi,
} from "../../shared/antigravity-setup";
import {
  type AssistantEvent,
  assistantChannels,
  type DesktopAssistantApi,
} from "../../shared/assistant";
import {
  authChannels,
  type DesktopAuthApi,
  type DesktopLaneworkMcpApi,
  laneworkMcpChannels,
} from "../../shared/auth";
import {
  type AutonomyEvent,
  autonomyChannels,
  type DesktopAutonomyApi,
} from "../../shared/autonomy";
import {
  type BroadcastMachineContext,
  broadcastChannels,
  type DesktopBroadcastApi,
} from "../../shared/broadcast";
import { type ChainEvent, chainChannels } from "../../shared/conductor-chains";
import {
  conductorChannels,
  type DesktopConductorsApi,
  paidStartChannels,
} from "../../shared/conductor-sessions";
import {
  connectorsChannels,
  type DesktopConnectorsApi,
} from "../../shared/connectors";
import {
  type ConversationEvent,
  conversationChannels,
  type DesktopConversationApi,
  type UsageLimitsState,
} from "../../shared/conversation";
import {
  attentionChannels,
  channels,
  type DesktopApi,
  type DesktopAttentionApi,
} from "../../shared/desktop";
import {
  type DesktopDictationApi,
  type DictationEvent,
  dictationChannels,
} from "../../shared/dictation";
import {
  type DesktopFsSearchApi,
  fsSearchChannels,
} from "../../shared/fs-search";
import { type DesktopGitApi, gitChannels } from "../../shared/git";
import { type DesktopHandoffApi, handoffChannels } from "../../shared/handoff";
import {
  type DesktopHarnessApi,
  type HarnessAgent,
  type HarnessInfo,
  harnessChannels,
} from "../../shared/harness";
import {
  type DesktopHarnessEnabledApi,
  harnessEnabledChannels,
} from "../../shared/harness-enabled";
import {
  type DesktopInstructionsApi,
  type InstructionChange,
  instructionChannels,
} from "../../shared/instructions";
import {
  type DesktopMemoryApi,
  type MemoryChange,
  memoryChannels,
} from "../../shared/memory";
import { type DesktopMetricsApi, metricsChannels } from "../../shared/metrics";
import {
  type DesktopMobileApi,
  type MobileGatewayStatus,
  type MobileHeldSend,
  mobileChannels,
} from "../../shared/mobile-settings";
import {
  type DesktopNotificationHistoryApi,
  notificationHistoryChannels,
} from "../../shared/notification-history";
import {
  type DesktopNotificationsApi,
  type NotificationTarget,
  notificationChannels,
  type ProjectNotificationPrefsMap,
} from "../../shared/notifications";
import {
  type DesktopJevApi,
  type DesktopLeadsApi,
  type DesktopOrchestrationApi,
  type JevState,
  jevChannels,
  type LeadsEvent,
  leadsChannels,
  type OrchestrationEvent,
  orchestrationChannels,
} from "../../shared/orchestration";
import {
  type DesktopPermissionPreviewApi,
  permissionPreviewChannels,
} from "../../shared/permission-preview";
import {
  type DesktopPermissionsApi,
  type PermissionsEvent,
  permissionsChannels,
} from "../../shared/permissions";
import {
  type DesktopProjectsApi,
  projectChannels,
} from "../../shared/projects";
import {
  type DesktopReadinessApi,
  readinessChannels,
} from "../../shared/readiness";
import {
  type DesktopReportsApi,
  type ReportsChange,
  reportsChannels,
} from "../../shared/reports";
import {
  type DesktopRoutinesApi,
  type RoutinesChange,
  type RoutinesPauseState,
  routinesChannels,
} from "../../shared/routines";
import { type DesktopStorageApi, storageChannels } from "../../shared/storage";
import {
  type DesktopTerminalApi,
  type TerminalClientMessage,
  type TerminalCommand,
  type TerminalHostMessage,
  type TerminalViewHandlers,
  terminalChannels,
} from "../../shared/terminal";
import { type DesktopUpdaterApi, updaterChannels } from "../../shared/updater";
import {
  type DesktopWorktreeApi,
  isHeldRead,
  READS_REFUSED_MESSAGE,
  READS_UNCHECKED_MESSAGE,
  type SyncProgress,
  worktreeChannels,
} from "../../shared/worktree";

/** Subscribe to a main→renderer channel, returning an unsubscribe function. */
function subscribe<T>(
  channel: string,
  listener: (payload: T) => void,
): () => void {
  const handler = (_event: unknown, payload: T) => listener(payload);
  ipcRenderer.on(channel, handler);
  return () => {
    ipcRenderer.off(channel, handler);
  };
}

/**
 * The auth surface.
 *
 * Every method is a named operation on a fixed channel, so nothing here can
 * reach an arbitrary channel. Nothing here can return the credential either:
 * `main` only ever sends a redacted session.
 */
const auth: DesktopAuthApi = {
  getSession: () => ipcRenderer.invoke(authChannels.session),
  signIn: (mode) => ipcRenderer.invoke(authChannels.signIn, mode),
  signOut: () => ipcRenderer.invoke(authChannels.signOut),
  cancelSignIn: () => ipcRenderer.invoke(authChannels.cancel),
  enterLocalMode: () => ipcRenderer.invoke(authChannels.enterLocal),
  onSessionChange: (listener) => subscribe(authChannels.changed, listener),
  onSignInProgress: (listener) => subscribe(authChannels.progress, listener),
};

/**
 * A worktree read, with a read the git gate held back turned back into an
 * error (FE-102): main answers it instead of throwing, so it is not logged.
 */
function read(channel: string, ...args: unknown[]): Promise<never> {
  return ipcRenderer.invoke(channel, ...args).then((value: unknown) => {
    if (isHeldRead(value))
      throw new Error(
        value.heldRead === "refused"
          ? READS_REFUSED_MESSAGE
          : READS_UNCHECKED_MESSAGE,
      );
    return value as never;
  });
}

/**
 * The local-repository surface.
 *
 * NOTE: Every call names a project, never a folder; main resolves it. Paths
 * are the ones `status` answered, and main re-checks them against a fresh
 * status before it acts.
 */
const worktree: DesktopWorktreeApi = {
  files: (slug, folder) => read(worktreeChannels.files, slug, folder),
  dir: (slug, path, folder) => read(worktreeChannels.dir, slug, path, folder),
  view: (slug, path, folder) => read(worktreeChannels.view, slug, path, folder),
  write: (slug, path, text, expected, folder) =>
    read(worktreeChannels.write, slug, path, text, expected, folder),
  reveal: (slug, path, folder) =>
    read(worktreeChannels.reveal, slug, path, folder),
  locate: (slug, path) => read(worktreeChannels.locate, slug, path),
  find: (slug, path, conversation) =>
    read(worktreeChannels.find, slug, path, conversation),
  sessionView: (slug, conversation, path) =>
    read(worktreeChannels.sessionView, slug, conversation, path),
  sessionReveal: (slug, conversation, path) =>
    read(worktreeChannels.sessionReveal, slug, conversation, path),
  openDefault: (slug, path, folder) =>
    read(worktreeChannels.openDefault, slug, path, folder),
  mkdir: (slug, path, folder) =>
    read(worktreeChannels.mkdir, slug, path, folder),
  create: (slug, path, folder) =>
    read(worktreeChannels.create, slug, path, folder),
  rename: (slug, from, to, folder) =>
    read(worktreeChannels.rename, slug, from, to, folder),
  move: (slug, from, toDir, folder) =>
    read(worktreeChannels.move, slug, from, toDir, folder),
  remove: (slug, path, folder) =>
    read(worktreeChannels.remove, slug, path, folder),
  status: (slug, folder) => read(worktreeChannels.status, slug, folder),
  patch: (slug) => read(worktreeChannels.patch, slug),
  fileText: (slug, path, side) =>
    read(worktreeChannels.fileText, slug, path, side),
  fileImage: (slug, path, side) =>
    read(worktreeChannels.fileImage, slug, path, side),
  openImagePreview: (slug, path, side) =>
    read(worktreeChannels.openImagePreview, slug, path, side),
  stage: (slug, paths) => read(worktreeChannels.stage, slug, paths),
  unstage: (slug, paths) => read(worktreeChannels.unstage, slug, paths),
  restore: (slug, paths) => read(worktreeChannels.restore, slug, paths),
  commit: (slug, message, mode) =>
    read(worktreeChannels.commit, slug, message, mode),
  sync: (slug, action, remote) =>
    read(worktreeChannels.sync, slug, action, remote),
  cancelSync: (slug) => read(worktreeChannels.syncCancel, slug),
  onSyncProgress: (listener) =>
    subscribe<SyncProgress>(worktreeChannels.syncProgress, listener),
  log: (slug, skip) => read(worktreeChannels.log, slug, skip),
  show: (slug, sha) => read(worktreeChannels.show, slug, sha),
  branches: (slug) => read(worktreeChannels.branches, slug),
  switchBranch: (slug, name) => read(worktreeChannels.switchBranch, slug, name),
  init: (slug, folder) => read(worktreeChannels.init, slug, folder),
  repoTrust: (slug, folder) =>
    ipcRenderer.invoke(worktreeChannels.repoTrust, slug, folder),
  askAgain: (slug, folder) =>
    ipcRenderer.invoke(worktreeChannels.askAgain, slug, folder),
  restrict: (slug, folder) =>
    ipcRenderer.invoke(worktreeChannels.restrict, slug, folder),
  worktreeSetup: (slug) =>
    ipcRenderer.invoke(worktreeChannels.worktreeSetup, slug),
  saveWorktreeSetup: (slug, setup) =>
    ipcRenderer.invoke(worktreeChannels.saveWorktreeSetup, slug, setup),
  identity: (slug) => read(worktreeChannels.identity, slug),
  coAuthors: (slug) => read(worktreeChannels.coAuthors, slug),
};

/** What needs the person: report seen, proposals waiting (FE-136/D6). */
const attention: DesktopAttentionApi = {
  markReportSeen: (project, runId) =>
    ipcRenderer.invoke(attentionChannels.markReportSeen, project, runId),
  setProposals: (proposals) =>
    ipcRenderer.invoke(attentionChannels.setProposals, proposals),
};

/** Settings → Notifications, and where a clicked one leads. */
const notifications: DesktopNotificationsApi = {
  get: () => ipcRenderer.invoke(notificationChannels.get),
  set: (kind, delivery) =>
    ipcRenderer.invoke(notificationChannels.set, kind, delivery),
  test: () => ipcRenderer.invoke(notificationChannels.test),
  reportLocation: (path) => {
    void ipcRenderer
      .invoke(notificationChannels.location, path)
      .catch(() => {});
  },
  onOpen: (listener) =>
    subscribe<NotificationTarget>(notificationChannels.open, listener),
  unseenPulls: () => ipcRenderer.invoke(notificationChannels.unseenPulls),
  onUnseenPulls: (listener) =>
    subscribe<Record<string, number>>(
      notificationChannels.unseenPullsChanged,
      listener,
    ),
  projects: () => ipcRenderer.invoke(notificationChannels.projects),
  setProjectDisabled: (slug, disabled) =>
    ipcRenderer.invoke(notificationChannels.setProjectDisabled, slug, disabled),
  mute: (slug, hours) =>
    ipcRenderer.invoke(notificationChannels.mute, slug, hours),
  resume: (slug) => ipcRenderer.invoke(notificationChannels.resume, slug),
  unmuteKind: (slug, kind) =>
    ipcRenderer.invoke(notificationChannels.unmuteKind, slug, kind),
  onProjects: (listener) =>
    subscribe<ProjectNotificationPrefsMap>(
      notificationChannels.projectsChanged,
      listener,
    ),
  permission: () => ipcRenderer.invoke(notificationChannels.permission),
  requestPermission: () =>
    ipcRenderer.invoke(notificationChannels.requestPermission),
  openSystemSettings: () =>
    ipcRenderer.invoke(notificationChannels.openSystemSettings),
};

/** The Inbox's history (FE-200). */
const notificationHistory: DesktopNotificationHistoryApi = {
  list: (query) => ipcRenderer.invoke(notificationHistoryChannels.list, query),
  record: (input) =>
    ipcRenderer.invoke(notificationHistoryChannels.record, input),
  markRead: (ids) =>
    ipcRenderer.invoke(notificationHistoryChannels.markRead, ids),
  markReadByKey: (dedupeKey) =>
    ipcRenderer.invoke(notificationHistoryChannels.markReadByKey, dedupeKey),
  markAllRead: (scope) =>
    ipcRenderer.invoke(notificationHistoryChannels.markAllRead, scope),
  clear: (scope) =>
    ipcRenderer.invoke(notificationHistoryChannels.clear, scope),
  unreadCount: (scope) =>
    ipcRenderer.invoke(notificationHistoryChannels.unreadCount, scope),
  onChanged: (listener) =>
    subscribe<void>(notificationHistoryChannels.changed, () => listener()),
};

/** Settings → About: the resource log (FE-115). */
/** INF-11: updates and What's New. */
const updater: DesktopUpdaterApi = {
  get: () => ipcRenderer.invoke(updaterChannels.get),
  setAuto: (auto) => ipcRenderer.invoke(updaterChannels.setAuto, auto),
  check: () => ipcRenderer.invoke(updaterChannels.check),
  download: () => ipcRenderer.invoke(updaterChannels.download),
  install: (force) => ipcRenderer.invoke(updaterChannels.install, force),
  later: () => ipcRenderer.invoke(updaterChannels.later),
  pendingWhatsNew: () => ipcRenderer.invoke(updaterChannels.pendingWhatsNew),
  markWhatsNewSeen: () => ipcRenderer.invoke(updaterChannels.markWhatsNewSeen),
  releaseNotes: () => ipcRenderer.invoke(updaterChannels.releaseNotes),
  onChange: (listener) => subscribe(updaterChannels.changed, listener),
  onShowWhatsNew: (listener) =>
    subscribe(updaterChannels.showWhatsNew, () => listener()),
};

const mobile: DesktopMobileApi = {
  status: () => ipcRenderer.invoke(mobileChannels.status),
  setEnabled: (enabled) =>
    ipcRenderer.invoke(mobileChannels.setEnabled, enabled),
  setInterface: (name) => ipcRenderer.invoke(mobileChannels.setInterface, name),
  onStatus: (listener) =>
    subscribe<MobileGatewayStatus>(mobileChannels.statusChanged, listener),
  killSwitch: () => ipcRenderer.invoke(mobileChannels.killSwitch),
  setKeepAwake: (on) => ipcRenderer.invoke(mobileChannels.setKeepAwake, on),
  auditList: (limit) =>
    limit === undefined
      ? ipcRenderer.invoke(mobileChannels.auditList)
      : ipcRenderer.invoke(mobileChannels.auditList, limit),
  startPairing: (options) =>
    ipcRenderer.invoke(mobileChannels.startPairing, options),
  cancelPairing: () => ipcRenderer.invoke(mobileChannels.cancelPairing),
  pending: () => ipcRenderer.invoke(mobileChannels.pending),
  answerPairing: (decision, projects) =>
    ipcRenderer.invoke(mobileChannels.answerPairing, decision, projects),
  listDevices: () => ipcRenderer.invoke(mobileChannels.listDevices),
  revokeDevice: (id) => ipcRenderer.invoke(mobileChannels.revokeDevice, id),
  revokeAll: () => ipcRenderer.invoke(mobileChannels.revokeAll),
  setDeviceProjects: (id, projects) =>
    ipcRenderer.invoke(mobileChannels.setDeviceProjects, id, projects),
  setDeviceSendApproval: (id, on) =>
    ipcRenderer.invoke(mobileChannels.setDeviceSendApproval, id, on),
  heldSends: () => ipcRenderer.invoke(mobileChannels.heldSends),
  onHeldSends: (listener) =>
    subscribe<MobileHeldSend[]>(mobileChannels.heldSendsChanged, listener),
  answerHeldSend: (id, decision) =>
    ipcRenderer.invoke(mobileChannels.answerHeldSend, id, decision),
};

const metrics: DesktopMetricsApi = {
  get: () => ipcRenderer.invoke(metricsChannels.get),
  set: (enabled) => ipcRenderer.invoke(metricsChannels.set, enabled),
  reveal: () => ipcRenderer.invoke(metricsChannels.reveal),
};

/** Reports (PD-13): the request is checked again in main. */
const reports: DesktopReportsApi = {
  get: (request) => ipcRenderer.invoke(reportsChannels.get, request),
  refresh: () => ipcRenderer.invoke(reportsChannels.refresh),
  onChanged: (listener) =>
    subscribe<ReportsChange>(reportsChannels.changed, listener),
};

/**
 * Routines (FE-99): agent runs on a schedule. Ids and checked inputs
 * only; main finds the folder and starts the run.
 */
const routines: DesktopRoutinesApi = {
  list: (project) => ipcRenderer.invoke(routinesChannels.list, project),
  create: (project, input) =>
    ipcRenderer.invoke(routinesChannels.create, project, input),
  update: (id, input) => ipcRenderer.invoke(routinesChannels.update, id, input),
  remove: (id) => ipcRenderer.invoke(routinesChannels.remove, id),
  setEnabled: (id, enabled) =>
    ipcRenderer.invoke(routinesChannels.setEnabled, id, enabled),
  runNow: (id) => ipcRenderer.invoke(routinesChannels.runNow, id),
  runs: (routineId, limit) =>
    limit === undefined
      ? ipcRenderer.invoke(routinesChannels.runs, routineId)
      : ipcRenderer.invoke(routinesChannels.runs, routineId, limit),
  pauseState: () => ipcRenderer.invoke(routinesChannels.pauseState),
  setPausedAll: (paused) =>
    ipcRenderer.invoke(routinesChannels.setPausedAll, paused),
  onChanged: (listener) =>
    subscribe<RoutinesChange>(routinesChannels.changed, listener),
  onPauseChanged: (listener) =>
    subscribe<RoutinesPauseState>(routinesChannels.pauseChanged, listener),
};

const storage: DesktopStorageApi = {
  usage: () => ipcRenderer.invoke(storageChannels.usage),
  clearCache: () => ipcRenderer.invoke(storageChannels.clearCache),
  reveal: (folder) => ipcRenderer.invoke(storageChannels.reveal, folder),
};

/** Settings → Agents: the checkpoint hook, on and off. */
const handoff: DesktopHandoffApi = {
  status: () => ipcRenderer.invoke(handoffChannels.status),
  enable: (agent) => ipcRenderer.invoke(handoffChannels.enable, agent),
  disable: (agent) => ipcRenderer.invoke(handoffChannels.disable, agent),
  setPushWip: (on) => ipcRenderer.invoke(handoffChannels.setPushWip, on),
  setPushWipUntracked: (on) =>
    ipcRenderer.invoke(handoffChannels.setPushWipUntracked, on),
};

/**
 * The conversation view.
 *
 * Every call names a project and a conversation id, never a folder or a
 * command. Main checks the settings against its own lists before any of them
 * becomes a flag.
 */
const conversation: DesktopConversationApi = {
  // NOTE: `options` only when given: main counts the arguments.
  read: (project, id, options) =>
    options === undefined
      ? ipcRenderer.invoke(conversationChannels.read, project, id)
      : ipcRenderer.invoke(conversationChannels.read, project, id, options),
  readBefore: (project, id, before, limit) =>
    ipcRenderer.invoke(
      conversationChannels.readBefore,
      project,
      id,
      before,
      limit ?? null,
    ),
  readToolCalls: (project, id, tools) =>
    ipcRenderer.invoke(conversationChannels.readToolCalls, project, id, tools),
  summary: (project, id) =>
    ipcRenderer.invoke(conversationChannels.summary, project, id),
  toolOutput: (project, id, call) =>
    ipcRenderer.invoke(conversationChannels.toolOutput, project, id, call),
  latestProposal: (project, id, leads) =>
    ipcRenderer.invoke(conversationChannels.latestProposal, project, id, leads),
  start: (request) => ipcRenderer.invoke(conversationChannels.start, request),
  send: (request) => ipcRenderer.invoke(conversationChannels.send, request),
  stop: (project, id) =>
    ipcRenderer.invoke(conversationChannels.stop, project, id),
  clearQueue: (project, id) =>
    ipcRenderer.invoke(conversationChannels.clearQueue, project, id),
  takeQueued: (project, id, message) =>
    ipcRenderer.invoke(conversationChannels.takeQueued, project, id, message),
  removeQueued: (project, id, message) =>
    ipcRenderer.invoke(conversationChannels.removeQueued, project, id, message),
  steerQueued: (project, id, message) =>
    ipcRenderer.invoke(conversationChannels.steerQueued, project, id, message),
  resumeQueue: (project, id) =>
    ipcRenderer.invoke(conversationChannels.resumeQueue, project, id),
  answerPermission: (project, id, request, answer) =>
    ipcRenderer.invoke(
      conversationChannels.answerPermission,
      project,
      id,
      request,
      answer,
    ),
  fork: (project, id) =>
    ipcRenderer.invoke(conversationChannels.fork, project, id),
  takeOver: (project, id) =>
    ipcRenderer.invoke(conversationChannels.takeOver, project, id),
  release: (project, id) =>
    ipcRenderer.invoke(conversationChannels.release, project, id),
  mcpServers: (project, agent, id) =>
    ipcRenderer.invoke(conversationChannels.mcpServers, project, agent, id),
  close: (project, id) =>
    ipcRenderer.invoke(conversationChannels.close, project, id),
  alive: (project) => ipcRenderer.invoke(conversationChannels.alive, project),
  keep: (project, id, on) =>
    ipcRenderer.invoke(conversationChannels.keep, project, id, on),
  kept: (project) => ipcRenderer.invoke(conversationChannels.kept, project),
  power: () => ipcRenderer.invoke(conversationChannels.powerGet),
  setPower: (settings) =>
    ipcRenderer.invoke(conversationChannels.powerSet, settings),
  engineState: (project, id) =>
    ipcRenderer.invoke(conversationChannels.engineState, project, id),
  contextUsage: (project, id, live = true) =>
    ipcRenderer.invoke(conversationChannels.contextUsage, project, id, live),
  permissions: (project, id) =>
    ipcRenderer.invoke(conversationChannels.permissions, project, id),
  awaiting: () => ipcRenderer.invoke(conversationChannels.awaiting),
  lastSettings: () => ipcRenderer.invoke(conversationChannels.lastSettings),
  newChatDefaults: () =>
    ipcRenderer.invoke(conversationChannels.newChatDefaults),
  newChatConfig: (project) =>
    ipcRenderer.invoke(conversationChannels.newChatConfig, project),
  setProjectDefault: (project, pick) =>
    ipcRenderer.invoke(conversationChannels.setProjectDefault, project, pick),
  setHarnessDefault: (agent, pick) =>
    ipcRenderer.invoke(conversationChannels.setHarnessDefault, agent, pick),
  recordNewChatStart: (project, settings) =>
    ipcRenderer.invoke(
      conversationChannels.recordNewChatStart,
      project,
      settings,
    ),
  clearModelDefaults: (modelId) =>
    ipcRenderer.invoke(conversationChannels.clearModelDefaults, modelId),
  clearHarnessDefaults: (agent) =>
    ipcRenderer.invoke(conversationChannels.clearHarnessDefaults, agent),
  settings: (project, id) =>
    ipcRenderer.invoke(conversationChannels.settings, project, id),
  tokens: (project, id) =>
    ipcRenderer.invoke(conversationChannels.tokens, project, id),
  claudeModels: () => ipcRenderer.invoke(conversationChannels.claudeModels),
  setCustomModels: (models) =>
    ipcRenderer.invoke(conversationChannels.customModels, models),
  codexModels: () => ipcRenderer.invoke(conversationChannels.codexModels),
  opencodeModels: () => ipcRenderer.invoke(conversationChannels.opencodeModels),
  linkPreview: (url) =>
    ipcRenderer.invoke(conversationChannels.linkPreview, url),
  suggest: (project, kind, query, agent, opts) =>
    ipcRenderer.invoke(
      conversationChannels.suggest,
      project,
      kind,
      query,
      agent ?? null,
      opts ?? {},
    ),
  openLink: (url) => ipcRenderer.invoke(conversationChannels.openLink, url),
  image: (project, id, path) =>
    ipcRenderer.invoke(conversationChannels.image, project, id, path),
  openImage: (project, id, path) =>
    ipcRenderer.invoke(conversationChannels.openImage, project, id, path),
  pathForFile: (file) => webUtils.getPathForFile(file),
  onEvent: (listener) =>
    subscribe<ConversationEvent>(conversationChannels.event, listener),
  subscribe: (project, id, after) =>
    ipcRenderer.invoke(
      conversationChannels.subscribe,
      project,
      id,
      after ?? null,
    ),
  unsubscribe: (project, id) =>
    ipcRenderer.invoke(conversationChannels.unsubscribe, project, id),
  replay: (project, id, after) =>
    ipcRenderer.invoke(conversationChannels.replay, project, id, after),
  usageLimits: () => ipcRenderer.invoke(conversationChannels.usageLimits),
  setAutoContinue: (project, id, on) =>
    ipcRenderer.invoke(conversationChannels.setAutoContinue, project, id, on),
  onUsageLimits: (listener) =>
    subscribe<UsageLimitsState>(
      conversationChannels.usageLimitsEvent,
      listener,
    ),
  handoff: (request) =>
    ipcRenderer.invoke(conversationChannels.handoff, request),
  handoffLinks: (project, id) =>
    ipcRenderer.invoke(conversationChannels.handoffLinks, project, id),
  switchAgent: (project, thread, request) =>
    ipcRenderer.invoke(
      conversationChannels.switchAgent,
      project,
      thread,
      request,
    ),
};

/** Each harness's instances (FE-197): one per account. */
const instances: DesktopInstancesApi = {
  list: () => ipcRenderer.invoke(instanceChannels.list),
  add: (request) => ipcRenderer.invoke(instanceChannels.add, request),
  rename: (request) => ipcRenderer.invoke(instanceChannels.rename, request),
  remove: (ref) => ipcRenderer.invoke(instanceChannels.remove, ref),
  probe: (ref) => ipcRenderer.invoke(instanceChannels.probe, ref),
  startLogin: (ref) => ipcRenderer.invoke(instanceChannels.startLogin, ref),
  quota: (ref) => ipcRenderer.invoke(instanceChannels.quota, ref),
  setConversationInstance: (request) =>
    ipcRenderer.invoke(instanceChannels.setConversationInstance, request),
  conversationInstance: (request) =>
    ipcRenderer.invoke(instanceChannels.conversationInstance, request),
  lastPicked: (request) =>
    ipcRenderer.invoke(instanceChannels.lastPicked, request),
  setLastPicked: (ref) =>
    ipcRenderer.invoke(instanceChannels.setLastPicked, ref),
  onChanged: (listener) =>
    subscribe<InstancesList>(instanceChannels.changed, listener),
};

/** Each harness's Enabled switch (FE-202). */
const harnessEnabled: DesktopHarnessEnabledApi = {
  get: () => ipcRenderer.invoke(harnessEnabledChannels.get),
  set: (agent, enabled) =>
    ipcRenderer.invoke(harnessEnabledChannels.set, agent, enabled),
  onChanged: (listener) =>
    subscribe<Record<HarnessAgent, boolean>>(
      harnessEnabledChannels.changed,
      listener,
    ),
};

/** Antigravity's install and sign-in (BE-25/D6, D9). */
const antigravity: DesktopAntigravityApi = {
  state: () => ipcRenderer.invoke(antigravityChannels.state),
  mcpPrefs: () => ipcRenderer.invoke(antigravityChannels.mcpPrefs),
  setMcpPref: (key, on) =>
    ipcRenderer.invoke(antigravityChannels.setMcpPref, key, on),
  models: () => ipcRenderer.invoke(antigravityChannels.models),
  installScript: () => ipcRenderer.invoke(antigravityChannels.installScript),
  cancelInstall: () => ipcRenderer.invoke(antigravityChannels.cancelInstall),
  signInStatus: (instanceId) =>
    ipcRenderer.invoke(antigravityChannels.signInStatus, instanceId),
  startLogin: (instanceId, method, gcp) =>
    gcp
      ? ipcRenderer.invoke(
          antigravityChannels.startLogin,
          instanceId,
          method,
          gcp,
        )
      : ipcRenderer.invoke(antigravityChannels.startLogin, instanceId, method),
  submitCode: (instanceId, code) =>
    ipcRenderer.invoke(antigravityChannels.submitCode, instanceId, code),
  cancelLogin: (instanceId) =>
    ipcRenderer.invoke(antigravityChannels.cancelLogin, instanceId),
  saveCredentials: (input) =>
    ipcRenderer.invoke(antigravityChannels.saveCredentials, input),
  signOut: (instanceId) =>
    ipcRenderer.invoke(antigravityChannels.signOut, instanceId),
  onChanged: (listener) =>
    subscribe<AgyState>(antigravityChannels.changed, listener),
  onLoginChanged: (listener) =>
    subscribe<AgyLoginView>(antigravityChannels.loginChanged, listener),
};

/**
 * The agent CLIs on this machine: versions, accounts and updates.
 *
 * NOTE: `antigravity` is not on `DesktopHarnessApi` (a W0 file): the renderer
 * reads it through `src/stores/antigravity.ts`, which names the wider type.
 */
const harness: DesktopHarnessApi & { antigravity: DesktopAntigravityApi } = {
  list: () => ipcRenderer.invoke(harnessChannels.list),
  accounts: () => ipcRenderer.invoke(harnessChannels.accounts),
  check: () => ipcRenderer.invoke(harnessChannels.check),
  update: (agent) => ipcRenderer.invoke(harnessChannels.update, agent),
  dismiss: (agent, version) =>
    ipcRenderer.invoke(harnessChannels.dismiss, agent, version),
  openInTerminal: (agent) =>
    ipcRenderer.invoke(harnessChannels.openInTerminal, agent),
  signIn: (agent) => ipcRenderer.invoke(harnessChannels.signIn, agent),
  instances,
  enabled: harnessEnabled,
  antigravity,
  onChanged: (listener) =>
    subscribe<HarnessInfo[]>(harnessChannels.changed, listener),
};

/**
 * Orchestration runs (FE-87): a lead spawning workers.
 *
 * NOTE: The lead's CLI talks to main's control server, not to this. The page
 * only reads runs and asks for what the user does: approve, pause, resume,
 * stop, cancel, adopt or retry a task on another model, approve a task's
 * wider write scope, turn auto-resume on or off, clean up a stopped run.
 * Every call names a project slug and ids.
 */
const orchestration: DesktopOrchestrationApi = {
  runs: (project) => ipcRenderer.invoke(orchestrationChannels.runs, project),
  run: (project, runId) =>
    ipcRenderer.invoke(orchestrationChannels.run, project, runId),
  approve: (proposal) =>
    ipcRenderer.invoke(orchestrationChannels.approve, proposal),
  pause: (project, runId) =>
    ipcRenderer.invoke(orchestrationChannels.pause, project, runId),
  resume: (project, runId) =>
    ipcRenderer.invoke(orchestrationChannels.resume, project, runId),
  stop: (project, runId) =>
    ipcRenderer.invoke(orchestrationChannels.stop, project, runId),
  cancelTask: (project, runId, taskId) =>
    ipcRenderer.invoke(
      orchestrationChannels.cancelTask,
      project,
      runId,
      taskId,
    ),
  approveScope: (project, runId, taskId) =>
    ipcRenderer.invoke(
      orchestrationChannels.approveScope,
      project,
      runId,
      taskId,
    ),
  approveReturn: (project, runId, taskId) =>
    ipcRenderer.invoke(
      orchestrationChannels.approveReturn,
      project,
      runId,
      taskId,
    ),
  // NOTE: Always four arguments: main checks the count, and a note left out
  // goes as null.
  adoptTask: (project, runId, taskId, note) =>
    ipcRenderer.invoke(
      orchestrationChannels.adoptTask,
      project,
      runId,
      taskId,
      note ?? null,
    ),
  retryTaskOn: (project, runId, taskId, agent, model) =>
    ipcRenderer.invoke(
      orchestrationChannels.retryTaskOn,
      project,
      runId,
      taskId,
      agent,
      model,
    ),
  setAutoResume: (project, runId, on) =>
    ipcRenderer.invoke(orchestrationChannels.setAutoResume, project, runId, on),
  leftovers: (project, runId) =>
    ipcRenderer.invoke(orchestrationChannels.leftovers, project, runId),
  cleanUp: (project, runId) =>
    ipcRenderer.invoke(orchestrationChannels.cleanUp, project, runId),
  rogueCommits: (project, runId, taskId) =>
    ipcRenderer.invoke(
      orchestrationChannels.rogueCommits,
      project,
      runId,
      taskId,
    ),
  dropRogue: (project, runId, taskId) =>
    ipcRenderer.invoke(orchestrationChannels.dropRogue, project, runId, taskId),
  onChange: (listener) =>
    subscribe<OrchestrationEvent>(orchestrationChannels.changed, listener),
};

/**
 * Jev: the judge's settings, a test question, and its log.
 *
 * NOTE: The key goes one way, to main. `get` answers only whether one is kept.
 */
const jev: DesktopJevApi = {
  get: () => ipcRenderer.invoke(jevChannels.get),
  set: (config) => ipcRenderer.invoke(jevChannels.set, config),
  setKey: (key) => ipcRenderer.invoke(jevChannels.setKey, key),
  test: (request) => ipcRenderer.invoke(jevChannels.test, request),
  log: () => ipcRenderer.invoke(jevChannels.log),
  onChange: (listener) => subscribe<JevState>(jevChannels.changed, listener),
};

/**
 * Team lead presets (FE-88): built-in, personal and the project's repo
 * leads. The page writes only personal ones, by id.
 */
const leads: DesktopLeadsApi = {
  list: (project) => ipcRenderer.invoke(leadsChannels.list, project),
  savePersonal: (project, lead) =>
    ipcRenderer.invoke(leadsChannels.savePersonal, project, lead),
  removePersonal: (project, id) =>
    ipcRenderer.invoke(leadsChannels.removePersonal, project, id),
  setDefault: (project, id) =>
    ipcRenderer.invoke(leadsChannels.setDefault, project, id),
  pickContext: (project) =>
    ipcRenderer.invoke(leadsChannels.pickContext, project),
  inspectContext: (project, paths) =>
    ipcRenderer.invoke(leadsChannels.inspectContext, project, paths),
  // A conductor's memory (FE-128).
  memory: (project, id) =>
    ipcRenderer.invoke(leadsChannels.memory, project, id),
  saveMemoryNotes: (project, id, notes, guard) =>
    ipcRenderer.invoke(
      leadsChannels.saveMemoryNotes,
      project,
      id,
      notes,
      guard,
    ),
  // The Assistant's profile of the user (FE-218).
  profile: () => ipcRenderer.invoke(leadsChannels.profile),
  saveProfile: (text) => ipcRenderer.invoke(leadsChannels.saveProfile, text),
  setProfileEnabled: (enabled) =>
    ipcRenderer.invoke(leadsChannels.setProfileEnabled, enabled),
  onChange: (listener) =>
    subscribe<LeadsEvent>(leadsChannels.changed, listener),
};

/**
 * Stop on a conductor's rail row: what it would end, then ending it. Main
 * finds the engines; the page only names the conductor.
 */
const conductors: DesktopConductorsApi = {
  stopPreview: (project, lead) =>
    ipcRenderer.invoke(conductorChannels.stopPreview, project, lead),
  stopAll: (project, lead) =>
    ipcRenderer.invoke(conductorChannels.stopAll, project, lead),
  /** FE-180: a conductor's session chains, and the check approval. */
  chains: {
    list: (project, conductorConversation) =>
      ipcRenderer.invoke(chainChannels.list, project, conductorConversation),
    approveCheck: (project, chainId, allow) =>
      ipcRenderer.invoke(chainChannels.approveCheck, project, chainId, allow),
    approvePaidStep: (project, chainId, allow) =>
      ipcRenderer.invoke(
        chainChannels.approvePaidStep,
        project,
        chainId,
        allow,
      ),
    stop: (project, chainId) =>
      ipcRenderer.invoke(chainChannels.stop, project, chainId),
    onEvent: (listener) => subscribe<ChainEvent>(chainChannels.event, listener),
  },
  /** FE-223: its `sessions.start` calls waiting on the user's Allow. */
  paidStarts: {
    list: (project, conductorConversation) =>
      ipcRenderer.invoke(
        paidStartChannels.list,
        project,
        conductorConversation,
      ),
    answer: (project, approvalId, allow) =>
      ipcRenderer.invoke(paidStartChannels.answer, project, approvalId, allow),
  },
};

/** Dictation in the composer: the helper's events, by session. */
const dictation: DesktopDictationApi = {
  supported: () => ipcRenderer.invoke(dictationChannels.supported),
  start: (locale, hints) =>
    ipcRenderer.invoke(dictationChannels.start, locale, hints),
  stop: (session) => ipcRenderer.invoke(dictationChannels.stop, session),
  cancel: (session) => ipcRenderer.invoke(dictationChannels.cancel, session),
  onEvent: (listener) =>
    subscribe<DictationEvent>(dictationChannels.event, listener),
  openMicrophoneSettings: () =>
    ipcRenderer.invoke(dictationChannels.openMicrophoneSettings),
};

/** Whether a project's folder is ready for an agent. A slug, never a path. */
const readiness: DesktopReadinessApi = {
  linkBoard: (slug, replace) =>
    ipcRenderer.invoke(readinessChannels.linkBoard, slug, replace),
  check: (slug) => ipcRenderer.invoke(readinessChannels.check, slug),
  preview: (slug, fix) =>
    ipcRenderer.invoke(readinessChannels.preview, slug, fix),
  apply: (slug, fix, before) =>
    ipcRenderer.invoke(readinessChannels.apply, slug, fix, before),
};

/** What Claude remembers about a project: read-only, by file NAME. */
const memory: DesktopMemoryApi = {
  list: (project) => ipcRenderer.invoke(memoryChannels.list, project),
  read: (project, file) =>
    ipcRenderer.invoke(memoryChannels.read, project, file),
  reveal: (project) => ipcRenderer.invoke(memoryChannels.reveal, project),
  onChange: (listener) =>
    subscribe<MemoryChange>(memoryChannels.changed, listener),
};

/** What a project's agents are told: read-only, by an id main minted. */
const instructions: DesktopInstructionsApi = {
  list: (project) => ipcRenderer.invoke(instructionChannels.list, project),
  read: (project, id) =>
    ipcRenderer.invoke(instructionChannels.read, project, id),
  effective: (project, agent) =>
    ipcRenderer.invoke(instructionChannels.effective, project, agent),
  reveal: (project, id) =>
    ipcRenderer.invoke(instructionChannels.reveal, project, id),
  onChange: (listener) =>
    subscribe<InstructionChange>(instructionChannels.changed, listener),
};

/**
 * The agents' config files, by an id main minted.
 *
 * A write carries the hash of the text it was based on, so it cannot
 * overwrite a change made since that read.
 */
const agentConfig: DesktopAgentConfigApi = {
  list: () => ipcRenderer.invoke(agentConfigChannels.list),
  read: (id) => ipcRenderer.invoke(agentConfigChannels.read, id),
  write: (id, text, baseHash) =>
    ipcRenderer.invoke(agentConfigChannels.write, id, text, baseHash),
  reveal: (id) => ipcRenderer.invoke(agentConfigChannels.reveal, id),
};

/** A project's agent setup: read-only, a slug and an id, never a path. */
const agentSetup: DesktopAgentSetupApi = {
  read: (slug) => ipcRenderer.invoke(agentSetupChannels.read, slug),
  kitMcp: () => ipcRenderer.invoke(agentSetupChannels.kitMcp),
  setKitMcp: (agent, on) =>
    ipcRenderer.invoke(agentSetupChannels.setKitMcp, agent, on),
  chatManagement: () => ipcRenderer.invoke(agentSetupChannels.chatManagement),
  setChatManagement: (on) =>
    ipcRenderer.invoke(agentSetupChannels.setChatManagement, on),
  readGlobal: () => ipcRenderer.invoke(agentSetupChannels.readGlobal),
  open: (slug, id) => ipcRenderer.invoke(agentSetupChannels.open, slug, id),
  reveal: (slug, id) => ipcRenderer.invoke(agentSetupChannels.reveal, slug, id),
  trust: (slug) => ipcRenderer.invoke(agentSetupChannels.trust, slug),
  setTrust: (slug, agent, on) =>
    ipcRenderer.invoke(agentSetupChannels.setTrust, slug, agent, on),
  editMcp: (slug, id, action) =>
    ipcRenderer.invoke(agentSetupChannels.editMcp, slug, id, action),
};

const laneworkMcp: DesktopLaneworkMcpApi = {
  status: () => ipcRenderer.invoke(laneworkMcpChannels.status),
  install: (agent) => ipcRenderer.invoke(laneworkMcpChannels.install, agent),
  remove: (agent) => ipcRenderer.invoke(laneworkMcpChannels.remove, agent),
  auth: (agent) => ipcRenderer.invoke(laneworkMcpChannels.auth, agent),
  login: (agent) => ipcRenderer.invoke(laneworkMcpChannels.login, agent),
  cancelLogin: (agent) =>
    ipcRenderer.invoke(laneworkMcpChannels.cancelLogin, agent),
  setToolset: (agent, toolset) =>
    ipcRenderer.invoke(laneworkMcpChannels.setToolset, agent, toolset),
};

/**
 * The GitHub surface, run through `gh` in main.
 *
 * Nothing here takes a repository. Every read names a PROJECT, and main
 * finds the repo from that project's folder.
 */
const git: DesktopGitApi = {
  account: () => ipcRenderer.invoke(gitChannels.account),
  check: () => ipcRenderer.invoke(gitChannels.check),
  onAccountChange: (listener) =>
    subscribe(gitChannels.accountChanged, listener),
  repo: (slug) => ipcRenderer.invoke(gitChannels.repo, slug),
  selectRepo: (slug, side) =>
    ipcRenderer.invoke(gitChannels.selectRepo, slug, side),
  // NOTE: `refresh` is sent as a boolean, never omitted: the handler validates
  // on argument COUNT, the same rule `board.move` follows.
  pulls: (slug, status, refresh) =>
    ipcRenderer.invoke(gitChannels.pulls, slug, status, refresh === true),
  pull: (slug, number) => ipcRenderer.invoke(gitChannels.pull, slug, number),
  commits: (slug, number) =>
    ipcRenderer.invoke(gitChannels.commits, slug, number),
  commitDiff: (slug, sha) =>
    ipcRenderer.invoke(gitChannels.commitDiff, slug, sha),
  fileText: (slug, path, sha) =>
    ipcRenderer.invoke(gitChannels.fileText, slug, path, sha),
  branches: (slug) => ipcRenderer.invoke(gitChannels.branches, slug),
  changeBase: (slug, number, base) =>
    ipcRenderer.invoke(gitChannels.changeBase, slug, number, base),
  merge: (slug, number, method, headSha) =>
    ipcRenderer.invoke(gitChannels.merge, slug, number, method, headSha),
  review: (slug, number, verdict, body) =>
    ipcRenderer.invoke(gitChannels.review, slug, number, verdict, body),
  activity: (slug, number) =>
    ipcRenderer.invoke(gitChannels.activity, slug, number),
  comment: (slug, number, body) =>
    ipcRenderer.invoke(gitChannels.comment, slug, number, body),
  react: (slug, id, content, on) =>
    ipcRenderer.invoke(gitChannels.react, slug, id, content, on),
  editComment: (slug, id, body) =>
    ipcRenderer.invoke(gitChannels.editComment, slug, id, body),
  deleteComment: (slug, id) =>
    ipcRenderer.invoke(gitChannels.deleteComment, slug, id),
  issues: (slug, refresh) =>
    ipcRenderer.invoke(gitChannels.issues, slug, refresh === true),
  issue: (slug, number) => ipcRenderer.invoke(gitChannels.issue, slug, number),
};

/**
 * The terminal surface.
 *
 * NOTE: The port to the pty host lives HERE and never crosses into the page.
 * The page gets named operations (attach this session, type this, resize to
 * that) and callbacks. It cannot post an arbitrary message to the host, nor
 * reach another channel through the port.
 *
 * The port connects on first use, and again after the host goes away: main
 * says so on `hostExited`, and the next call asks for a fresh port.
 */
function createTerminal(): DesktopTerminalApi {
  const commandListeners = new Set<(command: TerminalCommand) => void>();
  subscribe<TerminalCommand>(terminalChannels.command, (command) => {
    for (const listener of commandListeners) listener(command);
  });
  let port: MessagePort | null = null;
  let connecting: Promise<MessagePort> | null = null;
  const views = new Map<string, TerminalViewHandlers>();
  const changeListeners = new Set<(project: string) => void>();

  const notify = (project: string) => {
    for (const listener of changeListeners) listener(project);
  };
  // Main's own word that a rail changed (FE-153), heard like the host's.
  subscribe<unknown>(terminalChannels.railChanged, (project) => {
    if (typeof project === "string") notify(project);
  });

  const route = (event: MessageEvent) => {
    const message = event.data as TerminalHostMessage | null;
    if (!message || typeof message !== "object") return;
    if (message.t === "changed") return notify(message.project);
    const view = views.get(message.id);
    if (!view) return;
    if (message.t === "snapshot") view.onSnapshot(message.data);
    else if (message.t === "data") view.onData(message.data);
    else if (message.t === "exit") view.onExit(message.code, message.signal);
  };

  const connect = (): Promise<MessagePort> => {
    if (port) return Promise.resolve(port);
    if (connecting) return connecting;
    connecting = new Promise<MessagePort>((resolve, reject) => {
      const onPort = (event: Electron.IpcRendererEvent) => {
        ipcRenderer.off(terminalChannels.port, onPort);
        const [received] = event.ports;
        if (!received) return reject(new Error("No terminal port"));
        received.onmessage = route;
        received.start();
        port = received;
        resolve(received);
      };
      ipcRenderer.on(terminalChannels.port, onPort);
      ipcRenderer.invoke(terminalChannels.connect).catch((error: unknown) => {
        ipcRenderer.off(terminalChannels.port, onPort);
        reject(error);
      });
    }).finally(() => {
      connecting = null;
    });
    return connecting;
  };

  ipcRenderer.on(terminalChannels.hostExited, () => {
    port?.close();
    port = null;
    // The sessions went with the host; the panel re-lists and drops them.
    views.clear();
    notify("*");
  });

  // Every message waits on the same connection, so messages leave in the
  // order they were posted, even while the port is still being set up.
  const post = (message: TerminalClientMessage) => {
    void connect()
      .then((ready) => ready.postMessage(message))
      .catch(() => undefined);
  };

  return {
    list: (project) => ipcRenderer.invoke(terminalChannels.list, project),
    spawn: (project, cols, rows, kind = "shell", resume, card, instance) => {
      const args: unknown[] = [project, cols, rows, kind];
      // NOTE: A card goes sixth, behind an explicit `null` resume, and an
      // instance seventh, behind an explicit `null` card: main counts its
      // arguments, and a hole would read as a resume of `undefined`.
      if (instance !== undefined)
        args.push(resume ?? null, card ?? null, instance);
      else if (card !== undefined) args.push(resume ?? null, card);
      else if (resume !== undefined) args.push(resume);
      return ipcRenderer.invoke(terminalChannels.spawn, ...args);
    },
    spawnAt: (project, cols, rows, path, folder = 0) =>
      ipcRenderer.invoke(
        terminalChannels.spawnAt,
        project,
        cols,
        rows,
        path,
        folder,
      ),
    agentSessions: (project) =>
      ipcRenderer.invoke(terminalChannels.agentSessions, project),
    renameAgentSession: (project, agent, id, name) =>
      ipcRenderer.invoke(
        terminalChannels.agentSessionRename,
        project,
        agent,
        id,
        name,
      ),
    pinAgentSession: (project, agent, id, pinned) =>
      ipcRenderer.invoke(
        terminalChannels.agentSessionPin,
        project,
        agent,
        id,
        pinned,
      ),
    unreadAgentSession: (project, agent, id, unread) =>
      ipcRenderer.invoke(
        terminalChannels.agentSessionUnread,
        project,
        agent,
        id,
        unread,
      ),
    releaseAgentSessionConductor: (project, agent, id) =>
      ipcRenderer.invoke(
        terminalChannels.agentSessionConductor,
        project,
        agent,
        id,
      ),
    deleteAgentSession: (project, agent, id) =>
      ipcRenderer.invoke(
        terminalChannels.agentSessionDelete,
        project,
        agent,
        id,
      ),
    forgetAgentSession: (project, agent, id) =>
      ipcRenderer.invoke(
        terminalChannels.agentSessionForget,
        project,
        agent,
        id,
      ),
    pullAgentSessions: (project, agents) =>
      ipcRenderer.invoke(terminalChannels.agentSessionsPull, project, agents),
    pullAllAgentSessions: (agents) =>
      ipcRenderer.invoke(terminalChannels.agentSessionsPullAll, agents),
    cancelAgentSessionsPull: () =>
      ipcRenderer.invoke(terminalChannels.agentSessionsPullCancel),
    onAgentPullProgress: (listener) =>
      subscribe(terminalChannels.agentPullProgress, listener),
    archiveAgentSession: (project, agent, id) =>
      ipcRenderer.invoke(
        terminalChannels.agentSessionArchive,
        project,
        agent,
        id,
      ),
    archivedAgentSessions: (project) =>
      ipcRenderer.invoke(terminalChannels.agentArchivedSessions, project),
    unarchiveAgentSession: (project, agent, id) =>
      ipcRenderer.invoke(
        terminalChannels.agentSessionUnarchive,
        project,
        agent,
        id,
      ),
    deleteArchivedAgentSession: (project, agent, id) =>
      ipcRenderer.invoke(
        terminalChannels.agentArchivedDelete,
        project,
        agent,
        id,
      ),
    agentSubagent: (project, agent, conversation, sub, run = null) =>
      ipcRenderer.invoke(
        terminalChannels.agentSubagent,
        project,
        agent,
        conversation,
        sub,
        run,
      ),
    agentBackgroundTasks: (project, conversation) =>
      ipcRenderer.invoke(
        terminalChannels.agentBackgroundTasks,
        project,
        conversation,
      ),
    agentTaskOutput: (project, conversation, task) =>
      ipcRenderer.invoke(
        terminalChannels.agentTaskOutput,
        project,
        conversation,
        task,
      ),
    agentStopTask: (project, conversation, task) =>
      ipcRenderer.invoke(
        terminalChannels.agentStopTask,
        project,
        conversation,
        task,
      ),
    ports: (project) => ipcRenderer.invoke(terminalChannels.ports, project),
    stopPort: (project, pid, start) =>
      ipcRenderer.invoke(terminalChannels.stopPort, project, pid, start),
    agentFiles: (project, agent, id) =>
      ipcRenderer.invoke(terminalChannels.agentFiles, project, agent, id),
    agentWorkspace: (project, agent, id) =>
      ipcRenderer.invoke(terminalChannels.agentWorkspace, project, agent, id),
    agentFilesForWorktree: (project) =>
      ipcRenderer.invoke(terminalChannels.agentFilesForWorktree, project),
    onAgentActivity: (listener) =>
      subscribe(terminalChannels.agentActivity, listener),
    codexUsage: (project) =>
      ipcRenderer.invoke(terminalChannels.codexUsage, project),
    usageHistory: () => ipcRenderer.invoke(terminalChannels.usageHistory),
    reopenOffer: () => ipcRenderer.invoke(terminalChannels.reopenOffer),
    reopenDone: () => ipcRenderer.invoke(terminalChannels.reopenDone),
    refreshClaudeUsage: () =>
      ipcRenderer.invoke(terminalChannels.refreshClaudeUsage),
    refreshCodexUsage: (force) =>
      ipcRenderer.invoke(terminalChannels.refreshCodexUsage, force),
    refreshAntigravityUsage: (force) =>
      ipcRenderer.invoke(terminalChannels.refreshAntigravityUsage, force),
    consumeCodexReset: (creditId) =>
      ipcRenderer.invoke(terminalChannels.consumeCodexReset, creditId),
    agentFacts: (project, agent, id) =>
      ipcRenderer.invoke(terminalChannels.agentFacts, project, agent, id),
    agentUsage: (project) =>
      ipcRenderer.invoke(terminalChannels.agentUsage, project),
    onAgentWritten: (listener) =>
      subscribe(terminalChannels.agentWritten, listener),
    agents: () => ipcRenderer.invoke(terminalChannels.agents),
    kill: (id) => ipcRenderer.invoke(terminalChannels.kill, id),
    reorder: (project, ids) =>
      ipcRenderer.invoke(terminalChannels.reorder, project, ids),
    attach: (id, cols, rows, handlers) => {
      views.set(id, handlers);
      post({ t: "attach", id, cols, rows });
      return () => {
        if (views.get(id) !== handlers) return;
        views.delete(id);
        post({ t: "detach", id });
      };
    },
    input: (id, data) => post({ t: "input", id, data }),
    pathForFile: (file) => webUtils.getPathForFile(file),
    resize: (id, cols, rows) => post({ t: "resize", id, cols, rows }),
    onChange: (listener) => {
      changeListeners.add(listener);
      return () => {
        changeListeners.delete(listener);
      };
    },
    onCommand: (listener) => {
      commandListeners.add(listener);
      return () => {
        commandListeners.delete(listener);
      };
    },
  };
}

/**
 * The projects surface: projects, their boards and their linked folders.
 *
 * Every board call is addressed by the cloud project id, never the slug.
 */
const projects: DesktopProjectsApi = {
  load: () => ipcRenderer.invoke(projectChannels.load),
  // NOTE: The cloud project id, not the slug: every board call is
  // addressed by it.
  select: (id) => ipcRenderer.invoke(projectChannels.select, id),
  icon: (projectId, iconKey) =>
    ipcRenderer.invoke(projectChannels.icon, projectId, iconKey),
  // The NAME a human typed; main derives the slug the service demands. The
  // folders are pick IDS, primary first. Main resolves them to paths it
  // handed out itself, so no path ever travels this way.
  create: (name, folders, destination) =>
    ipcRenderer.invoke(
      projectChannels.createProject,
      name,
      folders ?? [],
      destination,
    ),
  // NOTE: By cloud ID, never the slug. A uuid matches the service's slug
  // shape, so only the service, not anything here, would catch a mix-up.
  rename: (id, name) =>
    ipcRenderer.invoke(projectChannels.renameProject, id, name),
  setAvatar: (id, avatar) =>
    ipcRenderer.invoke(projectChannels.setProjectAvatar, id, avatar),
  reorder: (ids) => ipcRenderer.invoke(projectChannels.reorderProjects, ids),
  // NOTE: By ID for the service and by SLUG for this machine, and both must
  // travel. The machine surface deletes by cloud id (it refuses a slug with
  // a 400), while the folder link main drops afterwards is keyed by slug.
  remove: (id, slug) =>
    ipcRenderer.invoke(projectChannels.deleteProject, id, slug),
  // NOTE: Always two arguments, the repo null when none was chosen, so main
  // checks one shape.
  syncToCloud: (localId, repo) =>
    ipcRenderer.invoke(projectChannels.syncToCloud, localId, repo ?? null),
  syncRepos: (localId) =>
    ipcRenderer.invoke(projectChannels.syncRepos, localId),
  syncCancel: (localId) =>
    ipcRenderer.invoke(projectChannels.syncCancel, localId),
  syncStatuses: () => ipcRenderer.invoke(projectChannels.syncStatuses),
  onSyncStatus: (listener) => subscribe(projectChannels.syncStatus, listener),
  exportToLocal: (projectId) =>
    ipcRenderer.invoke(projectChannels.exportToLocal, projectId),
  onLocalChange: (listener) =>
    subscribe(projectChannels.localChanged, listener),
  board: {
    load: (projectId, query) =>
      ipcRenderer.invoke(projectChannels.board, projectId, query),
    more: (projectId, query, group, cursor) =>
      ipcRenderer.invoke(projectChannels.more, projectId, query, group, cursor),
    stats: (projectId, query) =>
      ipcRenderer.invoke(projectChannels.stats, projectId, query),
    presence: (projectId) =>
      ipcRenderer.invoke(projectChannels.presence, projectId),
    checkpoint: (projectId, cardId) =>
      ipcRenderer.invoke(projectChannels.checkpoint, projectId, cardId),
    staleVerify: (projectId, cardId) =>
      ipcRenderer.invoke(projectChannels.staleVerify, projectId, cardId),
    card: (projectId, cardId) =>
      ipcRenderer.invoke(projectChannels.card, projectId, cardId),
    lookup: (projectId, taskId) =>
      ipcRenderer.invoke(projectChannels.lookup, projectId, taskId),
    search: (projectId, query) =>
      ipcRenderer.invoke(projectChannels.search, projectId, query),
    update: (projectId, cardId, patch, revision) =>
      ipcRenderer.invoke(
        projectChannels.update,
        projectId,
        cardId,
        patch,
        revision,
      ),
    // NOTE: `placement` is sent as `null` when absent, never omitted. The
    // handler validates on argument COUNT, and the sender check cannot
    // state a rule for a call that sends four arguments one time and five
    // the next. `reason` (BE-23) follows the same rule, so it is always five.
    move: (projectId, cardId, columnKey, placement, reason) =>
      ipcRenderer.invoke(
        projectChannels.move,
        projectId,
        cardId,
        columnKey,
        placement ?? null,
        reason ?? null,
      ),
    changes: (projectId, since) =>
      ipcRenderer.invoke(projectChannels.changes, projectId, since),
    toggle: (projectId, cardId, key, checked, revision) =>
      ipcRenderer.invoke(
        projectChannels.toggle,
        projectId,
        cardId,
        key,
        checked,
        revision,
      ),
    setChecklist: (projectId, cardId, items, revision) =>
      ipcRenderer.invoke(
        projectChannels.setChecklist,
        projectId,
        cardId,
        items,
        revision,
      ),
    // NOTE: `cursor` is sent as `null` when absent, never omitted, as `move`
    // does with placement: the handler validates on argument COUNT.
    activity: (projectId, cardId, cursor) =>
      ipcRenderer.invoke(
        projectChannels.activity,
        projectId,
        cardId,
        cursor ?? null,
      ),
    comment: (projectId, cardId, body) =>
      ipcRenderer.invoke(projectChannels.comment, projectId, cardId, body),
    editComment: (projectId, cardId, commentId, body) =>
      ipcRenderer.invoke(
        projectChannels.commentEdit,
        projectId,
        cardId,
        commentId,
        body,
      ),
    deleteComment: (projectId, cardId, commentId) =>
      ipcRenderer.invoke(
        projectChannels.commentDelete,
        projectId,
        cardId,
        commentId,
      ),
    subscribe: (projectId, cardId, subscribed) =>
      ipcRenderer.invoke(
        projectChannels.subscribe,
        projectId,
        cardId,
        subscribed,
      ),
    favorite: (projectId, cardId, favorite) =>
      ipcRenderer.invoke(projectChannels.favorite, projectId, cardId, favorite),
    // NOTE: A file REFERENCE (a path or a URL), never bytes or a handle.
    // Main does not open what is named here; the service stores the string.
    attach: (projectId, cardId, file) =>
      ipcRenderer.invoke(projectChannels.attach, projectId, cardId, file),
    detach: (projectId, cardId, attachmentId) =>
      ipcRenderer.invoke(
        projectChannels.detach,
        projectId,
        cardId,
        attachmentId,
      ),
    create: (projectId, draft) =>
      ipcRenderer.invoke(projectChannels.create, projectId, draft),
    archive: (projectId, cardId) =>
      ipcRenderer.invoke(projectChannels.archive, projectId, cardId),
    purge: (projectId, slug) =>
      ipcRenderer.invoke(projectChannels.purge, projectId, slug),
    importPreview: (projectId) =>
      ipcRenderer.invoke(projectChannels.importPreview, projectId),
    importRun: (projectId) =>
      ipcRenderer.invoke(projectChannels.importRun, projectId),
    importSeal: (projectId) =>
      ipcRenderer.invoke(projectChannels.importSeal, projectId),
  },
  // NOTE: Keyed by SLUG, not by the project id: an older service has no
  // id, and that is the very screen this surface serves.
  folder: {
    state: (slug) => ipcRenderer.invoke(projectChannels.folderState, slug),
    choose: () => ipcRenderer.invoke(projectChannels.folderChoose),
    // Pick ids, never paths: main reads only folders a person chose.
    origins: (ids) => ipcRenderer.invoke(projectChannels.folderOrigins, ids),
    // FE-106: the path is read here, from a File the OS dropped. A script's
    // own `new File(...)` answers "", and is left out.
    drop: (files) =>
      ipcRenderer.invoke(
        projectChannels.folderDrop,
        files.map((file) => webUtils.getPathForFile(file)).filter(Boolean),
      ),
    list: (slug) => ipcRenderer.invoke(projectChannels.folderList, slug),
    roots: (slug) => ipcRenderer.invoke(projectChannels.folderRoots, slug),
    link: (slug, folders) =>
      ipcRenderer.invoke(projectChannels.folderLink, slug, folders),
    pick: (slug) => ipcRenderer.invoke(projectChannels.folderPick, slug),
    forget: (slug) => ipcRenderer.invoke(projectChannels.folderForget, slug),
    // NOTE: Always one argument, a slug or null: main checks the count.
    relinkFind: (slug) =>
      ipcRenderer.invoke(projectChannels.folderRelinkFind, slug ?? null),
    relinkApply: (scan, picks) =>
      ipcRenderer.invoke(projectChannels.folderRelinkApply, scan, picks),
    reveal: (slug) => ipcRenderer.invoke(projectChannels.folderReveal, slug),
  },
};

/**
 * Content search (FE-149): a project's folder by slug and folder index, and
 * the agents' transcripts. Main runs ripgrep; the page gets matches. FE-151
 * adds fuzzy file finding and structural search, on the same terms.
 *
 * NOTE: `folder` and `opts` are sent as `null` and `{}` when absent, never
 * omitted: a handler that checks its argument count sees the same count
 * every time.
 */
const fsSearch: DesktopFsSearchApi = {
  searchText: (slug, folder, query, opts) =>
    ipcRenderer.invoke(
      fsSearchChannels.text,
      slug,
      folder ?? null,
      query,
      opts ?? {},
    ),
  searchSessions: (query, opts) =>
    ipcRenderer.invoke(fsSearchChannels.sessions, query, opts ?? {}),
  // FE-151: `limit` is sent as `null` when absent, for the same reason.
  findFiles: (slug, folder, query, limit) =>
    ipcRenderer.invoke(
      fsSearchChannels.files,
      slug,
      folder ?? null,
      query,
      limit ?? null,
    ),
  searchStructural: (slug, folder, pattern, opts) =>
    ipcRenderer.invoke(
      fsSearchChannels.structural,
      slug,
      folder ?? null,
      pattern,
      opts ?? {},
    ),
};

/** Permission rules (FE-165). */
const permissions: DesktopPermissionsApi = {
  list: (project) => ipcRenderer.invoke(permissionsChannels.list, project),
  save: (project, rule) =>
    ipcRenderer.invoke(permissionsChannels.save, project, rule),
  remove: (project, id) =>
    ipcRenderer.invoke(permissionsChannels.remove, project, id),
  audit: (project) => ipcRenderer.invoke(permissionsChannels.audit, project),
  onChange: (listener) =>
    subscribe<PermissionsEvent>(permissionsChannels.changed, listener),
  suggest: (project, conversation, requestId) =>
    ipcRenderer.invoke(
      permissionsChannels.suggest,
      project,
      conversation,
      requestId,
    ),
  allowCard: (project, conversation, requestId) =>
    ipcRenderer.invoke(
      permissionsChannels.allowCard,
      project,
      conversation,
      requestId,
    ),
};

/** FE-235: a Bash card's `git add` preview: three ids, nothing else. */
const permissionPreview: DesktopPermissionPreviewApi = {
  adds: (project, conversation, requestId) =>
    ipcRenderer.invoke(
      permissionPreviewChannels.adds,
      project,
      conversation,
      requestId,
    ),
};

/** The autonomy dial (PD-08): a project slug and its settings, nothing else. */
const autonomy: DesktopAutonomyApi = {
  get: (project) => ipcRenderer.invoke(autonomyChannels.get, project),
  set: (project, settings) =>
    ipcRenderer.invoke(autonomyChannels.set, project, settings),
  onChanged: (listener) =>
    subscribe<AutonomyEvent>(autonomyChannels.changed, listener),
};

/**
 * The project's Assistant (FE-206): a project slug, a policy, an item id.
 * Main checks every value; nothing here names a folder or a command.
 */
const assistant: DesktopAssistantApi = {
  get: (project) => ipcRenderer.invoke(assistantChannels.get, project),
  getPolicy: (project) =>
    ipcRenderer.invoke(assistantChannels.policyGet, project),
  setPolicy: (project, policy) =>
    ipcRenderer.invoke(assistantChannels.policySet, project, policy),
  attention: (project) =>
    ipcRenderer.invoke(assistantChannels.attentionList, project),
  resolveAttention: (project, resolution) =>
    ipcRenderer.invoke(assistantChannels.attentionResolve, project, resolution),
  activity: (project, limit, before) =>
    before !== undefined
      ? ipcRenderer.invoke(
          assistantChannels.activityList,
          project,
          limit ?? null,
          before,
        )
      : limit === undefined
        ? ipcRenderer.invoke(assistantChannels.activityList, project)
        : ipcRenderer.invoke(assistantChannels.activityList, project, limit),
  activitySince: (project) =>
    ipcRenderer.invoke(assistantChannels.activitySince, project),
  markSeen: (project) =>
    ipcRenderer.invoke(assistantChannels.activitySeen, project),
  getRhythm: (project) =>
    ipcRenderer.invoke(assistantChannels.rhythmGet, project),
  setRhythm: (project, rhythm) =>
    ipcRenderer.invoke(assistantChannels.rhythmSet, project, rhythm),
  days: (project) => ipcRenderer.invoke(assistantChannels.days, project),
  onChanged: (listener) =>
    subscribe<AssistantEvent>(assistantChannels.changed, listener),
};

/**
 * Connectors (FE-166): the MCP servers an agent reaches from a project. A
 * project slug and an agent name only; main finds the folder. `DesktopApi`
 * gains `connectors` with the shared contract.
 */
const connectors: DesktopConnectorsApi = {
  inventory: (project, agent) =>
    ipcRenderer.invoke(connectorsChannels.inventory, project, agent),
  refresh: (project, agent) =>
    ipcRenderer.invoke(connectorsChannels.refresh, project, agent),
};

const broadcast: DesktopBroadcastApi = {
  getState: () => ipcRenderer.invoke(broadcastChannels.getState),
  setEnabled: (enabled) =>
    ipcRenderer.invoke(broadcastChannels.setEnabled, enabled),
  onChanged: (listener) => subscribe(broadcastChannels.changed, listener),
  onContextChanged: (listener) =>
    subscribe(
      broadcastChannels.contextChanged,
      listener as (value: BroadcastMachineContext) => void,
    ),
};

const desktop: DesktopApi = {
  getAppInfo: () => ipcRenderer.invoke(channels.appInfo),
  setTheme: (source) => ipcRenderer.invoke(channels.setTheme, source),
  onThemeChange: (listener) => subscribe(channels.themeChanged, listener),
  onViewCommand: (listener) => subscribe(channels.viewCommand, listener),
  zoomFactor: () => webFrame.getZoomFactor(),
  setZoomFactor: (factor) => {
    if (Number.isFinite(factor) && factor > 0) webFrame.setZoomFactor(factor);
  },
  auth,
  projects,
  git,
  worktree,
  terminal: createTerminal(),
  conversation,
  dictation,
  notifications,
  notificationHistory,
  attention,
  metrics,
  mobile,
  storage,
  reports,
  routines,
  updater,
  handoff,
  readiness,
  harness,
  memory,
  instructions,
  agentSetup,
  agentConfig,
  laneworkMcp,
  orchestration,
  jev,
  leads,
  conductors,
  fsSearch,
  permissions,
  permissionPreview,
  connectors,
  autonomy,
  assistant,
  broadcast,
};
contextBridge.exposeInMainWorld("desktop", desktop);
