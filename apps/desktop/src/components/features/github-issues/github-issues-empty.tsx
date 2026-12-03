import { RecordIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useParams } from "@tanstack/react-router";
import {
  WINDOW_TITLE,
  WindowTitlebar,
} from "#/components/shared/navigation/window-titlebar";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "#/components/ui/empty";
import { listOf, useGitHubIssues } from "#/stores/github-issues";

/** Inbox's Issues pane before an issue is chosen (FE-203). */
export function GitHubIssuesEmpty() {
  const { slug } = useParams({ from: "/_app/w/$slug/inbox/issues" });
  const view = useGitHubIssues((state) => listOf(state, slug).view);

  return (
    <div className="flex min-w-0 flex-1 flex-col">
      {/* The pane's header while nothing is open; an open one draws its
          own in its place. The empty state is centred under it. */}
      <WindowTitlebar>
        <h1 className={WINDOW_TITLE}>Issues</h1>
      </WindowTitlebar>
      <div className="flex min-h-0 flex-1 items-center justify-center">
        {/* Nothing until the list has been read: the list beside it shows
            the skeleton or says why it cannot read, and a prompt to pick
            from it here would be a guess. */}
        {view && (
          <Empty className="py-16">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <HugeiconsIcon icon={RecordIcon} strokeWidth={1.8} />
              </EmptyMedia>
              <EmptyTitle>No issue open</EmptyTitle>
              <EmptyDescription>
                Pick one from the list to read it.
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        )}
      </div>
    </div>
  );
}
