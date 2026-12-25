import {
  ChartHistogramIcon,
  SidebarLeftIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import {
  Outlet,
  useNavigate,
  useParams,
  useRouterState,
} from "@tanstack/react-router";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { usePanelRef } from "react-resizable-panels";
import { QuickOpen } from "#/components/features/repo/quick-open";
import { PortsStrip } from "#/components/features/terminal/ports-strip";
import { useTerminalSessions } from "#/components/features/terminal/use-terminal-sessions";
import { UpdateIsland } from "#/components/features/updater/update-island";
import { HarnessIsland } from "#/components/shared/agents/harness-island";
import { useSessionCycleKeys } from "#/components/shared/agents/session-nav";
import { LocalIndicator } from "#/components/shared/auth/local-mode";
import {
  BroadcastBadge,
  WindowTitlebarHost,
} from "#/components/shared/navigation/window-titlebar";
import { ReportsDialog } from "#/components/shared/reports/reports-view";
import { TerminalPanel } from "#/components/shared/terminal/embedded-terminal";
import { Kbd } from "#/components/ui/kbd";
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "#/components/ui/resizable";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "#/components/ui/tooltip";
import { usePersistedLayout } from "#/hooks/use-persisted-layout";
import { readStored, writeStored } from "#/lib/stored";
import { cn } from "#/lib/utils";
import { useAwaitingWatch } from "#/stores/awaiting";
import { useBoard } from "#/stores/board";
import { useClaudeAuthWatch } from "#/stores/claude-auth";
import { useLayout } from "#/stores/layout";
import { useMcpAuthWatch } from "#/stores/mcp-auth";
import { type SidePaneTab, useSidePane } from "#/stores/side-pane";
import { terminalShown, useTerminal } from "#/stores/terminal";
import { AgentUsageStrip } from "./agent-usage-strip";
import { AppSidebar } from "./app-sidebar";
import { AwaitingIsland } from "./awaiting-island";
import { BoardNoticeIsland } from "./board-notice-island";
import { ClaudeAuthIsland } from "./claude-auth-island";
import { CommandPalette } from "./command-palette";
import { DictationIsland } from "./dictation-island";
import { HeldSendsPrompt } from "./held-sends-prompt";
import { HistoryButtons } from "./history-nav";
import { IslandHost } from "./island-host";
import { McpAuthIsland } from "./mcp-auth-island";
import { NotifyIsland } from "./notify-island";
import { ReopenTabsPrompt } from "./reopen-tabs-prompt";
import { openSidePaneTerminal, SidePane } from "./side-pane";
import { useSidePaneKeys } from "./side-pane.keys";
import { SidePaneSplit } from "./side-pane.split";
import { UsageForecastIsland } from "./usage-forecast-island";

const RAIL_DEFAULT_PX = 260;
/**
 * The open rail's narrowest. On macOS the project switcher sits in the title
 * bar over the rail, after the window controls, so the rail has to leave it
 * room for a project's name beside them.
 */
const RAIL_MIN_PX = 248;
const RAIL_WIDTH_KEY = "lanework:rail-width";
const RAIL_HIDDEN_KEY = "lanework:rail-hidden";
/** How long the rail glides when its button, ⌘B or focus mode moves it. */
const RAIL_GLIDE_MS = 240;

/**
 * The width the rail comes back at: the last one it was dragged to.
 *
 * NOTE: Kept here, not only in the group's saved layout. A rail last hidden
 * saved that, and `expand()` on a panel that mounted collapsed has no size to
 * go back to: it would open at its minimum.
 */
function readRailWidth(): number {
  const saved = Number(readStored(RAIL_WIDTH_KEY));
  if (Number.isFinite(saved) && saved >= RAIL_MIN_PX && saved <= 380)
    return saved;
  return RAIL_DEFAULT_PX;
}

/**
 * Whether the rail was last left hidden: by its button, ⌘B, or a drag.
 *
 * Its own key, because the group's saved layout keeps only what a drag did
 * (`onlySaveAfterUserInteractions`). The button and ⌘B hide it through the
 * panel's API, which that save ignores, so a relaunch would undo it. Focus
 * mode is never written here: it is a mode for a few minutes, not a choice.
 */
function readRailHidden(): boolean | null {
  const saved = readStored(RAIL_HIDDEN_KEY);
  return saved === "1" ? true : saved === "0" ? false : null;
}

function saveRailHidden(hidden: boolean) {
  writeStored(RAIL_HIDDEN_KEY, hidden ? "1" : "0");
}

/**
 * The window: a rail beside one scrolling pane.
 *
 * - Only the pane scrolls. A shell that scrolls as a whole takes the project
 *   switcher and the lane list off screen the moment a board is long, which
 *   is the one thing a persistent sidebar exists to prevent.
 * - The rail is a panel, not a fixed `w-60`, so it is draggable on every
 *   route. A sidebar that resizes under Pull requests and is frozen under
 *   Issues reads as a bug.
 */
export function AppShell() {
  const navigate = useNavigate();
  const { defaultLayout, onLayoutChanged } = usePersistedLayout(
    "lanework:shell",
    ["sidebar", "main"],
  );
  const focusMode = useLayout((state) => state.focusMode);
  // The front door, "/": no project is open, so nothing in the rail, the
  // switcher or the card's pages leads anywhere. The window is bare (no rail,
  // no sidebar button, no back and forward, no status bar) until a project
  // opens, and the rail comes back as it was left.
  //
  // NOTE: From the URL alone, not once the board has loaded. "/" is never a
  // project, so drawing the rail while the board is read would flash it on
  // the picker; a returning person is on their way to a project, whose shell
  // lays the rail out before its first paint.
  //
  // NOTE: The matched page's path, not `location`, which names the next page
  // before that page is ready. The shell would change around the picker still
  // on screen, and mounting it again there reads the project list again.
  const bare = useRouterState({
    select: (state) => state.matches.at(-1)?.pathname === "/",
  });
  const sidebarRef = usePanelRef();
  const railElement = useRef<HTMLDivElement | null>(null);
  const [railHidden, setRailHidden] = useState(false);
  const railWidth = useRef(readRailWidth());
  const glideTimer = useRef<number | undefined>(undefined);
  /**
   * Let the next change of the rail's size animate.
   *
   * Only for the button, ⌘B and focus mode: never a drag, which has to follow
   * the pointer, and never the restore at launch.
   *
   * - NOTE: The flag goes on the group's element directly, before the size
   *   changes, so the transition is in force when the library writes the new
   *   `flex-grow`. A React state would land in the same commit as the size
   *   and race it.
   * - `--rail-w` pins the sidebar's content at its full width while the panel
   *   narrows, so it slides out behind the edge instead of re-wrapping every
   *   label at each frame.
   */
  const glide = useCallback(() => {
    const group = railElement.current?.parentElement;
    if (!group) return;
    group.style.setProperty("--rail-w", `${railWidth.current}px`);
    group.dataset.railGliding = "true";
    window.clearTimeout(glideTimer.current);
    glideTimer.current = window.setTimeout(() => {
      delete group.dataset.railGliding;
    }, RAIL_GLIDE_MS + 60);
  }, []);
  useEffect(() => () => window.clearTimeout(glideTimer.current), []);
  const showRail = useCallback(() => {
    sidebarRef.current?.resize(`${railWidth.current}px`);
  }, [sidebarRef]);
  /**
   * Where a glide by the button, ⌘B or focus mode is headed, while it runs.
   *
   * The hidden flag (`data-rail-hidden`, on the root) and the rail's content
   * are choreographed around it, not around the rail's size:
   * - hiding, the flag goes on at once, so a page's header starts clearing
   *   the window's buttons while the rail narrows;
   * - showing, the rail's content is live at once and slides in, while the
   *   flag stays until the end.
   */
  const glideTo = useRef<"hidden" | "open" | null>(null);
  const glideEnd = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(glideEnd.current), []);
  const setHiddenFlag = useCallback((on: boolean) => {
    if (on) document.documentElement.dataset.railHidden = "true";
    else delete document.documentElement.dataset.railHidden;
  }, []);
  const hideRail = useCallback(() => {
    const panel = sidebarRef.current;
    if (!panel || panel.isCollapsed()) return;
    glide();
    glideTo.current = "hidden";
    setHiddenFlag(true);
    window.clearTimeout(glideEnd.current);
    glideEnd.current = window.setTimeout(() => {
      glideTo.current = null;
      setRailHidden(true);
    }, RAIL_GLIDE_MS);
    panel.collapse();
  }, [sidebarRef, glide, setHiddenFlag]);
  const openRail = useCallback(() => {
    glide();
    glideTo.current = "open";
    setRailHidden(false);
    window.clearTimeout(glideEnd.current);
    glideEnd.current = window.setTimeout(() => {
      glideTo.current = null;
      setHiddenFlag(false);
    }, RAIL_GLIDE_MS);
    showRail();
  }, [glide, showRail, setHiddenFlag]);
  /** The sidebar button and ⌘B: hide ↔ show. */
  const toggleRail = useCallback(() => {
    const panel = sidebarRef.current;
    if (!panel) return;
    const hiding = !panel.isCollapsed();
    if (hiding) hideRail();
    else openRail();
    saveRailHidden(hiding);
  }, [sidebarRef, hideRail, openRail]);

  // The rail as it was last left, before the first paint, each time the
  // shell comes back from the bare window.
  useLayoutEffect(() => {
    const panel = sidebarRef.current;
    if (bare || !panel) return;
    const hidden = readRailHidden();
    if (hidden === null) return;
    if (hidden && !panel.isCollapsed()) panel.collapse();
    else if (!hidden && panel.isCollapsed()) showRail();
    setHiddenFlag(hidden);
    setRailHidden(hidden);
  }, [bare, sidebarRef, showRail, setHiddenFlag]);
  // The flag is the full shell's: not the bare window's, nor Settings'.
  useEffect(() => {
    if (bare) return;
    return () => setHiddenFlag(false);
  }, [bare, setHiddenFlag]);
  const terminalRef = usePanelRef();
  // Whether Claude Code and Codex are signed in to the cloud Lanework MCP,
  // asked again on a timer and on focus; the island speaks when they are not.
  useMcpAuthWatch();
  useClaudeAuthWatch();
  // Conversations whose agent waits on the person (FE-97), followed for the
  // whole window: the island and the rail's ping both read them.
  useAwaitingWatch();
  // The project in the URL, not the board store's `active`: on the project
  // picker there is no project, so no terminal (neither the panel nor its
  // bar) rather than whichever project's was open last.
  const { slug } = useParams({ strict: false }) as { slug?: string };
  const setSidePaneProject = useSidePane((state) => state.setProject);
  const pruneSidePaneTerminals = useSidePane((state) => state.pruneTerminals);
  useLayoutEffect(() => {
    setSidePaneProject(slug ?? null);
  }, [slug, setSidePaneProject]);
  useSidePaneKeys(slug);
  const [reportsOpen, setReportsOpen] = useState(false);
  const activeProject = useBoard((state) =>
    slug ? (state.projects.find((entry) => entry.slug === slug) ?? null) : null,
  );
  const projectKey = activeProject
    ? (activeProject.id ?? activeProject.slug)
    : null;
  useSessionCycleKeys(projectKey, slug);
  // For the menu listener below; written once the render commits.
  const keyRef = useRef(projectKey);
  const slugRef = useRef(slug);
  useLayoutEffect(() => {
    keyRef.current = projectKey;
    slugRef.current = slug;
  });
  const terminalShowing = useTerminal((state) =>
    terminalShown(state, projectKey),
  );
  const terminalSessions = useTerminal((state) =>
    projectKey ? state.sessions[projectKey] : undefined,
  );
  const terminalSpawning = useTerminal((state) => state.spawning);
  useEffect(() => {
    if (!slug || !terminalSessions || terminalSpawning) return;
    pruneSidePaneTerminals(
      slug,
      new Set(terminalSessions.map((session) => session.id)),
    );
  }, [slug, terminalSessions, terminalSpawning, pruneSidePaneTerminals]);
  const bottomTerminalShowing = terminalShowing;
  const setTerminalHeight = useTerminal((state) => state.setHeight);
  const setTerminalOpen = useTerminal((state) => state.setOpen);
  useTerminalSessions(projectKey);

  // View › Open Terminal (⌘`, and ⌃`): shows and focuses an existing
  // bottom-panel shell, or opens/restores a side-pane shell (or starts one
  // there when none exists); New Terminal (⌃⇧`) starts one in the bottom panel.
  useEffect(
    () =>
      window.desktop?.terminal.onCommand((command) => {
        if (command === "toggle") {
          const currentSlug = slugRef.current;
          const project = keyRef.current;
          if (!currentSlug || !project) return;
          const terminal = useTerminal.getState();
          const sessions = terminal.sessions[project] ?? [];
          const panelShell = sessions.find(
            (session) => terminal.locations[session.id] === "panel",
          );
          if (panelShell) {
            if (!terminal.open[project]) terminal.setOpen(project, true);
            focusTerminalIn('[data-testid="bottom-terminal-panel"]');
            return;
          }
          const pane = useSidePane.getState();
          const activeTab =
            pane.tabs.find((tab) => tab.key === pane.activeId) ?? pane.tabs[0];
          const activeTerm =
            activeTab?.kind === "terminal" && activeTab.slug === currentSlug
              ? sessions.find((session) => session.id === activeTab.sessionId)
              : undefined;
          const tabbedTerm =
            activeTerm ??
            pane.tabs
              .filter(
                (tab): tab is Extract<SidePaneTab, { kind: "terminal" }> =>
                  tab.kind === "terminal" && tab.slug === currentSlug,
              )
              .map((tab) =>
                sessions.find((session) => session.id === tab.sessionId),
              )
              .find(
                (session): session is NonNullable<typeof session> => !!session,
              );
          const paneShell =
            tabbedTerm ??
            sessions.find(
              (session) => terminal.locations[session.id] === "pane",
            ) ??
            sessions.find(
              (session) => terminal.locations[session.id] === undefined,
            );
          if (paneShell) {
            terminal.setLocation(project, paneShell.id, "pane");
            useSidePane.getState().openTerminal(currentSlug, paneShell.id);
            focusTerminalIn('[data-testid="side-pane"]');
            return;
          }
          openSidePaneTerminal(currentSlug, project, undefined, () =>
            focusTerminalIn('[data-testid="side-pane"]'),
          );
          return;
        }
        void useTerminal.getState().newTerminal(keyRef.current);
      }),
    [],
  );

  // NOTE:
  // - A layout effect: a panel opened or folded after paint shows one frame
  //   of the old size first.
  // - `resize` to the remembered height, never `expand()`. A panel that
  //   mounted collapsed has no size to expand back to, and `expand()` then
  //   opens it at its 96px minimum.
  useLayoutEffect(() => {
    const panel = terminalRef.current;
    if (!panel) return;
    if (bottomTerminalShowing)
      panel.resize(`${useTerminal.getState().height}%`);
    else panel.collapse();
  }, [bottomTerminalShowing, terminalRef]);

  // Where back, forward and the sidebar button sit, and how tall the title
  // bar is, in this page's CSS px (app.css). The window controls sit at fixed
  // points while the page zooms, and on current macOS they are the larger
  // ones: 14pt lights 22.5pt apart, the last ending about 79pt in. The first
  // button's glyph follows 19pt after that (Codex's spacing), so the 24px
  // button starts at 94pt, centred on their 22pt line, as is the 44pt title
  // bar.
  //
  // Rewritten only when the zoom changes (a zoom fires `resize` too). The
  // zoom is Electron's own; resizing the window moves none of it.
  useEffect(() => {
    const root = document.documentElement;
    let applied = 0;
    const update = () => {
      // `?.()`: a window still running an older preload has no `zoomFactor`,
      // and throwing here would leave the previous numbers in place.
      const zoom = window.desktop?.zoomFactor?.() || 1;
      if (zoom === applied) return;
      applied = zoom;
      root.style.setProperty("--sidebar-toggle-left", `${94 / zoom}px`);
      root.style.setProperty("--sidebar-toggle-top", `${22 / zoom - 12}px`);
      // The window's title bar, as tall as the controls' line needs.
      root.style.setProperty("--titlebar-height", `${44 / zoom}px`);
    };
    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, []);

  // The rail's width as it is drawn, for the title bar's rule and slot and
  // for back and forward (app.css).
  //
  // NOTE: From a ResizeObserver, not React state. The panel changes size at
  // once, while a re-render lands a frame or more later; in that frame the
  // page's title has lost the rail beside it but not yet gained its
  // clearance, so "All issues" flashes under the window controls. A
  // ResizeObserver runs after layout and before paint, so the frame that
  // shows the rail gone also shows the title clear of them.
  // `bare` re-runs it: the rail mounts only once a project is open.
  // biome-ignore lint/correctness/useExhaustiveDependencies: bare remounts the rail element.
  useEffect(() => {
    const rail = railElement.current;
    if (!rail) return;
    const root = document.documentElement;
    const watch = new ResizeObserver(([entry]) => {
      if (entry)
        root.style.setProperty("--rail-width", `${entry.contentRect.width}px`);
    });
    watch.observe(rail);
    return () => watch.disconnect();
  }, [bare]);

  // View › Toggle Sidebar (⌘B), the same as the button (FE-19/D5), and
  // Settings (⌘,).
  useEffect(
    () =>
      window.desktop?.onViewCommand((command) => {
        if (command === "toggle-sidebar") toggleRail();
        else if (command === "open-settings")
          void navigate({ to: "/settings" });
      }),
    [toggleRail, navigate],
  );

  // Driven from the store, never the other way round: focus mode is asked for
  // from a pull request's header, in the other panel group. It hides the
  // rail, and leaving it gives back what the rail was: a rail somebody had
  // already hidden stays hidden.
  const railBeforeFocus = useRef<"hidden" | "shown" | null>(null);
  useEffect(() => {
    const panel = sidebarRef.current;
    if (!panel) return;
    if (focusMode) {
      railBeforeFocus.current = panel.isCollapsed() ? "hidden" : "shown";
      hideRail();
    } else if (railBeforeFocus.current) {
      if (railBeforeFocus.current === "shown") openRail();
      railBeforeFocus.current = null;
    }
  }, [focusMode, sidebarRef, hideRail, openRail]);

  if (bare)
    return (
      // The window's title bar for dragging and its controls, then the page on
      // the whole window: no rail, sidebar button, back and forward, or status
      // bar. What a person may still need stays: the Local indicator beside
      // the window controls (at the bottom off macOS), the command palette,
      // the islands and the dialogs.
      <div className="bg-background relative flex h-screen flex-col overflow-clip">
        <WindowTitlebarHost
          className="app-titlebar"
          trail={<BroadcastBadge />}
        />
        <main className="flex min-h-0 min-w-0 flex-1 flex-col overflow-auto">
          <Outlet />
        </main>
        <LocalIndicator
          tooltipSide="bottom"
          className="window-local-indicator window-local-indicator-bare"
        />
        <LocalIndicator
          tooltipSide="top"
          className="bottom-local-indicator absolute right-2 bottom-1.5"
        />
        <CommandPalette />
        <ShellIslands slug={slug} />
      </div>
    );

  return (
    // The window's ground is the rail's colour, and the page sits on it as an
    // inset card. The card's border is the edge between the two, so the
    // separator below draws nothing until it is pointed at.
    //
    // NOTE: `relative overflow-clip`, not `overflow-hidden`. Base UI hides a
    // checkbox's or switch's real <input> with `position: absolute` and no
    // offsets, so with no positioned ancestor it sits at its static place
    // against the page: deep in a long checklist, below the window. That
    // made the document taller than the window, and focusing the input
    // scrolled the whole shell up out of sight. `relative` keeps such
    // strays inside the shell; `clip`, unlike `hidden`, is no scroll
    // container, so nothing can scroll the shell itself either.
    <div className="window-ground bg-sidebar relative flex h-screen flex-col overflow-clip">
      <BroadcastBadge className="fixed top-2.5 right-3 z-50" />
      <ResizablePanelGroup
        className="h-auto min-h-0 flex-1"
        id="lanework:shell"
        defaultLayout={defaultLayout}
        onLayoutChanged={(layout, meta) => {
          onLayoutChanged(layout, meta);
          const panel = sidebarRef.current;
          if (!panel) return;
          // NOTE: Only what somebody did is remembered. A mount lays the saved
          // layout's percentages over whatever size the window now has, and a
          // window resize or an API call moves the rail too. None of those is
          // a width anybody chose, and writing them down drifts it.
          if (!meta.isUserInteraction) return;
          // Dragged shut, or dragged open: that is where it stays.
          saveRailHidden(panel.isCollapsed());
          // NOTE: The width to come back at is read here, once the drag has
          // let go, never mid-drag. A drag shut passes through the rail's
          // minimum on its way to nothing, and remembering that would bring
          // the rail back at its narrowest instead of where it was.
          if (panel.isCollapsed()) return;
          const width = Math.round(panel.getSize().inPixels);
          if (width === railWidth.current) return;
          railWidth.current = width;
          writeStored(RAIL_WIDTH_KEY, String(width));
        }}
      >
        {/* Sized in pixels, and `preserve-pixel-size`. A rail is a column of
            labels, not a proportion of the window: held as a percentage it
            grows into empty space every time somebody maximises the window. */}
        <ResizablePanel
          id="sidebar"
          panelRef={sidebarRef}
          elementRef={railElement}
          defaultSize={`${RAIL_DEFAULT_PX}px`}
          minSize={`${RAIL_MIN_PX}px`}
          maxSize="380px"
          collapsible
          groupResizeBehavior="preserve-pixel-size"
          // The panel's own box scrolls by default, and a box that scrolls
          // takes the Tab key, hidden rail or not. The rail scrolls inside.
          style={{ overflow: "hidden" }}
          onResize={(size) => {
            // A glide by the button, ⌘B or focus mode sets these itself, on
            // its own schedule (`glideTo`). A drag, a launch or a window
            // resize follows the rail's size.
            if (glideTo.current) return;
            const hidden = size.inPixels < 1;
            // NOTE: Written on the root at once, not through a render: the
            // page headers (app.css) follow it, and a re-render would land a
            // frame after the rail has already moved.
            setHiddenFlag(hidden);
            setRailHidden(hidden);
          }}
        >
          {/* Hidden, the rail is still mounted (its keys, its dialogs and its
              listings go on) but takes no focus and reads as absent. */}
          <div inert={railHidden} className="contents">
            <AppSidebar />
          </div>
        </ResizablePanel>
        <ResizableHandle
          aria-label="Resize sidebar"
          // Hidden, the handle sits on the window's edge, half of its usual
          // grab area off screen: all of it goes on the screen side.
          className={cn(
            "bg-transparent",
            railHidden &&
              "aria-[orientation=vertical]:after:left-0 aria-[orientation=vertical]:after:w-2",
          )}
        />
        <ResizablePanel id="main" minSize="40%">
          {/* The terminal is a panel of the content column, under whatever
              route is showing: not a route of its own, and not under the
              rail. So it survives every navigation and never covers the
              project switcher (FE-18/D4). Hidden, it folds into the bar below
              the group and stops no shell. */}
          {/* The card holds the page and the terminal; the folded terminal's
              bar sits under it, outside, as the window's status bar.
              `overflow-hidden` clips the page and the terminal to the
              card's corners; each still scrolls on its own. */}
          <div className="window-card mb-1.5 flex min-h-0 flex-1 flex-col gap-1">
            <div className="window-card-surface bg-background border-panel-edge flex min-h-0 flex-1 flex-col overflow-hidden border">
              <div className="min-h-0 flex-1">
                <ResizablePanelGroup
                  id="lanework:terminal"
                  orientation="vertical"
                  onLayoutChanged={(layout, { isUserInteraction }) => {
                    if (!isUserInteraction) return;
                    const height = layout.terminal ?? 0;
                    // Dragged shut past its minimum: that is a hide, and the
                    // bar takes over. Any other drag is the height to keep.
                    if (height < 1) {
                      if (projectKey) setTerminalOpen(projectKey, false);
                    } else setTerminalHeight(height);
                  }}
                >
                  <ResizablePanel id="content" minSize="20%">
                    <SidePaneSplit pane={<SidePane />}>
                      <main className="bg-background flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
                        <Outlet />
                      </main>
                    </SidePaneSplit>
                  </ResizablePanel>
                  <ResizableHandle
                    aria-label="Resize terminal"
                    className={bottomTerminalShowing ? undefined : "hidden"}
                  />
                  <ResizablePanel
                    id="terminal"
                    panelRef={terminalRef}
                    defaultSize="0%"
                    minSize="96px"
                    maxSize="85%"
                    collapsible
                    collapsedSize="0px"
                  >
                    {bottomTerminalShowing && projectKey && (
                      <div
                        data-testid="bottom-terminal-panel"
                        className="flex h-full min-h-0 flex-col"
                      >
                        <TerminalPanel project={projectKey} />
                      </div>
                    )}
                  </ResizablePanel>
                </ResizablePanelGroup>
              </div>
            </div>
            <div className="flex h-7 shrink-0 items-center justify-end gap-2 px-1">
              {/* Off macOS the title bar draws no sidebar button, so a hidden
                  rail's way back is here (app.css). */}
              {railHidden && (
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <button
                        type="button"
                        onClick={toggleRail}
                        aria-label="Show sidebar"
                        className="bottom-sidebar-toggle text-muted-foreground hover:bg-rail-hover hover:text-foreground mr-auto size-6 place-items-center rounded-md transition-colors duration-150"
                      />
                    }
                  >
                    <HugeiconsIcon
                      icon={SidebarLeftIcon}
                      className="size-4"
                      strokeWidth={1.6}
                      aria-hidden="true"
                    />
                  </TooltipTrigger>
                  <TooltipContent
                    side="top"
                    className="flex items-center gap-1.5"
                  >
                    <span>Show sidebar</span>
                    <Kbd>⌘B</Kbd>
                  </TooltipContent>
                </Tooltip>
              )}
              {projectKey && <BarStrips project={projectKey} />}
              {slug && (
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <button
                        type="button"
                        aria-label="Reports"
                        aria-pressed={reportsOpen}
                        onClick={() => setReportsOpen(true)}
                        className={cn(
                          "text-muted-foreground hover:bg-rail-hover hover:text-foreground grid size-6 place-items-center rounded-md transition-colors duration-150",
                          reportsOpen && "bg-rail-hover text-foreground",
                        )}
                      />
                    }
                  >
                    <HugeiconsIcon
                      icon={ChartHistogramIcon}
                      className="size-4"
                      strokeWidth={1.6}
                      aria-hidden="true"
                    />
                  </TooltipTrigger>
                  <TooltipContent side="top">Reports</TooltipContent>
                </Tooltip>
              )}
              <LocalIndicator
                tooltipSide="top"
                className="bottom-local-indicator"
              />
            </div>
          </div>
        </ResizablePanel>
      </ResizablePanelGroup>
      <CommandPalette />
      <ReportsDialog
        open={reportsOpen}
        onOpenChange={setReportsOpen}
        project={slug ?? null}
      />
      {/* In the window's title bar, the way Codex has it, in both states:
          right after the sidebar button beside the window controls, so the
          way back is always where the way out was. Drawn on macOS only
          (app.css), where those controls are.

          NOTE: Last in the shell, after every title bar it floats over.
          Window drag regions are laid down in document order and a later one
          wins: placed before the rail, the rail's drag strip lies over it and
          eats every click, which a test's synthetic click never shows. */}
      <nav aria-label="Window" className="sidebar-nav items-center gap-0.5">
        <HistoryButtons />
      </nav>
      {/* The sidebar button, beside the window controls, open or hidden;
        back and forward follow it. Drawn on macOS only, as the group is. */}
      <Tooltip>
        <TooltipTrigger
          render={
            <button
              type="button"
              onClick={toggleRail}
              aria-label={railHidden ? "Show sidebar" : "Hide sidebar"}
              className="window-sidebar-toggle text-muted-foreground hover:bg-rail-hover hover:text-foreground size-6 place-items-center rounded-md transition-colors duration-150"
            />
          }
        >
          <HugeiconsIcon
            icon={SidebarLeftIcon}
            className="size-4"
            strokeWidth={1.6}
            aria-hidden="true"
          />
        </TooltipTrigger>
        <TooltipContent side="bottom" className="flex items-center gap-1.5">
          <span>{railHidden ? "Show sidebar" : "Hide sidebar"}</span>
          <Kbd>⌘B</Kbd>
        </TooltipContent>
      </Tooltip>
      <LocalIndicator tooltipSide="bottom" className="window-local-indicator" />
      <ShellIslands slug={slug} />
    </div>
  );
}

/**
 * What floats over the window, whether it is bare or not.
 *
 * NOTE: After the nav in the full shell, so the islands' `no-drag` is laid
 * down after the title bar's drag strip, or the strip eats their clicks.
 */
function ShellIslands({ slug }: { slug: string | undefined }) {
  return (
    <>
      {/* The island, fixed at the top centre over the title bar's edge and
          the page, and what it may say: dictation, board notices, an agent
          waiting on the person (FE-97), the Lanework MCP sign-in, `notify()`
          toasts, a usage forecast, a Lanework update and harness updates. Each content registers with a priority
          (`ISLAND_PRIORITY`, in that order) and the host shows the highest in
          one capsule that morphs between them. The contents draw nothing.

          NOTE: The host after the nav for the same reason as the nav: its
          `no-drag` must be laid down after the title bar's drag strip, or the
          strip eats its clicks. */}
      <DictationIsland />
      <BoardNoticeIsland />
      <AwaitingIsland />
      <ClaudeAuthIsland />
      <McpAuthIsland />
      <UsageForecastIsland />
      <UpdateIsland />
      <HarnessIsland />
      {/* ⌘P: Go to File, from any page of the project. */}
      <QuickOpen slug={slug} />
      <NotifyIsland />
      <IslandHost />
      {/* FE-239: a prompt held from a paired phone, on every page. */}
      <HeldSendsPrompt />
      {/* FE-183: asks once at launch to reopen the agent tabs open at quit. */}
      <ReopenTabsPrompt />
    </>
  );
}

function focusTerminalIn(selector: string) {
  const focus = () => {
    const textarea = document.querySelector<HTMLTextAreaElement>(
      `${selector} .xterm-helper-textarea`,
    );
    if (!textarea) return false;
    textarea.focus();
    return document.activeElement === textarea;
  };
  if (focus()) return;
  // A freshly opened panel/pane mounts xterm asynchronously after a frame.
  let tries = 0;
  const step = () => {
    if (focus() || ++tries >= 20) return;
    requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

/**
 * The terminal bar's right end: listening ports, then the agent's usage,
 * with a hairline between them.
 *
 * The line is drawn by the second item present, not placed between them:
 * either strip draws nothing when it has nothing to say, and a line beside
 * one strip alone would divide nothing.
 */
function BarStrips({ project }: { project: string }) {
  return (
    <div className="flex items-center gap-3 [&>*+*]:relative [&>*+*]:before:absolute [&>*+*]:before:top-1/2 [&>*+*]:before:-left-1.5 [&>*+*]:before:h-3.5 [&>*+*]:before:w-px [&>*+*]:before:-translate-y-1/2 [&>*+*]:before:bg-border">
      <PortsStrip project={project} />
      <AgentUsageStrip project={project} />
    </div>
  );
}
