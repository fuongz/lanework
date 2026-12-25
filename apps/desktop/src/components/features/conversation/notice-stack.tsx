import type { ReactNode } from "react";
import { cn } from "#/lib/utils";

export type NoticeLevel = "danger" | "warning" | "info";

export interface NoticeItem {
  key: string;
  level: NoticeLevel;
  node: ReactNode;
}

const LEVEL_RANK: Record<NoticeLevel, number> = {
  danger: 0,
  warning: 1,
  info: 2,
};

const MAX_VISIBLE = 3;

const CARD_SURFACE =
  "border-border bg-[color-mix(in_oklab,var(--muted)_60%,var(--background))] px-2.5 py-1";

/**
 * Stacks composer ear notices by severity (`danger > warning > info`), keeping
 * the most severe notice in front and up to two narrower opaque cards peeking
 * above it like stacked toasts. Hover or keyboard focus spreads them upward
 * over the chat without shifting the composer; a single notice renders directly
 * with no wrapper or motion.
 */
export function NoticeStack({ notices }: { notices: NoticeItem[] }) {
  if (notices.length === 0) return null;
  if (notices.length === 1) return <>{notices[0].node}</>;

  const visible = [...notices]
    .sort((a, b) => LEVEL_RANK[a.level] - LEVEL_RANK[b.level])
    .slice(0, MAX_VISIBLE);

  return (
    <div className="group/stack relative">
      {visible.map((item, index) => {
        if (index === 0) {
          return (
            <div
              key={item.key}
              className={cn(
                "relative z-30 w-full rounded-t-lg border border-b-0",
                CARD_SURFACE,
              )}
            >
              {item.node}
            </div>
          );
        }
        return (
          <div
            key={item.key}
            className={cn(
              "absolute h-8 rounded-t-lg border border-b-0 after:absolute after:inset-x-0 after:-bottom-1.5 after:h-2 after:content-[''] motion-safe:transition-[left,right,bottom,border-radius] motion-safe:duration-200 motion-safe:ease-out",
              CARD_SURFACE,
              index === 1 &&
                "right-2 bottom-2 left-2 z-20 group-focus-within/stack:right-0 group-focus-within/stack:bottom-[calc(100%+4px)] group-focus-within/stack:left-0 group-focus-within/stack:rounded-lg group-focus-within/stack:border-b group-hover/stack:right-0 group-hover/stack:bottom-[calc(100%+4px)] group-hover/stack:left-0 group-hover/stack:rounded-lg group-hover/stack:border-b",
              index === 2 &&
                "right-4 bottom-4 left-4 z-10 group-focus-within/stack:right-0 group-focus-within/stack:bottom-[calc(200%+8px)] group-focus-within/stack:left-0 group-focus-within/stack:rounded-lg group-focus-within/stack:border-b group-hover/stack:right-0 group-hover/stack:bottom-[calc(200%+8px)] group-hover/stack:left-0 group-hover/stack:rounded-lg group-hover/stack:border-b",
            )}
          >
            <div className="opacity-0 group-focus-within/stack:opacity-100 group-hover/stack:opacity-100 motion-safe:transition-opacity motion-safe:duration-150">
              {item.node}
            </div>
          </div>
        );
      })}
    </div>
  );
}
