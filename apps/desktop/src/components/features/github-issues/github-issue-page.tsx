import { Link, useParams } from "@tanstack/react-router";
import {
  WINDOW_TITLE,
  WindowTitlebar,
} from "#/components/shared/navigation/window-titlebar";
import { GitHubIssueDetail } from "./github-issue-detail";

/**
 * A GitHub issue in Inbox's detail pane, under an Issues breadcrumb.
 *
 * NOTE: Keyed on the issue. The route stays mounted while the list moves
 * between issues, and without the key the next issue would open scrolled to
 * where the last one was read.
 */
export function GitHubIssuePage() {
  const { slug, number } = useParams({
    from: "/_app/w/$slug/inbox/issues/$number",
  });
  return (
    <section className="flex min-h-0 min-w-0 flex-1 flex-col">
      <WindowTitlebar className="gap-1">
        <Link
          to="/w/$slug/inbox/issues"
          params={{ slug }}
          className="hover:bg-foreground/[0.05] -ml-2 flex h-7 min-w-0 items-center rounded-md px-2 transition-colors"
        >
          <span className={WINDOW_TITLE}>Issues</span>
        </Link>
        <span className="text-muted-foreground shrink-0 text-[length:calc(13px*var(--lw-font-scale,1))]">
          ›
        </span>
        <span className="text-muted-foreground shrink-0 px-1 font-mono text-xs">
          #{number}
        </span>
      </WindowTitlebar>
      <GitHubIssueDetail
        key={`${slug}#${number}`}
        slug={slug}
        number={Number(number)}
      />
    </section>
  );
}
