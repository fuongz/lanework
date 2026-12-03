import {
  FilterIcon,
  RecordIcon,
  Refresh01Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useNavigate, useParams } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { matchesSearch } from "#/../shared/projects";
import { RailHover } from "#/components/shared/navigation/rail-hover";
import { SourceHeader } from "#/components/shared/navigation/source-tabs";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "#/components/ui/empty";
import { ScrollArea } from "#/components/ui/scroll-area";
import { cn } from "#/lib/utils";
import { listOf, useGitHubIssues } from "#/stores/github-issues";
import { formatRepoRef } from "../../../../shared/git";
import {
  GitHubIssueRow,
  GitHubIssuesProblemState,
  GitHubIssuesSkeleton,
} from "./github-issue-row";

/** An ISO time as a number to sort by; 0 for one that is missing. */
const stamp = (iso: string | null | undefined) => {
  const at = iso ? Date.parse(iso) : Number.NaN;
  return Number.isFinite(at) ? at : 0;
};

/** Refresh, beside the search box: reads the list again, past main's cache. */
function RefreshButton({ slug }: { slug: string }) {
  const list = useGitHubIssues((state) => listOf(state, slug));
  const refresh = useGitHubIssues((state) => state.refresh);
  return (
    <button
      type="button"
      onClick={() => void refresh(slug)}
      aria-label="Refresh GitHub issues"
      title={
        list.view
          ? `Updated ${new Date(list.view.fetchedAt).toLocaleTimeString()}`
          : "Refresh"
      }
      className="hover:bg-foreground/[0.06] flex size-7 shrink-0 items-center justify-center rounded-md transition-colors"
    >
      <HugeiconsIcon
        icon={Refresh01Icon}
        className={cn(
          "text-muted-foreground size-3.5",
          list.loading && "animate-spin",
        )}
        strokeWidth={1.8}
        aria-hidden="true"
      />
    </button>
  );
}

/**
 * Inbox's Issues list: the repo's open GitHub issues, newest activity first
 * (FE-203).
 *
 * The rows the Issues list used to draw as its GitHub group. The search box
 * matches a title or a number.
 */
export function GitHubIssuesList() {
  const { slug } = useParams({ from: "/_app/w/$slug/inbox/issues" });
  const selected = useParams({ strict: false }) as { number?: string };
  const navigate = useNavigate();
  const list = useGitHubIssues((state) => listOf(state, slug));
  const [query, setQuery] = useState("");

  // Ages count from when the list was read, so a row's "2h" never disagrees
  // with when the copy was taken.
  const now = list.view ? new Date(list.view.fetchedAt).getTime() : Date.now();
  const needle = query.trim();
  const issues = useMemo(() => {
    const all = list.view?.issues ?? [];
    return all
      .filter(
        (issue) =>
          !needle ||
          matchesSearch(
            { title: issue.title, taskId: String(issue.number) },
            needle,
          ),
      )
      .sort((left, right) => stamp(right.updatedAt) - stamp(left.updatedAt));
  }, [list.view, needle]);

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <SourceHeader
        slug={slug}
        tab="issues"
        search={
          list.view
            ? { query, onQuery: setQuery, label: "Search GitHub issues" }
            : undefined
        }
        actions={<RefreshButton slug={slug} />}
      />
      <ScrollArea className="flex-1">
        <RailHover backgroundClassName="rounded-lg bg-foreground/[0.03]">
          {!list.view && list.loading && <GitHubIssuesSkeleton rows={6} />}
          {!list.view && !list.loading && list.problem && (
            <GitHubIssuesProblemState
              slug={slug}
              problem={list.problem}
              className="py-6"
            />
          )}
          {list.view && list.problem && (
            // A failed re-read over a list already here: said, not drawn over
            // the issues somebody is reading.
            <p className="text-destructive px-4 py-1.5 text-xs/relaxed">
              {list.problem.kind === "failed"
                ? list.problem.message
                : "Could not refresh GitHub issues."}
            </p>
          )}
          {list.view && issues.length === 0 && (
            <Empty className="py-10">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <HugeiconsIcon
                    icon={needle ? FilterIcon : RecordIcon}
                    strokeWidth={1.8}
                  />
                </EmptyMedia>
                {/* An empty repo and an empty search have different ways
                    out: one has nothing to read, the other wants a looser
                    search. */}
                <EmptyTitle>
                  {needle ? "No matches" : "No open issues"}
                </EmptyTitle>
                <EmptyDescription>
                  {needle
                    ? `No issue matches “${needle}”.`
                    : `${formatRepoRef(list.view.repo)} has none to show.`}
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          )}
          {issues.length > 0 && (
            <ul className="flex flex-col gap-0.5 px-2 pb-2">
              {issues.map((issue) => (
                <GitHubIssueRow
                  key={issue.number}
                  issue={issue}
                  now={now}
                  selected={selected.number === String(issue.number)}
                  onSelect={() =>
                    void navigate({
                      to: "/w/$slug/inbox/issues/$number",
                      params: { slug, number: String(issue.number) },
                    })
                  }
                />
              ))}
            </ul>
          )}
        </RailHover>
      </ScrollArea>
    </div>
  );
}
