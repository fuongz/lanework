import { create } from "zustand";
import type { ContextUsage } from "../../shared/context-usage";
import { findDesktopSurface } from "../server/desktop";

/**
 * A count of what fills a Claude conversation's window (FE-224), with what
 * the transcript said when it came: the model and the newest turn's tokens.
 */
export interface UsageSnapshot {
  usage: ContextUsage;
  model: string | null;
  tokens: number | null;
}

/** What the transcript says now, read as an answer lands. */
export type UsageNow = () => { model: string | null; tokens: number | null };

/**
 * Each conversation's newest count, by `project\0conversation`.
 *
 * One place for the three that show it, so they never disagree: the
 * composer's ring, its context popover, and the agent view header's ring.
 */
interface ContextUsageState {
  byKey: Record<
    string,
    { snapshot: UsageSnapshot | null; loading: boolean } | undefined
  >;
  /**
   * Read the count again. `live` asks the running CLI (the popover opening,
   * FE-224/D1a); without it, only the count main kept as a turn last ended:
   * a file read, never a process.
   *
   * The newest count wins: one counted earlier never replaces a later one,
   * whichever lands last. A failed read keeps what is held.
   */
  load: (
    project: string,
    conversation: string,
    live: boolean,
    now: UsageNow,
  ) => void;
}

export const contextUsageKey = (project: string, conversation: string) =>
  `${project}\0${conversation}`;

/** The newest live read per conversation, so only it clears `loading`. */
const asking = new Map<string, number>();

export const useContextUsageStore = create<ContextUsageState>()((set, get) => ({
  byKey: {},

  load: (project, conversation, live, now) => {
    const surface = findDesktopSurface("conversation");
    if (!surface) return;
    const key = contextUsageKey(project, conversation);
    const id = live ? (asking.get(key) ?? 0) + 1 : 0;
    if (live) {
      asking.set(key, id);
      set((state) => ({
        byKey: {
          ...state.byKey,
          [key]: {
            snapshot: state.byKey[key]?.snapshot ?? null,
            loading: true,
          },
        },
      }));
    }
    surface
      .contextUsage(project, conversation, live)
      .catch(() => null)
      .then((usage) => {
        const held = get().byKey[key];
        // NOTE: A kept count must be strictly newer: main keeps each live
        // answer with the same `at`, and that copy must not turn the live
        // one into "not running".
        const heldAt = held?.snapshot?.usage.at ?? null;
        const newer =
          usage !== null &&
          (heldAt === null ||
            usage.at > heldAt ||
            (usage.live && usage.at >= heldAt));
        const done = live && asking.get(key) === id;
        if (!newer && !done) return;
        set((state) => {
          const was = state.byKey[key];
          return {
            byKey: {
              ...state.byKey,
              [key]: {
                snapshot:
                  newer && usage
                    ? { usage, ...now() }
                    : (was?.snapshot ?? null),
                loading: done ? false : (was?.loading ?? false),
              },
            },
          };
        });
      });
  },
}));
