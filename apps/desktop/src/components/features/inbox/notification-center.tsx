import {
  Delete02Icon,
  Notification03Icon,
  NotificationOff02Icon,
  TickDouble02Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { ErrorState } from "#/components/shared/common/error-state";
import { FilterMenu } from "#/components/shared/common/filter-menu";
import { ListSkeleton } from "#/components/shared/loading/skeletons";
import {
  ProjectMuteContextItems,
  ProjectMuteMenu,
  useMutedLabel,
} from "#/components/shared/notifications/project-mute";
import { Button } from "#/components/ui/button";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuTrigger,
} from "#/components/ui/context-menu";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "#/components/ui/empty";
import { Kbd } from "#/components/ui/kbd";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "#/components/ui/popover";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "#/components/ui/tooltip";
import { cn } from "#/lib/utils";
import {
  clearNotifications,
  markAllNotificationsRead,
  markNotificationsRead,
  refreshNotificationHistory,
  useNotificationHistory,
  useNotificationHistoryWatch,
} from "#/stores/notification-history";
import { useNotificationProjectsWatch } from "#/stores/notification-projects";
import type { NotificationEntry } from "../../../../shared/notification-history";
import {
  activeFilters,
  INBOX_FILTERS,
  type InboxFilters,
  passes,
} from "./inbox-filter";
import { InboxRow } from "./inbox-row";

// The notification center (FE-200): a bell in the window's title bar, and
// behind it every toast, island notice and system notification about the
// open project or the whole app, newest first, by day. It took the place of
// the rail's Inbox page.

/** The clock the ages read, moved on once a minute. */
function useMinuteClock(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  return now;
}

/**
 * The bell: its unread count, the panel on a press or ⇧⌘I, Quick Mute
 * (FE-201/D6) on a right click.
 *
 * @param slug The project in the URL; none reads every entry.
 */
export function NotificationBell({
  slug,
  side = "top",
  align = "end",
}: {
  slug: string | undefined;
  side?: "top" | "bottom";
  align?: "start" | "end";
}) {
  const project = slug ?? null;
  const [open, setOpen] = useState(false);
  useNotificationHistoryWatch(project);
  useNotificationProjectsWatch();
  const mutedLabel = useMutedLabel(project);
  const unread = useNotificationHistory((state) =>
    state.slug === project ? state.unread : 0,
  );
  const label = mutedLabel
    ? `Notifications, ${mutedLabel.toLowerCase()}`
    : unread === 0
      ? "Notifications"
      : `Notifications, ${unread} unread`;

  // ⇧⌘I opens and closes it. macOS only: elsewhere Ctrl+Shift+I is the View
  // menu's Toggle Developer Tools (menu.ts), which must keep it. ⌥⌘I is the
  // same item on macOS, so ⌥ must not be held.
  useEffect(() => {
    if (!navigator.userAgent.includes("Mac")) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.code !== "KeyI") return;
      if (!event.metaKey || !event.shiftKey || event.altKey || event.ctrlKey)
        return;
      event.preventDefault();
      setOpen((was) => !was);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const bell = (
    <Tooltip>
      <TooltipTrigger
        render={
          <PopoverTrigger
            render={
              <button
                type="button"
                aria-label={label}
                className={cn(
                  "text-muted-foreground hover:bg-rail-hover hover:text-foreground relative grid size-6 place-items-center rounded-md transition-colors duration-150",
                  open && "bg-rail-hover text-foreground",
                )}
              >
                <HugeiconsIcon
                  icon={mutedLabel ? NotificationOff02Icon : Notification03Icon}
                  className="size-4"
                  strokeWidth={1.6}
                  aria-hidden="true"
                />
                {unread > 0 && (
                  <span
                    aria-hidden="true"
                    className="bg-accent-brand text-accent-brand-foreground absolute -top-0.5 -right-0.5 grid h-3.5 min-w-3.5 place-items-center rounded-full px-0.5 text-[length:calc(9px*var(--lw-font-scale,1))] leading-none font-semibold tabular-nums"
                  >
                    {unread > 9 ? "9+" : unread}
                  </span>
                )}
              </button>
            }
          />
        }
      />
      <TooltipContent side={side} className="flex items-center gap-1.5">
        <span>{label}</span>
        <Kbd>⇧⌘I</Kbd>
      </TooltipContent>
    </Tooltip>
  );

  return (
    <Popover open={open} onOpenChange={setOpen}>
      {project ? (
        <ContextMenu>
          <ContextMenuTrigger render={<span className="contents" />}>
            {bell}
          </ContextMenuTrigger>
          <ContextMenuContent finalFocus={false}>
            <ProjectMuteContextItems slug={project} />
          </ContextMenuContent>
        </ContextMenu>
      ) : (
        bell
      )}
      {/* The menus' glass (`menu`), as the project switcher's: one surface,
          shadow and rim for everything that opens from the status bar. */}
      <PopoverContent
        variant="menu"
        side={side}
        align={align}
        sideOffset={8}
        className="flex max-h-[min(560px,80vh,var(--available-height))] w-[440px] max-w-[440px] flex-col"
      >
        {/* A new project is a new visit: what it marks new starts over. */}
        <NotificationCenter
          key={project ?? ""}
          slug={project}
          onClose={() => setOpen(false)}
        />
      </PopoverContent>
    </Popover>
  );
}

type Tab = "unread" | "all";

/** A tab's count, as the reference's pills: solid for Unread, outlined. */
function TabCount({ count, solid }: { count: number; solid: boolean }) {
  return (
    <span
      className={cn(
        "grid h-4 min-w-4 place-items-center rounded-full px-1 text-[length:calc(10px*var(--lw-font-scale,1))] leading-none font-semibold tabular-nums",
        solid
          ? "bg-foreground text-background"
          : "text-muted-foreground ring-border ring-1",
      )}
    >
      {count > 99 ? "99+" : count}
    </span>
  );
}

/** The panel behind the bell. Mounted only while it is open. */
function NotificationCenter({
  slug,
  onClose,
}: {
  slug: string | null;
  onClose: () => void;
}) {
  useNotificationHistoryWatch(slug, { list: true });
  const navigate = useNavigate();
  const now = useMinuteClock();
  const ready = useNotificationHistory((state) => state.slug === slug);
  const entries = useNotificationHistory((state) =>
    ready ? state.entries : null,
  );
  const error = useNotificationHistory((state) => state.error);
  const [clearing, setClearing] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const [filters, setFilters] = useState<InboxFilters>({});
  const [chosen, setChosen] = useState<Tab | null>(null);
  const filtering = activeFilters(filters);

  // What was unread when this opening first showed it. Opening reads what it
  // shows, so main has it read at once; the dot stays while it is open, to
  // say what is new since last time.
  // NOTE: Collected while rendering, so the first frame of a new list
  // already has its dots; telling main they are read is the effect's part.
  const [fresh, setFresh] = useState<ReadonlySet<string>>(() => new Set());
  const [seen, setSeen] = useState<typeof entries>(null);
  if (entries !== seen) {
    setSeen(entries);
    const unread = (entries ?? []).filter((entry) => !entry.read);
    if (unread.length > 0)
      setFresh((before) => new Set([...before, ...unread.map((e) => e.id)]));
  }
  useEffect(() => {
    if (!entries) return;
    const unread = entries.filter((entry) => !entry.read).map((e) => e.id);
    if (unread.length > 0) markNotificationsRead(unread);
  }, [entries]);

  const isUnread = (entry: NotificationEntry) =>
    !entry.read || fresh.has(entry.id);
  const filtered = useMemo(
    () =>
      entries?.filter((entry) =>
        passes(entry, filters, !entry.read || fresh.has(entry.id)),
      ) ?? null,
    [entries, filters, fresh],
  );
  const unreadCount = filtered?.filter(isUnread).length ?? 0;
  // Unread first when there is any; picked, the tab stays put.
  const tab: Tab = chosen ?? (unreadCount > 0 ? "unread" : "all");
  const shown =
    tab === "unread" ? (filtered?.filter(isUnread) ?? null) : filtered;

  const open = (entry: NotificationEntry) => {
    if (!entry.read) markNotificationsRead([entry.id]);
    if (!entry.route) return;
    onClose();
    void navigate({ href: entry.route });
  };

  const markAll = () => {
    setFresh(new Set());
    setFailed(null);
    void markAllNotificationsRead().catch(() =>
      setFailed("Could not mark the notifications read."),
    );
  };

  // NOTE: Confirmed in the panel, not in a dialog: a dialog is outside the
  // popover, and a press in it would close the panel under it.
  const clear = () => {
    setClearing(false);
    setFresh(new Set());
    setFailed(null);
    void clearNotifications().catch(() =>
      setFailed("Could not clear the notifications."),
    );
  };

  const tabButton = (value: Tab, label: string, count: number) => (
    <button
      type="button"
      role="tab"
      aria-selected={tab === value}
      onClick={() => setChosen(value)}
      className={cn(
        "-mb-px flex h-9 items-center gap-1.5 border-b-2 text-[length:calc(13px*var(--lw-font-scale,1))] transition-colors duration-150 outline-none focus-visible:text-foreground",
        tab === value
          ? "border-foreground text-foreground font-medium"
          : "text-muted-foreground hover:text-foreground border-transparent",
      )}
    >
      {label}
      <TabCount count={count} solid={value === "unread"} />
    </button>
  );

  return (
    <>
      <div className="border-border flex shrink-0 items-center gap-4 border-b pr-2 pl-4">
        <div role="tablist" aria-label="Notifications" className="flex gap-4">
          {tabButton("unread", "Unread", unreadCount)}
          {tabButton("all", "All", filtered?.length ?? 0)}
        </div>
        <span className="ml-auto flex shrink-0 items-center gap-0.5">
          {entries && entries.length > 0 && (
            <>
              <Button
                size="icon"
                variant="ghost"
                className="size-7"
                aria-label="Mark all as read"
                title="Mark all as read"
                disabled={unreadCount === 0}
                onClick={markAll}
              >
                <HugeiconsIcon
                  icon={TickDouble02Icon}
                  className="text-muted-foreground size-3.5"
                  strokeWidth={1.8}
                />
              </Button>
              {/* NOTE: Keyed on the filters, as the issue list's is: a
                  remount is the one close a re-render cannot race. */}
              <FilterMenu
                key={JSON.stringify(filters)}
                fields={INBOX_FILTERS}
                selected={(key) => filters[key]}
                glyph={() => null}
                active={filtering}
                onPick={(key, value) =>
                  setFilters((before) => ({
                    ...before,
                    [key]: value || undefined,
                  }))
                }
              />
              <Button
                size="icon"
                variant="ghost"
                className="size-7"
                aria-label="Clear all"
                title="Clear all"
                onClick={() => setClearing(true)}
              >
                <HugeiconsIcon
                  icon={Delete02Icon}
                  className="text-muted-foreground size-3.5"
                  strokeWidth={1.8}
                />
              </Button>
            </>
          )}
          {/* Quick Mute (FE-201/D6) and the way to Settings. */}
          {slug && <ProjectMuteMenu slug={slug} className="size-7" />}
        </span>
      </div>
      {clearing && (
        <div
          role="alertdialog"
          aria-label="Clear the notifications?"
          className="border-border flex items-center gap-3 border-b px-4 py-2"
        >
          <p className="min-w-0 flex-1 text-xs/relaxed">
            Delete every notification here, read or not? The app-wide ones go
            from every project.
          </p>
          <Button size="sm" variant="ghost" onClick={() => setClearing(false)}>
            Cancel
          </Button>
          <Button size="sm" variant="destructive" onClick={clear}>
            Clear
          </Button>
        </div>
      )}
      {failed && (
        <p role="alert" className="text-destructive px-4 py-2 text-xs/relaxed">
          {failed}
        </p>
      )}
      {!entries || !shown ? (
        error ? (
          <ErrorState
            title="Could not read the notifications"
            message={error}
            onRetry={() => void refreshNotificationHistory()}
          />
        ) : (
          <ListSkeleton
            label="Loading notifications"
            lines={2}
            className="p-4"
          />
        )
      ) : shown.length === 0 ? (
        <Empty className="py-10">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <HugeiconsIcon icon={Notification03Icon} strokeWidth={1.8} />
            </EmptyMedia>
            <EmptyTitle>
              {entries.length === 0
                ? "No notifications"
                : filtering
                  ? "No notifications match"
                  : "You're all caught up"}
            </EmptyTitle>
            <EmptyDescription>
              {entries.length === 0
                ? "Notifications about this project or the whole app are kept here."
                : filtering
                  ? "Nothing here passes the filters. Clear them to see everything."
                  : "Nothing unread. All has every notification kept."}
            </EmptyDescription>
          </EmptyHeader>
          {entries.length > 0 && filtering > 0 && (
            <Button size="sm" variant="outline" onClick={() => setFilters({})}>
              Clear filters
            </Button>
          )}
        </Empty>
      ) : (
        <ul className="min-h-0 overflow-y-auto overscroll-contain">
          {shown.map((entry) => (
            <InboxRow
              key={entry.id}
              entry={entry}
              unread={isUnread(entry)}
              now={now}
              onOpen={open}
            />
          ))}
        </ul>
      )}
    </>
  );
}
