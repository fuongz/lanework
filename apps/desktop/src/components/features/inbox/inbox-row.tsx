import { NotifyIcon } from "#/components/shared/common/notify-icon";
import { relativeTime } from "#/lib/relative-time";
import { cn } from "#/lib/utils";
import type { NotificationEntry } from "../../../../shared/notification-history";

/**
 * One entry in the notification center: its tone in a round tile, its title
 * and description, then how long ago and, for an app-wide one, "General";
 * unread, a tinted row with a dot.
 *
 * - No project name: the panel is opened inside one, so naming it on every
 *   row says nothing. No source (toast, island, system) either: where it was
 *   first shown is the app's business, not the reader's.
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
  const age = relativeTime(iso, now);
  // Inside a project every entry is that project's or the app's: only the
  // app-wide ones are named, as General.
  const where = entry.projectSlug === null ? "General" : null;
  const label = [
    unread ? "Unread." : "",
    `${entry.title}.`,
    entry.description ?? "",
    `${[age, where].filter(Boolean).join(", ")}.`,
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
          <span className="text-foreground line-clamp-2 text-[length:calc(13px*var(--lw-font-scale,1))] font-medium">
            {entry.title}
          </span>
          {entry.description && (
            <p className="text-muted-foreground line-clamp-2 text-[length:calc(12px*var(--lw-font-scale,1))] break-words whitespace-pre-line">
              {entry.description}
            </p>
          )}
          <span className="text-muted-foreground mt-0.5 flex min-w-0 items-center gap-2 text-[length:calc(11.5px*var(--lw-font-scale,1))]">
            <time
              dateTime={iso}
              title={new Date(entry.updatedAt).toLocaleString()}
              className="shrink-0"
            >
              {age}
            </time>
            {where && (
              <>
                <span
                  aria-hidden="true"
                  className="bg-border h-3 w-px shrink-0"
                />
                <span className="truncate">{where}</span>
              </>
            )}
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
