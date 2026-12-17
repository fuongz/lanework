// Which row of the Assistant chat's "Waiting on you" strip an attention item
// counts in (FE-244).
//
// | Item                                                  | Group      |
// | ----------------------------------------------------- | ---------- |
// | session_waiting (a question card, or a session)       | question   |
// | proposal (a plan to approve)                          | question   |
// | permission whose action is commit, push or release    | ship       |
// | card_review in the review lane                        | ship       |
// | permission, any other tool                            | permission |
// | chain_wait (paid step, check, more rounds, paid start)| permission |
// | card_review in any other lane                         | review     |
// | pull_request                                          | review     |
// | notification (an Inbox entry)                         | review     |
//
// A chain wait is an Allow like a tool's, so it sits with permissions. An
// Inbox entry is news to look at, not a call to make: it sits with reviews.
import type { AttentionGroup, AttentionItem } from "../../../shared/assistant";

/** The policy rows whose prompts are the user's ship decisions. */
const SHIP_ACTIONS = new Set(["commit", "push", "release"]);
/** The lane whose cards wait for the user's move to done. */
const REVIEW_LANE = "review";

/** The strip row `item` counts in. */
export function groupOf(item: AttentionItem): AttentionGroup {
  const payload = item.payload;
  switch (payload.kind) {
    case "session_waiting":
    case "proposal":
      return "question";
    case "permission":
      return payload.action && SHIP_ACTIONS.has(payload.action)
        ? "ship"
        : "permission";
    case "chain_wait":
      return "permission";
    case "card_review":
      return payload.lane === REVIEW_LANE ? "ship" : "review";
    case "pull_request":
    case "notification":
      return "review";
  }
}

/** `item` with its group, and `askedAt` (else its `createdAt`) set. */
export function withGroup(item: AttentionItem): AttentionItem {
  return {
    ...item,
    group: groupOf(item),
    askedAt: item.askedAt ?? item.createdAt,
  };
}
