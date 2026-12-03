import { NotifyIcon } from "#/components/shared/common/notify-icon";
import { relativeTime } from "#/lib/relative-time";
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
 * One entry in the notification center: its tone in a round tile, its title
 * and description, then how long ago, where it belongs and where it came
 * from; unread, a tinted row with a dot.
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
  /** Unread, or unread when this opening first showed it. */
  unread: boolean;
  now: number;
  onOpen: (entry: NotificationEntry) => void;
}) {
  const iso = new Date(entry.updatedAt).toISOString();
  const source = SOURCE_LABELS[entry.source];
  const age = relativeTime(iso, now);
  const where = entry.projectSlug ?? "Lanework";
  const label = [
    unread ? "Unread." : "",
    `${entry.title}.`,
    entry.description ?? "",
    `${age}, ${where}, ${source}.`,
    entry.count > 1 ? `${entry.count} times.` : "",
    entry.route ? "Open." : "",
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <li className="border-border/60 border-b last:border-b-0">
      <button
        type="button"
        onClick={() => onOpen(entry)}
        aria-label={label}
        data-testid="inbox-row"
        data-unread={unread ? "true" : undefined}
        className={cn(
          "flex w-full items-start gap-3 px-4 py-3 text-left transition-colors duration-150 outline-none focus-visible:-outline-offset-2 focus-visible:outline-2 focus-visible:outline-ring",
          unread
            ? "bg-accent-brand/[0.06] hover:bg-accent-brand/[0.1]"
            : "hover:bg-foreground/[0.04]",
          entry.route ? "cursor-pointer" : "cursor-default",
        )}
      >
        <span className="bg-muted grid size-8 shrink-0 place-items-center rounded-full">
          <NotifyIcon type={entry.tone} surface="page" className="size-4" />
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="text-foreground line-clamp-2 text-[13px] font-medium">
            {entry.title}
          </span>
          {entry.description && (
            <p className="text-muted-foreground line-clamp-2 text-[12px] break-words whitespace-pre-line">
              {entry.description}
            </p>
          )}
          <span className="text-muted-foreground mt-0.5 flex min-w-0 items-center gap-2 text-[11.5px]">
            <time
              dateTime={iso}
              title={new Date(entry.updatedAt).toLocaleString()}
              className="shrink-0"
            >
              {age}
            </time>
            <span aria-hidden="true" className="bg-border h-3 w-px shrink-0" />
            <span className="truncate">{where}</span>
            <span aria-hidden="true" className="bg-border h-3 w-px shrink-0" />
            <span className="shrink-0">{source}</span>
            {entry.count > 1 && (
              <span className="bg-foreground/[0.06] shrink-0 rounded-full px-1.5 tabular-nums">
                ×{entry.count}
              </span>
            )}
          </span>
        </div>
        <span
          aria-hidden="true"
          className={cn(
            "mt-1.5 size-2 shrink-0 rounded-full",
            unread ? "bg-accent-brand" : "bg-transparent",
          )}
        />
      </button>
    </li>
  );
}
