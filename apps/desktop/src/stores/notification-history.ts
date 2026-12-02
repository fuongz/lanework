import { useEffect } from "react";
import { create } from "zustand";
import { ipcMessage } from "#/lib/ipc-error";
import { findDesktopSurface } from "#/server/desktop";
import {
  NOTIFICATION_HISTORY_MAX,
  type NotificationEntry,
  type NotificationRecordInput,
  type NotificationScope,
} from "../../shared/notification-history";

// The Inbox's history (FE-200), as the renderer sees it: main keeps every
// entry in the app database; this mirrors one project's unread count and,
// while the Inbox is open, its list. Toasts and island contents record
// through the helpers below.

/** The longest `dedupeKey` main takes (`ipc-args.ts` `id`). */
const KEY_MAX = 200;

interface NotificationHistoryState {
  /**
   * The project the fields describe, with the app-wide entries; null reads
   * every entry. Everything resets when it changes.
   */
  slug: string | null;
  /** Newest first; null until the first read since the Inbox opened. */
  entries: NotificationEntry[] | null;
  unread: number;
  error: string | null;
}

export const useNotificationHistory = create<NotificationHistoryState>(() => ({
  slug: null,
  entries: null,
  unread: 0,
  error: null,
}));

/**
 * Request tickets, as in `stores/pulls.ts`: two overlapping reads land in
 * whatever order main answers them, and the older one must not win.
 */
let ticket = 0;
/** Mounted watchers; the first subscribes to main's `changed`. */
let watchers = 0;
/** Mounted watchers that want the list, not only the count. */
let listers = 0;
let unsubscribe: (() => void) | null = null;

function scopeOf(slug: string | null): NotificationScope {
  return slug ? { projectSlug: slug } : {};
}

/** Read the count, and the list while the Inbox is open, again. */
export async function refreshNotificationHistory(): Promise<void> {
  const api = findDesktopSurface("notificationHistory");
  if (!api) return;
  const { slug } = useNotificationHistory.getState();
  const scope = scopeOf(slug);
  const mine = ++ticket;
  try {
    const [unread, entries] = await Promise.all([
      api.unreadCount(scope),
      listers > 0
        ? api.list({ ...scope, limit: NOTIFICATION_HISTORY_MAX })
        : Promise.resolve(null),
    ]);
    if (mine !== ticket) return;
    useNotificationHistory.setState({
      unread,
      error: null,
      ...(entries ? { entries } : {}),
    });
  } catch (error) {
    if (mine === ticket)
      useNotificationHistory.setState({
        error: ipcMessage(error, "Could not read the notifications."),
      });
  }
}

/**
 * Follow a project's history while the calling component is mounted.
 *
 * The rail and the Inbox page watch the same project (the one in the URL),
 * so one store serves both; with `list` the entries are read as well.
 */
export function useNotificationHistoryWatch(
  slug: string | null,
  { list = false }: { list?: boolean } = {},
): void {
  useEffect(() => {
    if (useNotificationHistory.getState().slug !== slug) {
      ticket++;
      useNotificationHistory.setState({
        slug,
        entries: null,
        unread: 0,
        error: null,
      });
    }
    watchers++;
    if (list) listers++;
    if (watchers === 1)
      unsubscribe =
        findDesktopSurface("notificationHistory")?.onChanged(
          () => void refreshNotificationHistory(),
        ) ?? null;
    void refreshNotificationHistory();
    return () => {
      watchers--;
      if (list) listers--;
      if (watchers === 0) {
        unsubscribe?.();
        unsubscribe = null;
      }
    };
  }, [slug, list]);
}

/** A key main accepts: non-blank and at most {@link KEY_MAX} characters. */
export function historyKey(key: string): string {
  return key.slice(0, KEY_MAX);
}

/**
 * The project the window shows now, from its path (`/w/<slug>/…`), or null
 * outside a project (Settings, the welcome screens).
 *
 * NOTE: Read from `location` rather than the router: a store may not import
 * the router, and a toast fires from anywhere, including outside React.
 */
export function currentProjectSlug(): string | null {
  const match = /^\/w\/([^/]+)/.exec(window.location.pathname);
  return match?.[1] ? decodeURIComponent(match[1]) : null;
}

/**
 * Add an entry to the history, or bump the unread one it repeats. Fire and
 * forget: a history that could not be written never stops a toast.
 */
export function recordNotification(input: NotificationRecordInput): void {
  if (!input.title.trim()) return;
  const api = findDesktopSurface("notificationHistory");
  if (!api) return;
  const { dedupeKey, ...rest } = input;
  void api
    .record(dedupeKey ? { ...rest, dedupeKey: historyKey(dedupeKey) } : rest)
    .catch(() => {});
}

export function markNotificationsRead(ids: string[]): void {
  if (ids.length === 0) return;
  void findDesktopSurface("notificationHistory")
    ?.markRead(ids)
    .catch(() => {});
}

/** Mark read every unread entry recorded with this key. */
export function markNotificationReadByKey(dedupeKey: string): void {
  if (!dedupeKey.trim()) return;
  void findDesktopSurface("notificationHistory")
    ?.markReadByKey(historyKey(dedupeKey))
    .catch(() => {});
}

/** Mark read what the watched project's Inbox shows. */
export async function markAllNotificationsRead(): Promise<void> {
  const api = findDesktopSurface("notificationHistory");
  if (!api) return;
  await api.markAllRead(scopeOf(useNotificationHistory.getState().slug));
}

/** Delete what the watched project's Inbox shows, read or not. */
export async function clearNotifications(): Promise<void> {
  const api = findDesktopSurface("notificationHistory");
  if (!api) return;
  await api.clear(scopeOf(useNotificationHistory.getState().slug));
}
