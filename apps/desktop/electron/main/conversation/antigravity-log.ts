// Lanework's own record of an Antigravity conversation (BE-25/D20).
//
// agy keeps its history in a SQLite database of undocumented protobuf, which
// Lanework does not read. So the engine writes what the chat drew, one JSON
// line per turn, to `<app home>/antigravity/conversations/<id>.jsonl`: a
// header naming the folder, then each user turn as it is sent and each
// assistant turn as it ends. A turn written again (its id the same) replaces
// the earlier one. agy itself resumes from its own history
// (`session/resume`); this log is only what the chat shows.
//
// Nothing imports Electron.
import {
  appendFile,
  type FileHandle,
  mkdir,
  open,
  readFile,
  stat,
} from "node:fs/promises";
import { join } from "node:path";
import type { Conversation, Turn } from "../../../shared/conversation";
import { isAgentSessionId } from "../../../shared/terminal";
import { antigravityHomeDir } from "../antigravity/paths";

/** The most of one log read, in bytes: a longer one is read from its end. */
const READ_MAX = 32 * 1024 * 1024;
/** The most turns one read answers; the oldest are dropped first. */
const TURNS_MAX = 2_000;
/** The most of a log's first line read to find its folder, in bytes. */
const HEADER_MAX = 16 * 1024;

/** Where the logs are; `home` is a test seam. */
export function antigravityLogDir(home?: string): string {
  return join(antigravityHomeDir(home), "conversations");
}

/**
 * Conversation `id`'s log.
 *
 * @throws When `id` is not a UUID agy named: no path is built from
 *   anything else.
 */
export function antigravityLogPath(id: string, home?: string): string {
  if (!isAgentSessionId(id))
    throw new Error("A valid conversation is required");
  return join(antigravityLogDir(home), `${id}.jsonl`);
}

interface Header {
  v: 1;
  folder: string;
  project: string;
  at: string;
}

/**
 * Start conversation `id`'s log with its folder, unless it has one.
 * Called once agy names a new conversation.
 */
export async function openAntigravityLog(
  id: string,
  folder: string,
  project: string,
  home?: string,
): Promise<void> {
  const path = antigravityLogPath(id, home);
  if (await stat(path).catch(() => null)) return;
  await mkdir(antigravityLogDir(home), { recursive: true, mode: 0o700 });
  const header: Header = {
    v: 1,
    folder,
    project,
    at: new Date().toISOString(),
  };
  await appendFile(path, `${JSON.stringify(header)}\n`, { mode: 0o600 });
}

/**
 * Append `turn` to conversation `id`'s log. Best effort: a turn the disk
 * refused is still on the page, and the next write tries again.
 */
export async function appendAntigravityTurn(
  id: string,
  turn: Turn,
  home?: string,
): Promise<void> {
  const path = antigravityLogPath(id, home);
  await appendFile(path, `${JSON.stringify({ turn })}\n`, { mode: 0o600 });
}

interface Read {
  header: Header;
  turns: Turn[];
  truncated: boolean;
}

const isTurn = (value: unknown): value is Turn =>
  !!value &&
  typeof value === "object" &&
  typeof (value as { id?: unknown }).id === "string" &&
  ((value as { role?: unknown }).role === "user" ||
    (value as { role?: unknown }).role === "assistant");

/** Read conversation `id`'s log; null when there is none. */
async function readLog(id: string, home?: string): Promise<Read | null> {
  const path = antigravityLogPath(id, home);
  const info = await stat(path).catch(() => null);
  if (!info?.isFile()) return null;
  const raw = await readFile(path, "utf8").catch(() => null);
  if (raw === null) return null;
  const lines = raw.split("\n");
  let header: Header | null = null;
  try {
    const first = JSON.parse(lines[0] ?? "") as Partial<Header>;
    if (first.v === 1 && typeof first.folder === "string")
      header = {
        v: 1,
        folder: first.folder,
        project: typeof first.project === "string" ? first.project : "",
        at: typeof first.at === "string" ? first.at : "",
      };
  } catch {
    header = null;
  }
  if (!header) return null;
  // A log past the cap is read from its end: its oldest turns are dropped.
  let body = lines.slice(1);
  let truncated = false;
  if (raw.length > READ_MAX) {
    let size = 0;
    let from = body.length;
    while (from > 0 && size < READ_MAX) size += (body[--from] ?? "").length + 1;
    body = body.slice(from);
    truncated = true;
  }
  const byId = new Map<string, Turn>();
  for (const line of body) {
    if (!line.trim()) continue;
    try {
      const turn = (JSON.parse(line) as { turn?: unknown }).turn;
      if (!isTurn(turn)) continue;
      // Written again: the newer one, in the first one's place.
      byId.set(turn.id, turn);
    } catch {
      // A torn line (the app quit mid-write) is skipped.
    }
  }
  let turns = [...byId.values()];
  if (turns.length > TURNS_MAX) {
    turns = turns.slice(-TURNS_MAX);
    truncated = true;
  }
  return { header, turns, truncated };
}

/** Whether `id` is an Antigravity conversation Lanework ran in `folder`. */
export async function isAntigravityConversation(
  folder: string,
  id: string,
  home?: string,
): Promise<boolean> {
  if (!isAgentSessionId(id)) return false;
  const path = antigravityLogPath(id, home);
  let file: FileHandle | null = null;
  try {
    file = await open(path, "r");
    const buffer = Buffer.alloc(HEADER_MAX);
    const { bytesRead } = await file.read(buffer, 0, HEADER_MAX, 0);
    const head = buffer.subarray(0, bytesRead).toString("utf8").split("\n")[0];
    return (JSON.parse(head ?? "") as Partial<Header>).folder === folder;
  } catch {
    return false;
  } finally {
    await file?.close().catch(() => {});
  }
}

/**
 * Conversation `id` of `folder` as the chat reads it.
 *
 * @throws When there is no log, or it is another folder's.
 */
export async function readAntigravityConversation(
  folder: string,
  id: string,
  home?: string,
): Promise<Conversation> {
  const read = await readLog(id, home);
  if (!read || read.header.folder !== folder)
    throw new Error("That conversation has no transcript.");
  // A turn the app quit in the middle of is no longer running.
  const turns = read.turns.map((turn) =>
    turn.role === "assistant" && turn.open
      ? { ...turn, open: false, endedAt: turn.endedAt ?? turn.at }
      : turn,
  );
  return {
    id,
    agent: "antigravity",
    cwd: folder,
    branch: null,
    turns,
    working: false,
    card: null,
    settings: null,
    truncated: read.truncated,
  };
}
