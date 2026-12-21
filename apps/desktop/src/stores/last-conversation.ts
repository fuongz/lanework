import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

interface LastConversationState {
  /** Most recently viewed conversation id, by project slug. */
  bySlug: Record<string, string>;
  remember: (slug: string, id: string) => void;
  forget: (slug: string, id: string) => void;
}

function readBySlug(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object") return {};
  const out: Record<string, string> = {};
  for (const [slug, id] of Object.entries(value)) {
    if (typeof id === "string" && id.length > 0) out[slug] = id;
  }
  return out;
}

/**
 * Remembers the last conversation shown in each project so launching the app
 * or returning to a project reopens it (FE-252/D1).
 */
export const useLastConversation = create<LastConversationState>()(
  persist(
    (set, get) => ({
      bySlug: {},
      remember: (slug, id) => {
        if (!slug || !id || get().bySlug[slug] === id) return;
        set({ bySlug: { ...get().bySlug, [slug]: id } });
      },
      forget: (slug, id) => {
        if (get().bySlug[slug] !== id) return;
        const rest = { ...get().bySlug };
        delete rest[slug];
        set({ bySlug: rest });
      },
    }),
    {
      name: "lanework-last-conversation",
      version: 1,
      storage: createJSONStorage(() => localStorage),
      partialize: ({ bySlug }) => ({ bySlug }),
      merge: (persisted, current) => ({
        ...current,
        bySlug: readBySlug((persisted as { bySlug?: unknown } | null)?.bySlug),
      }),
    },
  ),
);
