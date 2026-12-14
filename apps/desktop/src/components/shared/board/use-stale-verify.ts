import { useEffect, useState } from "react";
import type { StaleVerifyItem } from "#/../shared/projects";
import { useBoard } from "#/stores/board";

/**
 * The open card's ticked verify items whose code changed since the tick
 * (BE-33), keyed by checklist key.
 *
 * Asked when the card opens, when its revision moves (a new tick) and when
 * the window regains focus, because a commit made in a terminal outside the
 * app moves neither the card nor its revision. One ask per focus, skipped
 * while a read is still in flight, and only while a card is open: it is a git
 * read in the user's folder, so never on a timer. A failed read shows nothing,
 * like the checkpoint beside it.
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
    let inFlight = false;
    const ask = () => {
      if (inFlight) return;
      inFlight = true;
      surface.board
        .staleVerify(projectId, cardId)
        .catch(() => [] as StaleVerifyItem[])
        .then((items) => {
          inFlight = false;
          if (!cancelled) setStale({ card: cardId, items });
        });
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") ask();
    };
    ask();
    window.addEventListener("focus", ask);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      cancelled = true;
      window.removeEventListener("focus", ask);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [projectId, cardId, revision]);
  const items = stale && stale.card === cardId ? stale.items : [];
  return new Map(items.map((item) => [item.key, item]));
}
