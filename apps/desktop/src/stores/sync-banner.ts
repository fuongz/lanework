import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { findDesktopSurface } from "#/server/desktop";
import type { LocalSyncStatus } from "../../shared/projects";

/**
 * The rail's "sync to cloud" banner (FE-122).
 *
 * - `hidden`: which local projects had the banner put off. Kept on this
 *   machine, in `localStorage`, by local project id: putting the invitation
 *   off is a choice about this window, not a fact about the board. The
 *   action itself never goes away; Settings still offers it.
 * - `statuses`: where each running move is, as main broadcasts it
 *   (`LocalSyncStatus`), so a move started from Settings, another window or
 *   the launch that resumed it shows here too. Never persisted.
 */
interface SyncBannerState {
  hidden: string[];
  hide: (projectId: string) => void;
  statuses: Record<string, LocalSyncStatus>;
  /**
   * Start following main's move statuses: the ones running now, then every
   * change.
   *
   * @returns The unsubscribe.
   */
  follow: () => () => void;
}

export const useSyncBanner = create<SyncBannerState>()(
  persist(
    (set) => {
      const apply = (status: LocalSyncStatus) =>
        set((state) => {
          const statuses = { ...state.statuses };
          if (status.phase === "idle") delete statuses[status.localId];
          else statuses[status.localId] = status;
          return { statuses };
        });
      return {
        hidden: [],
        hide: (projectId) =>
          set((state) =>
            state.hidden.includes(projectId)
              ? state
              : { hidden: [...state.hidden, projectId] },
          ),
        statuses: {},
        follow: () => {
          const projects = findDesktopSurface("projects");
          if (!projects?.onSyncStatus) return () => {};
          const stop = projects.onSyncStatus(apply);
          void projects
            .syncStatuses()
            .then((list) => {
              for (const status of list) apply(status);
            })
            .catch(() => {
              // Nothing running is the same as not knowing: the next
              // broadcast says.
            });
          return stop;
        },
      };
    },
    {
      name: "lanework:sync-banner:hidden",
      version: 1,
      storage: createJSONStorage(() => localStorage),
      partialize: ({ hidden }) => ({ hidden }),
      // Anything but a list of strings from another build reads as none hidden.
      merge: (persisted, current) => {
        const saved = (persisted as { hidden?: unknown } | null)?.hidden;
        return {
          ...current,
          hidden: Array.isArray(saved)
            ? saved.filter((id): id is string => typeof id === "string")
            : [],
        };
      },
    },
  ),
);
