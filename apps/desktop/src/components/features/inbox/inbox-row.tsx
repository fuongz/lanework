import { NotifyIcon } from "#/components/shared/common/notify-icon";
import { relativeTime, shortAge } from "#/lib/relative-time";
import { cn } from "#/lib/utils";
import type {
  NotificationEntry,
  NotificationSource,
} from "../../../../shared/notification-history";

/** Where an entry was shown first, as the row names it. */
const SOURCE_LABELS: Record<NotificationSource, string> = {
  toast: "Toast",
  island: "Island",
  os: "System",
};

/**
 * One entry: its tone, title and description, then where it came from, how
 * long ago, how many times, and whether it is new.
 *
 * A button: a press marks it read and opens its route when it has one.
 */
export function InboxRow({
  entry,
  unread,
  now,
  onOpen,
}: {
  entry: NotificationEntry;
  /** Unread, or unread when this visit to the Inbox first showed it. */
  unread: boolean;
  now: number;
  onOpen: (entry: NotificationEntry) => void;
}) {
  const iso = new Date(entry.updatedAt).toISOString();
  const source = SOURCE_LABELS[entry.source];
  const age = relativeTime(iso, now);
  const label = [
    unread ? "Unread." : "",
    `${entry.title}.`,
    entry.description ?? "",
    `${source}, ${age}.`,
    entry.count > 1 ? `${entry.count} times.` : "",
    entry.route ? "Open." : "",
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <li>
      <button
        type="button"
        onClick={() => onOpen(entry)}
        aria-label={label}
        data-testid="inbox-row"
        data-unread={unread ? "true" : undefined}
        className={cn(
          "hover:bg-muted/60 focus-visible:ring-ring/50 flex w-full items-start gap-3 rounded-md px-3 py-2.5 text-left outline-none focus-visible:ring-2",
          entry.route ? "cursor-pointer" : "cursor-default",
        )}
      >
        <NotifyIcon type={entry.tone} surface="page" className="mt-0.5" />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span
            className={cn(
              "truncate text-[13px]",
              unread ? "text-foreground font-semibold" : "font-medium",
            )}
          >
            {entry.title}
          </span>
          {entry.description && (
            <p className="text-muted-foreground line-clamp-2 text-[12px] break-words whitespace-pre-line">
              {entry.description}
            </p>
          )}
        </div>
        <span className="text-muted-foreground flex shrink-0 items-center gap-2.5 self-center text-[11.5px]">
          {entry.count > 1 && (
            <span className="tabular-nums">×{entry.count}</span>
          )}
          <span>{source}</span>
          <time
            dateTime={iso}
            title={new Date(entry.updatedAt).toLocaleString()}
            className="min-w-8 text-right tabular-nums"
          >
            {shortAge(iso, now)}
          </time>
          <span
            aria-hidden="true"
            className={cn(
              "size-1.5 rounded-full",
              unread ? "bg-accent-brand" : "bg-transparent",
            )}
          />
        </span>
      </button>
    </li>
  );
}
