// What agy's ACP updates mean to the chat (BE-25): its tool calls as the
// chat's tool rows, and its permission requests as the rules read them.
//
// agy names its tools in free text ("Run mcp_lanework_get_review?",
// "MCP Tool get_review", "Running client_view_file") and puts a command in
// `rawInput.CommandLine`, so a call is read from its kind, its title and
// its input together. Anything unread falls back to the title.
//
// Pure: no I/O, no Electron.
import { isAbsolute, join, relative } from "node:path";
import {
  spanMs,
  type ToolCall,
  type ToolKind,
} from "../../../shared/conversation";
import type { ToolCallFields, ToolContent } from "../acp/schema";
import type { PermissionSubject } from "../permissions/matcher";
import { cut, inputText } from "./transcript";

type Json = Record<string, unknown>;

const record = (value: unknown): Json =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Json)
    : {};

const str = (value: unknown): string | null =>
  typeof value === "string" && value.trim() ? value : null;

/** One tool call as it stands, its fields merged across updates. */
export interface AgyToolState extends ToolCallFields {
  /** When Lanework first saw it, epoch ms. */
  seenAt: number;
  /** When it reached `completed` or `failed`, epoch ms. */
  endedAt: number | null;
}

/** `update` merged into `before`: an update carries only what changed. */
export function mergeToolCall(
  before: AgyToolState | undefined,
  update: ToolCallFields,
  now = Date.now(),
): AgyToolState {
  const merged: AgyToolState = {
    ...(before ?? { seenAt: now, endedAt: null }),
    ...Object.fromEntries(
      Object.entries(update).filter(([, value]) => value !== undefined),
    ),
    toolCallId: update.toolCallId,
  } as AgyToolState;
  if (
    (merged.status === "completed" || merged.status === "failed") &&
    merged.endedAt === null
  )
    merged.endedAt = now;
  return merged;
}

/** The fields agy puts a shell command in. */
const COMMAND_FIELDS = [
  "CommandLine",
  "command_line",
  "commandLine",
  "command",
];

/** The command a call runs, when it runs one. */
export function commandOf(call: ToolCallFields): string | null {
  const input = record(call.rawInput);
  for (const field of COMMAND_FIELDS) {
    const value = str(input[field]);
    if (value) return value.trim();
  }
  return null;
}

/** The folder a command runs in, when agy says. */
function cwdOf(call: ToolCallFields): string | null {
  const input = record(call.rawInput);
  return (
    str(input.Cwd) ??
    str(input.WorkingDirectory) ??
    str(input.working_dir) ??
    str(input.workingDir) ??
    str(input.cwd)
  );
}

/** A Lanework-style MCP name: `mcp__<server>__<tool>`. */
const mcpName = (server: string, tool: string) =>
  `mcp__${server.replace(/[^A-Za-z0-9_-]/g, "_")}__${tool}`;

/**
 * The MCP server and tool a call names, when it is one.
 *
 * agy titles a call "Run mcp_<server>_<tool>" (the server joined in from
 * 1.5.8), or "MCP Tool <tool>" with `ServerName` and `ToolName` in its input
 * when it proxies one.
 */
export function mcpToolOf(
  call: ToolCallFields,
  servers: readonly string[] = [],
): { server: string; tool: string } | null {
  const title = (call.title ?? "").trim();
  const input = record(call.rawInput);
  const proxied = /^MCP Tool ([A-Za-z0-9_.-]+)\??$/.exec(title);
  if (proxied) {
    const server = str(input.ServerName);
    const tool = str(input.ToolName) ?? proxied[1];
    return server && tool ? { server, tool } : null;
  }
  const run = /^(?:Run|Running) mcp_([A-Za-z0-9_.-]+?)\??$/.exec(title);
  if (!run?.[1]) return null;
  const name = run[1];
  // The longest known server name that prefixes it wins: server names may
  // hold underscores too.
  const known = [...servers]
    .filter((server) => name.startsWith(`${server}_`))
    .sort((a, b) => b.length - a.length)[0];
  if (known) return { server: known, tool: name.slice(known.length + 1) };
  const at = name.indexOf("_");
  return at > 0
    ? { server: name.slice(0, at), tool: name.slice(at + 1) }
    : null;
}

/** The files a call names: its locations, else a path in its input. */
export function pathsOf(call: ToolCallFields, folder: string): string[] {
  const named = (call.locations ?? []).map((location) => location.path);
  if (!named.length) {
    const input = record(call.rawInput);
    const path =
      str(input.AbsolutePath) ??
      str(input.absolute_path) ??
      str(input.TargetFile) ??
      str(input.file_path) ??
      str(input.filePath) ??
      str(input.path);
    if (path) named.push(path);
  }
  for (const content of call.content ?? [])
    if (content.type === "diff" && !named.includes(content.path))
      named.push(content.path);
  return named.map((path) => (isAbsolute(path) ? path : join(folder, path)));
}

const SUBAGENT_TITLE_RE = /^(?:(?:Run|Running)\s+)?invoke_subagent$/i;
const MESSAGE_TITLE_RE = /^(?:(?:Run|Running)\s+)?send_message$/i;
const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

function isSubagentCall(call: ToolCallFields): boolean {
  const title = (call.title ?? "").replace(/\?$/, "").trim();
  if (SUBAGENT_TITLE_RE.test(title)) return true;
  const input = record(call.rawInput);
  return (
    str(input.Prompt) !== null &&
    (str(input.Role) !== null || str(input.TypeName) !== null)
  );
}

function isMessageCall(call: ToolCallFields): boolean {
  const title = (call.title ?? "").replace(/\?$/, "").trim();
  if (MESSAGE_TITLE_RE.test(title)) return true;
  const input = record(call.rawInput);
  return str(input.Recipient) !== null && str(input.Message) !== null;
}

function subagentIdOf(call: ToolCallFields): string | null {
  const raw = record(call.rawOutput);
  const direct = str(raw.conversationId) ?? str(raw.conversation_id);
  if (direct) return direct;
  const text = contentText(call.content) || rawOutputText(call.rawOutput);
  if (!text) return null;
  try {
    const parsed = record(JSON.parse(text));
    const fromJson = str(parsed.conversationId) ?? str(parsed.conversation_id);
    if (fromJson) return fromJson;
  } catch {
    // Not JSON; fall through to UUID match.
  }
  const match = UUID_RE.exec(text);
  return match ? match[0] : null;
}

/** The tool name a call is drawn and counted under, Claude's where one fits. */
export function toolNameOf(
  call: ToolCallFields,
  servers: readonly string[] = [],
): string {
  const mcp = mcpToolOf(call, servers);
  if (mcp) return mcpName(mcp.server, mcp.tool);
  if (isSubagentCall(call)) return "Agent";
  if (isMessageCall(call)) return "SendMessage";
  switch (call.kind) {
    case "execute":
      return "Bash";
    case "edit":
      return "Edit";
    case "delete":
    case "move":
      return "Bash";
    case "read":
      return "Read";
    case "search":
      return "Grep";
    case "fetch":
      return "WebFetch";
    case "think":
      return "Think";
    default:
      if (commandOf(call)) return "Bash";
      return (call.title ?? "tool").replace(/\?$/, "").slice(0, 80) || "tool";
  }
}

/** How the chat draws a call of agy's. */
function kindOf(tool: string, call: ToolCallFields): ToolKind {
  if (tool.startsWith("mcp__")) return "mcp";
  if (tool === "Agent") return "agent";
  if (tool === "SendMessage") return "message";
  switch (call.kind) {
    case "execute":
    case "delete":
    case "move":
      return "command";
    case "edit":
      return "edit";
    case "read":
      return "read";
    case "search":
      return "search";
    case "fetch":
      return "fetch";
    default:
      return tool === "Bash" ? "command" : "other";
  }
}

/** A tool's content as text: its text blocks, its diffs, its output. */
function contentText(content: readonly ToolContent[] | undefined): string {
  return (content ?? [])
    .map((item) => {
      if (item.type === "content") return item.text ?? "";
      if (item.type === "diff")
        return `${item.path}\n${item.oldText === null ? "(new file)\n" : ""}${item.newText}`;
      return "";
    })
    .filter(Boolean)
    .join("\n\n");
}

/** A command's output, as agy reports it in `rawOutput`. */
function rawOutputText(raw: unknown): string {
  if (typeof raw === "string") return raw;
  const output = record(raw);
  return (
    str(output.combinedOutput) ??
    str(output.combined_output) ??
    str(output.output) ??
    str(output.text) ??
    ""
  );
}

/** A command's exit code, when agy says. */
function exitCodeOf(raw: unknown): number | null {
  const output = record(raw);
  const code = output.exitCode ?? output.exit_code;
  return typeof code === "number" ? code : null;
}

/** `path` as the chat shows it: relative to the checkout when inside it. */
function shown(path: string, folder: string): string {
  const rel = relative(folder, path);
  return rel && !rel.startsWith("..") && !isAbsolute(rel) ? rel : path;
}

/**
 * One of agy's tool calls as the chat's tool row.
 *
 * NOTE: agy reports a command as completed even when it exits non-zero:
 * the exit code says it failed.
 */
export function agyToolCall(
  call: AgyToolState,
  folder: string,
  servers: readonly string[] = [],
): ToolCall {
  const tool = toolNameOf(call, servers);
  const kind = kindOf(tool, call);
  const command = commandOf(call);
  const paths = pathsOf(call, folder);
  const file =
    kind === "command" || kind === "search" ? null : (paths[0] ?? null);
  const done = call.status === "completed" || call.status === "failed";
  const exit = exitCodeOf(call.rawOutput);
  const failed =
    call.status === "failed" ||
    (call.kind === "execute" && done && exit !== null && exit !== 0);
  const output = done
    ? contentText(call.content) || rawOutputText(call.rawOutput) || ""
    : null;
  const title = (call.title ?? "").replace(/\?$/, "").trim();
  const input = record(call.rawInput);
  const subagent =
    kind === "agent"
      ? subagentIdOf(call)
      : kind === "message"
        ? str(input.Recipient)
        : null;
  const summary =
    (kind === "agent"
      ? (str(input.Role) ?? str(input.TypeName) ?? (title || tool))
      : kind === "message"
        ? (str(input.Recipient) ?? (title || tool))
        : null) ??
    command ??
    (file ? shown(file, folder) : null) ??
    str(input.Query) ??
    str(input.query) ??
    str(input.Url) ??
    str(input.url) ??
    (title || tool);
  const cwd = cwdOf(call);
  return {
    id: call.toolCallId,
    tool,
    kind,
    summary: (summary.split("\n")[0] ?? "").slice(0, 300),
    input: inputText(
      command
        ? { command, ...(cwd ? { cwd } : {}) }
        : (call.rawInput ?? { title }),
    ),
    output: output === null ? null : cut(output),
    error: failed,
    filePath: file,
    subagent,
    startedAt: new Date(call.seenAt).toISOString(),
    durationMs: done ? spanMs(call.seenAt, call.endedAt) : null,
  };
}

/** The tools whose writes orchestration follows (FE-87). */
export function writesOf(call: ToolCallFields, folder: string): string[] {
  if (call.kind !== "edit" && call.kind !== "delete" && call.kind !== "move")
    return [];
  return pathsOf(call, folder);
}

/**
 * A permission request as the project's rules read it (FE-165): a command
 * by what it runs, an edit or a read by the files it names. Null for
 * anything else, and for a call that names no file: those ask.
 */
export function agySubject(
  call: ToolCallFields,
  folder: string,
  servers: readonly string[] = [],
): PermissionSubject | null {
  const mcp = mcpToolOf(call, servers);
  if (mcp) return { kind: "mcp", tool: mcpName(mcp.server, mcp.tool) };
  const command = commandOf(call);
  if (call.kind === "execute" || (command && !call.kind)) {
    return command ? { kind: "bash", command } : null;
  }
  const tool =
    call.kind === "edit" ? "Edit" : call.kind === "read" ? "Read" : null;
  if (!tool) return null;
  const paths = pathsOf(call, folder);
  if (!paths.length || paths.some((path) => /[*?]/.test(path))) return null;
  return { kind: "file", tool, paths };
}

/**
 * Whether a permission request is one of agy's own questions (its
 * `ask_question` tool): its options are answers, not approvals.
 */
export function isAgyQuestion(call: ToolCallFields): boolean {
  return call.toolCallId.startsWith("interaction_");
}

/** One question of agy's `ask_question` tool, as its `rawInput` has it. */
export interface AgyAskedQuestion {
  question: string;
  options: string[];
  multiSelect: boolean;
}

/**
 * The questions of an `ask_question` tool call (BE-29), or null when `call`
 * is not one. agy sends no permission request for it: the call arrives as a
 * `tool_call` with `rawInput.questions`, the turn ends, and the answer is the
 * next prompt. Options are plain labels (no ids), a "(Recommended) " prefix
 * kept as agy wrote it.
 */
export function agyQuestionsOf(
  call: ToolCallFields,
): AgyAskedQuestion[] | null {
  if (!/ask_question/.test(call.title ?? "")) return null;
  const list = record(call.rawInput).questions;
  if (!Array.isArray(list) || !list.length) return null;
  const out: AgyAskedQuestion[] = [];
  for (const entry of list) {
    const item = record(entry);
    const question = str(item.question);
    if (!question) continue;
    out.push({
      question,
      options: (Array.isArray(item.options) ? item.options : []).flatMap(
        (option) =>
          typeof option === "string" && option.trim() ? [option] : [],
      ),
      multiSelect: item.is_multi_select === true,
    });
  }
  return out.length ? out : null;
}

/**
 * The prompt text that answers `questions`: one `<n>: <answer>` line per
 * question, a multi-select's picks joined by ", " (as the card gives them).
 * A question without an answer is left out, its number kept so the others
 * still line up: agy counts its responses by question, and a "(no answer)"
 * line could be read as an answer. Null when none was answered.
 */
export function agyAnswerText(
  questions: readonly AgyAskedQuestion[],
  answers: Record<string, string> | undefined,
): string | null {
  const lines: string[] = [];
  questions.forEach((asked, index) => {
    const given = (answers?.[asked.question] ?? "").trim();
    if (given) lines.push(`${index + 1}: ${given}`);
  });
  return lines.length ? lines.join("\n") : null;
}

/** What a call does, in one line, for a permission card. */
export function askSummary(call: ToolCallFields, folder: string): string {
  const command = commandOf(call);
  if (command) return command.split("\n")[0]?.slice(0, 300) ?? command;
  const paths = pathsOf(call, folder);
  const title = (call.title ?? "").replace(/\?$/, "").trim();
  if (paths.length && (call.kind === "edit" || call.kind === "delete"))
    return `${call.kind === "edit" ? "Edit" : "Delete"} ${paths
      .map((path) => shown(path, folder))
      .join(", ")}`.slice(0, 300);
  return (title || "Use a tool").slice(0, 300);
}
