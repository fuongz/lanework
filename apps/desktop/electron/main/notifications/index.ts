// OS notifications. Every one goes through `notify`, which checks Settings →
// Notifications, records it in the Inbox (FE-200), shows a banner only when
// `allowsBanner` says so (FE-201), skips what a focused window already shows
// (FE-70/D2a), and on a click brings the window back at the notification's
// target (FE-70/D5).
import { BrowserWindow, Notification } from "electron";
import {
  bannerAllowed,
  checkNotificationSettings,
  isNotificationDelivery,
  isNotificationKind,
  NOTIFICATION_KINDS,
  NOTIFICATION_MUTE_HOURS,
  type NotificationKind,
  type NotificationMuteHours,
  type NotificationPermission,
  type NotificationSettings,
  type NotificationTarget,
  notificationChannels,
  type ProjectNotificationPrefsMap,
} from "../../../shared/notifications";
import { getSetting, setSetting } from "../app-db/settings";
import { APP_DISPLAY_NAME } from "../channel";
import { handle } from "../ipc";
import * as check from "../ipc-args";
import { recordNotification } from "./history";
import {
  notePermission,
  notificationPermission,
  openNotificationSettings,
  requestNotificationPermission,
} from "./permission";
import {
  muteKind,
  muteProject,
  projectPrefs,
  readProjectPrefs,
  resumeProject,
  setProjectDisabled,
  unmuteKind,
} from "./project-prefs";
import { seenAt, unseenPullCounts } from "./unseen-pulls";

/** Settings → Notifications, as saved (BE-10: once `notifications.json`). */
function readSettings(): NotificationSettings {
  return getSetting(
    "notifications",
    checkNotificationSettings,
    checkNotificationSettings(null),
  );
}

/**
 * Whether `kind` is delivered at all, as a banner or to the Inbox only (not
 * `off`). Read before doing any work for one.
 */
export async function notificationsOn(
  kind: NotificationKind,
): Promise<boolean> {
  return readSettings()[kind] !== "off";
}

/**
 * Whether a notification of `kind` about `target` may show an OS banner
 * (FE-201): its kind is pushed, its project has not turned the kind off and
 * is not muted, and `occurredAt` comes after the project's last Resume and
 * after its last timed mute ended. What this refuses still goes to the Inbox.
 *
 * @param occurredAt When the activity happened, epoch ms.
 */
export function allowsBanner(
  kind: NotificationKind,
  target: NotificationTarget,
  occurredAt: number,
): boolean {
  return bannerAllowed(
    readSettings()[kind],
    projectPrefs(target.slug),
    kind,
    occurredAt,
    Date.now(),
  );
}

/** The path the window last said it shows (FE-70/D2a). */
let location: string | null = null;

/** The path the window last said it shows; the resource log reads it. */
export function windowLocation(): string | null {
  return location;
}

/** The path a target opens, as the renderer's router spells it. */
function targetPath(target: NotificationTarget): string {
  const slug = encodeURIComponent(target.slug);
  // A run opens its lead's chat, where the run panel lives (FE-136/D6).
  return target.kind === "pull"
    ? `/w/${slug}/inbox/pulls/${target.number}`
    : `/w/${slug}/agents/chat/${encodeURIComponent(target.conversation)}`;
}

/** Delivered notifications, kept alive so their click listeners survive GC. */
const active = new Set<Notification>();

let showWindow: () => BrowserWindow | null = () => null;

interface NotifyOptions {
  kind: NotificationKind;
  title: string;
  body: string;
  target: NotificationTarget;
  /**
   * Paths that already show what this is about. A focused window on one of
   * them gets no notification (FE-70/D2a). The target's own path is always
   * one.
   */
  onScreen?: string[];
  /**
   * When the activity happened, epoch ms; now when absent. Activity from
   * before its project's last Resume shows no banner (FE-201/D1).
   */
  occurredAt?: number;
  /**
   * Whether the Inbox keeps it; true when absent. A run that finished is
   * the OS banner's alone: the chat already shows it.
   */
  inbox?: boolean;
  /**
   * Answer the permission prompt this is about, once (BE-50/D3): the
   * banner's Allow and Deny actions call it. Absent on anything else, a
   * question card included.
   */
  respond?: (allow: boolean) => Promise<void>;
}

/**
 * Record a notification in the Inbox, and show it as a banner when
 * {@link allowsBanner} lets it and no focused window already shows what it
 * is about. A kind that is `off` does neither.
 */
export async function notify(options: NotifyOptions): Promise<void> {
  if (!(await notificationsOn(options.kind))) return;
  const route = targetPath(options.target);
  // NOTE: Recorded before the banner, support and focus checks (FE-200,
  // FE-201/D2): the Inbox keeps what a muted project or an `inbox` kind
  // silenced, what a focused window skipped, and what an OS without
  // notifications could not show.
  if (options.inbox !== false) remember(options, route);
  if (
    !allowsBanner(
      options.kind,
      options.target,
      options.occurredAt ?? Date.now(),
    )
  )
    return;
  if (!Notification.isSupported()) return;
  const shown = [route, ...(options.onScreen ?? [])];
  if (
    BrowserWindow.getFocusedWindow() &&
    location !== null &&
    shown.includes(location)
  )
    return;
  deliver(options.title, options.body, options.target, {
    kind: options.kind,
    respond: options.respond,
  });
}

/** Add an OS notification to the Inbox's history (FE-200). */
function remember(options: NotifyOptions, route: string): void {
  try {
    recordNotification({
      source: "os",
      kind: options.kind,
      tone: "info",
      title: options.title,
      ...(options.body ? { description: options.body } : {}),
      projectSlug: options.target.slug,
      route,
    });
  } catch (error) {
    // An app database that cannot open must not cost the notification.
    console.error("Unable to record a notification:", error);
  }
}

/**
 * Bring the window forward and send it to `target`: a clicked notification
 * and a menu-bar item both end here. A window made just now has no screen to
 * navigate yet, so it opens where it always does.
 */
export function openTarget(target: NotificationTarget): void {
  const window = showWindow();
  if (!window || window.isDestroyed()) return;
  window.webContents.send(notificationChannels.open, target);
}

/**
 * Put one notification on screen.
 *
 * A click brings the window back, at `target` when there is one.
 *
 * @returns False when it could not be created or shown. A refusal macOS
 *   reports later, through `failed`, still returns true.
 */
function deliver(
  title: string,
  body: string,
  target: NotificationTarget | null,
  extra: {
    kind: NotificationKind;
    respond?: (allow: boolean) => Promise<void>;
  } | null = null,
): boolean {
  try {
    const actions = target && extra ? actionsOf(target, extra) : [];
    const notification = new Notification({
      title,
      body,
      // One sound, owned by the OS (and subject to its notification settings).
      silent: false,
      ...(actions.length
        ? {
            actions: actions.map(({ text }) => ({
              type: "button" as const,
              text,
            })),
          }
        : {}),
    });
    active.add(notification);
    // An OS does not always emit `close`, so cap the native objects kept.
    if (active.size > 64) {
      const oldest = active.values().next().value;
      if (oldest) {
        oldest.close();
        active.delete(oldest);
      }
    }
    const release = () => active.delete(notification);
    notification.once("close", release);
    // What the OS did with it is what Settings knows of its permission.
    notification.once("show", () => notePermission(true));
    notification.once("failed", (_event, error) => {
      release();
      notePermission(false);
      // macOS refuses an app without a valid signature, or one the user has
      // switched off, here, never at `show()`.
      console.error("Notification failed:", error);
    });
    notification.once("click", () => {
      release();
      if (target) openTarget(target);
    });
    // NOTE: An action fires once; the banner is gone after it. Another click
    // on the same notification in Notification Center finds it released.
    let acted = false;
    notification.on("action", (details) => {
      if (acted) return;
      acted = true;
      release();
      const action = actions[details.actionIndex];
      if (action) void action.run().catch(() => {});
    });
    notification.show();
    return true;
  } catch {
    // An unsupported or denied native notification must not break its caller.
    return false;
  }
}

/** One of a banner's actions: its label, and what it does. */
interface BannerAction {
  text: string;
  run: () => Promise<void>;
}

/** The hours a banner's Mute action silences its kind for (BE-50/D1). */
const ACTION_MUTE_HOURS = 1;

/**
 * A banner's actions (BE-50), macOS only: Open, Mute 1 hour, and on a
 * permission prompt Allow and Deny. macOS shows them under Options.
 *
 * Allow answers once, through the same path as the in-app Allow; a prompt
 * already answered or gone makes it do nothing.
 */
function actionsOf(
  target: NotificationTarget,
  extra: {
    kind: NotificationKind;
    respond?: (allow: boolean) => Promise<void>;
  },
): BannerAction[] {
  if (process.platform !== "darwin") return [];
  const { kind, respond } = extra;
  const actions: BannerAction[] = [
    { text: "Open", run: async () => openTarget(target) },
    {
      text: "Mute 1 hour",
      run: async () => {
        muteKind(target.slug, kind, ACTION_MUTE_HOURS);
      },
    },
  ];
  if (respond)
    actions.push(
      { text: "Allow", run: () => respond(true) },
      { text: "Deny", run: () => respond(false) },
    );
  return actions;
}

/**
 * Register the notification channels.
 *
 * @param show Brings the app's window forward and answers with it, for a
 *   click to navigate. It makes a window if none is open, and then answers
 *   null.
 */
export function registerNotifications(
  devUrl: string | undefined,
  show: () => BrowserWindow | null,
): void {
  showWindow = show;

  handle(
    notificationChannels.get,
    devUrl,
    async (): Promise<NotificationSettings> => readSettings(),
  );

  handle(
    notificationChannels.set,
    devUrl,
    async (args): Promise<NotificationSettings> => {
      if (args.length !== 2)
        throw new Error("A notification and a delivery are required.");
      const [kind, delivery] = args;
      if (!isNotificationKind(kind))
        throw new Error("That is not a notification.");
      if (!isNotificationDelivery(delivery))
        throw new Error("That is not a way to deliver a notification.");
      const next = { ...readSettings(), [kind]: delivery };
      try {
        setSetting("notifications", next);
      } catch (error) {
        // Not saved: the copy held still answers this run.
        console.error("Unable to save the notification settings:", error);
      }
      return next;
    },
  );

  // Skips the settings and the focus check: it answers "can this Mac show
  // Lanework's notifications at all", whatever the rows say.
  handle(notificationChannels.test, devUrl, (args): boolean => {
    if (args.length) throw new Error("This operation takes no arguments");
    if (!Notification.isSupported()) return false;
    return deliver(
      APP_DISPLAY_NAME,
      "Test notification — notifications from Lanework will look like this.",
      null,
    );
  });

  handle(notificationChannels.location, devUrl, (args): void => {
    const [path] = args;
    if (args.length !== 1 || typeof path !== "string" || path.length > 2000)
      throw new Error("A path is required.");
    location = path;
    seenAt(path);
  });

  registerProjectChannels(devUrl);

  handle(
    notificationChannels.unseenPulls,
    devUrl,
    (args): Promise<Record<string, number>> => {
      if (args.length) throw new Error("This operation takes no arguments");
      return unseenPullCounts();
    },
  );
}

/** A list of kinds, each once. */
function checkKinds(value: unknown): NotificationKind[] {
  if (!Array.isArray(value) || value.length > NOTIFICATION_KINDS.length)
    throw new Error("A list of notifications is required.");
  return [
    ...new Set(
      value.map((kind) =>
        check.oneOf(kind, NOTIFICATION_KINDS, "That is not a notification."),
      ),
    ),
  ];
}

/** 1, 4 or 8 hours, or null for until resumed. */
function checkMuteHours(value: unknown): NotificationMuteHours | null {
  if (value === null) return null;
  const hours = NOTIFICATION_MUTE_HOURS.find((option) => option === value);
  if (hours === undefined)
    throw new Error("A mute is 1, 4 or 8 hours, or until resumed.");
  return hours;
}

/** Per-project choices and the OS permission (FE-201). */
function registerProjectChannels(devUrl: string | undefined): void {
  handle(
    notificationChannels.projects,
    devUrl,
    (args): ProjectNotificationPrefsMap => {
      check.arity(args, 0);
      return readProjectPrefs();
    },
  );

  handle(
    notificationChannels.setProjectDisabled,
    devUrl,
    (args): ProjectNotificationPrefsMap => {
      const [slug, disabled] = check.arity(args, 2);
      return setProjectDisabled(check.slug(slug), checkKinds(disabled));
    },
  );

  handle(
    notificationChannels.mute,
    devUrl,
    (args): ProjectNotificationPrefsMap => {
      const [slug, hours] = check.arity(args, 2);
      return muteProject(check.slug(slug), checkMuteHours(hours));
    },
  );

  handle(
    notificationChannels.resume,
    devUrl,
    (args): ProjectNotificationPrefsMap => {
      const [slug] = check.arity(args, 1);
      return resumeProject(check.slug(slug));
    },
  );

  handle(
    notificationChannels.unmuteKind,
    devUrl,
    (args): ProjectNotificationPrefsMap => {
      const [slug, kind] = check.arity(args, 2);
      return unmuteKind(
        check.slug(slug),
        check.oneOf(kind, NOTIFICATION_KINDS, "That is not a notification."),
      );
    },
  );

  handle(
    notificationChannels.permission,
    devUrl,
    (args): NotificationPermission => {
      check.arity(args, 0);
      return notificationPermission();
    },
  );

  handle(
    notificationChannels.requestPermission,
    devUrl,
    (args): Promise<NotificationPermission> => {
      check.arity(args, 0);
      return requestNotificationPermission();
    },
  );

  handle(
    notificationChannels.openSystemSettings,
    devUrl,
    (args): Promise<boolean> => {
      check.arity(args, 0);
      return openNotificationSettings();
    },
  );
}
