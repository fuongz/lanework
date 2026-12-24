// Drawing back to a turn far above (FE-263/V4): a batch of turns at a time, so
// a long chat does not freeze while they are drawn.
import { useCallback, useEffect, useState } from "react";
import type { Turn } from "#/../shared/conversation";

/** Turns drawn per batch: about 100 ms of work at most. */
const BATCH = 100;
/** Turns drawn above the one gone to, so it can be brought to the middle. */
const LEAD = 10;

interface Held {
  readonly id: string;
  /** The first turn drawn. */
  readonly from: string;
  /** The turn being drawn back to; null once it is there. */
  readonly goal: string | null;
}

/**
 * Where the drawn turns start, given that `firstShown` is how far back the
 * folds are open. It is `firstShown` itself unless turns were asked for with
 * `drawBackTo`: then only as far as that turn, the rest staying behind "Load
 * earlier turns".
 */
export function usePacedTurns({
  id,
  turns,
  firstShown,
  beforeBatch,
}: {
  id: string;
  turns: readonly Turn[];
  firstShown: number;
  /** Turns are about to go in above: keep the view where it is. */
  beforeBatch: () => void;
}) {
  const [held, setHeld] = useState<Held | null>(null);
  const mine = held?.id === id ? held : null;
  const heldAt = mine ? turns.findIndex((turn) => turn.id === mine.from) : -1;
  const start = heldAt > firstShown ? heldAt : firstShown;
  const goal = mine?.goal ?? null;

  useEffect(() => {
    if (!goal) return;
    const at = turns.findIndex((turn) => turn.id === goal);
    // Not read from main yet: drawn once it is in.
    if (at < 0) return;
    const target = Math.max(firstShown, at - LEAD);
    if (start <= target) {
      // Every unfolded turn drawn: nothing left to hold back.
      setHeld((now) =>
        start > firstShown && now ? { ...now, goal: null } : null,
      );
      return;
    }
    // The goal comes in with the last batch: one after it would cut short the
    // scroll to it.
    const next = start - BATCH > at ? start - BATCH : target;
    const from = turns[next]?.id;
    if (!from) return;
    let timer = 0;
    // A paint between two batches.
    const frame = requestAnimationFrame(() => {
      timer = window.setTimeout(() => {
        beforeBatch();
        setHeld({ id, from, goal });
      });
    });
    return () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(timer);
    };
  }, [goal, turns, start, firstShown, id, beforeBatch]);

  /** `from` is the first turn drawn now; `turnId` is one before it. */
  const drawBackTo = useCallback(
    (turnId: string, from: string) => {
      setHeld((now) => {
        if (now?.id !== id) return { id, from, goal: turnId };
        return now.goal === turnId ? now : { ...now, goal: turnId };
      });
    },
    [id],
  );

  /** Holds nothing back any more. */
  const release = useCallback(() => setHeld(null), []);

  return { start, drawBackTo, release };
}
