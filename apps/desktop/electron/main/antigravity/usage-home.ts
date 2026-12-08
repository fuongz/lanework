// Antigravity's quota (BE-25/D16): `agy usage --json`, run under a private
// home the way t3 code does it.
//
// `agy usage` ignores `GEMINI_HOME` and reads its sign-in from
// `$HOME/.gemini/antigravity-cli/antigravity-oauth-token`. Lanework gives
// every instance a profile of its own, so the command runs under a private
// home of its own (`usageHomeDir`) holding a copy of that instance's token
// file, and never under the user's real home.
//
// NOTE: The token is a FILE this module copies and never opens: it is not
// parsed, logged, sent anywhere or reused. Only `agy` reads the copy. The
// copy follows the source (it is made again when the source's size or time
// changed) and is deleted at sign-out (`clearUsageHome`) or when the source
// is gone.
//
// Nothing here imports Electron: a spec can drive it under plain Node with a
// fake `agy`.
import { execFile } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  rmSync,
  statSync,
  utimesSync,
} from "node:fs";
import { dirname, join } from "node:path";
import {
  ANTIGRAVITY_QUOTA_MINIMUM,
  compareVersions,
} from "../../../shared/harness";
import type {
  AntigravityQuotaGroup,
  ForecastWindow,
} from "../../../shared/usage-forecast";
import {
  AGY_DEFAULT_INSTANCE_ID,
  profileAppDataDir,
  usageHomeDir,
} from "./paths";

/** The token file's name, in agy's data folder and in the private home. */
const TOKEN_NAME = "antigravity-oauth-token";

/** Where agy keeps an instance's sign-in (Lanework's profile for it). */
export function agyTokenSource(
  instanceId: string = AGY_DEFAULT_INSTANCE_ID,
  appHome?: string,
): string {
  return join(profileAppDataDir(instanceId, appHome), TOKEN_NAME);
}

/** Where the copy goes: where `agy usage` looks under its `HOME`. */
export function agyTokenCopy(
  instanceId: string = AGY_DEFAULT_INSTANCE_ID,
  appHome?: string,
): string {
  return join(
    usageHomeDir(instanceId, appHome),
    ".gemini",
    "antigravity-cli",
    TOKEN_NAME,
  );
}

function stamp(path: string): { size: number; mtimeMs: number } | null {
  try {
    const info = statSync(path);
    return info.isFile()
      ? { size: info.size, mtimeMs: Math.floor(info.mtimeMs) }
      : null;
  } catch {
    return null;
  }
}

/**
 * Make the private home's token copy match the instance's sign-in.
 *
 * The copy is refreshed when the source's size or modification time differ
 * from the copy's (copying keeps the time, so equal means the same file),
 * so a new sign-in is followed and an unchanged one costs two `stat`s.
 *
 * @returns The private home to run `agy usage` under, or null when the
 *   instance is not signed in (the copy is deleted then).
 */
export function prepareUsageHome(
  instanceId: string = AGY_DEFAULT_INSTANCE_ID,
  appHome?: string,
): string | null {
  const source = agyTokenSource(instanceId, appHome);
  const copy = agyTokenCopy(instanceId, appHome);
  const from = stamp(source);
  if (!from) {
    clearUsageHome(instanceId, appHome);
    return null;
  }
  const to = stamp(copy);
  if (!to || to.size !== from.size || to.mtimeMs !== from.mtimeMs) {
    mkdirSync(dirname(copy), { recursive: true, mode: 0o700 });
    copyFileSync(source, copy);
    chmodSync(copy, 0o600);
    // Equal times next time say "the same file": the copy takes the source's.
    try {
      const info = statSync(source);
      utimesSync(copy, info.atime, info.mtime);
    } catch {
      // The copy is then older than the source: copied again next read.
    }
  }
  return usageHomeDir(instanceId, appHome);
}

/** Delete the instance's token copy: at sign-out, and when the source is gone. */
export function clearUsageHome(
  instanceId: string = AGY_DEFAULT_INSTANCE_ID,
  appHome?: string,
): void {
  rmSync(agyTokenCopy(instanceId, appHome), { force: true });
}

// ── The answer ────────────────────────────────────────────────────────────

/** One bucket of `agy usage --json`, as Lanework draws it. */
export interface AgyQuotaWindow {
  group: AntigravityQuotaGroup;
  window: ForecastWindow;
  /** `(1 - remaining_fraction) * 100`, kept within 0 and 100. */
  usedPercent: number;
  /** Epoch ms; null when the window has not started (agy reports epoch 0). */
  resetsAt: number | null;
}

/** Why no windows came back. */
export type AgyUsageFailure =
  /** The instance has no sign-in (or a key sign-in: no account quota). */
  | "signed-out"
  /** agy is older than `agy usage` (1.5.22), or rejects the subcommand. */
  | "update"
  | "failed";

export type AgyUsageResult =
  | { ok: true; at: number; windows: AgyQuotaWindow[]; skipped: number }
  | { ok: false; reason: AgyUsageFailure };

const WINDOWS: Record<string, ForecastWindow> = {
  "5h": "five-hour",
  weekly: "weekly",
};

/** Which of agy's two quota groups a group name is; null for any other. */
export function quotaGroupOf(
  name: string | undefined,
): AntigravityQuotaGroup | null {
  if (!name) return null;
  if (/gemini/i.test(name)) return "gemini";
  if (/claude|gpt/i.test(name)) return "claude-gpt";
  return null;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Read `agy usage --json`'s output.
 *
 * `{ status, command: { name: "usage", data: { groups: [{ name, buckets: [{
 * id, name, window: "5h" | "weekly", remaining_fraction, reset_time }] }] } }
 * }`. A bucket with no finite `remaining_fraction`, a window that is neither
 * 5h nor weekly, or a group that is neither Gemini nor Claude/GPT is left
 * out and counted in `skipped`. A reset at the Unix epoch is a window that
 * has not started.
 *
 * @returns Null when it is not a successful `usage` answer with a window.
 */
export function parseAgyUsage(
  stdout: string,
  at: number,
): Extract<AgyUsageResult, { ok: true }> | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout.trim());
  } catch {
    return null;
  }
  if (!isRecord(parsed) || parsed.status !== "SUCCESS") return null;
  const command = parsed.command;
  if (!isRecord(command) || command.name !== "usage") return null;
  const data = command.data;
  const groups = isRecord(data) ? data.groups : null;
  if (!Array.isArray(groups)) return null;
  const windows: AgyQuotaWindow[] = [];
  let skipped = 0;
  for (const group of groups) {
    if (!isRecord(group)) continue;
    const key = quotaGroupOf(
      typeof group.name === "string" ? group.name : undefined,
    );
    const buckets = Array.isArray(group.buckets) ? group.buckets : [];
    if (!key) {
      skipped += buckets.length;
      continue;
    }
    for (const bucket of buckets) {
      if (!isRecord(bucket)) continue;
      const fraction = bucket.remaining_fraction;
      const window =
        typeof bucket.window === "string" ? WINDOWS[bucket.window] : undefined;
      if (
        typeof fraction !== "number" ||
        !Number.isFinite(fraction) ||
        !window
      ) {
        skipped += 1;
        continue;
      }
      const reset =
        typeof bucket.reset_time === "string"
          ? Date.parse(bucket.reset_time)
          : Number.NaN;
      windows.push({
        group: key,
        window,
        usedPercent: Math.min(100, Math.max(0, (1 - fraction) * 100)),
        resetsAt: Number.isFinite(reset) && reset > 0 ? reset : null,
      });
    }
  }
  return windows.length > 0 ? { ok: true, at, windows, skipped } : null;
}

/** What `agy usage` is run with: the private home, and what a network needs. */
function usageEnv(
  home: string,
  env: NodeJS.ProcessEnv,
): Record<string, string> {
  const out: Record<string, string> = { HOME: home, USERPROFILE: home };
  // Not the whole environment: a variable of the user's reaches agy only
  // when agy needs it to run or to reach Google.
  for (const key of [
    "PATH",
    "LANG",
    "LC_ALL",
    "TMPDIR",
    "TEMP",
    "TMP",
    "SystemRoot",
    "SSL_CERT_FILE",
    "SSL_CERT_DIR",
    "NODE_EXTRA_CA_CERTS",
    "HTTP_PROXY",
    "HTTPS_PROXY",
    "NO_PROXY",
    "http_proxy",
    "https_proxy",
    "no_proxy",
  ]) {
    const value = env[key];
    if (value) out[key] = value;
  }
  return out;
}

/** How long `agy usage` is waited on. */
const USAGE_TIMEOUT_MS = 30_000;

function run(
  file: string,
  args: string[],
  home: string,
  env: NodeJS.ProcessEnv,
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = execFile(
      file,
      args,
      {
        cwd: home,
        env: usageEnv(home, env),
        timeout: USAGE_TIMEOUT_MS,
        maxBuffer: 256 * 1024,
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        const code =
          error === null
            ? 0
            : typeof (error as { code?: unknown }).code === "number"
              ? ((error as { code: number }).code as number)
              : null;
        resolve({ code, stdout: String(stdout), stderr: String(stderr) });
      },
    );
    child.stdin?.end();
  });
}

/**
 * Run `agy usage --json` for one instance, under its private home.
 *
 * Gated at {@link ANTIGRAVITY_QUOTA_MINIMUM}: an older agy (or one that
 * rejects the subcommand) answers `update`, and is never asked. A signed-out
 * instance answers `signed-out` and its token copy is deleted. Never throws.
 *
 * @param version agy's version; null when unknown, which is asked anyway
 *   (an old agy rejects the subcommand, which reads as `update`).
 */
export async function readAgyUsage(options: {
  binary: string;
  version: string | null;
  instanceId?: string;
  appHome?: string;
  env?: NodeJS.ProcessEnv;
  now?: () => number;
}): Promise<AgyUsageResult> {
  const instanceId = options.instanceId ?? AGY_DEFAULT_INSTANCE_ID;
  try {
    if (
      options.version !== null &&
      compareVersions(options.version, ANTIGRAVITY_QUOTA_MINIMUM) < 0
    )
      return { ok: false, reason: "update" };
    const home = prepareUsageHome(instanceId, options.appHome);
    if (!home) return { ok: false, reason: "signed-out" };
    const result = await run(
      options.binary,
      ["usage", "--json"],
      home,
      options.env ?? process.env,
    );
    if (result.code === 0) {
      const parsed = parseAgyUsage(result.stdout, (options.now ?? Date.now)());
      return parsed ?? { ok: false, reason: "failed" };
    }
    if (/please sign in/i.test(result.stderr))
      return { ok: false, reason: "signed-out" };
    if (/unexpected argument "usage"/.test(result.stderr))
      return { ok: false, reason: "update" };
    return { ok: false, reason: "failed" };
  } catch {
    return { ok: false, reason: "failed" };
  }
}
