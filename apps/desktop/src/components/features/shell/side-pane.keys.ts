import { useEffect } from "react";
import { projectKeyOf } from "#/lib/project-key";
import { useBoard } from "#/stores/board";
import { useFiles } from "#/stores/files";
import { type SidePaneTab, useSidePane } from "#/stores/side-pane";
import { useTerminal } from "#/stores/terminal";
import { closeFileTab } from "./side-pane.files";

/** Closes a tab with what it holds: a file asks first, a shell ends. */
export function closeSidePaneTab(tab: SidePaneTab) {
  if (tab.kind === "file") return closeFileTab(tab);
  if (tab.kind === "terminal") {
    const project = projectKeyOf(useBoard.getState().projects, tab.slug);
    if (project) void useTerminal.getState().close(project, tab.sessionId);
  }
  useSidePane.getState().closeTab(tab.key);
}

/** ⌘W: the open file of a Files tab first, then the tab, then the panel. */
function closeActive() {
  const { tabs, activeId, closeAll } = useSidePane.getState();
  const tab = tabs.find((item) => item.key === activeId) ?? tabs[0];
  if (!tab) return closeAll();
  const { active, requestClose } = useFiles.getState();
  if (tab.kind === "files" && active) return requestClose([active]);
  closeSidePaneTab(tab);
}

/**
 * ⌘W closes the side panel's tab and ⌘T opens a new one, the panel with it.
 *
 * - Last clicked or focused in the panel: its ⌘W comes before the page's.
 * - Anywhere else, a page with a tab of its own (Files, Skills) closes that
 *   one. Those listen on `document`, so they have answered by the time the
 *   key reaches `window`.
 * - ⌃W and ⌃T typed in a terminal are the shell's.
 */
export function useSidePaneKeys(slug: string | undefined) {
  useEffect(() => {
    let inPane = false;
    const onReach = (event: Event) => {
      inPane =
        event.target instanceof Element &&
        !!event.target.closest('[data-testid="side-pane"]');
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.altKey || event.shiftKey) return;
      if (!event.metaKey && !event.ctrlKey) return;
      const key = event.key.toLowerCase();
      if (key !== "w" && key !== "t") return;
      const target = event.target instanceof Element ? event.target : null;
      if (!event.metaKey && target?.closest(".xterm")) return;
      if (target?.closest('[role="dialog"], [role="alertdialog"]')) return;

      const { open, openLauncher } = useSidePane.getState();
      if (key === "w") {
        if (!open) return;
        if (event.eventPhase === Event.CAPTURING_PHASE && !inPane) return;
      } else if (!slug) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      // Held down, it would close every tab in turn.
      if (event.repeat) return;
      if (key === "w") closeActive();
      else if (slug) {
        openLauncher(slug);
        inPane = true;
      }
    };
    window.addEventListener("pointerdown", onReach, true);
    window.addEventListener("focusin", onReach, true);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", onReach, true);
      window.removeEventListener("focusin", onReach, true);
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("keydown", onKey);
    };
  }, [slug]);
}
