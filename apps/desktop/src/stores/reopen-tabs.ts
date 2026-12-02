// The agent tabs open when Lanework last quit, offered once at launch
// (FE-183).
//
// Main keeps the list and plans each tab (`terminal.reopenOffer`). Reopening
// is the rail's own resume, one `terminal.spawn` per tab: main checks the id
// against the session store and the host types the CLI's resume (`claude
// --resume`, `codex resume`, `opencode -s`). Nothing is typed after it, so the
// agent waits for the person.
import { create } from "zustand";
import { ipcMessage } from "#/lib/ipc-error";
import { findDesktopSurface } from "#/server/desktop";
import type { ReopenOffer, ReopenTab } from "../../shared/terminal";
import { useAgentTerminals } from "./agent-terminals";
import { useTerminal } from "./terminal";

/** What became of one tab once Reopen was pressed. */
export type ReopenOutcome =
  | { tab: ReopenTab; kind: "resumed" | "started" }
  /** A plain shell opened in its folder instead; `reason` says why. */
  | { tab: ReopenTab; kind: "shell"; reason: string }
  /** Nothing opened; `reason` says why. */
  | { tab: ReopenTab; kind: "skipped"; reason: string };

interface ReopenTabsState {
  /** The unanswered offer; null once answered, or when there was none. */
  offer: ReopenOffer | null;
  /** Reopen was pressed and the tabs are still starting. */
  busy: boolean;
  /** Ask main for the offer, once per window. */
  load: () => Promise<void>;
  /** Not now: the saved list is forgotten. */
  dismiss: () => Promise<void>;
  /**
   * Reopen every tab of the offer, in its saved order.
   *
   * @returns what became of each, for the notice.
   */
  reopen: () => Promise<ReopenOutcome[]>;
}

/** Asked already in this window: a remount of the shell must not ask again. */
let asked = false;

/**
 * A plain shell in `tab`'s project folder, standing in for an agent that
 * could not come back.
 */
async function shellFor(
  tab: ReopenTab,
  reason: string,
): Promise<ReopenOutcome> {
  const terminal = findDesktopSurface("terminal");
  if (!terminal) return { tab, kind: "skipped", reason };
  try {
    await terminal.spawn(tab.project, 80, 24, "shell");
    useTerminal.getState().setOpen(tab.project, true);
    return { tab, kind: "shell", reason };
  } catch (error) {
    return {
      tab,
      kind: "skipped",
      reason: `${reason} ${ipcMessage(error, "No shell could open either.")}`,
    };
  }
}

/** Open one saved tab as main planned it. */
async function reopenOne(tab: ReopenTab): Promise<ReopenOutcome> {
  const terminal = findDesktopSurface("terminal");
  if (tab.plan === "skip" || !terminal)
    return {
      tab,
      kind: "skipped",
      reason: tab.reason ?? "It could not be reopened.",
    };
  if (tab.plan === "shell")
    return shellFor(tab, tab.reason ?? "Its conversation is gone.");
  try {
    // A first guess at the size, as the rail's resume sends; the view's
    // attach sets the real one.
    if (tab.plan === "resume" && tab.resume) {
      // Already running (resumed from the rail, or by another window's
      // answer): one writer per conversation, as the rail's resume keeps it.
      const live = await terminal.list(tab.project).catch(() => []);
      if (
        live.some(
          (entry) =>
            entry.kind === tab.agent &&
            entry.resume === tab.resume &&
            !entry.exit,
        )
      )
        return { tab, kind: "resumed" };
      await terminal.spawn(tab.project, 120, 36, tab.agent, tab.resume);
      return { tab, kind: "resumed" };
    }
    await terminal.spawn(tab.project, 120, 36, tab.agent);
    return { tab, kind: "started" };
  } catch (error) {
    // Refused at spawn (the id is no longer this project's, a conductor took
    // it, the project is full): the folder still gets a shell.
    return shellFor(tab, ipcMessage(error, "Its agent could not start."));
  }
}

export const useReopenTabs = create<ReopenTabsState>()((set, get) => ({
  offer: null,
  busy: false,

  load: async () => {
    if (asked) return;
    asked = true;
    const terminal = findDesktopSurface("terminal");
    if (!terminal) return;
    const offer = await terminal.reopenOffer().catch(() => null);
    if (offer && offer.tabs.length > 0) set({ offer });
  },

  dismiss: async () => {
    if (get().busy) return;
    set({ offer: null });
    await findDesktopSurface("terminal")
      ?.reopenDone()
      .catch(() => undefined);
  },

  reopen: async () => {
    const offer = get().offer;
    if (!offer || get().busy) return [];
    set({ busy: true });
    // Answered first: the offer is asked once, even when a reopen fails.
    await findDesktopSurface("terminal")
      ?.reopenDone()
      .catch(() => undefined);
    const outcomes: ReopenOutcome[] = [];
    // One at a time, in the saved order, so the tabs come back in it.
    for (const tab of offer.tabs) outcomes.push(await reopenOne(tab));
    const projects = new Set(offer.tabs.map((tab) => tab.project));
    await Promise.all(
      [...projects].flatMap((project) => [
        useAgentTerminals.getState().refresh(project),
        useTerminal.getState().refresh(project),
      ]),
    );
    set({ offer: null, busy: false });
    return outcomes;
  },
}));
