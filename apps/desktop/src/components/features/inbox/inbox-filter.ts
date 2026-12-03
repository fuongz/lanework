import {
  CheckmarkCircle02Icon,
  FolderLibraryIcon,
  Notification03Icon,
} from "@hugeicons/core-free-icons";
import type { MenuField } from "#/components/shared/common/filter-menu.utils";
import type { NotificationEntry } from "../../../../shared/notification-history";

// The notification center's Filter menu: what an entry is about, how it
// reads, and whether it is this project's or the whole app's. Read or not is
// its tabs' (Unread, All). Applied
// here, on the list main already sent; the Inbox holds at most a few hundred.

/** What an entry is about, from its `kind` and where it came from. */
export type InboxType =
  | "agents"
  | "pulls"
  | "runs"
  | "routines"
  | "updates"
  | "sign-in"
  | "other";

/**
 * The type of an entry. An OS notification's kind is a `NotificationKind`;
 * an island's is its content id; a toast's is only its tone, so "other".
 */
export function inboxType(entry: NotificationEntry): InboxType {
  switch (entry.kind) {
    case "sessions":
    case "input":
    case "awaiting":
      return "agents";
    case "pulls":
      return "pulls";
    case "runs":
      return "runs";
    case "routines":
      return "routines";
    case "update":
    case "harness":
      return "updates";
    case "claudeAuth":
    case "mcpAuth":
      return "sign-in";
    default:
      return "other";
  }
}

export type InboxFilterKey = "type" | "tone" | "status" | "scope";

/** Each field's value: a comma-separated list for a multiple one. */
export type InboxFilters = Partial<Record<InboxFilterKey, string>>;

export const INBOX_FILTERS: (MenuField & { key: InboxFilterKey })[] = [
  {
    key: "type",
    label: "Type",
    icon: Notification03Icon,
    multiple: true,
    options: [
      { value: "agents", label: "Agents" },
      { value: "pulls", label: "Pull requests" },
      { value: "runs", label: "Orchestration runs" },
      { value: "routines", label: "Routines" },
      { value: "updates", label: "Updates" },
      { value: "sign-in", label: "Sign-in" },
      { value: "other", label: "Other" },
    ],
  },
  {
    key: "tone",
    label: "Tone",
    icon: CheckmarkCircle02Icon,
    multiple: true,
    options: [
      { value: "error", label: "Errors" },
      { value: "warning", label: "Warnings" },
      { value: "success", label: "Successes" },
      { value: "info", label: "Info" },
    ],
  },
  {
    key: "scope",
    label: "Scope",
    icon: FolderLibraryIcon,
    options: [
      { value: "project", label: "This project" },
      { value: "app", label: "Whole app" },
    ],
  },
];

const listOf = (value: string | undefined) =>
  new Set((value ?? "").split(",").filter(Boolean));

/** How many fields are filtering. */
export function activeFilters(filters: InboxFilters): number {
  return Object.values(filters).filter(Boolean).length;
}

/**
 * Whether `entry` passes `filters`.
 *
 * @param unread Whether it reads as unread now: the Inbox marks what it shows
 *   read at once, and keeps the dot for the visit.
 */
export function passes(
  entry: NotificationEntry,
  filters: InboxFilters,
  unread: boolean,
): boolean {
  const types = listOf(filters.type);
  if (types.size && !types.has(inboxType(entry))) return false;
  const tones = listOf(filters.tone);
  // "Info" also takes a neutral or loading entry: neither is good or bad news.
  const tone =
    entry.tone === "loading" || entry.tone === "neutral" ? "info" : entry.tone;
  if (tones.size && !tones.has(tone)) return false;
  if (filters.status === "unread" && !unread) return false;
  if (filters.status === "read" && unread) return false;
  if (filters.scope === "project" && entry.projectSlug === null) return false;
  if (filters.scope === "app" && entry.projectSlug !== null) return false;
  return true;
}
