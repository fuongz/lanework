// OS notifications. Every one goes through `notify`, which checks Settings →
// Notifications, skips what a focused window already shows (FE-70/D2a), and
// on a click brings the window back at the notification's target (FE-70/D5).
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { app, BrowserWindow, Notification } from "electron";
import {
  checkNotificationSettings,
  isNotificationDelivery,
  isNotificationKind,
  type NotificationKind,
  type NotificationSettings,
  type NotificationTarget,
  notificationChannels,
} from "../../../shared/notifications";
import { APP_DISPLAY_NAME } from "../channel";
import { handle } from "../ipc";
import { recordNotification } from "./history";
import { seenAt, unseenPullCounts } from "./unseen-pulls";

const settingsFile = () => join(app.getPath("userData"), "notifications.json");

let cache: NotificationSettings | null = null;
let writing: Promise<void> = Promise.resolve();

async function readSettings(): Promise<NotificationSettings> {
  if (cache) return cache;
  try {
    cache = checkNotificationSettings(
      JSON.parse(await readFile(settingsFile(), "utf8")),
    );
  } catch {
    cache = checkNotificationSettings(null);
  }
  return cache;
}

function persist(value: NotificationSettings): Promise<void> {
  const file = settingsFile();
  writing = writing
    .then(async () => {
      await mkdir(dirname(file), { recursive: true });
      const temp = `${file}.${process.pid}.tmp`;
      await writeFile(temp, JSON.stringify(value));
      await rename(temp, file);
    })
    .catch(() => {
      // A failed write is dropped: the copy in memory still answers this run.
    });
  return writing;
}

/** Whether `kind` is switched on. Read before doing any work for one. */
export async function notificationsOn(
  kind: NotificationKind,
): Promise<boolean> {
  return (await readSettings())[kind] === "push";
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
    ? `/w/${slug}/issues/pulls/${target.number}`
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
}

/**
 * Show a notification, unless its kind is off or a focused window already
 * shows what it is about. Any kind that is on is recorded in the Inbox's
 * history, shown or not.
 */
export async function notify(options: NotifyOptions): Promise<void> {
  if (!(await notificationsOn(options.kind))) return;
  const route = targetPath(options.target);
  // NOTE: Recorded before the support and focus checks (FE-200): the Inbox
  // keeps what a focused window skipped, and what an OS without
  // notifications could not show.
  remember(options, route);
  if (!Notification.isSupported()) return;
  const shown = [route, ...(options.onScreen ?? [])];
  if (
    BrowserWindow.getFocusedWindow() &&
    location !== null &&
    shown.includes(location)
  )
    return;
  deliver(options.title, options.body, options.target);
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
): boolean {
  try {
    const notification = new Notification({
      title,
      body,
      // One sound, owned by the OS (and subject to its notification settings).
      silent: false,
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
    notification.once("failed", (_event, error) => {
      release();
      // macOS refuses an app without a valid signature, or one the user has
      // switched off, here, never at `show()`.
      console.error("Notification failed:", error);
    });
    notification.once("click", () => {
      release();
      if (target) openTarget(target);
    });
    notification.show();
    return true;
  } catch {
    // An unsupported or denied native notification must not break its caller.
    return false;
  }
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
      const next = { ...(await readSettings()), [kind]: delivery };
      cache = next;
      await persist(next);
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

  handle(
    notificationChannels.unseenPulls,
    devUrl,
    (args): Promise<Record<string, number>> => {
      if (args.length) throw new Error("This operation takes no arguments");
      return unseenPullCounts();
    },
  );
}
