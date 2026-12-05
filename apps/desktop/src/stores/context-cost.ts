import { create } from "zustand";

// What a long conductor conversation costs (FE-178): every reply re-reads
// the whole context, and after the cache expires (a long pause, a model
// switch) the next reply writes all of it again.

/**
 * From this many context tokens on, the Assistant's chat says what it costs.
 * A conductor's says it from {@link HANDOFF_NUDGE_THRESHOLD} (FE-227): it
 * compacts at about 167k, so a 200k notice would never show.
 */
export const CONTEXT_COST_THRESHOLD = 200_000;
/**
 * From this many context tokens on, a conductor's context popover nudges it to
 * hand work off (PD-12): below the 200k window its process compacts at.
 */
export const HANDOFF_NUDGE_THRESHOLD = 150_000;
/** A dismissed notice comes back once the context grew this much more. */
export const CONTEXT_COST_STEP = 100_000;
/** Above this many context tokens, switching a conductor's model asks first. */
export const MODEL_SWITCH_THRESHOLD = 100_000;
/** What a fresh conductor conversation starts near, when nothing says. */
export const FRESH_CONTEXT_GUESS = 30_000;

interface ContextCostState {
  /** Per conversation: its context's size when its notice was dismissed. */
  dismissed: Record<string, number>;
  dismiss: (conversation: string, tokens: number) => void;
  /** Conversations whose wrap-up the rail asked for, until their page takes it. */
  wrapAsked: Record<string, true>;
  askWrap: (conversation: string) => void;
  /** Takes the rail's ask for `conversation`: true when there was one. */
  takeWrap: (conversation: string) => boolean;
}

export const useContextCost = create<ContextCostState>((set, get) => ({
  dismissed: {},
  dismiss: (conversation, tokens) =>
    set((state) => ({
      dismissed: { ...state.dismissed, [conversation]: tokens },
    })),
  wrapAsked: {},
  askWrap: (conversation) =>
    set((state) => ({
      wrapAsked: { ...state.wrapAsked, [conversation]: true },
    })),
  takeWrap: (conversation) => {
    if (!get().wrapAsked[conversation]) return false;
    set((state) => {
      const { [conversation]: _taken, ...rest } = state.wrapAsked;
      return { wrapAsked: rest };
    });
    return true;
  },
}));

/**
 * The context size a chat's cost notice starts at (FE-227): a conductor's at
 * {@link HANDOFF_NUDGE_THRESHOLD}, the Assistant's (and any other) at
 * {@link CONTEXT_COST_THRESHOLD}.
 */
export function costNoticeThreshold(lead: { assistant?: boolean }): number {
  return lead.assistant ? CONTEXT_COST_THRESHOLD : HANDOFF_NUDGE_THRESHOLD;
}

/**
 * Whether the notice shows at `tokens`, given when it was last dismissed,
 * from `threshold` on.
 */
export function costNoticeDue(
  tokens: number,
  dismissedAt: number | undefined,
  threshold: number = CONTEXT_COST_THRESHOLD,
): boolean {
  if (tokens < threshold) return false;
  return dismissedAt === undefined || tokens >= dismissedAt + CONTEXT_COST_STEP;
}
