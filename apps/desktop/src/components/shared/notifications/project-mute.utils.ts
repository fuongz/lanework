import {
  isProjectMuted,
  type NotificationKind,
  type ProjectNotificationPrefs,
} from "../../../../shared/notifications";

// Quick Mute (FE-201/D6): mute a project's banners for a while, or until
// resumed, from the rail and the Inbox. A muted project still fills its
// Inbox; only the OS banner is silenced.

/**
 * How long a project stays muted, in words: "Muted until you resume" or
 * "Muted until 3:45 PM" (with the day when it is not today). Null when it is
 * not muted.
 */
export function mutedLabel(
  prefs: ProjectNotificationPrefs | undefined,
  now: number,
): string | null {
  if (!isProjectMuted(prefs, now)) return null;
  const until = prefs?.mutedUntil;
  if (typeof until !== "number") return "Muted until you resume";
  return untilWords(until, now);
}

/**
 * How long one kind stays muted (BE-50, a banner's Mute 1 hour), in the same
 * words as `mutedLabel`. Null when that kind is not muted.
 */
export function kindMutedLabel(
  prefs: ProjectNotificationPrefs | undefined,
  kind: NotificationKind,
  now: number,
): string | null {
  const until = prefs?.mutedKinds?.[kind];
  return until !== undefined && until > now ? untilWords(until, now) : null;
}

/** "Muted until 3:45 PM", with the weekday when it is not today. */
function untilWords(until: number, now: number): string {
  const end = new Date(until);
  const time = end.toLocaleTimeString(undefined, {
    hour: "numeric",
    minute: "2-digit",
  });
  if (end.toDateString() === new Date(now).toDateString())
    return `Muted until ${time}`;
  const day = end.toLocaleDateString(undefined, { weekday: "long" });
  return `Muted until ${day} ${time}`;
}
