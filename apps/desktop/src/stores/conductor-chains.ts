import { create } from "zustand";
import type { ChainInfo } from "../../shared/conductor-chains";

/**
 * A conductor conversation's session chains (FE-180), by
 * `project:conversation`: read when its chat opens, read again whenever main
 * says one of them changed.
 */
interface ConductorChainsState {
  /** Newest first, as main lists them; absent until read. */
  byChat: Record<string, ChainInfo[]>;
  /** Read a conductor conversation's chains again. */
  refresh: (project: string, conversation: string) => Promise<void>;
  /** Put one chain main answered with in place of its old row. */
  put: (chain: ChainInfo) => void;
}

export function chatKey(project: string, conversation: string): string {
  return `${project}:${conversation}`;
}

/**
 * Request tickets, as in `stores/pulls.ts`: two overlapping reads land in
 * whatever order main answers them, and the older one must not win.
 */
const tickets = new Map<string, number>();

export const useConductorChains = create<ConductorChainsState>((set) => ({
  byChat: {},
  refresh: async (project, conversation) => {
    const api = window.desktop?.conductors.chains;
    if (!api) return;
    const key = chatKey(project, conversation);
    const ticket = (tickets.get(key) ?? 0) + 1;
    tickets.set(key, ticket);
    const chains = await api.list(project, conversation).catch(() => null);
    if (!chains || tickets.get(key) !== ticket) return;
    set((state) => ({ byChat: { ...state.byChat, [key]: chains } }));
  },
  put: (chain) =>
    set((state) => {
      const key = chatKey(chain.project, chain.conductorConversation);
      const list = state.byChat[key];
      if (!list) return state;
      return {
        byChat: {
          ...state.byChat,
          [key]: list.map((entry) =>
            entry.chainId === chain.chainId ? chain : entry,
          ),
        },
      };
    }),
}));

/**
 * Follow main's chain events for one conductor conversation: its chains read
 * once now, and again on each event about them.
 *
 * @returns The unsubscribe.
 */
export function watchConductorChains(
  project: string,
  conversation: string,
): () => void {
  const { refresh } = useConductorChains.getState();
  void refresh(project, conversation);
  const api = window.desktop?.conductors.chains;
  if (!api) return () => {};
  return api.onEvent((event) => {
    if (
      event.project === project &&
      event.conductorConversation === conversation
    )
      void refresh(project, conversation);
  });
}
