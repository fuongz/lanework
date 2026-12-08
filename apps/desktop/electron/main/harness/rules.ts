// Harness updates, the pure rules: what a `--version` line says, how a CLI was
// installed, and which command updates it. No Electron and no child
// processes, so a spec drives them directly.
import { posix } from "node:path";
import type { HarnessAgent, InstallMethod } from "../../../shared/harness";

/** The npm package each CLI's latest version is read from (npm or native). */
export const NPM_PACKAGES: Record<HarnessAgent, string> = {
  claude: "@anthropic-ai/claude-code",
  codex: "@openai/codex",
  opencode: "opencode-ai",
  // Antigravity is not on npm and has no latest-version source: its Update
  // button is always offered (`HARNESS_WITHOUT_LATEST`).
  antigravity: "",
};

/** The shell word each harness's CLI answers to, when it is not its name. */
export const HARNESS_COMMANDS: Partial<Record<HarnessAgent, string>> = {
  antigravity: "agy",
};

/** The command a harness's CLI runs as. */
export function commandOf(agent: HarnessAgent): string {
  return HARNESS_COMMANDS[agent] ?? agent;
}

const VERSION = /\d+\.\d+(?:\.\d+)?(?:-[0-9A-Za-z.]+)?/;

/**
 * The version in a CLI's `--version` output.
 *
 * `2.1.301 (Claude Code)` and `codex-cli 0.163.0` both read as their dotted
 * number.
 *
 * @returns Null when the output carries none.
 */
export function parseVersion(output: string | null | undefined): string | null {
  if (!output) return null;
  for (const line of output.split(/\r?\n/)) {
    const match = VERSION.exec(line);
    if (match) return match[0];
  }
  return null;
}

/**
 * A version from outside (a registry, brew), checked so it may be shown.
 *
 * @returns Null unless the value starts with a version.
 */
export function cleanVersion(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 64) return null;
  const match = VERSION.exec(value.trim());
  return match && match.index === 0 ? match[0] : null;
}

/**
 * What `command -v` printed, as a file path.
 *
 * NOTE: Claude's own installer has put `claude` in `.zshrc` as an alias.
 * `command -v` then prints the alias, not a path: `alias claude=/Users/…`
 * (zsh, bash). Its first word is the binary.
 *
 * @returns Null for a function or a builtin, which has no file.
 */
export function commandPath(output: string, home: string): string | null {
  let value = output.trim();
  if (!value) return null;
  const alias = /^alias\s+[^=]+=(.*)$/.exec(value);
  if (alias) {
    value = (alias[1] ?? "").trim();
    if (
      (value.startsWith("'") && value.endsWith("'")) ||
      (value.startsWith('"') && value.endsWith('"'))
    )
      value = value.slice(1, -1).trim();
    value = value.split(/\s+/)[0] ?? "";
  }
  if (value === "~") value = home;
  else if (value.startsWith("~/")) value = posix.join(home, value.slice(2));
  else if (value.startsWith("$HOME/"))
    value = posix.join(home, value.slice("$HOME/".length));
  return value.startsWith("/") ? value : null;
}

const under = (path: string, dir: string) =>
  path.startsWith(dir.endsWith("/") ? dir : `${dir}/`);

/**
 * How a CLI was installed, read from where its binary really lives.
 *
 * NOTE: The resolved path, never the one on PATH. Homebrew links every binary
 * into `/opt/homebrew/bin`, from a cask or a formula alike, and Claude's
 * native installer links `~/.local/bin/claude` to a versioned file. Only where
 * the link lands tells them apart.
 */
export function installMethodOf(
  agent: HarnessAgent,
  realPath: string | null,
  home: string,
): InstallMethod {
  if (!realPath) return "unknown";
  // Antigravity: Google's script puts `agy` in `~/.local/bin`.
  if (agent === "antigravity")
    return under(realPath, posix.join(home, ".local", "bin")) ||
      under(realPath, posix.join(home, ".gemini"))
      ? "native"
      : "unknown";
  // NOTE: Before `/node_modules/`. The older "local" Claude install keeps its
  // own `node_modules` under `~/.claude/local`, and `claude update` updates
  // it, not `npm i -g`.
  if (
    agent === "claude" &&
    [".local/share/claude", ".local/bin", ".claude/local"].some((dir) =>
      under(realPath, posix.join(home, dir)),
    )
  )
    return "native";
  // OpenCode's own installer puts its binary in `~/.opencode/bin`.
  if (
    agent === "opencode" &&
    under(realPath, posix.join(home, ".opencode", "bin"))
  )
    return "native";
  if (realPath.includes("/Caskroom/")) return "brew-cask";
  if (realPath.includes("/Cellar/")) return "brew-formula";
  if (realPath.includes("/node_modules/")) return "npm";
  return "unknown";
}

/** A name Homebrew could give a cask or formula, and nothing a shell parses. */
const BREW_NAME = /^[A-Za-z0-9][A-Za-z0-9@._+-]{0,99}$/;

/** The cask or formula a Homebrew path belongs to: `…/Caskroom/codex/…`. */
export function brewNameOf(realPath: string | null): string | null {
  if (!realPath) return null;
  const match = /\/(?:Caskroom|Cellar)\/([^/]+)\//.exec(realPath);
  const name = match?.[1];
  return name && BREW_NAME.test(name) ? name : null;
}

/**
 * The command that updates a CLI, from how it was installed.
 *
 * NOTE: Built here from fixed words and a validated brew name, never from
 * anything the renderer sent: this string runs in the user's shell.
 *
 * @returns Null when the app cannot tell. Then there is no Update button.
 */
export function updateCommandOf(
  agent: HarnessAgent,
  method: InstallMethod,
  realPath: string | null,
): string | null {
  // Antigravity updates itself: `agy update`, through the binary found,
  // whatever way it was installed.
  if (agent === "antigravity")
    return realPath ? `${shQuote(realPath)} update` : null;
  switch (method) {
    case "native":
      return agent === "claude"
        ? "claude update"
        : agent === "opencode"
          ? "opencode upgrade"
          : null;
    case "brew-cask": {
      const name = brewNameOf(realPath);
      return name ? `brew upgrade --cask ${name}` : null;
    }
    case "brew-formula": {
      const name = brewNameOf(realPath);
      return name ? `brew upgrade ${name}` : null;
    }
    case "npm":
      return `npm i -g ${NPM_PACKAGES[agent]}@latest`;
    default:
      return null;
  }
}

/**
 * The newest version `brew outdated --json=v2 [--cask] <name>` reports.
 *
 * NOTE: An empty list is an answer, not a failure. brew lists only what is
 * outdated, so nothing listed means the installed version is the latest.
 *
 * @returns Null (unknown) for output that is not that JSON.
 */
export function parseBrewOutdated(
  output: string,
  kind: "cask" | "formula",
  name: string,
  installed: string | null,
): string | null {
  let json: unknown;
  try {
    json = JSON.parse(output.trim());
  } catch {
    return null;
  }
  if (!json || typeof json !== "object") return null;
  const list = (json as Record<string, unknown>)[
    kind === "cask" ? "casks" : "formulae"
  ];
  if (!Array.isArray(list)) return null;
  const entry = list.find(
    (item): item is Record<string, unknown> =>
      !!item &&
      typeof item === "object" &&
      (item as Record<string, unknown>).name === name,
  );
  if (!entry) return list.length === 0 ? installed : null;
  return cleanVersion(entry.current_version);
}

/** Terminal colours and cursor moves, which fill a CLI's error output. */
const ESC = String.fromCharCode(27);
const BEL = String.fromCharCode(7);
const ANSI = new RegExp(
  `${ESC}(?:\\[[0-?]*[ -/]*[@-~]|\\][^${BEL}]*(?:${BEL}|${ESC}\\\\)|[@-Z\\\\-_])`,
  "g",
);

/**
 * Why an update failed, in a few lines.
 *
 * The end of its stderr, where a CLI puts the reason. Else the end of stdout,
 * else the exit status.
 */
export function failureMessage(
  stderr: string,
  stdout: string,
  code: number | null,
  maxLines = 4,
): string {
  const tail = (text: string) =>
    text
      .replace(ANSI, "")
      .split(/\r?\n|\r/)
      .map((line) => line.trimEnd())
      .filter((line) => line.trim())
      .slice(-maxLines)
      .join("\n")
      .slice(-600);
  return (
    tail(stderr) ||
    tail(stdout) ||
    (code === null
      ? "The update did not finish in time."
      : `The update exited with status ${code}.`)
  );
}

/** One word for a POSIX shell, whatever is in it. */
export function shQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/**
 * The `.command` file Terminal runs for "Open in Terminal".
 *
 * It runs the command, then a shell, so the window stays open on its
 * output. The interpreter is zsh or bash, login and interactive, like the
 * probe: the profile puts `brew`, `npm` and an aliased `claude` on PATH. A
 * fish or nu user still gets zsh here, because the script is POSIX syntax.
 *
 * @param what What the command is, in its last line: "update" (FE-61) or
 *   "sign-in" (FE-139).
 */
export function terminalScript(
  shellFile: string,
  command: string,
  what: "update" | "sign-in" = "update",
): string {
  const name = posix.basename(shellFile);
  const interpreter = ["zsh", "bash"].includes(name) ? shellFile : "/bin/zsh";
  return [
    `#!${interpreter} -il`,
    what === "update"
      ? "# Written by Lanework to update an agent CLI (FE-61)."
      : "# Written by Lanework to sign an agent CLI in again (FE-139).",
    `printf '%s\\n\\n' ${shQuote(`$ ${command}`)}`,
    command,
    "code=$?",
    `printf '\\n%s\\n' "Lanework: the ${what} exited with status $code."`,
    `exec "\${SHELL:-${interpreter}}" -l`,
    "",
  ].join("\n");
}
