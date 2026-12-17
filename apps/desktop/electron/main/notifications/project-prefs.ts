// Each project's notification choices (FE-201): kinds it turns off, and a
// mute for some hours or until resumed. One row of the app database's
// settings table, `notification-projects`, holds every project's.
//
// They silence the OS banner only (FE-201/D2): `notify()` still records the
// entry in the Inbox. Every change is broadcast whole on `projectsChanged`.
import {
  checkProjectNotificationPrefs,
  type NotificationKind,
  type NotificationMuteHours,
  notificationChannels,
  type ProjectNotificationPrefs,
  type ProjectNotificationPrefsMap,
} from "../../../shared/notifications";
import { getSetting, setSetting } from "../app-db/settings";
import { broadcast } from "../ipc";

const KEY = "notification-projects";
const HOUR_MS = 60 * 60_000;

/** Every project's choices, as saved. */
export function readProjectPrefs(): ProjectNotificationPrefsMap {
  return getSetting(KEY, checkProjectNotificationPrefs, {});
}

/** One project's choices; undefined when it has none. */
export function projectPrefs(
  slug: string,
): ProjectNotificationPrefs | undefined {
  return readProjectPrefs()[slug];
}

/**
 * Save one project's choices, change them with `update`, and tell every
 * window. A project left with nothing to remember is dropped.
 */
function updateProject(
  slug: string,
  update: (prefs: ProjectNotificationPrefs) => ProjectNotificationPrefs,
): ProjectNotificationPrefsMap {
  const current = readProjectPrefs();
  const next = { ...current };
  const prefs = update(current[slug] ?? { disabled: [] });
  if (
    prefs.disabled.length === 0 &&
    prefs.mutedUntil === undefined &&
    prefs.resumedAt === undefined &&
    prefs.mutedKinds === undefined
  )
    delete next[slug];
  else next[slug] = prefs;
  try {
    setSetting(KEY, next);
  } catch (error) {
    // Not saved: the copy held still answers this run.
    console.error("Unable to save the project notification settings:", error);
  }
  broadcast(notificationChannels.projectsChanged, next);
  return next;
}

/** Turn `disabled` off for this project's banners, every other kind on. */
export function setProjectDisabled(
  slug: string,
  disabled: NotificationKind[],
): ProjectNotificationPrefsMap {
  return updateProject(slug, (prefs) => ({
    ...prefs,
    disabled: [...new Set(disabled)],
  }));
}

/** Mute a project for `hours`, or until resumed when null. */
export function muteProject(
  slug: string,
  hours: NotificationMuteHours | null,
  now = Date.now(),
): ProjectNotificationPrefsMap {
  return updateProject(slug, (prefs) => ({
    ...prefs,
    mutedUntil: hours === null ? null : now + hours * HOUR_MS,
  }));
}

/**
 * Mute one kind of this project's banners for `hours` (BE-50: a
 * notification's Mute 1 hour). Mutes that ended are dropped.
 */
export function muteKind(
  slug: string,
  kind: NotificationKind,
  hours: number,
  now = Date.now(),
): ProjectNotificationPrefsMap {
  return updateProject(slug, ({ mutedKinds, ...prefs }) => {
    const kept = Object.entries(mutedKinds ?? {}).filter(
      ([, until]) => until !== undefined && until > now,
    );
    return {
      ...prefs,
      mutedKinds: Object.fromEntries([...kept, [kind, now + hours * HOUR_MS]]),
    };
  });
}

/**
 * End one kind's mute (BE-50). `mutedKinds` goes when nothing is left in
 * it; the project's own mute and Resume time stay.
 */
export function unmuteKind(
  slug: string,
  kind: NotificationKind,
): ProjectNotificationPrefsMap {
  return updateProject(slug, ({ mutedKinds, ...prefs }) => {
    const { [kind]: _ended, ...rest } = mutedKinds ?? {};
    return Object.keys(rest).length ? { ...prefs, mutedKinds: rest } : prefs;
  });
}

/**
 * End a project's mute. Activity from before now shows no banner, even when
 * it is reported later (FE-201/D1).
 */
export function resumeProject(
  slug: string,
  now = Date.now(),
): ProjectNotificationPrefsMap {
  return updateProject(slug, ({ mutedUntil: _ended, ...prefs }) => ({
    ...prefs,
    resumedAt: now,
  }));
}
