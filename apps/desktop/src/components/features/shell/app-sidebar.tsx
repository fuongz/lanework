import {
  Folder02Icon,
  GitCommitIcon,
  InboxIcon,
  ListViewIcon,
  Search01Icon,
  Settings01Icon,
  SquareArrowUp02Icon,
  TimeScheduleIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { Link, useNavigate, useParams } from "@tanstack/react-router";
import { type ReactNode, useEffect, useState } from "react";
import type { Project } from "#/../shared/projects";
import { ConductorsNav } from "#/components/features/conductors/conductors-nav";
import { NotificationBell } from "#/components/features/inbox/notification-center";
import { CommitDialog } from "#/components/features/repo/commit-dialog";
import { GitRailLink } from "#/components/shared/navigation/git-rail-link";
import { RAIL_ROW, RailHover } from "#/components/shared/navigation/rail-hover";
import { FindOnThisMacButton } from "#/components/shared/projects/relink-dialog";
import { SourceFoldersDialog } from "#/components/shared/projects/source-folders-dialog";
import { BranchSwitcher } from "#/components/shared/repo/branch-switcher";
import { commitPlan } from "#/components/shared/repo/commit-plan";
import { Badge } from "#/components/ui/badge";
import { Button } from "#/components/ui/button";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "#/components/ui/context-menu";
import { Kbd } from "#/components/ui/kbd";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "#/components/ui/tooltip";
import { useProjectRoots } from "#/hooks/use-project-folders";
import { useProjectKey } from "#/hooks/use-project-key";
import { cn } from "#/lib/utils";
import { useBoard } from "#/stores/board";
import { useCommandPalette } from "#/stores/command-palette";
import { useGitHubIssues } from "#/stores/github-issues";
import { usePulls } from "#/stores/pulls";
import { useRoutines } from "#/stores/routines";
import { isLocalProject, useSession } from "#/stores/session";
import { useWorktree } from "#/stores/worktree";
import { AgentSessionsNav } from "./agent-sessions-nav";
import { MiniRail } from "./mini-rail";
import { ProjectSwitcher } from "./project-switcher";
import { SyncBanner } from "./sync-banner";
import { useUnseenPulls } from "./use-unseen-pulls";

/**
 * One row of the rail's scroll area.
 *
 * The active look is `settings-nav`'s. The hover is `RailHover`'s one sliding
 * background, not the row's.
 */
const ROW = `${RAIL_ROW} group relative flex h-[30px] items-center gap-2.5 rounded-md px-2 text-[length:calc(13px*var(--lw-font-scale,1))] transition-[background-color,scale] duration-150 ease-out active:scale-[0.98]`;

/** A row outside the scroll area (Settings), which lights on its own. */
const LONE_ROW = `${ROW} [&:not([aria-current])]:hover:bg-rail-hover`;

const ACTIVE = {
  className: "bg-rail-active",
  "aria-current": "page" as const,
};

function SectionLabel({
  children,
  className,
}: {
  children: string;
  className?: string;
}) {
  return (
    <span
      className={cn(
        "text-muted-foreground px-2 pt-4 pb-1 text-[length:calc(11px*var(--lw-font-scale,1))] font-medium tracking-wide uppercase",
        className,
      )}
    >
      {children}
    </span>
  );
}

/**
 * A rail row with Refresh on right click, which reads the row's source again
 * without opening its screen.
 *
 * The wrapper is `contents`, so the row stays the nav's own child for layout
 * and for {@link RailHover}.
 */
function RefreshMenu({
  children,
  onRefresh,
  items,
}: {
  children: ReactNode;
  onRefresh: () => void;
  /** More of the row's actions, drawn under Refresh past a separator. */
  items?: ReactNode;
}) {
  return (
    <ContextMenu>
      <ContextMenuTrigger render={<div className="contents" />}>
        {children}
      </ContextMenuTrigger>
      <ContextMenuContent finalFocus={false}>
        <ContextMenuItem onClick={onRefresh}>Refresh</ContextMenuItem>
        {items && (
          <>
            <ContextMenuSeparator />
            {items}
          </>
        )}
      </ContextMenuContent>
    </ContextMenu>
  );
}

/**
 * The rail: the project, its repository, its agents, and Settings.
 *
 * @param mini The rail folded to its icons.
 * @param onExpand Opens it again, from its sidebar button or from Agents,
 *   whose list only reads open.
 */
export function AppSidebar({
  mini = false,
  onExpand,
}: {
  mini?: boolean;
  onExpand?: () => void;
} = {}) {
  // Read from the URL, not the store. The rail has to draw correctly on the
  // first paint of a deep link, before anything has been fetched, and the URL
  // is the only thing already true at that moment.
  const params = useParams({ strict: false }) as { slug?: string };
  const slug = params.slug;
  const _view = useBoard((state) => state.view);
  const open = useCommandPalette((state) => state.open);
  const session = useSession((state) => state.session);
  // NOTE: Two selectors returning numbers, not one returning `{ additions,
  // deletions }`: a fresh object on every read is a new value to zustand, and
  // the rail would re-render on every store change.
  const added = useWorktree((state) =>
    state.slug === slug && state.state?.kind === "ready"
      ? state.state.files.reduce((sum, file) => sum + file.additions, 0)
      : 0,
  );
  const removed = useWorktree((state) =>
    state.slug === slug && state.state?.kind === "ready"
      ? state.state.files.reduce((sum, file) => sum + file.deletions, 0)
      : 0,
  );
  // History's ↑ rows, counted: what the next push sends.
  const unpushed = useWorktree((state) =>
    state.slug === slug && state.state?.kind === "ready"
      ? state.state.unpushed
      : 0,
  );
  // Whether Commit… has anything to take: the commit box's own rule.
  const canCommit = useWorktree(
    (state) =>
      state.slug === slug &&
      state.state?.kind === "ready" &&
      commitPlan(state.state.files).scope.length > 0,
  );
  const gitBusy = useWorktree((state) => state.busy !== null);
  const [committing, setCommitting] = useState(false);
  const unpushedLabel =
    unpushed === 1
      ? "1 commit not pushed yet"
      : `${unpushed} commits not pushed yet`;
  // New pull requests nobody has looked at, beside Inbox: Pull requests is
  // a tab of it (FE-76, FE-203).
  const unseenPulls = useUnseenPulls(slug);
  const unseenPullsLabel =
    unseenPulls === 1
      ? "1 new pull request"
      : `${unseenPulls} new pull requests`;
  // The terminal's key for this project (the cloud id, or the slug), which
  // the Agents group resumes into.
  const projectKey = useProjectKey(slug);
  const [choosingFolder, setChoosingFolder] = useState(false);
  const activeProject = useBoard((state) =>
    slug ? (state.projects.find((entry) => entry.slug === slug) ?? null) : null,
  );
  const worktreeHasFolder = useWorktree(
    (state) =>
      state.slug === slug &&
      state.state !== null &&
      state.state.kind !== "none" &&
      state.state.kind !== "missing",
  );
  const roots = useProjectRoots(projectKey);
  const noFolder = roots !== null && roots.primary === null;
  const hasFolder = roots ? roots.primary !== null : worktreeHasFolder;
  const navigate = useNavigate();
  const peek = useWorktree((state) => state.peek);
  const onFolderLinked = () => {
    if (slug) void peek(slug);
    void useBoard.getState().hydrate();
  };
  const openChanges = useWorktree((state) => state.open);
  const openHistory = useWorktree((state) => state.openHistory);
  const reloadBoard = useBoard((state) => state.reload);
  const refreshGitHubIssues = useGitHubIssues((state) => state.refresh);
  // Inbox holds the repo's pull requests and its GitHub issues; Refresh
  // reads both. The open list is read even when the Pull requests screen
  // shows another state, so the count beside Inbox is read again with it
  // (FE-76).
  const refreshInbox = (slug: string) => {
    void refreshGitHubIssues(slug);
    const pulls = usePulls.getState();
    if (pulls.slug === slug) void pulls.refresh();
    if (pulls.slug !== slug || pulls.status !== "open")
      void window.desktop?.git.pulls(slug, "open", true).catch(() => {});
  };
  // The Git view's two badges are `git status`'s; its refresh reads the
  // status, the patch and the history.
  const refreshGit = (slug: string) => {
    void openChanges(slug).then(() => openHistory(slug));
  };

  // Read with the board, not when Changes is opened: the badge is the reason
  // to open Changes, so it cannot wait for it. `git status` only (the patch
  // stays the Changes screen's to read), on project change and on focus,
  // never on a timer.
  useEffect(() => {
    if (!slug) return;
    void peek(slug);
    const onFocus = () => void peek(slug);
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [peek, slug]);

  // ⌘N is free on macOS: Electron's default menu binds ⌘W and ⌘Q, never ⌘N,
  // so nothing native swallows this before the window sees it.
  useEffect(() => {
    if (!slug) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== "n" || !(event.metaKey || event.ctrlKey))
        return;
      event.preventDefault();
      void navigate({ to: "/w/$slug/issues/new", params: { slug } });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [navigate, slug]);

  // ⇧⌘A (Ctrl+Shift+A off macOS) opens the project's Assistant (FE-206).
  // Nothing else takes it: the menu binds no ⇧⌘A, and the screens' own
  // handlers listen for other keys (`lib/keybindings.ts`).
  useEffect(() => {
    if (!slug) return;
    const onKey = (event: KeyboardEvent) => {
      if (
        event.key.toLowerCase() !== "a" ||
        !event.shiftKey ||
        event.altKey ||
        !(event.metaKey || event.ctrlKey)
      )
        return;
      event.preventDefault();
      void navigate({ to: "/w/$slug/assistant", params: { slug } });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [navigate, slug]);

  // The orb's seed, not a label (see `AccountOrb`). Empty when the control
  // plane never said who owns this machine: then there is no mark to draw,
  // rather than a mark standing for nobody.
  const accountSeed =
    session?.principal.kind === "machine"
      ? (session.principal.userId ?? "")
      : "";

  // Swapping between the open rail and the icons fades the new one in, so the
  // swap reads as part of the glide; the first paint, at launch, does not
  // fade. Worked out while rendering, not in an effect: a flag set after the
  // swap would draw the new rail fully once, then start its fade from
  // nothing. NOTE: State set during render, not a ref: React redraws at once,
  // before committing, and a discarded render leaves nothing behind.
  const [firstMini] = useState(mini);
  const [swapped, setSwapped] = useState(false);
  if (!swapped && mini !== firstMini) setSwapped(true);

  // Mounted with either rail, so folding it does not drop an open dialog.
  const commitDialog = slug ? (
    <CommitDialog slug={slug} open={committing} onOpenChange={setCommitting} />
  ) : null;
  const folderDialog =
    activeProject && choosingFolder ? (
      <SourceFoldersDialog
        project={activeProject}
        open
        onOpenChange={(next) => !next && setChoosingFolder(false)}
        onSaved={onFolderLinked}
      />
    ) : null;

  if (mini)
    return (
      <>
        <MiniRail
          slug={slug}
          accountSeed={accountSeed}
          projectSwitcher={<ProjectSwitcher compact />}
          assistant={
            projectKey && slug ? (
              <ConductorsNav
                project={projectKey}
                slug={slug}
                hasFolder={hasFolder}
                row={ROW}
                active={ACTIVE.className}
                mini
                part="assistant"
              />
            ) : null
          }
          agents={
            projectKey && slug ? (
              <>
                {noFolder && activeProject && (
                  <Tooltip>
                    <TooltipTrigger
                      render={
                        <button
                          type="button"
                          aria-label="No folder on this Mac"
                          onClick={() => setChoosingFolder(true)}
                          className="text-muted-foreground hover:bg-rail-hover hover:text-foreground grid size-9 shrink-0 place-items-center rounded-lg transition-colors duration-150"
                        />
                      }
                    >
                      <HugeiconsIcon
                        icon={Folder02Icon}
                        className="size-4"
                        strokeWidth={1.5}
                        aria-hidden="true"
                      />
                    </TooltipTrigger>
                    <TooltipContent side="right">
                      No folder on this Mac
                    </TooltipContent>
                  </Tooltip>
                )}
                <ConductorsNav
                  project={projectKey}
                  slug={slug}
                  hasFolder={hasFolder}
                  row={ROW}
                  active={ACTIVE.className}
                  mini
                />
                <AgentSessionsNav
                  project={projectKey}
                  slug={slug}
                  hasFolder={hasFolder}
                  row={ROW}
                  active={ACTIVE.className}
                  mini
                />
              </>
            ) : null
          }
          onExpand={() => onExpand?.()}
          appear={swapped}
        />
        {commitDialog}
        {folderDialog}
      </>
    );

  return (
    <aside
      className={`app-sidebar flex gap-1 min-h-0 flex-1 flex-col px-2.5 ${swapped ? "motion-safe:animate-in motion-safe:fade-in-0 duration-200" : ""}`}
    >
      <div aria-hidden="true" className="app-sidebar-drag" />
      {/* Codex-style sidebar header: project title dropdown on the left,
          notification bell + search icon on the right (FE-251/D1, D3). */}
      <TooltipProvider delay={300}>
        <div className="flex h-9 shrink-0 items-center gap-1 pt-0.5">
          <div className="rail-project-switcher min-w-0 flex-1">
            <ProjectSwitcher />
          </div>
          <div className="flex shrink-0 items-center gap-0.5">
            <NotificationBell slug={slug} side="bottom" align="start" />
            <Tooltip>
              <TooltipTrigger
                render={
                  <button
                    type="button"
                    onClick={open}
                    aria-label="Search"
                    className="text-muted-foreground hover:bg-rail-hover hover:text-foreground grid size-6 place-items-center rounded-md transition-colors duration-150"
                  />
                }
              >
                <HugeiconsIcon
                  icon={Search01Icon}
                  className="size-4"
                  strokeWidth={1.6}
                  aria-hidden="true"
                />
              </TooltipTrigger>
              <TooltipContent
                side="bottom"
                className="flex items-center gap-1.5"
              >
                <span>Search</span>
                <Kbd>⌘K</Kbd>
              </TooltipContent>
            </Tooltip>
          </div>
        </div>
      </TooltipProvider>

      {/* - `overflow-x-hidden`: nothing in the rail may scroll it sideways; a
            row too wide for it truncates instead.
          - Pulled into the rail's right padding, so the scrollbar sits on the
            window's edge rather than 10px in from it. The gutter is kept
            stable: the 10px bar (app.css) always takes the padding it
            replaces, and the rows line up with Search and Settings whether
            the list overflows or not. */}
      <RailHover className="-mr-2.5 min-h-0 flex-1 overflow-x-hidden overflow-y-auto [scrollbar-gutter:stable]">
        {slug && (
          <nav aria-label="Project" className="flex flex-col gap-0.5">
            {/* The row takes the label's vertical padding, so the label and
                the branch button share one box and centre on each other.
                Bottom-aligned, the text sits below the pill's middle. */}
            <div className="flex min-w-0 items-center justify-between gap-2 pt-4 pb-1 pr-1">
              <SectionLabel className="shrink-0 py-0">Project</SectionLabel>
              <BranchSwitcher slug={slug} />
            </div>
            {/* The project's Assistant (FE-206): the one conductor the user
                talks to every day, first in the project. */}
            {projectKey && (
              <ConductorsNav
                project={projectKey}
                slug={slug}
                hasFolder={hasFolder}
                row={ROW}
                active={ACTIVE.className}
                part="assistant"
              />
            )}
            <RefreshMenu onRefresh={() => void reloadBoard()}>
              <Link
                to="/w/$slug/issues"
                params={{ slug }}
                // NOTE: The filters are cleared on the way in. "Issues" has to
                // mean every issue; a rail entry that silently kept the last
                // category filter would show a board that is missing work with
                // no visible reason why.
                search={{}}
                className={ROW}
                // Active on an open issue too, which opens under this path.
                activeOptions={{ includeSearch: false }}
                activeProps={ACTIVE}
              >
                <HugeiconsIcon
                  icon={ListViewIcon}
                  className="text-muted-foreground group-[[aria-current]]:text-foreground size-4 shrink-0"
                  strokeWidth={1.5}
                  aria-hidden="true"
                />
                <span className="min-w-0 truncate">Issues</span>
              </Link>
            </RefreshMenu>
            {/* Everything from GitHub for this project's repo: its pull
                requests and its issues, as two tabs (FE-203). */}
            <RefreshMenu onRefresh={() => refreshInbox(slug)}>
              <Link
                to="/w/$slug/inbox"
                params={{ slug }}
                className={ROW}
                // Active on either tab and on anything open under them.
                activeOptions={{ includeSearch: false }}
                activeProps={ACTIVE}
              >
                <HugeiconsIcon
                  icon={InboxIcon}
                  className="text-muted-foreground group-[[aria-current]]:text-foreground size-4 shrink-0"
                  strokeWidth={1.5}
                  aria-hidden="true"
                />
                <span className="min-w-0 truncate">Inbox</span>
                {unseenPulls > 0 && (
                  <Badge
                    role="img"
                    aria-label={unseenPullsLabel}
                    title={unseenPullsLabel}
                    className="ml-auto h-4 min-w-4 rounded-[4px] bg-accent-brand px-1 text-[length:calc(10px*var(--lw-font-scale,1))] leading-none text-accent-brand-foreground tabular-nums"
                  >
                    <span aria-hidden="true">
                      {unseenPulls > 99 ? "99+" : unseenPulls}
                    </span>
                  </Badge>
                )}
              </Link>
            </RefreshMenu>
            {/* The repository: one entry for the Git view, Changes and
                History its tabs (FE-130/D4). Both badges stay: what the
                working tree changes, and what the next push sends. Refresh
                reads both. */}
            <RefreshMenu
              onRefresh={() => refreshGit(slug)}
              items={
                canCommit || unpushed > 0 ? (
                  <>
                    {canCommit && (
                      <ContextMenuItem
                        disabled={gitBusy}
                        onClick={() => setCommitting(true)}
                      >
                        Commit…
                      </ContextMenuItem>
                    )}
                    {unpushed > 0 && (
                      <ContextMenuItem
                        disabled={gitBusy}
                        onClick={() => void useWorktree.getState().sync("push")}
                      >
                        Push
                        <span className="text-muted-foreground ml-auto pl-4 text-xs tabular-nums">
                          ↑{unpushed}
                        </span>
                      </ContextMenuItem>
                    )}
                  </>
                ) : null
              }
            >
              <GitRailLink
                slug={slug}
                className={ROW}
                activeClassName={ACTIVE.className}
              >
                <HugeiconsIcon
                  icon={GitCommitIcon}
                  className="text-muted-foreground group-[[aria-current]]:text-foreground size-4 shrink-0"
                  strokeWidth={1.5}
                  aria-hidden="true"
                />
                <span className="min-w-0 truncate">Commits</span>
                {(added > 0 || removed > 0 || unpushed > 0) && (
                  <span className="ml-auto flex shrink-0 items-center gap-2 text-xs tabular-nums">
                    {(added > 0 || removed > 0) && (
                      <span>
                        {added > 0 && (
                          <span className="text-emerald-600 dark:text-emerald-400">
                            +{added}
                          </span>
                        )}
                        {added > 0 && removed > 0 && " "}
                        {removed > 0 && (
                          <span className="text-rose-600 dark:text-rose-400">
                            −{removed}
                          </span>
                        )}
                      </span>
                    )}
                    {unpushed > 0 && (
                      <span
                        role="img"
                        aria-label={unpushedLabel}
                        title={unpushedLabel}
                        className="flex items-center gap-1 text-blue-600 dark:text-blue-400"
                      >
                        <HugeiconsIcon
                          icon={SquareArrowUp02Icon}
                          className="size-3.5"
                          strokeWidth={1.8}
                          aria-hidden="true"
                        />
                        {unpushed > 1 && (
                          <span aria-hidden="true">{unpushed}</span>
                        )}
                      </span>
                    )}
                  </span>
                )}
              </GitRailLink>
            </RefreshMenu>
            {/* The working tree itself, as an editor's explorer. */}
            <Link
              to="/w/$slug/files"
              params={{ slug }}
              className={ROW}
              activeProps={ACTIVE}
            >
              <HugeiconsIcon
                icon={Folder02Icon}
                className="text-muted-foreground group-[[aria-current]]:text-foreground size-4 shrink-0"
                strokeWidth={1.5}
                aria-hidden="true"
              />
              <span className="min-w-0 truncate">Files</span>
            </Link>
            {/* Agents run on a schedule (FE-99). Right click: Refresh and
                New routine. */}
            <RefreshMenu
              onRefresh={() => void useRoutines.getState().open(slug)}
              items={
                <ContextMenuItem
                  onClick={() => {
                    // NOTE: Point the store at this project first: the
                    // layout's own `open` keeps the editor only for the slug
                    // it already has.
                    const routines = useRoutines.getState();
                    void routines.open(slug);
                    routines.openEditor({ kind: "new" });
                    void navigate({
                      to: "/w/$slug/routines",
                      params: { slug },
                    });
                  }}
                >
                  New routine
                </ContextMenuItem>
              }
            >
              <Link
                to="/w/$slug/routines"
                params={{ slug }}
                className={ROW}
                activeProps={ACTIVE}
              >
                <HugeiconsIcon
                  icon={TimeScheduleIcon}
                  className="text-muted-foreground group-[[aria-current]]:text-foreground size-4 shrink-0"
                  strokeWidth={1.5}
                  aria-hidden="true"
                />
                <span className="min-w-0 truncate">Routines</span>
              </Link>
            </RefreshMenu>
          </nav>
        )}
        {noFolder && activeProject && (
          <NoFolderNote
            project={activeProject}
            onChoose={() => setChoosingFolder(true)}
            onFound={onFolderLinked}
          />
        )}
        {/* Conductors (FE-95/D2): under Project, above Pinned and
            Running. */}
        {projectKey && slug && (
          <ConductorsNav
            project={projectKey}
            slug={slug}
            hasFolder={hasFolder}
            row={ROW}
            active={ACTIVE.className}
          />
        )}
        {projectKey && slug && (
          <AgentSessionsNav
            project={projectKey}
            slug={slug}
            // The group shows for a project with a folder even before its
            // first conversation, so its + has somewhere to live (FE-25/D3).
            hasFolder={hasFolder}
            row={ROW}
            active={ACTIVE.className}
          />
        )}
      </RailHover>

      {/* FE-122: a local project's invitation to sync, above Settings. */}
      <SyncBanner slug={slug} />

      <div className="flex shrink-0 items-center py-2">
        <Link
          to="/settings"
          aria-keyshortcuts="Meta+Comma"
          className={`${LONE_ROW} min-w-0 flex-1`}
        >
          <HugeiconsIcon
            icon={Settings01Icon}
            className="text-muted-foreground size-4 shrink-0"
            strokeWidth={1.5}
            aria-hidden="true"
          />
          <span className="min-w-0 truncate">Settings</span>
        </Link>
      </div>
      {commitDialog}
      {folderDialog}
    </aside>
  );
}

function NoFolderNote({
  project,
  onChoose,
  onFound,
}: {
  project: Project;
  onChoose: () => void;
  onFound: () => void;
}) {
  const isCloud = Boolean(project.id) && !isLocalProject(project);
  return (
    <div className="bg-background border-border mx-1 my-1.5 flex flex-col gap-3 rounded-xl border p-3 shadow-xs">
      <div className="flex items-start gap-2">
        <HugeiconsIcon
          icon={Folder02Icon}
          className="text-tone-amber mt-0.5 size-4 shrink-0"
          strokeWidth={1.8}
          aria-hidden="true"
        />
        <div className="min-w-0 flex-1">
          <p className="text-foreground text-[length:calc(13px*var(--lw-font-scale,1))] leading-snug font-medium">
            No folder on this Mac
          </p>
          <p className="text-muted-foreground mt-0.5 text-xs leading-relaxed text-pretty">
            The Assistant, conductors and sessions run in a local folder.
          </p>
        </div>
      </div>
      <div className="flex flex-col gap-1.5">
        <Button size="sm" onClick={onChoose}>
          Choose folder
        </Button>
        {isCloud && (
          <FindOnThisMacButton
            slug={project.slug}
            label="Find on this Mac"
            onApplied={onFound}
          />
        )}
      </div>
    </div>
  );
}
