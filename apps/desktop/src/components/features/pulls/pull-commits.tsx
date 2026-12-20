import { GitCommitIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useEffect } from "react";
import { ListSkeleton } from "#/components/shared/loading/skeletons";
import { CommitAuthors } from "#/components/shared/pulls/commit-authors";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "#/components/ui/empty";
import { relativeTime } from "#/lib/relative-time";
import { usePulls } from "#/stores/pulls";
import { PullChecksSection } from "./pull-checks";

/**
 * The Commits tab: the pull request's commits, oldest first as GitHub lists
 * them. A row opens Files changed on that commit's own diff.
 *
 * The same list the commit menu over the diff reads (`loadCommits`), so
 * opening either after the other costs nothing.
 */
export function PullCommits({
  number,
  onOpen,
}: {
  number: number;
  onOpen: (sha: string) => void;
}) {
  const commits = usePulls((state) => state.commits);
  const loading = usePulls((state) => state.commitsLoading);
  const error = usePulls((state) => state.commitsError);
  const loadCommits = usePulls((state) => state.loadCommits);

  useEffect(() => {
    if (commits === null && !loading && error === null)
      void loadCommits(number);
  }, [commits, loading, error, loadCommits, number]);

  const now = Date.now();
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto flex max-w-3xl flex-col px-8 py-6">
        {error !== null ? (
          <p className="text-destructive text-xs/relaxed">{error}</p>
        ) : commits === null ? (
          <ListSkeleton label="Reading the commits" lines={2} rows={4} />
        ) : commits.length === 0 ? (
          <Empty>
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <HugeiconsIcon icon={GitCommitIcon} strokeWidth={1.8} />
              </EmptyMedia>
              <EmptyTitle>No commits</EmptyTitle>
              <EmptyDescription>
                This pull request has no commits to list.
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <ul className="divide-border divide-y overflow-hidden rounded-xl border">
            {commits.map((commit) => (
              <li key={commit.sha}>
                <button
                  type="button"
                  onClick={() => onOpen(commit.sha)}
                  title="Show this commit's changes"
                  className="hover:bg-foreground/[0.03] focus-visible:outline-ring flex w-full min-w-0 items-start gap-3 px-4 py-3 text-left outline-none focus-visible:outline-2 focus-visible:-outline-offset-2"
                >
                  <HugeiconsIcon
                    icon={GitCommitIcon}
                    className="text-muted-foreground mt-0.5 size-4 shrink-0"
                    strokeWidth={1.8}
                    aria-hidden="true"
                  />
                  <span className="flex min-w-0 flex-1 flex-col gap-1">
                    <span className="truncate text-[length:calc(13px*var(--lw-font-scale,1))] font-medium">
                      {commit.subject}
                    </span>
                    <span className="text-muted-foreground flex min-w-0 items-center gap-1.5 text-xs">
                      <CommitAuthors
                        login={commit.authorLogin}
                        agents={commit.agents}
                      />
                      {commit.authorLogin && (
                        <>
                          <span className="text-foreground/80 truncate font-medium">
                            {commit.authorLogin}
                          </span>
                          <span>committed</span>
                        </>
                      )}
                      <time
                        dateTime={commit.committedAt}
                        title={new Date(commit.committedAt).toLocaleString()}
                        className="shrink-0"
                      >
                        {relativeTime(commit.committedAt, now)}
                      </time>
                    </span>
                  </span>
                  <span className="bg-foreground/[0.05] shrink-0 rounded-md px-1.5 py-0.5 font-mono text-[length:calc(11.5px*var(--lw-font-scale,1))]">
                    {commit.shortSha}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

/**
 * The Checks tab: CI on the head commit, read with the activity (one read
 * answers both, and `loadActivity` skips a read it already answered).
 */
export function PullChecksTab({ number }: { number: number }) {
  const activity = usePulls((state) => state.activity);
  const error = usePulls((state) => state.activityError);
  const loadActivity = usePulls((state) => state.loadActivity);

  useEffect(() => {
    void loadActivity(number);
  }, [loadActivity, number]);

  const mine = activity?.number === number ? activity : null;
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto flex max-w-3xl flex-col px-8 py-6">
        {error !== null ? (
          <p className="text-destructive text-xs/relaxed">{error}</p>
        ) : mine === null ? (
          <ListSkeleton label="Reading the checks" lines={1} rows={3} />
        ) : (
          <PullChecksSection checks={mine.checks} />
        )}
      </div>
    </div>
  );
}
