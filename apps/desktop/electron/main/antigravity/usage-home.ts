// Antigravity's quota (BE-25/D16): `agy usage --json`, run under a private
// home the way t3 code does it.
//
// `agy usage` ignores `GEMINI_HOME` and reads its sign-in from
// `$HOME/.gemini/antigravity-cli/antigravity-oauth-token`. Lanework gives
// every instance a profile of its own, so the command runs under a private
// home of its own (`usageHomeDir`) holding a copy of that instance's token
// file, and never under the user's real home.
//
// The copy is kept in step with the profile's file in both directions (BE-28),
// because `agy usage` may refresh the OAuth token (Google rotates refresh
// tokens) and so may `agy acp`, which writes the profile's file:
//
// - before a run, the profile's file is copied to the copy only when it has
//   changed since the last sync (a new sign-in or an `agy acp` refresh), or
//   when there is no copy yet. An unchanged profile never overwrites a copy
//   that `agy usage` refreshed;
// - after a run, a copy that changed while the profile did not is copied back
//   to the profile. When both changed the profile wins and nothing is written
//   back (the next run copies it over the copy).
//
// A sidecar (`token-sync.json`, 0600) in the private home records the size,
// modification time and inode of both files at the last sync, nothing else.
//
// NOTE: The token is a FILE this module only copies, renames, stats and
// deletes. It is never read, parsed, hashed, logged or sent anywhere; only
// `agy` opens it. Both copies are written through a 0600 temp file and an
// atomic rename, and the temp file is removed on failure. Sign-out
// (`clearUsageHome`) deletes the copy and the sidecar; a run that started
// before it can no longer write anything.
//
// Nothing here imports Electron: a spec can drive it under plain Node with a
// fake `agy`.
import { execFile } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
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

/** The sidecar's name, in the private home's root (not where agy looks). */
const SYNC_NAME = "token-sync.json";

/** Where agy keeps an instance's sign-in (Lanework's profile for it). */
export function agyTokenSource(
  instanceId: string = AGY_DEFAULT_INSTANCE_ID,
  appHome?: string,
): string {
  return join(profileAppDataDir(instanceId, appHome), TOKEN_NAME);
}

/** Where the private copy goes: where `agy usage` looks under its `HOME`. */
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

/** The sidecar holding both files' stamps at the last sync. */
export function usageSyncFile(
  instanceId: string = AGY_DEFAULT_INSTANCE_ID,
  appHome?: string,
): string {
  return join(usageHomeDir(instanceId, appHome), SYNC_NAME);
}

/** What identifies a file's version without opening it. */
interface Stamp {
  size: number;
  mtimeMs: number;
  ino: number;
}

interface SyncState {
  profile: Stamp;
  copy: Stamp;
}

function stamp(path: string): Stamp | null {
  try {
    const info = statSync(path);
    return info.isFile()
      ? {
          size: info.size,
          mtimeMs: Math.floor(info.mtimeMs),
          ino: info.ino,
        }
      : null;
  } catch {
    return null;
  }
}

const same = (a: Stamp | null, b: Stamp | null): boolean =>
  !!a && !!b && a.size === b.size && a.mtimeMs === b.mtimeMs && a.ino === b.ino;

const isStamp = (value: unknown): value is Stamp =>
  typeof value === "object" &&
  value !== null &&
  ["size", "mtimeMs", "ino"].every(
    (key) => typeof (value as Record<string, unknown>)[key] === "number",
  );

/** The sidecar (stamps only); null when missing or not ours. */
function readSync(path: string): SyncState | null {
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (typeof parsed !== "object" || parsed === null) return null;
    const { profile, copy } = parsed as Record<string, unknown>;
    return isStamp(profile) && isStamp(copy) ? { profile, copy } : null;
  } catch {
    return null;
  }
}

/** Write the sidecar through a temp file and a rename, 0600. */
function writeSync(path: string, state: SyncState): void {
  const temp = `${path}.${process.pid}.tmp`;
  try {
    writeFileSync(temp, JSON.stringify(state), { mode: 0o600 });
    chmodSync(temp, 0o600);
    renameSync(temp, path);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}

/**
 * Copy a token file next to its destination and rename it into place (0600,
 * the source's times). The temp file is removed when anything fails.
 *
 * @param beforeRename Runs right before the rename; false abandons the copy.
 * @returns Whether the destination was replaced.
 */
function copyAtomic(
  from: string,
  to: string,
  beforeRename: () => boolean = () => true,
): boolean {
  const temp = join(
    dirname(to),
    `.tmp-sync-${process.pid}-${Math.random().toString(36).slice(2)}`,
  );
  try {
    copyFileSync(from, temp);
    chmodSync(temp, 0o600);
    try {
      const info = statSync(from);
      utimesSync(temp, info.atime, info.mtime);
    } catch {
      // The times only make the copy look like its source.
    }
    if (!beforeRename()) {
      rmSync(temp, { force: true });
      return false;
    }
    renameSync(temp, to);
    return true;
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}

/** Bumped by `clearUsageHome`: a run that began before it may write nothing. */
const generations = new Map<string, number>();

function generationOf(instanceId: string, appHome?: string): number {
  return generations.get(`${appHome ?? ""}\0${instanceId}`) ?? 0;
}

/**
 * Make the private home's token copy usable for a run.
 *
 * The profile's file is copied over the copy only when it changed since the
 * last sync (size, time or inode differ from the sidecar's), or the copy or
 * the sidecar is missing. Otherwise the copy is left alone, so a token that
 * `agy usage` refreshed is not overwritten by the older profile file.
 *
 * @returns The private home to run `agy usage` under, or null when the
 *   instance is not signed in (the copy and the sidecar are deleted then).
 */
export function prepareUsageHome(
  instanceId: string = AGY_DEFAULT_INSTANCE_ID,
  appHome?: string,
): string | null {
  const source = agyTokenSource(instanceId, appHome);
  const copy = agyTokenCopy(instanceId, appHome);
  const sidecar = usageSyncFile(instanceId, appHome);
  const from = stamp(source);
  if (!from) {
    clearUsageHome(instanceId, appHome);
    return null;
  }
  const state = readSync(sidecar);
  if (!state || !same(state.profile, from) || !stamp(copy)) {
    mkdirSync(dirname(copy), { recursive: true, mode: 0o700 });
    copyAtomic(source, copy);
    const copied = stamp(copy);
    // `from` was taken before the copy: a profile that changed meanwhile
    // differs from it next time and is copied again.
    if (copied) writeSync(sidecar, { profile: from, copy: copied });
  }
  return usageHomeDir(instanceId, appHome);
}

/**
 * After a run: hand a token that `agy usage` refreshed back to the profile.
 *
 * Writes only when the copy changed since the last sync and the profile did
 * not. When both changed the profile wins (nothing is written; the next
 * {@link prepareUsageHome} copies it over the copy). It writes nothing when
 * the instance was signed out since the run began (`generation`, from
 * {@link usageGeneration}), when the sidecar or the profile's file is gone,
 * or when the profile changed while the copy was being made ready (checked
 * again right before the rename, which narrows the race with `agy acp`).
 *
 * @returns Whether the profile's file was replaced.
 */
export function settleUsageHome(
  instanceId: string = AGY_DEFAULT_INSTANCE_ID,
  appHome?: string,
  generation: number = generationOf(instanceId, appHome),
): boolean {
  try {
    if (generation !== generationOf(instanceId, appHome)) return false;
    const source = agyTokenSource(instanceId, appHome);
    const copy = agyTokenCopy(instanceId, appHome);
    const sidecar = usageSyncFile(instanceId, appHome);
    const state = readSync(sidecar);
    if (!state) return false;
    const copied = stamp(copy);
    if (!copied || same(state.copy, copied)) return false;
    if (!same(state.profile, stamp(source))) return false;
    const replaced = copyAtomic(
      copy,
      source,
      () =>
        generation === generationOf(instanceId, appHome) &&
        same(state.profile, stamp(source)),
    );
    if (!replaced) return false;
    const profile = stamp(source);
    const after = stamp(copy);
    if (profile && after) writeSync(sidecar, { profile, copy: after });
    return true;
  } catch {
    return false;
  }
}

/** The mark a run takes after {@link prepareUsageHome}, for {@link settleUsageHome}. */
export function usageGeneration(
  instanceId: string = AGY_DEFAULT_INSTANCE_ID,
  appHome?: string,
): number {
  return generationOf(instanceId, appHome);
}

/**
 * Delete the instance's token copy and its sidecar: at sign-out, and when the
 * profile's file is gone. Never touches the profile. Runs already under way
 * can no longer write back.
 */
export function clearUsageHome(
  instanceId: string = AGY_DEFAULT_INSTANCE_ID,
  appHome?: string,
): void {
  const key = `${appHome ?? ""}\0${instanceId}`;
  generations.set(key, (generations.get(key) ?? 0) + 1);
  rmSync(agyTokenCopy(instanceId, appHome), { force: true });
  rmSync(usageSyncFile(instanceId, appHome), { force: true });
}

/** One `agy usage` at a time per instance: they share one copy. */
const locks = new Map<string, Promise<unknown>>();

async function withInstanceLock<T>(
  key: string,
  task: () => Promise<T>,
): Promise<T> {
  const previous = locks.get(key) ?? Promise.resolve();
  const next = previous.then(task, task);
  const tail = next.catch(() => undefined);
  locks.set(key, tail);
  try {
    return await next;
  } finally {
    if (locks.get(key) === tail) locks.delete(key);
  }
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
  const out: Record<string, string> = {
    HOME: home,
    USERPROFILE: home,
    // The sign-in is a file in this home. Without the switch a token refresh
    // writes to the OS keyring, and under this private home macOS has no
    // keychain: it shows "Keychain Not Found". The same two switches
    // `agyEnvironment` (login.ts) and `agyEnv` (profile.ts) set; they are not
    // imported because those modules load Electron.
    AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "1",
    AGY_CLI_DISABLE_AUTO_UPDATE: "true",
  };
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
 * instance answers `signed-out` and its token copy is deleted. A token that
 * agy refreshed is handed back to the profile ({@link settleUsageHome}).
 * Runs for one instance queue. Never throws.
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
    return await withInstanceLock(
      `${options.appHome ?? ""}\0${instanceId}`,
      async () => {
        const home = prepareUsageHome(instanceId, options.appHome);
        if (!home) return { ok: false, reason: "signed-out" } as const;
        const generation = usageGeneration(instanceId, options.appHome);
        const result = await run(
          options.binary,
          ["usage", "--json"],
          home,
          options.env ?? process.env,
        );
        // agy may have refreshed the token whatever it answered.
        settleUsageHome(instanceId, options.appHome, generation);
        if (result.code === 0) {
          const parsed = parseAgyUsage(
            result.stdout,
            (options.now ?? Date.now)(),
          );
          return parsed ?? ({ ok: false, reason: "failed" } as const);
        }
        if (/please sign in/i.test(result.stderr))
          return { ok: false, reason: "signed-out" } as const;
        if (/unexpected argument "usage"/.test(result.stderr))
          return { ok: false, reason: "update" } as const;
        return { ok: false, reason: "failed" } as const;
      },
    );
  } catch {
    return { ok: false, reason: "failed" };
  }
}
