// What Settings › Agents and main say to each other about Antigravity's
// install and sign-in (BE-25/D6, D9): the contract only, no I/O.
//
// NOTE: A new file, not an edit of `shared/desktop.ts`: stream W2 may not
// touch the W0 files. The lead may fold `DesktopAntigravityApi` into
// `DesktopApi` as `antigravity`; the preload already builds it.
import type { AntigravityAuthMethod } from "./accounts";
import type { AgentModel } from "./conversation";
import { compareVersions } from "./harness";

export const antigravityChannels = {
  state: "antigravity:state",
  models: "antigravity:models",
  installScript: "antigravity:install-script",
  cancelInstall: "antigravity:cancel-install",
  signInStatus: "antigravity:sign-in-status",
  startLogin: "antigravity:start-login",
  submitCode: "antigravity:submit-code",
  cancelLogin: "antigravity:cancel-login",
  saveCredentials: "antigravity:save-credentials",
  signOut: "antigravity:sign-out",
  mcpPrefs: "antigravity:mcp-prefs",
  setMcpPref: "antigravity:set-mcp-pref",
  /** Main → renderer: the install state changed. Carries `AgyState`. */
  changed: "antigravity:changed",
  /** Main → renderer: a sign-in changed. Carries `AgyLoginView`. */
  loginChanged: "antigravity:login-changed",
} as const;

/** The first agy that is not served (mirrors `ANTIGRAVITY_CEILING`). */
export const AGY_CEILING = "2.0.0";
/** The first agy that serves `acp` (mirrors `CLI_MINIMUMS.antigravity`). */
export const AGY_FLOOR = "1.5.1";
/** The first agy that reports its quota (`ANTIGRAVITY_QUOTA_MINIMUM`). */
export const AGY_QUOTA_FLOOR = "1.5.22";

/** Which tier of the install order the binary in use came from. */
export type AgyTier = "path" | "install-script";

/**
 * Whether Lanework serves the binary found.
 *
 * - `ok`: 1.5.1 up to (not including) 2.0.
 * - `unreadable`: it answered no version.
 * - `below-floor`, `at-ceiling`: refused.
 * - `no-acp`: `agy acp --help` failed.
 */
export type AgyServe =
  | "ok"
  | "unreadable"
  | "below-floor"
  | "at-ceiling"
  | "no-acp";

/** The serve verdict for a version string; pure. */
export function agyServeOf(version: string | null): AgyServe {
  if (!version) return "unreadable";
  if (compareVersions(version, AGY_FLOOR) < 0) return "below-floor";
  if (compareVersions(version, AGY_CEILING) >= 0) return "at-ceiling";
  return "ok";
}

/** Whether `agy usage` exists in this version. */
export function agyHasQuota(version: string | null): boolean {
  return !!version && compareVersions(version, AGY_QUOTA_FLOOR) >= 0;
}

/** The sentence the floor states show, or null when nothing is wrong. */
export function agyServeMessage(
  serve: AgyServe,
  version: string | null,
): string | null {
  switch (serve) {
    case "below-floor":
      return `Antigravity ${version ?? ""} is older than ${AGY_FLOOR}, the first version that serves chats over ACP. Update it.`;
    case "at-ceiling":
      return `Antigravity ${version ?? ""} is ${AGY_CEILING} or newer. Lanework serves only 1.x for now, so it is not used.`;
    case "no-acp":
      return "This agy does not answer `agy acp --help`, so Lanework cannot chat through it.";
    case "unreadable":
      return "agy did not report a version.";
    default:
      return null;
  }
}

/** One install in flight, or the last one's end. */
export type AgyInstallStatus =
  | { state: "idle" }
  | { state: "script-running" }
  | { state: "failed"; message: string }
  | { state: "done"; version: string | null };

/** What Settings draws for the Antigravity card, beyond `HarnessInfo`. */
export interface AgyState {
  /** The binary in use; null when none serves. */
  path: string | null;
  tier: AgyTier | null;
  version: string | null;
  serve: AgyServe | "not-installed";
  /** Whether `agy usage` works (from 1.5.22). */
  quota: boolean;
  /** The floor sentence, or null. */
  message: string | null;
  install: AgyInstallStatus;
}

/** One instance's sign-in, as main last read it. Never a credential. */
export interface AgySignInStatus {
  instanceId: string;
  signedIn: boolean;
  method: AntigravityAuthMethod | null;
  /** A label to show: the method, or the Google account when agy says. */
  label: string | null;
  /** Whether a Gemini API key is kept for this instance. */
  hasKey: boolean;
}

/** A browser sign-in in flight. */
export type AgyLoginView =
  | { instanceId: string; state: "idle" }
  | { instanceId: string; state: "starting"; method: AntigravityAuthMethod }
  | {
      instanceId: string;
      state: "awaiting-code";
      method: AntigravityAuthMethod;
      /** The accounts.google.com link, already opened in the browser. */
      url: string;
    }
  | { instanceId: string; state: "finishing"; method: AntigravityAuthMethod }
  | { instanceId: string; state: "done"; method: AntigravityAuthMethod }
  | { instanceId: string; state: "failed"; message: string };

export interface AgyCredentialsInput {
  instanceId: string;
  method: Extract<AntigravityAuthMethod, "api-key" | "vertex" | "enterprise">;
  /** The key, when the method uses one. Never echoed back. */
  apiKey?: string;
  gcpProject?: string;
  gcpLocation?: string;
}

/** Which Lanework servers an Antigravity session is handed (both default on). */
export interface AgyMcpPrefs {
  board: boolean;
  kit: boolean;
}

export interface DesktopAntigravityApi {
  mcpPrefs: () => Promise<AgyMcpPrefs>;
  setMcpPref: (key: keyof AgyMcpPrefs, on: boolean) => Promise<AgyMcpPrefs>;
  state: () => Promise<AgyState>;
  /**
   * The models agy lists, ids prefixed `agy:` (BE-25/D22). Empty when agy is
   * not installed, not signed in, or no stream has wired the source yet.
   */
  models: () => Promise<AgentModel[]>;
  /** Run Google's install script. Only ever from a click. */
  installScript: () => Promise<AgyState>;
  /** Cancel the install in flight. */
  cancelInstall: () => Promise<AgyState>;
  signInStatus: (instanceId: string) => Promise<AgySignInStatus>;
  /** `agy acp --login`: opens the browser, then waits for {@link submitCode}. */
  startLogin: (
    instanceId: string,
    method: "google" | "enterprise",
    gcp?: { project: string; location: string },
  ) => Promise<AgyLoginView>;
  submitCode: (instanceId: string, code: string) => Promise<AgyLoginView>;
  cancelLogin: (instanceId: string) => Promise<AgyLoginView>;
  /** Keep a key or a Vertex project for an instance. */
  saveCredentials: (input: AgyCredentialsInput) => Promise<AgySignInStatus>;
  signOut: (instanceId: string) => Promise<AgySignInStatus>;
  onChanged: (listener: (state: AgyState) => void) => () => void;
  onLoginChanged: (listener: (view: AgyLoginView) => void) => () => void;
}
