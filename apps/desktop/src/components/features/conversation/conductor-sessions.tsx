import {
  BubbleChatIcon,
  Copy01Icon,
  DragDropVerticalIcon,
  LayoutListIcon,
  Tick02Icon,
  UserGroupIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { Link } from "@tanstack/react-router";
import {
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import { createPortal } from "react-dom";
import type { ConversationAgent } from "#/../shared/conversation";
import type { AgentSession } from "#/../shared/terminal";
import { AgentMark } from "#/components/shared/agents/agent-mark";
import { PanelPageHead } from "#/components/shared/common/panel-pages";
import { ToggleCount } from "#/components/shared/conversation/toggle-count";
import { ListSkeleton } from "#/components/shared/loading/skeletons";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "#/components/ui/tooltip";
import { shortAge } from "#/lib/relative-time";
import { readStored, writeStored } from "#/lib/stored";
import { cn } from "#/lib/utils";
import { useAgentSessions } from "#/stores/agent-sessions";
import { useSidePane } from "#/stores/side-pane";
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
import {
  PanelTabBar,
  PanelTabsContext,
  usePanelTabs,
} from "./conductor-sessions.tabs";

// The conductor's work and the sessions it started (FE-128), in a panel
// docked beside its chat (FE-210), its blocks as tabs.
//
// The sessions are the conductor's own: the Agents rail lists them read-only,
// and this is where the user sees them with their conductor. A toggle on the chat's title bar shows or
// hides a panel on the right; the chat narrows to make room, never sits
// under it. The panel opens on an overview of the conductor and every
// session together; a session's own details are one click in.

/** Stable empty list: a selector that allocates one re-renders forever. */
const NONE: AgentSession[] = [];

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
const WIDTH_KEY = "lanework.sessions-panel.width";

const clampWidth = (px: number) =>
  Math.round(Math.min(DOCK_MAX, Math.max(DOCK_MIN, px)));

function storedWidth(): number {
  const raw = Number(readStored(WIDTH_KEY));
  return Number.isFinite(raw) && raw > 0 ? clampWidth(raw) : DOCK_DEFAULT;
}

/**
 * Whether `chat`'s Sessions panel is open, remembered while the app runs,
 * and its width: one for every chat, kept across restarts.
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
  const [width, setWidthState] = useState(storedWidth);
  const setWidth = useCallback((next: number, save = true) => {
    const px = clampWidth(next);
    if (save) writeStored(WIDTH_KEY, String(px));
    setWidthState(px);
  }, []);
  return { open, setOpen, width, setWidth };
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
      <ToggleCount count={working} />
    </button>
  );
}

/**
 * The Sessions panel (FE-128): docked beside the chat, the chat's full
 * height, the chat narrowed to make room. It stays until its toggle hides
 * it; its left edge drags to resize. Its header is its tabs (FE-210); an
 * open page of the card puts its Back and name there in their place.
 *
 * With the side panel open it floats instead: a card in the chat's top right
 * corner, as tall as its content, that takes no width from the chat.
 *
 * Shut, it is unmounted once its slide out is over.
 */
export function ConductorSessionsPanel({
  project,
  slug,
  conductor,
  chat,
  sessionId,
  state,
  floating,
  self,
  runs,
  needsYou,
  routines,
}: {
  project: string;
  slug: string;
  /** null on a chat that is no conductor's: its own details only. */
  conductor: string | null;
  chat: string;
  /** The chat's own session id, which the header's last button copies. */
  sessionId: string;
  state: SessionsPanelState;
  /** A card over the chat's corner: the side panel has the right edge. */
  floating: boolean;
  /** The conductor's own conversation, counted in the overview. */
  self: ConductorSelf | null;
  /** The runs it led, in Team between its chats and its sessions. */
  runs?: ReactNode;
  /** The Assistant's "Needs you" (FE-206), its own tab. */
  needsYou?: ReactNode;
  /** The conductor's routines (FE-211), its own tab. */
  routines?: ReactNode;
}) {
  const { open, width, setWidth } = state;
  // Still drawn while it closes.
  const [present, setPresent] = useState(open);
  /** Where an open page of the card puts its Back and name. */
  const [pageHead, setPageHead] = useState<HTMLDivElement | null>(null);
  const tabs = usePanelTabs(chat);
  useEffect(() => {
    if (open) {
      setPresent(true);
      return;
    }
    const timer = window.setTimeout(() => setPresent(false), GLIDE_MS + 20);
    return () => window.clearTimeout(timer);
  }, [open]);

  // Its left edge resizes it; the width is kept once let go.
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
      id={panelId(chat)}
      inert={!open}
      data-floating={floating || undefined}
      style={floating ? undefined : { width }}
      className={cn(
        // No clipping here: the resize grip stands half outside its edge.
        // The content clips itself, inside.
        "bg-popover border-border absolute z-30 flex flex-col",
        floating
          ? // Under the chat's 44px header, clear of its foot.
            "top-12 right-3 max-h-[calc(100%-var(--chat-foot,0px)-3.75rem)] w-80 max-w-[calc(100%-1.5rem)] origin-top-right animate-in rounded-xl border shadow-lg duration-150 fade-in-0 zoom-in-[0.98] motion-reduce:animate-none"
          : "top-0 right-0 bottom-0 border-l",
        // In from the right edge in 140ms; shut, it goes at once.
        open
          ? "translate-x-0 opacity-100 transition-[transform,opacity] duration-[140ms] ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none"
          : "pointer-events-none translate-x-3 opacity-0",
        !open && !present && "hidden",
      )}
    >
      {/* The same grip as every resizable split (`ui/resizable`): a 9px
          target on the edge, and a small pill in its middle on hover or
          while dragged. */}
      <div
        aria-hidden="true"
        hidden={floating}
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
      {(open || present) && (
        <div
          className={cn(
            "flex min-h-0 flex-1 flex-col overflow-hidden",
            floating && "rounded-[inherit]",
          )}
        >
          {/* Lines up with the chat's 48px header. */}
          <div className="flex h-12 shrink-0 items-center px-3">
            {/* An open page's Back and name take the tabs' place. */}
            <div
              ref={setPageHead}
              className="peer flex min-w-0 flex-1 items-center ps-1 text-[length:calc(14px*var(--lw-font-scale,1))] leading-5 font-medium empty:hidden"
            />
            <PanelTabBar
              tabs={tabs}
              className="min-w-0 flex-1 peer-[:not(:empty)]:hidden"
            />
            <CopySessionId id={sessionId} />
          </div>
          <PanelPageHead.Provider value={pageHead}>
            <PanelTabsContext.Provider value={tabs.value}>
              <SessionsList
                project={project}
                slug={slug}
                conductor={conductor}
                chat={chat}
                self={self}
                runs={runs}
                needsYou={needsYou}
                routines={routines}
              />
            </PanelTabsContext.Provider>
          </PanelPageHead.Provider>
        </div>
      )}
    </div>
  );
}

/** The conductor's own conversation, as the overview reads it. */
export interface ConductorSelf {
  agent: ConversationAgent;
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
  routines,
}: {
  project: string;
  slug: string;
  conductor: string | null;
  chat: string;
  self: ConductorSelf | null;
  runs?: ReactNode;
  needsYou?: ReactNode;
  routines?: ReactNode;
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
          {/* No tabs in a session's details: its blocks draw under their
              labels, one under another. */}
          <PanelTabsContext.Provider value={null}>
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
          </PanelTabsContext.Provider>
        </div>
      </aside>
    );

  const team = conductor ? (
    <>
      <ChatsGroup
        project={project}
        slug={slug}
        conductor={conductor}
        current={self?.id ?? null}
        now={now}
      />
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
                onSelect={() =>
                  useSidePane.getState().openConversation({
                    slug,
                    id: session.id,
                    title: session.title || "Session",
                  })
                }
              />
            </li>
          ))}
        </Group>
      )}
    </>
  ) : null;

  return (
    <aside
      aria-label="The conductor's work and its sessions"
      className="flex min-h-0 flex-col"
    >
      <div className="min-h-0 overflow-y-auto">
        {/* One card, a tab of it at a time: Needs you, where (with the
            chat's session id) and what (the overview), then the team: its
            chats, the runs, the sessions, and sub-agents. */}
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
              team={team}
            />
          )}
          {routines && <Section label="Routines">{routines}</Section>}
        </PanelCard>
      </div>
    </aside>
  );
}

/**
 * The conductor's own chats (FE-210): the one it talks in now, first, then
 * every one it let go with /clear, Reset or Wrap up, newest first. Each
 * opens its chat.
 */
function ChatsGroup({
  project,
  slug,
  conductor,
  current,
  now,
}: {
  project: string;
  slug: string;
  conductor: string;
  /** The chat it talks in now, by id. */
  current: string | null;
  now: number;
}) {
  const all = useAgentSessions((state) => state.byProject[project] ?? NONE);
  const chats = useMemo(
    () =>
      all
        .filter(
          (session) =>
            session.conductor === conductor ||
            session.formerConductor === conductor,
        )
        .sort(
          (a, b) =>
            Number(b.conductor === conductor) -
              Number(a.conductor === conductor) ||
            b.updatedAt.localeCompare(a.updatedAt),
        ),
    [all, conductor],
  );
  if (chats.length === 0) return null;
  return (
    <Group icon={BubbleChatIcon} label="Chats" count={chats.length}>
      {chats.map((session) => {
        const isCurrent = session.conductor === conductor;
        return (
          <li key={`${session.agent}:${session.id}`}>
            {session.id === current ? (
              <Link
                to="/w/$slug/agents/chat/$conversation"
                params={{ slug, conversation: session.id }}
                aria-current="page"
                className="hover:bg-foreground/[0.03] focus-visible:ring-accent-brand flex h-8 min-w-0 items-center gap-2.5 px-3 text-[length:calc(13px*var(--lw-font-scale,1))] outline-none focus-visible:ring-2 focus-visible:ring-inset"
              >
                <AgentMark kind={session.agent} className="size-4 shrink-0" />
                <span className="min-w-0 flex-1 truncate">
                  {session.title || "Untitled chat"}
                </span>
                <span className="text-muted-foreground shrink-0 text-xs tabular-nums">
                  {isCurrent ? "Current" : shortAge(session.updatedAt, now)}
                </span>
              </Link>
            ) : (
              <button
                type="button"
                onClick={() =>
                  useSidePane.getState().openConversation({
                    slug,
                    id: session.id,
                    title: session.title || "Untitled chat",
                  })
                }
                className="hover:bg-foreground/[0.03] focus-visible:ring-accent-brand flex h-8 w-full min-w-0 items-center gap-2.5 px-3 text-left text-[length:calc(13px*var(--lw-font-scale,1))] outline-none focus-visible:ring-2 focus-visible:ring-inset"
              >
                <AgentMark kind={session.agent} className="size-4 shrink-0" />
                <span className="min-w-0 flex-1 truncate">
                  {session.title || "Untitled chat"}
                </span>
                <span className="text-muted-foreground shrink-0 text-xs tabular-nums">
                  {isCurrent ? "Current" : shortAge(session.updatedAt, now)}
                </span>
              </button>
            )}
          </li>
        );
      })}
    </Group>
  );
}

/** Copy the chat's session id: what the header's ⋯ menu had (FE-210). */
function CopySessionId({ id }: { id: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1500);
    return () => window.clearTimeout(timer);
  }, [copied]);
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            onClick={() => {
              void navigator.clipboard
                .writeText(id)
                .then(() => setCopied(true));
            }}
            aria-label="Copy session id"
            className="text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground grid size-6 shrink-0 place-items-center rounded-md transition-colors"
          />
        }
      >
        <HugeiconsIcon
          icon={copied ? Tick02Icon : Copy01Icon}
          className="size-3.5"
          strokeWidth={1.8}
          aria-hidden="true"
        />
      </TooltipTrigger>
      <TooltipContent>{copied ? "Copied" : "Copy session id"}</TooltipContent>
    </Tooltip>
  );
}
