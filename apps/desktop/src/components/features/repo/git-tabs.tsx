import { Clock01Icon, GitCompareIcon } from "@hugeicons/core-free-icons";
import { useNavigate } from "@tanstack/react-router";
import { type KeyboardEvent, useCallback, useRef } from "react";
import { SegmentedControl } from "#/components/shared/common/segmented-control";
import { type GitTab, useGitView } from "#/stores/git-view";

/**
 * A callback that shows one tab of the Git view.
 *
 * History opens on the commit last open there (FE-130/D9), so going to
 * Changes and back lands on the same commit.
 */
export function useGitTabNavigate(slug: string) {
  const navigate = useNavigate();
  return useCallback(
    (tab: GitTab) => {
      if (tab === "changes") {
        void navigate({ to: "/w/$slug/changes", params: { slug } });
        return;
      }
      const sha = useGitView.getState().bySlug[slug]?.sha;
      void (sha
        ? navigate({ to: "/w/$slug/history/$sha", params: { slug, sha } })
        : navigate({ to: "/w/$slug/history", params: { slug } }));
    },
    [navigate, slug],
  );
}

/**
 * The Git view's two tabs, at the top of the list column (FE-130/D11).
 *
 * The same pill as Inbox's Pull requests/Issues, in the same place: drawn
 * through `SourceHeader`, above the column's search box. Each tab is an address
 * (`/changes`, `/history/$sha`), so Back moves between them, and `go` does the
 * navigating. ←/→ (and Home/End) move between the two.
 */
export function GitTabs({
  tab,
  changed,
  go,
}: {
  tab: GitTab;
  /** How many files changed, for the Changes tab's badge. */
  changed: number;
  go: (tab: GitTab) => void;
}) {
  const box = useRef<HTMLDivElement>(null);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const next: GitTab | null =
      event.key === "ArrowLeft" || event.key === "Home"
        ? "changes"
        : event.key === "ArrowRight" || event.key === "End"
          ? "history"
          : null;
    if (!next) return;
    event.preventDefault();
    if (next !== tab) go(next);
    // Changes is the first button, History the second.
    box.current
      ?.querySelectorAll("button")
      [next === "changes" ? 0 : 1]?.focus();
  };

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: it only routes arrow keys from the buttons inside it.
    <div ref={box} className="shrink-0" onKeyDown={onKeyDown}>
      <SegmentedControl
        label="Commits"
        semantics="current"
        value={tab}
        onChange={go}
        options={[
          {
            value: "changes",
            label: "Changes",
            icon: GitCompareIcon,
            badge: changed,
          },
          { value: "history", label: "History", icon: Clock01Icon },
        ]}
      />
    </div>
  );
}
