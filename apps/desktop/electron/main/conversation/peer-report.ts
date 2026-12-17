// The report metadata of a conductor's message to the Assistant (FE-244).
//
// Set by main when it builds a peer turn, so the chat folds the report to
// one line without reading its text.
import type { PeerReport } from "../../../shared/conversation";
import { splitSummary } from "../../../shared/conversation";

/** The most characters a summary taken from the first line holds. */
export const REPORT_SUMMARY_MAX = 80;

/**
 * The line a report folds to: the sender's `summary` (Lanework's own
 * channel puts it ahead of the text), else the first line of the message
 * cut to {@link REPORT_SUMMARY_MAX} characters.
 *
 * NOTE: Claude's own `SendMessage` never sends its `summary` to the
 * receiver, so a message that came that way has only its first line.
 */
export function reportSummary(text: string): string {
  const split = splitSummary(text);
  if (split) return split.summary;
  const line =
    text
      .split("\n")
      .map((row) => row.replace(/\s+/g, " ").trim())
      .find(Boolean) ?? "";
  return line.length > REPORT_SUMMARY_MAX
    ? `${line.slice(0, REPORT_SUMMARY_MAX - 1)}…`
    : line;
}

/** A conductor's report as {@link PeerReport}. */
export function reportOf(
  conductor: string,
  card: string | null,
  text: string,
): PeerReport {
  return { conductor, card, summary: reportSummary(text) };
}
