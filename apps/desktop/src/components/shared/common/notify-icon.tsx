import {
  Alert02Icon,
  Cancel01Icon,
  InformationCircleIcon,
  Loading03Icon,
  Notification03Icon,
  Tick02Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { cn } from "#/lib/utils";
import type { NotificationTone } from "../../../../shared/notification-history";

/**
 * Each tone's glyph and colour, on the island's black surface (both themes)
 * and on a page.
 *
 * The weights are the other islands': 2.4 for the tick and the cross, which
 * read thin at 14px, and 2 for the rest.
 */
const GLYPHS = {
  success: {
    icon: Tick02Icon,
    island: "text-emerald-400",
    page: "text-emerald-600 dark:text-emerald-400",
    stroke: 2.4,
  },
  error: {
    icon: Cancel01Icon,
    island: "text-red-400",
    page: "text-red-600 dark:text-red-400",
    stroke: 2.4,
  },
  warning: {
    icon: Alert02Icon,
    island: "text-amber-400",
    page: "text-amber-600 dark:text-amber-400",
    stroke: 2,
  },
  info: {
    icon: InformationCircleIcon,
    island: "text-sky-400",
    page: "text-sky-600 dark:text-sky-400",
    stroke: 2,
  },
  neutral: {
    icon: Notification03Icon,
    island: "text-white/70",
    page: "text-muted-foreground",
    stroke: 2,
  },
} as const;

/**
 * A toast's status glyph; loading spins.
 *
 * Decorative: the title beside it, and the live region, say the status.
 *
 * @param surface `island` (the default) for the black island, `page` for
 *   the app's own background, such as the Inbox.
 */
export function NotifyIcon({
  type,
  surface = "island",
  className,
}: {
  type: NotificationTone;
  surface?: "island" | "page";
  className?: string;
}) {
  if (type === "loading")
    return (
      <HugeiconsIcon
        icon={Loading03Icon}
        className={cn(
          "size-3.5 shrink-0 animate-spin motion-reduce:animate-none",
          surface === "island" ? "text-white/80" : "text-muted-foreground",
          className,
        )}
        strokeWidth={2}
        aria-hidden="true"
      />
    );
  const glyph = GLYPHS[type];
  return (
    <HugeiconsIcon
      icon={glyph.icon}
      className={cn("size-3.5 shrink-0", glyph[surface], className)}
      strokeWidth={glyph.stroke}
      aria-hidden="true"
    />
  );
}
