import { useNavigate } from "@tanstack/react-router";
import { useCallback } from "react";
import { create } from "zustand";
import { useLastConversation } from "#/stores/last-conversation";

/**
 * Where each project was last looked at: the full href, search included.
 *
 * Switching projects and back lands where you left (an agent's terminal, a
 * pull request, a commit), not on the issues list. The terminal panel keeps
 * its own tab per project (`stores/terminal.ts`); this is the route under it.
 *
 * NOTE: Not persisted. A relaunch has none of the terminals it most often
 * points at, and an href to an agent that no longer exists is not a place to
 * reopen a project.
 */
interface LastRouteState {
  bySlug: Record<string, string>;
  remember: (slug: string, href: string) => void;
}

export const useLastRoute = create<LastRouteState>((set) => ({
  bySlug: {},
  remember: (slug, href) =>
    set((state) =>
      state.bySlug[slug] === href
        ? state
        : { bySlug: { ...state.bySlug, [slug]: href } },
    ),
}));

/**
 * A callback that opens a project where it was left.
 *
 * The first time, it opens the project's Assistant (FE-206), which opens
 * its issues instead when the project has no folder here.
 */
export function useOpenProject() {
  const navigate = useNavigate();
  return useCallback(
    (slug: string) => {
      const href = useLastRoute.getState().bySlug[slug];
      if (href) {
        void navigate({ href });
        return;
      }
      const conversation = useLastConversation.getState().bySlug[slug];
      void (conversation
        ? navigate({
            to: "/w/$slug/agents/chat/$conversation",
            params: { slug, conversation },
          })
        : navigate({ to: "/w/$slug/assistant", params: { slug } }));
    },
    [navigate],
  );
}
