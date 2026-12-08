// Where the user's own `claude` (or `codex`, `opencode` or Antigravity's
// `agy`) is, for the headless engine (FE-62/D1, FE-104, BE-25).
//
// Found the way the terminal finds agent CLIs (`terminal/agents.ts`): the
// user's login AND interactive shell is asked, because Claude's installer may
// put `claude` in the profile as an alias no PATH lookup finds. The engine
// then runs the binary with that shell's PATH, so the tools Claude runs find
// what a tab would.
//
// NOTE: The binary runs directly: never through a shell, never a string the
// page sent.
//
// NOTE: The environment carries the variables of the harness instance the
// caller names (FE-197), read at every call, never cached: a conversation
// moved to another instance runs on it from its next process on. Nothing is
// added for a default instance, or when no instance is named.
import { spawn } from "node:child_process";
import { access, constants } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { findInstance, instanceEnv } from "../accounts/instances";
import { AGY_COMMAND, agyBinaries } from "../antigravity/paths";
import { defaultShell, shellEnv } from "../terminal/shell-env";

/** An agent CLI's binary and the environment to run it with. */
export interface ClaudeCli {
  file: string;
  env: Record<string, string>;
}

/** The CLIs the chat runs, by their harness's name. */
export type CliName = "claude" | "codex" | "opencode" | "antigravity";

/** The command each CLI answers to on a PATH: Antigravity's is `agy`. */
function commandOf(name: CliName): string {
  return name === "antigravity" ? AGY_COMMAND : name;
}

/** Fences the probe's answers off from whatever the shell profile prints. */
const MARK = "__lanework_agent_cli__";
/** How long a found CLI is trusted before the shell is asked again. */
const TTL_MS = 5 * 60_000;

async function executable(file: string): Promise<boolean> {
  try {
    await access(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** `command -v <name>`'s answer: a path, or an alias whose target is one. */
function cliPath(answer: string, name: CliName = "claude"): string | null {
  const line = answer.trim().split("\n").pop()?.trim() ?? "";
  if (isAbsolute(line)) return line;
  const alias = new RegExp(`^(?:alias\\s+)?${commandOf(name)}=(['"]?)(.+?)\\1$`)
    .exec(line)?.[2]
    ?.trim();
  if (!alias) return null;
  const first = alias.split(/\s+/)[0] ?? "";
  const expanded = first.startsWith("~/")
    ? join(homedir(), first.slice(2))
    : first;
  return isAbsolute(expanded) ? expanded : null;
}

/**
 * Ask the user's login and interactive shell where `name` is, and its PATH.
 *
 * @returns Nulls on Windows, or when the shell fails or takes over 8 seconds.
 */
function probe(
  env: NodeJS.ProcessEnv,
  name: CliName,
): Promise<{ path: string | null; PATH: string | null }> {
  if (process.platform === "win32")
    return Promise.resolve({ path: null, PATH: null });
  const shell = defaultShell(env);
  const script = `printf '%s\\n' '${MARK}'; command -v ${commandOf(name)}; printf '%s\\n' '${MARK}'; printf '%s\\n' "$PATH"`;
  return new Promise((resolve) => {
    let out = "";
    const child = spawn(shell.file, [...shell.args, "-i", "-c", script], {
      cwd: homedir(),
      env: shellEnv(env),
      stdio: ["ignore", "pipe", "ignore"],
    });
    const timer = setTimeout(() => child.kill("SIGKILL"), 8_000);
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      out += chunk;
    });
    const settle = () => {
      clearTimeout(timer);
      const parts = out.split(`${MARK}\n`);
      // [profile noise, command -v answer, PATH]
      const answer = parts.length >= 3 ? (parts[parts.length - 2] ?? "") : "";
      const PATH = parts.length >= 3 ? (parts.at(-1)?.trim() ?? "") : "";
      resolve({ path: cliPath(answer, name), PATH: PATH || null });
    };
    child.once("error", settle);
    child.once("close", settle);
  });
}

/**
 * Each CLI's own installers' places, when the shell could not say.
 *
 * Antigravity's are its install order (BE-25/D9): `agy` on `env`'s PATH,
 * Google's install script's target, then Lanework's managed runtime.
 */
function installed(name: CliName, env: NodeJS.ProcessEnv): string[] {
  switch (name) {
    case "antigravity":
      return agyBinaries({ env }).map((entry) => entry.path);
    case "claude":
      return [
        join(homedir(), ".local", "bin", "claude"),
        join(homedir(), ".claude", "local", "claude"),
        "/opt/homebrew/bin/claude",
        "/usr/local/bin/claude",
      ];
    case "codex":
      return [
        join(homedir(), ".local", "bin", "codex"),
        "/opt/homebrew/bin/codex",
        "/usr/local/bin/codex",
      ];
    case "opencode":
      // Its own installer's place first (`~/.opencode/bin`).
      return [
        join(homedir(), ".opencode", "bin", "opencode"),
        join(homedir(), ".local", "bin", "opencode"),
        "/opt/homebrew/bin/opencode",
        "/usr/local/bin/opencode",
      ];
  }
}

const MISSING: Record<CliName, string> = {
  claude: "Claude Code is not installed on this Mac.",
  codex: "Codex is not installed on this Mac.",
  opencode: "OpenCode is not installed on this Mac.",
  antigravity:
    "Antigravity (agy) is not installed on this Mac. Install it in Settings → Agents.",
};

/** The `claude` binary; see {@link createAgentCli}. */
export function createClaudeCli(override?: () => string | undefined) {
  return createAgentCli("claude", override);
}

/**
 * The `name` binary and the environment to run it with, cached a while.
 *
 * The returned function throws when the CLI is not installed.
 *
 * @param override The test seam (`LANEWORK_CLAUDE_BIN` in a test run).
 */
export function createAgentCli(
  name: CliName,
  override?: () => string | undefined,
) {
  let cached: { at: number; cli: ClaudeCli | null } | null = null;
  let running: Promise<ClaudeCli | null> | null = null;
  /**
   * `cli` as `instance` runs it; a copy, the cache stays as found. An id
   * that is not this CLI's harness's adds nothing.
   */
  const as = (cli: ClaudeCli, instance: string | null): ClaudeCli => ({
    file: cli.file,
    env: {
      ...cli.env,
      ...(findInstance(instance)?.harness === name
        ? instanceEnv(instance)
        : {}),
    },
  });
  /**
   * @param instance The harness instance to run as (FE-197); none, or a
   *   default instance's, runs the CLI on its own home.
   */
  return async function claudeCli(
    instance: string | null = null,
  ): Promise<ClaudeCli> {
    const pinned = override?.();
    const base = shellEnv(process.env);
    if (pinned) return as({ file: pinned, env: base }, instance);
    if (cached && Date.now() - cached.at < TTL_MS && cached.cli)
      return as(cached.cli, instance);
    running ??= (async () => {
      const found = await probe(process.env, name);
      const env = { ...base };
      if (found.PATH) env.PATH = found.PATH;
      const candidates = [found.path, ...installed(name, env)].filter(
        (entry): entry is string => Boolean(entry),
      );
      for (const file of candidates)
        if (await executable(file)) return { file, env };
      return null;
    })().finally(() => {
      running = null;
    });
    const cli = await running;
    cached = { at: Date.now(), cli };
    if (!cli) throw new Error(MISSING[name]);
    return as(cli, instance);
  };
}
