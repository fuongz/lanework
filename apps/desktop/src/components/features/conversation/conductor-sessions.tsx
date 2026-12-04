import {
  DragDropVerticalIcon,
  LayoutListIcon,
  PanelRightIcon,
  SquareArrowShrink02Icon,
  UserGroupIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import {
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import type { AgentSession, TerminalAgent } from "#/../shared/terminal";
import { PanelPageHead } from "#/components/shared/common/panel-pages";
import { ListSkeleton } from "#/components/shared/loading/skeletons";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "#/components/ui/tooltip";
import { readStored, writeStored } from "#/lib/stored";
import { cn } from "#/lib/utils";
import {
  ConductorOverview,
  Group,
  PanelCard,
  Section,
  SessionDetails,
} from "./conductor-sessions.details";

/** The panel's block and foldable group, for blocks drawn elsewhere (Runs). */
export { Group as PanelGroup, Section as PanelSection };

import { SessionHeader, SessionItem } from "./conductor-sessions.item";
import { useConductorSessions } from "./conductor-sessions.list";

// The conductor's work and the sessions it started (FE-128): floating over
// its chat, or docked beside it.
//
// The sessions are the conductor's own: the Agents rail lists them read-only,
// and this is where the user sees them with their conductor. A toggle on the chat's title bar shows or
// hides a panel on the right; the chat narrows to make room, never sits
// under it. The panel opens on an overview of the conductor and every
// session together; a session's own details are one click in.

/** Stable empty list: a selector that allocates one re-renders forever. */
const _NONE: AgentSession[] = [];

/** The dropdown's width, px. */
const PANEL_PX = 272;
/** How long it takes to open, ms; it closes at once. */
const GLIDE_MS = 140;
/**
 * Which chats had the panel open, and which session's details it showed,
 * by `slug:conversation`.
 *
 * For the app's session only: leaving the chat for one of its sessions and
 * coming back finds the panel as it was.
 */
const shownIn = new Map<string, boolean>();
const selectedIn = new Map<string, string | null>();

/** The docked panel's width, px: its least, its first and its most. */
const DOCK_MIN = 260;
const DOCK_DEFAULT = 320;
const DOCK_MAX = 560;
/** How long it takes to float out or dock in, ms. */
const MORPH_MS = 220;

const DOCK_KEY = "lanework.sessions-panel.docked";
const WIDTH_KEY = "lanework.sessions-panel.width";

const clampWidth = (px: number) =>
  Math.round(Math.min(DOCK_MAX, Math.max(DOCK_MIN, px)));

function storedWidth(): number {
  const raw = Number(readStored(WIDTH_KEY));
  return Number.isFinite(raw) && raw > 0 ? clampWidth(raw) : DOCK_DEFAULT;
}

/**
 * Whether `chat`'s Sessions panel is open, remembered while the app runs;
 * and whether it floats under its toggle or is docked beside the chat, with
 * its docked width. Docked and width are one choice for every chat, kept
 * across restarts.
 */
export function useSessionsPanel(chat: string) {
  const [open, setOpenState] = useState(() => shownIn.get(chat) ?? false);
  const setOpen = useCallback(
    (next: boolean) => {
      shownIn.set(chat, next);
      setOpenState(next);
    },
    [chat],
  );
  const [docked, setDockedState] = useState(() => readStored(DOCK_KEY) === "1");
  const setDocked = useCallback((next: boolean) => {
    writeStored(DOCK_KEY, next ? "1" : null);
    setDockedState(next);
  }, []);
  const [width, setWidthState] = useState(storedWidth);
  const setWidth = useCallback((next: number, save = true) => {
    const px = clampWidth(next);
    if (save) writeStored(WIDTH_KEY, String(px));
    setWidthState(px);
  }, []);
  return { open, setOpen, docked, setDocked, width, setWidth };
}

export type SessionsPanelState = ReturnType<typeof useSessionsPanel>;

/** The panel's id, for its toggle's `aria-controls`. */
const panelId = (chat: string) => `conductor-sessions:${chat}`;

/**
 * The title bar's Sessions toggle for `conductor`'s chat: an icon, with a
 * count while any of its sessions works.
 */
export function ConductorSessionsToggle({
  project,
  conductor,
  chat,
  open,
  onOpenChange,
}: {
  project: string;
  /** The conductor, by id; null on a chat that is no conductor's. */
  conductor: string | null;
  /** The chat it is on, as `useSessionsPanel` keys it. */
  chat: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { sessions } = useConductorSessions(project, conductor);
  const working = sessions.filter(
    (entry) => entry.activity === "working",
  ).length;
  return (
    <button
      type="button"
      onClick={() => onOpenChange(!open)}
      aria-pressed={open}
      aria-controls={panelId(chat)}
      aria-label={
        conductor
          ? `Sessions this conductor started: ${sessions.length}`
          : "This session's details"
      }
      title={
        open
          ? conductor
            ? "Hide sessions"
            : "Hide details"
          : conductor
            ? "Sessions this conductor started"
            : "This session's details"
      }
      className="text-muted-foreground hover:bg-foreground/[0.04] hover:text-foreground aria-pressed:bg-foreground/[0.06] aria-pressed:text-foreground relative grid size-7 shrink-0 place-items-center rounded-md transition-colors"
    >
      <HugeiconsIcon
        icon={LayoutListIcon}
        className="size-4"
        strokeWidth={1.6}
        aria-hidden="true"
      />
      {working > 0 && (
        <span
          aria-hidden="true"
          className="bg-tone-blue ring-background absolute -top-0.5 -right-0.5 grid h-3.5 min-w-3.5 place-items-center rounded-full px-[3px] text-[9px] leading-none font-semibold text-white tabular-nums ring-2"
        >
          {working}
        </span>
      )}
    </button>
  );
}

/**
 * The Sessions panel (FE-128): a card hung under its toggle at the top right
 * of the chat, over it; or docked beside it, the chat's full height, with
 * the chat narrowed to make room (`state.docked`). Its header's button moves
 * it between the two, morphing from one shape to the other.
 *
 * Floating or docked, it stays until its toggle hides it: a press elsewhere
 * or Escape leaves it open. Docked, its left edge drags to resize.
 *
 * It grows from the toggle's corner. Shut, it is unmounted once that is over.
 */
export function ConductorSessionsPanel({
  project,
  slug,
  conductor,
  chat,
  state,
  self,
  runs,
  needsYou,
  title,
}: {
  project: string;
  slug: string;
  /** null on a chat that is no conductor's: its own details only. */
  conductor: string | null;
  chat: string;
  state: SessionsPanelState;
  /** The conductor's own conversation, counted in the overview. */
  self: ConductorSelf | null;
  /** The runs it led, drawn between the overview and the sessions. */
  runs?: ReactNode;
  /** The Assistant's "Needs you" (FE-206), drawn first. */
  needsYou?: ReactNode;
  /**
   * Its header: the conductor's mark and name, as the panel is that
   * conductor's overview. Absent on a chat that is no conductor's: Details.
   */
  title?: ReactNode;
}) {
  const {
    open,
    docked,
    setDocked,
    width,
    setWidth,
  } = state;
  // Still drawn while it closes.
  const [present, setPresent] = useState(open);
  /** Where an open page of the card puts its Back and name. */
  const [pageHead, setPageHead] = useState<HTMLDivElement | null>(null);
  const panel = useRef<HTMLDivElement>(null);
  /** Where it stood before a dock or undock, to morph from. */
  const from = useRef<DOMRect | null>(null);
  useEffect(() => {
    if (open) {
      setPresent(true);
      return;
    }
    const timer = window.setTimeout(() => setPresent(false), GLIDE_MS + 20);
    return () => window.clearTimeout(timer);
  }, [open]);

  const toggleDock = () => {
    const node = panel.current;
    from.current = node ? node.getBoundingClientRect() : null;
    setDocked(!docked);
  };

  // The morph (FLIP): from where it stood to where it stands now, on its
  // box (place, size, corners), never scaling what is inside.
  useLayoutEffect(() => {
    const node = panel.current;
    const before = from.current;
    from.current = null;
    if (!node || !before || !node.offsetParent) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const box = node.offsetParent.getBoundingClientRect();
    const after = node.getBoundingClientRect();
    const frame = (rect: DOMRect, round: string) => ({
      top: `${rect.top - box.top}px`,
      left: `${rect.left - box.left}px`,
      right: "auto",
      bottom: "auto",
      width: `${rect.width}px`,
      height: `${rect.height}px`,
      maxHeight: "none",
      borderRadius: round,
    });
    node.animate(
      [
        frame(before, docked ? "16px" : "0px"),
        frame(after, docked ? "0px" : "16px"),
      ],
      { duration: MORPH_MS, easing: "cubic-bezier(0.32, 0.72, 0, 1)" },
    );
  }, [docked]);

  // Docked, its left edge resizes it; the width is kept once let go.
  const onResizeStart = (event: React.PointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    const handle = event.currentTarget;
    handle.setPointerCapture(event.pointerId);
    // The chat follows the edge at once while it is dragged, not easing.
    document.documentElement.dataset.panelResizing = "";
    const startX = event.clientX;
    const startWidth = width;
    let last = startWidth;
    const move = (next: PointerEvent) => {
      last = startWidth + (startX - next.clientX);
      setWidth(last, false);
    };
    const up = () => {
      delete document.documentElement.dataset.panelResizing;
      setWidth(last);
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", up);
      handle.removeEventListener("pointercancel", up);
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", up);
    handle.addEventListener("pointercancel", up);
  };

  return (
    <div
      ref={panel}
      id={panelId(chat)}
      inert={!open}
      style={{ width: docked ? width : PANEL_PX }}
      className={cn(
        // No clipping here: the resize grip stands half outside its edge.
        // The content clips itself, inside.
        "bg-popover border-border absolute z-30 flex flex-col",
        docked
          ? "top-0 right-0 bottom-0 border-l"
          : // Under the chat's 48px header, its right edge on the toggle's.
            "top-[54px] right-3 max-h-[min(78vh,calc(100%-3.75rem))] origin-top-right rounded-2xl border shadow-[0_8px_24px_-8px_rgb(0_0_0/0.14)]",
        // Opens as every menu does (`.menu-pop`, app.css): out of its toggle
        // in 140ms; docked, in from the right edge. Shut, it goes at once.
        open
          ? "translate-x-0 translate-y-0 scale-100 opacity-100 transition-[transform,opacity] duration-[140ms] ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none"
          : docked
            ? "pointer-events-none translate-x-3 opacity-0"
            : "pointer-events-none -translate-y-1 scale-[0.97] opacity-0",
        !open && !present && "hidden",
      )}
    >
      {docked && (
        // The same grip as every resizable split (`ui/resizable`): a 9px
        // target on the edge, and a small pill in its middle on hover or
        // while dragged.
        <div
          aria-hidden="true"
          onPointerDown={onResizeStart}
          onDoubleClick={() => setWidth(DOCK_DEFAULT)}
          className="group/edge absolute inset-y-0 left-0 z-10 w-[9px] -translate-x-1/2 cursor-col-resize"
        >
          <span className="bg-popover border-border text-muted-foreground pointer-events-none absolute top-1/2 left-1/2 grid h-6 w-3.5 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-md border opacity-0 shadow-sm transition-opacity duration-150 group-hover/edge:opacity-100 group-active/edge:opacity-100">
            <HugeiconsIcon
              icon={DragDropVerticalIcon}
              className="size-3"
              strokeWidth={2}
            />
          </span>
        </div>
      )}
      {(open || present) && (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-[inherit]">
          <div
            className={cn(
              "flex shrink-0 items-center gap-2",
              // Docked, its header lines up with the chat's.
              docked ? "h-12 px-4" : "px-3 pt-2.5 pb-1",
            )}
          >
            {/* An open page's Back and name take the title's place. */}
            <div
              ref={setPageHead}
              className={cn(
                "peer flex min-w-0 flex-1 items-center font-medium empty:hidden",
                docked ? "text-[14px] leading-5" : "text-[13px] leading-5",
              )}
            />
            <h2
              className={cn(
                "flex min-w-0 flex-1 items-center gap-2 font-medium peer-[:not(:empty)]:hidden",
                docked ? "text-[14px] leading-5" : "text-[13px] leading-5",
              )}
            >
              {title ?? <span className="text-muted-foreground">Details</span>}
            </h2>
            <Tooltip>
              <TooltipTrigger
                render={
                  <button
                    type="button"
                    onClick={toggleDock}
                    aria-pressed={docked}
                    aria-label={docked ? "Float the panel" : "Dock the panel"}
                    className="text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground grid size-6 shrink-0 place-items-center rounded-md transition-colors"
                  />
                }
              >
                <HugeiconsIcon
                  icon={docked ? SquareArrowShrink02Icon : PanelRightIcon}
                  className="size-3.5"
                  strokeWidth={1.6}
                  aria-hidden="true"
                />
              </TooltipTrigger>
              <TooltipContent>
                {docked ? "Float over the chat" : "Dock beside the chat"}
              </TooltipContent>
            </Tooltip>
          </div>
          <PanelPageHead.Provider value={pageHead}>
            <SessionsList
              project={project}
              slug={slug}
              conductor={conductor}
              chat={chat}
              self={self}
              runs={runs}
              needsYou={needsYou}
            />
          </PanelPageHead.Provider>
        </div>
      )}
    </div>
  );
}

/** The conductor's own conversation, as the overview reads it. */
export interface ConductorSelf {
  agent: TerminalAgent;
  id: string;
  /** A turn of it runs now. */
  working: boolean;
  /** As the rail lists it, once listed: its background tasks. */
  session: AgentSession | null;
}

/**
 * The panel's content: the overview with the sessions under it, or one
 * session's details.
 */
function SessionsList({
  project,
  slug,
  conductor,
  chat,
  self,
  runs,
  needsYou,
}: {
  project: string;
  slug: string;
  conductor: string | null;
  chat: string;
  self: ConductorSelf | null;
  runs?: ReactNode;
  needsYou?: ReactNode;
}) {
  const { sessions, listing } = useConductorSessions(project, conductor);
  const [selected, setSelectedState] = useState<string | null>(
    () => selectedIn.get(chat) ?? null,
  );
  const select = (id: string | null) => {
    selectedIn.set(chat, id);
    setSelectedState(id);
  };
  const now = Date.now();
  const shown = selected
    ? sessions.find((entry) => entry.session.id === selected)
    : undefined;
  const working = sessions.filter(
    (entry) => entry.activity === "working",
  ).length;
  const overviewSessions = useMemo(
    () =>
      sessions.map(({ session, activity }) => ({
        session,
        working: activity === "working",
      })),
    [sessions],
  );

  // One session's details, until Back. A session gone from the list (reset,
  // removed) falls back to the overview.
  const head = useContext(PanelPageHead);
  const sessionHeader = shown && (
    <SessionHeader
      session={shown.session}
      activity={shown.activity}
      project={project}
      slug={slug}
      onBack={() => select(null)}
    />
  );
  if (shown)
    return (
      <aside
        aria-label={`Session: ${shown.session.title || "Session"}`}
        className="flex min-h-0 flex-col"
      >
        {/* In the panel's head, in place of its title, with no rule under
            it; a group's page opened inside gets the head after it. */}
        {head ? (
          createPortal(
            <div className="-ml-1.5 min-w-0 flex-1 [&:has(~*)]:hidden">
              {sessionHeader}
            </div>,
            head,
          )
        ) : (
          <div className="shrink-0 px-2 pt-2 pb-1">{sessionHeader}</div>
        )}
        <div className="min-h-0 overflow-y-auto">
          <PanelCard>
            <SessionDetails
              key={shown.session.id}
              session={shown.session}
              working={shown.activity === "working"}
              project={project}
              slug={slug}
              now={now}
            />
          </PanelCard>
        </div>
      </aside>
    );

  return (
    <aside
      aria-label="The conductor's work and its sessions"
      className="flex min-h-0 flex-col"
    >
      <div className="min-h-0 overflow-y-auto">
        {/* One card: where and what (the overview), the runs, the
            sessions, one under another with no rule between. */}
        <PanelCard>
          {needsYou}
          {listing ? (
            <Section>
              <ListSkeleton label="Reading the conductor's work" rows={4} />
            </Section>
          ) : (
            <ConductorOverview
              project={project}
              slug={slug}
              self={self}
              sessions={overviewSessions}
              now={now}
              onOpenSession={select}
            />
          )}
          <Section label="Team">
            {runs}
            {sessions.length > 0 && (
              <Group
                icon={UserGroupIcon}
                label="Sessions"
                count={working > 0 ? `${working} working` : sessions.length}
                live={working > 0}
              >
                {sessions.map(({ session, activity }) => (
                  <li key={session.id}>
                    <SessionItem
                      session={session}
                      activity={activity}
                      project={project}
                      slug={slug}
                      now={now}
                      onSelect={() => select(session.id)}
                    />
                  </li>
                ))}
              </Group>
            )}
          </Section>
        </PanelCard>
      </div>
    </aside>
  );
}
