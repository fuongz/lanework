// The details panel's tabs (FE-210): each labeled block of the card
// (Assistant, Repository, Activity, Team) is a tab in the panel's header,
// shown one at a time. A block registers its label while it draws, so a
// tab is there only while its block has something to show.
import {
  Activity01Icon,
  FolderGitTwoIcon,
  InboxIcon,
  TimeScheduleIcon,
  UserGroupIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react";
import { createContext, useCallback, useMemo, useState } from "react";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "#/components/ui/tooltip";
import { cn } from "#/lib/utils";

/** The tabs, in the order the header shows them. */
const TABS: readonly { label: string; icon: IconSvgElement }[] = [
  { label: "Assistant", icon: InboxIcon },
  { label: "Repository", icon: FolderGitTwoIcon },
  { label: "Activity", icon: Activity01Icon },
  { label: "Team", icon: UserGroupIcon },
  { label: "Routines", icon: TimeScheduleIcon },
];

export interface PanelTabs {
  /** The tab shown; null before any block registered. */
  active: string | null;
  /** A block with this label draws: its tab shows until the returned call. */
  register: (label: string) => () => void;
}

/**
 * The tabs of the card a block is in; null outside one (a session's
 * details), where a block draws under its own label instead.
 */
export const PanelTabsContext = createContext<PanelTabs | null>(null);

/** The tab each chat showed last, while the app runs. */
const chosenIn = new Map<string, string>();

/** The tabs of `chat`'s panel: which there are, which is shown. */
export function usePanelTabs(chat: string) {
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [chosen, setChosenState] = useState(() => chosenIn.get(chat) ?? null);
  const choose = useCallback(
    (label: string) => {
      chosenIn.set(chat, label);
      setChosenState(label);
    },
    [chat],
  );
  const register = useCallback((label: string) => {
    const bump = (by: number) =>
      setCounts((before) => ({
        ...before,
        [label]: (before[label] ?? 0) + by,
      }));
    bump(1);
    return () => bump(-1);
  }, []);
  const present = TABS.filter((tab) => (counts[tab.label] ?? 0) > 0);
  // The one chosen while it is there, else the first there is.
  const active =
    present.find((tab) => tab.label === chosen)?.label ??
    present[0]?.label ??
    null;
  const value = useMemo<PanelTabs>(
    () => ({ active, register }),
    [active, register],
  );
  return { present, active, choose, value };
}

/**
 * The header's tab bar: the shown tab with its icon and label, the others
 * by their icon alone, named in a tooltip. Only the width moves: the shown
 * tab's label opens as the last one's closes.
 */
export function PanelTabBar({
  tabs,
  className,
}: {
  tabs: ReturnType<typeof usePanelTabs>;
  className?: string;
}) {
  if (tabs.present.length === 0) return <div className={className} />;
  return (
    <div
      role="tablist"
      aria-label="Details"
      className={cn("flex min-w-0 items-center gap-0.5", className)}
    >
      {tabs.present.map((tab) => {
        const selected = tab.label === tabs.active;
        return (
          <Tooltip key={tab.label} disabled={selected}>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  aria-label={tab.label}
                  onClick={() => tabs.choose(tab.label)}
                  className={cn(
                    "focus-visible:ring-accent-brand flex h-6 shrink-0 items-center rounded-md px-[5px] text-[length:calc(12px*var(--lw-font-scale,1))] font-medium outline-none focus-visible:ring-2",
                    selected
                      ? "bg-foreground/[0.06] text-foreground"
                      : "text-muted-foreground hover:bg-foreground/[0.04] hover:text-foreground",
                  )}
                />
              }
            >
              <HugeiconsIcon
                icon={tab.icon}
                className="size-3.5 shrink-0"
                strokeWidth={1.7}
                aria-hidden="true"
              />
              {/* The label opens to its width (0fr → 1fr), nothing more. */}
              <span
                className={cn(
                  "grid transition-[grid-template-columns] duration-200 ease-out motion-reduce:transition-none",
                  selected ? "grid-cols-[1fr]" : "grid-cols-[0fr]",
                )}
              >
                <span className="overflow-hidden whitespace-nowrap">
                  <span className="ps-1">{tab.label}</span>
                </span>
              </span>
            </TooltipTrigger>
            <TooltipContent>{tab.label}</TooltipContent>
          </Tooltip>
        );
      })}
    </div>
  );
}
