import { useCallback, useEffect, useMemo, useState } from "react";
import type { PermissionRequest } from "#/../shared/conversation";
import { useAttention } from "#/stores/assistant";

/** How long the Assistant's question stays docked before it folds, ms. */
export const DOCK_MS = 10 * 60_000;
/** How many new turns it stays docked through before it folds. */
export const DOCK_TURNS = 5;
/** How long a question brought back from the strip is highlighted, ms. */
const FLASH_MS = 1600;

interface Start {
  /** Epoch ms the clock counts from. */
  at: number;
  /** The chat's newest turn then, or null when none had loaded. */
  after: string | null;
  /** Set by `reveal`: `at` is the moment it came back, not `askedAt`. */
  revealed: boolean;
}

/**
 * The Assistant chat's own questions, docked above the prompt until they are
 * left long (FE-244/D11).
 *
 * A question stays docked until answered. After {@link DOCK_MS} from its
 * `askedAt` (else `createdAt`, else when this window first saw it), or
 * {@link DOCK_TURNS} new turns, whichever comes first, it folds into the
 * strip's Questions row. `reveal` brings it back for another round and
 * highlights it. Permissions never fold: the engine waits on them.
 *
 * NOTE: New turns are counted after the turn that was newest when this
 * window first saw the question (or revealed it again), never by the list's
 * length: turns that load late on a remount, or earlier turns brought in by
 * scrolling up, are not new.
 */
export function useAssistantDock({
  enabled,
  project,
  conversation,
  requests,
  turns,
}: {
  /** Only the Assistant's chat folds; any other keeps every request docked. */
  enabled: boolean;
  project: string | null;
  conversation: string;
  /** Every request the engine waits on, oldest first. */
  requests: PermissionRequest[];
  /** The chat's turns, oldest first. */
  turns: readonly { id: string }[];
}) {
  const attention = useAttention(enabled ? project : null);
  const [starts, setStarts] = useState<Record<string, Start>>({});
  const [now, setNow] = useState(() => Date.now());
  const [flash, setFlash] = useState(0);
  const newest = turns.at(-1)?.id ?? null;
  /** Turns after `after`; none while it has not loaded yet. */
  const turnsAfter = (after: string | null): number => {
    if (after === null) return 0;
    const index = turns.findIndex((turn) => turn.id === after);
    return index < 0 ? 0 : turns.length - 1 - index;
  };

  const questions = useMemo(
    () => requests.filter((request) => request.questions !== null),
    [requests],
  );
  const askedAt = useMemo(() => {
    const map = new Map<string, number>();
    for (const item of attention ?? []) {
      const { payload } = item;
      if (
        (payload.kind === "permission" || payload.kind === "session_waiting") &&
        payload.conversation === conversation &&
        payload.requestId
      )
        map.set(payload.requestId, item.askedAt ?? item.createdAt);
    }
    return map;
  }, [attention, conversation]);

  // First sight of a question, once the chat's turns are in: new turns are
  // counted from here.
  const unseen = questions.filter((request) => !(request.id in starts));
  useEffect(() => {
    if (unseen.length === 0 || newest === null) return;
    const at = Date.now();
    setStarts((previous) => {
      const next = { ...previous };
      for (const request of unseen)
        next[request.id] ??= { at, after: newest, revealed: false };
      return next;
    });
  }, [unseen, newest]);

  const startOf = (request: PermissionRequest): Start => {
    const start = starts[request.id] ?? {
      at: now,
      after: null,
      revealed: false,
    };
    const asked = askedAt.get(request.id);
    return start.revealed || asked === undefined
      ? start
      : { ...start, at: asked };
  };
  const foldsAt = (request: PermissionRequest): number => {
    const start = startOf(request);
    return start.at + DOCK_MS;
  };
  const folded = (request: PermissionRequest): boolean => {
    if (!enabled || request.questions === null) return false;
    const start = startOf(request);
    return now >= foldsAt(request) || turnsAfter(start.after) >= DOCK_TURNS;
  };

  // Wake at the next deadline; the clock is read again then.
  const nextDeadline = questions
    .filter((request) => enabled && !folded(request))
    .reduce<number>(
      (soonest, request) => Math.min(soonest, foldsAt(request)),
      Infinity,
    );
  useEffect(() => {
    if (!Number.isFinite(nextDeadline)) return;
    const timer = setTimeout(
      () => setNow(Date.now()),
      Math.max(0, nextDeadline - Date.now()) + 50,
    );
    return () => clearTimeout(timer);
  }, [nextDeadline]);
  // Any change of the chat reads the clock again too.
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new turn is a moment to look at the clock.
  useEffect(() => setNow(Date.now()), [newest, requests.length]);

  useEffect(() => {
    if (flash === 0) return;
    const timer = setTimeout(() => setFlash(0), FLASH_MS);
    return () => clearTimeout(timer);
  }, [flash]);

  const reveal = useCallback(
    (request: string) => {
      const at = Date.now();
      setStarts((previous) => ({
        ...previous,
        [request]: { at, after: newest, revealed: true },
      }));
      setNow(at);
      setFlash((count) => count + 1);
    },
    [newest],
  );

  const docked = requests.filter((request) => !folded(request));
  return {
    /** What the dock draws: permissions always, questions while fresh. */
    docked,
    /** Non-zero while a question just brought back is highlighted. */
    flash,
    reveal,
  };
}
