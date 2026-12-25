import { ArrowRight01Icon, PinIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { type KeyboardEvent, type ReactNode, useCallback } from "react";
import type { Project } from "#/../shared/projects";
import type { TerminalSession } from "#/../shared/terminal";
import { LocalBadge } from "#/components/shared/auth/local-mode";
import { RAIL_ROW } from "#/components/shared/navigation/rail-hover";
import { ProjectTile } from "#/components/shared/projects/project-tile";
import { useAgentTerminals } from "#/stores/agent-terminals";
import { NO_CHATS, useChatEngines } from "#/stores/chat-engines";
import type { ProjectSort } from "#/stores/preferences";
import { isLocalProject } from "#/stores/session";

/** The terminal key a project's agents are filed under. */
export const keyOfProject = (project: Project) => project.id ?? project.slug;

const NO_AGENTS: TerminalSession[] = [];

/** Lower case, accents off: `Đơn` finds `don`, `Acme` finds `acme`. */
export const foldText = (text: string) =>
  text
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .replace(/đ/gi, "d")
    .toLowerCase();

/** One running agent: a live agent tab, or a chat whose engine is alive. */
export type RunningAgent = Pick<TerminalSession, "id" | "kind">;

/**
 * The part of a project's name before its first "/": `hiip.ai` for
 * `hiip.ai/content`. Null for a name without one, or one that starts or ends
 * with it.
 */
export function namespaceOf(project: Project): string | null {
  const at = project.name.indexOf("/");
  return at > 0 && at < project.name.length - 1
    ? project.name.slice(0, at)
    : null;
}

/** A row of a project list: one project, or a namespace's projects. */
export type ProjectEntry =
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
export function groupByNamespace(projects: Project[]): ProjectEntry[] {
  const members = new Map<string, Project[]>();
  for (const project of projects) {
    const namespace = namespaceOf(project);
    if (namespace)
      members.set(namespace, [...(members.get(namespace) ?? []), project]);
  }
  const entries: ProjectEntry[] = [];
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

export function sortProjects(
  projects: Project[],
  sort: ProjectSort,
  hasAgents: (project: Project) => boolean,
): Project[] {
  if (sort === "default") return projects;
  return [...projects].sort((a, b) =>
    sort === "name"
      ? a.name.localeCompare(b.name, undefined, { sensitivity: "base" })
      : Number(hasAgents(b)) - Number(hasAgents(a)),
  );
}

export function filterProjects(projects: Project[], query: string): Project[] {
  const needle = foldText(query.trim());
  if (!needle) return projects;
  return projects.filter(
    (project) =>
      foldText(project.name).includes(needle) ||
      foldText(project.slug).includes(needle),
  );
}

export function buildProjectEntries(
  projects: Project[],
  options: {
    pinned: Set<string>;
    grouping: boolean;
    sort: ProjectSort;
    hasAgents: (project: Project) => boolean;
  },
): ProjectEntry[] {
  const { pinned, grouping, sort, hasAgents } = options;
  const flat = (list: Project[]): ProjectEntry[] =>
    list.map((project) => ({ kind: "project", project }));
  const unpinnedRows = (list: Project[]): ProjectEntry[] => {
    if (!grouping) return flat(list);
    if (sort !== "activate") return groupByNamespace(list);
    return [
      ...flat(list.filter(hasAgents)),
      ...groupByNamespace(list.filter((project) => !hasAgents(project))),
    ];
  };
  return [
    ...flat(projects.filter((project) => pinned.has(project.slug))),
    ...unpinnedRows(projects.filter((project) => !pinned.has(project.slug))),
  ];
}

/**
 * Returns a lookup for a project's running agents (live agent tabs plus
 * alive chat engines) and a refresh callback.
 */
export function useProjectRunningAgents() {
  const agentsByKey = useAgentTerminals((state) => state.sessions);
  const refreshAgents = useAgentTerminals((state) => state.refresh);
  const chatsByKey = useChatEngines((state) => state.alive);
  const refreshChats = useChatEngines((state) => state.refresh);

  const runningIn = useCallback(
    (project: Project): RunningAgent[] => {
      const tabs = (agentsByKey[keyOfProject(project)] ?? NO_AGENTS).filter(
        (agent) => !agent.exit,
      );
      const chats = (chatsByKey[keyOfProject(project)] ?? NO_CHATS)
        .filter((id) => !tabs.some((tab) => tab.resume === id))
        .map((id): RunningAgent => ({ id, kind: "claude" }));
      return [...tabs, ...chats];
    },
    [agentsByKey, chatsByKey],
  );

  const refreshAll = useCallback(
    (projects: Project[]) => {
      for (const project of projects) {
        void refreshAgents(keyOfProject(project));
        void refreshChats(keyOfProject(project));
      }
    },
    [refreshAgents, refreshChats],
  );

  return { runningIn, refreshAll };
}

/**
 * One small green dot on a row's tile corner when any agent is running in it
 * on this machine, and nothing when none is. Place it inside a `relative`
 * wrapper around the tile.
 */
export function RunningDot({ agents }: { agents: RunningAgent[] }) {
  if (agents.length === 0) return null;
  return (
    <span
      aria-hidden="true"
      className="bg-tone-emerald ring-popover absolute -right-0.5 -bottom-0.5 size-2 rounded-full ring-2"
    />
  );
}

/**
 * What the dot says, for a screen reader. Placed after the row's name, so
 * the name still leads: "Lanework, agents running".
 */
export function RunningNote({ agents }: { agents: RunningAgent[] }) {
  if (agents.length === 0) return null;
  return <span className="sr-only">, agents running</span>;
}

/** Shared inner content of a project list row. */
export function ProjectRowContent({
  project,
  label,
  subtitle,
  agents,
  pinned,
}: {
  project: Project;
  label: string;
  subtitle?: string | null;
  agents: RunningAgent[];
  pinned: boolean;
}) {
  return (
    <>
      <span className="relative shrink-0">
        <ProjectTile
          project={project}
          className="size-4.5 rounded-[5px] text-[length:calc(9.5px*var(--lw-font-scale,1))]"
        />
        <RunningDot agents={agents} />
      </span>
      {subtitle ? (
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate">{label}</span>
          <span className="text-muted-foreground truncate text-xs">
            {subtitle}
          </span>
        </span>
      ) : (
        <span className="truncate">{label}</span>
      )}
      <RunningNote agents={agents} />
      {/* Pinned rows lead the list; the mark says why this one is up. */}
      {pinned && (
        <HugeiconsIcon
          icon={PinIcon}
          className="text-muted-foreground size-3 shrink-0"
          strokeWidth={1.8}
          aria-label="Pinned"
        />
      )}
      {isLocalProject(project) && (
        <LocalBadge className="ml-auto h-4.5 px-1.5" />
      )}
    </>
  );
}

/** Shared collapsible namespace group for project lists. */
export function ProjectGroupSection({
  namespace,
  projects,
  expanded,
  searching,
  holdsActive = false,
  runningIn,
  onToggle,
  renderProject,
}: {
  namespace: string;
  projects: Project[];
  expanded: boolean;
  searching: boolean;
  holdsActive?: boolean;
  runningIn: (project: Project) => RunningAgent[];
  onToggle: (collapsed: boolean) => void;
  renderProject: (project: Project, label: string) => ReactNode;
}) {
  const agents = expanded ? [] : projects.flatMap(runningIn);
  return (
    <div className="flex flex-col gap-px">
      <button
        type="button"
        data-namespace={namespace}
        aria-expanded={expanded}
        // While searching every group stays open. Not `disabled`: ↑ ↓ would
        // stop at a row it cannot focus.
        aria-disabled={searching || undefined}
        onClick={() => {
          if (!searching) onToggle(expanded);
        }}
        onKeyDown={(event) => {
          if (searching) return;
          // → opens a group and ← folds it, as in a tree.
          if (event.key === "ArrowRight" && !expanded) onToggle(false);
          else if (event.key === "ArrowLeft" && expanded) onToggle(true);
        }}
        className={`${RAIL_ROW} relative focus-visible:bg-foreground/[0.08] flex h-6.5 shrink-0 items-center gap-2 rounded-md px-1.5 text-left text-[length:calc(13px*var(--lw-font-scale,1))] focus:outline-none ${!expanded && holdsActive ? "bg-foreground/[0.08]" : ""}`}
      >
        <span className="relative grid size-4.5 shrink-0 place-items-center">
          <HugeiconsIcon
            icon={ArrowRight01Icon}
            className={`text-muted-foreground size-3.25 transition-transform duration-150 motion-reduce:transition-none ${expanded ? "rotate-90" : ""}`}
            strokeWidth={2}
            aria-hidden="true"
          />
          {!expanded && <RunningDot agents={agents} />}
        </span>
        <span className="truncate">{namespace}</span>
        {!expanded && <RunningNote agents={agents} />}
      </button>
      {expanded && (
        // The guide line runs down from the chevron's middle (6px padding +
        // half its 18px), and a short indent keeps the rows close to the edge.
        <fieldset
          aria-label={namespace}
          className="border-foreground/10 ml-[14.5px] flex min-w-0 flex-col gap-px border-l pl-1"
        >
          {projects.map((project) =>
            renderProject(project, project.name.slice(namespace.length + 1)),
          )}
        </fieldset>
      )}
    </div>
  );
}

/** Handles ↑ / ↓ keyboard navigation between project rows and group headers. */
export function handleProjectListKeyDown(
  event: KeyboardEvent<HTMLDivElement>,
  list: HTMLDivElement | null,
  searchInput: HTMLInputElement | null,
) {
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  const rows = [
    ...(list?.querySelectorAll<HTMLButtonElement>(
      "[role=option], [data-namespace]",
    ) ?? []),
  ];
  const at = rows.indexOf(document.activeElement as HTMLButtonElement);
  if (at < 0) return;
  event.preventDefault();
  const next = at + (event.key === "ArrowDown" ? 1 : -1);
  if (next < 0) searchInput?.focus();
  else rows[Math.min(next, rows.length - 1)]?.focus();
}
