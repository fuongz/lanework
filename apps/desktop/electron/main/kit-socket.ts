// The kit's socket (FE-152): lanework-kit's tools served by the running app,
// so `lwk` and the lanework-kit MCP server get the app's warm `lwk serve`
// and the project's linked folders instead of a cold engine of their own.
//
// Where: `<app home>/run/kit.sock` (`~/.lanew/run/kit.sock`). The app makes
// it at startup and removes it at quit. The folder is 0700 and the socket
// 0600: only this user connects. A stale socket is removed at start; a live
// one (another app instance) is left alone and this one serves nothing. The
// path is never followed when it is a symlink. Not on Windows.
//
// Wire format: newline-delimited JSON, UTF-8, both ways. One connection
// carries any number of requests; answers come back in the order the calls
// finish, matched by `id`.
//
//   → {"id": 1, "method": "find_files",
//      "params": {"query": "kit", "folder": "apps", "limit": 20,
//                 "cwd": "/abs/where/the/agent/runs",
//                 "roots": ["/abs/narrower/root"]}}
//   ← {"id": 1, "result": [{"path": "apps/desktop/…", "score": 812}]}
//   ← {"id": 2, "error": {"code": "scope", "message": "…"}}
//
// - `id`: a string or a number, echoed back; null when the line was not
//   JSON or had none.
// - `method`: `find_files`, `search_text`, `search_structural`,
//   `list_files`, `search_chats`, `list_chats`, `read_chat` (the kit's
//   tools, `LWK_TOOL_METHODS` in `./lwk-serve.ts`); `chats_status`,
//   `chats_archive`, `chats_restore` (the app's own, below); or `ping`,
//   answered `{"methods": [...]}`.
// - `params`: the tool's own params, plus `cwd` (required, absolute: the
//   default folder) and `roots` (optional, absolute: narrows the scope).
//   The scope is `cwd` and, when `cwd` is inside a project's linked folder,
//   every folder of that project; `roots`, when given, must each lie inside
//   that scope and replace it.
// - `error.code`: a {@link KitErrorCode} (`invalid`, `scope`, `not_found`,
//   `unavailable`, `timeout`, `aborted`, `cancelled`, `busy`, `disabled`,
//   `internal`).
// - `note`: from lwk, when it changed the ask.
//
// lwk answers every call (FE-161): once the scope is resolved, the call goes
// to the app's lwk client (`./lwk-serve.ts`) with the tool's params plus
// `cwd` and `roots` set to the resolved scope, and lwk's answer and errors
// are served as they are. Without an lwk client every call fails
// `unavailable`.
//
// Chats (FE-153, lwk's `contract/chats.md`): archiving and restoring a chat
// goes through the app, so its session store follows the files and the chat
// leaves the rail. lwk asks `chats_status` (`{"enabled": bool}`, the Chat
// management switch in Settings → Harness → Lanework, off by default) before
// it lists or runs archive_chats / restore_chats, then sends the chats its
// dry run showed to `chats_archive` / `chats_restore` as
// `{"chats": [{agent, id, cwd}]}`. The app trusts none of it: with the switch
// off the call is `disabled`; each chat's `cwd` must lie inside the call's
// scope, and the app checks it really is that folder's chat before it moves
// anything. The answer is `{"done": [{agent, id}], "failed": [{agent, id,
// message}]}`, every chat in one of the two.
//
// BE-20: a call that passes those checks still moves nothing until the user
// confirms it in a native dialog (`./kit-chats-confirm.ts`), every time: no
// "always allow". Cancel answers `cancelled`; so does no answer within
// {@link CONFIRM_MS} (lwk gives up at 60 s) and a dialog that cannot be shown.
//
// NOTE: The TS kit and the `ts`, `shadow` and `lwk-shadow` backends are gone
// (FE-161), and so is the backend switch: an old `<app home>/kit.json` or
// `LANEWORK_KIT_BACKEND` is not read.
//
// Limits: a request line over 1 MB closes the connection; more than
// {@link INFLIGHT_PER_CONNECTION} calls on one connection, or
// {@link INFLIGHT_MAX} in all, are answered `busy`. A client that
// disconnects aborts its calls (lwk-serve cancels them).
//
// NOTE: Nothing here imports Electron; `index.ts` starts it and closes it at
// quit.
import { chmod, lstat, mkdir, realpath, stat, unlink } from "node:fs/promises";
import { connect, createServer, type Server, type Socket } from "node:net";
import { homedir } from "node:os";
import {
  dirname,
  isAbsolute,
  join,
  parse,
  relative,
  resolve,
  sep,
} from "node:path";
import { inPool } from "./in-pool";
// Types only: the lwk client is handed in, so tests can give their own.
import type { LwkAnswer, LwkToolMethod } from "./lwk-serve";
import { appHomeDir } from "./paths";

/** The longest request line taken, in bytes. */
const REQUEST_MAX = 1024 * 1024;
/** Calls running at once on one connection. */
const INFLIGHT_PER_CONNECTION = 4;
/** Calls running at once over every connection. */
const INFLIGHT_MAX = 16;
/** Connections open at once. */
const CONNECTIONS_MAX = 32;
/** The most `roots` one request names. */
const ROOTS_MAX = 32;
/** The longest path `sockaddr_un` takes on macOS, with its NUL. */
const SOCKET_PATH_MAX = 103;
/** How long a probe of an existing socket waits for it to answer. */
const PROBE_MS = 500;

/** The most chats one `chats_archive` or `chats_restore` names. */
const CHATS_MAX = 100;

/** The kit's tool methods, as `lwk serve` names them (`LWK_TOOL_METHODS`). */
const KIT_METHODS: readonly LwkToolMethod[] = [
  "find_files",
  "search_text",
  "search_structural",
  "list_files",
  "search_chats",
  "list_chats",
  "read_chat",
];

/** The methods only the app answers (FE-153): lwk never runs these. */
const CHAT_METHODS = [
  "chats_status",
  "chats_archive",
  "chats_restore",
] as const;
type ChatMethod = (typeof CHAT_METHODS)[number];

const isKitMethod = (name: unknown): name is LwkToolMethod =>
  (KIT_METHODS as readonly unknown[]).includes(name);
const isChatMethod = (name: unknown): name is ChatMethod =>
  (CHAT_METHODS as readonly unknown[]).includes(name);

/** One chat `chats_archive` / `chats_restore` names, its shape checked. */
export interface KitChat {
  /** The agents with an archive: OpenCode's chats are refused per chat. */
  agent: string;
  id: string;
  /** The folder the chat ran in, as its transcript records it. */
  cwd: string;
}

/** What an archive or a restore did, every chat in one of the two. */
export interface KitChatsMoved {
  done: { agent: string; id: string }[];
  failed: { agent: string; id: string; message: string }[];
}

/**
 * How long the confirm dialog stays open. lwk stops waiting at 60 s
 * (`src/socket.rs`), so the dialog closes first and nothing moves after.
 */
export const CONFIRM_MS = 55_000;

/** What the user answered in the confirm dialog (BE-20). */
export type ChatsAsk = (
  action: "archive" | "restore",
  chats: KitChat[],
  /** Aborted when time runs out: the dialog must close. */
  signal: AbortSignal,
) => Promise<"allow" | "cancel">;

/** The words for a call made while Chat management is off. */
const CHATS_DISABLED =
  "Chat management is off in Lanework. Turn it on in Settings → Harness → Lanework → Chat management.";

/**
 * Why a call failed: the kit contract's `errorCodes` (2.0.0).
 *
 * - `invalid`: the params are wrong.
 * - `scope`: the folder is outside the allowed roots.
 * - `not_found`: the folder does not exist.
 * - `unavailable`: lwk is missing or cannot answer.
 * - `timeout`: the search ran out of time before any match.
 * - `aborted`: the caller went away.
 * - `cancelled`: the user said no in Lanework's dialog, or never answered
 *   (the chats_* methods only).
 * - `busy`: too many calls at once (the socket only).
 * - `disabled`: Chat management is off (the chats_* methods only).
 * - `internal`: anything else.
 */
export type KitErrorCode =
  | "invalid"
  | "scope"
  | "not_found"
  | "unavailable"
  | "timeout"
  | "aborted"
  | "cancelled"
  | "busy"
  | "disabled"
  | "internal";

const KIT_ERROR_CODES: readonly string[] = [
  "invalid",
  "scope",
  "not_found",
  "unavailable",
  "timeout",
  "aborted",
  "cancelled",
  "busy",
  "disabled",
  "internal",
];

export class KitError extends Error {
  constructor(
    readonly code: KitErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "KitError";
  }
}

/** Any error as a {@link KitError}, its message kept readable. */
function toKitError(error: unknown, signal?: AbortSignal): KitError {
  if (error instanceof KitError) return error;
  if (signal?.aborted) return new KitError("aborted", "The call was aborted.");
  return new KitError(
    "internal",
    error instanceof Error ? error.message : String(error),
  );
}

/**
 * `path`'s real path, or null when it does not exist or cannot be read.
 *
 * @throws Never.
 */
async function real(path: string): Promise<string | null> {
  try {
    return await realpath(path);
  } catch {
    return null;
  }
}

/** Whether `path` is `root` or inside it; both already real. */
export function isWithin(root: string, path: string): boolean {
  const rel = relative(root, path);
  if (rel === "") return true;
  return rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

/** Whether `path` (real) is too broad to be a root: `/` or the home folder. */
async function tooBroad(path: string): Promise<boolean> {
  if (parse(path).root === path) return true;
  const home = await real(homedir());
  return home !== null && home === path;
}

/**
 * The real paths of `roots` that exist and are folders, without duplicates.
 * A root that is the file-system root or the home folder itself is too
 * broad to search, and is left out.
 *
 * @throws {KitError} `invalid` when a root is not absolute.
 */
export async function realRoots(roots: readonly string[]): Promise<string[]> {
  for (const root of roots)
    if (!isAbsolute(root))
      throw new KitError("invalid", `A root must be an absolute path: ${root}`);
  const kept = await inPool(roots, 8, async (root) => {
    const found = await real(root);
    if (!found) return null;
    const info = await stat(found).catch(() => null);
    return info?.isDirectory() && !(await tooBroad(found)) ? found : null;
  });
  const out = new Set<string>();
  for (const found of kept) if (found) out.add(found);
  return [...out];
}

/** lwk-serve's codes in the kit's; `cancelled` is the caller going away. */
function lwkError(error: unknown): KitError {
  const { code, message } = (error ?? {}) as {
    code?: unknown;
    message?: unknown;
  };
  const text = typeof message === "string" ? message : String(error);
  if (code === "cancelled") return new KitError("aborted", text);
  return typeof code === "string" && KIT_ERROR_CODES.includes(code)
    ? new KitError(code as KitErrorCode, text)
    : new KitError("internal", text);
}

/** The socket's path: `<app home>/run/kit.sock`. */
export function kitSocketPath(home = appHomeDir()): string {
  return join(home, "run", "kit.sock");
}

export interface KitSocketOptions {
  /** {@link kitSocketPath} when unset. */
  path?: string;
  /**
   * The folders a caller in `cwd` may also reach: the linked folders of the
   * project `cwd` is in. None when unset.
   */
  rootsFor?: (cwd: string) => Promise<string[]>;
  /**
   * The app's lwk client (`lwk-serve.ts`); every call fails `unavailable`
   * when unset.
   */
  lwk?: {
    call: (
      method: LwkToolMethod,
      params: Record<string, unknown>,
      signal?: AbortSignal,
    ) => Promise<LwkAnswer>;
  };
  /**
   * Chat management (FE-153): the switch, and the app's archive and restore.
   * `chats_status` answers disabled and the other two refuse when unset.
   */
  chats?: {
    /** Settings → Harness → Lanework → Chat management. */
    enabled: () => Promise<boolean>;
    /**
     * Archive or restore `chats`, each already inside the call's scope; the
     * app checks each is really its folder's before it moves it.
     */
    move: (
      action: "archive" | "restore",
      chats: KitChat[],
    ) => Promise<KitChatsMoved>;
    /**
     * Ask the user before `move` runs (BE-20); the native dialog when unset.
     * A rejection counts as a dialog that could not be shown.
     */
    ask?: ChatsAsk;
  };
}

export interface KitSocket {
  path: string;
  /** Stop serving, abort every call, and remove the socket if it is still ours. */
  close: () => Promise<void>;
}

/** Whether a live server answers at `path`. */
function answers(path: string): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = connect(path);
    const done = (live: boolean) => {
      clearTimeout(timer);
      probe.destroy();
      resolve(live);
    };
    const timer = setTimeout(() => done(false), PROBE_MS);
    probe.once("connect", () => done(true));
    probe.once("error", () => done(false));
  });
}

/**
 * The run folder, made 0700 and checked: a real folder, not a symlink,
 * owned by this user.
 *
 * @throws When it cannot be made safe.
 */
async function runDir(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const info = await lstat(dir);
  if (info.isSymbolicLink() || !info.isDirectory())
    throw new Error(`${dir} is not a folder.`);
  if (process.getuid && info.uid !== process.getuid())
    throw new Error(`${dir} belongs to another user.`);
  if ((info.mode & 0o777) !== 0o700) await chmod(dir, 0o700);
}

/**
 * Clear `path` for a new socket: a stale socket, a file or a symlink is
 * removed (the link itself, never what it points to).
 *
 * @returns False when a live server already answers there.
 * @throws When it is a folder.
 */
async function clearPath(path: string): Promise<boolean> {
  const info = await lstat(path).catch(() => null);
  if (!info) return true;
  if (info.isDirectory()) throw new Error(`${path} is a folder.`);
  if (info.isSocket() && (await answers(path))) return false;
  await unlink(path);
  return true;
}

/**
 * Listen on `path` with 0600 from the first moment.
 *
 * NOTE: The umask is set around `listen` only. Node binds a pipe within
 * that call, so the socket is never there with a wider mode; the chmod
 * after is the belt to that.
 */
function listen(server: Server, path: string): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    const before = process.umask(0o177);
    try {
      server.listen(path, () => {
        server.off("error", reject);
        resolve();
      });
    } finally {
      process.umask(before);
    }
  });
}

/** One answer, as its line. */
function line(
  id: unknown,
  body: { result: unknown; note?: string } | { error: KitError },
) {
  const safeId = typeof id === "string" || typeof id === "number" ? id : null;
  if ("error" in body)
    return `${JSON.stringify({
      id: safeId,
      error: { code: body.error.code, message: body.error.message },
    })}\n`;
  return `${JSON.stringify(
    typeof body.note === "string"
      ? { id: safeId, result: body.result ?? null, note: body.note }
      : { id: safeId, result: body.result ?? null },
  )}\n`;
}

/**
 * The caller's scope from a request's `cwd` and `roots`: `cwd` and the
 * roots lwk may search.
 *
 * @throws {KitError} `invalid` for a missing or relative `cwd` or bad
 *   `roots`; `scope` for a root outside what `cwd` may reach.
 */
async function scopeOf(
  params: Record<string, unknown>,
  options: KitSocketOptions,
): Promise<{ cwd: string; roots: string[] }> {
  const { cwd, roots } = params;
  if (typeof cwd !== "string" || !isAbsolute(cwd))
    throw new KitError("invalid", "params.cwd must be an absolute path.");
  const linked = options.rootsFor ? await options.rootsFor(cwd) : [];
  const scope = [cwd, ...linked];
  if (roots === undefined || roots === null) return { cwd, roots: scope };
  if (
    !Array.isArray(roots) ||
    roots.length === 0 ||
    roots.length > ROOTS_MAX ||
    roots.some((root) => typeof root !== "string" || !isAbsolute(root))
  )
    throw new KitError(
      "invalid",
      `params.roots must be 1 to ${ROOTS_MAX} absolute paths.`,
    );
  const allowed = await realRoots(scope);
  for (const root of roots as string[]) {
    const [real] = await realRoots([root]);
    if (!real || !allowed.some((outer) => isWithin(outer, real)))
      throw new KitError(
        "scope",
        `${root} is outside this project's folders (${allowed.join(", ")}).`,
      );
  }
  return { cwd, roots: roots as string[] };
}

/**
 * `params.chats` of a `chats_archive` / `chats_restore`, its shape checked.
 *
 * @throws {KitError} `invalid` for a list that is not 1 to {@link CHATS_MAX}
 *   chats of `{agent, id, cwd}` strings, `cwd` absolute.
 */
function chatsOf(params: Record<string, unknown>): KitChat[] {
  const { chats } = params;
  if (!Array.isArray(chats) || chats.length === 0 || chats.length > CHATS_MAX)
    throw new KitError(
      "invalid",
      `params.chats must be 1 to ${CHATS_MAX} chats.`,
    );
  return chats.map((chat) => {
    const { agent, id, cwd } = (chat ?? {}) as Record<string, unknown>;
    if (
      typeof agent !== "string" ||
      typeof id !== "string" ||
      typeof cwd !== "string" ||
      !isAbsolute(cwd)
    )
      throw new KitError(
        "invalid",
        "Each chat is {agent, id, cwd}: strings, cwd an absolute path.",
      );
    return { agent, id, cwd };
  });
}

/** The native dialog, loaded on first use: this file never imports Electron. */
const nativeAsk: ChatsAsk = async (action, chats, signal) =>
  (await import("./kit-chats-confirm")).askToMoveChats(action, chats, signal);

/**
 * Ask the user to confirm moving `chats`, every time (BE-20).
 *
 * Nothing is remembered. The dialog is closed after {@link CONFIRM_MS}, and
 * an answer that comes after that is ignored.
 *
 * @throws {KitError} `cancelled` unless the user chose the action in time.
 */
export async function confirmMove(
  action: "archive" | "restore",
  chats: KitChat[],
  ask: ChatsAsk,
  timeoutMs = CONFIRM_MS,
): Promise<void> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const outcome = await Promise.race([
    (async () => {
      try {
        return await ask(action, chats, controller.signal);
      } catch {
        return "failed" as const;
      }
    })(),
    new Promise<"timeout">((done) => {
      timer = setTimeout(() => {
        controller.abort();
        done("timeout");
      }, timeoutMs);
    }),
  ]);
  clearTimeout(timer);
  if (outcome === "allow") return;
  throw new KitError(
    "cancelled",
    outcome === "timeout"
      ? "Nobody answered the dialog in Lanework in time; nothing was moved."
      : outcome === "failed"
        ? "Lanework could not show its confirmation; nothing was moved."
        : "The user cancelled in Lanework; nothing was moved.",
  );
}

/**
 * Answer one of the app's chat methods (FE-153).
 *
 * - `chats_status`: the switch alone, and cheap: `lwk mcp` asks it on every
 *   `tools/list`. Only `cwd` is checked, so it never reads the project's
 *   folders.
 * - `chats_archive` / `chats_restore`: refused `disabled` while the switch
 *   is off; a chat whose `cwd` lies outside the call's scope is failed, the
 *   rest go to `options.chats.move` once the user confirmed (BE-20).
 *
 * @throws {KitError} For a refused call.
 */
async function answerChats(
  method: ChatMethod,
  params: Record<string, unknown>,
  options: KitSocketOptions,
): Promise<unknown> {
  const chats = options.chats;
  if (method === "chats_status") {
    if (typeof params.cwd !== "string" || !isAbsolute(params.cwd))
      throw new KitError("invalid", "params.cwd must be an absolute path.");
    return { enabled: chats ? await chats.enabled() : false };
  }
  if (!chats || !(await chats.enabled()))
    throw new KitError("disabled", CHATS_DISABLED);
  const scope = await scopeOf(params, options);
  const listed = chatsOf(params);
  const allowed = await realRoots(scope.roots);
  const inside: KitChat[] = [];
  const failed: KitChatsMoved["failed"] = [];
  // A folder gone since keeps its recorded path: compared as written.
  const wheres = await inPool(
    listed,
    8,
    async (chat) => (await real(chat.cwd)) ?? resolve(chat.cwd),
  );
  for (const [at, chat] of listed.entries()) {
    const where = wheres[at] ?? resolve(chat.cwd);
    if (allowed.some((root) => isWithin(root, where))) inside.push(chat);
    else
      failed.push({
        agent: chat.agent,
        id: chat.id,
        message: `${chat.cwd} is outside this project's folders.`,
      });
  }
  const action = method === "chats_archive" ? "archive" : "restore";
  if (inside.length) await confirmMove(action, inside, chats.ask ?? nativeAsk);
  const moved = inside.length
    ? await chats.move(action, inside)
    : { done: [], failed: [] };
  return { done: moved.done, failed: [...failed, ...moved.failed] };
}

/**
 * Start serving the kit at `options.path`.
 *
 * @returns The socket, or null when it is not served: on Windows, a path
 *   too long for a socket, or another app instance serving already.
 * @throws When the run folder or the path cannot be made safe.
 */
export async function startKitSocket(
  options: KitSocketOptions = {},
): Promise<KitSocket | null> {
  if (process.platform === "win32") return null;
  const path = options.path ?? kitSocketPath();
  if (Buffer.byteLength(path) > SOCKET_PATH_MAX) {
    console.warn(`[kit-socket] the path is too long for a socket: ${path}`);
    return null;
  }
  await runDir(dirname(path));
  if (!(await clearPath(path))) {
    console.warn("[kit-socket] another Lanework serves the kit already");
    return null;
  }

  const lwk = options.lwk;

  let inflight = 0;
  const connections = new Set<Socket>();
  const server = createServer((socket) => {
    connections.add(socket);
    const calls = new Set<AbortController>();
    let buffered: Buffer[] = [];
    let size = 0;

    const send = (text: string) => {
      if (!socket.destroyed && socket.writable) socket.write(text);
    };

    const handle = async (raw: string) => {
      let request: unknown;
      try {
        request = JSON.parse(raw);
      } catch {
        return send(
          line(null, { error: new KitError("invalid", "Not JSON.") }),
        );
      }
      if (typeof request !== "object" || request === null) {
        return send(
          line(null, {
            error: new KitError("invalid", "A request is a JSON object."),
          }),
        );
      }
      const { id, method, params } = request as Record<string, unknown>;
      if (method === "ping")
        return send(
          line(id, { result: { methods: [...KIT_METHODS, ...CHAT_METHODS] } }),
        );
      if (method === "chats_status") {
        const asked =
          typeof params === "object" &&
          params !== null &&
          !Array.isArray(params)
            ? (params as Record<string, unknown>)
            : {};
        return answerChats(method, asked, options).then(
          (result) => send(line(id, { result })),
          (error: unknown) => send(line(id, { error: toKitError(error) })),
        );
      }
      if (!isKitMethod(method) && !isChatMethod(method))
        return send(
          line(id, {
            error: new KitError("invalid", `Unknown method: ${String(method)}`),
          }),
        );
      if (calls.size >= INFLIGHT_PER_CONNECTION || inflight >= INFLIGHT_MAX)
        return send(
          line(id, {
            error: new KitError("busy", "Too many calls at once. Try again."),
          }),
        );
      const controller = new AbortController();
      calls.add(controller);
      inflight += 1;
      try {
        if (
          typeof params !== "object" ||
          params === null ||
          Array.isArray(params)
        )
          throw new KitError("invalid", "params must be an object.");
        if (isChatMethod(method)) {
          const result = await answerChats(
            method,
            params as Record<string, unknown>,
            options,
          );
          return send(line(id, { result }));
        }
        const {
          cwd: _cwd,
          roots: _roots,
          ...rest
        } = params as Record<string, unknown>;
        const scope = await scopeOf(params as Record<string, unknown>, options);
        if (!lwk)
          throw new KitError("unavailable", "This Lanework build has no lwk.");
        const answer = await lwk
          .call(
            method,
            {
              ...rest,
              // lwk ranks with git signals only when asked (BE-04); the app
              // has always asked, as the shadow week served it (FE-161).
              ...(method === "find_files" && rest.git === undefined
                ? { git: true }
                : {}),
              cwd: scope.cwd,
              roots: scope.roots,
            },
            controller.signal,
          )
          .catch((error: unknown) => {
            throw lwkError(error);
          });
        send(line(id, answer));
      } catch (error) {
        send(line(id, { error: toKitError(error, controller.signal) }));
      } finally {
        calls.delete(controller);
        inflight -= 1;
      }
    };

    socket.on("data", (chunk: Buffer) => {
      let start = 0;
      for (;;) {
        const end = chunk.indexOf(0x0a, start);
        if (end === -1) break;
        const piece = chunk.subarray(start, end);
        start = end + 1;
        if (size + piece.length > REQUEST_MAX) return tooLarge();
        const raw = Buffer.concat([...buffered, piece]).toString("utf8");
        buffered = [];
        size = 0;
        if (raw.trim()) void handle(raw);
      }
      const rest = chunk.subarray(start);
      if (rest.length === 0) return;
      if (size + rest.length > REQUEST_MAX) return tooLarge();
      buffered.push(rest);
      size += rest.length;
    });
    const tooLarge = () => {
      buffered = [];
      size = 0;
      send(
        line(null, {
          error: new KitError("invalid", "A request is 1 MB at most."),
        }),
      );
      socket.end();
      socket.destroySoon?.();
    };
    // A client that goes away takes its calls with it.
    socket.once("close", () => {
      connections.delete(socket);
      for (const controller of calls) controller.abort();
    });
    socket.on("error", () => socket.destroy());
  });
  server.maxConnections = CONNECTIONS_MAX;
  server.on("error", (error) => console.warn("[kit-socket]", error));

  await listen(server, path);
  const made = await lstat(path);
  if (!made.isSocket()) {
    server.close();
    throw new Error(`${path} is not the socket just made.`);
  }
  await chmod(path, 0o600);

  let closed = false;
  return {
    path,
    close: async () => {
      if (closed) return;
      closed = true;
      for (const socket of connections) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      // Only ours: another instance may have taken the path since.
      const now = await lstat(path).catch(() => null);
      if (now?.isSocket() && now.ino === made.ino)
        await unlink(path).catch(() => {});
    },
  };
}
