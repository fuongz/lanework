import {
  Outlet,
  useNavigate,
  useParams,
  useSearch,
} from "@tanstack/react-router";
import { useEffect } from "react";
import { usePanelRef } from "react-resizable-panels";
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "#/components/ui/resizable";
import { usePersistedLayout } from "#/hooks/use-persisted-layout";
import { parseIssueSearch } from "#/lib/issue-search";
import { useBoard } from "#/stores/board";
import { usePresencePoll } from "#/stores/board-presence";
import { useLayout } from "#/stores/layout";
import { useCloudFeatures } from "#/stores/session";
import { IssuesList } from "./issues-list";
import { RequestChangesDialog } from "./request-changes-dialog";
import { StaleMoveDialog } from "./stale-move-dialog";

/**
 * The issues screen: a list that stays, and one issue beside it.
 *
 * The same shape as {@link PullsLayout}. The list lives here, not in a child
 * route, so moving between issues never remounts it and it keeps its scroll.
 */
export function IssuesLayout() {
  const { slug } = useParams({ from: "/_app/w/$slug/issues" });
  const project = useBoard(
    (state) => state.projects.find((entry) => entry.slug === slug) ?? null,
  );
  // Nobody else is on a local board, so there is nothing to poll (FE-52/D10).
  const { presence } = useCloudFeatures(project);
  usePresencePoll(presence ? (project?.id ?? null) : null);

  const focusMode = useLayout((state) => state.focusMode);
  const exitFocusMode = useLayout((state) => state.exitFocusMode);
  const listRef = usePanelRef();

  const { defaultLayout, onLayoutChanged } = usePersistedLayout(
    "lanework:issues",
    ["list", "detail"],
  );

  // A move into Review or Done refused for evidence (FE-119/D3), whichever
  // control made it: open that card, where the checklist scrolls to the
  // first box named and spends the focus. A card with no task id opens by its
  // card id, which the detail route resolves too.
  const navigate = useNavigate();
  const rawSearch = useSearch({ from: "/_app/w/$slug/issues" });
  const evidenceFocus = useBoard((state) => state.evidenceFocus);
  const clearEvidenceFocus = useBoard((state) => state.clearEvidenceFocus);
  // biome-ignore lint/correctness/useExhaustiveDependencies: once per refusal, with the filters as they are then
  useEffect(() => {
    if (!evidenceFocus) return;
    void navigate({
      to: "/w/$slug/issues/$taskId",
      params: { slug, taskId: evidenceFocus.taskId ?? evidenceFocus.cardId },
      search: parseIssueSearch(rawSearch),
    });
  }, [evidenceFocus, clearEvidenceFocus, navigate, slug]);

  // NOTE: Focus mode is left behind when this screen is. It collapses the
  // rail, which has no control of its own; a mode that outlived the screen
  // that offers the toggle would strand somebody with no sidebar.
  useEffect(() => exitFocusMode, [exitFocusMode]);

  useEffect(() => {
    const panel = listRef.current;
    if (!panel) return;
    if (focusMode) panel.collapse();
    else panel.expand();
  }, [focusMode, listRef]);

  return (
    <>
      <ResizablePanelGroup
        id="lanework:issues"
        defaultLayout={defaultLayout}
        onLayoutChanged={onLayoutChanged}
      >
        <ResizablePanel
          id="list"
          data-list-column=""
          panelRef={listRef}
          defaultSize="340px"
          minSize="280px"
          maxSize="45%"
          collapsible
          collapsedSize="0px"
          groupResizeBehavior="preserve-pixel-size"
        >
          <aside aria-label="Issues" className="flex h-full min-h-0 flex-col">
            <IssuesList />
          </aside>
        </ResizablePanel>
        <ResizableHandle aria-label="Resize issue list" />
        <ResizablePanel id="detail" minSize="40%">
          <Outlet />
        </ResizablePanel>
      </ResizablePanelGroup>
      {/* Every move off a Review lane asks here, whichever control made it. */}
      <RequestChangesDialog />
      <StaleMoveDialog />
    </>
  );
}
