// Who hears that the rollup took in new data. A leaf: `usage-history.ts`
// imports it without pulling the scanners in.
import type { ReportsChange } from "../../../../shared/reports";

const listeners = new Set<(change: ReportsChange) => void>();

/** Called after a scan or a quota snapshot changed rows; returns the unsubscribe. */
export function onReportsChanged(
  listener: (change: ReportsChange) => void,
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Tell every listener; one that throws never stops the rest. */
export function emitReportsChanged(change: ReportsChange): void {
  for (const listener of [...listeners]) {
    try {
      listener(change);
    } catch (error) {
      console.error("A reports listener failed", error);
    }
  }
}
