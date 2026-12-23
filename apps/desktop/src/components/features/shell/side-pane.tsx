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
import { useEffect, useRef } from "react";
import type { AgentSession, TerminalSession } from "#/../shared/terminal";
import { SubagentView } from "#/components/shared/agents/embedded-subagent";
import { OrbitSpinner } from "#/components/shared/common/orbit-spinner";
import { ConversationView } from "#/components/shared/conversation/embedded-conversation";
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
import { cn } from "#/lib/utils";
import { useAgentSessions } from "#/stores/agent-sessions";
import { useFiles } from "#/stores/files";
import { type SidePaneTab, useSidePane } from "#/stores/side-pane";
import { useTerminal } from "#/stores/terminal";
import { SideChatView } from "./side-chat";

/**
 * Active tab chip look: white on light ground, lifted surface on dark ground.
 */
const ACTIVE_CHIP =
  "bg-background border-panel-edge shadow-[0_1px_2px_rgb(0_0_0/0.04)] dark:bg-muted dark:border-foreground/10 dark:text-foreground";

function tabIcon(kind: SidePaneTab["kind"]) {
  switch (kind) {
    case "subagent":
      return Robot02Icon;
    case "conversation":
    case "side-chat":
      return BubbleChatIcon;
    case "launcher":
      return SidebarRight01Icon;
    case "changes":
      return GitCommitIcon;
    case "terminal":
      return ComputerTerminal01Icon;
    case "files":
    case "file":
      return Folder02Icon;
  }
}

function resolveTabTitle(
  tab: SidePaneTab,
  sessions: AgentSession[] | undefined,
  terminals?: TerminalSession[],
  file?: string | null,
): string {
  if (tab.kind === "side-chat") return tab.title || "Side chat";
  if (tab.kind === "launcher") return tab.title || "New tab";
  if (tab.kind === "changes") return tab.title || "Changes";
  if (tab.kind === "terminal") {
    const found = terminals?.find((entry) => entry.id === tab.sessionId)?.shell;
    return found || tab.title || "Terminal";
  }
  if (tab.kind === "files") return tab.title || "Files";
  if (tab.kind === "file")
    return file?.slice(file.lastIndexOf("/") + 1) || tab.title || "File";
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

/** The path open in Files, which a `file` tab shows and is named after. */
function useOpenFile(slug: string): string | null {
  return useFiles((state) => (state.slug === slug ? state.active : null));
}

/**
 * The open file alone. Closing it (⌘W, or deleting it) closes the tab, which
 * has no tree to pick another from.
 */
function SidePaneFile({ slug, tabKey }: { slug: string; tabKey: string }) {
  const file = useOpenFile(slug);
  const closeTab = useSidePane((state) => state.closeTab);
  const shown = useRef(false);
  useEffect(() => {
    if (file) shown.current = true;
    else if (shown.current) closeTab(tabKey);
  }, [file, closeTab, tabKey]);
  return <FilesLayout slug={slug} tree={false} />;
}

/**
 * Side-pane tabs rendered inside the right pane's top bar.
 */
function SidePaneTabs({ activeTab }: { activeTab: SidePaneTab }) {
  const tabs = useSidePane((state) => state.tabs);
  const selectTab = useSidePane((state) => state.selectTab);
  const closeTab = useSidePane((state) => state.closeTab);
  const openLauncher = useSidePane((state) => state.openLauncher);
  const project = useProjectKey(activeTab.slug);
  const sessions = useAgentSessions((state) =>
    project ? state.byProject[project] : undefined,
  );
  const terminals = useTerminal((state) =>
    project ? state.sessions[project] : undefined,
  );

  const file = useOpenFile(activeTab.slug);

  const handleCloseTab = (tab: SidePaneTab) => {
    if (tab.kind === "terminal" && project) {
      void useTerminal.getState().close(project, tab.sessionId);
    }
    closeTab(tab.key);
  };

  return (
    <div className="flex h-full min-w-0 flex-1 items-center">
      <div
        role="tablist"
        aria-label="Side panel tabs"
        data-testid="side-pane-tabs"
        className="flex h-full min-w-0 items-center gap-1.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {tabs.map((tab) => {
          const selected = tab.key === activeTab.key;
          const title = resolveTabTitle(tab, sessions, terminals, file);
          const working = isTabWorking(tab, sessions);
          return (
            <div
              key={tab.key}
              data-tab={tab.key}
              className={cn(
                "group/tab relative flex h-8 max-w-52 min-w-24 shrink-0 items-center rounded-lg border transition-colors duration-150",
                selected
                  ? ACTIVE_CHIP
                  : "text-muted-foreground hover:text-foreground border-transparent bg-foreground/[0.04] hover:bg-rail-hover",
              )}
              onAuxClick={(event) => {
                if (event.button !== 1) return;
                event.preventDefault();
                handleCloseTab(tab);
              }}
            >
              <Tooltip>
                <TooltipTrigger
                  render={
                    <button
                      type="button"
                      role="tab"
                      aria-selected={selected}
                      onClick={() => selectTab(tab.key)}
                      className="flex h-full min-w-0 flex-1 items-center gap-2 px-2.5 text-left text-[length:calc(13px*var(--lw-font-scale,1))] outline-none"
                    />
                  }
                >
                  <span className="grid size-4 shrink-0 place-items-center transition-opacity duration-150 group-hover/tab:opacity-0 group-has-[button:focus-visible]/tab:opacity-0">
                    {working ? (
                      <OrbitSpinner className="text-foreground size-3.5" />
                    ) : tab.kind === "file" && file ? (
                      <FileTypeIcon path={file} className="size-3.5" />
                    ) : (
                      <HugeiconsIcon
                        icon={tabIcon(tab.kind)}
                        className="size-3.5"
                        strokeWidth={1.8}
                        aria-hidden="true"
                      />
                    )}
                  </span>
                  <span
                    className={cn("truncate pr-0.5", selected && "font-medium")}
                  >
                    {title}
                  </span>
                </TooltipTrigger>
                <TooltipContent className="max-w-md break-words">
                  {title}
                </TooltipContent>
              </Tooltip>
              <Tooltip>
                <TooltipTrigger
                  render={
                    <button
                      type="button"
                      aria-label={`Close ${title}`}
                      onClick={(event) => {
                        event.stopPropagation();
                        handleCloseTab(tab);
                      }}
                      className="text-muted-foreground hover:text-foreground hover:bg-foreground/[0.06] absolute top-1/2 left-2 grid size-5 -translate-y-1/2 place-items-center rounded-md opacity-0 transition-opacity duration-150 group-hover/tab:opacity-100 focus-visible:opacity-100"
                    />
                  }
                >
                  <HugeiconsIcon
                    icon={Cancel01Icon}
                    className="size-3"
                    strokeWidth={2}
                    aria-hidden="true"
                  />
                </TooltipTrigger>
                <TooltipContent>Close tab</TooltipContent>
              </Tooltip>
            </div>
          );
        })}
      </div>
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
        <TooltipContent>New tab</TooltipContent>
      </Tooltip>
    </div>
  );
}

function SidePaneContent({ activeTab }: { activeTab: SidePaneTab }) {
  const closeAll = useSidePane((state) => state.closeAll);
  const project = useProjectKey(activeTab.slug);
  const sessions = useAgentSessions((state) =>
    project ? state.byProject[project] : undefined,
  );
  const terminals = useTerminal((state) =>
    project ? state.sessions[project] : undefined,
  );

  const file = useOpenFile(activeTab.slug);
  const activeTitle = resolveTabTitle(activeTab, sessions, terminals, file);

  return (
    <aside
      aria-label={`Side panel — ${activeTitle}`}
      data-testid="side-pane"
      className="bg-background flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
    >
      <header className="window-drag-region flex h-11 min-w-0 shrink-0 items-center gap-2 px-2.5">
        <SidePaneTabs activeTab={activeTab} />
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
        {activeTab.kind === "file" && (
          <SidePaneFile
            key={activeTab.key}
            slug={activeTab.slug}
            tabKey={activeTab.key}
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
 * Opens an existing un-tabbed terminal session or spawns a new shell in the
 * right side pane, opening the pane and focusing the tab.
 */
export function openSidePaneTerminal(
  slug: string,
  project: string,
  replaceKey?: string,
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
  const available = existing.find((session) => !openIds.has(session.id));
  if (available) {
    terminal.setOpen(project, true);
    useSidePane.getState().openTerminal(slug, available.id, replaceKey);
    return;
  }
  void terminal.spawn(project, "shell").then(() => {
    const spawned =
      useTerminal.getState().active[project] ??
      useTerminal.getState().sessions[project]?.at(-1)?.id;
    if (spawned) useSidePane.getState().openTerminal(slug, spawned, replaceKey);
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

export function SidePane() {
  const open = useSidePane((state) => state.open);
  const tabs = useSidePane((state) => state.tabs);
  const activeId = useSidePane((state) => state.activeId);
  const { slug } = useParams({ strict: false }) as { slug?: string };
  if (!open) return null;
  const activeTab = tabs.find((tab) => tab.key === activeId) ?? tabs[0] ?? null;
  if (!activeTab) {
    return slug ? <SidePaneLauncher slug={slug} /> : null;
  }
  return <SidePaneContent activeTab={activeTab} />;
}
