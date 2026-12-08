// Where Antigravity (`agy`) lives on this machine (BE-25): Lanework's own
// folders for it, the places its binary may be, and the folders its history
// is read from.
//
// NOTE: Paths and resolution only. No spawning, no downloads, and no file
// of agy's own is opened except to see whether it exists (and, for the
// the install script's target). The wave-2 streams
// (engine, installer, usage) compile against these names, so a change here
// is a change to all of them.
import { existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { defaultInstanceId, isInstanceId } from "../../../shared/accounts";
import { appHomeDir } from "../paths";

/** Google's install script: `curl -fsSL <this> | bash` (BE-25/D9, tier 2). */
export const AGY_INSTALL_SCRIPT_URL =
  "https://antigravity.google/cli/install.sh";

/** The command name agy answers to on a PATH. */
export const AGY_COMMAND = "agy";

/** The id of the default Antigravity instance: the harness's own name. */
export const AGY_DEFAULT_INSTANCE_ID = defaultInstanceId("antigravity");

/**
 * Lanework's folder for everything Antigravity: `<app home>/antigravity`.
 *
 * It follows `LANEWORK_HOME` like every other app path, so a test never
 * touches the user's real one.
 */
export function antigravityHomeDir(home = appHomeDir()): string {
  return join(home, "antigravity");
}

/** @throws When `instanceId` is not one main could have minted. */
function checkedInstanceId(instanceId: string): string {
  if (!isInstanceId(instanceId))
    throw new Error("That Antigravity instance id is not valid.");
  return instanceId;
}

/**
 * One instance's `GEMINI_HOME`: `<antigravity home>/profiles/<instanceId>`.
 *
 * Every instance, the default included, runs on a private profile of its
 * own (`agy acp --gemini-dir <this>`, `GEMINI_HOME=<this>`). agy writes its
 * sign-in and its conversations under `antigravity-acp/` inside it, so
 * Lanework never writes into the user's `~/.gemini`.
 *
 * @throws When `instanceId` is not a valid instance id.
 */
export function profileDir(
  instanceId: string = AGY_DEFAULT_INSTANCE_ID,
  home = appHomeDir(),
): string {
  return join(
    antigravityHomeDir(home),
    "profiles",
    checkedInstanceId(instanceId),
  );
}

/** The `--app-data-dir` agy is given, under the profile (what agy keeps there). */
export const AGY_APP_DATA_NAME = "antigravity-acp";

/** Where agy keeps an instance's own data: `<profile>/antigravity-acp`. */
export function profileAppDataDir(
  instanceId: string = AGY_DEFAULT_INSTANCE_ID,
  home = appHomeDir(),
): string {
  return join(profileDir(instanceId, home), AGY_APP_DATA_NAME);
}

/**
 * The private `HOME` `agy usage --json` runs under:
 * `<antigravity home>/usage-home/<instanceId>`.
 *
 * Its `.gemini/antigravity-cli/` is where the usage stream's token copy goes
 * (BE-25 V6); nothing else may write credentials anywhere.
 *
 * @throws When `instanceId` is not a valid instance id.
 */
export function usageHomeDir(
  instanceId: string = AGY_DEFAULT_INSTANCE_ID,
  home = appHomeDir(),
): string {
  return join(
    antigravityHomeDir(home),
    "usage-home",
    checkedInstanceId(instanceId),
  );
}

/**
 * Where Google's install script puts agy: `~/.local/bin/agy`, or
 * `%LOCALAPPDATA%\agy\bin\agy.exe` on Windows.
 */
export function installScriptTarget(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  home = homedir(),
): string {
  if (platform === "win32")
    return join(
      env.LOCALAPPDATA || join(home, "AppData", "Local"),
      "agy",
      "bin",
      "agy.exe",
    );
  return join(home, ".local", "bin", "agy");
}

/** Which tier of the install order a binary came from (BE-25/D9). */
export type AgyBinarySource = "path" | "install-script";

export interface AgyBinary {
  path: string;
  source: AgyBinarySource;
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/** The first `agy` an environment's PATH holds, or null. */
function agyOnPath(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
): string | null {
  const names =
    platform === "win32" ? ["agy.exe", "agy.cmd", "agy"] : [AGY_COMMAND];
  const key =
    Object.keys(env).find((name) => name.toUpperCase() === "PATH") ?? "PATH";
  for (const dir of (env[key] ?? "").split(delimiter)) {
    if (!dir) continue;
    for (const name of names) {
      const candidate = join(dir, name);
      if (isFile(candidate)) return candidate;
    }
  }
  return null;
}

/**
 * The agy to run: the first of `agy` on PATH, then the install script's
 * target. Null when none exists.
 *
 * It only says a file is there. Whether it is a version Lanework serves
 * (`CLI_MINIMUMS`, `ANTIGRAVITY_CEILING` in `shared/harness.ts`) is for the
 * caller to probe, and a failing one falls through to the next tier there.
 * To RUN agy, take `agyCli` (`installation.ts`), the one resolver that does
 * both and that the chat, its model probe and the sign-in share.
 *
 * NOTE: A GUI-launched app has a short PATH. Pass the login shell's PATH as
 * `env` when it is known (`harness/probe.ts`).
 */
export function resolveAgyBinary(options?: {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  home?: string;
}): AgyBinary | null {
  return agyBinaries(options)[0] ?? null;
}

/**
 * Every existing agy in the install order, so a caller whose probe refuses
 * the first (too old, 2.0 or newer) can try the next.
 */
export function agyBinaries(options?: {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  home?: string;
}): AgyBinary[] {
  const env = options?.env ?? process.env;
  const platform = options?.platform ?? process.platform;
  const found: AgyBinary[] = [];
  const onPath = agyOnPath(env, platform);
  if (onPath) found.push({ path: onPath, source: "path" });
  const script = installScriptTarget(platform, env, options?.home);
  if (isFile(script) && !found.some((entry) => entry.path === script))
    found.push({ path: script, source: "install-script" });
  return found;
}

/**
 * The folders agy's conversation history is read from for the token backfill
 * (BE-25/D17): the ones agy itself and its IDE keep under `~/.gemini` and
 * `~/.config`, then Lanework's own profiles.
 *
 * Folders only, listed whether or not they exist: the scanner skips a
 * missing one. Lanework's profiles are `<profile>/antigravity-acp`, one per
 * instance directory found under `<antigravity home>/profiles`.
 */
export function historyRoots(
  options: { home?: string; appHome?: string; instanceIds?: string[] } = {},
): string[] {
  const home = options.home ?? homedir();
  const roots = [
    join(home, ".gemini", "antigravity"),
    join(home, ".gemini", "antigravity-cli"),
    join(home, ".gemini", "antigravity-ide"),
    join(home, ".gemini", "antigravity-backup"),
    join(home, ".config", "antigravity"),
  ];
  for (const id of options.instanceIds ?? [AGY_DEFAULT_INSTANCE_ID])
    roots.push(profileAppDataDir(id, options.appHome));
  return roots;
}

/** Whether Lanework's own profile folder for an instance exists yet. */
export function hasProfile(
  instanceId: string = AGY_DEFAULT_INSTANCE_ID,
  home = appHomeDir(),
): boolean {
  return existsSync(profileDir(instanceId, home));
}
