import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react";
import type { ReactNode } from "react";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "#/components/ui/tooltip";
import { cn } from "#/lib/utils";

/**
 * One fact in a header's second row, a sub-agent's or a conversation's.
 *
 * Its icon says what it is. A plain record, so a caller appends whatever
 * facts it has to the list.
 */
export interface Fact {
  key: string;
  /** What it is, for a screen reader and the tooltip. */
  label: string;
  icon?: IconSvgElement;
  /** A mark of its own in the icon's place: the working dot. */
  mark?: ReactNode;
  text: string;
  /** The tooltip, when it says more than the label (the model's own id). */
  title?: string;
  className?: string;
}

/**
 * The header's second row: each fact by its own icon, no separators.
 *
 * NOTE: Above the scroller, not sticky inside it, as on the issue page. A
 * sticky row is laid out in the scroller's content box, which stops at the
 * scrollbar gutter, so its `border-b` ends short of the pane's edge. A
 * `<dl>`, so each fact is read with what it is.
 */
export function Facts({
  facts,
  inline = false,
  className,
  "data-testid": testId,
}: {
  facts: Fact[];
  /**
   * Draw inside a header's own row rather than a row of its own.
   *
   * No rule under it and no wrapping: what does not fit is cut, and the
   * tooltips keep it all.
   */
  inline?: boolean;
  /** Its side padding, lined up with the header above it. */
  className?: string;
  "data-testid"?: string;
}) {
  return (
    <dl
      data-testid={testId}
      className={cn(
        "text-muted-foreground flex items-center text-xs",
        inline
          ? "min-w-0 gap-x-3 overflow-hidden"
          : "border-sidebar-border shrink-0 flex-wrap gap-x-4 gap-y-1 border-b px-6 py-2",
        className,
      )}
    >
      {facts.map((fact) => (
        <Tooltip key={fact.key}>
          <TooltipTrigger
            render={<div />}
            className={cn(
              "flex min-w-0 cursor-default items-center gap-1.5",
              fact.className,
            )}
          >
            <dt className="sr-only">{fact.label}</dt>
            {fact.icon ? (
              <HugeiconsIcon
                icon={fact.icon}
                className="size-3.5 shrink-0"
                strokeWidth={1.8}
                aria-hidden="true"
              />
            ) : (
              fact.mark
            )}
            <dd className="truncate">{fact.text}</dd>
          </TooltipTrigger>
          <TooltipContent>{fact.title ?? fact.label}</TooltipContent>
        </Tooltip>
      ))}
    </dl>
  );
}

/**
 * Facts one under the other, in a popover.
 *
 * Each by its icon and its name, its value at the end of the row.
 */
export function FactList({
  facts,
  "data-testid": testId,
}: {
  facts: Fact[];
  "data-testid"?: string;
}) {
  return (
    <dl
      data-testid={testId}
      className="flex flex-col text-[length:calc(13px*var(--lw-font-scale,1))]"
    >
      {facts.map((fact) => (
        <Tooltip key={fact.key}>
          <TooltipTrigger
            render={<div />}
            className="flex h-7 min-w-0 cursor-default items-center gap-2 px-1.5"
          >
            <span className="text-muted-foreground grid size-3.5 shrink-0 place-items-center">
              {fact.icon ? (
                <HugeiconsIcon
                  icon={fact.icon}
                  className="size-3.5"
                  strokeWidth={1.8}
                  aria-hidden="true"
                />
              ) : (
                fact.mark
              )}
            </span>
            <dt className="text-muted-foreground shrink-0">{fact.label}</dt>
            <dd
              className={cn(
                "ms-auto min-w-0 truncate tabular-nums",
                fact.className,
              )}
            >
              {fact.text}
            </dd>
          </TooltipTrigger>
          <TooltipContent>{fact.title ?? fact.label}</TooltipContent>
        </Tooltip>
      ))}
    </dl>
  );
}

/**
 * How full the context is, as a ring filling clockwise from the top.
 *
 * An empty ring when its window is not known.
 */
export function ContextRing({
  share,
  className,
}: {
  /** 0–1, or null when the window is not known. */
  share: number | null;
  className?: string;
}) {
  const r = 5.5;
  const length = 2 * Math.PI * r;
  const filled = share === null ? 0 : Math.min(Math.max(share, 0), 1);
  return (
    <svg
      viewBox="0 0 14 14"
      aria-hidden="true"
      className={cn("size-3.5 shrink-0 -rotate-90", className)}
    >
      <circle
        cx="7"
        cy="7"
        r={r}
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        className="opacity-25"
      />
      {filled > 0 && (
        <circle
          cx="7"
          cy="7"
          r={r}
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeDasharray={`${filled * length} ${length}`}
        />
      )}
    </svg>
  );
}
