// Context compaction (FE-117): the checkpoint hook also runs on Claude Code's
// `PreCompact` and on `SessionStart` with source `compact`.
//
// - PreCompact: the hook writes a full checkpoint, marked pre-compact, with no
//   model call, exactly as on Stop but never thinned. It also prints ONE
//   fixed text (`PRECOMPACT_INSTRUCTION`, BE-65), for every Claude session
//   with the hook, card or not: Claude Code appends a PreCompact hook's stdout
//   to the compaction instructions. This replaces FE-117's rule that PreCompact
//   prints nothing. BE-65/D4: take it out again if 10+ compactions show no
//   improvement.
// - SessionStart (compact): the hook prints ONE reminder to the model to call
//   the lanework `checkpoint` tool with `next_step`, which only the model can
//   state. Only when the session is bound to a card, and only once per
//   compaction.
//
// NOTE: "Once per compaction" is this marker file. PreCompact writes it
// (synchronously, in the hook proper, so it exists before compaction starts);
// the worker adds the card it resolved; SessionStart takes it with an atomic
// rename, so of two SessionStart runs at most one finds it, and a
// SessionStart with no PreCompact before it finds nothing and says nothing.
//
// ⚠️ The reminder is a STATIC template, only the task id and the board vary,
// and each is checked against a strict pattern first. Compaction rebuilds the
// agent's context anyway, so one line there does not break a cached prefix
// mid-session (INF-07); anything printed on Stop would, and nothing is. The
// PreCompact text is a constant with no variable in it, byte for byte the
// same in every session.
import { createHash } from "node:crypto";
import {
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

/** How long after PreCompact its SessionStart may still remind. */
export const COMPACT_WINDOW_MS = 15 * 60 * 1000;

/**
 * What PreCompact left for its SessionStart.
 *
 * `taskId` is unset until the worker resolved the session's card, and null
 * when it resolved that there is none.
 */
export type CompactionMarker = {
  at: number;
  taskId?: string | null;
  /** The board the worker resolved, if it had one at hand (BE-65). */
  board?: { id: string; name?: string } | null;
};

/**
 * A task id the reminder may name: `FE-117`, `BE-17`, `INF-01`.
 *
 * Anything else (a card argument the model spelled oddly, or text that is
 * not an id at all) is never printed into the model's context.
 */
const REMINDABLE_ID = /^[A-Z][A-Z0-9]{0,9}-\d{1,6}$/;

export function isRemindableTaskId(taskId: string): boolean {
  return REMINDABLE_ID.test(taskId);
}

/** A board id the reminder may name (a uuid or a short slug). */
const REMINDABLE_BOARD_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** A board name the reminder may print: plain characters only, clipped. */
const REMINDABLE_BOARD_NAME = /^[\p{L}\p{N} ._/-]{1,60}$/u;

/** The board as the reminder may name it, or null when it is not safe to. */
export function remindableBoard(
  board: { id: string; name?: string } | null | undefined,
): { id: string; name?: string } | null {
  if (!board || !REMINDABLE_BOARD_ID.test(board.id)) return null;
  const name = board.name?.trim();
  return name && REMINDABLE_BOARD_NAME.test(name)
    ? { id: board.id, name }
    : { id: board.id };
}

/**
 * What PreCompact prints (BE-65): added to the compaction instructions.
 *
 * ⚠️ A constant. No id, no variable, no date: the same bytes in every
 * session, so nothing about it can move a cached prefix.
 */
export const PRECOMPACT_INSTRUCTION =
  'When you write the summary, keep: the user\'s exact words and titles as they typed them; every standing "do not" rule; every open question; and the last tool result, saying whether it finished. Mark each check result (a build, typecheck, lint or test run) as "before compaction", so it is not taken as current.';

/**
 * The reminder SessionStart (compact) gives the model. Static but the id and
 * the board, both checked first.
 */
export function compactReminder(
  taskId: string,
  board?: { id: string; name?: string } | null,
): string {
  const on = remindableBoard(board);
  const boardText = on
    ? ` on board ${on.name ? `${on.name} (${on.id})` : on.id}`
    : "";
  return `Lanework: the context was just compacted while you were working ${taskId}${boardText}. Before continuing, call the lanework \`checkpoint\` tool for card ${taskId} with \`next_step\` (and a \`summary\` of where the work stands). Re-run a check before you report its result: any result from before the compaction may be out of date.`;
}

/** The SessionStart hook output that adds `context` for the model. */
export function sessionStartOutput(context: string): string {
  return JSON.stringify({
    hookSpecificOutput: {
      hookEventName: "SessionStart",
      additionalContext: context,
    },
  });
}

export function markerFile(stateDir: string, sessionId: string): string {
  const id = createHash("sha256").update(sessionId).digest("hex");
  return join(stateDir, `compact-${id}.json`);
}

function writeMarker(file: string, marker: CompactionMarker): void {
  writeFileSync(file, JSON.stringify(marker), { mode: 0o600 });
}

/** PreCompact: a compaction is starting. Overwrites an older marker. */
export function markCompaction(stateDir: string, sessionId: string): void {
  mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  writeMarker(markerFile(stateDir, sessionId), { at: Date.now() });
}

/**
 * The worker: record which card the session is bound to, or that it has none.
 *
 * Only while the marker is still there: one SessionStart already took must
 * not come back for the next.
 */
export function noteCompactionCard(
  stateDir: string,
  sessionId: string,
  taskId: string | null,
): void {
  const file = markerFile(stateDir, sessionId);
  let marker: CompactionMarker;
  try {
    marker = JSON.parse(readFileSync(file, "utf8")) as CompactionMarker;
  } catch {
    return;
  }
  writeMarker(file, { ...marker, taskId });
}

/** The worker: record the board the checkpoint went to (BE-65). */
export function noteCompactionBoard(
  stateDir: string,
  sessionId: string,
  board: { id: string; name?: string },
): void {
  const file = markerFile(stateDir, sessionId);
  let marker: CompactionMarker;
  try {
    marker = JSON.parse(readFileSync(file, "utf8")) as CompactionMarker;
  } catch {
    return;
  }
  writeMarker(file, { ...marker, board });
}

/**
 * SessionStart (compact): take the marker, so no later run finds it.
 *
 * @returns Null when there is none, it is stale, or another run took it.
 */
export function takeCompactionMarker(
  stateDir: string,
  sessionId: string,
): CompactionMarker | null {
  const file = markerFile(stateDir, sessionId);
  const taken = `${file}.${process.pid}.taken`;
  try {
    renameSync(file, taken);
  } catch {
    return null;
  }
  try {
    const marker = JSON.parse(readFileSync(taken, "utf8")) as CompactionMarker;
    if (typeof marker.at !== "number") return null;
    if (Date.now() - marker.at > COMPACT_WINDOW_MS) return null;
    return marker;
  } catch {
    return null;
  } finally {
    rmSync(taken, { force: true });
  }
}
