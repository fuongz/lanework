// Which row of the Assistant chat's "Waiting on you" strip an attention item
// counts in (FE-244).
//
// | Item                                                  | Group      |
// | ----------------------------------------------------- | ---------- |
// | session_waiting (a question card, or a session)       | question   |
// | proposal (a plan to approve)                          | question   |
// | permission (any tool; commit, push and release too)   | permission |
// | chain_wait (paid step, check, more rounds, paid start)| permission |
// | pull_request                                          | none       |
// | notification (an Inbox entry)                         | none       |
//
// A chain wait is an Allow like a tool's, so it sits with permissions. A pull
// request or an Inbox entry is news to look at, not a call to make: the strip
// leaves it out.
import type { AttentionGroup, AttentionItem } from "../../../shared/assistant";

/** The strip row `item` counts in; undefined for none. */
function groupOf(item: AttentionItem): AttentionGroup | undefined {
  switch (item.payload.kind) {
    case "session_waiting":
    case "proposal":
      return "question";
    case "permission":
    case "chain_wait":
      return "permission";
    case "pull_request":
    case "notification":
      return undefined;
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
