// What a read-only routine run may do (FE-234/D7a), as pure functions over a
// permission request: no Electron, no store, so a script can call them.
//
// NOTE: Anything not clearly a read is no. A command is read only when every
// segment of it is, and it has no redirection and no substitution. A
// routine's allowed commands (BE-53/D3) pass only as a whole command of one
// segment: never chained, redirected or substituted.

import type { AllowedCommand } from "../../../shared/routines";

/** The parts of a permission request the classifiers read. */
export interface AskedTool {
  tool: string;
  summary: string;
  /** The tool's input as JSON text (it may be cut short). */
  input: string;
}

/** `mcp__<server>__<tool>` names that only read. */
const READ_MCP_TOOLS: Readonly<Record<string, readonly string[]>> = {
  lanework: [
    "board_summary",
    "get_review",
    "list_reviews",
    "list_boards",
    "lifecycle_status",
  ],
  lanework_control: [
    "sessions_list",
    "sessions_read",
    "memory_read",
    "models_list",
    "conversations_list",
  ],
};

/** The kit's tools that write: every other one searches or reads. */
const KIT_WRITE_TOOLS = new Set(["archive_chats", "restore_chats"]);

const PLAIN_READERS = new Set([
  "ls",
  "cat",
  "head",
  "tail",
  "wc",
  "grep",
  "rg",
]);

const GIT_READS = new Set([
  "status",
  "log",
  "diff",
  "show",
  "rev-parse",
  "ls-files",
]);

const GH_AREAS = new Set(["pr", "issue", "run", "release"]);
const GH_READS = new Set(["list", "view", "status", "checks"]);

const BRANCH_FLAGS = new Set([
  "--list",
  "-l",
  "-a",
  "--all",
  "-r",
  "--remotes",
  "--show-current",
  "-v",
  "-vv",
]);

/** Whether one command (no separators) is a read. */
function readSegment(segment: string): boolean {
  const words = segment.trim().split(/\s+/).filter(Boolean);
  const [head, sub, ...rest] = words;
  if (!head) return false;
  if (PLAIN_READERS.has(head))
    // `rg --pre CMD` runs CMD on every file.
    return !words.some((word) => word.startsWith("--pre"));
  if (head === "git" && sub) {
    if (sub === "branch") return rest.every((word) => BRANCH_FLAGS.has(word));
    // `--output=<file>` writes the diff to a file.
    return (
      GIT_READS.has(sub) && !rest.some((word) => word.startsWith("--output"))
    );
  }
  if (head === "gh" && sub && GH_AREAS.has(sub))
    return GH_READS.has(rest[0] ?? "");
  return false;
}

/** Chains, redirects, substitutes or expands: what no allowed command has. */
const SHELL_SPECIAL = /[;&|<>`$\\\n\r(){}]/;

/**
 * Whether `command` is one of `allowed`, whole: one segment, nothing that
 * chains, redirects or expands, and the rule's words then a space or the end.
 */
export function isAllowedCommand(
  command: string,
  allowed: readonly AllowedCommand[],
): boolean {
  if (!allowed.length || SHELL_SPECIAL.test(command)) return false;
  const said = command.trim().split(/\s+/).filter(Boolean).join(" ");
  return allowed.some((rule) =>
    rule.prefix
      ? said === rule.command || said.startsWith(`${rule.command} `)
      : said === rule.command,
  );
}

/** Whether `command` only reads: see the file's NOTE. */
export function isReadOnlyCommand(command: string): boolean {
  // `$` also covers ${...} and $VAR: nothing may expand into a command.
  if (/[>`$<]/.test(command)) return false;
  const segments = command.split(/&&|\|\||;|\||\n/);
  return segments.every((segment) => readSegment(segment));
}

/** The Bash command `asked` runs, or null when it is not Bash or cut short. */
function commandOf(asked: AskedTool): string | null {
  if (asked.tool !== "Bash") return null;
  try {
    const input = JSON.parse(asked.input) as Record<string, unknown>;
    // NOTE: Antigravity's card carries agy's own input, the command named
    // as antigravity-protocol.ts COMMAND_FIELDS reads it (BE-56).
    const command =
      input.command ??
      input.CommandLine ??
      input.commandLine ??
      input.command_line;
    return typeof command === "string" ? command : null;
  } catch {
    // Cut short, so not read whole: no.
    return null;
  }
}

/**
 * Whether `asked` is one of a routine's allowed commands (BE-53/D3), and not
 * one of what {@link alwaysAsks}.
 */
export function isAllowedAsk(
  asked: AskedTool,
  allowed: readonly AllowedCommand[],
): boolean {
  const command = commandOf(asked);
  return (
    command !== null && isAllowedCommand(command, allowed) && !alwaysAsks(asked)
  );
}

/** Whether `tool` is an MCP tool that only reads. */
export function isReadOnlyMcpTool(tool: string): boolean {
  const match = /^mcp__(.+?)__(.+)$/.exec(tool);
  if (!match) return false;
  const [, server = "", name = ""] = match;
  if (server === "lanework-kit") return !KIT_WRITE_TOOLS.has(name);
  return READ_MCP_TOOLS[server]?.includes(name) ?? false;
}

/**
 * Whether a read-only run may be let do what `asked` asks: a read, or one of
 * the routine's `allowed` commands.
 */
export function isReadOnlyAsk(
  asked: AskedTool,
  allowed: readonly AllowedCommand[] = [],
): boolean {
  if (asked.tool === "Bash") {
    const command = commandOf(asked);
    if (command === null) return false;
    return isReadOnlyCommand(command) || isAllowedAsk(asked, allowed);
  }
  return isReadOnlyMcpTool(asked.tool);
}

/**
 * Whether `asked` is commit, push, tag, release or a card moved to done: what
 * always asks a person, writes allowed or not. Over-asking is fine.
 */
export function alwaysAsks(asked: AskedTool): boolean {
  const text = `${asked.tool}\n${asked.summary}\n${asked.input}`;
  return (
    // Any git invocation naming the subcommand, `-C <path>` and `-c k=v` too.
    /\bgit\b[^\n;&|]*\b(?:commit|push|tag)\b/.test(text) ||
    /\bmise\s+run\s+release\b/.test(text) ||
    /\bgh\s+release\b/.test(text) ||
    (/set_status/.test(asked.tool) && /\bdone\b/i.test(asked.input))
  );
}
