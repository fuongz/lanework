// Text one screen hands to a conductor's composer on another (FE-215): the
// Files editor's "Ask Assistant" leaves the selection here, opens the
// Assistant, and its composer takes it once it is on screen.
import { type RefObject, useEffect } from "react";
import { create } from "zustand";

/** For the project's Assistant, whichever conductor id it has. */
export const ASSISTANT_HANDOFF = "@assistant";

interface Handoff {
  /** The conductor whose composer takes it, or `ASSISTANT_HANDOFF`. */
  lead: string;
  text: string;
}

interface HandoffState {
  pending: Handoff | null;
  hand: (lead: string, text: string) => void;
  /** The text waiting for `lead`, now taken; null when none is. */
  take: (lead: string) => string | null;
}

export const useComposerHandoff = create<HandoffState>((set, get) => ({
  pending: null,
  hand: (lead, text) => set({ pending: { lead, text } }),
  take: (lead) => {
    const pending = get().pending;
    if (!pending || pending.lead !== lead) return null;
    set({ pending: null });
    return pending.text;
  },
}));

/**
 * Puts what was handed to `lead` into its composer, once the composer is on
 * screen (a conversation still being read has none yet).
 */
export function useHandoffInto(
  lead: string | null | undefined,
  composer: RefObject<{ insert: (text: string) => void } | null>,
) {
  const waiting = useComposerHandoff(
    (state) => lead != null && state.pending?.lead === lead,
  );
  useEffect(() => {
    if (!waiting || !lead) return;
    let frame = 0;
    let tries = 0;
    const land = () => {
      const target = composer.current;
      if (!target) {
        if (++tries < 120) frame = requestAnimationFrame(land);
        return;
      }
      const text = useComposerHandoff.getState().take(lead);
      if (text) target.insert(text);
    };
    land();
    return () => cancelAnimationFrame(frame);
  }, [waiting, lead, composer]);
}
