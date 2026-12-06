// The shell a terminal runs and the environment it starts with.
//
// NOTE: No native imports (FE-80, AM-01). The main process, the harness and
// the chat CLI need these too, and importing them from `sessions.ts` dragged
// node-pty's addon and xterm headless into the main bundle.
import { execFileSync } from "node:child_process";

export interface ShellChoice {
  file: string;
  args: string[];
}

/**
 * The shell a terminal runs, as a LOGIN shell (FE-19/D7).
 *
 * NOTE: `-l` is the point. A Mac app opened from the Dock inherits launchd's
 * PATH (`/usr/bin:/bin:/usr/sbin:/sbin`), so without the user's profile
 * `bun`, `claude` and everything Homebrew installed are "command not found".
 * `LANEWORK_TERMINAL_SHELL` is the tests' way to pin a plain `/bin/sh`.
 */
export function defaultShell(
  env: NodeJS.ProcessEnv = process.env,
): ShellChoice {
  if (process.platform === "win32")
    return { file: env.COMSPEC || "powershell.exe", args: [] };
  const file =
    env.LANEWORK_TERMINAL_SHELL ||
    env.SHELL ||
    (process.platform === "darwin" ? "/bin/zsh" : "/bin/bash");
  return { file, args: ["-l"] };
}

/**
 * What a Claude Code session exports to the processes it starts (FE-197/D6,
 * from t3code's `ClaudeHome.ts`). A `claude` spawned with them acts as part
 * of THAT session: its session id, its messaging socket and token, its
 * effort. They reach Lanework when it is opened from a Claude Code terminal.
 */
export const CLAUDE_HOST_SESSION_VARIABLES = [
  "CLAUDECODE",
  "CLAUDE_CODE_SESSION_ID",
  "CLAUDE_CODE_HOST_SESSION_ID",
  "CLAUDE_CODE_CHILD_SESSION",
  "CLAUDE_CODE_SESSION_ATTENDED",
  "CLAUDE_CODE_MESSAGING_SOCKET",
  "CLAUDE_CODE_MESSAGING_TOKEN",
  "CLAUDE_CODE_EXECPATH",
  "CLAUDE_CODE_DESKTOP_APP_VERSION",
  "CLAUDE_EFFORT",
  "CLAUDE_PID",
  "CLAUDE_AGENT_SDK_VERSION",
] as const;

const CLAUDE_HOST = new Set<string>(CLAUDE_HOST_SESSION_VARIABLES);

/** `env` without {@link CLAUDE_HOST_SESSION_VARIABLES}; a copy. */
export function withoutClaudeHost(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(env))
    if (!CLAUDE_HOST.has(key)) out[key] = value;
  return out;
}

/**
 * The environment a shell starts with: the app's, minus the app's own.
 *
 * NOTE: `LANEWORK_*` and `ELECTRON_*` are the APP's switches: its home
 * folder, its API, `ELECTRON_RUN_AS_NODE`. A shell that inherited them would
 * run the next `lanework` or `electron` it launched against the wrong home,
 * or not as an app at all. A host Claude session's variables go too
 * (FE-197/D6): every agent CLI the app spawns starts from this. They are
 * deleted, not blanked: an empty value is still set.
 */
export function shellEnv(env: NodeJS.ProcessEnv): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) continue;
    if (key.startsWith("LANEWORK_") || key.startsWith("ELECTRON_")) continue;
    if (CLAUDE_HOST.has(key)) continue;
    out[key] = value;
  }
  out.TERM = "xterm-256color";
  out.COLORTERM = "truecolor";
  out.TERM_PROGRAM = "Lanework";
  // Dock-launched apps get no locale, and without one a shell treats every
  // byte past ASCII ("Dự án") as garbage.
  if (!out.LANG && process.platform === "darwin") out.LANG = "en_US.UTF-8";
  return out;
}

/**
 * The variables a harness instance may set on an agent CLI (FE-195,
 * FE-197): the ones that point it at an instance's folder, nothing else.
 */
const ACCOUNT_ENV_KEYS = ["CLAUDE_CONFIG_DIR", "CODEX_HOME"] as const;

/**
 * A harness instance's environment off the wire, kept to
 * {@link ACCOUNT_ENV_KEYS} with an absolute path each.
 *
 * NOTE: Checked where it is used, not only where it is made: the values
 * end up on a command line a shell reads.
 *
 * @returns Empty for anything else, which is a default instance's.
 */
export function accountEnvOf(value: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!value || typeof value !== "object" || Array.isArray(value)) return out;
  const v = value as Record<string, unknown>;
  for (const key of ACCOUNT_ENV_KEYS) {
    const path = v[key];
    if (
      typeof path === "string" &&
      path.length < 4096 &&
      (path.startsWith("/") || /^[A-Za-z]:[\\/]/.test(path)) &&
      !/[\0\r\n]/.test(path)
    )
      out[key] = path;
  }
  return out;
}

/** One shell word, whatever it holds: single-quoted, `'` written as `'\''`. */
const quoted = (value: string) => `'${value.replace(/'/g, "'\\''")}'`;

/**
 * `export K='v'; ` for each variable, to put first on a line an interactive
 * shell runs; empty for none.
 *
 * NOTE: Why on the line and not only in the spawn's environment: the shell
 * runs the user's profile first, and a profile that exports
 * `CLAUDE_CONFIG_DIR` or `CODEX_HOME` would otherwise win over the account
 * Lanework chose.
 */
export function exportWords(env: Record<string, string>): string {
  return Object.entries(env)
    .map(([key, value]) => `export ${key}=${quoted(value)}; `)
    .join("");
}

/** The detached shells running now, by pid: each leads its process group. */
const shellGroups = new Set<number>();
let killsOnExit = false;

/**
 * The process groups of `leaders` and of everything they started.
 *
 * NOTE: An interactive bash (`-i`, as `/bin/sh` is) has job control, and
 * puts the command it runs in a group of its own: killing the shell's group
 * leaves the CLI running. zsh hides this by exec'ing its last command.
 */
function groupsUnder(leaders: Set<number>): Set<number> {
  const groups = new Set(leaders);
  try {
    const rows = execFileSync("ps", ["-A", "-o", "pid=,ppid=,pgid="], {
      encoding: "utf8",
      timeout: 2000,
    })
      .trim()
      .split("\n")
      .map((line) => line.trim().split(/\s+/).map(Number));
    const under = new Set(leaders);
    for (let grew = true; grew; ) {
      grew = false;
      for (const [pid, ppid, pgid] of rows)
        if (!under.has(pid) && under.has(ppid)) {
          under.add(pid);
          groups.add(pgid);
          grew = true;
        }
    }
  } catch {
    // No `ps`: the shells' own groups still go.
  }
  return groups;
}

/**
 * Kill detached shells and every process group under them, now (BE-23).
 *
 * The tree is read before anything is killed: a CLI whose shell dies first
 * is handed to launchd, and nothing would lead back to it. Nothing on
 * Windows, where no shell is detached into a group.
 *
 * @param pids The shells, each leading its own group.
 */
export function killShellTree(...pids: number[]): void {
  if (process.platform === "win32" || pids.length === 0) return;
  for (const group of groupsUnder(new Set(pids))) {
    try {
      process.kill(-group, "SIGKILL");
    } catch {
      // Already exited.
    }
  }
}

/**
 * Kill a detached shell, and every group under it, if this process exits
 * first.
 *
 * NOTE: A detached shell is stopped by its caller's timer, which dies with
 * the app. Quitting mid-probe left the shell and the CLI it ran going on:
 * the user's `claude` kept rewriting `.claude.json` in the config folder it
 * was given after the app had gone (BE-22, the FE-46 spec's ENOTEMPTY).
 *
 * @returns Call it once the shell has exited.
 */
export function killGroupOnExit(pid: number | undefined): () => void {
  if (!pid || process.platform === "win32") return () => {};
  shellGroups.add(pid);
  if (!killsOnExit) {
    killsOnExit = true;
    process.once("exit", () => killShellTree(...shellGroups));
  }
  return () => {
    shellGroups.delete(pid);
  };
}
