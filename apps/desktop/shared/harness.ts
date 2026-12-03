// Harness updates: which version of each agent CLI this machine runs, whether
// a newer one is out, and updating it from the app.
import type { DesktopInstancesApi } from "./accounts";
import type { DesktopHarnessEnabledApi } from "./harness-enabled";
import type { TerminalAgent } from "./terminal";

/** A harness is one of the agent CLIs a tab can run. */
export type HarnessAgent = TerminalAgent;

/**
 * How the CLI was installed, read from where its binary really lives.
 *
 * It decides both where "latest" comes from and which command updates it.
 */
export type InstallMethod =
  | "native"
  | "brew-cask"
  | "brew-formula"
  | "npm"
  | "unknown";

export type HarnessUpdateState =
  | { state: "idle" }
  | { state: "updating" }
  | { state: "done"; version: string }
  | { state: "failed"; message: string };

export interface HarnessInfo {
  agent: HarnessAgent;
  /** The binary's real path, links resolved; null when it is not installed. */
  path: string | null;
  /** The installed version; null when it is not installed or unreadable. */
  version: string | null;
  /** The newest version its install method offers; null when unknown. */
  latest: string | null;
  installMethod: InstallMethod;
  /**
   * The command that updates the CLI, fixed by main from the install method.
   *
   * Never anything the renderer supplied. Null when the app cannot tell how
   * it was installed; then there is no Update button.
   */
  updateCommand: string | null;
  /** The version the user closed the island on, or null (FE-61/D9). */
  dismissed: string | null;
  update: HarnessUpdateState;
  /** ISO time of the last check; null before the first one finishes. */
  checkedAt: string | null;
  /** The oldest version Lanework runs on ({@link CLI_MINIMUMS}, FE-168). */
  minimum: string;
  /**
   * The installed version is older than {@link minimum}. False when the
   * version could not be read (FE-168/D4): that is no reason to warn.
   */
  belowMinimum: boolean;
}

/**
 * The oldest version of each CLI Lanework runs on (FE-168), and what an
 * older one goes without. The floors are the versions last verified with
 * the app (D3), lowered as older ones are checked. Below one the CLI still
 * runs (D2): the app warns, and turns off what needs the newer one.
 */
export const CLI_MINIMUMS: Record<
  HarnessAgent,
  { version: string; needs: readonly string[] }
> = {
  claude: {
    version: "2.1.331",
    needs: [
      "Lanework's tools allowed by name (thread_read, the conductor's)",
      "forking its earlier session when a thread switches back to Claude",
    ],
  },
  codex: {
    version: "0.170.0",
    needs: [
      "forking its earlier session when a thread switches back to Codex (thread/fork)",
      "per-tool approval for Lanework's tools",
    ],
  },
  opencode: {
    version: "2.0.15",
    needs: ["the chat itself (its background service)"],
  },
};

/** Whether `version` of `agent` is older than its floor; false when unknown. */
export function belowMinimum(
  agent: HarnessAgent,
  version: string | null,
): boolean {
  return (
    version !== null &&
    compareVersions(version, CLI_MINIMUMS[agent].version) < 0
  );
}

/**
 * Whether the island should ask for an update because the CLI is too old
 * (FE-168/D1): it can be updated, and the offer was not closed on its
 * latest version.
 */
export function needsUpdate(info: HarnessInfo): boolean {
  return (
    info.belowMinimum &&
    info.updateCommand !== null &&
    (info.latest === null || info.latest !== info.dismissed)
  );
}

/** Whether a harness has an update the island should offer. */
export function hasPendingUpdate(info: HarnessInfo): boolean {
  return (
    info.version !== null &&
    info.latest !== null &&
    info.updateCommand !== null &&
    info.latest !== info.dismissed &&
    compareVersions(info.latest, info.version) > 0
  );
}

/**
 * Compare two dotted versions numerically.
 *
 * A pre-release (`1.2.0-beta.1`) sorts before its release.
 *
 * @returns Negative when `a` is older, zero when equal, positive when newer.
 */
export function compareVersions(a: string, b: string): number {
  const split = (v: string) => {
    const [core = "", pre] = v.trim().replace(/^v/, "").split("-", 2);
    return {
      parts: core.split(".").map((n) => Number.parseInt(n, 10) || 0),
      pre,
    };
  };
  const left = split(a);
  const right = split(b);
  const length = Math.max(left.parts.length, right.parts.length);
  for (let i = 0; i < length; i++) {
    const diff = (left.parts[i] ?? 0) - (right.parts[i] ?? 0);
    if (diff !== 0) return diff;
  }
  if (left.pre === right.pre) return 0;
  if (left.pre === undefined) return 1;
  if (right.pre === undefined) return -1;
  return left.pre < right.pre ? -1 : 1;
}

/**
 * Who a CLI is signed in as, for Settings › Harness.
 *
 * The email (drawn blurred), the organization and the plan. Fields are null
 * when the CLI is not signed in, or does not say.
 *
 * NOTE: Only these labels, read in main from what the CLI keeps (`claude auth
 * status`, the claims of Codex's `id_token`). Never a token or credential.
 */
export interface HarnessAccount {
  agent: HarnessAgent;
  signedIn: boolean;
  email: string | null;
  org: string | null;
  /** `team`, `max`, `plus`… */
  plan: string | null;
}

export const harnessChannels = {
  list: "harness:list",
  accounts: "harness:accounts",
  check: "harness:check",
  update: "harness:update",
  dismiss: "harness:dismiss",
  openInTerminal: "harness:open-in-terminal",
  signIn: "harness:sign-in",
  /** Main → renderer: the list changed. Carries `HarnessInfo[]`. */
  changed: "harness:changed",
} as const;

export interface DesktopHarnessApi {
  /** The last known state, without asking anything again. */
  list: () => Promise<HarnessInfo[]>;
  /** Probe versions and ask for the latest now, whatever the schedule says. */
  check: () => Promise<HarnessInfo[]>;
  /** Run the harness's update command in the background. */
  update: (agent: HarnessAgent) => Promise<HarnessInfo[]>;
  /** Skip only `version` of this harness, until a newer one is out. */
  dismiss: (agent: HarnessAgent, version: string) => Promise<HarnessInfo[]>;
  /** Run the update command in Terminal, where its output can be read. */
  openInTerminal: (agent: HarnessAgent) => Promise<void>;
  /** Run `claude auth login` in Terminal (FE-139). */
  signIn: (agent: "claude") => Promise<void>;
  /**
   * Who each CLI is signed in as: its default instance (FE-197). Another
   * instance's account is `instances.probe`'s.
   */
  accounts: () => Promise<HarnessAccount[]>;
  /**
   * Each harness's instances, one per account (FE-197).
   *
   * NOTE: Optional only until the renderer's preview stand-in
   * (`src/stores/harness.ts`) gets one; the preload always sets it.
   */
  instances?: DesktopInstancesApi;
  /**
   * Each harness's Enabled switch (FE-202).
   *
   * NOTE: Optional for the same reason as {@link instances}; the preload
   * always sets it.
   */
  enabled?: DesktopHarnessEnabledApi;
  /** @deprecated FE-195's names for {@link instances}, until the renderer moves. */
  onChanged: (listener: (list: HarnessInfo[]) => void) => () => void;
}
