import type { NotificationEntry } from "../../../../shared/notification-history";

/** One day's entries, newest first, under the name the Inbox heads it with. */
export interface InboxDay {
  /** The local date, `YYYY-M-D`: the group's React key. */
  key: string;
  label: string;
  entries: NotificationEntry[];
}

function dayKey(at: Date): string {
  return `${at.getFullYear()}-${at.getMonth() + 1}-${at.getDate()}`;
}

/**
 * "Today", "Yesterday", or the date: "Monday, November 30", with the year
 * when it is not this one.
 */
function dayLabel(at: Date, now: Date): string {
  if (dayKey(at) === dayKey(now)) return "Today";
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (dayKey(at) === dayKey(yesterday)) return "Yesterday";
  return new Intl.DateTimeFormat(undefined, {
    weekday: "long",
    month: "long",
    day: "numeric",
    ...(at.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
  }).format(at);
}

/**
 * The entries in local days, by their latest repeat (`updatedAt`), the order
 * main lists them in.
 */
export function groupByDay(
  entries: NotificationEntry[],
  now: number,
): InboxDay[] {
  const today = new Date(now);
  const days: InboxDay[] = [];
  for (const entry of entries) {
    const at = new Date(entry.updatedAt);
    const key = dayKey(at);
    const last = days[days.length - 1];
    if (last?.key === key) last.entries.push(entry);
    else days.push({ key, label: dayLabel(at, today), entries: [entry] });
  }
  return days;
}
