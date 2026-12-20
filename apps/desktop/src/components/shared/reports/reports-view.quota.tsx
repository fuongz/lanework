import { ArrowLeft01Icon, ArrowRight01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { type KeyboardEvent, useState } from "react";
import {
  type QuotaDayRow,
  type ReportDay,
  reportDay,
  shiftDay,
} from "#/../shared/reports";
import { AgentMark } from "#/components/shared/agents/agent-mark";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "#/components/ui/tooltip";
import { useUsageHistory } from "#/hooks/use-usage-history";
import { barTone, clamp, usageTone } from "#/lib/agent-usage";
import { cn } from "#/lib/utils";
import { useInstances, useInstancesWatch } from "#/stores/instances";
import {
  ANTIGRAVITY_QUOTA_GROUP_LABELS,
  historyKey,
  type UsageHistory,
  WINDOW_MINUTES,
} from "../../../../shared/usage-forecast";
import { QuotaOutlook } from "./reports-view.forecast";
import {
  ExportCsvButton,
  HintLabel,
  Meter,
  moveDayStrip,
  ReportSection,
  SectionEmpty,
  TD,
  TD_NUM,
  TH,
  TH_NUM,
} from "./reports-view.parts";
import {
  AGENT_NAMES,
  averageWeeklyUsed,
  formatDay,
  formatShortDay,
  type QuotaSeries,
  quotaGroupOfInstance,
  quotaSeries,
  toCsv,
  WEEKLY_LOOKBACK_DAYS,
  type WeeklyUsed,
  WINDOW_NAMES,
  weeklyUsedByDay,
} from "./reports-view.utils";

/** What an instance is called: "Claude Code", "Claude Code - Work". */
function useInstanceName() {
  useInstancesWatch();
  const list = useInstances((state) => state.list);
  return (series: Pick<QuotaSeries, "agent" | "instance">) => {
    if (series.agent === "antigravity") {
      // Its rows name the model group where an account's id would go.
      const group = quotaGroupOfInstance(series.instance);
      if (group)
        return `${AGENT_NAMES.antigravity} ${ANTIGRAVITY_QUOTA_GROUP_LABELS[group]}`;
    }
    if (series.instance === null || series.instance === series.agent)
      return AGENT_NAMES[series.agent];
    return (
      list?.instances.find((entry) => entry.id === series.instance)
        ?.displayName ?? `${AGENT_NAMES[series.agent]} (${series.instance})`
    );
  };
}

/** "Used that day", as the day's tooltip says it. */
function UsedLine({
  day,
  used,
}: {
  day: ReportDay;
  used: WeeklyUsed | undefined;
}) {
  if (!used) return null;
  if (used.kind === "unknown")
    return (
      <span className="flex flex-col">
        <span>Used that day —</span>
        <span className="opacity-70">No reading the day before</span>
      </span>
    );
  return (
    <span className="flex flex-col">
      <span>Used that day {Math.round(used.used)}%</span>
      {used.kind === "reset" ? (
        <span className="opacity-70">
          {used.why === "reset-time"
            ? "The week reset, so this counts from 0"
            : "Lower than the last reading, so the week reset"}
        </span>
      ) : (
        used.previousDay !== shiftDay(day, -1) && (
          <span className="opacity-70">
            Counted from {formatDay(used.previousDay)}, the last reading
          </span>
        )
      )}
    </span>
  );
}

/**
 * One day's column: as tall as its peak, coloured as the strip colours it.
 * Its tooltip opens on hover and on focus; a weekly row's says how much of
 * the week's quota that day used.
 */
function DayBar({
  day,
  row,
  used,
  window,
  focusable,
  onKeyDown,
}: {
  day: ReportDay;
  row: QuotaDayRow | undefined;
  /** Weekly rows only. */
  used: WeeklyUsed | undefined;
  window: QuotaSeries["window"];
  /** The one cell of its row in the tab order (a roving tab stop). */
  focusable: boolean;
  onKeyDown: (event: KeyboardEvent<HTMLSpanElement>) => void;
}) {
  const peak = row ? clamp(row.peakPercent) : 0;
  const percentValue = row
    ? window === "weekly"
      ? used && used.kind !== "unknown"
        ? Math.round(used.used)
        : null
      : Math.round(peak)
    : null;
  const percentLabel = percentValue === null ? null : `${percentValue}%`;
  return (
    <Tooltip>
      <TooltipTrigger
        render={<span />}
        tabIndex={focusable ? 0 : -1}
        data-day={day}
        aria-label={
          row
            ? `${formatDay(day)}: peak ${Math.round(peak)}%, ended at ${Math.round(row.endPercent)}%${
                used
                  ? used.kind === "unknown"
                    ? ", used that day unknown, no reading the day before"
                    : `, used that day ${Math.round(used.used)}%`
                  : ""
              }`
            : `${formatDay(day)}: no readings`
        }
        onKeyDown={onKeyDown}
        className="focus-visible:ring-ring/50 flex h-6 min-w-[3px] flex-1 cursor-default items-end rounded-[2px] outline-none focus-visible:ring-2"
      >
        {/* A day with no reading is fainter than a reading's track, so
            "not recorded" never reads as a low day. */}
        <span
          className={cn(
            "relative block h-full w-full overflow-hidden rounded-[2px]",
            row ? "bg-foreground/10" : "bg-foreground/[0.04]",
          )}
        >
          {row && (
            <span
              className={cn("absolute inset-x-0 bottom-0 block", barTone(peak))}
              style={{ height: `${Math.max(peak, 4)}%` }}
            />
          )}
          {percentLabel && (
            <span className="pointer-events-none absolute inset-0 flex items-center justify-center">
              <span className="bg-background/75 text-foreground rounded-[2px] px-1 text-[length:calc(10px*var(--lw-font-scale,1))] leading-tight font-medium tabular-nums">
                {percentLabel}
              </span>
            </span>
          )}
        </span>
      </TooltipTrigger>
      <TooltipContent>
        {row ? (
          <span className="flex flex-col gap-0.5 tabular-nums">
            <span className="font-medium">{formatDay(day)}</span>
            <span>
              Peak {Math.round(peak)}%, ended at {Math.round(row.endPercent)}%
            </span>
            <UsedLine day={day} used={used} />
            <span className="opacity-70">
              {row.samples} {row.samples === 1 ? "reading" : "readings"}
            </span>
          </span>
        ) : (
          <span>{formatDay(day)}: no readings</span>
        )}
      </TooltipContent>
    </Tooltip>
  );
}

/**
 * A row's day columns, one tab stop for the row: the arrow keys, Home and
 * End move between the days, and the focused day shows its tooltip.
 */
function DayStrip({
  days,
  entry,
  used,
}: {
  days: ReportDay[];
  entry: QuotaSeries;
  used: Map<ReportDay, WeeklyUsed> | null;
}) {
  const [active, setActive] = useState(days.length - 1);
  const current = Math.min(active, days.length - 1);
  const move = (event: KeyboardEvent<HTMLSpanElement>, index: number) =>
    moveDayStrip(event, index, days, setActive);
  return (
    <TooltipProvider delay={0}>
      <span className="flex items-end gap-[2px]">
        {days.map((day, index) => (
          <DayBar
            key={day}
            day={day}
            row={entry.days.get(day)}
            used={used?.get(day)}
            window={entry.window}
            focusable={index === current}
            onKeyDown={(event) => move(event, index)}
          />
        ))}
      </span>
    </TooltipProvider>
  );
}

/**
 * The local days a known weekly reset fell on: the current window's start,
 * from the usage readings, once it has passed.
 */
function knownResetDays(
  history: UsageHistory | null,
  entry: Pick<QuotaSeries, "agent" | "instance">,
  now: number,
): Set<ReportDay> {
  const group =
    entry.agent === "antigravity" ? quotaGroupOfInstance(entry.instance) : null;
  const latest =
    history?.[
      group
        ? historyKey(entry.agent, "weekly", null, group)
        : historyKey(entry.agent, "weekly", entry.instance)
    ]?.at(-1);
  if (!latest || latest.resetsAt === null) return new Set();
  const start = latest.resetsAt - WINDOW_MINUTES.weekly * 60_000;
  return start <= now ? new Set([reportDay(start)]) : new Set();
}

const STRIP_PAGE_DAYS = 7;

/**
 * One page button beside the strip's day labels: it shifts the visible week
 * back or forward, and dims when no week is left that way.
 */
function StripPageButton({
  direction,
  onClick,
  disabled,
}: {
  direction: "previous" | "next";
  onClick: () => void;
  disabled: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={`${direction === "previous" ? "Previous" : "Next"} ${STRIP_PAGE_DAYS} days`}
      className="text-muted-foreground hover:text-foreground hover:bg-muted inline-flex size-4 items-center justify-center rounded disabled:pointer-events-none disabled:opacity-30"
    >
      <HugeiconsIcon
        icon={direction === "previous" ? ArrowLeft01Icon : ArrowRight01Icon}
        className="size-3"
        strokeWidth={2}
      />
    </button>
  );
}

/**
 * Quota (PD-13/D13): where each window stands now and when it may run out
 * ({@link QuotaOutlook}), then each instance's 5-hour and weekly windows
 * over the days: a column a day as high as that day's peak, the window's
 * highest and average peak and the days it ran out. A weekly row also says
 * how much of the week each day used ({@link weeklyUsedByDay}) and its
 * average per day. Recorded from install on, never backfilled.
 */
export function QuotaSection({
  rows,
  lookback,
  days,
  quotaSince,
  fileStem,
}: {
  /** The window's rows. */
  rows: QuotaDayRow[];
  /**
   * The rows of the {@link WEEKLY_LOOKBACK_DAYS} before the window, read only
   * so its first day has a previous one to subtract.
   */
  lookback: QuotaDayRow[];
  days: ReportDay[];
  /** The first day with a reading, or null before any. */
  quotaSince: ReportDay | null;
  fileStem: string;
}) {
  const nameOf = useInstanceName();
  // One read of the usage history for the whole section: the outlook's
  // pace and the weekly windows' known reset.
  const { history, now } = useUsageHistory(true);
  const series = quotaSeries(rows);
  const keyOf = (entry: Pick<QuotaSeries, "agent" | "instance" | "window">) =>
    `${entry.agent}-${entry.instance ?? ""}-${entry.window}`;
  const usedBySeries = new Map(
    series
      .filter((entry) => entry.window === "weekly")
      .map((entry) => [
        keyOf(entry),
        weeklyUsedByDay(
          [...lookback, ...rows].filter(
            (row) =>
              row.window === "weekly" &&
              row.agent === entry.agent &&
              (row.instance ?? null) === (entry.instance ?? null),
          ),
          knownResetDays(history, entry, now),
        ),
      ]),
  );
  const usedOf = (entry: QuotaSeries) => usedBySeries.get(keyOf(entry)) ?? null;
  const averageOf = (entry: QuotaSeries) => {
    const used = usedOf(entry);
    return used ? averageWeeklyUsed(used, days) : null;
  };
  const usedCell = (used: WeeklyUsed | undefined) =>
    used && used.kind !== "unknown" ? Math.round(used.used) : null;
  const [stripEndOffset, setStripEndOffset] = useState(0);
  const maxOffset = Math.max(0, days.length - STRIP_PAGE_DAYS);
  const clampedOffset = Math.min(stripEndOffset, maxOffset);
  const visibleEnd = days.length - clampedOffset;
  const visibleStart = Math.max(0, visibleEnd - STRIP_PAGE_DAYS);
  const visibleDays =
    days.length > STRIP_PAGE_DAYS ? days.slice(visibleStart, visibleEnd) : days;
  const canPrev = visibleStart > 0;
  const canNext = clampedOffset > 0;
  const first = visibleDays[0];
  const last = visibleDays[visibleDays.length - 1];
  const firstDay = days[0];
  const lastDay = days.at(-1);
  // The strip pages a week at a time while the figure columns count every
  // day of the range; their headers say so.
  const wholeRange =
    firstDay && lastDay
      ? `For the whole range (${formatDay(firstDay)} to ${formatDay(lastDay)}), not just the days the strip shows.`
      : "For the whole range, not just the days the strip shows.";

  const csv = () =>
    toCsv(
      [
        "Harness",
        "Instance",
        "Window",
        ...days.map((day) => `Peak ${day}`),
        ...days.map((day) => `Used ${day}`),
        "Highest peak",
        "Average peak",
        "Average used per day",
        "Days at 100%",
      ],
      series.map((entry) => {
        const used = usedOf(entry);
        const average = averageOf(entry);
        return [
          AGENT_NAMES[entry.agent],
          nameOf(entry),
          WINDOW_NAMES[entry.window],
          ...days.map((day) => entry.days.get(day)?.peakPercent ?? null),
          // Weekly only; a day with no reading the day before stays empty.
          ...days.map((day) => usedCell(used?.get(day))),
          Math.round(entry.peak),
          Math.round(entry.average),
          average === null ? null : Math.round(average * 10) / 10,
          entry.spentDays,
        ];
      }),
    );

  return (
    <div className="flex min-w-0 flex-col gap-6">
      <QuotaOutlook history={history} now={now} />
      <ReportSection
        id="reports-quota"
        title="Quota history"
        hint={`Account-wide, so other apps on the same account count too. ${
          quotaSince
            ? `Recorded from ${formatDay(quotaSince)} on`
            : "Recorded as Lanework reads usage"
        }; earlier days cannot be filled in.`}
        controls={
          series.length > 0 && (
            <ExportCsvButton filename={`quota-${fileStem}.csv`} build={csv} />
          )
        }
      >
        {series.length === 0 ? (
          <SectionEmpty
            title="No daily quota history in these days"
            description={
              quotaSince
                ? `Recorded from ${formatDay(quotaSince)} on`
                : undefined
            }
          />
        ) : (
          <table className="w-full min-w-[640px] text-left">
            <thead className="border-b">
              <tr>
                <th scope="col" className={TH}>
                  Instance
                </th>
                <th scope="col" className={cn(TH, "w-[42%] min-w-[220px]")}>
                  {first && last && (
                    <span className="flex items-center justify-between gap-2 font-normal tabular-nums">
                      <span className="flex items-center gap-1">
                        {days.length > STRIP_PAGE_DAYS && (
                          <StripPageButton
                            direction="previous"
                            onClick={() =>
                              setStripEndOffset(
                                Math.min(
                                  maxOffset,
                                  clampedOffset + STRIP_PAGE_DAYS,
                                ),
                              )
                            }
                            disabled={!canPrev}
                          />
                        )}
                        <span>{formatShortDay(first)}</span>
                      </span>
                      <span className="flex items-center gap-1">
                        <span>{formatShortDay(last)}</span>
                        {days.length > STRIP_PAGE_DAYS && (
                          <StripPageButton
                            direction="next"
                            onClick={() =>
                              setStripEndOffset(
                                Math.max(0, clampedOffset - STRIP_PAGE_DAYS),
                              )
                            }
                            disabled={!canNext}
                          />
                        )}
                      </span>
                    </span>
                  )}
                  <span className="sr-only">Peak each day</span>
                </th>
                <th scope="col" className={TH_NUM}>
                  <HintLabel hint={wholeRange}>Highest peak</HintLabel>
                </th>
                <th scope="col" className={TH_NUM}>
                  <HintLabel hint={wholeRange}>Avg peak</HintLabel>
                </th>
                <th scope="col" className={TH_NUM}>
                  <Tooltip>
                    <TooltipTrigger
                      render={<span />}
                      tabIndex={0}
                      className="cursor-default underline decoration-dotted underline-offset-2 outline-none focus-visible:underline"
                    >
                      Avg per day
                    </TooltipTrigger>
                    <TooltipContent className="max-w-72">
                      Weekly windows only: the share of the week's quota a day
                      used, averaged over the days whose use is known. For the
                      whole range, not just the days the strip shows.
                    </TooltipContent>
                  </Tooltip>
                </th>
                <th scope="col" className={TH_NUM}>
                  <HintLabel hint={wholeRange}>At 100%</HintLabel>
                </th>
              </tr>
            </thead>
            <tbody className="divide-border divide-y">
              {series.map((entry) => (
                <tr key={keyOf(entry)}>
                  <th scope="row" className={cn(TD, "font-normal")}>
                    <span className="flex min-w-0 items-center gap-2">
                      <AgentMark
                        kind={entry.agent}
                        className="size-3.5 shrink-0"
                      />
                      <span className="min-w-0 truncate">{nameOf(entry)}</span>
                      <span className="bg-muted text-muted-foreground shrink-0 rounded-md px-1.5 text-[length:calc(11px*var(--lw-font-scale,1))] leading-4">
                        {WINDOW_NAMES[entry.window]}
                      </span>
                    </span>
                  </th>
                  <td className={cn(TD, "py-1.5")}>
                    <DayStrip
                      days={visibleDays}
                      entry={entry}
                      used={usedOf(entry)}
                    />
                  </td>
                  <td className={TD_NUM}>
                    <span className="flex items-center justify-end gap-2">
                      <Meter
                        percent={entry.peak}
                        tone="quota"
                        className="w-12"
                      />
                      <span
                        className={cn(
                          "w-9 font-medium",
                          usageTone(clamp(entry.peak)).text,
                        )}
                      >
                        {Math.round(clamp(entry.peak))}%
                      </span>
                    </span>
                  </td>
                  <td className={TD_NUM}>
                    {Math.round(clamp(entry.average))}%
                  </td>
                  <td className={TD_NUM}>
                    {entry.window === "weekly" &&
                      (() => {
                        const average = averageOf(entry);
                        return average === null ? (
                          <span className="text-muted-foreground">—</span>
                        ) : (
                          `${Math.round(average * 10) / 10}%`
                        );
                      })()}
                  </td>
                  <td
                    className={cn(
                      TD_NUM,
                      entry.spentDays > 0 && "text-tone-rose",
                    )}
                  >
                    {entry.spentDays === 0
                      ? "None"
                      : `${entry.spentDays} ${entry.spentDays === 1 ? "day" : "days"}`}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </ReportSection>
    </div>
  );
}
