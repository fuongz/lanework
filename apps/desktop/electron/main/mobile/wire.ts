// The engine's conversation shapes as the mobile wire has them (BE-39 slice 3).
//
// Pure: no Electron, no sockets, no clock. `rpc.ts` calls these; tests run
// them on plain objects.
//
// NOTE: Only what the contract names crosses. A tool call is `{tool, summary}`
// and never its input or output; a turn that is not a user or an assistant
// message (a compaction, a handoff marker, a message from a peer session) is
// not sent; an engine's error message and a terminal's id never leave
// (`EngineStateView` has no field for them). Every string goes through
// `redact()` and a length cap before it is sent.
import {
  type EngineStateView,
  type GitAddPreview,
  isPermissionCardView,
  isSessionItem,
  MOBILE_LIMITS,
  mobileShapeProblems,
  type NeedsItem,
  type PermissionCardView,
  type QuestionView,
  type SequencedEvent,
  type SessionItem,
  type TranscriptEvent,
  type TranscriptSnapshot,
  type TurnView,
  transcriptEventShape,
} from "@lanework/contracts";
import type {
  ConversationEvent,
  EngineState,
  Turn,
} from "../../../shared/conversation";
import type { PermissionPreview } from "../../../shared/permission-preview";
import { redact } from "../../hook/redact";
import type {
  RemotePermission,
  RemoteSessionRow,
  RemoteTranscript,
  RemoteWaiting,
} from "../conversation";

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?Z$/;

/** `value` as the contract's ISO instant, or null when it is none. */
export function isoOf(value: string | null | undefined): string | null {
  if (!value) return null;
  if (ISO.test(value)) return value;
  const at = Date.parse(value);
  return Number.isNaN(at) ? null : new Date(at).toISOString();
}

/** `text` cut to `max` characters, never inside a surrogate pair. */
export function cut(text: string, max: number): { text: string; cut: boolean } {
  if (text.length <= max) return { text, cut: false };
  let end = max;
  const last = text.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end -= 1;
  return { text: text.slice(0, end), cut: true };
}

/** One line, redacted and cut: a title, a tool summary, a model name. */
export function lineOf(text: string, max: number): string {
  return cut(redact(text).replace(/\s+/g, " ").trim(), max).text;
}

/** A turn as the phone reads it, or null for one that is not sent. */
export function turnViewOf(turn: Turn): TurnView | null {
  if (turn.role !== "user" && turn.role !== "assistant") return null;
  const id = cut(turn.id ?? "", 200).text;
  if (id.length === 0) return null;
  const at = isoOf(turn.at);
  if (turn.role === "user") {
    const body = cut(redact(turn.text), MOBILE_LIMITS.turnTextChars);
    return {
      id,
      role: "user",
      text: body.text,
      truncated: body.cut,
      tools: [],
      at,
    };
  }
  const texts: string[] = [];
  const tools: TurnView["tools"] = [];
  for (const block of turn.blocks) {
    if (block.type === "text") texts.push(block.text);
    else if (block.type === "tools")
      for (const call of block.calls)
        tools.push({
          tool: lineOf(call.tool, 80) || "tool",
          summary: lineOf(call.summary, 300),
        });
  }
  const body = cut(redact(texts.join("\n\n")), MOBILE_LIMITS.turnTextChars);
  return {
    id,
    role: "assistant",
    text: body.text,
    truncated: body.cut,
    // The newest 100: a row list is capped there.
    tools: tools.slice(-100),
    at,
  };
}

/** What the phone sees of the engine: its state and queue, nothing else. */
export function engineViewOf(engine: EngineState): EngineStateView {
  return {
    state: engine.state,
    queued: "queue" in engine ? (engine.queue?.length ?? 0) : 0,
    paused: "paused" in engine ? engine.paused === true : false,
  };
}

/**
 * One engine event as a transcript event.
 *
 * NOTE: An event the transcript does not carry (a permission asked or
 * answered, a sign-in result, a turn that is not sent) becomes `moved`, so
 * the numbers stay whole and the phone reads again, as it does for any other
 * change it cannot patch. The cards are slice 5's.
 */
export function eventOf(event: ConversationEvent): TranscriptEvent {
  let out: TranscriptEvent;
  switch (event.type) {
    case "turn": {
      const turn = turnViewOf(event.turn);
      out = turn ? { kind: "turn", turn } : { kind: "moved" };
      break;
    }
    case "delta":
      // NOTE: Best effort. A secret split over two deltas is not seen by
      // `redact()`; the `turn` that lands replaces the text by id.
      out = { kind: "delta", text: redact(event.text) };
      break;
    case "state":
      out = { kind: "state", engine: engineViewOf(event.engine) };
      break;
    default:
      out = { kind: "moved" };
  }
  // A drifted shape never goes out: the phone reads again instead.
  return mobileShapeProblems(transcriptEventShape, out).length === 0
    ? out
    : { kind: "moved" };
}

/** Engine events, numbered, as the contract's sequenced events. */
export function sequencedOf(
  events: readonly (ConversationEvent & { seq: number })[],
): SequencedEvent[] {
  return events.map((event) => ({ seq: event.seq, event: eventOf(event) }));
}

/** The size a value takes as a JSON frame body, in bytes. */
export function jsonBytes(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value));
}

/**
 * The newest of `turns` that fit in `maxTurns` and `maxBytes`, oldest first,
 * and how many were left out.
 */
export function newestFit(
  turns: readonly TurnView[],
  maxTurns: number,
  maxBytes: number,
): { turns: TurnView[]; dropped: number } {
  let bytes = 0;
  let from = turns.length;
  while (from > 0 && turns.length - from < maxTurns) {
    const size = jsonBytes(turns[from - 1]) + 1;
    if (bytes + size > maxBytes && from < turns.length) break;
    bytes += size;
    from -= 1;
  }
  return { turns: turns.slice(from), dropped: from };
}

/** Room a response keeps for its envelope and its other fields. */
export const FRAME_MARGIN = 16 * 1024;

/** The snapshot a read answers, the tail of the thread that fits one frame. */
export function snapshotOf(
  read: RemoteTranscript,
  epoch: string,
  frameBytes: number = MOBILE_LIMITS.frameBytes,
  cards: PermissionCardView[] = [],
): TranscriptSnapshot {
  const all = read.turns.flatMap((turn) => turnViewOf(turn) ?? []);
  const shown = cards.slice(0, MOBILE_LIMITS.answers);
  // NOTE: The cards are kept whole and the turns give way: a card is what
  // the user must answer, a turn is read again with `sessions.earlier`.
  const fit = newestFit(
    all,
    MOBILE_LIMITS.snapshotTurns,
    frameBytes - FRAME_MARGIN - jsonBytes(shown),
  );
  const windowStart = read.earlier + fit.dropped;
  return {
    epoch,
    seq: read.seq,
    turns: fit.turns,
    windowStart,
    earlier: windowStart > 0,
    engine: engineViewOf(read.engine),
    cards: shown,
  };
}

/** Older turns for `sessions.earlier`: the newest 50 that fit one frame. */
export function earlierOf(
  turns: readonly Turn[],
  earlier: number,
  frameBytes: number = MOBILE_LIMITS.frameBytes,
): { turns: TurnView[]; earlier: boolean } {
  const all = turns.flatMap((turn) => turnViewOf(turn) ?? []);
  const fit = newestFit(all, 50, frameBytes - FRAME_MARGIN);
  return { turns: fit.turns, earlier: earlier > 0 || fit.dropped > 0 };
}

/** A list row as the wire has it, or null when it does not fit the contract. */
export function sessionItemOf(
  project: string,
  row: RemoteSessionRow,
): SessionItem | null {
  const item: SessionItem = {
    conversation: row.conversation,
    project,
    title: lineOf(row.title, 200),
    agent: lineOf(String(row.agent), 32) || "unknown",
    model: lineOf(row.model, 80),
    status: row.status,
    updatedAt: isoOf(row.updatedAt) ?? new Date(0).toISOString(),
    managed: row.managed,
    waitingCount: row.waitingCount,
  };
  return isSessionItem(item) ? item : null;
}

/** A conversation that waits on the user, as `needs.list` has it. */
export function needsItemOf(waiting: RemoteWaiting): NeedsItem | null {
  const since = isoOf(waiting.since);
  if (!since || waiting.managed) return null;
  return {
    kind: "session_waiting",
    project: waiting.project,
    conversation: waiting.conversation,
    title: lineOf(waiting.title, 200),
    since,
  };
}

/** Characters of a card's headline text: the contract's `previewChars`. */
const PREVIEW_MAX = MOBILE_LIMITS.previewChars;
/** `git add` steps and files a card lists: the contract's caps. */
const GIT_STEPS_MAX = 8;
const GIT_FILES_MAX = 50;

/** Text redacted and cut, newlines kept: a preview, a question. */
function textOf(text: string, max: number): { text: string; cut: boolean } {
  return cut(redact(text), max);
}

/**
 * What the Mac's card says it would run, in one string.
 *
 * NOTE: A Bash card's command is the thing the user approves, so it is the
 * preview; any other tool shows the CLI's own one-line description. The raw
 * input JSON is never used: a summary that is itself JSON is dropped (the
 * Mac draws "Called with no arguments" or the input behind a toggle, and the
 * phone gets neither).
 */
function previewTextOf(request: RemotePermission["request"]): string {
  if (request.tool === "Bash") {
    try {
      const command = (JSON.parse(request.input) as { command?: unknown })
        .command;
      if (typeof command === "string" && command.trim()) return command;
    } catch {
      // Not JSON: the summary below.
    }
  }
  const summary = request.summary ?? "";
  return /^\s*["{[]/.test(summary) ? "" : summary;
}

/** `AskUserQuestion`'s questions as the wire has them; null when none. */
export function questionsOf(
  questions: RemotePermission["request"]["questions"],
): QuestionView[] | null {
  if (!questions) return null;
  return questions.slice(0, MOBILE_LIMITS.answers).map((q) => ({
    question: textOf(q.question, MOBILE_LIMITS.answerChars).text || "Question",
    header: lineOf(q.header, 100),
    options: q.options.slice(0, 20).map((option) => ({
      label: lineOf(option.label, 200),
      description: lineOf(option.description, 500),
    })),
    multiSelect: q.multiSelect === true,
  }));
}

/** A card's `git add` steps in command order, capped; undefined for none. */
export function gitAddOf(
  preview: PermissionPreview | null,
): GitAddPreview[] | undefined {
  if (!preview) return undefined;
  const steps = Object.entries(preview)
    .sort(([a], [b]) => Number(a) - Number(b))
    .slice(0, GIT_STEPS_MAX)
    .map(([, step]) => ({
      all: step.all,
      files: step.files.slice(0, GIT_FILES_MAX).map((file) => ({
        path: textOf(file.path, 500).text,
        state: file.state,
        additions: file.additions,
        deletions: file.deletions,
      })),
      more: step.more + Math.max(0, step.files.length - GIT_FILES_MAX),
    }));
  return steps.length ? steps : undefined;
}

/**
 * A waiting card as the phone sees it, or null when it does not fit the
 * contract (the Mac still shows it).
 *
 * NOTE: A view, never the request. The preview and every question go through
 * `redact()` and a cap, with `truncated` when the preview was cut; no tool
 * input, folder, rule or mode is carried. `project` is the device's wire id
 * for the project, not the engine's key.
 */
export function cardViewOf(
  project: string,
  card: RemotePermission,
  adds: PermissionPreview | null,
): PermissionCardView | null {
  const body = textOf(previewTextOf(card.request), PREVIEW_MAX);
  const gitAdd = gitAddOf(adds);
  const view: PermissionCardView = {
    requestId: card.request.id,
    project,
    conversation: card.conversation,
    tool: lineOf(card.request.tool, 80) || "tool",
    preview: body.text,
    truncated: body.cut,
    ...(gitAdd ? { gitAdd } : {}),
    questions: questionsOf(card.request.questions),
    askedAt: isoOf(card.askedAt) ?? new Date(0).toISOString(),
    managed: card.managed,
  };
  return isPermissionCardView(view) ? view : null;
}

/** A list cursor: the last row's place, opaque to the phone. */
export function encodeCursor(updatedAt: string, id: string): string | null {
  const text = Buffer.from(JSON.stringify([updatedAt, id])).toString(
    "base64url",
  );
  return text.length <= 200 ? text : null;
}

/** The place a cursor names, or null when it is none of ours. */
export function decodeCursor(
  cursor: string,
): { updatedAt: string; id: string } | null {
  try {
    const value: unknown = JSON.parse(
      Buffer.from(cursor, "base64url").toString("utf8"),
    );
    if (
      Array.isArray(value) &&
      value.length === 2 &&
      typeof value[0] === "string" &&
      typeof value[1] === "string"
    )
      return { updatedAt: value[0], id: value[1] };
  } catch {
    // Not ours.
  }
  return null;
}

/**
 * The projects the gateway knows: the wire id a phone names, the name it
 * shows, and the key the chat, the rail and the session list file the
 * project under.
 *
 * NOTE: The key is the page's own (`projectKeyOf`: the id, else the slug),
 * in local and cloud mode alike. Sessions, threads and permission cards are
 * filed under it, so a slug key finds nothing for a project that has an id.
 */
export function gatewayProjectsOf(
  projects: readonly { id: string | null; slug: string; name: string }[],
): { id: string; name: string; key: string }[] {
  return projects.map((project) => {
    const key = project.id ?? project.slug;
    return { id: key, name: project.name, key };
  });
}
