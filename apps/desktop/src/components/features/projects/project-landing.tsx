import {
  Add01Icon,
  CheckListIcon,
  Folder01Icon,
  RefreshIcon,
  Search01Icon,
  Settings01Icon,
  Sorting05Icon,
  UserGroupIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Project } from "#/../shared/projects";
import { listedProjects } from "#/components/shared/auth/local-mode.utils";
import { ProjectListSkeleton } from "#/components/shared/board/skeletons";
import { ErrorState } from "#/components/shared/common/error-state";
import logo from "#/components/shared/common/lanework-logo.png";
import { RAIL_ROW, RailHover } from "#/components/shared/navigation/rail-hover";
import { CreateProjectDialog } from "#/components/shared/projects/create-project-dialog";
import {
  buildProjectEntries,
  filterProjects,
  foldText,
  handleProjectListKeyDown,
  keyOfProject,
  ProjectGroupSection,
  ProjectRowContent,
  sortProjects,
  useProjectRunningAgents,
} from "#/components/shared/projects/project-list";
import { Button } from "#/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "#/components/ui/dropdown-menu";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "#/components/ui/empty";
import { Popover, PopoverContent } from "#/components/ui/popover";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "#/components/ui/tooltip";
import { readProjectRoots } from "#/hooks/use-project-folders";
import { useBoard } from "#/stores/board";
import { useLastConversation } from "#/stores/last-conversation";
import { useOpenProject } from "#/stores/last-route";
import { type ProjectSort, usePreferences } from "#/stores/preferences";
import { useSession } from "#/stores/session";

/**
 * The app's front door, which nobody should ever see for long.
 *
 * It redirects to the remembered project rather than asking which one. Main
 * wrote the choice down, so a picker here would ask a question the app can
 * answer, on every launch.
 */
export function ProjectLanding() {
  const session = useSession((state) => state.session);
  const principal = session?.principal;
  // A new identity gets a fresh board, even if the auth gate never unmounted.
  const identity =
    principal?.kind === "machine"
      ? `${session?.apiUrl}:${principal.userId}:${principal.machineId}`
      : (principal?.kind ?? "anonymous");
  return <Landing key={identity} />;
}

/** What a project gives, in the order a new user meets it. */
const FIRST_STEPS = [
  {
    icon: Folder01Icon,
    title: "Point it at a folder",
    text: "Any repository on this Mac. Lanework works in it where it is.",
  },
  {
    icon: UserGroupIcon,
    title: "Run agents side by side",
    text: "Claude Code, Codex and OpenCode, each in its own session.",
  },
  {
    icon: CheckListIcon,
    title: "Review what they did",
    text: "Approve the plan on a card first, check the proof after.",
  },
] as const;

/** The first-run screen's small links under the steps. */
const QUIET_ACTION =
  "text-muted-foreground hover:text-foreground focus-visible:ring-accent-brand flex h-7 items-center gap-1.5 rounded-md px-1.5 text-xs outline-none transition-colors focus-visible:ring-2";

/**
 * A new install's first screen: the only thing to do is make a project.
 *
 * The shell hides its rail, search and switcher here (`AppShell`'s
 * `firstRun`), so this continues the welcome flow's look: the logo, one
 * headline, one action. The steps under it say what a project is for, in
 * place of a description nobody can act on.
 */
function FirstProject({
  onCreate,
  onRetry,
}: {
  onCreate: () => void;
  /** Asks again: a synced account may get its projects from another machine. */
  onRetry: () => void;
}) {
  return (
    <div className="animate-in fade-in-0 slide-in-from-bottom-2 flex flex-col items-center gap-8 text-center duration-300 ease-out motion-reduce:animate-none">
      <img
        src={logo}
        alt=""
        className="size-14 select-none"
        draggable={false}
      />
      <div className="flex flex-col items-center gap-2">
        <h1 className="text-[length:calc(22px*var(--lw-font-scale,1))] leading-tight font-semibold tracking-tight">
          No projects yet
        </h1>
        <p className="text-muted-foreground max-w-xs text-[length:calc(13px*var(--lw-font-scale,1))] leading-relaxed text-balance">
          A project is a folder on this Mac and the board its agents work from.
        </p>
      </div>
      {/* The create control itself, not a pointer at the switcher: on an
          empty install making a project is the only thing to do. */}
      <Button size="lg" className="h-9 w-full" onClick={onCreate}>
        <HugeiconsIcon icon={Add01Icon} strokeWidth={2} aria-hidden="true" />
        Create your first project
      </Button>
      <ol
        aria-label="What a project gives you"
        className="border-border/70 flex w-full flex-col gap-4 rounded-xl border p-4 text-left"
      >
        {FIRST_STEPS.map((step) => (
          <li key={step.title} className="flex items-start gap-3">
            <span className="bg-foreground/[0.05] text-muted-foreground grid size-7 shrink-0 place-items-center rounded-md">
              <HugeiconsIcon
                icon={step.icon}
                className="size-4"
                strokeWidth={1.6}
                aria-hidden="true"
              />
            </span>
            <span className="flex min-w-0 flex-col gap-0.5">
              <span className="text-[length:calc(13px*var(--lw-font-scale,1))] leading-5 font-medium">
                {step.title}
              </span>
              <span className="text-muted-foreground text-xs leading-relaxed">
                {step.text}
              </span>
            </span>
          </li>
        ))}
      </ol>
      <div className="flex items-center gap-4">
        <Link to="/settings" className={QUIET_ACTION}>
          <HugeiconsIcon
            icon={Settings01Icon}
            className="size-3.5"
            strokeWidth={1.6}
            aria-hidden="true"
          />
          Settings
        </Link>
        <button type="button" onClick={onRetry} className={QUIET_ACTION}>
          <HugeiconsIcon
            icon={RefreshIcon}
            className="size-3.5"
            strokeWidth={1.6}
            aria-hidden="true"
          />
          Try again
        </button>
      </div>
    </div>
  );
}

function Landing() {
  const [creating, setCreating] = useState(false);
  const ready = useBoard((state) => state.ready);
  const projects = useBoard((state) => state.projects);
  const active = useBoard((state) => state.active);
  const error = useBoard((state) => state.error);
  const hydrate = useBoard((state) => state.hydrate);
  const navigate = useNavigate();

  useEffect(() => {
    void hydrate();
  }, [hydrate]);

  // NOTE: ONLY the remembered project, never `projects[0]`. Main clears the
  // saved selection when that project stops existing, and falling back to
  // whichever is first would drop somebody into a different project's board
  // with nothing on screen saying so. No selection is a question, not a
  // default.
  const target = active?.slug;
  useEffect(() => {
    if (!ready || !target) return;
    const conversation = useLastConversation.getState().bySlug[target];
    if (conversation) {
      void navigate({
        to: "/w/$slug/agents/chat/$conversation",
        params: { slug: target, conversation },
        replace: true,
      });
      return;
    }
    void navigate({
      to: "/w/$slug/issues",
      params: { slug: target },
      search: {},
      replace: true,
    });
  }, [navigate, ready, target]);

  return (
    <div className="flex min-h-0 flex-1 flex-col items-center overflow-y-auto p-10">
      <div className="my-auto w-full max-w-md">
        {!ready ? (
          <ProjectListSkeleton />
        ) : error ? (
          <ErrorState
            title="Could not load your projects"
            message={error}
            onRetry={() => void hydrate()}
          />
        ) : target ? (
          <p
            role="status"
            className="text-muted-foreground text-center text-sm"
          >
            Opening your project…
          </p>
        ) : projects.length > 0 ? (
          <ProjectPicker
            onCreate={() => setCreating(true)}
            onRefresh={() => void hydrate()}
          />
        ) : (
          <FirstProject
            onCreate={() => setCreating(true)}
            onRetry={() => void hydrate()}
          />
        )}
      </div>
      <CreateProjectDialog
        open={creating}
        onOpenChange={setCreating}
        onCreated={(slug) =>
          void navigate({
            to: "/w/$slug/issues",
            params: { slug },
            search: {},
            replace: true,
          })
        }
      />
    </div>
  );
}

/**
 * The project picker shown when the user has projects but no remembered active
 * project to redirect into. Shares row, grouping, and sort logic with the
 * sidebar switcher.
 */
function ProjectPicker({
  onCreate,
  onRefresh,
}: {
  onCreate: () => void;
  onRefresh: () => void;
}) {
  const [query, setQuery] = useState("");
  const search = useRef<HTMLInputElement>(null);
  const searchRow = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const resultsList = useRef<HTMLDivElement>(null);
  const allProjects = useBoard((state) => state.projects);
  const active = useBoard((state) => state.active);
  const projects = useMemo(
    () => listedProjects(allProjects, active?.id ?? null),
    [allProjects, active?.id],
  );
  const sort = usePreferences((state) => state.projectSort);
  const setSort = usePreferences((state) => state.setProjectSort);
  const grouping = usePreferences((state) => state.groupProjects);
  const collapsed = usePreferences((state) => state.collapsedNamespaces);
  const setCollapsed = usePreferences((state) => state.setNamespaceCollapsed);
  const pins = usePreferences((state) => state.pinnedProjects);
  const openProject = useOpenProject();
  const { runningIn, refreshAll } = useProjectRunningAgents();
  // `undefined` until `readProjectRoots` answers; `string` is the primary
  // folder path, `null` means no folder on this Mac.
  const [rootsByKey, setRootsByKey] = useState<Record<string, string | null>>(
    {},
  );

  useEffect(() => {
    search.current?.focus();
  }, []);

  useEffect(() => {
    refreshAll(projects);
  }, [projects, refreshAll]);

  useEffect(() => {
    let alive = true;
    for (const project of projects) {
      const key = keyOfProject(project);
      void readProjectRoots(key).then((roots) => {
        if (!alive) return;
        setRootsByKey((prev) =>
          prev[key] === roots.primary
            ? prev
            : { ...prev, [key]: roots.primary },
        );
      });
    }
    return () => {
      alive = false;
    };
  }, [projects]);

  const hasAgents = (project: Project) => runningIn(project).length > 0;
  const sortedProjects = sortProjects(projects, sort, hasAgents);
  const needle = foldText(query.trim());
  const hasQuery = needle !== "";
  const shownProjects = hasQuery
    ? filterProjects(sortedProjects, query)
    : sortedProjects;
  const pinned = new Set(pins);
  const allEntries = buildProjectEntries(sortedProjects, {
    pinned,
    grouping,
    sort,
    hasAgents,
  });
  const filteredEntries = hasQuery
    ? buildProjectEntries(shownProjects, {
        pinned,
        grouping,
        sort,
        hasAgents,
      })
    : [];
  const firstMatch =
    filteredEntries[0]?.kind === "project"
      ? filteredEntries[0].project
      : filteredEntries[0]?.projects[0];

  const renderRow = (project: Project, label: string) => {
    const key = keyOfProject(project);
    const root = rootsByKey[key];
    const subtitle =
      root === undefined
        ? null
        : root === null
          ? "No folder on this Mac"
          : root;
    return (
      <button
        key={project.slug}
        type="button"
        role="option"
        aria-selected={false}
        onClick={() => openProject(project.slug)}
        className={`${RAIL_ROW} relative focus-visible:bg-foreground/[0.08] flex min-h-7 shrink-0 items-center gap-2 rounded-md px-1.5 py-1 text-left text-[length:calc(13px*var(--lw-font-scale,1))] focus:outline-none`}
      >
        <ProjectRowContent
          project={project}
          label={label}
          subtitle={subtitle}
          agents={runningIn(project)}
          pinned={pinned.has(project.slug)}
        />
      </button>
    );
  };

  return (
    <TooltipProvider delay={300}>
      <div className="flex flex-col gap-3">
        <div className="flex items-center justify-between gap-2">
          <h1 className="text-[length:calc(15px*var(--lw-font-scale,1))] font-semibold tracking-tight">
            Choose a project
          </h1>
          <div className="flex items-center gap-1">
            <DropdownMenu>
              <Tooltip>
                <TooltipTrigger
                  render={
                    <DropdownMenuTrigger
                      render={
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          aria-label="Sort projects"
                        >
                          <HugeiconsIcon
                            icon={Sorting05Icon}
                            className="size-3.5"
                            strokeWidth={1.8}
                            aria-hidden="true"
                          />
                        </Button>
                      }
                    />
                  }
                />
                <TooltipContent side="top">Sort projects</TooltipContent>
              </Tooltip>
              <DropdownMenuContent align="end">
                <DropdownMenuRadioGroup
                  value={sort}
                  onValueChange={(value) => setSort(value as ProjectSort)}
                >
                  <DropdownMenuRadioItem value="default" closeOnClick>
                    Default
                  </DropdownMenuRadioItem>
                  <DropdownMenuRadioItem value="name" closeOnClick>
                    Name
                  </DropdownMenuRadioItem>
                  <DropdownMenuRadioItem value="activate" closeOnClick>
                    Activate
                  </DropdownMenuRadioItem>
                </DropdownMenuRadioGroup>
              </DropdownMenuContent>
            </DropdownMenu>
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label="Refresh list"
                    onClick={onRefresh}
                  >
                    <HugeiconsIcon
                      icon={RefreshIcon}
                      className="size-3.5"
                      strokeWidth={1.8}
                      aria-hidden="true"
                    />
                  </Button>
                }
              />
              <TooltipContent side="top">Refresh list</TooltipContent>
            </Tooltip>
            <Button type="button" size="sm" onClick={onCreate}>
              <HugeiconsIcon
                icon={Add01Icon}
                className="size-3.5"
                strokeWidth={2}
                aria-hidden="true"
              />
              New project
            </Button>
          </div>
        </div>
        <div className="border-border/70 bg-card flex flex-col overflow-hidden rounded-xl border">
          <Popover
            open={hasQuery}
            onOpenChange={(next) => {
              if (!next) setQuery("");
            }}
          >
            <div
              ref={searchRow}
              className="border-border/60 flex h-9 shrink-0 items-center gap-2 border-b px-3"
            >
              <HugeiconsIcon
                icon={Search01Icon}
                className="text-muted-foreground size-3.5 shrink-0"
                strokeWidth={1.8}
                aria-hidden="true"
              />
              <input
                ref={search}
                type="text"
                role="combobox"
                aria-expanded={hasQuery}
                aria-controls="project-landing-search-results"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Escape" && hasQuery) {
                    event.preventDefault();
                    setQuery("");
                  } else if (event.key === "Enter" && hasQuery && firstMatch) {
                    event.preventDefault();
                    openProject(firstMatch.slug);
                  } else if (event.key === "ArrowDown") {
                    event.preventDefault();
                    const container = hasQuery
                      ? resultsList.current
                      : list.current;
                    container
                      ?.querySelector<HTMLButtonElement>(
                        "[role=option], [data-namespace]",
                      )
                      ?.focus();
                  }
                }}
                placeholder="Search projects"
                aria-label="Search projects"
                autoComplete="off"
                spellCheck={false}
                className="placeholder:text-muted-foreground min-w-0 flex-1 bg-transparent text-[length:calc(13px*var(--lw-font-scale,1))] outline-none"
              />
            </div>
            <PopoverContent
              anchor={searchRow}
              variant="menu"
              side="bottom"
              align="start"
              sideOffset={4}
              initialFocus={false}
              finalFocus={search}
              className="w-(--anchor-width) max-w-(--anchor-width) min-w-(--anchor-width)"
            >
              <RailHover className="max-h-[min(20rem,45vh)] overflow-y-auto p-1.5">
                <div
                  id="project-landing-search-results"
                  ref={resultsList}
                  role="listbox"
                  aria-label="Matching projects"
                  className="flex flex-col gap-px"
                  onKeyDown={(event) =>
                    handleProjectListKeyDown(
                      event,
                      resultsList.current,
                      search.current,
                    )
                  }
                >
                  {shownProjects.length === 0 ? (
                    <Empty className="px-2 py-6">
                      <EmptyHeader>
                        <EmptyTitle>No matches</EmptyTitle>
                        <EmptyDescription className="max-w-full truncate">
                          No project matches “{query.trim()}”.
                        </EmptyDescription>
                      </EmptyHeader>
                    </Empty>
                  ) : (
                    filteredEntries.map((entry) => {
                      if (entry.kind === "project")
                        return renderRow(entry.project, entry.project.name);
                      return (
                        <ProjectGroupSection
                          key={`ns:${entry.namespace}`}
                          namespace={entry.namespace}
                          projects={entry.projects}
                          expanded
                          searching
                          runningIn={runningIn}
                          onToggle={(next) =>
                            setCollapsed(entry.namespace, next)
                          }
                          renderProject={renderRow}
                        />
                      );
                    })
                  )}
                </div>
              </RailHover>
            </PopoverContent>
          </Popover>
          <RailHover className="max-h-[min(24rem,50vh)] overflow-y-auto p-1.5">
            <div
              ref={list}
              role="listbox"
              aria-label="Projects"
              className="flex flex-col gap-px"
              onKeyDown={(event) =>
                handleProjectListKeyDown(event, list.current, search.current)
              }
            >
              {allEntries.map((entry) => {
                if (entry.kind === "project")
                  return renderRow(entry.project, entry.project.name);
                const expanded = !collapsed.includes(entry.namespace);
                return (
                  <ProjectGroupSection
                    key={`ns:${entry.namespace}`}
                    namespace={entry.namespace}
                    projects={entry.projects}
                    expanded={expanded}
                    searching={false}
                    runningIn={runningIn}
                    onToggle={(next) => setCollapsed(entry.namespace, next)}
                    renderProject={renderRow}
                  />
                );
              })}
            </div>
          </RailHover>
        </div>
      </div>
    </TooltipProvider>
  );
}
