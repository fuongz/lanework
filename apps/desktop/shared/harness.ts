// Harness updates: which version of each agent CLI this machine runs, whether
// a newer one is out, and updating it from the app.
import type { DesktopInstancesApi } from "./accounts";
import type { DesktopHarnessEnabledApi } from "./harness-enabled";
import { TERMINAL_AGENTS, type TerminalAgent } from "./terminal";

/**
 * A harness is one of the agent CLIs Lanework drives: the three a tab can
 * run in a terminal, and Antigravity (`agy`), which runs only as a chat over
 * ACP (BE-25). It is not a {@link TerminalAgent}: that would drag in PTY
 * terminals, hooks and the transcript watcher.
 */
export type HarnessAgent = TerminalAgent | "antigravity";

/** Every harness, in a fixed order. */
export const HARNESS_AGENTS: readonly HarnessAgent[] = [
  ...TERMINAL_AGENTS,
  "antigravity",
];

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
  | {
      state: "done";
      version: string;
      /** The version before the update ran; null when it was unreadable. */
      previous: string | null;
      /** When it finished (ms), so a second update is a new event. */
      at: number;
    }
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
  antigravity: {
    // Hard floor: below it `agy acp` is not served (BE-25). The CLI is v1.x;
    // 2.0 is not verified, so the serving range ends below it.
    version: "1.5.1",
    needs: [
      "the chat itself (agy over ACP; not served below this version or at 2.0 and above)",
      "the usage quota (`agy usage`, from 1.5.22)",
    ],
  },
};

/** The first agy version that is not served: the hard ceiling (BE-25). */
export const ANTIGRAVITY_CEILING = "2.0.0";

/** The oldest agy that reports its quota (`agy usage`, BE-25). */
export const ANTIGRAVITY_QUOTA_MINIMUM = "1.5.22";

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
    info.updateCommand !== null &&
    info.latest !== info.dismissed &&
    isNewerVersion(info.latest, info.version)
  );
}

/** One dot-separated pre-release identifier, compared as semver 2.0 says. */
function comparePreId(a: string, b: string): number {
  const aNum = /^\d+$/.test(a);
  const bNum = /^\d+$/.test(b);
  if (aNum && bNum) return Number(a) - Number(b);
  // A numeric identifier sorts before an alphanumeric one.
  if (aNum !== bNum) return aNum ? -1 : 1;
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Compare two dotted versions, numerically per part (so 2.1.10 is newer than
 * 2.1.9, never by string order).
 *
 * Build metadata (`+abc`) is ignored. A pre-release (`1.2.0-beta.2`) sorts
 * before its release, and two pre-releases compare identifier by identifier
 * as semver 2.0 does (`beta.2` before `beta.10`, a shorter list first).
 *
 * @returns Negative when `a` is older, zero when equal, positive when newer.
 */
export function compareVersions(a: string, b: string): number {
  const split = (v: string) => {
    const bare = v.trim().replace(/^v/, "").split("+", 1)[0] ?? "";
    const dash = bare.indexOf("-");
    const core = dash === -1 ? bare : bare.slice(0, dash);
    return {
      parts: core.split(".").map((n) => Number.parseInt(n, 10) || 0),
      pre: dash === -1 ? undefined : bare.slice(dash + 1).split("."),
    };
  };
  const left = split(a);
  const right = split(b);
  const length = Math.max(left.parts.length, right.parts.length);
  for (let i = 0; i < length; i++) {
    const diff = (left.parts[i] ?? 0) - (right.parts[i] ?? 0);
    if (diff !== 0) return diff;
  }
  if (left.pre === undefined && right.pre === undefined) return 0;
  if (left.pre === undefined) return 1;
  if (right.pre === undefined) return -1;
  const shared = Math.min(left.pre.length, right.pre.length);
  for (let i = 0; i < shared; i++) {
    const diff = comparePreId(left.pre[i] as string, right.pre[i] as string);
    if (diff !== 0) return diff;
  }
  return left.pre.length - right.pre.length;
}

/**
 * Whether `latest` is strictly newer than the `installed` version.
 *
 * The one test for "an update is available": a latest that merely differs
 * (the registry's tag lagging behind a native or brew install) is not one.
 * False when either is unknown.
 */
export function isNewerVersion(
  latest: string | null | undefined,
  installed: string | null | undefined,
): boolean {
  return !!latest && !!installed && compareVersions(latest, installed) > 0;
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
