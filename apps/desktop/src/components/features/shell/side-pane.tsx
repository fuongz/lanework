import {
  ArrowExpand01Icon,
  BubbleChatIcon,
  Cancel01Icon,
  Robot02Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useRef } from "react";
import type { AgentSession } from "#/../shared/terminal";
import { isTerminalAgent } from "#/../shared/terminal";
import { SubagentView } from "#/components/shared/agents/embedded-subagent";
import { OrbitSpinner } from "#/components/shared/common/orbit-spinner";
import { ConversationView } from "#/components/shared/conversation/embedded-conversation";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "#/components/ui/tooltip";
import { useProjectKey } from "#/hooks/use-project-key";
import { cn } from "#/lib/utils";
import { useAgentSessions } from "#/stores/agent-sessions";
import { type SidePaneTab, useSidePane } from "#/stores/side-pane";

/**
 * Matches `session-tabs.tsx`'s active chip look: white on light ground,
 * lifted surface on dark ground.
 */
const ACTIVE_CHIP =
  "bg-background border-panel-edge shadow-[0_1px_2px_rgb(0_0_0/0.04)] dark:bg-muted dark:border-foreground/10 dark:text-foreground";

function resolveTabTitle(
  tab: SidePaneTab,
  sessions: AgentSession[] | undefined,
): string {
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
  return (
    sessions
      .find((entry) => entry.id === tab.conversation)
      ?.subagents.find((entry) => entry.id === tab.sub)?.working ?? false
  );
}

/**
 * Side-pane tabs rendered in the window titlebar beside the session tabs,
 * separated by a vertical divider.
 */
export function SidePaneTabs() {
  const tabs = useSidePane((state) => state.tabs);
  const activeId = useSidePane((state) => state.activeId);
  const panelPx = useSidePane((state) => state.panelPx);
  const selectTab = useSidePane((state) => state.selectTab);
  const closeTab = useSidePane((state) => state.closeTab);
  const activeTab = tabs.find((tab) => tab.key === activeId) ?? tabs[0] ?? null;
  const project = useProjectKey(activeTab?.slug ?? "");
  const sessions = useAgentSessions((state) =>
    project ? state.byProject[project] : undefined,
  );

  if (tabs.length === 0 || !activeTab) return null;

  // `.window-titlebar-slot` has `right: 12px`, while the card has `mr-1.5` (6px)
  // + 1px border (7px from right edge), so subtracting 5px aligns the left
  // `|` divider directly above the ResizableHandle.
  const alignedWidth =
    panelPx !== null && panelPx > 5 ? panelPx - 5 : undefined;

  return (
    <div
      style={alignedWidth ? { width: alignedWidth } : undefined}
      className="flex h-full min-w-0 shrink-0 items-center self-stretch"
    >
      <span
        aria-hidden="true"
        className="bg-border mr-2 h-4 w-px shrink-0"
        data-testid="side-pane-tabs-divider"
      />
      <div
        role="tablist"
        aria-label="Side panel tabs"
        data-testid="side-pane-tabs"
        className="flex h-full min-w-0 items-center gap-1.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {tabs.map((tab) => {
          const selected = tab.key === activeTab.key;
          const title = resolveTabTitle(tab, sessions);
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
                closeTab(tab.key);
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
                    ) : (
                      <HugeiconsIcon
                        icon={
                          tab.kind === "subagent" ? Robot02Icon : BubbleChatIcon
                        }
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
                        closeTab(tab.key);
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
    </div>
  );
}

function SidePaneContent({ activeTab }: { activeTab: SidePaneTab }) {
  const navigate = useNavigate();
  const closeTab = useSidePane((state) => state.closeTab);
  const closeAll = useSidePane((state) => state.closeAll);
  const setPanelPx = useSidePane((state) => state.setPanelPx);
  const asideRef = useRef<HTMLElement | null>(null);
  const project = useProjectKey(activeTab.slug);
  const sessions = useAgentSessions((state) =>
    project ? state.byProject[project] : undefined,
  );

  useEffect(() => {
    const el = asideRef.current;
    if (!el) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setPanelPx(Math.round(entry.contentRect.width));
    });
    observer.observe(el);
    return () => {
      observer.disconnect();
      setPanelPx(null);
    };
  }, [setPanelPx]);

  const activeTitle = resolveTabTitle(activeTab, sessions);

  const openFullView = () => {
    if (activeTab.kind === "subagent") {
      const agent = isTerminalAgent(activeTab.agent)
        ? activeTab.agent
        : "claude";
      void navigate({
        to: "/w/$slug/agents/sub/$conversation/$sub",
        params: {
          slug: activeTab.slug,
          conversation: activeTab.conversation,
          sub: activeTab.sub,
        },
        search: activeTab.run ? { agent, run: activeTab.run } : { agent },
      });
    } else {
      void navigate({
        to: "/w/$slug/agents/chat/$conversation",
        params: { slug: activeTab.slug, conversation: activeTab.id },
      });
    }
    closeTab(activeTab.key);
  };

  return (
    <aside
      ref={asideRef}
      aria-label={`Side panel — ${activeTitle}`}
      data-testid="side-pane"
      className="bg-background flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
    >
      <header className="border-border flex h-11 min-w-0 shrink-0 items-center gap-2 border-b px-3">
        <HugeiconsIcon
          icon={activeTab.kind === "subagent" ? Robot02Icon : BubbleChatIcon}
          className="text-muted-foreground size-3.5 shrink-0"
          strokeWidth={1.8}
          aria-hidden="true"
        />
        <h2 className="text-foreground min-w-0 flex-1 text-[length:calc(13px*var(--lw-font-scale,1))] font-semibold">
          <Tooltip>
            <TooltipTrigger render={<span className="block truncate" />}>
              {activeTitle}
            </TooltipTrigger>
            <TooltipContent className="max-w-md break-words">
              {activeTitle}
            </TooltipContent>
          </Tooltip>
        </h2>
        <Tooltip>
          <TooltipTrigger
            render={
              <button
                type="button"
                onClick={openFullView}
                data-testid="side-pane-full-view"
                className="text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2 text-xs font-medium transition-colors"
              />
            }
          >
            <HugeiconsIcon
              icon={ArrowExpand01Icon}
              className="size-3.5 shrink-0"
              strokeWidth={1.8}
              aria-hidden="true"
            />
            <span>Full view</span>
          </TooltipTrigger>
          <TooltipContent>Open in full view</TooltipContent>
        </Tooltip>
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
        {activeTab.kind === "subagent" ? (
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
        ) : (
          <ConversationView
            key={activeTab.key}
            embedded={{
              slug: activeTab.slug,
              id: activeTab.id,
            }}
          />
        )}
      </div>
    </aside>
  );
}

export function SidePane() {
  const tabs = useSidePane((state) => state.tabs);
  const activeId = useSidePane((state) => state.activeId);
  const activeTab = tabs.find((tab) => tab.key === activeId) ?? tabs[0] ?? null;
  if (!activeTab) return null;
  return <SidePaneContent activeTab={activeTab} />;
}
