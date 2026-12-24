import { create } from "zustand";
import type { ConversationAgent, PeerTurn } from "#/../shared/conversation";
import { readStored, writeStored } from "#/lib/stored";

/** A linked folder past the primary: its index, and where it is. */
export interface LinkedFolder {
  index: number;
  path: string;
}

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
      /** Messages of a sender with no conversation to open, as clicked. */
      kind: "reports";
      slug: string;
      conductor: string;
      turns: PeerTurn[];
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
      /** One file alone, without the tree; each file has its own tab. */
      kind: "file";
      slug: string;
      path: string;
      /** The linked folder it is in, past the primary. */
      folder?: LinkedFolder;
      title?: string;
    }
  | {
      /**
       * A file of a conversation's own worktree, read only (FE-257/D4a).
       * `seq` moves on each open, so the same file again scrolls again.
       */
      kind: "session-file";
      slug: string;
      conversation: string;
      path: string;
      line?: number;
      seq: number;
      title?: string;
    };

export type SidePaneTab = SidePaneItem & { key: string };
export type SidePaneFileTab = Extract<SidePaneTab, { kind: "file" }>;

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

export function reportsTabKey(slug: string, conductor: string): string {
  return `reports:${slug}:${conductor}`;
}

export function fileTabKey(
  slug: string,
  path: string,
  folder?: LinkedFolder,
): string {
  return `file:${slug}#${folder?.index ?? 0}:${path}`;
}

export function sessionFileTabKey(
  slug: string,
  conversation: string,
  path: string,
): string {
  return `session-file:${slug}:${conversation}:${path}`;
}

function fileName(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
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

interface SidePaneSnapshot {
  open: boolean;
  tabs: SidePaneTab[];
  activeId: string | null;
}

interface SidePaneState {
  slug: string | null;
  byProject: Record<string, SidePaneSnapshot | undefined>;
  open: boolean;
  tabs: SidePaneTab[];
  activeId: string | null;
  width: number;
  /** Rendered pixel width of the side pane, for aligning titlebar tabs. */
  panelPx: number | null;
  setProject: (slug: string | null) => void;
  pruneTerminals: (slug: string, liveIds: ReadonlySet<string>) => void;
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
  /** Shows a file alone, without the tree, in a tab of its own. */
  openFile: (slug: string, path: string, folder?: LinkedFolder) => void;
  /** A file tab's file is now at `path`: its tab stays where it is. */
  moveFile: (key: string, path: string) => void;
  /** Shows a file of conversation `conversation`'s worktree, read only. */
  openSessionFile: (
    slug: string,
    conversation: string,
    path: string,
    line?: number,
  ) => void;
  /** Shows a sender's messages; its next row takes the same tab over. */
  openReports: (slug: string, conductor: string, turns: PeerTurn[]) => void;
  selectTab: (key: string) => void;
  /** Puts a tab at `to` in the strip; past either end, nothing moves. */
  moveTab: (key: string, to: number) => void;
  closeTab: (key: string) => void;
  closeAll: () => void;
}

export const useSidePane = create<SidePaneState>((set) => ({
  slug: null,
  byProject: {},
  open: false,
  tabs: [],
  activeId: null,
  width: readWidth(),
  panelPx: null,
  setProject: (slug) =>
    set((state) => {
      if (state.slug === slug) return state;
      const byProject = state.slug
        ? {
            ...state.byProject,
            [state.slug]: {
              open: state.open,
              tabs: state.tabs,
              activeId: state.activeId,
            },
          }
        : state.byProject;
      const next = slug ? byProject[slug] : undefined;
      return {
        slug,
        byProject,
        open: next?.open ?? false,
        tabs: next?.tabs ?? [],
        activeId: next?.activeId ?? null,
        panelPx: next?.open ? state.panelPx : null,
      };
    }),
  pruneTerminals: (slug, liveIds) =>
    set((state) => {
      const prune = (snapshot: SidePaneSnapshot): SidePaneSnapshot | null => {
        const next = snapshot.tabs.filter(
          (tab) => tab.kind !== "terminal" || liveIds.has(tab.sessionId),
        );
        if (next.length === snapshot.tabs.length) return null;
        if (next.length === 0) {
          return { open: false, tabs: [], activeId: null };
        }
        const activeStillThere = next.some(
          (tab) => tab.key === snapshot.activeId,
        );
        return {
          open: snapshot.open,
          tabs: next,
          activeId: activeStillThere
            ? snapshot.activeId
            : (next[0]?.key ?? null),
        };
      };
      if (state.slug === slug) {
        const updated = prune({
          open: state.open,
          tabs: state.tabs,
          activeId: state.activeId,
        });
        if (!updated) return state;
        return {
          ...updated,
          panelPx: updated.open ? state.panelPx : null,
        };
      }
      const saved = state.byProject[slug];
      if (!saved) return state;
      const updated = prune(saved);
      if (!updated) return state;
      return {
        byProject: { ...state.byProject, [slug]: updated },
      };
    }),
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
      const nextTab: SidePaneTab = {
        kind: "terminal",
        slug,
        sessionId,
        title: "Terminal",
        key,
      };
      if (state.slug !== null && state.slug !== slug) {
        const saved = state.byProject[slug] ?? {
          open: false,
          tabs: [],
          activeId: null,
        };
        return {
          byProject: {
            ...state.byProject,
            [slug]: {
              open: true,
              tabs: upsertTab(saved.tabs, nextTab, replaceKey),
              activeId: key,
            },
          },
        };
      }
      return {
        open: true,
        tabs: upsertTab(state.tabs, nextTab, replaceKey),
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
  openFile: (slug, path, folder) =>
    set((state) => {
      const key = fileTabKey(slug, path, folder);
      return {
        open: true,
        tabs: upsertTab(state.tabs, {
          kind: "file",
          slug,
          path,
          folder,
          title: fileName(path),
          key,
        }),
        activeId: key,
      };
    }),
  moveFile: (key, path) =>
    set((state) => {
      const tab = state.tabs.find((item) => item.key === key);
      if (tab?.kind !== "file") return state;
      const nextKey = fileTabKey(tab.slug, path, tab.folder);
      return {
        tabs: upsertTab(
          state.tabs,
          { ...tab, path, title: fileName(path), key: nextKey },
          key,
        ),
        activeId: state.activeId === key ? nextKey : state.activeId,
      };
    }),
  openSessionFile: (slug, conversation, path, line) =>
    set((state) => {
      const key = sessionFileTabKey(slug, conversation, path);
      const tab: SidePaneTab = {
        kind: "session-file",
        slug,
        conversation,
        path,
        line,
        seq: Date.now(),
        title: fileName(path),
        key,
      };
      const tabs = state.tabs.some((item) => item.key === key)
        ? state.tabs.map((item) => (item.key === key ? tab : item))
        : [...state.tabs, tab];
      return { open: true, tabs, activeId: key };
    }),
  openReports: (slug, conductor, turns) =>
    set((state) => {
      const key = reportsTabKey(slug, conductor);
      const tab: SidePaneTab = {
        kind: "reports",
        slug,
        conductor,
        turns,
        title: conductor,
        key,
      };
      const tabs = state.tabs.some((item) => item.key === key)
        ? state.tabs.map((item) => (item.key === key ? tab : item))
        : [...state.tabs, tab];
      return { open: true, tabs, activeId: key };
    }),
  selectTab: (key) =>
    set((state) =>
      state.tabs.some((tab) => tab.key === key)
        ? { open: true, activeId: key }
        : state,
    ),
  moveTab: (key, to) =>
    set((state) => {
      const from = state.tabs.findIndex((tab) => tab.key === key);
      const tab = state.tabs[from];
      if (!tab || from === to || to < 0 || to >= state.tabs.length)
        return state;
      const tabs = state.tabs.toSpliced(from, 1).toSpliced(to, 0, tab);
      return { tabs };
    }),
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
