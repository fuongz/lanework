// Cut a reply quoted into another chat's context (a `<lanework_sessions>`
// note) to about {@link QUOTE_MAX} characters, so one long answer does not
// fill the reader's context. A reply leads with its outcome and ends with
// "What's next", so the reader gets both ends, a "…" between them and a
// pointer to the tool that reads the rest.
//
// NOTE: Pure; imported by main and the CLI bundle, so no Node or Electron.

/** About the most a quoted reply carries. */
export const QUOTE_MAX = 1000;
/** The share of the room the start of a reply gets; the end gets the rest. */
const HEAD_SHARE = 0.35;

/** The tool the pointer names: a session's reply, or a conductor's thread. */
export type QuoteSource = "sessions_read" | "thread_read";

/** True when `text` leaves a ``` fence open. */
function opensFence(text: string): boolean {
  return (text.match(/^[ \t]*```/gm)?.length ?? 0) % 2 === 1;
}

/** True when a sentence or line ends at `at` in `text`. */
function endsAt(text: string, at: number): boolean {
  const char = text[at] ?? "";
  if (char === "\n") return true;
  return /[.!?。！？]/.test(char) && /\s/.test(text[at + 1] ?? " ");
}

/**
 * Where the start of `text` ends, within `room`: the last sentence end or
 * line break, keeping at least half the room; else the last space; else `room`.
 */
function headEnd(text: string, room: number): number {
  const floor = Math.floor(room / 2);
  for (let at = room - 1; at >= floor; at--) {
    if (endsAt(text, at)) return text[at] === "\n" ? at : at + 1;
  }
  const space = text.slice(0, room).search(/\s\S*$/);
  return space >= floor ? space : room;
}

/**
 * Where the end of `text` starts, within the last `room` characters: just
 * past the first sentence end or line break in the first half of that
 * window; else the first space; else the window's start.
 */
function tailStart(text: string, room: number): number {
  const from = text.length - room;
  const ceiling = from + Math.floor(room / 2);
  for (let at = from; at <= ceiling; at++) {
    if (endsAt(text, at)) return at + 1;
  }
  const space = text.slice(from, ceiling).search(/\s/);
  return space >= 0 ? from + space + 1 : from;
}

/**
 * `text` as is when it fits `max`; otherwise about the first 35% and the
 * last 65% of `max`, each cut at a sentence or line boundary, joined by a
 * "…" line and a pointer line. A fence either part leaves open is closed
 * (the start) or reopened (the end).
 */
export function quoteReply(
  text: string,
  source: QuoteSource,
  max: number = QUOTE_MAX,
): string {
  if (text.length <= max) return text;
  const headRoom = Math.floor(max * HEAD_SHARE);
  const head = text.slice(0, headEnd(text, headRoom)).trimEnd();
  const start = tailStart(text, max - headRoom);
  const tail = text.slice(start).trimStart();
  const closeHead = opensFence(head) ? "\n```" : "";
  const openTail = opensFence(text.slice(0, start)) ? "```\n" : "";
  return `${head}${closeHead}\n…\n(cut: read the rest with ${source})\n${openTail}${tail}`;
}
