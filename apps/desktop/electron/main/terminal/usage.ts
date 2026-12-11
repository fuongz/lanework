import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { app } from "electron";
import type { AccountWindow, HarnessInstance } from "../../../shared/accounts";
import type { ConversationAgent } from "../../../shared/conversation";
import {
  type AgentWrite,
  type ClaudeQuotaWindow,
  type ClaudeUsage,
  type CodexQuota,
  type CodexQuotaWindow,
  type CodexResetOutcome,
  type CodexUsage,
  type OpenCodeUsage,
  terminalChannels,
} from "../../../shared/terminal";
import {
  ANTIGRAVITY_QUOTA_GROUPS,
  type AntigravityQuotaGroup,
  type ForecastAgent,
  type ForecastWindow,
  type UsageHistory,
  WINDOW_MINUTES,
  windowOfMinutes,
} from "../../../shared/usage-forecast";
import { envOf } from "../accounts/instances";
import { codexHome } from "../agent-home";
import { usableAgy } from "../antigravity/installation";
import {
  type AgyUsageResult,
  clearUsageHome,
  parseAgyUsage,
  readAgyUsage,
} from "../antigravity/usage-home";
import { createAgentCli } from "../conversation/claude-cli";
import type { UsageWindowReading } from "../conversation/usage-limits";
import { isHarnessEnabled } from "../harness/enabled";
import { broadcast, handle } from "../ipc";
import { arity, slug } from "../ipc-args";
import { appHomeDir } from "../paths";
import { isTestRun, testAgentHome, testEnv } from "../test-seams";
import { type Watch, watchPath } from "../watch";
import { claudeAuth, claudeAuthOf } from "./agents";
import {
  type ClaudeOAuthOptions,
  createClaudeOAuthUsage,
  fetchClaudeOAuthUsage,
  readClaudeCredential,
  readClaudeCredentialFile,
} from "./claude-oauth-usage";
import { CLAUDE_USAGE_FILE, readClaudeQuota } from "./claude-usage";
import {
  codexQuotaOfAppServer,
  consumeCodexResetCredit,
  readCodexAppServerQuota,
} from "./codex-app-server";
import { type CodexDirs, readCodexUsage } from "./codex-usage";
import { opencodeDataDirOf } from "./opencode-sessions";
import { createOpencodeUsage } from "./opencode-usage";
import {
  clearUsageHistory,
  recordUsage,
  usageHistoryNow,
} from "./usage-history";

// ── OpenCode Go's limits (FE-104/D10) ────────────────────────────────────

/**
 * OpenCode Go's limits: from OpenCode's running service for the signed-in
 * account, else from `opencode.ai` with a Go key; at most every 15 minutes,
 * 5 once a window has started over.
 *
 * NOTE: Only for the real home, and never in a test run: a spec's fake home
 * must neither read the developer's Go key nor spend a request on it. Nor
 * while OpenCode is disabled (FE-202).
 */
const opencodeGoUsage = createOpencodeUsage(() => opencodeDataDirOf(homedir()));
export function opencodeUsageNow(): Promise<OpenCodeUsage | null> {
  if (isTestRun() || testAgentHome() || !isHarnessEnabled("opencode"))
    return Promise.resolve(null);
  return opencodeGoUsage()
    .then((usage) => {
      if (usage) recordOpencode(usage);
      return usage;
    })
    .catch(() => null);
}

/**
 * Keep OpenCode Go's 5-hour and weekly readings in the usage history (BE-32):
 * Reports' Quota and the forecast read it. The monthly window is not
 * recorded. A cached answer carries the same `at`, so {@link recordReading}
 * takes it once; this asks OpenCode for nothing.
 */
function recordOpencode(usage: OpenCodeUsage): void {
  recordReading(
    "opencode",
    usage.at,
    usage.windows.filter(
      (window) =>
        window.windowMinutes === WINDOW_MINUTES["five-hour"] ||
        window.windowMinutes === WINDOW_MINUTES.weekly,
    ),
    [],
  );
}

/** What the usage reads need from the terminal's conversation listing. */
export interface UsageListing {
  /** The projects whose rail is followed now: those a window listed. */
  projects: () => Iterable<string>;
  /**
   * One project's conversation keys, `agent:id`, as Lanework's session
   * store lists them (FE-112); none when it cannot be read.
   */
  keysOf: (project: string) => Set<string>;
}

/** Set by {@link registerUsage}; nothing is listed before it. */
let deps: UsageListing | null = null;

/**
 * Where Codex keeps its rollouts and its databases.
 *
 * `$CODEX_HOME`, and `$CODEX_SQLITE_HOME` before it for the databases: the
 * order Codex itself reads them in.
 *
 * Both sit inside the test home when the agent-home test seam is set:
 * a spec's fake goals sit beside its fake rollouts, and every launch points
 * `CODEX_HOME` at a profile folder for the hook (FE-29).
 */
export function codexDirs(): CodexDirs {
  const test = testAgentHome();
  if (test) {
    const dir = join(test, ".codex");
    return { home: dir, sqlite: dir };
  }
  const home = codexHome();
  return { home, sqlite: process.env.CODEX_SQLITE_HOME || home };
}

/** The user's `codex`, for its own archive. */
export const codexCli = createAgentCli("codex", () =>
  !app.isPackaged && process.env.LANEWORK_TEST_USER_DATA
    ? process.env.LANEWORK_CODEX_BIN
    : undefined,
);

// ── Codex limits and banked resets (FE-74) ────────────────────────────────

/** Told when a banked reset was spent and Codex said it reset. */
const codexResetListeners = new Set<() => void>();

/**
 * Hear every banked Codex reset that went through: the usage limits lift
 * Codex's limit then, instead of waiting for its old reset time.
 *
 * @returns Stops hearing.
 */
export function onCodexReset(listener: () => void): () => void {
  codexResetListeners.add(listener);
  return () => codexResetListeners.delete(listener);
}

/** Ask `codex app-server` again in the background after this long. */
const CODEX_SERVER_TTL_MS = 5 * 60_000;
/** The popover opening asks again only past this. */
const CODEX_SERVER_FRESH_MS = 60_000;

/** The last `codex app-server` answer, and when it was asked (epoch ms). */
let codexServer: { quota: CodexQuota | null; at: number } | null = null;
let codexServerReading: Promise<void> | null = null;

/** A test run's stand-ins for Codex, never Codex itself: it is a real account. */
function codexServerSeam(): { limits?: string; outcome?: string } | null {
  if (app.isPackaged || !process.env.LANEWORK_TEST_USER_DATA) return null;
  return {
    limits: process.env.LANEWORK_TEST_CODEX_RATE_LIMITS,
    outcome: process.env.LANEWORK_TEST_CODEX_RESET_OUTCOME,
  };
}

/**
 * The `codex` to run, against the Codex home the rail lists: the default
 * instance's limits, which the footer polls. Another instance's are
 * {@link instanceUsage}'s, read on demand (FE-197).
 */
async function codexServerCli() {
  const cli = await codexCli();
  return { file: cli.file, env: { ...cli.env, CODEX_HOME: codexDirs().home } };
}

/**
 * Run `codex <args>` against the Codex home the rail lists: the rail's
 * Archive and the routines runner both delete and roll sessions this way.
 *
 * NOTE: `execFile`, no shell: callers pass a subcommand and an id they have
 * already checked (e.g. {@link isAgentSessionId}).
 *
 * @throws the last line Codex printed, when it fails.
 */
export async function runCodex(args: string[]): Promise<void> {
  const cli = await codexCli();
  await new Promise<void>((resolve, reject) => {
    execFile(
      cli.file,
      args,
      {
        cwd: homedir(),
        // The default home: every instance links its `sessions/` (FE-197).
        env: { ...cli.env, CODEX_HOME: codexDirs().home },
        timeout: 30_000,
      },
      (error, stdout, stderr) => {
        if (!error) return resolve();
        const said = `${stderr}\n${stdout}`.trim().split("\n").pop()?.trim();
        reject(new Error(said || `codex ${args[0]} failed.`));
      },
    );
  });
}

/**
 * Ask Codex for the account's limits and resets, then tell the pages.
 *
 * A read already running is shared. A failed one keeps the last answer and
 * waits the TTL before trying again: a Codex without the method, or signed
 * out, is not asked on every listing.
 */
function readCodexServer(): Promise<void> {
  codexServerReading ??= (async () => {
    const seam = codexServerSeam();
    try {
      const quota = seam
        ? seam.limits
          ? codexQuotaOfAppServer(
              JSON.parse(seam.limits),
              new Date().toISOString(),
            )
          : null
        : await readCodexAppServerQuota(await codexServerCli());
      codexServer = { quota, at: Date.now() };
      if (quota)
        recordReading(
          "codex",
          quota.at,
          [quota.primary, quota.secondary],
          [300, 10080],
        );
    } catch {
      codexServer = { quota: codexServer?.quota ?? null, at: Date.now() };
    }
    notifyClaudeUsage();
  })().finally(() => {
    codexServerReading = null;
  });
  return codexServerReading;
}

/** Ask Codex again when its last answer is older than `maxAge`. */
function refreshCodexServer(maxAge: number): Promise<void> {
  if (codexServer && Date.now() - codexServer.at < maxAge)
    return Promise.resolve();
  return readCodexServer();
}

// ── Antigravity's quota (BE-25/D16) ──────────────────────────────────────

/** Ask `agy usage` again in the background after this long. */
const AGY_TTL_MS = 5 * 60_000;
/** Opening the popover asks again only past this. */
const AGY_FRESH_MS = 60_000;

/** The last `agy usage` answer, and when it was asked (epoch ms). */
let agyQuota: { result: AgyUsageResult; at: number } | null = null;
let agyReading: Promise<void> | null = null;
let agyTimer: NodeJS.Timeout | null = null;
/**
 * A test run's stand-in for `agy usage --json`: the file
 * `LANEWORK_TEST_AGY_USAGE` names holds its output. Never the real agy, which
 * is a real account.
 */
function agyUsageSeam(): AgyUsageResult | null {
  const file = testEnv("LANEWORK_TEST_AGY_USAGE");
  if (!file) return null;
  try {
    return (
      parseAgyUsage(readFileSync(file, "utf8"), Date.now()) ?? {
        ok: false,
        reason: "failed",
      }
    );
  } catch {
    return { ok: false, reason: "failed" };
  }
}

/**
 * Keep one answer's windows in the usage history, per quota group: the
 * forecast, Reports' day rows and orchestration's worker choice all read it.
 */
function recordAgy(result: AgyUsageResult): void {
  if (!result.ok) return;
  for (const group of ANTIGRAVITY_QUOTA_GROUPS) {
    const windows = result.windows.filter((entry) => entry.group === group);
    if (windows.length === 0) continue;
    recordUsage(
      "antigravity",
      windows.map((entry) => ({
        usedPercent: entry.usedPercent,
        windowMinutes: WINDOW_MINUTES[entry.window],
        resetsAt: entry.resetsAt,
      })),
      result.at,
      null,
      group,
    );
  }
}

/** Ask `agy usage` for the quota, and tell the pages. Shares a read in flight. */
function readAgy(): Promise<void> {
  agyReading ??= (async () => {
    try {
      let result: AgyUsageResult | null = agyUsageSeam();
      if (!result && !isTestRun() && !testAgentHome()) {
        // The agy every caller shares: a version Lanework serves, or none.
        const agy = await usableAgy();
        result = agy
          ? await readAgyUsage({
              binary: agy.binary.path,
              version: agy.version,
            })
          : { ok: false, reason: "failed" };
      }
      if (result) {
        agyQuota = { result, at: Date.now() };
        recordAgy(result);
      }
    } catch {
      // The last answer stands; the next poll asks again.
    }
    notifyClaudeUsage();
  })().finally(() => {
    agyReading = null;
  });
  return agyReading;
}

/** Ask again when the last answer is older than `maxAge`. */
function refreshAgy(maxAge: number): Promise<void> {
  if (!isHarnessEnabled("antigravity")) return Promise.resolve();
  if (agyQuota && Date.now() - agyQuota.at < maxAge) return Promise.resolve();
  return readAgy();
}

/** Poll `agy usage` on launch and every five minutes. */
function startAgyPoll(): void {
  if (agyTimer) return;
  void refreshAgy(AGY_TTL_MS);
  agyTimer = setInterval(() => void refreshAgy(AGY_TTL_MS), AGY_TTL_MS);
  agyTimer.unref();
}

/**
 * Drop agy's token copy and what was read with it: the user signed out of
 * Antigravity (BE-25/D16). The next read says it is signed out.
 */
export function clearAntigravityUsage(instanceId?: string): void {
  clearUsageHome(instanceId);
  agyQuota = null;
  clearUsageHistory("antigravity");
}

/** Antigravity's quota windows now, by group; empty when none was read. */
export function antigravityWindowsNow(): {
  group: AntigravityQuotaGroup;
  window: ForecastWindow;
  usedPercent: number;
  resetsAt: number | null;
}[] {
  return agyQuota?.result.ok ? agyQuota.result.windows : [];
}

/** The newest reading each agent recorded, epoch ms: a reading is recorded once. */
const recordedAt: Record<ForecastAgent, number> = {
  claude: 0,
  codex: 0,
  antigravity: 0,
  opencode: 0,
};

/**
 * Record a reading in the usage history, once.
 *
 * A reading no newer than the last recorded one is a repeat (a cache or a
 * stale file answered again) and says nothing new.
 */
function recordReading(
  agent: ForecastAgent,
  at: string | null,
  windows: (ClaudeQuotaWindow | CodexQuotaWindow | null | undefined)[],
  fallbackMinutes: number[],
): void {
  const time = at ? Date.parse(at) : Number.NaN;
  if (!Number.isFinite(time) || time <= recordedAt[agent]) return;
  const readings = windows.flatMap((window, index) =>
    window
      ? [
          {
            usedPercent: window.usedPercent,
            windowMinutes: Number.isFinite(window.windowMinutes)
              ? window.windowMinutes
              : fallbackMinutes[index],
            resetsAt: window.resetsAt,
          },
        ]
      : [],
  );
  if (readings.length === 0) return;
  recordedAt[agent] = time;
  recordUsage(agent, readings, time);
}

/**
 * The quota to show: Codex's own answer, unless a turn reported newer
 * windows since. The banked resets only Codex's answer has.
 */
function codexQuotaNow(rollout: CodexQuota | null): CodexQuota | null {
  const quota = codexQuotaOf(rollout);
  if (quota)
    recordReading(
      "codex",
      quota.at,
      [quota.primary, quota.secondary],
      [300, 10080],
    );
  return quota;
}

function codexQuotaOf(rollout: CodexQuota | null): CodexQuota | null {
  const server = codexServer?.quota ?? null;
  if (!server) return rollout;
  const windows = Boolean(server.primary || server.secondary);
  if (windows && (!rollout || Date.parse(server.at) >= Date.parse(rollout.at)))
    return server;
  if (!rollout) return server;
  return {
    ...rollout,
    plan: rollout.plan ?? server.plan,
    resetCredits: server.resetCredits ?? null,
    source: "rollout",
  };
}

let lastClaudePlan: string | null | undefined;
let lastClaudeIdentity: string | null | undefined;
let lastClaudeMode: string | undefined;
let claudeAccountChangedAt = 0;
let quotaWatch: Watch | null = null;
/**
 * Tell every followed project to ask `codexUsage` again.
 *
 * Sent as an `agentWritten` on one of its Claude conversations, or on a
 * placeholder id when it has none.
 */
function notifyClaudeUsage(): void {
  if (!deps) return;
  for (const project of deps.projects()) {
    const keys = deps.keysOf(project);
    const id = [...keys].find((key) => key.startsWith("claude:"))?.slice(7);
    broadcast(terminalChannels.agentWritten, {
      project,
      agent: "claude",
      id: id ?? "00000000-0000-4000-8000-000000000000",
      at: Date.now(),
    } satisfies AgentWrite);
  }
}
function watchClaudeQuota(): void {
  if (quotaWatch) return;
  // Null: a later read retries once the application home exists.
  quotaWatch = watchPath(
    appHomeDir(),
    {
      persistent: false,
      onError: () => {
        quotaWatch = null;
      },
    },
    (events) => {
      if (events.some((event) => event.name === CLAUDE_USAGE_FILE))
        notifyClaudeUsage();
    },
  );
}

/**
 * Where main reads Claude's OAuth usage from.
 *
 * NOTE: A test seam, guarded the way `LANEWORK_TEST_USER_DATA` is. Under
 * test, the credential comes only from `LANEWORK_TEST_CLAUDE_CREDENTIALS`
 * and goes only to a loopback `LANEWORK_TEST_CLAUDE_OAUTH_URL`, never the
 * Keychain or Anthropic, so a spec can neither prompt for nor spend the
 * developer's own login.
 */
function claudeOAuthOptions(): ClaudeOAuthOptions {
  // The default instance's credential, which the footer polls; another
  // instance's quota is `instanceUsage`'s (FE-197).
  if (app.isPackaged || !process.env.LANEWORK_TEST_USER_DATA) return {};
  const file = process.env.LANEWORK_TEST_CLAUDE_CREDENTIALS;
  const url = process.env.LANEWORK_TEST_CLAUDE_OAUTH_URL;
  const loopback = Boolean(url && /^http:\/\/127\.0\.0\.1:\d+\//.test(url));
  return {
    url: loopback ? url : "http://127.0.0.1:9/",
    readCredential: async () =>
      file && loopback ? readClaudeCredentialFile(file) : null,
  };
}
let claudeOAuthCache: ReturnType<typeof createClaudeOAuthUsage> | null = null;
function claudeOAuth() {
  claudeOAuthCache ??= createClaudeOAuthUsage(claudeOAuthOptions());
  return claudeOAuthCache;
}
const CLAUDE_USAGE_POLL_MS = 5 * 60_000;
let claudeUsageTimer: NodeJS.Timeout | null = null;
/** Fetch without a renderer asking; tell the renderers when it changed. */
function pollClaudeOAuth(force = false): void {
  // FE-202: a disabled Claude is not asked; the timer stays, and asks again
  // once it is turned back on.
  if (!isHarnessEnabled("claude")) return;
  const before = claudeOAuth().current();
  void claudeOAuth()
    .read({ force })
    .then((after) => {
      recordReading(
        "claude",
        after.at,
        [after.primary, after.secondary],
        [300, 10080],
      );
      if (after.at !== before.at || after.error !== before.error)
        notifyClaudeUsage();
    })
    .catch(() => undefined);
}
/**
 * Poll Claude's OAuth usage on launch, then every five minutes.
 *
 * The cache sets the floor, so a poll never fetches more often than it
 * allows.
 */
function startClaudeUsagePoll(): void {
  if (claudeUsageTimer) return;
  pollClaudeOAuth();
  claudeUsageTimer = setInterval(() => pollClaudeOAuth(), CLAUDE_USAGE_POLL_MS);
  claudeUsageTimer.unref();
}

/**
 * Claude's limits for the footer.
 *
 * The OAuth endpoint's answer or the last statusline report, whichever is
 * newer. Each is shown only for the account that produced it. A failed
 * fetch keeps the last good windows and says why in `error`.
 *
 * @param force fetch even when the cached answer is fresh.
 */
async function claudeUsageNow(force: boolean): Promise<ClaudeUsage> {
  watchClaudeQuota();
  startClaudeUsagePoll();
  const testAuth =
    !app.isPackaged &&
    process.env.LANEWORK_TEST_USER_DATA &&
    process.env.LANEWORK_TEST_CLAUDE_AUTH;
  const [oauth, quota, auth] = await Promise.all([
    claudeOAuth().read({ force }),
    readClaudeQuota(join(appHomeDir(), CLAUDE_USAGE_FILE)),
    testAuth
      ? Promise.resolve().then(() => {
          try {
            return claudeAuthOf(JSON.parse(testAuth));
          } catch {
            return claudeAuthOf(null);
          }
        })
      : claudeAuth(),
  ]);
  const mode = `${auth.loggedIn}:${auth.authMode}`;
  if (
    (lastClaudePlan !== undefined && lastClaudePlan !== auth.plan) ||
    (lastClaudeIdentity !== undefined &&
      lastClaudeIdentity !== auth.identity) ||
    (lastClaudeMode !== undefined && lastClaudeMode !== mode)
  ) {
    claudeAccountChangedAt = Date.now();
    // The cached answer is the previous account's: fetch the new one's.
    pollClaudeOAuth(true);
  }
  lastClaudePlan = auth.plan;
  lastClaudeIdentity = auth.identity;
  lastClaudeMode = mode;
  const subscription =
    auth.loggedIn &&
    (auth.authMode === "claude.ai" || auth.authMode === "oauth_token");
  const statusline =
    subscription && quota.at && Date.parse(quota.at) > claudeAccountChangedAt
      ? quota
      : null;
  // An API-key login has no subscription limits; an unknown login (the
  // probe failed or timed out) does not hide what the credential answered.
  const oauthAt = oauth.at ? Date.parse(oauth.at) : Number.NaN;
  const fromOAuth = Boolean(
    !(auth.loggedIn && !subscription) &&
      (oauth.primary || oauth.secondary) &&
      oauthAt > claudeAccountChangedAt &&
      (!statusline?.at || oauthAt >= Date.parse(statusline.at)),
  );
  const windows = fromOAuth
    ? {
        primary: oauth.primary,
        secondary: oauth.secondary,
        at: oauth.at,
        stale: Date.now() - oauthAt > 600_000,
      }
    : (statusline ?? {
        primary: null,
        secondary: null,
        at: null,
        stale: false,
      });
  recordReading(
    "claude",
    windows.at,
    [windows.primary, windows.secondary],
    [300, 10080],
  );
  return {
    ...windows,
    plan: auth.plan,
    authMode: auth.authMode,
    source: fromOAuth ? "oauth" : statusline ? "statusline" : null,
    fetchedAt: oauth.fetchedAt,
    // A fresh statusline report answers for the account even when the
    // endpoint could not.
    error: !fromOAuth && statusline && !statusline.stale ? null : oauth.error,
  };
}

// ── An instance's quota (FE-196, FE-197) ────────────────────────────────

/** Each window as read; absent where it could not be read. */
export type WindowsRead = Partial<Record<ForecastWindow, AccountWindow>>;

function windowsOf(
  windows: (ClaudeQuotaWindow | CodexQuotaWindow | null | undefined)[],
): WindowsRead {
  const read: WindowsRead = {};
  windows.forEach((window, index) => {
    if (!window) return;
    const minutes = Number.isFinite(window.windowMinutes)
      ? window.windowMinutes
      : [300, 10080][index];
    const which = windowOfMinutes(minutes ?? Number.NaN);
    if (which)
      read[which] = {
        usedPercent: window.usedPercent,
        resetsAt: window.resetsAt ?? null,
      };
  });
  return read;
}

const finite = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

/**
 * A test run's stand-in for other accounts' quotas: the JSON file
 * `LANEWORK_TEST_ACCOUNT_USAGE` names, `{ "<harness>:<id>": { "five-hour":
 * 12, "weekly": { "usedPercent": 40, "resetsAt": 1767225600000 } } }`.
 */
function accountUsageSeam(profile: HarnessInstance): WindowsRead {
  const file = testEnv("LANEWORK_TEST_ACCOUNT_USAGE");
  if (!file) return {};
  try {
    const all: unknown = JSON.parse(readFileSync(file, "utf8"));
    const entry =
      all && typeof all === "object"
        ? (all as Record<string, unknown>)[`${profile.harness}:${profile.id}`]
        : null;
    if (!entry || typeof entry !== "object") return {};
    const read: WindowsRead = {};
    for (const [key, value] of Object.entries(entry)) {
      if (key !== "five-hour" && key !== "weekly") continue;
      if (finite(value)) read[key] = { usedPercent: value, resetsAt: null };
      else if (value && typeof value === "object") {
        const { usedPercent, resetsAt } = value as Record<string, unknown>;
        if (finite(usedPercent))
          read[key] = {
            usedPercent,
            resetsAt: finite(resetsAt) ? resetsAt : null,
          };
      }
    }
    return read;
  } catch {
    return {};
  }
}

/**
 * A harness instance's quota windows, read now with its own credential:
 * what Settings and the island show for each instance (FE-197/D4a).
 *
 * Uncached and never recorded in the usage history, which is the default
 * instance's alone; the caller caches. Nothing when it cannot be read.
 *
 * NOTE: Never a real account in a test run: a spec's instances answer from
 * `LANEWORK_TEST_ACCOUNT_USAGE` only.
 */
export async function instanceUsage(
  profile: HarnessInstance,
): Promise<WindowsRead> {
  if (isTestRun() || testAgentHome()) return accountUsageSeam(profile);
  // FE-202: a disabled harness's accounts are not asked.
  if (!isHarnessEnabled(profile.harness)) return {};
  switch (profile.harness) {
    case "claude": {
      const dir = envOf(profile).CLAUDE_CONFIG_DIR;
      const result = await fetchClaudeOAuthUsage({
        readCredential: () =>
          readClaudeCredential(dir ? { configDir: dir } : {}),
      });
      return result.ok ? windowsOf([result.primary, result.secondary]) : {};
    }
    case "codex": {
      const cli = await codexCli();
      const quota = await readCodexAppServerQuota({
        file: cli.file,
        env: { ...cli.env, CODEX_HOME: codexDirs().home, ...envOf(profile) },
      });
      return quota ? windowsOf([quota.primary, quota.secondary]) : {};
    }
    case "antigravity": {
      // The default account shares the poll above (no second `agy usage`);
      // another account runs `agy usage` under its own private home.
      if (profile.isDefault) {
        await refreshAgy(AGY_FRESH_MS);
        return fullestWindows(antigravityWindowsNow());
      }
      const agy = await usableAgy();
      if (!agy) return {};
      const result = await readAgyUsage({
        binary: agy.binary.path,
        version: agy.version,
        instanceId: profile.id,
      });
      return result.ok ? fullestWindows(result.windows) : {};
    }
    default:
      return {};
  }
}

/**
 * Antigravity's two quota groups folded into one account's two windows: the
 * fuller group of each window, as the terminal bar's strip does.
 */
function fullestWindows(
  windows: {
    window: ForecastWindow;
    usedPercent: number;
    resetsAt: number | null;
  }[],
): WindowsRead {
  const read: WindowsRead = {};
  for (const entry of windows) {
    const held = read[entry.window];
    if (!held || entry.usedPercent > held.usedPercent)
      read[entry.window] = {
        usedPercent: entry.usedPercent,
        resetsAt: entry.resetsAt,
      };
  }
  return read;
}

/**
 * `agent`'s usage windows as its reader knows them now: what a usage limit
 * reads its window and reset time from when the CLI did not say.
 *
 * Asked once per limit, so each reader is asked afresh within its own
 * floor: Claude's OAuth cache, Codex's app-server, OpenCode Go's TTL.
 */
export async function usageWindowsOf(
  agent: ConversationAgent,
): Promise<UsageWindowReading[]> {
  const maxed = (used: number) => used >= 100;
  switch (agent) {
    case "claude": {
      const usage = await claudeUsageNow(true);
      return [usage.primary, usage.secondary].flatMap((window) =>
        window ? [{ ...window, limited: maxed(window.usedPercent) }] : [],
      );
    }
    case "codex": {
      await readCodexServer();
      const quota = codexQuotaNow(
        (await readCodexUsage(codexDirs(), [])).quota,
      );
      return [quota?.primary, quota?.secondary].flatMap((window) =>
        window ? [{ ...window, limited: maxed(window.usedPercent) }] : [],
      );
    }
    case "antigravity": {
      await refreshAgy(AGY_FRESH_MS);
      return antigravityWindowsNow().map((window) => ({
        usedPercent: window.usedPercent,
        windowMinutes: window.window === "five-hour" ? 300 : 10080,
        resetsAt: window.resetsAt,
        limited: maxed(window.usedPercent),
      }));
    }
    case "opencode":
      return ((await opencodeUsageNow())?.windows ?? []).map((window) => ({
        usedPercent: window.usedPercent,
        windowMinutes: window.windowMinutes,
        resetsAt: window.resetsAt,
        limited: window.status === "rate-limited" || maxed(window.usedPercent),
      }));
  }
}

/**
 * Register the usage IPC handlers and start polling Claude's limits, so they
 * are known before the footer first asks.
 */
export function registerUsage(
  devUrl: string | undefined,
  listing: UsageListing,
): void {
  deps = listing;
  startClaudeUsagePoll();
  startAgyPoll();
  // NOTE: By project alone (FE-41): the goals are those of the Codex
  // conversations Lanework lists for it (FE-112), and the quota is the
  // account's. A page names no file and no thread.
  // NOTE: A burst of asks for one project's usage (a listing and a settled
  // write land together) shares the read in flight: the rollouts, the goals
  // database and Claude's limits are read once for all of them.
  const inflight = new Map<string, Promise<CodexUsage>>();
  handle(
    terminalChannels.codexUsage,
    devUrl,
    async (args): Promise<CodexUsage> => {
      const [project] = arity(args, 1, "A project is required");
      const listed = listing.keysOf(
        slug(project, "A valid project is required"),
      );
      const ids = [...listed]
        .filter((entry) => entry.startsWith("codex:"))
        .map((entry) => entry.slice("codex:".length));
      const key = `${project}\0${ids.join(",")}`;
      const running = inflight.get(key);
      if (running) return running;
      const read = (async (): Promise<CodexUsage> => {
        // FE-202: a disabled harness's limits are neither read nor shown;
        // the goals of Codex conversations already listed still are (D2).
        const codexOn = isHarnessEnabled("codex");
        const [usage, claude, opencode] = await Promise.all([
          readCodexUsage(codexDirs(), ids),
          isHarnessEnabled("claude") ? claudeUsageNow(false) : null,
          opencodeUsageNow(),
        ]);
        // In the background: the listing never waits on Codex starting.
        if (codexOn) void refreshCodexServer(CODEX_SERVER_TTL_MS);
        return {
          ...usage,
          quota: codexOn ? codexQuotaNow(usage.quota) : null,
          claude,
          opencode,
        };
      })().finally(() => inflight.delete(key));
      inflight.set(key, read);
      return read;
    },
  );
  // NOTE: A boolean alone (FE-74). The answer is read with `codexUsage`.
  handle(
    terminalChannels.refreshCodexUsage,
    devUrl,
    async (args): Promise<void> => {
      if (args.length !== 1 || typeof args[0] !== "boolean")
        throw new Error("A boolean is required");
      await (args[0]
        ? readCodexServer()
        : refreshCodexServer(CODEX_SERVER_FRESH_MS));
    },
  );
  // NOTE: A boolean alone, matching `refreshCodexUsage`. Returns the epoch ms
  // of the newest successful `agy usage` reading (or null).
  handle(
    terminalChannels.refreshAntigravityUsage,
    devUrl,
    async (args): Promise<number | null> => {
      if (args.length !== 1 || typeof args[0] !== "boolean")
        throw new Error("A boolean is required");
      if (!isHarnessEnabled("antigravity")) return null;
      await (args[0] ? readAgy() : refreshAgy(AGY_FRESH_MS));
      return agyQuota?.result.ok ? agyQuota.at : null;
    },
  );
  // NOTE: Spends a banked reset (FE-74): not undoable, and only ever the id
  // of one Codex listed. The page asks after the user confirms.
  handle(
    terminalChannels.consumeCodexReset,
    devUrl,
    async (args): Promise<CodexResetOutcome> => {
      if (args.length !== 1) throw new Error("A reset id is required");
      const id = args[0];
      const listed = codexServer?.quota?.resetCredits?.credits ?? [];
      if (typeof id !== "string" || !listed.some((credit) => credit.id === id))
        throw new Error("That reset is not one Codex listed.");
      const seam = codexServerSeam();
      const outcome = seam
        ? ((seam.outcome as CodexResetOutcome | undefined) ?? "reset")
        : await consumeCodexResetCredit(await codexServerCli(), id);
      await readCodexServer();
      if (outcome === "reset")
        for (const listener of codexResetListeners) {
          try {
            listener();
          } catch (error) {
            console.error("Unable to tell of a Codex reset", error);
          }
        }
      return outcome;
    },
  );
  // NOTE: No arguments: the history is main's own record of readings it
  // already took (FE-181), and holds no credential.
  handle(
    terminalChannels.usageHistory,
    devUrl,
    async (args): Promise<UsageHistory> => {
      if (args.length !== 0) throw new Error("No arguments are accepted");
      return usageHistoryNow();
    },
  );
  // NOTE: No arguments, and only the safe `ClaudeUsage` comes back (FE-53):
  // the credential is read and used inside main, never sent to a renderer.
  handle(
    terminalChannels.refreshClaudeUsage,
    devUrl,
    async (args): Promise<ClaudeUsage | null> => {
      if (args.length !== 0) throw new Error("No arguments are accepted");
      return claudeUsageNow(true);
    },
  );
}
