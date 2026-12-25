import {
  Add01Icon,
  CheckListIcon,
  Folder01Icon,
  RefreshIcon,
  Search01Icon,
  Settings01Icon,
  UserGroupIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useId, useMemo, useRef, useState } from "react";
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
import { Button, buttonVariants } from "#/components/ui/button";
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
import { usePreferences } from "#/stores/preferences";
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

/** The small links under a screen with no sidebar: Settings, Try again. */
const QUIET_ACTION =
  "text-muted-foreground hover:text-foreground focus-visible:ring-accent-brand flex h-7 items-center gap-1.5 rounded-md px-1.5 text-xs outline-none transition-colors focus-visible:ring-2";

function SettingsLink() {
  return (
    <Link to="/settings" className={QUIET_ACTION}>
      <HugeiconsIcon
        icon={Settings01Icon}
        className="size-3.5"
        strokeWidth={1.6}
        aria-hidden="true"
      />
      Settings
    </Link>
  );
}

/**
 * A new install's first screen: the only thing to do is make a project.
 *
 * The shell hides its rail, search and switcher here (`AppShell`'s
 * bare window), so this continues the welcome flow's look: the logo, one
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
        <SettingsLink />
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
          <div className="flex flex-col items-center gap-2">
            <ErrorState
              title="Could not load your projects"
              message={error}
              onRetry={() => void hydrate()}
            />
            <SettingsLink />
          </div>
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
 * project to redirect into.
 *
 * Only the search field is on the page; the projects are in the popover under
 * it, so the page never changes height when it opens. The popover shares row,
 * grouping and sort logic with the sidebar switcher, and follows its saved
 * sort.
 */
function ProjectPicker({
  onCreate,
  onRefresh,
}: {
  onCreate: () => void;
  onRefresh: () => void;
}) {
  const [query, setQuery] = useState("");
  // Not derived from the query: the field alone opens it too (a click, the
  // down arrow), and arriving on the screen leaves it shut.
  const [open, setOpen] = useState(false);
  const search = useRef<HTMLInputElement>(null);
  const searchRow = useRef<HTMLDivElement>(null);
  const resultsList = useRef<HTMLDivElement>(null);
  const focusFirstOnOpen = useRef(false);
  const resultsId = useId();
  const allProjects = useBoard((state) => state.projects);
  const active = useBoard((state) => state.active);
  const projects = useMemo(
    () => listedProjects(allProjects, active?.id ?? null),
    [allProjects, active?.id],
  );
  const sort = usePreferences((state) => state.projectSort);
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

  // The field has the focus on arrival, with the list still shut.
  useEffect(() => {
    search.current?.focus();
  }, []);

  // The down arrow on a shut list opens it, then lands on its first row. The
  // popup mounts a frame after `open` flips, so the row is waited for.
  useEffect(() => {
    if (!open || !focusFirstOnOpen.current) return;
    let frame = 0;
    let tries = 0;
    const step = () => {
      const row = resultsList.current?.querySelector<HTMLButtonElement>(
        "[role=option], [data-namespace]",
      );
      if (row) {
        focusFirstOnOpen.current = false;
        row.focus();
      } else if (++tries < 10) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [open]);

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
  const hasQuery = foldText(query.trim()) !== "";
  const shownProjects = hasQuery
    ? filterProjects(sortedProjects, query)
    : sortedProjects;
  const pinned = new Set(pins);
  const entries = buildProjectEntries(shownProjects, {
    pinned,
    grouping,
    sort,
    hasAgents,
  });
  const firstMatch =
    entries[0]?.kind === "project"
      ? entries[0].project
      : entries[0]?.projects[0];

  const close = () => {
    setOpen(false);
    setQuery("");
  };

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
            {/* Settings lived in the sidebar, which this screen has none of. */}
            <Tooltip>
              <TooltipTrigger
                render={
                  <Link
                    to="/settings"
                    aria-label="Settings"
                    className={buttonVariants({
                      variant: "ghost",
                      size: "icon-sm",
                    })}
                  >
                    <HugeiconsIcon
                      icon={Settings01Icon}
                      className="size-3.5"
                      strokeWidth={1.8}
                      aria-hidden="true"
                    />
                  </Link>
                }
              />
              <TooltipContent side="top">Settings</TooltipContent>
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
        <Popover
          open={open}
          onOpenChange={(next, details) => {
            if (next) return setOpen(true);
            // A press on the field is the field's own (it opens the list):
            // closing here would shut it and the click reopen it.
            const target = details?.event?.target;
            if (target instanceof Node && searchRow.current?.contains(target))
              return;
            close();
          }}
        >
          <div
            ref={searchRow}
            className="border-input bg-card focus-within:border-ring focus-within:ring-ring/30 flex h-10 shrink-0 items-center gap-2.5 rounded-lg border px-3 transition-colors focus-within:ring-2"
          >
            <HugeiconsIcon
              icon={Search01Icon}
              className="text-muted-foreground size-4 shrink-0"
              strokeWidth={1.8}
              aria-hidden="true"
            />
            <input
              ref={search}
              type="text"
              role="combobox"
              aria-expanded={open}
              aria-haspopup="listbox"
              aria-autocomplete="list"
              aria-controls={open ? resultsId : undefined}
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setOpen(true);
              }}
              onClick={() => setOpen(true)}
              onKeyDown={(event) => {
                if (event.key === "Escape" && (open || query)) {
                  event.preventDefault();
                  close();
                } else if (event.key === "Enter" && open && firstMatch) {
                  event.preventDefault();
                  openProject(firstMatch.slug);
                } else if (event.key === "ArrowDown") {
                  event.preventDefault();
                  if (open) {
                    resultsList.current
                      ?.querySelector<HTMLButtonElement>(
                        "[role=option], [data-namespace]",
                      )
                      ?.focus();
                  } else {
                    focusFirstOnOpen.current = true;
                    setOpen(true);
                  }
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
            <RailHover className="max-h-[min(24rem,50vh)] overflow-y-auto p-1.5">
              <div
                id={resultsId}
                ref={resultsList}
                role="listbox"
                aria-label="Projects"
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
                  entries.map((entry) => {
                    if (entry.kind === "project")
                      return renderRow(entry.project, entry.project.name);
                    return (
                      <ProjectGroupSection
                        key={`ns:${entry.namespace}`}
                        namespace={entry.namespace}
                        projects={entry.projects}
                        expanded={
                          hasQuery || !collapsed.includes(entry.namespace)
                        }
                        searching={hasQuery}
                        runningIn={runningIn}
                        onToggle={(next) => setCollapsed(entry.namespace, next)}
                        renderProject={renderRow}
                      />
                    );
                  })
                )}
              </div>
            </RailHover>
          </PopoverContent>
        </Popover>
      </div>
    </TooltipProvider>
  );
}
