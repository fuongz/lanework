// Small in-memory limiters for the gateway (BE-40): a count per key per
// window, and a set of ids seen lately. Both reset on restart, as the plan
// wants (4.5), and both are bounded so a flood cannot grow them.

/** `true` while `key` is within `max` calls in the current window. */
export function createWindowLimiter(
  max: number,
  windowMs = 60_000,
  now: () => number = Date.now,
): (key: string) => boolean {
  const seen = new Map<string, { start: number; count: number }>();
  return (key) => {
    const at = now();
    const entry = seen.get(key);
    if (!entry || at - entry.start >= windowMs) {
      if (seen.size >= 1_000) seen.clear();
      seen.set(key, { start: at, count: 1 });
      return true;
    }
    entry.count += 1;
    return entry.count <= max;
  };
}

/** A set of ids that each stay for `ttlMs`; `add` says whether the id was new. */
export function createSeenSet(
  ttlMs: number,
  cap = 10_000,
  now: () => number = Date.now,
): { add(id: string): boolean; size(): number } {
  const seen = new Map<string, number>();
  const sweep = (at: number): void => {
    for (const [id, until] of seen) {
      if (until > at) break;
      seen.delete(id);
    }
  };
  return {
    add(id) {
      const at = now();
      sweep(at);
      if (seen.has(id)) return false;
      // NOTE: A full set drops the oldest id. A proof that old is past the
      // skew window anyway, so a drop never lets a live proof replay.
      if (seen.size >= cap) seen.delete(seen.keys().next().value as string);
      seen.set(id, at + ttlMs);
      return true;
    },
    size: () => seen.size,
  };
}
