// One Antigravity instance's private `GEMINI_HOME` (BE-25/D6, D10), and the
// environment and arguments `agy acp` starts with.
//
// - The profile is `<app home>/antigravity/profiles/<instance>` (`paths.ts`),
//   0700, with `antigravity-acp/settings.json` naming the sign-in method.
//   agy keeps its sign-in and its conversations under `antigravity-acp/`
//   there, so Lanework never writes into the user's `~/.gemini`.
// - The user's `~/.gemini/config/mcp_config.json` is linked into it, so
//   their own MCP servers still load; Lanework's go per session instead
//   (`session/new` `mcpServers`). On Windows, where a file link needs
//   elevation, it is copied.
// - The child's environment is built whole (nothing of this process is
//   inherited): the ambient Google variables are removed, and a key is
//   handed over only for the method that uses one.
//
// NOTE: No credential is ever read, logged or sent here. `settings.json`
// names the method only; the API key goes into the child's environment and
// nowhere else. Nothing imports Electron.
import {
  chmod,
  copyFile,
  lstat,
  mkdir,
  readFile,
  readlink,
  rm,
  stat,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { AntigravityAuthMethod } from "../../../shared/accounts";
import { AGY_APP_DATA_NAME, profileAppDataDir, profileDir } from "./paths";

/** agy's `authenticate` method id for each of Lanework's sign-ins. */
export const AGY_AUTH_METHOD_IDS: Record<AntigravityAuthMethod, string> = {
  google: "oauth-personal",
  enterprise: "oauth-business",
  "api-key": "gemini-api-key",
  vertex: "agent-platform",
};

/** How an instance signs in. The key lives only in main's memory. */
export interface AgyAuth {
  method: AntigravityAuthMethod;
  /** The Gemini API key (`api-key`), or Agent Platform's (`vertex`). */
  apiKey?: string;
  /** Gemini Enterprise and Agent Platform: the GCP project and location. */
  gcpProject?: string;
  gcpLocation?: string;
}

/** The Google sign-in every instance has until it is told another. */
export const AGY_DEFAULT_AUTH: AgyAuth = { method: "google" };

/** One instance's profile, ready for `agy acp`. */
export interface AgyProfile {
  /** `GEMINI_HOME`: `--gemini-dir`. */
  dir: string;
  /** `<dir>/antigravity-acp`: where agy keeps the instance's own data. */
  appDataDir: string;
}

/**
 * Variables the child never inherits: credentials, Google project picks,
 * and agy's own switches, which Lanework sets itself.
 */
const STRIPPED = new Set([
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "GOOGLE_APPLICATION_CREDENTIALS",
  "GOOGLE_CLOUD_PROJECT",
  "GOOGLE_CLOUD_LOCATION",
  "GOOGLE_CLOUD_QUOTA_PROJECT",
  "GOOGLE_GENAI_USE_VERTEXAI",
  "GCLOUD_PROJECT",
  "CLOUDSDK_CORE_PROJECT",
  "AGY_ACP_CCPA_PROJECT",
  "AGY_ACP_ENABLE_OAUTH",
  "GEMINI_HOME",
  "AGY_CLI_FORCE_FILE_TOKEN_STORAGE",
  "AGY_CLI_DISABLE_AUTO_UPDATE",
  "BROWSER",
  "SSH_CONNECTION",
  "PYTHONUNBUFFERED",
  "ELECTRON_RUN_AS_NODE",
  "CHROME_CRASHPAD_PIPE_NAME",
]);

/** The profile's `settings.json`: the method's name, never a credential. */
function settingsText(auth: AgyAuth): string {
  const gcp = {
    ...(auth.gcpProject ? { project: auth.gcpProject } : {}),
    ...(auth.gcpLocation ? { location: auth.gcpLocation } : {}),
  };
  return `${JSON.stringify({
    auth: { type: AGY_AUTH_METHOD_IDS[auth.method] },
    ...(Object.keys(gcp).length ? { gcp } : {}),
  })}\n`;
}

/** The user's own `~/.gemini/config/mcp_config.json`. */
export function userMcpConfigPath(home = homedir()): string {
  return join(home, ".gemini", "config", "mcp_config.json");
}

/** The profile's `config/mcp_config.json`, linked to the user's. */
export function profileMcpConfigPath(dir: string): string {
  return join(dir, "config", "mcp_config.json");
}

/**
 * Link the user's `mcp_config.json` into the profile (copy it on Windows),
 * or drop a link whose target is gone. Best effort: a profile without it
 * still runs, with Lanework's servers only.
 */
async function linkUserMcpConfig(
  dir: string,
  userHome: string,
  platform: NodeJS.Platform,
): Promise<void> {
  const link = profileMcpConfigPath(dir);
  const target = userMcpConfigPath(userHome);
  const present = await stat(target)
    .then((info) => info.isFile())
    .catch(() => false);
  const existing = await lstat(link).catch(() => null);
  if (!present) {
    // A dangling link would make agy fail to create its own file there.
    if (existing?.isSymbolicLink()) await unlink(link).catch(() => {});
    return;
  }
  await mkdir(dirname(link), { recursive: true, mode: 0o700 });
  if (platform === "win32") {
    await copyFile(target, link).catch(() => {});
    return;
  }
  if (existing?.isSymbolicLink()) {
    const to = await readlink(link).catch(() => null);
    if (to && resolve(dirname(link), to) === target) return;
    await unlink(link);
  } else if (existing?.isFile()) {
    // agy writes an empty placeholder when it starts without the link; a
    // file with content is the profile's own and is kept.
    if (existing.size > 0) return;
    await unlink(link);
  } else if (existing) return;
  await symlink(target, link, "file");
}

/**
 * Make instance `instanceId`'s profile ready: its folders (0700), its
 * `settings.json`, and the user's MCP config linked in.
 *
 * @throws When the folders or `settings.json` cannot be written.
 */
export async function prepareProfile(options: {
  instanceId?: string;
  auth?: AgyAuth;
  /** The user's real home, for `~/.gemini`. */
  userHome?: string;
  /** Lanework's app home; a test seam. */
  appHome?: string;
  platform?: NodeJS.Platform;
}): Promise<AgyProfile> {
  const auth = options.auth ?? AGY_DEFAULT_AUTH;
  const platform = options.platform ?? process.platform;
  const dir = profileDir(options.instanceId, options.appHome);
  const appDataDir = profileAppDataDir(options.instanceId, options.appHome);
  for (const folder of [dir, appDataDir]) {
    await mkdir(folder, { recursive: true, mode: 0o700 });
    if (platform !== "win32") await chmod(folder, 0o700);
  }
  const settings = join(appDataDir, "settings.json");
  const text = settingsText(auth);
  const before = await readFile(settings, "utf8").catch(() => null);
  if (before !== text) await writeFile(settings, text, { mode: 0o600 });
  await linkUserMcpConfig(dir, options.userHome ?? homedir(), platform).catch(
    () => {},
  );
  return { dir, appDataDir };
}

/** `agy acp`'s arguments for `profile`: fixed, nothing the page typed. */
export function agyAcpArgs(profile: AgyProfile): string[] {
  return [
    "acp",
    "--gemini-dir",
    profile.dir,
    "--app-data-dir",
    // agy joins it under `--gemini-dir`, even when it is absolute.
    AGY_APP_DATA_NAME,
  ];
}

/**
 * The whole environment `agy acp` starts with: `base` (the login shell's,
 * plus Lanework's own variables) without the ambient Google ones, the
 * profile's switches, and the key of a method that uses one.
 *
 * - `GEMINI_HOME` and the file storage keep the sign-in in the profile.
 * - `AGY_CLI_FORCE_FILE_TOKEN_STORAGE` keeps the sign-in in the profile
 *   instead of the one keyring entry every profile (and the user's own
 *   `agy`) shares; without it agy signs in from the keyring (1.5.26).
 * - A Google sign-in looks like a remote one (`SSH_CONNECTION`), so agy
 *   never opens a browser by itself.
 * - `browser`, when given, is what agy runs to open a link (the sign-in's
 *   capture); absent, it opens none Lanework set.
 */
export function agyEnv(
  profile: AgyProfile,
  base: Record<string, string | undefined>,
  auth: AgyAuth = AGY_DEFAULT_AUTH,
  browser?: string,
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(base)) {
    // Windows treats the keys case-insensitively: drop every spelling.
    if (value === undefined || STRIPPED.has(key.toUpperCase())) continue;
    env[key] = value;
  }
  if (auth.method === "api-key" && auth.apiKey)
    env.GEMINI_API_KEY = auth.apiKey;
  if (auth.method === "vertex" && auth.apiKey) env.GOOGLE_API_KEY = auth.apiKey;
  if (auth.method === "google")
    env.SSH_CONNECTION = base.SSH_CONNECTION || "127.0.0.1 0 127.0.0.1 0";
  env.GEMINI_HOME = profile.dir;
  env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE = "1";
  // agy's troubleshooting docs say "true"; the CLI keeps updating with "1".
  env.AGY_CLI_DISABLE_AUTO_UPDATE = "true";
  if (browser) env.BROWSER = browser;
  return env;
}

/**
 * Wait until the user's linked MCP servers have loaded in a process started
 * at `spawnedAt`, for at most `timeoutMs`.
 *
 * agy loads `config/mcp_config.json` after the session starts, so a prompt
 * sent at once misses their tools. It rewrites
 * `antigravity-acp/mcp/<server>/` once a server has listed them; a broken
 * server costs the whole wait, never more.
 *
 * NOTE: Reads the server names only, never their settings.
 */
export async function waitForProfileMcp(
  profile: AgyProfile,
  spawnedAt: number,
  timeoutMs = 5_000,
): Promise<void> {
  let names: string[];
  try {
    const parsed = JSON.parse(
      await readFile(profileMcpConfigPath(profile.dir), "utf8"),
    ) as { mcpServers?: Record<string, { disabled?: unknown }> };
    names = Object.entries(parsed.mcpServers ?? {})
      .filter(([, server]) => server?.disabled !== true)
      .map(([name]) => name)
      .filter((name) => /^[A-Za-z0-9._-]{1,128}$/.test(name));
  } catch {
    return;
  }
  if (!names.length) return;
  const until = Date.now() + timeoutMs;
  const loaded = (name: string) =>
    stat(join(profile.appDataDir, "mcp", name))
      .then((info) => info.mtimeMs >= spawnedAt)
      .catch(() => false);
  while (Date.now() < until) {
    if ((await Promise.all(names.map(loaded))).every(Boolean)) return;
    await new Promise((done) => setTimeout(done, 100));
  }
}

/**
 * Remove what one session left in the profile: its database and its
 * `brain/` folder. For a session Lanework opened only to read the model
 * list; never a conversation of the user's.
 *
 * NOTE: `sessionId` must be a UUID agy named, so no path is built from
 * anything else.
 */
export async function removeProfileSession(
  profile: AgyProfile,
  sessionId: string,
): Promise<void> {
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      sessionId,
    )
  )
    return;
  const base = join(profile.appDataDir, "conversations", sessionId);
  for (const suffix of [".db", ".db-wal", ".db-shm", ".db-journal", ".meta"])
    await rm(`${base}${suffix}`, { force: true }).catch(() => {});
  await rm(join(profile.appDataDir, "brain", sessionId), {
    recursive: true,
    force: true,
  }).catch(() => {});
}
