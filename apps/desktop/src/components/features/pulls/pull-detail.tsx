import {
  ArrowExpand01Icon,
  ExternalLinkIcon,
  GitPullRequestIcon,
  SidebarLeft01Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useNavigate, useParams, useSearch } from "@tanstack/react-router";
import { useEffect } from "react";
import { usePanelRef } from "react-resizable-panels";
import {
  DocumentSkeleton,
  SplitSkeleton,
} from "#/components/shared/loading/skeletons";
import {
  WINDOW_TITLE,
  WindowTitlebar,
} from "#/components/shared/navigation/window-titlebar";
import { MergeControl } from "#/components/shared/pulls/merge-control";
import { Alert, AlertDescription } from "#/components/ui/alert";
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "#/components/ui/resizable";
import { usePersistedLayout } from "#/hooks/use-persisted-layout";
import type { PullView } from "#/lib/pull-search";
import { cn } from "#/lib/utils";
import { useLayout } from "#/stores/layout";
import { diffSource, usePulls } from "#/stores/pulls";
import { CommitPicker } from "./commit-picker";
import { DiffView } from "./diff-view";
import { FilesPanel } from "./file-tree";
import { PullChecksTab, PullCommits } from "./pull-commits";
import { PullSummary } from "./pull-summary";
import { PullTabs } from "./pull-tabs";
import { ReviewPopover } from "./review-popover";

/**
 * The screen's name in the window's title bar, until a pull request has a
 * title to put there. `PullsEmpty` draws the same one.
 *
 * Rendered by the pane, not by `PullsLayout`: the bar holds one header, and
 * an open pull request's replaces this rather than standing beside it.
 */
function PullsTitlebar() {
  return (
    <WindowTitlebar>
      <h1 className={WINDOW_TITLE}>Pull requests</h1>
    </WindowTitlebar>
  );
}

/**
 * One pull request: what it is, and what changed in it.
 *
 * The review controls are PR-level (approve, request changes, comment), and
 * nothing here writes to the branch. Line comments need a position model
 * this app does not have, so the screen does not offer them.
 */
export function PullDetail() {
  const { slug, number } = useParams({
    from: "/_app/w/$slug/inbox/pulls/$number",
  });
  const navigate = useNavigate({ from: "/w/$slug/inbox/pulls/$number" });
  // Absent means `summary`; see `parsePullDetailSearch`.
  const view: PullView =
    useSearch({ from: "/_app/w/$slug/inbox/pulls/$number" }).view ?? "summary";
  const focusMode = useLayout((state) => state.focusMode);
  const toggleFocusMode = useLayout((state) => state.toggleFocusMode);
  const parsed = Number(number);
  const detail = usePulls((state) => state.detail);
  const loading = usePulls((state) => state.detailLoading);
  const error = usePulls((state) => state.detailError);
  const openPull = usePulls((state) => state.openPull);
  /**
   * Whether the file tree shares the pane with the diff.
   *
   * - In the store, not this component: {@link FilesPanel} reads it too.
   * - Open by default, and closable. It makes a forty-file review navigable,
   *   but its 240px come out of the diff, so a reviewer reading one long file
   *   has to be able to put it away.
   */
  const filesOpen = usePulls((state) => state.filesOpen);
  const toggleFiles = usePulls((state) => state.toggleFiles);
  const setFilesOpen = usePulls((state) => state.setFilesOpen);
  const commit = usePulls((state) => state.commit);
  const filesRef = usePanelRef();
  const { defaultLayout, onLayoutChanged } = usePersistedLayout(
    // A new key since the tree moved to the left (the saved sizes are by
    // position, and the old ones would give the diff the tree's width).
    "lanework:pull-detail-v2",
    ["files", "diff"],
  );
  const commitDiff = usePulls((state) => state.commitDiff);
  const commits = usePulls((state) => state.commits);
  const activity = usePulls((state) => state.activity);
  const selectCommit = usePulls((state) => state.selectCommit);
  const commitDiffError = usePulls((state) => state.commitDiffError);

  // NOTE: Waits for the store to be on this project. `openPull` reads the
  // store's slug, which the list layout sets after this pane mounts on a
  // direct link; calling it earlier does nothing and leaves the pane blank.
  const storeSlug = usePulls((state) => state.slug);
  useEffect(() => {
    if (slug && storeSlug === slug && Number.isInteger(parsed) && parsed > 0)
      void openPull(parsed);
  }, [openPull, parsed, slug, storeSlug]);

  /**
   * Whether the tree is on screen right now.
   *
   * Two different conditions: `filesOpen` is what the person chose, and
   * `view === "code"` is whether a tree means anything here (beside the
   * summary it navigates nothing). Derived rather than written back, so
   * reading the summary does not erase their choice about the diff.
   */
  const showFiles = filesOpen && view === "code";

  // The store stays the source of truth for that choice, so the toggle in
  // the diff row keeps working; this only makes the panel agree with it.
  useEffect(() => {
    const panel = filesRef.current;
    if (!panel) return;
    if (showFiles && panel.isCollapsed()) panel.expand();
    if (!showFiles && !panel.isCollapsed()) panel.collapse();
  }, [showFiles, filesRef]);

  // The screen's name stays in the header until this pull request has a
  // title to put there, so it is never blank while one loads.
  if (error)
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <PullsTitlebar />
        <div className="flex flex-1 items-start justify-center p-8">
          <p className="text-destructive max-w-prose text-xs/relaxed">
            {error}
          </p>
        </div>
      </div>
    );

  // Before the read starts too, not only while `loading`: the first render
  // comes before the effect that opens the pull request.
  if (!detail || (loading && detail.pull.number !== parsed))
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <PullsTitlebar />
        <SplitSkeleton label="Loading the pull request" />
      </div>
    );

  const { pull } = detail;
  // NOTE: The same function the file tree calls. Two answers to "which files
  // are on screen" would be a tree listing the pull request while the diff
  // shows one commit.
  const source = diffSource(commit, commitDiff, detail);

  return (
    <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
      {/* Two rows with different jobs. The top row is about the pull
          request: its name, and which half of it is on screen. The row under
          it is about the diff (where it came from, what is shown), so it is
          drawn only when a diff is on screen. In one row, the diff's facts
          sat among the controls and read as one.

          The top row is the pane's header (FE-58, FE-144), as Codex draws a
          thread's header. */}
      <WindowTitlebar>
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <HugeiconsIcon
            icon={GitPullRequestIcon}
            className="size-4 shrink-0 text-emerald-600 dark:text-emerald-400"
            strokeWidth={1.8}
            aria-hidden="true"
          />
          <h1 className={WINDOW_TITLE} title={pull.title}>
            {pull.title}
          </h1>
          {/* Beside the name it opens, not among the merge controls. */}
          <a
            href={pull.url}
            target="_blank"
            rel="noreferrer"
            aria-label="Open on GitHub"
            title="Open on GitHub"
            className="hover:bg-foreground/[0.06] window-no-drag flex size-6 shrink-0 items-center justify-center rounded-md transition-colors"
          >
            <HugeiconsIcon
              icon={ExternalLinkIcon}
              className="text-muted-foreground size-3.5"
              strokeWidth={1.8}
              aria-hidden="true"
            />
          </a>
        </div>

        <div className="window-no-drag flex shrink-0 items-center justify-end gap-2">
          {/* Open pull requests only: a verdict on merged or closed work
              cannot change what shipped. A plain comment stays possible on
              Overview, since people ask about merged work all the time. */}
          {pull.state === "open" && (
            <ReviewPopover number={pull.number} authored={pull.authored} />
          )}
          <MergeControl
            key={`${slug}/${pull.number}`}
            detail={detail}
            compact
          />
          {/* Collapses the project rail and the pull request list, which
              sit in two panel groups (see `stores/layout.ts`). A shortcut for
              two drags, not a mode with rules of its own. */}
          <button
            type="button"
            aria-pressed={focusMode}
            aria-label={focusMode ? "Show the other panels" : "Focus the diff"}
            title={focusMode ? "Show the other panels" : "Focus the diff"}
            onClick={toggleFocusMode}
            className={cn(
              "hover:bg-foreground/[0.06] flex size-6 items-center justify-center rounded-md transition-colors",
              focusMode && "bg-foreground/[0.07]",
            )}
          >
            <HugeiconsIcon
              icon={ArrowExpand01Icon}
              className="text-muted-foreground size-3.5"
              strokeWidth={1.8}
              aria-hidden="true"
            />
          </button>
        </div>
      </WindowTitlebar>

      <PullTabs
        value={view}
        counts={{
          commits: commits?.length ?? null,
          checks:
            activity?.number === pull.number
              ? activity.checks.checks.length
              : null,
          code: pull.changedFiles,
        }}
        onChange={(value) =>
          void navigate({
            to: ".",
            // NOTE: An updater, not a literal. This route's search inherits
            // the list's `tab` and `status` from the parent; a plain object
            // drops them, and switching tab would reset which pull requests
            // the list beside it shows.
            search: (prev) => ({
              ...prev,
              view: value === "summary" ? undefined : value,
            }),
            // Not `replace`: Back should undo the switch, which is why the
            // tab is in the URL, rather than leave the pull request.
          })
        }
      />

      {view === "summary" ? (
        <PullSummary detail={detail} />
      ) : view === "commits" ? (
        <PullCommits
          number={pull.number}
          onOpen={(sha) => {
            void selectCommit(sha);
            void navigate({
              to: ".",
              search: (prev) => ({ ...prev, view: "code" }),
            });
          }}
        />
      ) : view === "checks" ? (
        <PullChecksTab number={pull.number} />
      ) : (
        /* A group inside the detail pane, so the file tree starts below the
           tabs, level with the row that describes the diff. The tree is on
           the left, where a code editor keeps its explorer. */
        <ResizablePanelGroup
          id="lanework:pull-detail-v2"
          defaultLayout={defaultLayout}
          onLayoutChanged={onLayoutChanged}
        >
          <ResizablePanel
            id="files"
            panelRef={filesRef}
            defaultSize="240px"
            minSize="12%"
            maxSize="35%"
            collapsible
            collapsedSize="0px"
            groupResizeBehavior="preserve-pixel-size"
            disabled={!showFiles}
            // Dragging the handle onto the edge is the same act as pressing
            // the toggle, so it reports back and the two never disagree.
            //
            // NOTE: Only while the diff is on screen. Switching to the summary
            // collapses this panel too, and reporting that back would record
            // "closed the file tree" for someone who read a description.
            onResize={(size) => {
              if (view !== "code") return;
              const collapsed = size.asPercentage <= 0.01;
              if (collapsed === filesOpen) setFilesOpen(!collapsed);
            }}
          >
            {showFiles && <FilesPanel />}
          </ResizablePanel>
          <ResizableHandle
            aria-label="Resize file tree"
            disabled={!showFiles}
          />
          <ResizablePanel id="diff" minSize="45%">
            <div className="border-sidebar-border flex h-9 shrink-0 items-center gap-2 border-b px-3">
              {/* A breadcrumb rather than two badges with an arrow between
                  them: `head › base` is one fact, where this change is
                  going. */}
              <nav
                aria-label="Branches"
                className="text-muted-foreground flex min-w-0 items-center gap-1.5 text-xs"
              >
                <span className="truncate font-mono" title={pull.headRef}>
                  {pull.headRef}
                </span>
                <span aria-hidden="true">›</span>
                <span className="truncate font-mono" title={pull.baseRef}>
                  {pull.baseRef}
                </span>
              </nav>
              <div className="ml-auto flex shrink-0 items-center gap-1">
                <CommitPicker number={pull.number} />
                <button
                  type="button"
                  aria-expanded={filesOpen}
                  aria-label={filesOpen ? "Hide file tree" : "Show file tree"}
                  title={filesOpen ? "Hide file tree" : "Show file tree"}
                  onClick={toggleFiles}
                  className={cn(
                    "hover:bg-foreground/[0.06] flex size-6 items-center justify-center rounded-md transition-colors",
                    filesOpen && "bg-foreground/[0.07]",
                  )}
                >
                  <HugeiconsIcon
                    icon={SidebarLeft01Icon}
                    className="text-muted-foreground size-3.5"
                    strokeWidth={1.8}
                    aria-hidden="true"
                  />
                </button>
              </div>
            </div>

            {/* NOTE: No `overflow-y-auto` here. The diff viewer virtualizes
                and owns its scrolling; a second scroller leaves it no
                viewport to measure, and it renders every line of every
                file. */}
            <div className="flex min-h-0 flex-1 flex-col">
              {/* Said out loud when the file list stopped at its cap. A
                  partial diff that looks complete is how someone approves a
                  change they never saw. */}
              {detail.truncated && (
                <Alert variant="warning" className="m-2 w-auto shrink-0">
                  <AlertDescription>
                    This pull request touches more files than this view loads.
                    Open it on GitHub to see the rest.
                  </AlertDescription>
                </Alert>
              )}
              {commitDiffError !== null && (
                <Alert variant="danger" className="m-2 w-auto shrink-0">
                  <AlertDescription>{commitDiffError}</AlertDescription>
                </Alert>
              )}
              {/* NOTE: Keyed by what it shows. `CodeView` keeps per-item fold
                  state; another commit's files under the same identity
                  inherit folds from a different diff. */}
              {source ? (
                <DiffView
                  key={commit ?? "pull"}
                  slug={slug}
                  files={source.files}
                  headSha={source.headSha}
                  baseSha={source.baseSha}
                />
              ) : (
                commitDiffError === null && (
                  <DocumentSkeleton label="Loading that commit" code />
                )
              )}
            </div>
          </ResizablePanel>
        </ResizablePanelGroup>
      )}
    </div>
  );
}
