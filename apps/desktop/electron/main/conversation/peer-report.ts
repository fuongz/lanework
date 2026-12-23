// The report metadata of a conductor's message to the Assistant (FE-244).
//
// Set by main when it builds a peer turn, so the chat folds the report to
// one line without reading its text.
import type { PeerReport } from "../../../shared/conversation";
import { peerSummary } from "../../../shared/conversation";

/** A conductor's report as {@link PeerReport}. */
export function reportOf(
  conductor: string,
  card: string | null,
  text: string,
): PeerReport {
  return { conductor, card, summary: peerSummary(text) };
}
