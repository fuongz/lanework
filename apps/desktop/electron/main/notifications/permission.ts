// Whether the OS lets Lanework show banners (FE-201/D5).
//
// Electron 44 has no call that asks for, or reads, notification permission:
// macOS asks the person the first time a notification is shown, and reports a
// refusal through the notification's `failed` event, never at `show()`. So
// the state here is what the last banner taught: shown is `granted`, refused
// is `denied`. Asking is showing one and waiting for either.
import { Notification, shell } from "electron";
import type { NotificationPermission } from "../../../shared/notifications";
import { APP_DISPLAY_NAME } from "../channel";

/** How long the ask waits for the OS, which may be showing its prompt. */
const ASK_TIMEOUT_MS = 60_000;

/**
 * The OS's notification settings, per platform. Constants only: nothing a
 * renderer sends is ever opened.
 */
const SYSTEM_SETTINGS: Partial<Record<NodeJS.Platform, string>> = {
  darwin:
    "x-apple.systempreferences:com.apple.Notifications-Settings.extension",
  win32: "ms-settings:notifications",
};

let seen: "granted" | "denied" | "unknown" = "unknown";

/** Whether banners can show, as last seen. */
export function notificationPermission(): NotificationPermission {
  return Notification.isSupported() ? seen : "unsupported";
}

/** What one banner taught: it showed, or the OS refused it. */
export function notePermission(shown: boolean): void {
  seen = shown ? "granted" : "denied";
}

/** The ask in flight, which a second ask shares. */
let asking: Promise<NotificationPermission> | null = null;

/**
 * Ask the OS to let Lanework show banners, by showing one that says they are
 * on. Known `granted` answers at once, with no banner; two asks at once share
 * one banner.
 */
export function requestNotificationPermission(): Promise<NotificationPermission> {
  if (!Notification.isSupported()) return Promise.resolve("unsupported");
  if (seen === "granted") return Promise.resolve("granted");
  asking ??= ask().finally(() => {
    asking = null;
  });
  return asking;
}

/** Show the banner that asks, and answer with what the OS did with it. */
function ask(): Promise<NotificationPermission> {
  return new Promise<NotificationPermission>((resolve) => {
    // Held until answered: a collected notification loses its listeners.
    let notification: Notification | null = null;
    const done = (answer: NotificationPermission) => {
      clearTimeout(timer);
      notification = null;
      resolve(answer);
    };
    // No answer in time leaves it unknown: not a refusal, so the caller
    // goes ahead.
    const timer = setTimeout(() => done("unknown"), ASK_TIMEOUT_MS);
    try {
      notification = new Notification({
        title: APP_DISPLAY_NAME,
        body: "Notifications are on. Lanework will tell you here.",
        silent: true,
      });
      notification.once("show", () => {
        notePermission(true);
        done("granted");
      });
      notification.once("failed", (_event, error) => {
        console.error("Notification permission refused:", error);
        notePermission(false);
        done("denied");
      });
      notification.show();
    } catch {
      notePermission(false);
      done("denied");
    }
  });
}

/**
 * Open the OS's notification settings.
 *
 * @returns False where there are none to open, or opening failed.
 */
export async function openNotificationSettings(): Promise<boolean> {
  const url = SYSTEM_SETTINGS[process.platform];
  if (!url) return false;
  try {
    await shell.openExternal(url);
    return true;
  } catch (error) {
    console.error("Unable to open the notification settings:", error);
    return false;
  }
}
