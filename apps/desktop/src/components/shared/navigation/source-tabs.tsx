import { GitPullRequestIcon, RecordIcon } from "@hugeicons/core-free-icons";
import { useNavigate } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { ListSearch } from "#/components/shared/common/list-search";
import { SegmentedControl } from "#/components/shared/common/segmented-control";

type Source = "pulls" | "issues";

const SOURCES = [
  { value: "pulls", label: "Pull requests", icon: GitPullRequestIcon },
  { value: "issues", label: "Issues", icon: RecordIcon },
] as const;

/**
 * Inbox's two tabs: the repo's pull requests and its GitHub issues (FE-203).
 *
 * Each tab is its own screen with its own route, and the bar is drawn at the
 * top of both lists. Switching keeps nothing of the other's filters: a pull
 * request's Show and State mean nothing to an issue.
 */
function SourceTabs({ slug, value }: { slug: string; value: Source }) {
  const navigate = useNavigate();
  return (
    <SegmentedControl
      label="Show"
      semantics="current"
      value={value}
      options={SOURCES}
      // One id for both screens' copies, so the pill slides across the switch
      // rather than appearing on the other tab.
      layoutId="source-tabs-pill"
      onChange={(next) =>
        void navigate(
          next === "pulls"
            ? { to: "/w/$slug/inbox/pulls", params: { slug } }
            : { to: "/w/$slug/inbox/issues", params: { slug } },
        )
      }
    />
  );
}

/**
 * The top of a list column: Inbox's tabs when it has them (or another
 * screen's, such as Commits' Changes/History), then the search box and
 * whatever acts on the list beside it.
 *
 * NOTE: One component for every list, not copies that look alike. Switching
 * Inbox's tab swaps the screen under this header, and any pixel the two
 * disagree on (a gap, the search box's height) makes the whole header jump.
 */
export function SourceHeader({
  slug,
  tab,
  tabs,
  search,
  actions,
  children,
}: {
  slug: string;
  /** Inbox's tab on screen; Issues, the board's cards only, has none. */
  tab?: Source;
  /**
   * Another screen's tabs, drawn where Inbox's are, so a screen with tabs of
   * its own heads its list exactly as Inbox does.
   */
  tabs?: ReactNode;
  /** The search box, or nothing while there is no list to search. */
  search?: {
    query: string;
    onQuery: (next: string) => void;
    label: string;
  };
  /** Beside the search box: the filter and Refresh. */
  actions?: ReactNode;
  /** Under the search row, e.g. the filters in play. */
  children?: ReactNode;
}) {
  return (
    // `list-header`: the row the folded rail's window buttons are cleared
    // from (app.css, "clear the window's buttons").
    <div
      data-slot="list-header"
      className="flex shrink-0 flex-col gap-1.5 px-2 pt-2 pb-2"
    >
      {tab && <SourceTabs slug={slug} value={tab} />}
      {tabs}
      {search && (
        <ListSearch
          query={search.query}
          onQuery={search.onQuery}
          label={search.label}
          actions={actions}
        />
      )}
      {children}
    </div>
  );
}
