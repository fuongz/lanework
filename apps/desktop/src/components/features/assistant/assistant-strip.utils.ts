import { BubbleChatIcon, Shield01Icon } from "@hugeicons/core-free-icons";
import type { IconSvgElement } from "@hugeicons/react";
import type { AttentionGroup, AttentionItem } from "#/../shared/assistant";

/** The strip's rows: what each calls itself and the mark it carries. */
export const GROUP_LOOK: Record<
  AttentionGroup,
  { label: string; icon: IconSvgElement }
> = {
  question: { label: "Questions", icon: BubbleChatIcon },
  permission: { label: "Permissions", icon: Shield01Icon },
};

/** The engine request an item answers, when it answers one. */
export function requestOf(item: AttentionItem): string | null {
  const { payload } = item;
  return payload.kind === "permission" || payload.kind === "session_waiting"
    ? (payload.requestId ?? null)
    : null;
}
