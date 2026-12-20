import { ArrowRight01Icon, Download04Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import type { KeyboardEvent, ReactNode } from "react";
import {
  type ReportAgent,
  type ReportDay,
  shiftDay,
} from "#/../shared/reports";
import { AgentMark } from "#/components/shared/agents/agent-mark";
import { Button } from "#/components/ui/button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "#/components/ui/empty";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "#/components/ui/tooltip";
import { barTone, clamp } from "#/lib/agent-usage";
import { cn } from "#/lib/utils";
import {
  AGENT_NAMES,
  dayDate,
  formatDay,
  formatShortDay,
  UNKNOWN_MODEL,
} from "./reports-view.utils";

// The pieces the sections share: the card, the hint label, the export
// button, the meter and the table's cell styles.

/** A header cell. Numbers are right-aligned, as in their column. */
export const TH =
  "text-muted-foreground h-8 px-3 text-left text-[length:calc(11px*var(--lw-font-scale,1))] font-medium whitespace-nowrap first:pl-4 last:pr-4";
export const TH_NUM = `${TH} text-right`;
/** A body cell. */
export const TD =
  "h-9 px-3 text-[length:calc(13px*var(--lw-font-scale,1))] first:pl-4 last:pr-4";
export const TD_NUM = `${TD} text-right tabular-nums whitespace-nowrap`;

/**
 * One section of the page: its title (with a hint on hover when it needs
 * one) and figures on the left, the view switch and Export on the right,
 * and its content in a card under it.
 */
export function ReportSection({
  id,
  title,
  hint,
  summary,
  controls,
  children,
}: {
  id: string;
  title: string;
  /** What the section counts and how, opened from the title. */
  hint?: ReactNode;
  /** A few figures beside the title. */
  summary?: ReactNode;
  controls?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section aria-labelledby={id} className="flex min-w-0 flex-col gap-2.5">
      <div className="flex min-w-0 flex-wrap items-end justify-between gap-x-4 gap-y-2 px-1">
        <div className="flex min-w-0 flex-col gap-0.5">
          <h2
            id={id}
            className="text-[length:calc(13px*var(--lw-font-scale,1))] font-semibold"
          >
            {hint ? <HintLabel hint={hint}>{title}</HintLabel> : title}
          </h2>
          {summary && (
            <div className="text-muted-foreground flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5 text-xs tabular-nums">
              {summary}
            </div>
          )}
        </div>
        {controls && (
          <div className="flex shrink-0 items-center gap-2">{controls}</div>
        )}
      </div>
      <div className="bg-card shadow-card min-w-0 overflow-x-auto rounded-xl">
        {children}
      </div>
    </section>
  );
}

/**
 * Text with a dotted underline whose explanation opens on hover and focus:
 * where the page keeps what it used to say in paragraphs.
 */
export function HintLabel({
  hint,
  children,
  className,
}: {
  hint: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={<span />}
        tabIndex={0}
        className={cn(
          "w-fit cursor-default underline decoration-dotted decoration-from-font underline-offset-[3px] outline-none focus-visible:underline focus-visible:decoration-solid",
          className,
        )}
      >
        {children}
      </TooltipTrigger>
      <TooltipContent className="max-w-72">{hint}</TooltipContent>
    </Tooltip>
  );
}

/** What a model cell says for a turn the transcript never named. */
export const UNKNOWN_MODEL_HINT =
  "The transcript named no model. Its tokens still count in every total.";

/**
 * The keyboard cursor over a strip of day cells: the arrows move one day,
 * Home and End to its ends, and focus follows to the cell now read out.
 */
export function moveDayStrip(
  event: KeyboardEvent<HTMLSpanElement>,
  index: number,
  days: readonly ReportDay[],
  select: (index: number) => void,
): void {
  const next =
    event.key === "ArrowLeft"
      ? index - 1
      : event.key === "ArrowRight"
        ? index + 1
        : event.key === "Home"
          ? 0
          : event.key === "End"
            ? days.length - 1
            : null;
  if (next === null || next < 0 || next >= days.length) return;
  event.preventDefault();
  select(next);
  const strip = event.currentTarget.parentElement;
  (strip?.children[next] as HTMLElement | undefined)?.focus();
}

/** The per-agent group's first cell: its mark and name, as both money tables start a group. */
export function AgentRowHead({
  agent,
  expanded,
  onToggle,
}: {
  agent: ReportAgent;
  expanded?: boolean;
  onToggle?: () => void;
}) {
  const content = (
    <span className="flex items-center gap-2">
      {onToggle && (
        <HugeiconsIcon
          icon={ArrowRight01Icon}
          strokeWidth={2}
          aria-hidden="true"
          className={cn(
            "text-muted-foreground size-3.5 shrink-0 transition-transform",
            expanded && "rotate-90",
          )}
        />
      )}
      <AgentMark kind={agent} className="size-3.5 shrink-0" />
      {AGENT_NAMES[agent]}
    </span>
  );
  return (
    <th scope="rowgroup" className={cn(TD, "font-medium")}>
      {onToggle ? (
        <button
          type="button"
          onClick={(event) => {
            event.stopPropagation();
            onToggle();
          }}
          aria-expanded={expanded}
          className="hover:text-foreground flex w-full items-center text-left outline-none focus-visible:underline"
        >
          {content}
        </button>
      ) : (
        content
      )}
    </th>
  );
}

/** A model's cell under its agent: indented under the group, dashed name when unknown. */
export function ModelRowHead({ model }: { model: string | null }) {
  return (
    <th
      scope="row"
      className={cn(
        TD,
        "pl-10! font-normal",
        model === null && "text-muted-foreground italic",
      )}
    >
      {model ?? (
        <HintLabel hint={UNKNOWN_MODEL_HINT}>{UNKNOWN_MODEL}</HintLabel>
      )}
    </th>
  );
}

/** Saves `text` as a file through the browser's download, a save dialog in Electron. */
function downloadCsv(filename: string, text: string) {
  const url = URL.createObjectURL(
    new Blob([text], { type: "text/csv;charset=utf-8" }),
  );
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  // After the click has handed the URL to the download.
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

/** Export CSV: the table as it is on screen, built when clicked. */
export function ExportCsvButton({
  filename,
  build,
  disabled,
}: {
  filename: string;
  build: () => string;
  disabled?: boolean;
}) {
  return (
    <Button
      variant="outline"
      size="sm"
      disabled={disabled}
      onClick={() => downloadCsv(filename, build())}
    >
      <HugeiconsIcon
        icon={Download04Icon}
        strokeWidth={2}
        data-icon="inline-start"
      />
      Export CSV
    </Button>
  );
}

/**
 * The usage strip's meter (`UsageBar`): a hairline track and its fill.
 * `tone` "quota" colours it by how full, as the strip does; "plain" draws
 * a neutral share.
 */
export function Meter({
  percent,
  tone = "plain",
  className,
}: {
  percent: number;
  tone?: "quota" | "plain";
  className?: string;
}) {
  const used = clamp(percent);
  return (
    <span
      aria-hidden="true"
      className={cn(
        "bg-foreground/10 block h-1 overflow-hidden rounded-full",
        className,
      )}
    >
      <span
        className={cn(
          "block h-full rounded-full",
          tone === "quota" ? barTone(used) : "bg-foreground/55",
        )}
        style={{ width: `${used}%` }}
      />
    </span>
  );
}

const CALENDAR_WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

function calendarCellTone(ratio: number): string {
  if (ratio > 90) return "bg-tone-rose/[0.07] dark:bg-tone-rose/[0.12]";
  // The tone palette has no orange: the hotter band is a denser amber than
  // the one below it, not a raw Tailwind colour.
  if (ratio > 75) return "bg-tone-amber/[0.13] dark:bg-tone-amber/[0.2]";
  if (ratio > 50) return "bg-tone-amber/[0.07] dark:bg-tone-amber/[0.12]";
  return "";
}

export interface CalendarDayItem {
  day: ReportDay;
  value: number;
  primary: ReactNode;
  secondary?: ReactNode;
  tooltip?: ReactNode;
  /** What the cell says, as words: the focus and screen-reader label. */
  valueLabel: string;
}

/**
 * A 7-column Mon–Sun calendar grid for the "By day" view of Cost, Tokens and Code.
 * Pads leading/trailing days so every week aligns cleanly.
 */
export function DayCalendar({ items }: { items: readonly CalendarDayItem[] }) {
  const sorted = [...items].sort((a, b) => a.day.localeCompare(b.day));
  const first = sorted[0];
  const last = sorted[sorted.length - 1];
  if (!first || !last) return null;
  const max = Math.max(0, ...sorted.map((item) => item.value));
  const leading = (dayDate(first.day).getDay() + 6) % 7;
  const trailing = (7 - ((leading + sorted.length) % 7)) % 7;
  const leadingDays = Array.from({ length: leading }, (_, offset) =>
    shiftDay(first.day, offset - leading),
  );
  const trailingDays = Array.from({ length: trailing }, (_, offset) =>
    shiftDay(last.day, offset + 1),
  );

  return (
    <div className="border-t">
      <div className="text-muted-foreground grid grid-cols-7 gap-1.5 px-3 pt-3 pb-1.5 text-[length:calc(11px*var(--lw-font-scale,1))] font-medium">
        {CALENDAR_WEEKDAYS.map((label) => (
          <div key={label} className="px-1">
            {label}
          </div>
        ))}
      </div>
      <TooltipProvider delay={0}>
        <div className="grid grid-cols-7 gap-1.5 px-3 pb-3">
          {leadingDays.map((blankDay) => (
            <div
              key={blankDay}
              className="border-border/35 bg-foreground/[0.015] min-h-20 rounded-md border"
            />
          ))}
          {sorted.map((item, index) => {
            const date = dayDate(item.day);
            const dayNum = date.getDate();
            const dateLabel =
              index === 0 || dayNum === 1
                ? formatShortDay(item.day)
                : String(dayNum);
            const ratio = max > 0 ? clamp((item.value / max) * 100) : 0;
            const tone = calendarCellTone(ratio);
            const empty = item.value <= 0;
            const cell = (
              <div
                className={cn(
                  "border-border/65 bg-card relative flex min-h-20 flex-col justify-between overflow-hidden rounded-md border p-2.5",
                  item.tooltip && "hover:border-border transition-colors",
                  empty && "text-muted-foreground",
                )}
              >
                {tone && (
                  <span
                    aria-hidden="true"
                    className={cn("pointer-events-none absolute inset-0", tone)}
                  />
                )}
                <span className="text-muted-foreground relative text-[length:calc(11px*var(--lw-font-scale,1))] tabular-nums">
                  {dateLabel}
                </span>
                <div className="relative flex flex-col gap-0.5 tabular-nums">
                  <span
                    className={cn(
                      "text-[length:calc(13px*var(--lw-font-scale,1))] font-medium",
                      empty && "text-muted-foreground font-normal",
                    )}
                  >
                    {item.primary}
                  </span>
                  {item.secondary && (
                    <span className="text-muted-foreground truncate text-[length:calc(11px*var(--lw-font-scale,1))]">
                      {item.secondary}
                    </span>
                  )}
                </div>
              </div>
            );
            if (!item.tooltip) {
              return <div key={item.day}>{cell}</div>;
            }
            return (
              <Tooltip key={item.day}>
                {/* A reachable cell: the day's figures live in this tooltip,
                    so the keyboard gets a stop here and the tooltip opens on
                    focus as it does on hover. */}
                <TooltipTrigger
                  render={<div />}
                  tabIndex={0}
                  aria-label={`${formatDay(item.day)}: ${item.valueLabel}`}
                  className="cursor-default rounded-md outline-none focus-visible:ring-ring/50 focus-visible:ring-2"
                >
                  {cell}
                </TooltipTrigger>
                <TooltipContent>{item.tooltip}</TooltipContent>
              </Tooltip>
            );
          })}
          {trailingDays.map((blankDay) => (
            <div
              key={blankDay}
              className="border-border/35 bg-foreground/[0.015] min-h-20 rounded-md border"
            />
          ))}
        </div>
      </TooltipProvider>
    </div>
  );
}

/** A section with nothing in the window, while the others have rows. */
export function SectionEmpty({
  title,
  description,
}: {
  title: string;
  description?: ReactNode;
}) {
  return (
    <Empty className="gap-2 py-8">
      <EmptyHeader>
        <EmptyTitle className="text-[length:calc(13px*var(--lw-font-scale,1))]">
          {title}
        </EmptyTitle>
        {description && <EmptyDescription>{description}</EmptyDescription>}
      </EmptyHeader>
    </Empty>
  );
}
