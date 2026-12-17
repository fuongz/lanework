import {
  BubbleChatIcon,
  CheckListIcon,
  GitCommitIcon,
  Shield01Icon,
} from "@hugeicons/core-free-icons";
import type { IconSvgElement } from "@hugeicons/react";
import type { AttentionGroup, AttentionItem } from "#/../shared/assistant";

/** The strip's rows: what each calls itself and the mark it carries. */
export const GROUP_LOOK: Record<
  AttentionGroup,
  { label: string; icon: IconSvgElement }
> = {
  question: { label: "Questions", icon: BubbleChatIcon },
  permission: { label: "Permissions", icon: Shield01Icon },
  review: { label: "Card reviews", icon: CheckListIcon },
  ship: { label: "Commit, push, release, Done", icon: GitCommitIcon },
};

const SHIP_ACTIONS = ["commit", "push", "release"];

/**
 * The row an item counts in: main's `group`, else read from its kind (an
 * older main sets none).
 */
export function groupOf(item: AttentionItem): AttentionGroup {
  if (item.group) return item.group;
  const { payload } = item;
  switch (payload.kind) {
    case "session_waiting":
    case "proposal":
      return "question";
    case "chain_wait":
      return "permission";
    case "permission":
      return payload.action && SHIP_ACTIONS.includes(payload.action)
        ? "ship"
        : "permission";
    case "card_review":
      return payload.lane === "review" ? "ship" : "review";
    default:
      return "review";
  }
}

/** The engine request an item answers, when it answers one. */
export function requestOf(item: AttentionItem): string | null {
  const { payload } = item;
  return payload.kind === "permission" || payload.kind === "session_waiting"
    ? (payload.requestId ?? null)
    : null;
}
