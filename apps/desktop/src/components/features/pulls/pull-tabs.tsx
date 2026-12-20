import {
  CheckListIcon,
  FileDiffIcon,
  GitCommitIcon,
  LeftToRightListBulletIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react";
import type { PullView } from "#/lib/pull-search";
import { cn } from "#/lib/utils";

const TABS: { value: PullView; label: string; icon: IconSvgElement }[] = [
  { value: "summary", label: "Overview", icon: LeftToRightListBulletIcon },
  { value: "commits", label: "Commits", icon: GitCommitIcon },
  { value: "checks", label: "Checks", icon: CheckListIcon },
  { value: "code", label: "Files changed", icon: FileDiffIcon },
];

/**
 * A pull request's tabs, as GitHub lays them out: Overview, Commits, Checks
 * and Files changed, each with its count, the open one underlined in the
 * accent the user picked in Appearance.
 *
 * A count is left out while it is unknown (null), never drawn as a guess.
 */
export function PullTabs({
  value,
  counts,
  onChange,
}: {
  value: PullView;
  counts: Partial<Record<PullView, number | null>>;
  onChange: (value: PullView) => void;
}) {
  return (
    <div
      role="tablist"
      aria-label="Pull request"
      className="border-sidebar-border flex h-10 shrink-0 items-stretch gap-1 overflow-x-auto border-b px-3 [scrollbar-width:none]"
    >
      {TABS.map((tab) => {
        const active = tab.value === value;
        const count = counts[tab.value];
        return (
          <button
            key={tab.value}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange(tab.value)}
            className={cn(
              "group/tab relative flex shrink-0 items-center gap-1.5 px-2.5 text-[length:calc(13px*var(--lw-font-scale,1))] whitespace-nowrap outline-none transition-colors",
              "focus-visible:outline-ring focus-visible:outline-2 focus-visible:-outline-offset-4 focus-visible:rounded-md",
              active
                ? "text-foreground font-medium"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            <HugeiconsIcon
              icon={tab.icon}
              className="size-4 shrink-0"
              strokeWidth={1.8}
              aria-hidden="true"
            />
            {tab.label}
            {count !== undefined && count !== null && (
              <span className="bg-foreground/[0.07] text-muted-foreground rounded-full px-1.5 text-[length:calc(11px*var(--lw-font-scale,1))] leading-[18px] font-medium tabular-nums">
                {count}
              </span>
            )}
            <span
              aria-hidden="true"
              className={cn(
                "absolute inset-x-1 -bottom-px h-0.5 rounded-full transition-colors",
                active ? "bg-accent-brand" : "bg-transparent",
              )}
            />
          </button>
        );
      })}
    </div>
  );
}
