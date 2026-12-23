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
    }
  | {
      kind: "side-chat";
      slug: string;
      id: string;
      title?: string;
    }
  | {
      kind: "launcher";
      slug: string;
      id: string;
      title?: string;
    }
  | {
      kind: "changes";
      slug: string;
      title?: string;
    }
  | {
      kind: "terminal";
      slug: string;
      sessionId: string;
      title?: string;
    }
  | {
      kind: "files";
      slug: string;
      title?: string;
    }
  | {
      /** The Files store's open file alone, without the tree. */
      kind: "file";
      slug: string;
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

export function sideChatTabKey(slug: string, id: string): string {
  return `side-chat:${slug}:${id}`;
}

export function launcherTabKey(slug: string, id: string): string {
  return `launcher:${slug}:${id}`;
}

export function changesTabKey(slug: string): string {
  return `changes:${slug}`;
}

export function terminalTabKey(slug: string, sessionId: string): string {
  return `terminal:${slug}:${sessionId}`;
}

export function filesTabKey(slug: string): string {
  return `files:${slug}`;
}

export function fileTabKey(slug: string): string {
  return `file:${slug}`;
}

function upsertTab(
  tabs: SidePaneTab[],
  nextTab: SidePaneTab,
  replaceKey?: string,
): SidePaneTab[] {
  const alreadyExists = tabs.some((tab) => tab.key === nextTab.key);
  if (replaceKey && tabs.some((tab) => tab.key === replaceKey)) {
    if (alreadyExists) {
      return tabs.filter((tab) => tab.key !== replaceKey);
    }
    return tabs.map((tab) => (tab.key === replaceKey ? nextTab : tab));
  }
  return alreadyExists ? tabs : [...tabs, nextTab];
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
  open: boolean;
  tabs: SidePaneTab[];
  activeId: string | null;
  width: number;
  /** Rendered pixel width of the side pane, for aligning titlebar tabs. */
  panelPx: number | null;
  setWidth: (width: number) => void;
  setPanelPx: (px: number | null) => void;
  togglePane: () => void;
  openPane: () => void;
  openSubagent: (
    item: Omit<Extract<SidePaneItem, { kind: "subagent" }>, "kind">,
  ) => void;
  openConversation: (
    item: Omit<Extract<SidePaneItem, { kind: "conversation" }>, "kind">,
  ) => void;
  openLauncher: (slug: string) => void;
  openSideChat: (slug: string, replaceKey?: string) => void;
  promoteSideChat: (
    key: string,
    conversationId: string,
    title?: string,
  ) => void;
  openChanges: (slug: string, replaceKey?: string) => void;
  openTerminal: (slug: string, sessionId: string, replaceKey?: string) => void;
  openFiles: (slug: string, replaceKey?: string) => void;
  /** Shows the file `useFiles.reveal` just opened, without the tree. */
  openFile: (slug: string) => void;
  selectTab: (key: string) => void;
  closeTab: (key: string) => void;
  closeAll: () => void;
}

export const useSidePane = create<SidePaneState>((set) => ({
  open: false,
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
  togglePane: () =>
    set((state) => ({
      open: !state.open,
      panelPx: state.open ? null : state.panelPx,
    })),
  openPane: () => set({ open: true }),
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
        return { open: true, tabs: updated, activeId: key };
      }
      return {
        open: true,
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
        return { open: true, tabs: updated, activeId: key };
      }
      return {
        open: true,
        tabs: [...state.tabs, { kind: "conversation", ...item, key }],
        activeId: key,
      };
    }),
  openLauncher: (slug) =>
    set((state) => {
      const id = crypto.randomUUID();
      const key = launcherTabKey(slug, id);
      return {
        open: true,
        tabs: [
          ...state.tabs,
          { kind: "launcher", slug, id, title: "New tab", key },
        ],
        activeId: key,
      };
    }),
  openSideChat: (slug, replaceKey) =>
    set((state) => {
      const id = crypto.randomUUID();
      const key = sideChatTabKey(slug, id);
      return {
        open: true,
        tabs: upsertTab(
          state.tabs,
          { kind: "side-chat", slug, id, title: "Side chat", key },
          replaceKey,
        ),
        activeId: key,
      };
    }),
  promoteSideChat: (key, conversationId, title) =>
    set((state) => {
      const target = state.tabs.find((tab) => tab.key === key);
      if (!target) return state;
      const nextKey = conversationTabKey(target.slug, conversationId);
      const tabs = state.tabs.map((tab) =>
        tab.key === key
          ? {
              kind: "conversation" as const,
              slug: target.slug,
              id: conversationId,
              title: title ?? tab.title,
              key: nextKey,
            }
          : tab,
      );
      return {
        tabs,
        activeId: state.activeId === key ? nextKey : state.activeId,
      };
    }),
  openChanges: (slug, replaceKey) =>
    set((state) => {
      const key = changesTabKey(slug);
      return {
        open: true,
        tabs: upsertTab(
          state.tabs,
          { kind: "changes", slug, title: "Changes", key },
          replaceKey,
        ),
        activeId: key,
      };
    }),
  openTerminal: (slug, sessionId, replaceKey) =>
    set((state) => {
      const key = terminalTabKey(slug, sessionId);
      return {
        open: true,
        tabs: upsertTab(
          state.tabs,
          { kind: "terminal", slug, sessionId, title: "Terminal", key },
          replaceKey,
        ),
        activeId: key,
      };
    }),
  openFiles: (slug, replaceKey) =>
    set((state) => {
      const key = filesTabKey(slug);
      return {
        open: true,
        tabs: upsertTab(
          state.tabs,
          { kind: "files", slug, title: "Files", key },
          replaceKey,
        ),
        activeId: key,
      };
    }),
  openFile: (slug) =>
    set((state) => {
      const key = fileTabKey(slug);
      return {
        open: true,
        tabs: upsertTab(state.tabs, { kind: "file", slug, title: "File", key }),
        activeId: key,
      };
    }),
  selectTab: (key) =>
    set((state) =>
      state.tabs.some((tab) => tab.key === key)
        ? { open: true, activeId: key }
        : state,
    ),
  closeTab: (key) =>
    set((state) => {
      const index = state.tabs.findIndex((tab) => tab.key === key);
      if (index === -1) return state;
      const next = state.tabs.filter((tab) => tab.key !== key);
      if (next.length === 0)
        return { open: false, tabs: [], activeId: null, panelPx: null };
      const activeId =
        state.activeId === key
          ? (next[Math.min(index, next.length - 1)]?.key ?? null)
          : state.activeId;
      return { tabs: next, activeId };
    }),
  closeAll: () => set({ open: false, tabs: [], activeId: null, panelPx: null }),
}));
