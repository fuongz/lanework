import { useMemo } from "react";
import type { AttentionItem } from "#/../shared/assistant";
import { useBoard } from "#/stores/board";
import type { PromptAsk } from "./assistant-panels.attention";

/**
 * The cards waiting in the review lane as strip items (FE-244): main never
 * lists them, since board cards are read by the renderer alone. They count
 * under the strip's ship row, as a card waiting for its move to done.
 */
export function useReviewCards(project: string, slug: string): PromptAsk[] {
  const view = useBoard((state) => state.view);
  const active = useBoard((state) => state.active);
  return useMemo(() => {
    if (!view || !(view.projectId === project || active?.slug === slug))
      return [];
    const lanes = new Map(
      view.columns
        .filter((column) => column.role === "review")
        .map((column) => [column.key, column.name]),
    );
    return view.cards
      .filter((card) => lanes.has(card.columnKey))
      .map((card): PromptAsk => {
        const ref = card.taskId ?? card.id;
        const item: AttentionItem = {
          id: `card:${card.id}`,
          kind: "card_review",
          project,
          source: { conversation: null, session: null },
          title: card.title,
          createdAt: Date.parse(card.updatedAt ?? view.fetchedAt) || Date.now(),
          payload: {
            kind: "card_review",
            boardId: view.projectId,
            card: ref,
            lane: lanes.get(card.columnKey) ?? "review",
          },
          group: "ship",
        };
        return item as PromptAsk;
      });
  }, [view, active, project, slug]);
}
