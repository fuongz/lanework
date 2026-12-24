// The Stop hook for Claude Code, Codex and OpenCode (FE-104): leave a
// checkpoint on the lanework card this session is working, so another agent (Codex, or Claude in the
// cloud) can resume it once this one runs out of quota.
//
// NOTE: The desktop app installs it (Settings → Agents). The app bundles this
// file to `dist/electron/hook/lanework-checkpoint.cjs`, writes it into
// `~/.claude/settings.json` and runs it under Electron's own Node
// (`ELECTRON_RUN_AS_NODE=1`): the people using it have no bun. So: Node APIs
// only, no top-level await, no `import.meta`. It still runs under bun for
// development, and without the app:
//
//   bun apps/desktop/electron/hook/lanework-checkpoint.ts setup <lw_reg_…>
//
// Flags, set by whoever installs it: `--api <url>` (default
// https://api.lanework.dev; only https, or http on a loopback host), and
// `--push-wip`, the opt-in (FE-28/D3) to push uncommitted changes to tracked
// files to `refs/lanework/wip/<task-id>`. New files go too only with a second
// opt-in, `--push-wip-untracked` (FE-78/D9). Both can also come from the
// settings file; see `hookConfig()`.
//
// A repo linked to a board on this machine's local board (the SQLite file the
// app and the offline MCP share, never moved to the cloud) gets its
// checkpoint written there, with no credential and no network (FE-52/D9).
// See `local-board.ts`.
//
// On Claude Code it also runs on `PreCompact` (a checkpoint marked
// pre-compact) and on `SessionStart` with source `compact` (one reminder to
// the model to state its next step), FE-117: see `compaction.ts`. PreCompact
// also prints one fixed text for the summary to keep (BE-65).
//
// OpenCode has no Stop hook: the app writes a plugin into its config folder
// that runs this hook with `--agent opencode` on `session.idle`, handing it
// `{ session_id, cwd }` on stdin. Its transcript is read, read-only, from
// OpenCode's own `opencode.db` (`node:sqlite`, loaded only then).
//
// It costs no model quota: it reads the transcript the CLI already wrote,
// and nothing here calls a model. That is the point: when the quota
// runs out mid-task, the last completed turn is still on the card.
//
// NOTE: It is never in the way. The hook proper only copies stdin to a temp
// file and spawns a detached worker, so a slow `git push` never holds up the
// next prompt. Every failure is logged to
// ~/.cache/lanework/checkpoint/hook.log and the exit code is always 0.
//
// NOTE: Redaction happens here, before anything leaves the machine. The
// server caps size but cannot tell a secret from prose.
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { arch, homedir, hostname, platform } from "node:os";
import { basename, isAbsolute, join, relative, resolve } from "node:path";
import {
  AGENT_HEADER,
  type BoardsForRepoResponse,
  type CheckpointGit,
  type CheckpointRequest,
  DEFAULT_API_ORIGIN,
  isMachineSecret,
  type MachineRegisterRequest,
  type MachineRegisterResponse,
  paths,
  stripUserinfo,
  TOKEN_PREFIXES,
} from "@lanework/contracts";
import { DASH_MACHINES_URL } from "../../shared/dash";
import { isSecretFile } from "../../shared/secret-files";
import { READ_ENV, READ_FLAGS } from "../main/git/runner";
import { readsAllowed } from "../main/git/trust-gate";
import {
  config,
  desktopHookInstalled,
  login,
  logout,
  mcp,
  pluginConfigPath,
  status,
  waitForDeviceLogin,
} from "./cli";
import {
  compactReminder,
  isRemindableTaskId,
  markCompaction,
  noteCompactionBoard,
  noteCompactionCard,
  PRECOMPACT_INSTRUCTION,
  sessionStartOutput,
  takeCompactionMarker,
} from "./compaction";
import {
  credentialLocation,
  readSecret as readCredential,
  writeSecret,
} from "./credential";
import {
  type LocalBoard,
  localBoardById,
  localBoardFor,
  localBoardName,
  localBoardOnRepo,
  movedBoardId,
  writeLocalCheckpoint,
} from "./local-board";
import { redact, redactSecrets } from "./redact";

// `main/agent-setup/read.ts` and the tests import it from here.
export { redact };

/** `--flag value` / `--flag` anywhere; everything else is positional. */
function parseArgs(argv: string[]) {
  const flags = new Map<string, string | true>();
  const positional: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? "";
    if (!arg.startsWith("--")) {
      positional.push(arg);
    } else if (arg === "--api" || arg === "--agent") {
      flags.set(arg.slice(2), argv[++i] ?? "");
    } else {
      flags.set(arg.slice(2), true);
    }
  }
  return { flags, positional };
}

const ARGS = parseArgs(process.argv.slice(2));

/** Hosts plain http may talk to: this machine only. */
const LOOPBACK = new Set(["127.0.0.1", "[::1]", "localhost"]);

/**
 * The API base `raw` names, if the hook may send the credential there.
 *
 * Only https, or http on a loopback host (a local control plane). Userinfo,
 * a query and a fragment are dropped (FE-78/D6).
 *
 * @returns Null for anything else.
 */
export function checkedApi(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  const ok =
    url.protocol === "https:" ||
    (url.protocol === "http:" && LOOPBACK.has(url.hostname));
  if (!ok) return null;
  return `${url.origin}${url.pathname}`.replace(/\/+$/, "");
}

const API_ASKED =
  (typeof ARGS.flags.get("api") === "string"
    ? (ARGS.flags.get("api") as string)
    : "") ||
  process.env.LANEWORK_API_URL ||
  DEFAULT_API_ORIGIN;
/** Set when the API asked for was refused; `main()` reports it. */
const API_REFUSED = checkedApi(API_ASKED) === null;
const API = checkedApi(API_ASKED) ?? DEFAULT_API_ORIGIN;

/** The settings the app (or `lanework config`) changes. */
type HookConfig = { pushWip?: boolean; pushWipUntracked?: boolean };

/**
 * Read the settings the app changes without touching the hook's command.
 *
 * Codex approves a hook by the hash of its command, so a switch flipped in
 * Settings must not change the command it approved (FE-29/D3).
 */
function hookConfig(): HookConfig {
  // The app's shim names its file; the plugin keeps one in ~/.config/lanework.
  const file =
    process.env.LANEWORK_HOOK_CONFIG ||
    (ARGS.flags.has("plugin") ? pluginConfigPath() : null);
  if (!file) return {};
  try {
    return JSON.parse(readFileSync(file, "utf8")) as HookConfig;
  } catch {
    return {};
  }
}

const HOOK_CONFIG = hookConfig();
/** Whether to push unfinished code to the remote: opt-in (FE-28/D3). */
const PUSH_WIP = ARGS.flags.has("push-wip") || HOOK_CONFIG.pushWip === true;
/**
 * Whether that push includes new files: a second opt-in (FE-78/D9).
 *
 * `--push-wip-untracked`, or `"pushWipUntracked": true` in the same settings
 * file as `pushWip`. Without it the snapshot holds tracked files only.
 */
const PUSH_WIP_UNTRACKED =
  ARGS.flags.has("push-wip-untracked") || HOOK_CONFIG.pushWipUntracked === true;
/** Which CLI ran this turn: `claude-code`, `codex` or `opencode`. */
const AGENT =
  ARGS.flags.get("agent") === "codex"
    ? "codex"
    : ARGS.flags.get("agent") === "opencode"
      ? "opencode"
      : "claude-code";
const AGENT_NAME =
  AGENT === "codex"
    ? "Codex"
    : AGENT === "opencode"
      ? "OpenCode"
      : "Claude Code";
const STATE_DIR = join(homedir(), ".cache", "lanework", "checkpoint");
const LOG = join(STATE_DIR, "hook.log");
/** An unchanged turn inside this window writes nothing (BE-17/D10). */
const THIN_MS = 60_000;
const PUSH_TIMEOUT_MS = 30_000;
const HTTP_TIMEOUT_MS = 10_000;

// ── Small utilities ─────────────────────────────────────────────────────────

/** A line in hook.log: redacted, in a file only this user can read. */
function log(message: string): void {
  try {
    mkdirSync(STATE_DIR, { recursive: true, mode: 0o700 });
    if (existsSync(LOG)) {
      const { size, mode } = statSync(LOG);
      if (size > 512 * 1024) rmSync(LOG);
      else if (mode & 0o077) chmodSync(LOG, 0o600);
    }
    appendFileSync(LOG, `${new Date().toISOString()} ${redact(message)}\n`, {
      mode: 0o600,
    });
  } catch {
    // Logging is the last resort; there is nowhere left to report to.
  }
}

/**
 * Run git in a folder the hook did not choose: whatever the agent was in.
 *
 * With main's read flags (FE-127): the repo's fsmonitor and hooks never run,
 * no signature check starts `gpg.program`, and a `diff` never hands a file to
 * `diff.external` or a textconv driver. The folder's other risky settings
 * (clean filters) are the trust gate's job, asked before the first `status`.
 */
function git(cwd: string, args: string[], env?: NodeJS.ProcessEnv): string {
  const safe =
    args[0] === "diff"
      ? ["diff", "--no-ext-diff", "--no-textconv", ...args.slice(1)]
      : args;
  return execFileSync("git", [...READ_FLAGS, ...safe], {
    cwd,
    env: { ...process.env, ...env, ...READ_ENV },
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    timeout: PUSH_TIMEOUT_MS,
  }).trim();
}

function tryGit(cwd: string, args: string[]): string | null {
  try {
    return git(cwd, args);
  } catch {
    return null;
  }
}

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

function clip(s: string, max: number): string {
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

/**
 * The END of `s`, at most `max` characters, with an ellipsis where it was cut.
 *
 * A turn's report comes last, so that is the part to keep (BE-59/D6). The cut
 * moves forward to a line start when one is close, so it does not begin in the
 * middle of a word.
 */
export function clipTail(s: string, max: number): string {
  if (s.length <= max) return s;
  const from = s.length - (max - 1);
  const nl = s.indexOf("\n", from);
  const cut = nl !== -1 && nl - from < 200 ? nl + 1 : from;
  return `…${s.slice(cut)}`;
}

function readJson<T>(file: string, fallback: T): T {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as T;
  } catch {
    return fallback;
  }
}

function writeJson(file: string, value: unknown): void {
  mkdirSync(STATE_DIR, { recursive: true, mode: 0o700 });
  writeFileSync(file, JSON.stringify(value), { mode: 0o600 });
}

/**
 * A touched file as the card shows it: relative to the repo.
 *
 * @returns Null for a path outside the repo, which would tell the server
 *   about the rest of the disk (FE-78/D3).
 */
function repoPath(path: string, root: string): string | null {
  const trimmed = path.trim();
  if (!trimmed) return null;
  const rel = isAbsolute(trimmed) ? relative(root, trimmed) : trimmed;
  if (!rel || isAbsolute(rel) || rel.startsWith("..") || rel.startsWith("~"))
    return null;
  return rel;
}

// ── Transcript ──────────────────────────────────────────────────────────────

type Block = {
  type: string;
  text?: string;
  id?: string;
  name?: string;
  input?: Record<string, unknown>;
  tool_use_id?: string;
  is_error?: boolean;
  content?: unknown;
};
type Line = {
  type?: string;
  isSidechain?: boolean;
  /** Claude Code's own "API Error: …" line after a failed turn. */
  isApiErrorMessage?: boolean;
  message?: { content?: string | Block[] };
};

export type Digest = {
  taskId: string | null;
  /**
   * The board of the write that bound `taskId` (BE-70/D1): its `board_id`.
   * Null when the card came from a typed task id, or the write named no
   * usable board; the repo's remote decides then.
   */
  boardId: string | null;
  request: string | null;
  lastReply: string | null;
  /** `lastReply` is the previous turn's: this one had not replied yet. */
  replyIsPrevious: boolean;
  files: string[];
  commands: { command: string; ok: boolean | null }[];
};

/** The text blocks of a user line, system reminders removed. */
function userText(content: string | Block[] | undefined): string {
  const raw =
    typeof content === "string"
      ? content
      : Array.isArray(content)
        ? content
            .filter((b) => b.type === "text" && typeof b.text === "string")
            .map((b) => b.text)
            .join("\n")
        : "";
  return raw
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, "")
    .trim();
}

/** A conductor's envelope opens a message the user sent it (FE-87). */
const CONDUCTOR_OPEN = "<lanework_conductor";
const USER_REQUEST_OPEN = "<user_request>\n";
const USER_REQUEST_CLOSE = "\n</user_request>";
/** A handoff's context block, then the person's own message. */
const HANDOFF_OPEN = "<lanework-handoff";
const HANDOFF_MESSAGE = "User message:";

/**
 * Whether a user line starts a turn, and the request it carries (BE-59/D2).
 *
 * - Typed text starts a turn and is the request.
 * - A conductor's message is wrapped in `<lanework_conductor …>`; the request
 *   is what the envelope's `<user_request>` holds (the last one, as the app
 *   reads it), so each of its turns starts clean.
 * - A handoff block carries the person's message after `User message:`.
 * - Any other `<lanework_…>` block (`<lanework_sessions>` notes from the app,
 *   a worker's report) is not typed text and is no request, but the
 *   conductor answers it: it starts a turn and keeps the request of the one
 *   before, so earlier replies stop piling up behind the new one.
 *
 * @returns Null for a line that starts no turn (tool results, the CLI's own
 *   tags such as `<command-name>`).
 */
function turnOf(
  content: string | Block[] | undefined,
): { request: string | null } | null {
  const text = userText(content);
  if (!text) return null;
  if (text.startsWith(CONDUCTOR_OPEN)) {
    const start = text.lastIndexOf(USER_REQUEST_OPEN);
    const end = text.lastIndexOf(USER_REQUEST_CLOSE);
    if (start !== -1 && end > start) {
      const request = text.slice(start + USER_REQUEST_OPEN.length, end).trim();
      if (request) return { request };
    }
    return { request: null };
  }
  if (text.startsWith(HANDOFF_OPEN)) {
    const at = text.lastIndexOf(HANDOFF_MESSAGE);
    const request =
      at === -1 ? "" : text.slice(at + HANDOFF_MESSAGE.length).trim();
    return { request: request || null };
  }
  if (text.startsWith("<lanework_")) return { request: null };
  if (text.startsWith("<")) return null;
  return { request: text };
}

function resultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((b) => (typeof b?.text === "string" ? b.text : ""))
      .join("\n");
  }
  return "";
}

/** A task id as boards mint them by default: `BE-17`, `FE-09`, `INF-01`. */
const TASK_ID = /\b[A-Z]{2,5}-\d{1,5}\b/g;
/** Prefixes that look like a {@link TASK_ID} and are not one. */
const NOT_TASK_ID = /^(?:UTF|SHA|ISO|RFC|HTTP|TLS|CVE|MD|AES|RSA|ES|ECMA)-/;

/**
 * The Lanework tools that WRITE to a card (BE-59/D1). Only these bind a
 * session to it: a conductor that reads a worker's card with `get_review`
 * is not working it, and a refused write changed nothing.
 */
const CARD_WRITE_TOOLS = new Set([
  "create_review",
  "checkpoint",
  "toggle_item",
  "set_status",
  "update_review",
  "review_card",
]);

/** A board id as the hook will put it in a URL path: a uuid, a slug. */
const BOARD_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** A write's `board_id` argument, or null when it is not a usable id. */
export const boardIdOf = (value: unknown): string | null =>
  typeof value === "string" && BOARD_ID.test(value) ? value : null;

/** Whether a tool name (any agent's spelling) is a Lanework card write. */
export const isCardWrite = (tool: string): boolean =>
  CARD_WRITE_TOOLS.has(tool.replace(/^(?:mcp__)?lanework_{1,2}/, ""));

/** A tool result the Lanework server refused: `isError`, or an error body. */
function refused(b: Block): boolean {
  if (b.is_error === true) return true;
  return /^\s*\{\s*"error"\s*:/.test(resultText(b.content));
}

/**
 * Condense a Claude Code transcript into what the next agent needs.
 *
 * NOTE: The card is the one this session WROTE to (BE-59/D1): the last `card`
 * of a write the server accepted (`isCardWrite`), or the task id `create_review`
 * returned (BE-17/D11). A read (`get_review`) and a refused write bind
 * nothing. Only when there is none does a task id the user typed count, which
 * is also how a card named at the session's start (`Work on BE-17.`) counts. A stray `UTF-8` then fails the server's lookup, which is a 404 and a
 * log line, not a baton on the wrong card.
 */
export function digest(
  transcript: string,
  root: string,
  lastMessage: string | null = null,
): Digest {
  const lines: Line[] = [];
  for (const raw of transcript.split("\n")) {
    if (!raw.trim()) continue;
    try {
      lines.push(JSON.parse(raw) as Line);
    } catch {
      // A line being written as we read. Skip it.
    }
  }

  let mcpTaskId: string | null = null;
  let mcpBoardId: string | null = null;
  let typedTaskId: string | null = null;
  let request: string | null = null;
  let replies: string[] = [];
  let previousReplies: string[] = [];
  const uses = new Map<
    string,
    { name: string; input: Record<string, unknown> }
  >();
  const failed = new Map<string, boolean>();
  /** A card write's card and board, bound once its result says it was accepted. */
  const writes = new Map<string, { card: string; board: string | null }>();
  const files: string[] = [];
  const commandIds: string[] = [];

  for (const line of lines) {
    if (line.isSidechain) continue;
    const content = line.message?.content;
    if (line.type === "user") {
      const turn = turnOf(content);
      if (turn) {
        // NOTE: The previous turn's reply is kept until this turn writes one.
        // A worker that runs mid-turn (or a turn that ends in tool calls)
        // would otherwise report "no reply" and lose where the work stood.
        if (replies.length) previousReplies = replies;
        replies = [];
        if (turn.request) {
          request = turn.request;
          for (const m of turn.request.match(TASK_ID) ?? []) {
            if (!NOT_TASK_ID.test(m)) typedTaskId = m;
          }
        }
      }
      if (Array.isArray(content)) {
        for (const b of content) {
          if (b.type !== "tool_result" || !b.tool_use_id) continue;
          failed.set(b.tool_use_id, b.is_error === true);
          const use = uses.get(b.tool_use_id);
          if (use?.name.startsWith("mcp__lanework__") && !refused(b)) {
            const minted = /"taskId":\s*"([^"]+)"/.exec(resultText(b.content));
            if (minted?.[1] && use.name.endsWith("create_review")) {
              mcpTaskId = minted[1];
              mcpBoardId = boardIdOf(use.input.board_id);
            }
            const write = writes.get(b.tool_use_id);
            if (write) {
              mcpTaskId = write.card;
              mcpBoardId = write.board;
            }
          }
        }
      }
    } else if (line.type === "assistant" && Array.isArray(content)) {
      // The CLI's own "API Error: …" line is no reply of the agent's: a
      // StopFailure checkpoint names the error itself.
      if (line.isApiErrorMessage) continue;
      for (const b of content) {
        if (b.type === "text" && b.text?.trim()) replies.push(b.text.trim());
        if (b.type !== "tool_use" || !b.id || !b.name) continue;
        const input = b.input ?? {};
        uses.set(b.id, { name: b.name, input });
        if (
          b.name.startsWith("mcp__lanework__") &&
          isCardWrite(b.name) &&
          typeof input.card === "string"
        ) {
          writes.set(b.id, {
            card: input.card,
            board: boardIdOf(input.board_id),
          });
        }
        if (["Edit", "Write", "NotebookEdit"].includes(b.name)) {
          const path = input.file_path ?? input.notebook_path;
          if (typeof path === "string") {
            const rel = repoPath(path, root);
            if (rel) {
              // Most recently touched last, each path once.
              const at = files.indexOf(rel);
              if (at !== -1) files.splice(at, 1);
              files.push(rel);
            }
          }
        }
        if (b.name === "Bash" && typeof input.command === "string") {
          commandIds.push(b.id);
        }
      }
    }
  }

  const commands = commandIds.slice(-15).map((id) => ({
    command: clip(
      String(uses.get(id)?.input.command ?? "").split("\n")[0] ?? "",
      300,
    ),
    ok: failed.has(id) ? !failed.get(id) : null,
  }));

  // The payload's own copy of the final message (Claude sends it on Stop):
  // the transcript may not hold it yet when the worker reads it.
  const final = lastMessage?.trim();
  if (final && !replies.join("\n\n").endsWith(final)) replies.push(final);

  return {
    taskId: mcpTaskId ?? typedTaskId,
    boardId: mcpTaskId ? mcpBoardId : null,
    request,
    lastReply:
      (replies.length ? replies : previousReplies).join("\n\n") || null,
    replyIsPrevious: !replies.length && previousReplies.length > 0,
    files: files.slice(-100),
    commands,
  };
}

// ── Codex ───────────────────────────────────────────────────────────────────

/** A string in JS source: "…", '…' or `…`, escapes included. */
const JS_STRING = /("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`)/
  .source;
/** `card: "BE-17"` in code-mode JS, or `"card":"BE-17"` in JSON arguments. */
const CARD_ARG = new RegExp(/["']?\bcard["']?\s*:\s*/.source + JS_STRING, "g");
/** `board_id: "…"` beside it, in either spelling (BE-70). */
const BOARD_ARG = new RegExp(
  /["']?\bboard_id["']?\s*:\s*/.source + JS_STRING,
  "g",
);
/** The last `board_id` a code-mode call names, or null. */
function scriptBoard(blob: string): string | null {
  let board: string | null = null;
  for (const m of blob.matchAll(BOARD_ARG)) board = unquote(m[1] ?? "");
  return boardIdOf(board);
}
const EXEC_CMD = new RegExp(
  /exec_command\(\s*\{\s*["']?cmd["']?\s*:\s*/.source + JS_STRING,
  "g",
);
const PATCH_FILE = /\*\*\* (?:Update|Add|Delete) File: ([^\n]+)/g;
/** A tool call that talks to the Lanework MCP server, however it is spelled. */
const LANEWORK_CALL =
  /lanework|\b(?:get_review|toggle_item|update_review|set_status|review_card|create_review|list_reviews)\b/;

/** The JS literal's value. `JSON.parse` covers "…"; the rest are unwrapped. */
function unquote(literal: string): string {
  if (literal.startsWith('"')) {
    try {
      return JSON.parse(literal) as string;
    } catch {
      return literal.slice(1, -1);
    }
  }
  return literal.slice(1, -1).replace(/\\(.)/g, "$1");
}

/**
 * Find the rollout file for a Codex session when the hook was not told one.
 *
 * Rollouts are named `rollout-<time>-<session id>.jsonl`, in a folder per
 * day. Only the newest three days are searched: a session that is still
 * running wrote to one of them today or yesterday.
 */
function findCodexRollout(sessionId: string | undefined): string | null {
  if (!sessionId) return null;
  const base = join(
    process.env.CODEX_HOME || join(homedir(), ".codex"),
    "sessions",
  );
  const ls = (dir: string) => {
    try {
      return readdirSync(dir).sort().reverse();
    } catch {
      return [] as string[];
    }
  };
  let days = 0;
  for (const year of ls(base))
    for (const month of ls(join(base, year)))
      for (const day of ls(join(base, year, month))) {
        if (++days > 3) return null;
        const dir = join(base, year, month, day);
        const hit = ls(dir).find((name) => name.endsWith(`${sessionId}.jsonl`));
        if (hit) return join(dir, hit);
      }
  return null;
}

type CodexItem = {
  type?: string;
  content?: { text?: unknown }[];
  command?: unknown;
  exit_code?: unknown;
  changes?: unknown;
  server?: unknown;
  tool?: unknown;
  arguments?: unknown;
  result?: unknown;
  /** An McpToolCall that failed; the exact field is not documented. */
  error?: unknown;
  status?: unknown;
};

type CodexLine = {
  type?: string;
  payload?: {
    type?: string;
    role?: string;
    name?: string;
    arguments?: unknown;
    input?: unknown;
    call_id?: string;
    output?: unknown;
    item?: CodexItem;
  };
};

const texts = (content: CodexItem["content"]): string =>
  (Array.isArray(content) ? content : [])
    .map((part) => (typeof part?.text === "string" ? part.text : ""))
    .join("\n")
    .trim();

/**
 * Condense a Codex rollout the way {@link digest} does a Claude transcript.
 *
 * It reads `item_completed` events (`UserMessage`, `AgentMessage`,
 * `CommandExecution` with its exit code, `FileChange`, `McpToolCall`), which
 * Codex writes for every item whatever mode it ran tools in. Only a rollout
 * with none of them (an older Codex) falls back to reading the `exec` scripts
 * of "code mode" by pattern. The final answer comes from the hook's stdin
 * (`last_assistant_message`) when Codex sends it, which is exact.
 */
export function digestCodex(
  transcript: string,
  root: string,
  lastMessage: string | null,
): Digest {
  let mcpTaskId: string | null = null;
  let mcpBoardId: string | null = null;
  let typedTaskId: string | null = null;
  let request: string | null = null;
  let replies: string[] = [];
  let previousReplies: string[] = [];
  let structured = false;
  const files: string[] = [];
  const commands: { command: string; ok: boolean | null }[] = [];
  // The code-mode fallback, used only when no structured item was seen.
  let scriptTaskId: string | null = null;
  let scriptBoardId: string | null = null;
  const scriptFiles: string[] = [];
  const scriptCommands: { command: string; ok: boolean | null }[] = [];
  const calls = new Map<string, string>();

  const touch = (list: string[], path: string) => {
    const rel = repoPath(path.trim().replace(/^file:\/\//, ""), root);
    if (!rel) return;
    const at = list.indexOf(rel);
    if (at !== -1) list.splice(at, 1);
    list.push(rel);
  };
  const typed = (text: string) => {
    if (!text || text.startsWith("<") || text.startsWith("# AGENTS.md")) return;
    request = text;
    if (replies.length) previousReplies = replies;
    replies = [];
    for (const m of text.match(TASK_ID) ?? [])
      if (!NOT_TASK_ID.test(m)) typedTaskId = m;
  };

  for (const raw of transcript.split("\n")) {
    if (!raw.trim()) continue;
    let line: CodexLine;
    try {
      line = JSON.parse(raw) as CodexLine;
    } catch {
      continue;
    }
    const p = line.payload ?? {};
    const item = p.type === "item_completed" ? p.item : undefined;
    if (item) {
      structured = true;
      if (item.type === "UserMessage") typed(texts(item.content));
      else if (item.type === "AgentMessage") {
        const text = texts(item.content);
        if (text) replies.push(text);
      } else if (item.type === "CommandExecution") {
        const argv = Array.isArray(item.command) ? item.command : [];
        const script = String(argv[argv.length - 1] ?? "");
        commands.push({
          command: clip(script.split("\n")[0] ?? "", 300),
          ok: typeof item.exit_code === "number" ? item.exit_code === 0 : null,
        });
      } else if (item.type === "FileChange" && item.changes) {
        for (const path of Object.keys(item.changes as object))
          touch(files, path);
      } else if (
        item.type === "McpToolCall" &&
        typeof item.server === "string" &&
        item.server.includes("lanework")
      ) {
        const args = (item.arguments ?? {}) as {
          card?: unknown;
          board_id?: unknown;
        };
        const accepted = !item.error && item.status !== "failed";
        if (
          accepted &&
          typeof args.card === "string" &&
          typeof item.tool === "string" &&
          isCardWrite(item.tool)
        ) {
          mcpTaskId = args.card;
          mcpBoardId = boardIdOf(args.board_id);
        }
        if (accepted && item.tool === "create_review") {
          const minted = /\\?"taskId\\?"\s*:\s*\\?"([^"\\]+)/.exec(
            JSON.stringify(item.result ?? ""),
          );
          if (minted?.[1]) {
            mcpTaskId = minted[1];
            mcpBoardId = boardIdOf(args.board_id);
          }
        }
      }
      continue;
    }
    if (line.type !== "response_item") continue;
    if (p.type === "message" && p.role === "user") {
      // Only when there are no structured items; see `structured` below.
      if (!structured) typed(texts((p as CodexItem).content));
    } else if (p.type === "function_call" || p.type === "custom_tool_call") {
      const source =
        typeof p.input === "string"
          ? p.input
          : typeof p.arguments === "string"
            ? p.arguments
            : "";
      const blob = `${p.name ?? ""}\n${source}`;
      if (p.call_id) calls.set(p.call_id, blob);
      if (LANEWORK_CALL.test(blob))
        for (const m of blob.matchAll(CARD_ARG)) {
          scriptTaskId = unquote(m[1] ?? "");
          scriptBoardId = scriptBoard(blob);
        }
      for (const m of blob.matchAll(PATCH_FILE)) touch(scriptFiles, m[1] ?? "");
      for (const m of blob.matchAll(EXEC_CMD))
        scriptCommands.push({
          command: clip(unquote(m[1] ?? "").split("\n")[0] ?? "", 300),
          ok: null,
        });
    } else if (
      p.type === "function_call_output" ||
      p.type === "custom_tool_call_output"
    ) {
      const call = (p.call_id && calls.get(p.call_id)) || "";
      if (!call.includes("create_review")) continue;
      const out =
        typeof p.output === "string"
          ? p.output
          : JSON.stringify(p.output ?? "");
      const minted = /\\?"taskId\\?"\s*:\s*\\?"([^"\\]+)/.exec(out);
      if (minted?.[1]) {
        scriptTaskId = minted[1];
        scriptBoardId = scriptBoard(call);
      }
    }
  }

  const fromStdin = lastMessage?.trim() || null;
  const turn = replies.length ? replies : previousReplies;
  const boundTask = structured ? mcpTaskId : scriptTaskId;
  return {
    taskId: boundTask ?? typedTaskId,
    boardId: boundTask ? (structured ? mcpBoardId : scriptBoardId) : null,
    request,
    lastReply: fromStdin ?? (turn.join("\n\n") || null),
    replyIsPrevious:
      !fromStdin && !replies.length && previousReplies.length > 0,
    files: (structured ? files : scriptFiles).slice(-100),
    commands: (structured ? commands : scriptCommands).slice(-15),
  };
}

// ── OpenCode (FE-104) ───────────────────────────────────────────────────────

/** One tool call of an OpenCode message, in either schema. */
export type OpencodeTool = {
  name: string;
  input: Record<string, unknown>;
  status: string | null;
  /** What the tool returned, as text; empty when it kept none. */
  output: string;
  /** A shell command's exit code, when OpenCode recorded one. */
  exit: number | null;
};

/** One message of an OpenCode session, flattened from either schema. */
export type OpencodeMessage = {
  role: "user" | "assistant";
  texts: string[];
  tools: OpencodeTool[];
};

/**
 * Where OpenCode keeps its data: `$OPENCODE_DATA_DIR`, else
 * `$XDG_DATA_HOME/opencode`, else `~/.local/share/opencode`.
 */
function opencodeDataDir(): string {
  if (process.env.OPENCODE_DATA_DIR) return process.env.OPENCODE_DATA_DIR;
  if (process.env.XDG_DATA_HOME)
    return join(process.env.XDG_DATA_HOME, "opencode");
  return join(homedir(), ".local", "share", "opencode");
}

const asObject = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

function parseData(raw: unknown): Record<string, unknown> {
  if (typeof raw !== "string") return {};
  try {
    return asObject(JSON.parse(raw));
  } catch {
    return {};
  }
}

/** A tool call from a 2.x content block or a 1.x part. */
function opencodeTool(block: Record<string, unknown>): OpencodeTool | null {
  const name =
    typeof block.name === "string"
      ? block.name
      : typeof block.tool === "string"
        ? block.tool
        : null;
  if (!name) return null;
  const state = asObject(block.state);
  const metadata = asObject(state.metadata);
  const output =
    typeof state.output === "string"
      ? state.output
      : Array.isArray(state.content)
        ? state.content
            .map((part) => {
              const text = asObject(part).text;
              return typeof text === "string" ? text : "";
            })
            .join("\n")
        : "";
  return {
    name,
    input: asObject(state.input),
    status: typeof state.status === "string" ? state.status : null,
    output,
    exit: typeof metadata.exit === "number" ? metadata.exit : null,
  };
}

/** The 2.x rows of one session: `session_message`, its content inline. */
function opencodeV2Messages(
  db: import("node:sqlite").DatabaseSync,
  sessionId: string,
): OpencodeMessage[] {
  const rows = db
    .prepare(
      `SELECT id, type, data FROM session_message
        WHERE session_id = ? AND type IN ('user', 'assistant')
        ORDER BY seq`,
    )
    .all(sessionId) as { id: unknown; type: unknown; data: unknown }[];
  // OpenCode 2.4 leaves a step's `content` empty and keeps its parts in
  // `session_part`.
  const stored = new Map<string, unknown[]>();
  try {
    const parts = db
      .prepare(
        `SELECT message_id AS message, data FROM session_part
          WHERE session_id = ? ORDER BY message_id, ordinal`,
      )
      .all(sessionId) as { message: unknown; data: unknown }[];
    for (const part of parts) {
      if (typeof part.message !== "string") continue;
      const list = stored.get(part.message) ?? [];
      list.push(parseData(part.data));
      stored.set(part.message, list);
    }
  } catch {
    // No `session_part` (older 2.x): the content stays inline.
  }
  const messages: OpencodeMessage[] = [];
  for (const row of rows) {
    const data = parseData(row.data);
    if (row.type === "user") {
      const text = typeof data.text === "string" ? data.text : "";
      messages.push({ role: "user", texts: [text], tools: [] });
      continue;
    }
    const message: OpencodeMessage = {
      role: "assistant",
      texts: [],
      tools: [],
    };
    const content =
      Array.isArray(data.content) && data.content.length
        ? data.content
        : ((typeof row.id === "string" ? stored.get(row.id) : null) ?? []);
    for (const raw of content) {
      const block = asObject(raw);
      if (block.type === "text" && typeof block.text === "string")
        message.texts.push(block.text);
      else if (block.type === "tool") {
        const tool = opencodeTool(block);
        if (tool) message.tools.push(tool);
      }
    }
    messages.push(message);
  }
  return messages;
}

/** The 1.x rows of one session: `message`, each with its `part`s. */
function opencodeV1Messages(
  db: import("node:sqlite").DatabaseSync,
  sessionId: string,
): OpencodeMessage[] {
  const rows = db
    .prepare(
      `SELECT m.id AS id, m.data AS message, p.data AS part
         FROM message m LEFT JOIN part p ON p.message_id = m.id
        WHERE m.session_id = ?
        ORDER BY m.time_created, m.id, p.id`,
    )
    .all(sessionId) as { id: unknown; message: unknown; part: unknown }[];
  const messages: OpencodeMessage[] = [];
  let current = null as { id: unknown; message: OpencodeMessage } | null;
  for (const row of rows) {
    if (current?.id !== row.id) {
      const role = parseData(row.message).role;
      current =
        role === "user" || role === "assistant"
          ? { id: row.id, message: { role, texts: [], tools: [] } }
          : null;
      if (current) messages.push(current.message);
    }
    if (!current) continue;
    const part = parseData(row.part);
    // A synthetic part is context OpenCode added, not what anyone typed.
    if (part.type === "text" && typeof part.text === "string") {
      if (part.synthetic !== true) current.message.texts.push(part.text);
    } else if (part.type === "tool") {
      const tool = opencodeTool(part);
      if (tool) current.message.tools.push(tool);
    }
  }
  return messages;
}

/**
 * Read one OpenCode session's messages, read-only.
 *
 * 2.x keeps them in `session_v2` and `session_message`; 1.x in `session`,
 * `message` and `part`. `node:sqlite` is loaded here, not at the top, so a
 * Node without it (the plugin's user Node, under 22.5) costs OpenCode's
 * checkpoints only.
 *
 * @returns Null when the database, the session or `node:sqlite` is missing.
 */
export function readOpencodeSession(
  sessionId: string,
  file: string = join(opencodeDataDir(), "opencode.db"),
): { directory: string | null; messages: OpencodeMessage[] } | null {
  if (!existsSync(file)) return null;
  const sqlite = process.getBuiltinModule?.("node:sqlite") as
    | typeof import("node:sqlite")
    | undefined;
  if (!sqlite) {
    log("node:sqlite is not available; OpenCode's session cannot be read");
    return null;
  }
  const db = new sqlite.DatabaseSync(file, { readOnly: true });
  try {
    const has = (table: string) =>
      db
        .prepare(
          "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?",
        )
        .get(table) !== undefined;
    for (const [sessions, read] of [
      ["session_v2", opencodeV2Messages],
      ["session", opencodeV1Messages],
    ] as const) {
      if (!has(sessions)) continue;
      const session = db
        .prepare(`SELECT directory FROM ${sessions} WHERE id = ?`)
        .get(sessionId) as { directory?: unknown } | undefined;
      if (!session) continue;
      return {
        directory:
          typeof session.directory === "string" ? session.directory : null,
        messages: read(db, sessionId),
      };
    }
    return null;
  } finally {
    db.close();
  }
}

/** OpenCode's tools that write a file; `filePath` names it. */
const OPENCODE_FILE_TOOLS = new Set(["edit", "write", "multiedit", "patch"]);

/**
 * Condense an OpenCode session the way {@link digest} does a Claude
 * transcript.
 *
 * NOTE: OpenCode names an MCP tool `<server>_<tool>`, so ours are
 * `lanework_get_review`, `lanework_create_review`, and so on.
 */
export function digestOpencode(
  messages: OpencodeMessage[],
  root: string,
): Digest {
  let mcpTaskId: string | null = null;
  let mcpBoardId: string | null = null;
  let typedTaskId: string | null = null;
  let request: string | null = null;
  let replies: string[] = [];
  let previousReplies: string[] = [];
  const files: string[] = [];
  const commands: { command: string; ok: boolean | null }[] = [];
  const touch = (path: string) => {
    const rel = repoPath(path, root);
    if (!rel) return;
    const at = files.indexOf(rel);
    if (at !== -1) files.splice(at, 1);
    files.push(rel);
  };

  for (const message of messages) {
    if (message.role === "user") {
      const text = message.texts
        .join("\n")
        .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, "")
        .trim();
      if (!text || text.startsWith("<")) continue;
      request = text;
      if (replies.length) previousReplies = replies;
      replies = [];
      for (const m of text.match(TASK_ID) ?? [])
        if (!NOT_TASK_ID.test(m)) typedTaskId = m;
      continue;
    }
    for (const text of message.texts)
      if (text.trim()) replies.push(text.trim());
    for (const tool of message.tools) {
      const { name, input } = tool;
      if (name.startsWith("lanework_")) {
        if (
          tool.status !== "error" &&
          isCardWrite(name) &&
          typeof input.card === "string"
        ) {
          mcpTaskId = input.card;
          mcpBoardId = boardIdOf(input.board_id);
        }
        if (tool.status !== "error" && name.endsWith("create_review")) {
          const minted = /\\?"taskId\\?"\s*:\s*\\?"([^"\\]+)/.exec(tool.output);
          if (minted?.[1]) {
            mcpTaskId = minted[1];
            mcpBoardId = boardIdOf(input.board_id);
          }
        }
      }
      if (OPENCODE_FILE_TOOLS.has(name)) {
        const path = input.filePath ?? input.file_path ?? input.path;
        if (typeof path === "string") touch(path);
      }
      if (name === "apply_patch" && typeof input.patchText === "string")
        for (const m of input.patchText.matchAll(PATCH_FILE))
          touch((m[1] ?? "").trim());
      if (name === "bash" && typeof input.command === "string")
        commands.push({
          command: clip(input.command.split("\n")[0] ?? "", 300),
          ok:
            tool.status === "error"
              ? false
              : tool.exit !== null
                ? tool.exit === 0
                : tool.status === "completed"
                  ? true
                  : null,
        });
    }
  }

  return {
    taskId: mcpTaskId ?? typedTaskId,
    boardId: mcpTaskId ? mcpBoardId : null,
    request,
    lastReply:
      (replies.length ? replies : previousReplies).join("\n\n") || null,
    replyIsPrevious: !replies.length && previousReplies.length > 0,
    files: files.slice(-100),
    commands: commands.slice(-15),
  };
}

// ── Credential and board ────────────────────────────────────────────────────

/** This machine's credential, wherever this install keeps it. */
const readSecret = () => readCredential(API);

async function http(
  path: string,
  init: RequestInit & { secret?: string } = {},
): Promise<Response> {
  const { secret, ...rest } = init;
  return fetch(`${API}${path}`, {
    ...rest,
    signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
    headers: {
      "Content-Type": "application/json",
      [AGENT_HEADER]: AGENT,
      ...(secret ? { Authorization: `Bearer ${secret}` } : {}),
      ...(rest.headers as Record<string, string> | undefined),
    },
  });
}

/** How long a board found for a repo is trusted without asking again. */
const BOARD_TTL_MS = 60 * 60 * 1000;
const BOARDS_FILE = join(STATE_DIR, "boards.json");
type BoardCache = Record<string, { id: string; at: number }>;

/**
 * The boards.json key for `remote` (already stripped).
 *
 * The API and a hash of the credential are part of it, so another API or
 * another sign-in never reuses a board found for this one (FE-78/D5).
 */
function boardKey(remote: string, secret: string): string {
  return [API, sha256(secret).slice(0, 12), remote].join(" ");
}

function readBoards(): BoardCache {
  const cache = readJson<Record<string, unknown>>(BOARDS_FILE, {});
  const fresh: BoardCache = {};
  const now = Date.now();
  for (const [key, entry] of Object.entries(cache)) {
    // Entries from before FE-78 are bare ids: dropped, never trusted.
    const e = entry as { id?: unknown; at?: unknown } | null;
    if (
      e &&
      typeof e.id === "string" &&
      typeof e.at === "number" &&
      now - e.at < BOARD_TTL_MS
    )
      fresh[key] = { id: e.id, at: e.at };
  }
  return fresh;
}

/** Forget the board found for `remote`: the server no longer agrees. */
function evictBoard(remote: string, secret: string): void {
  const cache = readBoards();
  const key = boardKey(remote, secret);
  if (!(key in cache)) return;
  delete cache[key];
  writeJson(BOARDS_FILE, cache);
}

async function boardFor(
  remote: string,
  secret: string,
): Promise<string | null> {
  const cache = readBoards();
  const key = boardKey(remote, secret);
  const hit = cache[key];
  if (hit) return hit.id;
  const res = await http(paths.boardsForRepo(remote), { secret });
  if (!res.ok) {
    log(`board lookup ${res.status} for ${remote}`);
    return null;
  }
  const { boards } = (await res.json()) as BoardsForRepoResponse;
  // Same rule as the MCP server's: exactly one, or none at all.
  if (boards.length !== 1) {
    log(`${boards.length} boards linked to ${remote}; not guessing`);
    return null;
  }
  const id = boards[0]?.workspaceId ?? null;
  if (id) writeJson(BOARDS_FILE, { ...cache, [key]: { id, at: Date.now() } });
  return id;
}

// ── Git: where the code is (BE-17/D1) ───────────────────────────────────────

/**
 * Why the snapshot in `index` must not leave the machine, or null.
 *
 * It looks at every path that differs from `HEAD` and at every line the
 * snapshot adds: a secret-looking file name, or a line the credential rules
 * (`redactSecrets()`, not `<private>`) would change, keeps the whole snapshot
 * home (FE-78/D9).
 */
function refusal(root: string, env: NodeJS.ProcessEnv): string | null {
  const changed = git(
    root,
    ["diff", "--cached", "--name-only", "-z", "--diff-filter=ACMRT", "HEAD"],
    env,
  )
    .split("\0")
    .filter(Boolean);
  const file = changed.find(isSecretFile);
  if (file) return `${file} looks like a secrets file`;
  // NOTE: Only the lines it adds. A secret already in HEAD is not this
  // push's to leak, and a test fixture untouched this turn must not block
  // every snapshot.
  const patch = execFileSync(
    "git",
    [
      "diff",
      "--cached",
      "-U0",
      "--no-color",
      "--no-ext-diff",
      "--no-textconv",
      "--diff-filter=ACMRT",
      "HEAD",
    ],
    {
      cwd: root,
      env: { ...process.env, ...env, ...READ_ENV },
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      timeout: PUSH_TIMEOUT_MS,
    },
  );
  let current = "";
  for (const line of patch.split("\n")) {
    if (line.startsWith("+++ ")) {
      current = line.slice(4).replace(/^b\//, "");
    } else if (line.startsWith("+") && redactSecrets(line) !== line) {
      return `an added line in ${current} looks like a secret`;
    }
  }
  return null;
}

/**
 * Snapshot the working tree as a commit on no branch, and push it.
 *
 * The snapshot holds changes to tracked files; untracked files that are not
 * ignored only with `--push-wip-untracked` (FE-78/D9). It goes to
 * `refs/lanework/wip/<id>`, force-pushed: it is a baton, only the latest
 * matters. A snapshot that looks like it holds a secret is not pushed at all.
 *
 * NOTE: It uses a private index (`GIT_INDEX_FILE`) inside the repo's own git
 * dir, so the user's staging area is never touched and no other user on the
 * machine can swap it, and a commit no branch points at, so history is never
 * touched either.
 *
 * @returns No ref and no sha when the tree matches `HEAD` or the snapshot was
 *   refused; a sha but no ref when the push failed.
 */
export function snapshot(
  root: string,
  taskId: string,
  untracked: boolean = PUSH_WIP_UNTRACKED,
): Wip {
  const index = resolve(
    root,
    git(root, ["rev-parse", "--git-path", `lanework-wip-${process.pid}.index`]),
  );
  try {
    const env = { GIT_INDEX_FILE: index };
    git(root, ["read-tree", "HEAD"], env);
    git(root, ["add", untracked ? "-A" : "-u"], env);
    const tree = git(root, ["write-tree"], env);
    if (tree === git(root, ["rev-parse", "HEAD^{tree}"])) {
      return { wipRef: null, wipSha: null };
    }
    let refused: string | null;
    try {
      refused = refusal(root, env);
    } catch (error) {
      refused = `it could not be checked for secrets (${String(error)})`;
    }
    if (refused) {
      log(`wip for ${taskId} not pushed: ${refused}`);
      return { wipRef: null, wipSha: null };
    }
    const sha = git(
      root,
      ["commit-tree", tree, "-p", "HEAD", "-m", `lanework wip ${taskId}`],
      {
        GIT_AUTHOR_NAME: "lanework checkpoint",
        GIT_AUTHOR_EMAIL: "checkpoint@lanework.dev",
        GIT_COMMITTER_NAME: "lanework checkpoint",
        GIT_COMMITTER_EMAIL: "checkpoint@lanework.dev",
      },
    );
    const ref = `refs/lanework/wip/${taskId}`;
    try {
      git(root, [
        "push",
        "--quiet",
        "--force",
        "--no-verify",
        "origin",
        `${sha}:${ref}`,
      ]);
      return { wipRef: ref, wipSha: sha };
    } catch (error) {
      log(`push of ${ref} failed: ${String(error)}`);
      return { wipRef: null, wipSha: sha };
    }
  } finally {
    rmSync(index, { force: true });
  }
}

// ── The worker ──────────────────────────────────────────────────────────────

type HookInput = {
  session_id?: string;
  /** Codex sends null when it has no rollout file to point at. */
  transcript_path?: string | null;
  cwd?: string;
  /** Codex only: the turn's final answer, no transcript needed. */
  last_assistant_message?: string | null;
  /**
   * `Stop`, `StopFailure`, `PreCompact` or `SessionStart`; OpenCode's plugin
   * sends none. On `StopFailure`, `last_assistant_message` is the CLI's own
   * "API Error: …" text, not a reply.
   */
  hook_event_name?: string;
  /** StopFailure: what ended the turn, e.g. `rate_limit`. */
  error?: string;
  /** PreCompact: `manual` (`/compact`) or `auto`. */
  trigger?: string;
  /** SessionStart: `startup`, `resume`, `clear`, `compact` or `fork`. */
  source?: string;
};

/** How a PreCompact checkpoint names its trigger in the summary. */
type Compaction = "manual" | "auto" | "unknown";

const compactionOf = (input: HookInput): Compaction | null =>
  input.hook_event_name !== "PreCompact"
    ? null
    : input.trigger === "manual" || input.trigger === "auto"
      ? input.trigger
      : "unknown";

type Wip = { wipRef: string | null; wipSha: string | null };
type SessionState = {
  at: number;
  /** The working tree the last checkpoint described. */
  code: string;
  /**
   * The tree the remote WIP ref holds (or a clean tree).
   *
   * Null if a push failed.
   */
  pushedCode: string | null;
  wip: Wip;
  /** The card it went to: what Settings shows as "last checkpoint". */
  taskId: string;
};

/** The most of the last reply a checkpoint carries (summary cap is 6,000). */
const REPLY_MAX = 5000;

/** A turn that ended on an API error (StopFailure, BE-59/D3). */
export type TurnFailure = { error: string; message: string | null };

export function buildBody(
  d: Digest,
  extra: {
    host: string;
    session: string | null;
    git: Partial<CheckpointGit>;
    /** Set for a PreCompact checkpoint (FE-117). */
    compaction?: Compaction | null;
    /** Set for a StopFailure checkpoint (BE-59/D3). */
    failure?: TurnFailure | null;
  },
): CheckpointRequest {
  const heading = d.replyIsPrevious
    ? `${AGENT_NAME}'s last message, from the turn BEFORE the request below (it stopped before replying to that one):`
    : `${AGENT_NAME}'s last message before it stopped:`;
  // NOTE: The END is kept (BE-59/D6): the final report comes last. The reply
  // is redacted first, then cut from the front.
  const body = d.lastReply
    ? `${heading}\n\n${clipTail(redact(d.lastReply), REPLY_MAX)}`
    : `${AGENT_NAME} stopped before writing any reply in this session.`;
  // NOTE: The marker goes in the summary, not a new field: the server's
  // checkpoint format stays as it is (FE-117/D1).
  const failure = extra.failure
    ? `[turn failed: ${clip(redact(extra.failure.error), 60)}] ${AGENT_NAME}'s turn ended on an API error, not a normal stop.${extra.failure.message ? ` The error: ${clip(redact(extra.failure.message), 300)}` : ""}\n\n`
    : "";
  const summary = extra.compaction
    ? `[pre-compact, ${extra.compaction}] ${AGENT_NAME} was about to compact its context: this is where the work stood just before. Its next step is not known here; the agent is reminded to record one after the compaction.\n\n${body}`
    : `${failure}${body}`;
  return {
    summary,
    request: d.request ? clip(redact(d.request), 2000) : null,
    nextStep: null,
    files: d.files,
    commands: d.commands.map((c) => ({ ...c, command: redact(c.command) })),
    host: extra.host,
    session: extra.session,
    git: extra.git,
  };
}

async function work(inputFile: string): Promise<void> {
  const input = readJson<HookInput>(inputFile, {});
  rmSync(inputFile, { force: true });
  if (AGENT === "opencode") return workOpencode(input);
  if (!input.cwd) return;
  const transcriptPath =
    input.transcript_path ||
    (AGENT === "codex" ? findCodexRollout(input.session_id) : null);
  if (!transcriptPath) return;

  const root = tryGit(input.cwd, ["rev-parse", "--show-toplevel"]);
  const origin = root && tryGit(root, ["remote", "get-url", "origin"]);
  if (!root || !origin) return;
  // Never the raw URL: it can carry a token (FE-78/D2).
  const remote = stripUserinfo(origin);

  const transcript = readFileSync(transcriptPath, "utf8");
  // On StopFailure `last_assistant_message` is the error text, not a reply.
  const failure: TurnFailure | null =
    input.hook_event_name === "StopFailure"
      ? {
          error: input.error || "unknown",
          message: input.last_assistant_message ?? null,
        }
      : null;
  const final = failure ? null : (input.last_assistant_message ?? null);
  const d =
    AGENT === "codex"
      ? digestCodex(transcript, root, final)
      : digest(transcript, root, final);
  const compaction = compactionOf(input);
  // The SessionStart after this compaction reminds only for a card (FE-117/D4).
  if (compaction && input.session_id)
    noteCompactionCard(STATE_DIR, input.session_id, d.taskId);
  if (!d.taskId) {
    log(`session ${input.session_id}: no card in the transcript; nothing sent`);
    return;
  }

  const bound = { ...d, taskId: d.taskId, boardId: liveBoardId(d.boardId) };
  const local = openLocal(bound, remote);
  try {
    await checkpointTo(local, bound, input, root, remote, {
      compaction,
      failure,
    });
  } finally {
    local?.store.close();
  }
}

/**
 * `boardId` as the checkpoint must use it: a local board moved to the cloud
 * (FE-122) answers with its cloud id, since the local copy takes no writes and
 * the cloud has never heard of the local id. Any other id as it is.
 */
function liveBoardId(boardId: string | null): string | null {
  if (!boardId) return null;
  try {
    return boardIdOf(movedBoardId(boardId)) ?? boardId;
  } catch (error) {
    log(`local board unavailable: ${String(error)}`);
    return boardId;
  }
}

/**
 * The local board this checkpoint goes to, or null for the cloud.
 *
 * A card bound by a write goes to that write's board (BE-70/D1): a live
 * local board with its id, else the cloud board with it. Only a card with no
 * board (a typed task id) lets the repo decide: its one local board, if any
 * (FE-52/D9). Any trouble opening it falls back to the cloud. Close its
 * `store` when done.
 */
function openLocal(d: Digest, remote: string): LocalBoard | null {
  try {
    return d.boardId ? localBoardById(d.boardId) : localBoardFor(remote);
  } catch (error) {
    log(`local board unavailable: ${String(error)}`);
    return null;
  }
}

/** The worker for an OpenCode turn: its session read from `opencode.db`. */
async function workOpencode(input: HookInput): Promise<void> {
  if (!input.session_id) return;
  const session = readOpencodeSession(input.session_id);
  if (!session) {
    log(`opencode session ${input.session_id}: not found; nothing sent`);
    return;
  }
  const cwd = input.cwd || session.directory;
  if (!cwd) return;
  const root = tryGit(cwd, ["rev-parse", "--show-toplevel"]);
  const origin = root && tryGit(root, ["remote", "get-url", "origin"]);
  if (!root || !origin) return;
  // Never the raw URL: it can carry a token (FE-78/D2).
  const remote = stripUserinfo(origin);
  const d = digestOpencode(session.messages, root);
  if (!d.taskId) {
    log(`session ${input.session_id}: no card in the transcript; nothing sent`);
    return;
  }
  const bound = { ...d, taskId: d.taskId, boardId: liveBoardId(d.boardId) };
  const local = openLocal(bound, remote);
  try {
    await checkpointTo(local, bound, input, root, remote);
  } finally {
    local?.store.close();
  }
}

// ── Unsent checkpoints (BE-59/D4) ───────────────────────────────────────────

/** A checkpoint the API did not take, kept for the next run. */
type Pending = {
  at: number;
  api: string;
  remote: string;
  /** The bound card's board (BE-70); absent when the remote decided. */
  boardId?: string | null;
  taskId: string;
  body: CheckpointRequest;
};

/** How long an unsent checkpoint is worth sending: past that it is stale. */
const PENDING_TTL_MS = 7 * 24 * 60 * 60 * 1000;
/** The most unsent checkpoints one run sends. */
const PENDING_BATCH = 20;
const failureFile = () => join(STATE_DIR, "failure.json");
const pendingFile = (session: string | null) =>
  join(STATE_DIR, `pending-${sha256(session ?? "")}.json`);

/**
 * Whether a refusal is worth sending again: the network, a busy server or an
 * expired request. Any other 4xx (a card that is gone, a revoked machine)
 * would fail the same way next time.
 */
const retryable = (status: number): boolean =>
  status >= 500 || status === 408 || status === 429;

/**
 * What Settings shows as "last failure" (BE-59/D4): the newest checkpoint that
 * did not land, and why. It is hidden once a later checkpoint lands.
 */
function recordFailure(taskId: string, reason: string): void {
  log(`checkpoint for ${taskId} not delivered: ${reason}`);
  try {
    writeJson(failureFile(), {
      at: Date.now(),
      taskId,
      reason: clip(redact(reason), 200),
    });
  } catch {
    // Said in hook.log above; nothing else to do.
  }
}

/**
 * Keep `body` for the next run: one per session, the newest wins, mode 0600.
 * `body` is already redacted (`buildBody`).
 */
function savePending(session: string | null, pending: Pending): void {
  mkdirSync(STATE_DIR, { recursive: true, mode: 0o700 });
  const file = pendingFile(session);
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(pending), { mode: 0o600 });
  renameSync(tmp, file);
}

/**
 * Send what an earlier run could not, once each (BE-59/D4), after a checkpoint that did land.
 *
 * Stops at the first answer that says the API is still down, and leaves the
 * rest for the run after. A file that is stale, for another API, or refused for
 * good is dropped.
 */
async function sendPending(secret: string): Promise<void> {
  let names: string[];
  try {
    names = readdirSync(STATE_DIR).filter(
      (n) => n.startsWith("pending-") && n.endsWith(".json"),
    );
  } catch {
    return;
  }
  for (const name of names.sort().slice(0, PENDING_BATCH)) {
    const file = join(STATE_DIR, name);
    const pending = readJson<Pending | null>(file, null);
    if (
      !pending ||
      pending.api !== API ||
      Date.now() - pending.at > PENDING_TTL_MS
    ) {
      rmSync(file, { force: true });
      continue;
    }
    try {
      // The board it was meant for (BE-70/V3); the remote only for one
      // saved without, or before BE-70.
      const boardId =
        liveBoardId(boardIdOf(pending.boardId)) ??
        (await boardFor(pending.remote, secret));
      if (!boardId) {
        rmSync(file, { force: true });
        continue;
      }
      const res = await http(paths.itemCheckpoints(boardId, pending.taskId), {
        method: "POST",
        secret,
        body: JSON.stringify(pending.body),
      });
      if (res.ok) {
        rmSync(file, { force: true });
        log(`sent the checkpoint for ${pending.taskId} that was saved earlier`);
      } else if (retryable(res.status)) {
        return;
      } else {
        rmSync(file, { force: true });
        log(`saved checkpoint for ${pending.taskId}: ${res.status}; dropped`);
      }
    } catch {
      return;
    }
  }
}

async function checkpointTo(
  local: LocalBoard | null,
  d: Digest & { taskId: string },
  input: HookInput,
  root: string,
  remote: string,
  options: {
    compaction?: Compaction | null;
    failure?: TurnFailure | null;
  } = {},
): Promise<void> {
  const secret = local ? null : readSecret();
  if (!local && !secret) {
    log(
      "no credential; turn the hook on in the Lanework app (Settings → Harness)",
    );
    return;
  }

  // A folder whose git config or hooks would run a program is read only
  // once the user trusted it in the app (FE-127, GAP-01): with nobody to ask
  // here, the gate refuses it, and no checkpoint is sent.
  if (!(await readsAllowed(root))) {
    log(
      `${root}: its git settings run programs and it is not trusted in Lanework; nothing sent`,
    );
    return;
  }

  // Inside a minute of the last checkpoint, only a change to the code earns
  // a new one (BE-17/D10). `code` is what the working tree looks like now.
  const head = tryGit(root, ["rev-parse", "HEAD"]);
  const status = tryGit(root, ["status", "--porcelain"]) ?? "";
  const diff = tryGit(root, ["diff", "HEAD"]) ?? "";
  const code = sha256(
    [d.boardId ?? "", d.taskId, head, status, sha256(diff)].join("\0"),
  );
  const stateFile = join(
    STATE_DIR,
    `session-${sha256(input.session_id ?? "")}.json`,
  );
  const last = readJson<SessionState | null>(stateFile, null);
  // NOTE: Never thinned before a compaction (FE-117/D1), nor after an API
  // error (BE-59/D3). A Stop a few seconds earlier usually left the same code,
  // and the point is a baton on the card from right before the agent loses its
  // details, or the turn that quota ended.
  if (
    !options.compaction &&
    !options.failure &&
    last &&
    last.code === code &&
    Date.now() - last.at < THIN_MS
  )
    return;

  // NOTE: A lookup that cannot reach the API is not "no board": the
  // checkpoint is kept and sent on the next run (BE-59/D4).
  // BE-70/D1: a card bound by a write goes to that write's board; the remote
  // decides only for one bound by a typed task id. `onRepo` says whether that
  // board is this repo's: when it is not, or that cannot be told, the git
  // part and the WIP snapshot stay home (BE-70/D2), since whoever resumes the
  // card in the other repo could not use them.
  let boardId: string | null = null;
  let offline: string | null = null;
  let onRepo = true;
  if (local) {
    onRepo = !d.boardId || localBoardOnRepo(local, remote);
  } else if (d.boardId) {
    boardId = d.boardId;
    try {
      onRepo = (await boardFor(remote, secret as string)) === d.boardId;
    } catch {
      onRepo = false;
    }
  } else {
    try {
      boardId = await boardFor(remote, secret as string);
    } catch (error) {
      offline = `board lookup: ${String(error)}`;
    }
    if (!boardId && !offline) return;
  }
  // BE-65: the SessionStart after this compaction names the board: the bound
  // card's own (BE-70), so a card on another board is never reminded with
  // this repo's. Taken from what is already at hand: no call just for it, so
  // a cloud board has an id only, and none at all when the lookup was offline.
  if (options.compaction && input.session_id) {
    const board = local
      ? { id: local.projectId, name: localBoardName(local) }
      : boardId
        ? { id: boardId }
        : null;
    if (board) noteCompactionBoard(STATE_DIR, input.session_id, board);
  }

  // Push only when opted in (FE-28/D3), and only when the tree moved since
  // the last push that landed; otherwise the remote ref already holds it.
  const pushed = last?.pushedCode === code ? last.wip : null;
  const wip: Wip =
    PUSH_WIP && !offline && onRepo
      ? (pushed ?? snapshot(root, d.taskId))
      : { wipRef: null, wipSha: null };
  const body = buildBody(d, {
    host: hostname(),
    session: input.session_id ?? null,
    git: onRepo
      ? {
          branch: tryGit(root, ["rev-parse", "--abbrev-ref", "HEAD"]),
          head,
          wipRef: wip.wipRef,
          wipSha: wip.wipSha,
          diffStat:
            clip(tryGit(root, ["diff", "HEAD", "--stat"]) ?? "", 3000) || null,
        }
      : {},
    compaction: options.compaction ?? null,
    failure: options.failure ?? null,
  });

  if (local) {
    try {
      writeLocalCheckpoint(local, d.taskId, body, AGENT);
    } catch (error) {
      recordFailure(d.taskId, `local board: ${String(error)}`);
      return;
    }
  } else {
    const keep = () =>
      savePending(input.session_id ?? null, {
        at: Date.now(),
        api: API,
        remote,
        boardId: d.boardId,
        taskId: d.taskId,
        body,
      });
    let res: Response | null = null;
    if (!offline) {
      try {
        res = await http(paths.itemCheckpoints(boardId as string, d.taskId), {
          method: "POST",
          secret: secret as string,
          body: JSON.stringify(body),
        });
      } catch (error) {
        offline = String(error);
      }
    }
    if (!res?.ok) {
      if (res && !d.boardId && [403, 404, 409].includes(res.status)) {
        // The board found for this repo is gone, or no longer this machine's:
        // look it up again next turn (FE-78/D5). A bound card's board was
        // not found through the remote, so there is nothing to forget.
        evictBoard(remote, secret as string);
      }
      const reason = res
        ? `${res.status} ${clip(await res.text(), 300)}`
        : (offline ?? "no answer");
      recordFailure(d.taskId, reason);
      if (!res || retryable(res.status)) {
        try {
          keep();
        } catch (error) {
          log(`could not save the checkpoint for later: ${String(error)}`);
        }
      }
      return;
    }
    // This one is newer than anything saved for the session: it wins.
    rmSync(pendingFile(input.session_id ?? null), { force: true });
    await sendPending(secret as string);
  }
  const state: SessionState = {
    at: Date.now(),
    code,
    pushedCode: wip.wipRef || !wip.wipSha ? code : null,
    wip,
    taskId: d.taskId,
  };
  writeJson(stateFile, state);
  // What the lead looks for in hook.log after a `/compact` (FE-117).
  if (options.compaction)
    log(`pre-compact checkpoint for ${d.taskId} (${options.compaction})`);
  if (options.failure)
    log(`stop-failure checkpoint for ${d.taskId} (${options.failure.error})`);
}

// ── Compaction (FE-117) ─────────────────────────────────────────────────────

/**
 * The card this session is bound to, read now: the Stop hook's resolution.
 *
 * For a SessionStart that came before PreCompact's worker said. Null for a
 * folder that is not a git repo with an origin, as on Stop.
 */
function boundTaskId(input: HookInput): string | null {
  if (!input.cwd || AGENT === "opencode") return null;
  const transcriptPath =
    input.transcript_path ||
    (AGENT === "codex" ? findCodexRollout(input.session_id) : null);
  if (!transcriptPath) return null;
  const root = tryGit(input.cwd, ["rev-parse", "--show-toplevel"]);
  if (!root || !tryGit(root, ["remote", "get-url", "origin"])) return null;
  const transcript = readFileSync(transcriptPath, "utf8");
  return (
    AGENT === "codex"
      ? digestCodex(transcript, root, null)
      : digest(transcript, root)
  ).taskId;
}

/**
 * SessionStart after a compaction: the one reminder, or nothing.
 *
 * ⚠️ The only path in this hook that prints to the session, on purpose
 * (FE-117/D1). Every failure stays in hook.log and prints nothing.
 */
function remindAfterCompaction(input: HookInput): void {
  if (input.source !== "compact" || !input.session_id) return;
  const marker = takeCompactionMarker(STATE_DIR, input.session_id);
  if (!marker) return;
  const taskId =
    marker.taskId === undefined ? boundTaskId(input) : marker.taskId;
  if (!taskId) return;
  if (!isRemindableTaskId(taskId)) {
    log(`after compaction: ${clip(taskId, 40)} is not a task id; no reminder`);
    return;
  }
  process.stdout.write(
    sessionStartOutput(compactReminder(taskId, marker.board)),
  );
  log(`after compaction: reminded the agent to checkpoint ${taskId}`);
}

// ── Setup ───────────────────────────────────────────────────────────────────

/**
 * Enrol this machine for the hook and keep its credential.
 *
 * The credential goes wherever `credential.ts` keeps it for this install:
 * the Keychain on macOS, a 0600 file elsewhere.
 */
async function setup(token: string | undefined): Promise<void> {
  if (!token?.startsWith(TOKEN_PREFIXES.registration)) {
    console.error(
      `usage: bun apps/desktop/electron/hook/lanework-checkpoint.ts setup <lw_reg_…>\n` +
        `Simpler: run \`lanework login\`, or sign in from the desktop app. A script can mint the token with POST ${API}/v1/tokens/registration while signed in.`,
    );
    process.exit(1);
  }
  const res = await http(paths.machinesRegister(), {
    method: "POST",
    body: JSON.stringify({
      token,
      name: `${hostname()} (checkpoint hook)`,
      hostname: hostname(),
      os: platform(),
      arch: arch(),
    } satisfies MachineRegisterRequest),
  });
  if (!res.ok) {
    console.error(`registration failed: ${res.status} ${await res.text()}`);
    process.exit(1);
  }
  const { machineId, secret } = (await res.json()) as MachineRegisterResponse;
  // Whatever answered is not trusted to hand back something safe to store
  // (FE-78/D1).
  if (!isMachineSecret(secret)) {
    console.error("registration failed: the server sent no valid credential");
    process.exit(1);
  }
  writeSecret(API, secret);
  if (readSecret() !== secret) {
    console.error("the credential could not be read back");
    process.exit(1);
  }
  console.log(
    `enrolled as machine ${machineId}; credential saved to ${credentialLocation(API)}. Revoke it at ${DASH_MACHINES_URL}.`,
  );
}

// ── Entry ───────────────────────────────────────────────────────────────────

/** This file, however it was started: bun on the source, Node on the bundle. */
const SELF = process.argv[1] ?? "";

async function main(): Promise<void> {
  const [mode, arg, value] = ARGS.positional;
  // The hook proper hands off to a worker, which says it once per turn.
  if (API_REFUSED && mode) {
    // Never sent a credential to it; said where someone will look.
    const note = `refused API ${stripUserinfo(API_ASKED)}: only https, or http on 127.0.0.1, ::1 or localhost; using ${API}`;
    log(note);
    if (mode !== "worker" && mode !== "mcp") console.error(note);
  }
  if (mode === "setup") return setup(arg);
  // `lanework mcp`, the offline board's MCP server on stdio. It comes before
  // anything that could print: stdout is the protocol from here on.
  if (mode === "mcp") {
    try {
      await mcp();
    } catch (error) {
      process.stderr.write(
        `lanework mcp: ${error instanceof Error ? error.message : String(error)}\n`,
      );
      process.exitCode = 1;
    }
    return;
  }
  // The plugin's `lanework` command.
  try {
    if (mode === "login")
      return await login(
        API,
        ARGS.flags.has("device"),
        ARGS.flags.has("force"),
        STATE_DIR,
      );
    if (mode === "login-wait" && arg)
      return await waitForDeviceLogin(arg, STATE_DIR);
    if (mode === "logout") return await logout(API);
    if (mode === "status")
      return await status(API, STATE_DIR, desktopHookInstalled());
    if (mode === "config") return config(arg, value);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
    return;
  }
  if (mode === "worker" && arg) {
    try {
      await work(arg);
    } catch (error) {
      log(`worker failed: ${String(error)}`);
    }
    return;
  }

  // The hook proper: hand stdin to a detached worker and get out of the way.
  // INF-03/D8: the plugin's copy stands down when the desktop app's hook is
  // installed, or every turn would be checkpointed twice.
  if (ARGS.flags.has("plugin") && desktopHookInstalled()) return;
  try {
    const stdin = readFileSync(0, "utf8");
    let input: HookInput = {};
    try {
      input = JSON.parse(stdin) as HookInput;
    } catch {
      // Not ours to judge: the worker reads the same text and logs.
    }
    // FE-117: SessionStart runs here, not in a worker. Its stdout is the
    // reminder, and it has nothing to send anywhere.
    if (input.hook_event_name === "SessionStart") {
      remindAfterCompaction(input);
      return;
    }
    // NOTE: Before the worker, so the marker is there whatever the worker's
    // pace; the worker adds the card to it.
    if (input.hook_event_name === "PreCompact" && input.session_id)
      markCompaction(STATE_DIR, input.session_id);
    // BE-65/D1: the same text for every Claude session with the hook, card or
    // not; Claude Code appends a PreCompact hook's stdout to the compaction
    // instructions. Not for Codex: nothing says what it does with it.
    if (input.hook_event_name === "PreCompact" && AGENT === "claude-code")
      process.stdout.write(`${PRECOMPACT_INSTRUCTION}\n`);
    mkdirSync(STATE_DIR, { recursive: true, mode: 0o700 });
    const file = join(STATE_DIR, `input-${process.pid}-${Date.now()}.json`);
    writeFileSync(file, stdin, { mode: 0o600 });
    // NOTE: The same flags travel to the worker, and so does the environment,
    // `ELECTRON_RUN_AS_NODE` included, or the worker would start as an app.
    const flags = process.argv
      .slice(2)
      .filter((a) => !ARGS.positional.includes(a));
    spawn(process.execPath, [SELF, ...flags, "worker", file], {
      detached: true,
      stdio: "ignore",
    }).unref();
  } catch (error) {
    log(`hook failed: ${String(error)}`);
  }
}

// Imported (by a test) rather than run: do nothing.
if (basename(SELF).startsWith("lanework-checkpoint")) void main();
