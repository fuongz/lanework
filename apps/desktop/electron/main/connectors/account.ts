// The claude.ai account's connectors (Gmail, Calendar, Figma…) for FE-166.
// No config file lists them.
//
// NOTE: The one record on disk is `claudeAiMcpEverConnected` in
// `~/.claude.json` (`readClaudeAiHint`), which only grows. The live list comes
// from `claude mcp list`, which health-checks every server, starting each stdio
// one (about 12 s on the dev machine). So it runs ONLY from `refreshAccount()`,
// which the user's Refresh calls. It never runs at app start, on a spawn or on a
// timer. One run at a time, 20 s at most. Its result is kept in the app home
// with `scannedAt` and read back lazily, once.
//
// Only each connector's name and status leave this file: the URL on its line
// is read past, never stored (a query string may hold a token). A status that
// is not `Connected` is kept as the CLI said it (FE-249), with any URL in it
// cut to its host and the rest through `redact()`.
//
// One scan per Claude account (FE-195): each account has its own connectors,
// so the scan runs with that account's env and is kept under its key.
//
// Nothing here imports Electron.
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Connector } from "../../../shared/connectors";
import { redact } from "../../hook/redact";
import { afterMarker, runInLoginShell } from "../harness/shell";
import { appHomeDir } from "../paths";
import { exportWords } from "../terminal/shell-env";

/** What one account scan found; `scannedAt` is ISO 8601. */
export type AccountScan = {
  scannedAt: string;
  connectors: {
    name: string;
    auth: NonNullable<Connector["auth"]>;
    /** The status as the CLI said it, when not `ok` (FE-249). */
    error?: string;
  }[];
};

/** How much of a status is kept: one line, not a log. */
const STATUS_MAX = 300;

/**
 * A status as it may be shown: without its leading mark, with any URL cut to
 * its host and the rest through the checkpoint hook's `redact()`, one line.
 */
export function shownStatus(status: string): string {
  const plain = status
    .replace(/^[^\p{L}\p{N}]+/u, "")
    .replace(/\bhttps?:\/\/([^/\s?#]+)[^\s]*/gi, "$1")
    .replace(/\s+/g, " ")
    .trim();
  const safe = redact(plain);
  return safe.length > STATUS_MAX ? `${safe.slice(0, STATUS_MAX - 1)}…` : safe;
}

/** How long `claude mcp list` may take, shell start included. */
const SCAN_MS = 20_000;
/** Connectors kept from one scan; more is not an account's list. */
const SCAN_MAX = 500;

const START = "__lanework_connectors_scan_start__";
const MISSING = "__lanework_connectors_scan_missing__";

/** Which Claude account a scan is for: its key, and the env that selects it. */
export type ClaudeAccountRef = { key: string; env: Record<string, string> };

/** The Default account: the CLI as it runs with no account env. */
export const DEFAULT_ACCOUNT: ClaudeAccountRef = { key: "default", env: {} };

/** Where an account's last scan is kept; the Default keeps the old name. */
export function accountCachePath(
  home = appHomeDir(),
  key = DEFAULT_ACCOUNT.key,
): string {
  const name =
    key === DEFAULT_ACCOUNT.key
      ? "claude-account.json"
      : `claude-account-${key.replace(/[^A-Za-z0-9_-]/g, "")}.json`;
  return join(home, "connectors", name);
}

/**
 * The claude.ai lines of `claude mcp list`:
 * `claude.ai Gmail: https://… - ✔ Connected`, `… - ! Needs authentication`,
 * `… - ✘ Failed to connect — …`. Every other line is skipped.
 */
export function parseClaudeMcpList(output: string): AccountScan["connectors"] {
  const found = new Map<string, AccountScan["connectors"][number]>();
  for (const line of output.split(/\r?\n/)) {
    const match =
      /^(claude\.ai [^:]{1,200}): \S+(?: \([A-Za-z]+\))? +- +(.+)$/.exec(
        line.trim(),
      );
    const name = match?.[1]?.trim();
    if (!name || found.has(name)) continue;
    const status = match?.[2] ?? "";
    const auth: NonNullable<Connector["auth"]> = /needs auth/i.test(status)
      ? "needs-auth"
      : /^\W*connected\b/i.test(status)
        ? "ok"
        : /fail|error|✘|✗/i.test(status)
          ? "failed"
          : "unknown";
    // FE-249: keep what the CLI said, not just "unknown".
    const error = auth === "ok" ? "" : shownStatus(status);
    found.set(name, { name, auth, ...(error ? { error } : {}) });
    if (found.size >= SCAN_MAX) break;
  }
  return [...found.values()];
}

function isScan(value: unknown): value is AccountScan {
  if (!value || typeof value !== "object") return false;
  const scan = value as Partial<AccountScan>;
  return (
    typeof scan.scannedAt === "string" &&
    Array.isArray(scan.connectors) &&
    scan.connectors.every(
      (entry) =>
        !!entry &&
        typeof entry.name === "string" &&
        ["ok", "needs-auth", "failed", "unknown"].includes(entry.auth) &&
        (entry.error === undefined || typeof entry.error === "string"),
    )
  );
}

const cached = new Map<string, Promise<AccountScan | null>>();
const running = new Map<string, Promise<AccountScan>>();

/** An account's last scan, read from disk once; null when none ran yet. */
export function accountScan(
  account: ClaudeAccountRef = DEFAULT_ACCOUNT,
): Promise<AccountScan | null> {
  const known = cached.get(account.key);
  if (known) return known;
  const read = readFile(
    accountCachePath(appHomeDir(), account.key),
    "utf8",
  ).then(
    (text) => {
      try {
        const value: unknown = JSON.parse(text);
        return isScan(value) ? value : null;
      } catch {
        return null;
      }
    },
    () => null,
  );
  cached.set(account.key, read);
  return read;
}

async function save(scan: AccountScan, key: string): Promise<void> {
  const path = accountCachePath(appHomeDir(), key);
  await mkdir(dirname(path), { recursive: true });
  const temp = `${path}.${process.pid}.tmp`;
  await writeFile(temp, `${JSON.stringify(scan, null, 2)}\n`, { mode: 0o600 });
  await rename(temp, path);
}

async function scan(account: ClaudeAccountRef): Promise<AccountScan> {
  if (process.platform === "win32")
    throw new Error("Connector scan is not available on Windows.");
  const line = (marker: string) => `printf '\\n%s\\n' '${marker}'`;
  const script = [
    `if ! command -v claude >/dev/null 2>&1; then ${line(MISSING)}; exit 0; fi`,
    line(START),
    // After the user's shell profile, so its own exports cannot win.
    `${exportWords(account.env)}claude mcp list </dev/null 2>&1`,
  ].join("; ");
  const { stdout, code } = await runInLoginShell(script, {
    timeoutMs: SCAN_MS,
  });
  if (afterMarker(stdout, MISSING) !== null)
    throw new Error("Claude Code is not installed.");
  const own = afterMarker(stdout, START);
  if (own === null || code === null)
    throw new Error("Claude Code did not list its connectors in time.");
  const result: AccountScan = {
    scannedAt: new Date().toISOString(),
    connectors: parseClaudeMcpList(own),
  };
  if (code !== 0 && !result.connectors.length)
    throw new Error("Claude Code could not list its connectors.");
  await save(result, account.key);
  return result;
}

/**
 * Run the account scan now, or join the one running.
 *
 * @throws When the CLI is missing, timed out or failed; the last scan stays.
 */
export function refreshAccount(
  account: ClaudeAccountRef = DEFAULT_ACCOUNT,
): Promise<AccountScan> {
  const joined = running.get(account.key);
  if (joined) return joined;
  const run = scan(account)
    .then((result) => {
      cached.set(account.key, Promise.resolve(result));
      return result;
    })
    .finally(() => {
      running.delete(account.key);
    });
  running.set(account.key, run);
  return run;
}
