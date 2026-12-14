import { useEffect, useState } from "react";
import type { StaleVerifyItem } from "#/../shared/projects";
import { useBoard } from "#/stores/board";

/**
 * The open card's ticked verify items whose code changed since the tick
 * (BE-33), keyed by checklist key.
 *
 * Asked when the card opens and again when its revision moves (a new tick),
 * never on a timer: it is a git read in the user's folder. A failed read
 * shows nothing, like the checkpoint beside it.
 */
export function useStaleVerify(
  cardId: string | undefined,
  revision: number | undefined,
): ReadonlyMap<string, StaleVerifyItem> {
  const projectId = useBoard((state) => state.active?.id ?? null);
  const [stale, setStale] = useState<{
    card: string;
    items: StaleVerifyItem[];
  } | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `revision` re-asks after a tick
  useEffect(() => {
    const surface = window.desktop?.projects;
    if (!surface || !projectId || !cardId) return;
    let cancelled = false;
    surface.board
      .staleVerify(projectId, cardId)
      .catch(() => [] as StaleVerifyItem[])
      .then((items) => {
        if (!cancelled) setStale({ card: cardId, items });
      });
    return () => {
      cancelled = true;
    };
  }, [projectId, cardId, revision]);
  const items = stale && stale.card === cardId ? stale.items : [];
  return new Map(items.map((item) => [item.key, item]));
}
