import {
  Delete02Icon,
  InboxIcon,
  TickDouble02Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useNavigate, useParams } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { ErrorState } from "#/components/shared/common/error-state";
import { ListSkeleton } from "#/components/shared/loading/skeletons";
import {
  WINDOW_TITLE,
  WindowTitlebar,
} from "#/components/shared/navigation/window-titlebar";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "#/components/ui/alert-dialog";
import { Button } from "#/components/ui/button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "#/components/ui/empty";
import { ScrollArea } from "#/components/ui/scroll-area";
import {
  clearNotifications,
  markAllNotificationsRead,
  markNotificationsRead,
  refreshNotificationHistory,
  useNotificationHistory,
  useNotificationHistoryWatch,
} from "#/stores/notification-history";
import type { NotificationEntry } from "../../../../shared/notification-history";
import { groupByDay } from "./inbox-days";
import { InboxRow } from "./inbox-row";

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
 * The project's Inbox (FE-200): every toast, island notice and system
 * notification about this project or the whole app, newest first, by day.
 */
export function InboxPage() {
  const { slug } = useParams({ strict: false }) as { slug?: string };
  // A new project is a new visit: what it marks new starts over.
  return <Inbox key={slug ?? ""} slug={slug ?? null} />;
}

function Inbox({ slug }: { slug: string | null }) {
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

  // What was unread when this visit first showed it. Opening the Inbox reads
  // what it shows, so main has it read at once; the dot stays for the visit,
  // to say what is new since last time.
  const [fresh, setFresh] = useState<ReadonlySet<string>>(() => new Set());
  useEffect(() => {
    if (!entries) return;
    const unread = entries.filter((entry) => !entry.read).map((e) => e.id);
    if (unread.length === 0) return;
    setFresh((before) => new Set([...before, ...unread]));
    markNotificationsRead(unread);
  }, [entries]);

  const days = useMemo(
    () => (entries ? groupByDay(entries, now) : []),
    [entries, now],
  );
  const anyNew = entries?.some((entry) => fresh.has(entry.id) || !entry.read);

  const open = (entry: NotificationEntry) => {
    if (fresh.has(entry.id))
      setFresh((before) => {
        const next = new Set(before);
        next.delete(entry.id);
        return next;
      });
    if (!entry.read) markNotificationsRead([entry.id]);
    if (entry.route) void navigate({ href: entry.route });
  };

  const markAll = () => {
    setFresh(new Set());
    setFailed(null);
    void markAllNotificationsRead().catch(() =>
      setFailed("Could not mark the notifications read."),
    );
  };

  const clear = () => {
    setClearing(false);
    setFresh(new Set());
    setFailed(null);
    void clearNotifications().catch(() =>
      setFailed("Could not clear the notifications."),
    );
  };

  return (
    <div className="flex h-full min-w-0 flex-1 flex-col">
      <WindowTitlebar className="justify-between">
        <h1 className={WINDOW_TITLE}>Inbox</h1>
        {entries && entries.length > 0 && (
          <span className="flex shrink-0 items-center gap-1">
            <Button
              size="sm"
              variant="ghost"
              disabled={!anyNew}
              onClick={markAll}
            >
              <HugeiconsIcon
                icon={TickDouble02Icon}
                strokeWidth={2}
                data-icon="inline-start"
              />
              Mark all read
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setClearing(true)}>
              <HugeiconsIcon
                icon={Delete02Icon}
                strokeWidth={2}
                data-icon="inline-start"
              />
              Clear
            </Button>
          </span>
        )}
      </WindowTitlebar>
      {failed && (
        <p role="alert" className="text-destructive px-5 pb-2 text-xs/relaxed">
          {failed}
        </p>
      )}
      {!entries ? (
        error ? (
          <ErrorState
            title="Could not read the Inbox"
            message={error}
            onRetry={() => void refreshNotificationHistory()}
          />
        ) : (
          <ListSkeleton
            label="Loading notifications"
            lines={2}
            className="px-4"
          />
        )
      ) : entries.length === 0 ? (
        <div className="flex min-h-0 flex-1 items-center justify-center">
          <Empty className="py-16">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <HugeiconsIcon icon={InboxIcon} strokeWidth={1.8} />
              </EmptyMedia>
              <EmptyTitle>No notifications</EmptyTitle>
              <EmptyDescription>
                Toasts, island notices and system notifications about this
                project or the whole app are kept here.
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        </div>
      ) : (
        <ScrollArea className="min-h-0 flex-1">
          <div className="flex flex-col gap-4 px-3 pt-1 pb-8">
            {days.map((day) => (
              <section key={day.key} aria-labelledby={`inbox-day-${day.key}`}>
                <h2
                  id={`inbox-day-${day.key}`}
                  className="text-muted-foreground px-3 pb-1 text-[11px] font-medium tracking-wide uppercase"
                >
                  {day.label}
                </h2>
                <ul className="flex flex-col">
                  {day.entries.map((entry) => (
                    <InboxRow
                      key={entry.id}
                      entry={entry}
                      unread={!entry.read || fresh.has(entry.id)}
                      now={now}
                      onOpen={open}
                    />
                  ))}
                </ul>
              </section>
            ))}
          </div>
        </ScrollArea>
      )}
      <AlertDialog open={clearing} onOpenChange={setClearing}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Clear the Inbox?</AlertDialogTitle>
            <AlertDialogDescription>
              Every notification listed here is deleted, read or not. The
              app-wide ones go from every project’s Inbox.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              // Every destructive confirmation in this app carries this
              // `border-0` (see projects-section.tsx).
              className="border-0"
              onClick={clear}
            >
              Clear
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
