import { create } from "zustand";
import type { ConversationAgent } from "#/../shared/conversation";
import { readStored, writeStored } from "#/lib/stored";

export type SidePaneItem =
  | {
      kind: "subagent";
      slug: string;
      conversation: string;
      sub: string;
      agent?: ConversationAgent;
      run?: string | null;
      title?: string;
    }
  | {
      kind: "conversation";
      slug: string;
      id: string;
      title?: string;
    };

export type SidePaneTab = SidePaneItem & { key: string };

export function subagentTabKey(
  slug: string,
  conversation: string,
  sub: string,
): string {
  return `sub:${slug}:${conversation}:${sub}`;
}

export function conversationTabKey(slug: string, id: string): string {
  return `conv:${slug}:${id}`;
}

const WIDTH_KEY = "lanework:side-pane-width";
const DEFAULT_WIDTH = 40;
const MIN_WIDTH = 20;
const MAX_WIDTH = 70;

function readWidth(): number {
  const saved = Number(readStored(WIDTH_KEY));
  if (Number.isFinite(saved) && saved >= MIN_WIDTH && saved <= MAX_WIDTH) {
    return saved;
  }
  return DEFAULT_WIDTH;
}

interface SidePaneState {
  tabs: SidePaneTab[];
  activeId: string | null;
  width: number;
  /** Rendered pixel width of the side pane, for aligning titlebar tabs. */
  panelPx: number | null;
  setWidth: (width: number) => void;
  setPanelPx: (px: number | null) => void;
  openSubagent: (
    item: Omit<Extract<SidePaneItem, { kind: "subagent" }>, "kind">,
  ) => void;
  openConversation: (
    item: Omit<Extract<SidePaneItem, { kind: "conversation" }>, "kind">,
  ) => void;
  selectTab: (key: string) => void;
  closeTab: (key: string) => void;
  closeAll: () => void;
}

export const useSidePane = create<SidePaneState>((set) => ({
  tabs: [],
  activeId: null,
  width: readWidth(),
  panelPx: null,
  setWidth: (width) => {
    const clamped = Math.round(Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, width)));
    writeStored(WIDTH_KEY, String(clamped));
    set({ width: clamped });
  },
  setPanelPx: (panelPx) => set({ panelPx }),
  openSubagent: (item) =>
    set((state) => {
      const key = subagentTabKey(item.slug, item.conversation, item.sub);
      const existing = state.tabs.find((tab) => tab.key === key);
      if (existing) {
        const updated = state.tabs.map((tab) =>
          tab.key === key && tab.kind === "subagent"
            ? {
                ...tab,
                agent: item.agent ?? tab.agent,
                run: item.run !== undefined ? item.run : tab.run,
                title: item.title ?? tab.title,
              }
            : tab,
        );
        return { tabs: updated, activeId: key };
      }
      return {
        tabs: [...state.tabs, { kind: "subagent", ...item, key }],
        activeId: key,
      };
    }),
  openConversation: (item) =>
    set((state) => {
      const key = conversationTabKey(item.slug, item.id);
      const existing = state.tabs.find((tab) => tab.key === key);
      if (existing) {
        const updated = item.title
          ? state.tabs.map((tab) =>
              tab.key === key ? { ...tab, title: item.title } : tab,
            )
          : state.tabs;
        return { tabs: updated, activeId: key };
      }
      return {
        tabs: [...state.tabs, { kind: "conversation", ...item, key }],
        activeId: key,
      };
    }),
  selectTab: (key) =>
    set((state) =>
      state.tabs.some((tab) => tab.key === key) ? { activeId: key } : state,
    ),
  closeTab: (key) =>
    set((state) => {
      const index = state.tabs.findIndex((tab) => tab.key === key);
      if (index === -1) return state;
      const next = state.tabs.filter((tab) => tab.key !== key);
      if (next.length === 0) return { tabs: [], activeId: null, panelPx: null };
      const activeId =
        state.activeId === key
          ? (next[Math.min(index, next.length - 1)]?.key ?? null)
          : state.activeId;
      return { tabs: next, activeId };
    }),
  closeAll: () => set({ tabs: [], activeId: null, panelPx: null }),
}));
