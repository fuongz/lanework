// Harness instances (FE-197, after FE-195): each account of Claude Code or
// Codex is its own harness, "Claude Code - Personal", and every conversation
// picks the instance it runs on. There is no app-wide active account.
//
// NOTE: An instance is a base harness plus a profile folder. The folder
// holds ONLY what must stay per account (the credential and its kin); every
// other entry links to the harness's default home, so a conversation started
// on one instance resumes on another. The default home itself is the
// harness's default instance, whose id is the harness's name; it is never
// moved or rewritten. Only labels, ids and folders cross to the renderer,
// never a token.
import type { HarnessAccount, HarnessAgent } from "./harness";
import type { KeptTab, RestartedTab } from "./terminal";
import type { ForecastWindow } from "./usage-forecast";

/**
 * A harness that can have instances.
 *
 * Which ones really do is main's registry (`electron/main/accounts/registry.ts`);
 * {@link InstancesList} names them.
 */
export type AccountHarness = HarnessAgent;

/** What each harness is called on its own: its default instance's name. */
export const HARNESS_NAMES: Record<AccountHarness, string> = {
  claude: "Claude Code",
  codex: "Codex",
  opencode: "OpenCode",
  antigravity: "Antigravity",
};

/** The id of a harness's default instance (its own home): its name. */
export function defaultInstanceId(harness: AccountHarness): string {
  return harness;
}

/**
 * The label the default instance carries. Its display name is the plain
 * harness name ({@link HARNESS_NAMES}).
 */
export const DEFAULT_PROFILE_LABEL = "Default";

/**
 * @deprecated FE-195's id of every Default profile. Read back from an older
 *   store as the harness's default instance; never handed out any more.
 */
export const DEFAULT_PROFILE_ID = "default";

/** The longest label kept, in characters. */
export const PROFILE_LABEL_MAX = 80;

/** What an instance id looks like: a default's harness name, or one main minted. */
const INSTANCE_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;

export function isInstanceId(value: unknown): value is string {
  return typeof value === "string" && INSTANCE_ID.test(value);
}

/**
 * A label cut to one trimmed line of at most {@link PROFILE_LABEL_MAX}.
 *
 * @returns null when nothing is left.
 */
export function cleanProfileLabel(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const line = Array.from(value, (char) =>
    char < " " || char === "\u007f" ? " " : char,
  )
    .join("")
    .trim();
  return line ? line.slice(0, PROFILE_LABEL_MAX) : null;
}

/** "Claude Code - Personal"; the plain harness name for the default. */
export function instanceDisplayName(
  harness: AccountHarness,
  label: string,
  isDefault: boolean,
): string {
  return isDefault
    ? HARNESS_NAMES[harness]
    : `${HARNESS_NAMES[harness]} - ${label}`;
}

/** One instance of one harness: an account, run from its own folder. */
export interface HarnessInstance {
  /** The harness's name for its default instance; else an id main minted. */
  id: string;
  harness: AccountHarness;
  /** What the user calls it: "Personal". "Default" for the default. */
  label: string;
  /** "Claude Code - Personal"; "Claude Code" for the default. */
  displayName: string;
  /** The harness's own home, never moved or rewritten. */
  isDefault: boolean;
  /**
   * Its folder: the default home for the default, else under the app's data.
   *
   * NOTE: The literal path, never a realpath: Claude names its Keychain
   * entry after it.
   */
  dir: string;
}

/** Every instance, and the one each harness's new conversations start on. */
export interface InstancesList {
  /** Per harness the default first, then the rest in the order added. */
  instances: HarnessInstance[];
  /**
   * The instance last picked for each harness that has instances: what a
   * new conversation of it starts on unless it names another.
   */
  lastPicked: Partial<Record<AccountHarness, string>>;
}

/** Who an instance is signed in as: the harness's own labels (email/org/plan). */
export type AccountLabels = HarnessAccount;

/** `add`: a new, signed-out instance. */
export interface InstanceAddRequest {
  harness: AccountHarness;
  label: string;
}

/** Names one instance. */
export interface InstanceRef {
  id: string;
}

/** `rename`: a new label for one instance (never the default). */
export interface InstanceRenameRequest extends InstanceRef {
  label: string;
}

/**
 * A conversation that runs on an instance.
 *
 * - `tab`: an agent tab, by its terminal id. Changing it stops the tab and
 *   starts a new one resuming its conversation on the new instance.
 * - `chat`: a chat (the composer, a conductor, a session, a chain step, a
 *   run worker), by its project and conversation id. Its engine restarts on
 *   the new instance before its next turn.
 * - `routine`: a routine, by id: each of its runs starts on that instance.
 */
export type InstanceTarget =
  | { kind: "tab"; id: string }
  | {
      kind: "chat";
      project: string;
      conversation: string;
      harness: AccountHarness;
    }
  | { kind: "routine"; id: string; harness: AccountHarness };

/** `setConversationInstance`. */
export interface InstanceSwitchRequest {
  target: InstanceTarget;
  instanceId: string;
}

/** What changing a conversation's instance did. */
export interface InstanceSwitch {
  instance: HarnessInstance;
  /** A tab that was replaced by one resuming it on the instance. */
  restarted: RestartedTab | null;
  /** A tab that stays on its old instance, and why. */
  kept: KeptTab | null;
}

/**
 * What `startLogin` ran in Terminal, to show beside it.
 *
 * NOTE: Main chose every part of it from the instance; the renderer named
 * only the instance.
 */
export interface InstanceLoginCommand extends InstanceRef {
  harness: AccountHarness;
  file: string;
  args: string[];
  /** Empty for the default: its home is the CLI's own. */
  env: Record<string, string>;
  /** The whole line, shell-quoted, as Terminal shows it. */
  line: string;
}

/** One quota window of an instance: how full it is and when it resets. */
export interface AccountWindow {
  /** 0–100. */
  usedPercent: number;
  /** Epoch ms; null when the source does not say. */
  resetsAt: number | null;
}

/**
 * An instance's quota windows, read inside main with its own credential.
 *
 * NOTE: Percentages and times only; the credential never leaves main.
 */
export interface InstanceQuota {
  id: string;
  /** Not signed in: no windows are read. */
  signedIn: boolean;
  /** Each window as read; absent where it could not be read. */
  windows: Partial<Record<ForecastWindow, AccountWindow>>;
  /** When it was read, epoch ms. */
  at: number;
}

export const instanceChannels = {
  list: "instances:list",
  add: "instances:add",
  rename: "instances:rename",
  remove: "instances:remove",
  probe: "instances:probe",
  startLogin: "instances:start-login",
  quota: "instances:quota",
  setConversationInstance: "instances:set-conversation",
  conversationInstance: "instances:conversation",
  lastPicked: "instances:last-picked",
  setLastPicked: "instances:set-last-picked",
  /** Main → renderer: an instance was added, renamed or removed, or picked. */
  changed: "instances:changed",
} as const;

export interface DesktopInstancesApi {
  list: () => Promise<InstancesList>;
  add: (request: InstanceAddRequest) => Promise<HarnessInstance>;
  /** The default instance cannot be renamed: it is named after its harness. */
  rename: (request: InstanceRenameRequest) => Promise<HarnessInstance>;
  /** Deletes the instance's folder only; the default cannot be removed. */
  remove: (ref: InstanceRef) => Promise<InstancesList>;
  /** Who the instance is signed in as. */
  probe: (ref: InstanceRef) => Promise<AccountLabels>;
  /** Sign the instance in, in Terminal. */
  startLogin: (ref: InstanceRef) => Promise<InstanceLoginCommand>;
  /** The instance's quota, read on demand and cached briefly in main. */
  quota: (ref: InstanceRef) => Promise<InstanceQuota>;
  /**
   * Move a conversation to another instance of its harness. Also makes it
   * the harness's last picked instance.
   */
  setConversationInstance: (
    request: InstanceSwitchRequest,
  ) => Promise<InstanceSwitch>;
  /**
   * The instance a conversation runs on: its own, else the default. Null
   * for a harness without instances (OpenCode) or a tab that is gone.
   */
  conversationInstance: (request: {
    target: InstanceTarget;
  }) => Promise<HarnessInstance | null>;
  /** What a new conversation of `harness` starts on. */
  lastPicked: (request: {
    harness: AccountHarness;
  }) => Promise<HarnessInstance>;
  /** Remember `id` as its harness's pick for new conversations. */
  setLastPicked: (ref: InstanceRef) => Promise<InstancesList>;
  onChanged: (listener: (list: InstancesList) => void) => () => void;
}

// ─── Antigravity sign-in (BE-25) ────────────────────────────────────────────

/**
 * How an Antigravity instance signs in (BE-25/D6): a Google account, Gemini
 * Enterprise, a Gemini API key, or Agent Platform (Vertex).
 *
 * The browser ones (`google`, `enterprise`) run `agy acp --login`; the other
 * two hand a key to agy as `GEMINI_API_KEY` / `GOOGLE_API_KEY`.
 */
export const ANTIGRAVITY_AUTH_METHODS = [
  "google",
  "enterprise",
  "api-key",
  "vertex",
] as const;
export type AntigravityAuthMethod = (typeof ANTIGRAVITY_AUTH_METHODS)[number];

export const ANTIGRAVITY_AUTH_LABELS: Record<AntigravityAuthMethod, string> = {
  google: "Google account",
  enterprise: "Gemini Enterprise",
  "api-key": "Gemini API key",
  vertex: "Agent Platform (Vertex)",
};

/** Whether `method` signs in through the browser rather than with a key. */
export function antigravityAuthUsesBrowser(
  method: AntigravityAuthMethod,
): boolean {
  return method === "google" || method === "enterprise";
}

export function isAntigravityAuthMethod(
  value: unknown,
): value is AntigravityAuthMethod {
  return (
    typeof value === "string" &&
    (ANTIGRAVITY_AUTH_METHODS as readonly string[]).includes(value)
  );
}
