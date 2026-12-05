import { useCallback, useEffect, useRef } from "react";
import type { AgentFacts } from "#/../shared/terminal";
import {
  contextUsageKey,
  type UsageSnapshot,
  useContextUsageStore,
} from "#/stores/context-usage";

/**
 * A Claude conversation's count of what fills its window (FE-224), from the
 * one store the composer's ring, its popover and the header's ring share.
 *
 * As the conversation opens, and each time a turn's tokens arrive, the count
 * main kept as a turn last ended is read: a file read, never a process.
 * `ask` asks the running CLI itself: only when the popover opens (D1a).
 * A count for another model is not held: its window is that model's.
 */
export function useContextUsage(
  project: string | null | undefined,
  conversation: string | null | undefined,
  facts: AgentFacts | null | undefined,
): { snapshot: UsageSnapshot | null; loading: boolean; ask: () => void } {
  const ready =
    facts?.agent === "claude" && project && conversation
      ? { project, conversation }
      : null;
  const key = ready ? contextUsageKey(ready.project, ready.conversation) : null;
  const entry = useContextUsageStore((state) =>
    key ? state.byKey[key] : undefined,
  );
  const load = useContextUsageStore((state) => state.load);
  // What the transcript says now, read when an answer lands.
  const now = useRef({
    model: null as string | null,
    tokens: null as number | null,
  });
  now.current = {
    model: facts?.model ?? null,
    tokens: facts?.context?.tokens ?? null,
  };
  const read = useCallback(() => now.current, []);
  const tokens = facts?.context?.tokens ?? null;
  const openProject = ready?.project ?? null;
  const openConversation = ready?.conversation ?? null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `tokens` is the cue: a turn ended, so main may keep a newer count.
  useEffect(() => {
    if (openProject && openConversation)
      load(openProject, openConversation, false, read);
  }, [load, read, openProject, openConversation, tokens]);
  const ask = useCallback(() => {
    if (openProject && openConversation)
      load(openProject, openConversation, true, read);
  }, [load, read, openProject, openConversation]);
  const snapshot = entry?.snapshot ?? null;
  return {
    snapshot:
      snapshot && snapshot.model === (facts?.model ?? null) ? snapshot : null,
    loading: entry?.loading ?? false,
    ask,
  };
}
