import {
  closestCenter,
  DndContext,
  type DragEndEvent,
  type DragOverEvent,
  type Modifier,
  PointerSensor,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import {
  Add01Icon,
  BubbleChatIcon,
  Cancel01Icon,
  ComputerTerminal01Icon,
  Folder02Icon,
  GitCommitIcon,
  Robot02Icon,
  SidebarRight01Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useParams } from "@tanstack/react-router";
import { motion } from "motion/react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { TeamLead } from "#/../shared/orchestration";
import type { AgentSession, TerminalSession } from "#/../shared/terminal";
import { SessionFileView } from "#/components/features/repo/session-file-view";
import { SubagentView } from "#/components/shared/agents/embedded-subagent";
import { OrbitSpinner } from "#/components/shared/common/orbit-spinner";
import { ConductorMark } from "#/components/shared/conductors/conductor-mark";
import { useTeamLeads } from "#/components/shared/conversation/composer";
import {
  ConversationView,
  ReportsView,
} from "#/components/shared/conversation/embedded-conversation";
import { FileTypeIcon } from "#/components/shared/diff/diff-icons";
import { FilesLayout, GitLayout } from "#/components/shared/repo/embedded-repo";
import { TerminalPanel } from "#/components/shared/terminal/embedded-terminal";
import { Kbd, KbdGroup } from "#/components/ui/kbd";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "#/components/ui/tooltip";
import { useProjectKey } from "#/hooks/use-project-key";
import { useAgentSessions } from "#/stores/agent-sessions";
import { type SidePaneTab, useSidePane } from "#/stores/side-pane";
import { useTerminal } from "#/stores/terminal";
import { shiftFor } from "./project-reorder-list.order";
import { SideChatView } from "./side-chat";
import { SidePaneFile, useFileTabs } from "./side-pane.files";
import { closeSidePaneTab } from "./side-pane.keys";
import { SidePaneTabChip } from "./side-pane.tab";

function tabIcon(kind: SidePaneTab["kind"]) {
  switch (kind) {
    case "subagent":
      return Robot02Icon;
    case "conversation":
    case "side-chat":
    case "reports":
      return BubbleChatIcon;
    case "launcher":
      return SidebarRight01Icon;
    case "changes":
      return GitCommitIcon;
    case "terminal":
      return ComputerTerminal01Icon;
    case "files":
    case "file":
    case "session-file":
      return Folder02Icon;
  }
}

/** The conductor (or the Assistant) whose own conversation a tab shows. */
function conductorIdOf(
  tab: SidePaneTab,
  sessions: AgentSession[] | undefined,
): string | null {
  if (tab.kind !== "conversation") return null;
  return sessions?.find((entry) => entry.id === tab.id)?.conductor ?? null;
}

function resolveTabTitle(
  tab: SidePaneTab,
  sessions: AgentSession[] | undefined,
  terminals?: TerminalSession[],
): string {
  if (tab.kind === "side-chat") return tab.title || "Side chat";
  if (tab.kind === "launcher") return tab.title || "New tab";
  if (tab.kind === "reports") return tab.conductor;
  if (tab.kind === "changes") return tab.title || "Changes";
  if (tab.kind === "terminal") {
    const found = terminals?.find((entry) => entry.id === tab.sessionId)?.shell;
    return found || tab.title || "Terminal";
  }
  if (tab.kind === "files") return tab.title || "Files";
  if (tab.kind === "file" || tab.kind === "session-file")
    return tab.title || "File";
  if (sessions) {
    if (tab.kind === "conversation") {
      const found = sessions.find((entry) => entry.id === tab.id)?.title;
      if (found) return found;
    } else {
      const found = sessions
        .find((entry) => entry.id === tab.conversation)
        ?.subagents.find((entry) => entry.id === tab.sub)?.title;
      if (found) return found;
    }
  }
  return tab.title || (tab.kind === "subagent" ? "Sub-agent" : "Conversation");
}

/**
 * What a tab goes by. A conductor's chat has its name and mark, as in the
 * rail, not the first thing said in it. `title` is null while that is still
 * being read, so the tab never shows one name and then another.
 */
interface TabName {
  title: string | null;
  lead: TeamLead | null;
}

function isTabWorking(
  tab: SidePaneTab,
  sessions: AgentSession[] | undefined,
): boolean {
  if (!sessions) return false;
  if (tab.kind === "conversation") {
    return sessions.find((entry) => entry.id === tab.id)?.working ?? false;
  }
  if (tab.kind === "subagent") {
    return (
      sessions
        .find((entry) => entry.id === tab.conversation)
        ?.subagents.find((entry) => entry.id === tab.sub)?.working ?? false
    );
  }
  return false;
}

/** The strip's `gap-1.5`. */
const TAB_GAP_PX = 6;

/**
 * Side-pane tabs rendered inside the right pane's top bar.
 */
function SidePaneTabs({
  tabs,
  activeTab,
  nameOf,
}: {
  tabs: SidePaneTab[];
  activeTab: SidePaneTab;
  nameOf: (tab: SidePaneTab) => TabName;
}) {
  const selectTab = useSidePane((state) => state.selectTab);
  const moveTab = useSidePane((state) => state.moveTab);
  const openLauncher = useSidePane((state) => state.openLauncher);
  const project = useProjectKey(activeTab.slug);
  const sessions = useAgentSessions((state) =>
    project ? state.byProject[project] : undefined,
  );

  // A tab opened from the chat may land past the strip's edge.
  const strip = useRef<HTMLDivElement>(null);
  useEffect(() => {
    strip.current
      ?.querySelector(`[data-tab="${CSS.escape(activeTab.key)}"]`)
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [activeTab.key]);

  // A small threshold, so a plain click still picks the tab.
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
  );
  const [dragging, setDragging] = useState<{
    from: number;
    to: number;
    size: number;
  } | null>(null);
  const indexOf = (key: string | number | undefined) =>
    tabs.findIndex((tab) => tab.key === key);
  const onDragOver = (event: DragOverEvent) => {
    const from = indexOf(event.active.id);
    const over = indexOf(event.over?.id);
    setDragging({
      from,
      to: over < 0 ? from : over,
      // Plus the strip's gap: the others step aside by a whole slot.
      size: (event.active.rect.current.initial?.width ?? 0) + TAB_GAP_PX,
    });
  };
  const onDragEnd = (event: DragEndEvent) => {
    const to = indexOf(event.over?.id);
    if (to >= 0) moveTab(String(event.active.id), to);
    setDragging(null);
  };
  // Along the strip and inside it, as a terminal's tab.
  const alongStrip: Modifier = useCallback(
    ({ transform, draggingNodeRect }) => {
      const bounds = strip.current?.getBoundingClientRect();
      if (!bounds || !draggingNodeRect) return { ...transform, y: 0 };
      const x = Math.min(
        bounds.right - draggingNodeRect.right,
        Math.max(bounds.left - draggingNodeRect.left, transform.x),
      );
      return { ...transform, x, y: 0 };
    },
    [],
  );

  return (
    <div className="flex h-full min-w-0 flex-1 items-center">
      <DndContext
        sensors={sensors}
        collisionDetection={closestCenter}
        modifiers={[alongStrip]}
        onDragOver={onDragOver}
        onDragEnd={onDragEnd}
        onDragCancel={() => setDragging(null)}
      >
        <motion.div
          ref={strip}
          layoutScroll
          role="tablist"
          aria-label="Side panel tabs"
          data-testid="side-pane-tabs"
          className="flex h-full min-w-0 items-center gap-1.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        >
          {tabs.map((tab, index) => {
            const { title, lead } = nameOf(tab);
            const isFile = tab.kind === "file" || tab.kind === "session-file";
            return (
              <SidePaneTabChip
                key={tab.key}
                id={tab.key}
                title={title}
                hint={isFile ? tab.path : title}
                icon={
                  isTabWorking(tab, sessions) ? (
                    <OrbitSpinner className="text-foreground size-3.5" />
                  ) : isFile ? (
                    <FileTypeIcon path={tab.path} className="size-3.5" />
                  ) : lead ? (
                    <ConductorMark
                      lead={lead}
                      className={lead.avatar ? "size-4" : "size-3.5"}
                      strokeWidth={1.8}
                    />
                  ) : (
                    <HugeiconsIcon
                      icon={tabIcon(tab.kind)}
                      className="size-3.5"
                      strokeWidth={1.8}
                      aria-hidden="true"
                    />
                  )
                }
                selected={tab.key === activeTab.key}
                shift={shiftFor(index, dragging)}
                onSelect={() => selectTab(tab.key)}
                onClose={() => closeSidePaneTab(tab)}
                onMove={(delta) => moveTab(tab.key, index + delta)}
              />
            );
          })}
        </motion.div>
      </DndContext>
      <Tooltip>
        <TooltipTrigger
          render={
            <button
              type="button"
              aria-label="New tab"
              data-testid="side-pane-new-tab"
              onClick={() => openLauncher(activeTab.slug)}
              className="text-muted-foreground hover:text-foreground hover:bg-rail-hover ml-1 grid size-7 shrink-0 place-items-center rounded-lg transition-colors duration-150"
            />
          }
        >
          <HugeiconsIcon
            icon={Add01Icon}
            className="size-3.5"
            strokeWidth={2}
            aria-hidden="true"
          />
        </TooltipTrigger>
        <TooltipContent>
          New tab
          <Kbd>⌘T</Kbd>
        </TooltipContent>
      </Tooltip>
    </div>
  );
}

function SidePaneContent({
  tabs,
  activeTab,
}: {
  tabs: SidePaneTab[];
  activeTab: SidePaneTab;
}) {
  const closeAll = useSidePane((state) => state.closeAll);
  const project = useProjectKey(activeTab.slug);
  const sessions = useAgentSessions((state) =>
    project ? state.byProject[project] : undefined,
  );
  const terminals = useTerminal((state) =>
    project ? state.sessions[project] : undefined,
  );

  const leads = useTeamLeads(
    project,
    tabs.some((tab) => conductorIdOf(tab, sessions) !== null),
  );
  const nameOf = (tab: SidePaneTab): TabName => {
    // The rail's list says whose chat it is: until then, no name is sure.
    if (tab.kind === "conversation" && !sessions)
      return { title: null, lead: null };
    const id = conductorIdOf(tab, sessions);
    if (id && !leads) return { title: null, lead: null };
    const lead = leads?.leads.find((entry) => entry.id === id) ?? null;
    return {
      title: lead?.name ?? resolveTabTitle(tab, sessions, terminals),
      lead,
    };
  };
  const activeTitle = nameOf(activeTab).title ?? "Loading name";

  return (
    <aside
      aria-label={`Side panel — ${activeTitle}`}
      data-testid="side-pane"
      className="bg-background flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
    >
      <header className="window-drag-region flex h-11 min-w-0 shrink-0 items-center gap-2 px-2.5">
        <SidePaneTabs tabs={tabs} activeTab={activeTab} nameOf={nameOf} />
        <Tooltip>
          <TooltipTrigger
            render={
              <button
                type="button"
                onClick={closeAll}
                aria-label="Close panel"
                data-testid="side-pane-close"
                className="text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground grid size-7 shrink-0 place-items-center rounded-md transition-colors"
              />
            }
          >
            <HugeiconsIcon
              icon={Cancel01Icon}
              className="size-3.5"
              strokeWidth={1.8}
              aria-hidden="true"
            />
          </TooltipTrigger>
          <TooltipContent>Close panel</TooltipContent>
        </Tooltip>
      </header>

      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        {activeTab.kind === "subagent" && (
          <SubagentView
            key={activeTab.key}
            embedded={{
              slug: activeTab.slug,
              conversation: activeTab.conversation,
              sub: activeTab.sub,
              agent: activeTab.agent,
              run: activeTab.run ?? null,
            }}
          />
        )}
        {activeTab.kind === "conversation" && (
          <ConversationView
            key={activeTab.key}
            embedded={{
              slug: activeTab.slug,
              id: activeTab.id,
            }}
          />
        )}
        {activeTab.kind === "reports" && (
          <ReportsView
            key={activeTab.turns[0]?.id}
            slug={activeTab.slug}
            turns={activeTab.turns}
          />
        )}
        {activeTab.kind === "side-chat" && (
          <SideChatView
            key={activeTab.key}
            slug={activeTab.slug}
            tabKey={activeTab.key}
            tabId={activeTab.id}
          />
        )}
        {activeTab.kind === "launcher" && (
          <SidePaneLauncherBody
            slug={activeTab.slug}
            replaceKey={activeTab.key}
          />
        )}
        {activeTab.kind === "changes" && (
          <GitLayout key={activeTab.key} slug={activeTab.slug} embedded />
        )}
        {activeTab.kind === "files" && (
          <FilesLayout key={activeTab.key} slug={activeTab.slug} />
        )}
        {activeTab.kind === "file" && <SidePaneFile tab={activeTab} />}
        {activeTab.kind === "session-file" && (
          <SessionFileView
            key={`${activeTab.path}:${activeTab.seq}`}
            slug={activeTab.slug}
            conversation={activeTab.conversation}
            path={activeTab.path}
            line={activeTab.line}
          />
        )}
        {activeTab.kind === "terminal" && project && (
          <TerminalPanel
            key={activeTab.key}
            project={project}
            sessionId={activeTab.sessionId}
          />
        )}
      </div>
    </aside>
  );
}

/**
 * Opens an existing side-pane or unlocated terminal session or spawns a new
 * shell in the right side pane, opening the pane and focusing the tab.
 */
export function openSidePaneTerminal(
  slug: string,
  project: string,
  replaceKey?: string,
  onReady?: () => void,
) {
  const terminal = useTerminal.getState();
  const existing = terminal.sessions[project] ?? [];
  const openIds = new Set(
    useSidePane
      .getState()
      .tabs.filter(
        (tab): tab is Extract<SidePaneTab, { kind: "terminal" }> =>
          tab.kind === "terminal" && tab.slug === slug,
      )
      .map((tab) => tab.sessionId),
  );
  const available = existing.find(
    (session) =>
      !openIds.has(session.id) && terminal.locations[session.id] !== "panel",
  );
  if (available) {
    terminal.setLocation(project, available.id, "pane");
    useSidePane.getState().openTerminal(slug, available.id, replaceKey);
    onReady?.();
    return;
  }
  void terminal.spawn(project, "shell", undefined, "pane").then((spawned) => {
    if (!spawned) return;
    const pane = useSidePane.getState();
    pane.openTerminal(slug, spawned.id, replaceKey);
    if (pane.slug === slug) onReady?.();
  });
}

function SidePaneLauncherBody({
  slug,
  replaceKey,
}: {
  slug: string;
  replaceKey?: string;
}) {
  const openSideChat = useSidePane((state) => state.openSideChat);
  const openChanges = useSidePane((state) => state.openChanges);
  const openFiles = useSidePane((state) => state.openFiles);
  const project = useProjectKey(slug);

  const tiles = [
    {
      id: "side-chat",
      label: "Side chat",
      description: "Start a fresh conversation in this project.",
      icon: BubbleChatIcon,
      onClick: () => openSideChat(slug, replaceKey),
    },
    {
      id: "changes",
      label: "Changes",
      description: "Inspect working tree diffs and commit changes.",
      icon: GitCommitIcon,
      onClick: () => openChanges(slug, replaceKey),
    },
    {
      id: "terminal",
      label: "Terminal",
      description: "Use this project’s shell beside your conversation.",
      icon: ComputerTerminal01Icon,
      keys: ["⌘", "`"],
      keysLabel: "Command backtick",
      onClick: () => {
        if (project) openSidePaneTerminal(slug, project, replaceKey);
      },
    },
    {
      id: "files",
      label: "Files",
      description: "Browse and edit files in this project.",
      icon: Folder02Icon,
      onClick: () => openFiles(slug, replaceKey),
    },
  ];

  return (
    <div className="@container flex min-h-0 flex-1 items-center justify-center overflow-y-auto px-6 pt-6 pb-[12%]">
      <nav aria-label="Open in side panel" className="w-full max-w-[22rem]">
        <h2 className="text-muted-foreground mb-2.5 px-0.5 text-[length:calc(12px*var(--lw-font-scale,1))] font-medium">
          Open
        </h2>
        <div className="grid grid-cols-1 gap-1.5 @[20rem]:grid-cols-2">
          {tiles.map((tile) => (
            <Tooltip key={tile.id}>
              <TooltipTrigger
                render={
                  <button
                    type="button"
                    data-testid={`side-pane-tile-${tile.id}`}
                    onClick={tile.onClick}
                    className="group/tile bg-foreground/[0.03] hover:bg-foreground/[0.06] focus-visible:ring-ring/30 flex h-10 w-full min-w-0 items-center gap-2.5 rounded-lg px-3 text-left outline-none transition-colors duration-150 focus-visible:ring-2 dark:bg-foreground/[0.04] dark:hover:bg-foreground/[0.08]"
                  />
                }
              >
                <HugeiconsIcon
                  icon={tile.icon}
                  className="text-muted-foreground group-hover/tile:text-foreground size-4 shrink-0 transition-colors duration-150"
                  strokeWidth={1.7}
                  aria-hidden="true"
                />
                <span className="text-foreground min-w-0 flex-1 truncate text-[length:calc(13px*var(--lw-font-scale,1))]">
                  {tile.label}
                </span>
                {tile.keys ? (
                  <KbdGroup
                    aria-label={tile.keysLabel}
                    className="shrink-0 opacity-70 group-hover/tile:opacity-100"
                  >
                    {tile.keys.map((key) => (
                      <Kbd key={key} className="bg-transparent">
                        {key}
                      </Kbd>
                    ))}
                  </KbdGroup>
                ) : null}
              </TooltipTrigger>
              <TooltipContent side="bottom">{tile.description}</TooltipContent>
            </Tooltip>
          ))}
        </div>
      </nav>
    </div>
  );
}

function SidePaneLauncher({ slug }: { slug: string }) {
  const closeAll = useSidePane((state) => state.closeAll);

  return (
    <aside
      aria-label="Side panel launcher"
      data-testid="side-pane"
      className="bg-background flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
    >
      <header className="window-drag-region border-border flex h-11 min-w-0 shrink-0 items-center gap-2 border-b px-3">
        <HugeiconsIcon
          icon={SidebarRight01Icon}
          className="text-muted-foreground size-3.5 shrink-0"
          strokeWidth={1.8}
          aria-hidden="true"
        />
        <h2 className="text-foreground min-w-0 flex-1 truncate text-[length:calc(13px*var(--lw-font-scale,1))] font-semibold">
          Side panel
        </h2>
        <Tooltip>
          <TooltipTrigger
            render={
              <button
                type="button"
                onClick={closeAll}
                aria-label="Close panel"
                data-testid="side-pane-close"
                className="text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground grid size-7 shrink-0 place-items-center rounded-md transition-colors"
              />
            }
          >
            <HugeiconsIcon
              icon={Cancel01Icon}
              className="size-3.5"
              strokeWidth={1.8}
              aria-hidden="true"
            />
          </TooltipTrigger>
          <TooltipContent>Close panel</TooltipContent>
        </Tooltip>
      </header>
      <SidePaneLauncherBody slug={slug} />
    </aside>
  );
}

/** The panel's tabs; while it shuts, the ones it had, so it leaves whole. */
export function SidePane() {
  const open = useSidePane((state) => state.open);
  const tabs = useSidePane((state) => state.tabs);
  const activeId = useSidePane((state) => state.activeId);
  const { slug } = useParams({ strict: false }) as { slug?: string };
  const [shown, setShown] = useState({ tabs, activeId });
  if (open && (shown.tabs !== tabs || shown.activeId !== activeId))
    setShown({ tabs, activeId });
  useFileTabs();
  // Filtered here, not in what is kept: a new array there would never equal
  // the store's, and the check above would set state on every render.
  const own = shown.tabs.filter((tab) => tab.slug === slug);
  const activeTab =
    own.find((tab) => tab.key === shown.activeId) ?? own[0] ?? null;
  if (!activeTab) {
    return slug ? <SidePaneLauncher slug={slug} /> : null;
  }
  return <SidePaneContent tabs={own} activeTab={activeTab} />;
}
