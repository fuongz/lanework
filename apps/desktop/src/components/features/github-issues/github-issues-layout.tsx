import { Outlet, useParams } from "@tanstack/react-router";
import { useEffect } from "react";
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "#/components/ui/resizable";
import { usePersistedLayout } from "#/hooks/use-persisted-layout";
import { useGitHubIssues } from "#/stores/github-issues";
import { GitHubIssuesList } from "./github-issues-list";

/**
 * Inbox's Issues tab: the repo's GitHub issues in a list that stays, and one
 * issue beside it (FE-203).
 *
 * The same shape as {@link PullsLayout}, with the same column, so the list
 * keeps its width when the tab changes.
 *
 * NOTE: Re-read on focus, never on a timer (FE-75/D7). A window nobody is
 * looking at has nobody to show a change to, and a poll would spend the
 * user's `gh` budget per interval per open window.
 */
export function GitHubIssuesLayout() {
  const { slug } = useParams({ from: "/_app/w/$slug/inbox/issues" });
  const open = useGitHubIssues((state) => state.open);
  const refresh = useGitHubIssues((state) => state.refresh);

  const { defaultLayout, onLayoutChanged } = usePersistedLayout(
    "lanework:inbox",
    ["list", "detail"],
  );

  useEffect(() => {
    void open(slug);
  }, [open, slug]);

  useEffect(() => {
    const onFocus = () => void refresh(slug);
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [refresh, slug]);

  return (
    <ResizablePanelGroup
      id="lanework:inbox"
      defaultLayout={defaultLayout}
      onLayoutChanged={onLayoutChanged}
    >
      <ResizablePanel
        id="list"
        data-list-column=""
        defaultSize="340px"
        minSize="280px"
        maxSize="45%"
        collapsible
        collapsedSize="0px"
        groupResizeBehavior="preserve-pixel-size"
      >
        <aside
          aria-label="GitHub issues"
          className="flex h-full min-h-0 flex-col"
        >
          <GitHubIssuesList />
        </aside>
      </ResizablePanel>
      <ResizableHandle aria-label="Resize issue list" />
      <ResizablePanel id="detail" minSize="40%">
        <Outlet />
      </ResizablePanel>
    </ResizablePanelGroup>
  );
}
