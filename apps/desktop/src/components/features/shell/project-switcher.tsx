import {
  Add01Icon,
  ArrowRight01Icon,
  ListOrderedIcon,
  PinIcon,
  Search01Icon,
  Settings01Icon,
  Sorting05Icon,
  UnfoldMoreIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Project } from "#/../shared/projects";
import type { TerminalSession } from "#/../shared/terminal";
import { LocalBadge } from "#/components/shared/auth/local-mode";
import { listedProjects } from "#/components/shared/auth/local-mode.utils";
import { RAIL_ROW, RailHover } from "#/components/shared/navigation/rail-hover";
import { CreateProjectDialog } from "#/components/shared/projects/create-project-dialog";
import { ProjectTile } from "#/components/shared/projects/project-tile";
import { RenameProjectDialog } from "#/components/shared/projects/rename-project-dialog";
import { SourceFoldersDialog } from "#/components/shared/projects/source-folders-dialog";
import { TerminalKindIcon } from "#/components/shared/terminal/terminal-kind-icon";
import { TERMINAL_KIND_LABELS } from "#/components/shared/terminal/terminal-kind-icon.constants";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "#/components/ui/context-menu";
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
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "#/components/ui/popover";
import { useAgentTerminals } from "#/stores/agent-terminals";
import { useBoard } from "#/stores/board";
import { NO_CHATS, useChatEngines } from "#/stores/chat-engines";
import { useOpenProject } from "#/stores/last-route";
import { notify } from "#/stores/notify";
import { type ProjectSort, usePreferences } from "#/stores/preferences";
import { isLocalProject } from "#/stores/session";
import { ProjectReorderList } from "./project-reorder-list";

/** The terminal key a project's agents are filed under. */
const keyOf = (project: Project) => project.id ?? project.slug;

const NO_AGENTS: TerminalSession[] = [];

/** Lower case, accents off: `Đơn` finds `don`, `Acme` finds `acme`. */
const fold = (text: string) =>
  text
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .replace(/đ/gi, "d")
    .toLowerCase();

/** One running agent: a live agent tab, or a chat whose engine is alive. */
type RunningAgent = Pick<TerminalSession, "id" | "kind">;

/**
 * The part of a project's name before its first "/": `hiip.ai` for
 * `hiip.ai/content`. Null for a name without one, or one that starts or ends
 * with it.
 */
function namespaceOf(project: Project): string | null {
  const at = project.name.indexOf("/");
  return at > 0 && at < project.name.length - 1
    ? project.name.slice(0, at)
    : null;
}

/** A row of the switcher's list: one project, or a namespace's projects. */
type Entry =
  | { kind: "project"; project: Project }
  | { kind: "group"; namespace: string; projects: Project[] };

/**
 * The list as rows, in the order given.
 *
 * A namespace two or more projects share folds them under one header, drawn
 * where its first project would sit, its projects in the order given. A
 * project alone in its namespace, or with none, stays a row of its own: a
 * header over one row is a click for nothing.
 */
function groupByNamespace(projects: Project[]): Entry[] {
  const members = new Map<string, Project[]>();
  for (const project of projects) {
    const namespace = namespaceOf(project);
    if (namespace)
      members.set(namespace, [...(members.get(namespace) ?? []), project]);
  }
  const entries: Entry[] = [];
  const placed = new Set<string>();
  for (const project of projects) {
    const namespace = namespaceOf(project);
    const group = namespace ? members.get(namespace) : undefined;
    if (!namespace || !group || group.length < 2) {
      entries.push({ kind: "project", project });
    } else if (!placed.has(namespace)) {
      placed.add(namespace);
      entries.push({ kind: "group", namespace, projects: group });
    }
  }
  return entries;
}

/**
 * The agents running in a project on this machine, as overlapping marks.
 *
 * Capped at three with the rest counted: a project with five agents going
 * says five, not three and silence.
 */
function RunningAgents({ agents }: { agents: RunningAgent[] }) {
  if (agents.length === 0) return null;
  const shown = agents.slice(0, 3);
  const rest = agents.length - shown.length;
  const names = agents
    .map((agent) => TERMINAL_KIND_LABELS[agent.kind])
    .join(", ");
  return (
    <span
      className="ml-auto flex shrink-0 items-center pr-1 pl-2"
      title={names}
    >
      {shown.map((agent) => (
        <span
          key={agent.id}
          className="bg-muted ring-popover -ml-1.5 grid size-5 place-items-center rounded-full ring-2 first:ml-0"
        >
          <TerminalKindIcon kind={agent.kind} className="size-3" />
        </span>
      ))}
      {/* The rest counted as one more mark in the stack, not text beside it.
          `min-w-5` with padding lets "+12" widen into a pill. */}
      {rest > 0 && (
        <span
          aria-hidden="true"
          className="bg-muted text-muted-foreground ring-popover -ml-1.5 grid h-5 min-w-5 place-items-center rounded-full px-1 text-[10px] font-medium tabular-nums ring-2"
        >
          +{rest}
        </span>
      )}
      <span className="sr-only">
        {`, ${agents.length} ${agents.length === 1 ? "agent" : "agents"} running: ${names}`}
      </span>
    </span>
  );
}

/**
 * The project this window is looking at, and the way to any other one.
 *
 * Choosing a project is navigation, not a page: it belongs in the same place
 * every time, at the top of the rail, rather than behind a button that only
 * appears when a board is already open.
 *
 * @param compact The mini rail's form: the project's tile alone, its list
 *   opening to the side instead of below.
 */
export function ProjectSwitcher({ compact = false }: { compact?: boolean }) {
  const [open, setOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [query, setQuery] = useState("");
  // Opened from a row's context menu; outside the popover, like `creating`.
  const [renaming, setRenaming] = useState<(Project & { id: string }) | null>(
    null,
  );
  const [editing, setEditing] = useState<Project | null>(null);
  // The Reorder entry in the sort menu turns the list into a drag-to-reorder
  // one until Done, or until the menu closes.
  const [reordering, setReordering] = useState(false);
  const [reorderFailed, setReorderFailed] = useState<string | null>(null);
  const reorderProjects = useBoard((state) => state.reorderProjects);
  const search = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const sort = usePreferences((state) => state.projectSort);
  const grouping = usePreferences((state) => state.groupProjects);
  const collapsed = usePreferences((state) => state.collapsedNamespaces);
  const setCollapsed = usePreferences((state) => state.setNamespaceCollapsed);
  const pins = usePreferences((state) => state.pinnedProjects);
  const setPinned = usePreferences((state) => state.setProjectPinned);
  const setSort = usePreferences((state) => state.setProjectSort);
  const allProjects = useBoard((state) => state.projects);
  const active = useBoard((state) => state.active);
  const projects = useMemo(
    () => listedProjects(allProjects, active?.id ?? null),
    [allProjects, active?.id],
  );
  const openProject = useOpenProject();
  const navigate = useNavigate();
  const agentsByKey = useAgentTerminals((state) => state.sessions);
  const refreshAgents = useAgentTerminals((state) => state.refresh);
  const chatsByKey = useChatEngines((state) => state.alive);
  const refreshChats = useChatEngines((state) => state.refresh);
  /**
   * A project's running agents: its live agent tabs, then the conversations
   * the chat runs.
   *
   * The chats count too. "New Claude" opens a chat, so a project whose Claude
   * runs there has no agent tab at all; counting tabs alone would leave its
   * row blank while the rail lists it under Running.
   */
  const runningIn = (project: Project): RunningAgent[] => {
    const tabs = (agentsByKey[keyOf(project)] ?? NO_AGENTS).filter(
      (agent) => !agent.exit,
    );
    const chats = (chatsByKey[keyOf(project)] ?? NO_CHATS)
      .filter((id) => !tabs.some((tab) => tab.resume === id))
      .map((id): RunningAgent => ({ id, kind: "claude" }));
    return [...tabs, ...chats];
  };
  const hasAgents = (project: Project) => runningIn(project).length > 0;
  const sortedProjects =
    sort === "default"
      ? projects
      : [...projects].sort((a, b) =>
          sort === "name"
            ? a.name.localeCompare(b.name, undefined, { sensitivity: "base" })
            : Number(hasAgents(b)) - Number(hasAgents(a)),
        );

  // By name or slug. ⌘1…⌘9 keep the whole list's order, whatever is typed.
  const needle = fold(query.trim());
  const shownProjects = needle
    ? sortedProjects.filter(
        (project) =>
          fold(project.name).includes(needle) ||
          fold(project.slug).includes(needle),
      )
    : sortedProjects;

  // Rows as drawn. While searching every group is open: a match folded
  // away would read as no match.
  //
  // Sorted by Activate, the projects with agents running stay flat rows on
  // top, whatever their namespace, and only the rest are grouped below: a
  // running project folded into a group would undo the sort.
  const flat = (list: Project[]): Entry[] =>
    list.map((project) => ({ kind: "project", project }));
  //
  // Pinned projects come before all of that: flat rows on top, above every
  // group, in the order the sort gives them.
  const pinned = new Set(pins);
  const unpinnedRows = (list: Project[]): Entry[] => {
    if (!grouping) return flat(list);
    if (sort !== "activate") return groupByNamespace(list);
    return [
      ...flat(list.filter(hasAgents)),
      ...groupByNamespace(list.filter((project) => !hasAgents(project))),
    ];
  };
  const toRows = (list: Project[]): Entry[] => [
    ...flat(list.filter((project) => pinned.has(project.slug))),
    ...unpinnedRows(list.filter((project) => !pinned.has(project.slug))),
  ];
  const entries = toRows(shownProjects);
  // ⌘1…⌘9 count down the list as drawn with every group open, so a key
  // keeps its project whether a group is folded or not.
  const menuOrder = toRows(sortedProjects).flatMap((entry) =>
    entry.kind === "group" ? entry.projects : [entry.project],
  );

  // Asked for every project each time the menu opens. The rail only lists the
  // open project's agents, so without this the other rows would show whatever
  // was running the last time each one was open, or nothing.
  useEffect(() => {
    if (!open) return;
    for (const project of projects) {
      void refreshAgents(keyOf(project));
      void refreshChats(keyOf(project));
    }
  }, [open, projects, refreshAgents, refreshChats]);

  // Saved by cloud id, so a project the service sent no id for holds them all.
  const canReorder =
    projects.length > 1 && projects.every((entry) => entry.id !== null);
  const reorder = (slugs: string[]) => {
    setReorderFailed(null);
    void reorderProjects(slugs).then((result) => {
      if (!result.error) return;
      setReorderFailed(result.error);
      notify("error", "Could not save the order", {
        description: result.error,
      });
    });
  };

  const go = (slug: string) => {
    setOpen(false);
    setCreating(false);
    openProject(slug);
  };

  /**
   * ⌥⌘1…⌥⌘9 open a project, in the menu's order, and ⌘O opens this menu to
   * pick one by name. ⌘1…⌘9 are the session tabs' (FE-144).
   *
   * The menu does not print them beside each row, as the list reads cleaner
   * without, but the keys work for whoever knows them.
   *
   * NOTE: The digit by `code`, not `key`: with ⌥ held, macOS types "¡", "™"…
   */
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (!event.metaKey && !event.ctrlKey) return;
      if (!event.altKey && !event.shiftKey && event.key.toLowerCase() === "o") {
        event.preventDefault();
        setOpen(true);
        return;
      }
      if (!event.altKey || event.shiftKey) return;
      const digit = /^Digit([1-9])$/.exec(event.code);
      if (!digit) return;
      const project = menuOrder[Number(digit[1]) - 1];
      if (!project) return;
      event.preventDefault();
      go(project.slug);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  /**
   * One project's row and its context menu.
   *
   * @param label The name as shown: whole, or without its namespace under
   *   the namespace's header.
   */
  const renderRow = (project: Project, label: string) => (
    <ContextMenu key={project.slug}>
      <ContextMenuTrigger
        render={
          <button
            type="button"
            role="option"
            aria-selected={project.slug === active?.slug}
            onClick={() => go(project.slug)}
            className={`${RAIL_ROW} relative aria-selected:bg-foreground/[0.08] focus-visible:bg-foreground/[0.08] flex h-6.5 shrink-0 items-center gap-2 rounded-md px-1.5 text-left text-[13px] focus:outline-none`}
          />
        }
      >
        <ProjectTile
          project={project}
          className="size-4.5 rounded-[5px] text-[9.5px]"
        />
        <span className="truncate">{label}</span>
        {/* Pinned rows lead the list; the mark says why this one is up. */}
        {pinned.has(project.slug) && (
          <HugeiconsIcon
            icon={PinIcon}
            className="text-muted-foreground size-3 shrink-0"
            strokeWidth={1.8}
            aria-label="Pinned"
          />
        )}
        {isLocalProject(project) && <LocalBadge className="h-4.5 px-1.5" />}
        <RunningAgents agents={runningIn(project)} />
      </ContextMenuTrigger>
      {/* The two everyday edits from Settings → Projects,
          without leaving the switcher, and the way to the rest. Rename is addressed by
          cloud id, so a project without one cannot. */}
      {/* NOTE: `finalFocus={false}`: focus handed back to the
          row on close lights it as focused, so a second row
          stays highlighted beside the one under the pointer. */}
      <ContextMenuContent finalFocus={false}>
        <ContextMenuItem
          onClick={() => setPinned(project.slug, !pinned.has(project.slug))}
        >
          {pinned.has(project.slug) ? "Unpin" : "Pin to top"}
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem
          disabled={project.id === null}
          onClick={() => {
            const id = project.id;
            if (!id) return;
            setOpen(false);
            setRenaming({ ...project, id });
          }}
        >
          Rename
        </ContextMenuItem>
        <ContextMenuItem
          onClick={() => {
            setOpen(false);
            setEditing(project);
          }}
        >
          Edit folders
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem
          onClick={() => {
            setOpen(false);
            void navigate({
              to: "/settings/projects/$slug",
              params: { slug: project.slug },
            });
          }}
        >
          Edit project…
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );

  return (
    <>
      <Popover
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          // Each opening starts from the whole list.
          if (next) setQuery("");
          else {
            setReordering(false);
            setReorderFailed(null);
          }
        }}
      >
        <PopoverTrigger
          render={
            <button
              type="button"
              // Named for what it does, with the current project inside the
              // name. A button whose accessible name is only "Lanework" tells
              // a screen-reader user what they are looking at and nothing
              // about what pressing it would do.
              aria-label={`Switch project — currently ${active?.name ?? "none"}`}
              title={compact ? (active?.name ?? "Choose a project") : undefined}
              className={
                // In the title bar (macOS, folded rail) it is the size of
                // the sidebar button beside it. A variant, not a prop: the
                // platform is known only after the first render.
                compact
                  ? "hover:bg-foreground/[0.05] grid size-9 shrink-0 place-items-center rounded-lg transition-colors duration-150 focus-visible:-outline-offset-2 [html[data-vibrancy=true]_.mini-project-switcher_&]:size-6 [html[data-vibrancy=true]_.mini-project-switcher_&]:rounded-md"
                  : "hover:bg-foreground/[0.05] flex h-8 w-full shrink-0 items-center gap-2.5 rounded-lg px-2 text-left transition-colors duration-150 focus-visible:-outline-offset-2"
              }
            >
              <ProjectTile
                project={active}
                className={
                  compact
                    ? "size-6 text-[11px] [html[data-vibrancy=true]_.mini-project-switcher_&]:size-4 [html[data-vibrancy=true]_.mini-project-switcher_&]:rounded-[4px] [html[data-vibrancy=true]_.mini-project-switcher_&]:text-[8.5px]"
                    : "size-4 rounded-[4px] text-[8.5px]"
                }
              />
              {!compact && (
                <>
                  {/* The name without its namespace ("owner/"): the rail is
                      narrow, and the part after the slash is what tells
                      projects apart. The whole name is in the tooltip. */}
                  <span
                    className="truncate text-[13px] font-medium"
                    title={active?.name}
                  >
                    {active
                      ? active.name.slice(active.name.lastIndexOf("/") + 1) ||
                        active.name
                      : "Choose a project"}
                  </span>
                  <HugeiconsIcon
                    icon={UnfoldMoreIcon}
                    className="text-muted-foreground ml-auto size-3.5 shrink-0"
                    strokeWidth={1.5}
                    aria-hidden="true"
                  />
                </>
              )}
            </button>
          }
        />
        <PopoverContent
          variant="menu"
          align="start"
          // Beside the mini rail; below it once it sits in the title bar.
          side={
            compact && document.documentElement.dataset.vibrancy !== "true"
              ? "right"
              : undefined
          }
          initialFocus={reordering ? undefined : search}
          // A set width: as wide as its rows, it would narrow with every
          // letter typed.
          className="w-64 p-1"
        >
          {reordering && (
            <div className="mb-1 flex h-7 shrink-0 items-center gap-2 px-1.5">
              <span className="text-muted-foreground min-w-0 flex-1 truncate text-[12px]">
                Drag to reorder
              </span>
              <button
                type="button"
                onClick={() => {
                  setReordering(false);
                  setReorderFailed(null);
                }}
                className="hover:bg-foreground/[0.05] focus-visible:bg-foreground/[0.08] -mr-1 h-6 shrink-0 rounded-md px-2 text-[12px] font-medium transition-colors duration-150 focus:outline-none"
              >
                Done
              </button>
            </div>
          )}
          {reordering && reorderFailed && (
            <p className="text-destructive px-2 pb-1 text-[12px]">
              {reorderFailed}
            </p>
          )}
          {!reordering && projects.length > 0 && (
            <div className="mb-1 flex h-7 shrink-0 items-center gap-2 px-1.5">
              <HugeiconsIcon
                icon={Search01Icon}
                className="text-muted-foreground size-3.5 shrink-0"
                strokeWidth={1.8}
                aria-hidden="true"
              />
              <input
                ref={search}
                type="text"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && shownProjects[0]) {
                    event.preventDefault();
                    go(shownProjects[0].slug);
                  } else if (event.key === "ArrowDown") {
                    event.preventDefault();
                    list.current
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
                className="placeholder:text-muted-foreground min-w-0 flex-1 bg-transparent text-[13px] outline-none"
              />
            </div>
          )}
          {reordering ? (
            <div className="max-h-80 overflow-y-auto">
              <ProjectReorderList projects={projects} onReorder={reorder} />
            </div>
          ) : (
            <RailHover className="max-h-80 overflow-y-auto">
              <div
                ref={list}
                role="listbox"
                aria-label="Projects"
                className="flex flex-col gap-px"
                onKeyDown={(event) => {
                  // ↑ ↓ walk the rows; ↑ from the first returns to the search.
                  if (event.key !== "ArrowDown" && event.key !== "ArrowUp")
                    return;
                  const rows = [
                    ...(list.current?.querySelectorAll<HTMLButtonElement>(
                      "[role=option], [data-namespace]",
                    ) ?? []),
                  ];
                  const at = rows.indexOf(
                    document.activeElement as HTMLButtonElement,
                  );
                  if (at < 0) return;
                  event.preventDefault();
                  const next = at + (event.key === "ArrowDown" ? 1 : -1);
                  if (next < 0) search.current?.focus();
                  else rows[Math.min(next, rows.length - 1)]?.focus();
                }}
              >
                {projects.length === 0 && (
                  <Empty className="px-2 py-4">
                    <EmptyHeader>
                      <EmptyTitle>No projects yet</EmptyTitle>
                      <EmptyDescription>
                        No projects on this account yet.
                      </EmptyDescription>
                    </EmptyHeader>
                  </Empty>
                )}
                {projects.length > 0 && shownProjects.length === 0 && (
                  <Empty className="px-2 py-4">
                    <EmptyHeader>
                      <EmptyTitle>No matches</EmptyTitle>
                      <EmptyDescription className="max-w-full truncate">
                        No project matches “{query.trim()}”.
                      </EmptyDescription>
                    </EmptyHeader>
                  </Empty>
                )}
                {entries.map((entry) => {
                  if (entry.kind === "project")
                    return renderRow(entry.project, entry.project.name);
                  const expanded =
                    needle !== "" || !collapsed.includes(entry.namespace);
                  const holdsActive = entry.projects.some(
                    (project) => project.slug === active?.slug,
                  );
                  return (
                    <div
                      key={`ns:${entry.namespace}`}
                      className="flex flex-col gap-px"
                    >
                      <button
                        type="button"
                        data-namespace={entry.namespace}
                        aria-expanded={expanded}
                        // While searching every group stays open. Not
                        // `disabled`: ↑ ↓ would stop at a row it cannot focus.
                        aria-disabled={needle !== "" || undefined}
                        onClick={() => {
                          if (!needle) setCollapsed(entry.namespace, expanded);
                        }}
                        onKeyDown={(event) => {
                          // → opens a group and ← folds it, as in a tree.
                          if (event.key === "ArrowRight" && !expanded)
                            setCollapsed(entry.namespace, false);
                          else if (event.key === "ArrowLeft" && expanded)
                            setCollapsed(entry.namespace, true);
                        }}
                        // Folded over the open project, the header stands in for
                        // its row and is lit the way that row would be.
                        className={`${RAIL_ROW} relative focus-visible:bg-foreground/[0.08] flex h-6.5 shrink-0 items-center gap-2 rounded-md px-1.5 text-left text-[13px] focus:outline-none ${!expanded && holdsActive ? "bg-foreground/[0.08]" : ""}`}
                      >
                        <span className="grid size-4.5 shrink-0 place-items-center">
                          <HugeiconsIcon
                            icon={ArrowRight01Icon}
                            className={`text-muted-foreground size-3.25 transition-transform duration-150 motion-reduce:transition-none ${expanded ? "rotate-90" : ""}`}
                            strokeWidth={2}
                            aria-hidden="true"
                          />
                        </span>
                        <span className="truncate">{entry.namespace}</span>
                        {/* Folded, its projects' agents still show, and the
                            count closes the row at its right edge: work going
                            on is not hidden by a fold. */}
                        {!expanded && (
                          <span className="ml-auto flex shrink-0 items-center gap-2">
                            <RunningAgents
                              agents={entry.projects.flatMap(runningIn)}
                            />
                            <span className="text-foreground/75 bg-foreground/[0.08] dark:bg-foreground/[0.12] grid h-4.5 min-w-4.5 place-items-center rounded-full px-1.5 text-[10.5px] leading-none font-medium tabular-nums">
                              {entry.projects.length}
                            </span>
                          </span>
                        )}
                      </button>
                      {expanded && (
                        // The guide line runs down from the chevron's middle
                        // (6px padding + half its 18px), and a short indent
                        // keeps the rows close to the edge.
                        <fieldset
                          aria-label={entry.namespace}
                          className="border-foreground/10 ml-[14.5px] flex min-w-0 flex-col gap-px border-l pl-1"
                        >
                          {entry.projects.map((project) =>
                            renderRow(
                              project,
                              project.name.slice(entry.namespace.length + 1),
                            ),
                          )}
                        </fieldset>
                      )}
                    </div>
                  );
                })}
              </div>
            </RailHover>
          )}
          <RailHover className="mt-1 flex gap-px">
            {/* A row that opens a dialog, and the menu closes behind it. A
              project is named and pointed at its folders in one go, which
              neither fits nor belongs inside a menu people open to switch. */}
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                setCreating(true);
              }}
              className={`${RAIL_ROW} relative focus-visible:bg-foreground/[0.08] flex h-6.5 min-w-0 flex-1 items-center gap-2 rounded-md px-1.5 text-left text-[13px] focus:outline-none`}
            >
              <HugeiconsIcon
                icon={Add01Icon}
                className="text-muted-foreground size-4 shrink-0 mx-px"
                strokeWidth={1.8}
                aria-hidden="true"
              />
              New project
            </button>
            {/* Every project's settings in one place: Settings → Projects. */}
            <button
              type="button"
              aria-label="Project settings"
              title="Project settings"
              onClick={() => {
                setOpen(false);
                void navigate({ to: "/settings/projects" });
              }}
              className={`${RAIL_ROW} relative focus-visible:bg-foreground/[0.08] text-muted-foreground hover:text-foreground grid size-6.5 shrink-0 place-items-center rounded-md transition-colors duration-150 focus:outline-none`}
            >
              <HugeiconsIcon
                icon={Settings01Icon}
                className="size-3.5"
                strokeWidth={1.8}
                aria-hidden="true"
              />
            </button>
            {/* Turns the list into a drag-to-reorder one: the order "Default"
                  shows, edited in place. So the sort goes back to Default and
                  the list reads the way it was just left. */}
            <button
              type="button"
              aria-label="Reorder projects"
              aria-pressed={reordering}
              title={
                projects.length > 1 && !canReorder
                  ? "A project here has no cloud id yet, so the order cannot be saved."
                  : "Reorder projects"
              }
              disabled={!canReorder}
              onClick={() => {
                setReorderFailed(null);
                if (reordering) return setReordering(false);
                setSort("default");
                setQuery("");
                setReordering(true);
              }}
              className={`${RAIL_ROW} relative focus-visible:bg-foreground/[0.08] text-muted-foreground hover:text-foreground aria-pressed:bg-foreground/[0.08] aria-pressed:text-foreground grid size-6.5 shrink-0 place-items-center rounded-md transition-colors duration-150 focus:outline-none disabled:opacity-40`}
            >
              <HugeiconsIcon
                icon={ListOrderedIcon}
                className="size-3.5"
                strokeWidth={1.8}
                aria-hidden="true"
              />
            </button>
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <button
                    type="button"
                    aria-label="Sort projects"
                    title="Sort projects"
                    className={`${RAIL_ROW} relative focus-visible:bg-foreground/[0.08] text-muted-foreground hover:text-foreground grid size-6.5 shrink-0 place-items-center rounded-md transition-colors duration-150 focus:outline-none`}
                  >
                    <HugeiconsIcon
                      icon={Sorting05Icon}
                      className="size-3.5"
                      strokeWidth={1.8}
                      aria-hidden="true"
                    />
                  </button>
                }
              />
              <DropdownMenuContent align="end">
                {/* NOTE: `closeOnClick`: a radio item keeps Base UI's menu
                    open by default, and the next press of the trigger then
                    only closes it instead of letting a second order be
                    picked. */}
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
          </RailHover>
        </PopoverContent>
      </Popover>
      {/* NOTE: Outside the popover: rendered inside it, closing the menu
          would unmount the dialog the menu just opened. */}
      <CreateProjectDialog
        open={creating}
        onOpenChange={setCreating}
        onCreated={go}
      />
      {renaming && (
        <RenameProjectDialog
          project={renaming}
          open
          onOpenChange={(next) => !next && setRenaming(null)}
        />
      )}
      {editing && (
        <SourceFoldersDialog
          project={editing}
          open
          onOpenChange={(next) => !next && setEditing(null)}
        />
      )}
    </>
  );
}
