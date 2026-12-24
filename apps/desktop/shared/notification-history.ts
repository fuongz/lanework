// The Inbox's history (FE-200): notify() toasts, island contents and OS
// notifications, kept by main in the app database. An entry opens its target
// when clicked; the original buttons are not replayed.
// An agent waiting, finishing or stopped, a Lanework or harness update, an
// agent's Lanework sign-in and a quota forecast are told by the island, a
// toast or a banner alone.

/** Where an entry was shown first. */
export const NOTIFICATION_SOURCES = ["toast", "island", "os"] as const;
export type NotificationSource = (typeof NOTIFICATION_SOURCES)[number];

/** How an entry reads: the toast tones. */
export const NOTIFICATION_TONES = [
  "neutral",
  "success",
  "error",
  "warning",
  "info",
  "loading",
] as const;
export type NotificationTone = (typeof NOTIFICATION_TONES)[number];

/** The longest title main keeps; a longer one is cut. */
export const NOTIFICATION_TITLE_MAX = 300;
/** The longest description main keeps; a longer one is cut. */
export const NOTIFICATION_DESCRIPTION_MAX = 2000;
/** The most entries one `list` answers, and what main keeps at all. */
export const NOTIFICATION_HISTORY_MAX = 500;

export interface NotificationEntry {
  id: string;
  source: NotificationSource;
  /**
   * What it is about, free-form: a `NotificationKind` for an OS one, the
   * caller's own name for a toast or island content.
   */
  kind: string;
  tone: NotificationTone;
  title: string;
  description?: string;
  /** The project it belongs to; null for one about the whole app. */
  projectSlug: string | null;
  /** The router path a click opens; null when it opens nothing. */
  route: string | null;
  /** Epoch ms of the first time it was recorded. */
  createdAt: number;
  /** Epoch ms of the latest repeat. Lists sort by it, newest first. */
  updatedAt: number;
  /** How many times it was recorded while unread (1 for a new one). */
  count: number;
  read: boolean;
  /**
   * The caller's key for "the same thing again". A record with the key of an
   * unread entry bumps that entry instead of adding one.
   */
  dedupeKey?: string;
}

/** What a caller records; main fills in the rest. */
export type NotificationRecordInput = Omit<
  NotificationEntry,
  "id" | "createdAt" | "updatedAt" | "count" | "read"
>;

/**
 * Which entries an operation covers.
 *
 * - No `projectSlug`: every entry, every project and the app-wide ones.
 * - A `projectSlug`: that project's entries, and the app-wide ones unless
 *   `includeAppWide` is false. The Inbox of a project shows both.
 */
export interface NotificationScope {
  projectSlug?: string;
  /** Default true. Read only with a `projectSlug`. */
  includeAppWide?: boolean;
}

export interface NotificationListQuery extends NotificationScope {
  /** Default 100, at most {@link NOTIFICATION_HISTORY_MAX}. */
  limit?: number;
  /**
   * Only entries whose `updatedAt` is before this (epoch ms): pass the last
   * entry's `updatedAt` for the next page.
   */
  before?: number;
}

export const notificationHistoryChannels = {
  list: "notification-history:list",
  record: "notification-history:record",
  markRead: "notification-history:mark-read",
  markReadByKey: "notification-history:mark-read-by-key",
  markAllRead: "notification-history:mark-all-read",
  clear: "notification-history:clear",
  unreadCount: "notification-history:unread-count",
  /** Main → renderer: the history changed; read it again. No payload. */
  changed: "notification-history:changed",
} as const;

export interface DesktopNotificationHistoryApi {
  /** Newest first. */
  list: (query?: NotificationListQuery) => Promise<NotificationEntry[]>;
  /** Add an entry, or bump the unread one it repeats; answers the entry. */
  record: (input: NotificationRecordInput) => Promise<NotificationEntry>;
  markRead: (ids: string[]) => Promise<void>;
  /** Mark read every unread entry with this `dedupeKey`. */
  markReadByKey: (dedupeKey: string) => Promise<void>;
  markAllRead: (scope?: NotificationScope) => Promise<void>;
  /** Delete the entries in scope, read or not. */
  clear: (scope?: NotificationScope) => Promise<void>;
  unreadCount: (scope?: NotificationScope) => Promise<number>;
  /** Called after every write that changed something. */
  onChanged: (listener: () => void) => () => void;
}
