// Notifications: an agent run finishing, an agent waiting on the person
// (FE-97), a new pull request on a linked repository, and the rest. Each kind
// is delivered from Settings → Notifications as a push (an OS banner, kept in
// the Inbox too), to the Inbox only, or not at all; the kinds in
// `BANNER_ONLY_KINDS` never reach the Inbox. A project can turn kinds
// off for itself and be muted for a while (FE-201): that silences the banner
// only, and the Inbox still keeps the entry.

/** What can notify. One row each in Settings → Notifications. */
export const NOTIFICATION_KINDS = [
  "sessions",
  "input",
  "pulls",
  "runs",
  "routines",
] as const;
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];

/**
 * Kinds the Inbox never keeps: the chat list and the island already show an
 * agent that finished or waits. They are a banner or nothing.
 */
const BANNER_ONLY_KINDS: readonly NotificationKind[] = ["sessions", "input"];

/** Whether the Inbox keeps notifications of `kind`. */
export function keptInInbox(kind: NotificationKind): boolean {
  return !BANNER_ONLY_KINDS.includes(kind);
}

/**
 * How a kind is delivered (FE-70/D1, FE-201/D3).
 *
 * - `push`: an OS banner, and an entry in the Inbox (FE-200).
 * - `inbox`: an entry in the Inbox, with no banner.
 * - `off`: nothing at all, not even the Inbox.
 */
export const NOTIFICATION_DELIVERIES = ["push", "inbox", "off"] as const;
export type NotificationDelivery = (typeof NOTIFICATION_DELIVERIES)[number];

/** The deliveries `kind` offers: no `inbox` for a banner-only kind. */
export function deliveriesOf(
  kind: NotificationKind,
): readonly NotificationDelivery[] {
  return keptInInbox(kind)
    ? NOTIFICATION_DELIVERIES
    : NOTIFICATION_DELIVERIES.filter((delivery) => delivery !== "inbox");
}

export type NotificationSettings = Record<
  NotificationKind,
  NotificationDelivery
>;

/**
 * A new install's choices (FE-201/D3): what the Inbox keeps goes there, and
 * a banner is something the person switches on, which asks the OS first.
 */
const DEFAULT_NOTIFICATION_SETTINGS: NotificationSettings = {
  sessions: "off",
  input: "off",
  pulls: "inbox",
  /** An orchestration run finished or stopped (FE-136/D6). */
  runs: "inbox",
  /**
   * A routine run finished with something to report (FE-99). One whose
   * answer is NOTHING_TO_REPORT never notifies.
   */
  routines: "inbox",
};

/**
 * What a kind missing from settings saved before FE-201 means: they were
 * all `push` by default then (FE-70/D6), so a saved row keeps pushing.
 */
const SAVED_DEFAULT: NotificationDelivery = "push";

export function isNotificationKind(value: unknown): value is NotificationKind {
  return NOTIFICATION_KINDS.includes(value as NotificationKind);
}

export function isNotificationDelivery(
  value: unknown,
): value is NotificationDelivery {
  return NOTIFICATION_DELIVERIES.includes(value as NotificationDelivery);
}

/**
 * Whatever was on disk, with anything unknown back at its default.
 *
 * Nothing saved (null, or not an object) is a new install: see
 * {@link DEFAULT_NOTIFICATION_SETTINGS}. A saved object is an existing
 * person's choice, and a kind it lacks or spells wrong keeps the `push` it
 * had before FE-201 (D3). A saved `inbox` of a banner-only kind is `off`.
 */
export function checkNotificationSettings(
  value: unknown,
): NotificationSettings {
  if (!value || typeof value !== "object" || Array.isArray(value))
    return { ...DEFAULT_NOTIFICATION_SETTINGS };
  const saved = value as Record<string, unknown>;
  const out = { ...DEFAULT_NOTIFICATION_SETTINGS };
  for (const kind of NOTIFICATION_KINDS) {
    const delivery = saved[kind];
    if (!isNotificationDelivery(delivery)) out[kind] = SAVED_DEFAULT;
    else out[kind] = deliveriesOf(kind).includes(delivery) ? delivery : "off";
  }
  return out;
}

// ── Per project (FE-201) ───────────────────────────────────────────────────

/** The timed mutes the menus offer; `null` beside them is "until resumed". */
export const NOTIFICATION_MUTE_HOURS = [1, 4, 8] as const;
export type NotificationMuteHours = (typeof NOTIFICATION_MUTE_HOURS)[number];

/** One project's notification choices. Absent means none of them. */
export interface ProjectNotificationPrefs {
  /** Kinds that never show a banner for this project. */
  disabled: NotificationKind[];
  /**
   * Muted until this epoch ms; `null` is muted until resumed; absent is not
   * muted. A time in the past is not muted any more.
   */
  mutedUntil?: number | null;
  /**
   * Epoch ms of the last Resume. Activity from before it shows no banner,
   * however late it is reported (FE-201/D1).
   */
  resumedAt?: number;
  /**
   * Kinds muted until an epoch ms, from a notification's Mute 1 hour action
   * (BE-50). A time in the past is not muted any more.
   */
  mutedKinds?: Partial<Record<NotificationKind, number>>;
}

/** Every project's choices, by project slug. */
export type ProjectNotificationPrefsMap = Record<
  string,
  ProjectNotificationPrefs
>;

/** The most projects kept; a map past it keeps its first ones. */
const PROJECT_PREFS_MAX = 1000;
/** The longest slug kept, as `ipc-args.ts` takes. */
const SLUG_MAX = 200;

function isTime(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

/** One project's choices, or null when there is nothing valid to keep. */
function checkProjectPrefs(value: unknown): ProjectNotificationPrefs | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const listed = Array.isArray(record.disabled) ? record.disabled : [];
  const prefs: ProjectNotificationPrefs = {
    disabled: NOTIFICATION_KINDS.filter((kind) => listed.includes(kind)),
  };
  if (record.mutedUntil === null || isTime(record.mutedUntil))
    prefs.mutedUntil = record.mutedUntil;
  if (isTime(record.resumedAt)) prefs.resumedAt = record.resumedAt;
  const kinds = record.mutedKinds;
  if (kinds && typeof kinds === "object" && !Array.isArray(kinds)) {
    const muted = Object.fromEntries(
      NOTIFICATION_KINDS.flatMap((kind) => {
        const until = (kinds as Record<string, unknown>)[kind];
        return isTime(until) ? [[kind, until]] : [];
      }),
    );
    if (Object.keys(muted).length) prefs.mutedKinds = muted;
  }
  return prefs;
}

/** The saved per-project choices, with anything malformed dropped. */
export function checkProjectNotificationPrefs(
  value: unknown,
): ProjectNotificationPrefsMap {
  const out: ProjectNotificationPrefsMap = {};
  if (!value || typeof value !== "object" || Array.isArray(value)) return out;
  let count = 0;
  for (const [slug, raw] of Object.entries(value)) {
    if (count >= PROJECT_PREFS_MAX) break;
    if (!slug.trim() || slug.length > SLUG_MAX) continue;
    const prefs = checkProjectPrefs(raw);
    if (!prefs) continue;
    out[slug] = prefs;
    count += 1;
  }
  return out;
}

/** Whether a project is muted at `now`. */
export function isProjectMuted(
  prefs: ProjectNotificationPrefs | undefined,
  now: number,
): boolean {
  const until = prefs?.mutedUntil;
  return until === null || (until !== undefined && until > now);
}

/**
 * Whether an OS banner may show (FE-201/D1, D2): the kind is pushed, the
 * project has not turned it off, is not muted, and the activity happened
 * after the last Resume and after a timed mute ended (late news from a muted
 * stretch stays quiet).
 *
 * @param occurredAt When the activity happened, epoch ms.
 */
export function bannerAllowed(
  delivery: NotificationDelivery,
  prefs: ProjectNotificationPrefs | undefined,
  kind: NotificationKind,
  occurredAt: number,
  now: number,
): boolean {
  if (delivery !== "push") return false;
  if (!prefs) return true;
  if (prefs.disabled.includes(kind) || isProjectMuted(prefs, now)) return false;
  if ((prefs.mutedKinds?.[kind] ?? 0) > now) return false;
  const quietUntil = Math.max(
    prefs.resumedAt ?? 0,
    typeof prefs.mutedUntil === "number" ? prefs.mutedUntil : 0,
  );
  return occurredAt >= quietUntil;
}

/**
 * Whether this machine lets Lanework show banners (FE-201/D5), as last seen:
 * - `granted`: one was shown.
 * - `denied`: the OS refused one.
 * - `unknown`: none tried yet this run.
 * - `unsupported`: this OS shows none.
 */
export type NotificationPermission =
  | "granted"
  | "denied"
  | "unknown"
  | "unsupported";

/** Where clicking a notification takes the window (FE-70/D5). */
export type NotificationTarget =
  | { kind: "session"; slug: string; conversation: string }
  | { kind: "pull"; slug: string; number: number }
  /** A run (FE-136/D6): `conversation` is its lead's, `run` its id. */
  | { kind: "run"; slug: string; conversation: string; run: string };

export const notificationChannels = {
  get: "notifications:get",
  set: "notifications:set",
  /** Show one now, whatever the settings say. */
  test: "notifications:test",
  /**
   * Renderer → main: the path on screen, so main skips a notification about
   * it (FE-70/D2a).
   */
  location: "notifications:location",
  /** Main → renderer: a notification was clicked, go to its target. */
  open: "notifications:open",
  /** The unseen pull requests per project, for the rail (FE-76). */
  unseenPulls: "notifications:unseen-pulls",
  /** Main → renderer: those counts changed. */
  unseenPullsChanged: "notifications:unseen-pulls-changed",
  /** Every project's choices (FE-201). */
  projects: "notifications:projects",
  /** Set the kinds one project turns off. */
  setProjectDisabled: "notifications:set-project-disabled",
  /** Mute one project for some hours, or until resumed. */
  mute: "notifications:mute",
  /** End one project's mute. */
  resume: "notifications:resume",
  /** End one kind's mute in one project (BE-50: Mute 1 hour). */
  unmuteKind: "notifications:unmute-kind",
  /** Main → renderer: the per-project choices changed. */
  projectsChanged: "notifications:projects-changed",
  /** Whether the OS lets Lanework show banners, as last seen. */
  permission: "notifications:permission",
  /** Ask the OS to show banners, by showing one. */
  requestPermission: "notifications:request-permission",
  /** Open the OS's notification settings. */
  openSystemSettings: "notifications:open-system-settings",
} as const;

export interface DesktopNotificationsApi {
  get: () => Promise<NotificationSettings>;
  set: (
    kind: NotificationKind,
    delivery: NotificationDelivery,
  ) => Promise<NotificationSettings>;
  /**
   * Show a test notification, ignoring the settings and the focus check.
   * False when this OS cannot show one.
   */
  test: () => Promise<boolean>;
  /**
   * Tell main which path the window shows. A notification about what is
   * already on screen in a focused window is not shown (FE-70/D2a).
   */
  reportLocation: (path: string) => void;
  onOpen: (listener: (target: NotificationTarget) => void) => () => void;
  /**
   * New pull requests, yours included, not seen yet, by project slug
   * (FE-76). A project with none is absent.
   */
  unseenPulls: () => Promise<Record<string, number>>;
  onUnseenPulls: (
    listener: (counts: Record<string, number>) => void,
  ) => () => void;
  /** Every project's notification choices, by slug (FE-201). */
  projects: () => Promise<ProjectNotificationPrefsMap>;
  /** Turn these kinds off for one project's banners, the rest on. */
  setProjectDisabled: (
    slug: string,
    disabled: NotificationKind[],
  ) => Promise<ProjectNotificationPrefsMap>;
  /** Mute one project for `hours`, or until resumed when null. */
  mute: (
    slug: string,
    hours: NotificationMuteHours | null,
  ) => Promise<ProjectNotificationPrefsMap>;
  /**
   * End one project's mute. What happened before now shows no banner, even
   * when it is reported later.
   */
  resume: (slug: string) => Promise<ProjectNotificationPrefsMap>;
  /**
   * End one kind's mute in one project, as a notification's Mute 1 hour set
   * it (BE-50). The project's own mute is left alone.
   */
  unmuteKind: (
    slug: string,
    kind: NotificationKind,
  ) => Promise<ProjectNotificationPrefsMap>;
  onProjects: (
    listener: (prefs: ProjectNotificationPrefsMap) => void,
  ) => () => void;
  /** Whether the OS lets Lanework show banners, as last seen. */
  permission: () => Promise<NotificationPermission>;
  /**
   * Ask the OS to let Lanework show banners. Electron has no call for it, so
   * main shows one; macOS asks the person the first time. Answers `unknown`
   * when the OS said nothing in time.
   */
  requestPermission: () => Promise<NotificationPermission>;
  /** Open the OS's notification settings. False where there are none. */
  openSystemSettings: () => Promise<boolean>;
}
