import type { DesktopAgentConfigApi } from "./agent-config";
import type { DesktopAgentSetupApi } from "./agent-setup";
import type { DesktopAssistantApi } from "./assistant";
import type { DesktopAuthApi, DesktopLaneworkMcpApi } from "./auth";
import type { DesktopAutonomyApi } from "./autonomy";
import type { DesktopBroadcastApi } from "./broadcast";
import type { DesktopConductorsApi } from "./conductor-sessions";
import type { DesktopConnectorsApi } from "./connectors";
import type { DesktopConversationApi } from "./conversation";
import type { DesktopDictationApi } from "./dictation";
import type { DesktopFsSearchApi } from "./fs-search";
import type { DesktopGitApi } from "./git";
import type { DesktopHandoffApi } from "./handoff";
import type { DesktopHarnessApi } from "./harness";
import type { DesktopInstructionsApi } from "./instructions";
import type { DesktopMemoryApi } from "./memory";
import type { DesktopMetricsApi } from "./metrics";
import type { DesktopMobileApi } from "./mobile-settings";
import type { DesktopNotificationHistoryApi } from "./notification-history";
import type { DesktopNotificationsApi } from "./notifications";
import type {
  DesktopJevApi,
  DesktopLeadsApi,
  DesktopOrchestrationApi,
} from "./orchestration";
import type { DesktopPermissionPreviewApi } from "./permission-preview";
import type { DesktopPermissionsApi } from "./permissions";
import type { DesktopProjectsApi } from "./projects";
import type { DesktopReadinessApi } from "./readiness";
import type { DesktopReportsApi } from "./reports";
import type { DesktopRoutinesApi } from "./routines";
import type { DesktopStorageApi } from "./storage";
import type { DesktopTerminalApi } from "./terminal";
import type { DesktopUpdaterApi } from "./updater";
import type { DesktopWorktreeApi } from "./worktree";

/** What needs the person: the dock badge and the menu bar (FE-136/D6). */
export const attentionChannels = {
  /** Renderer → main: the run's report was opened, so it stops counting. */
  markReportSeen: "attention:mark-report-seen",
  /** Renderer → main: the proposals now awaiting approval, replacing the last. */
  setProposals: "attention:set-proposals",
} as const;

/** A proposal card waiting for the user's approval, in its lead's chat. */
export interface AttentionProposal {
  id: string;
  project: string;
  /** The lead's conversation, where the card is. */
  conversation: string;
  title: string;
}

export interface DesktopAttentionApi {
  /**
   * Mark a run's report seen: it leaves the attention count and the menu bar.
   * Call it when the user opens the run.
   */
  markReportSeen: (project: string, runId: string) => Promise<void>;
  /** Tell main which proposals await approval; an empty list clears them. */
  setProposals: (proposals: AttentionProposal[]) => Promise<void>;
}

export const channels = {
  appInfo: "app:get-info",
  setTheme: "app:set-theme",
  themeChanged: "app:theme-changed",
  /** Main → renderer: a View-menu command for the window's layout. */
  viewCommand: "app:view-command",
} as const;

/** What the View menu can ask of the window's layout. */
export type ViewCommand = "toggle-sidebar" | "open-settings";

/**
 * Which appearance the window should follow.
 *
 * The same three values Electron's `nativeTheme.themeSource` takes: main hands
 * this straight to it, so there is nothing to translate and no fourth state to
 * reconcile.
 */
export const THEME_SOURCES = ["system", "light", "dark"] as const;
export type ThemeSource = (typeof THEME_SOURCES)[number];

export function isThemeSource(value: unknown): value is ThemeSource {
  return THEME_SOURCES.includes(value as ThemeSource);
}
/**
 * Which build of the app runs.
 *
 * `preview` is a packaged dev build (`X.Y.Z-preview-YYYYMMDDHHmm`), installed as
 * "Lanework (Preview)" beside the release. It keeps its own app home and
 * userData, and never writes the agents' config: the release app owns the
 * Lanework MCP entry, the hooks and the folder trust. Everything else,
 * `bun run dev` and the test suite included, is `release`.
 */
export type AppChannel = "release" | "preview";

/** What the Preview answers to any write into the agents' own config. */
export const PREVIEW_AGENT_SETUP_REFUSAL =
  "The Lanework release app manages agent setup; this Preview build does not change it.";

export interface AppInfo {
  /** The name the app shows: "Lanework", or "Lanework (Preview)". */
  name: string;
  version: string;
  platform: string;
  channel: AppChannel;
}
export interface DesktopApi {
  getAppInfo: () => Promise<AppInfo>;
  /**
   * Switch the native theme and answer with whether the window is now dark.
   *
   * NOTE: Main RESOLVES the theme; the renderer must not.
   * `prefers-color-scheme` does NOT follow `nativeTheme.themeSource` in this
   * Electron build. Verified: `themeSource` read back "dark" and
   * `shouldUseDarkColors` true while the renderer's media query still said
   * light. So the answer travels over IPC, and {@link onThemeChange} carries
   * later ones.
   */
  setTheme: (source: ThemeSource) => Promise<boolean>;
  /** Fires when the resolved theme changes, including from the OS. */
  onThemeChange: (listener: (dark: boolean) => void) => () => void;
  /** View › Toggle Sidebar (⌘B), and whatever else the View menu grows. */
  onViewCommand: (listener: (command: ViewCommand) => void) => () => void;
  /**
   * The page's zoom, as Electron holds it (1 is 100%).
   *
   * NOTE: Asked of Electron, not worked out from `outerWidth / innerWidth`.
   * The two update at different moments while the window is resized, so the
   * ratio wobbles by a few percent on every step of a drag and moves
   * everything placed by it.
   */
  zoomFactor: () => number;
  /** Set the page's zoom factor (1 is 100%). */
  setZoomFactor: (factor: number) => void;
  auth: DesktopAuthApi;
  projects: DesktopProjectsApi;
  git: DesktopGitApi;
  /** The project's local repository: changes, commits, history. */
  worktree: DesktopWorktreeApi;
  /** Search by content: a project's files (⌘⇧F) and past chats (FE-149). */
  fsSearch: DesktopFsSearchApi;
  terminal: DesktopTerminalApi;
  /** A Claude conversation as a chat, and its composer. */
  conversation: DesktopConversationApi;
  /** Speech to text for the composer, on the Mac. */
  dictation: DesktopDictationApi;
  /**
   * Settings → Notifications, each project's mutes (FE-201), and where a
   * clicked one leads.
   */
  notifications: DesktopNotificationsApi;
  /** The Inbox: toasts, island content and OS notifications (FE-200). */
  notificationHistory: DesktopNotificationHistoryApi;
  /** The attention count's dock badge and menu bar list (FE-136/D6). */
  attention: DesktopAttentionApi;
  /** Settings → About: the resource log, off until switched on (FE-115). */
  metrics: DesktopMetricsApi;
  /** Settings → Mobile: the opt-in gateway a phone pairs with (BE-39). */
  mobile: DesktopMobileApi;
  /** Settings → Storage: the app folder's size, and clearing its cache. */
  storage: DesktopStorageApi;
  /** Agent runs on a schedule, and their history (FE-99). */
  reports: DesktopReportsApi;
  routines: DesktopRoutinesApi;
  /** A project's autonomy dial for agents handed a card (PD-08). */
  autonomy: DesktopAutonomyApi;
  /** The project's Assistant, its policy, attention and activity (FE-206). */
  assistant: DesktopAssistantApi;
  /** Updates from GitHub Releases, and What's New after one (INF-11). */
  updater: DesktopUpdaterApi;
  /** Settings → Agents: the checkpoint hook for Claude Code. */
  handoff: DesktopHandoffApi;
  /** Whether a project's folder is ready for an agent to work its board. */
  readiness: DesktopReadinessApi;
  harness: DesktopHarnessApi;
  /** What Claude Code remembers about a project, read-only. */
  memory: DesktopMemoryApi;
  /** What a project's agents are told, read-only. */
  instructions: DesktopInstructionsApi;
  /** What Claude Code and Codex load in a project's folder, read-only. */
  agentSetup: DesktopAgentSetupApi;
  /** The user's own Claude Code and Codex config files, edited. */
  agentConfig: DesktopAgentConfigApi;
  /**
   * The `lanework` MCP entry in Claude Code and Codex, local or cloud
   * (FE-52/D8).
   */
  laneworkMcp: DesktopLaneworkMcpApi;
  /** A lead conversation's runs of worker agents (FE-87). */
  orchestration: DesktopOrchestrationApi;
  /** Jev, the judge for bounded questions on the way (FE-87). */
  jev: DesktopJevApi;
  /** Team lead presets for `/orchestrate` (FE-88). */
  leads: DesktopLeadsApi;
  /** Stop on a conductor's rail row: every engine it still runs. */
  conductors: DesktopConductorsApi;
  /** Always-allow / Ask-first rules for agent permission requests (FE-165). */
  permissions: DesktopPermissionsApi;
  /** FE-235: what a Bash card's `git add` would stage; read-only. */
  permissionPreview: DesktopPermissionPreviewApi;
  /** FE-247: Broadcast mode (render-time masking of sensitive info). */
  broadcast: DesktopBroadcastApi;
  /** The MCP servers each agent reaches, per conductor (FE-166). */
  connectors: DesktopConnectorsApi;
}
