import { type KeyboardEvent, type ReactNode, useState } from "react";
import type { ReportAgent, ReportDay } from "#/../shared/reports";
import { AgentMark } from "#/components/shared/agents/agent-mark";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "#/components/ui/tooltip";
import { cn } from "#/lib/utils";
import { HintLabel, moveDayStrip } from "./reports-view.parts";
import { AGENT_NAMES, formatDay, formatShortDay } from "./reports-view.utils";

// The page's charts (PD-13), drawn in plain SVG and divs: no chart library.
//
// Colour follows the entity, in a fixed order: Claude Code amber, Codex
// blue, OpenCode emerald, Antigravity violet, from the theme's tone tokens. In dark mode each is
// mixed 15% into the card so it sits inside the dark lightness band; both
// sets pass the dataviz validator (lightness, chroma, CVD, contrast).
// Token types are one gray ramp from the foreground, light to dark.

/** Set on the page's root: how much of each tone a series takes. */
export const SERIES_SCOPE = "[--report-mix:100%] dark:[--report-mix:85%]";

const tone = (name: string) =>
  `color-mix(in oklab, var(--tone-${name}) var(--report-mix, 100%), var(--card))`;

export const AGENT_COLOR: Record<ReportAgent, string> = {
  claude: tone("amber"),
  codex: tone("blue"),
  opencode: tone("emerald"),
  antigravity: tone("violet"),
};

/** A step of the foreground's gray ramp, for parts that are not harnesses. */
export const gray = (percent: 30 | 55 | 85) =>
  `color-mix(in oklab, var(--foreground) ${percent}%, var(--card))`;

/** A share as a whole percent that never claims all or none when it is not. */
export function formatShare(share: number): string {
  if (share > 99 && share < 100) return ">99%";
  if (share > 0 && share < 1) return "<1%";
  return `${Math.round(share)}%`;
}

// ── Figures ─────────────────────────────────────────────────────────────────

/** A label over a number; the label may explain itself on hover. */
export function StatTile({
  label,
  value,
  hint,
}: {
  label: string;
  value: ReactNode;
  hint?: ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      {hint ? (
        <HintLabel hint={hint} className="text-muted-foreground text-xs">
          {label}
        </HintLabel>
      ) : (
        <span className="text-muted-foreground text-xs">{label}</span>
      )}
      <span className="truncate text-xl font-medium tracking-tight">
        {value}
      </span>
    </div>
  );
}

/** A row of {@link StatTile}s. */
export function StatRow({ children }: { children: ReactNode }) {
  return (
    <div className="@container">
      <div className="grid grid-cols-2 gap-x-6 gap-y-4 px-5 py-4 @xl:grid-cols-3 @3xl:grid-cols-5">
        {children}
      </div>
    </div>
  );
}

/** A small heading inside a section's card. */
export function ChartTitle({ children }: { children: ReactNode }) {
  return (
    <h3 className="text-[length:calc(13px*var(--lw-font-scale,1))] font-medium">
      {children}
    </h3>
  );
}

// ── Share bar ───────────────────────────────────────────────────────────────

export interface ShareSegment {
  key: string;
  label: string;
  value: number;
  color: string;
}

/**
 * One whole split into its parts (dataviz's thin segmented bar): 8px, a 2px
 * gap between parts, round ends. The legend under it carries every figure;
 * a part's tooltip repeats its own.
 */
export function ShareBar({
  title,
  segments,
  format,
}: {
  title: string;
  segments: ShareSegment[];
  format: (value: number) => string;
}) {
  const visible = segments.filter((segment) => segment.value > 0);
  const total = visible.reduce((sum, segment) => sum + segment.value, 0);
  if (total <= 0) return null;
  return (
    <div className="flex min-w-0 flex-col gap-2.5">
      <ChartTitle>{title}</ChartTitle>
      <TooltipProvider delay={0}>
        <div aria-hidden="true" className="flex h-2 gap-0.5">
          {visible.map((segment) => (
            <Tooltip key={segment.key}>
              <TooltipTrigger
                render={<span />}
                tabIndex={-1}
                className="block h-full min-w-1 cursor-default first:rounded-l-full last:rounded-r-full hover:opacity-80"
                style={{
                  flex: `${segment.value} 1 0`,
                  backgroundColor: segment.color,
                }}
              />
              <TooltipContent>
                <span className="flex flex-col tabular-nums">
                  <span className="font-medium">{format(segment.value)}</span>
                  <span className="opacity-90">
                    {segment.label},{" "}
                    {formatShare((segment.value / total) * 100)}
                  </span>
                </span>
              </TooltipContent>
            </Tooltip>
          ))}
        </div>
      </TooltipProvider>
      <ul aria-label={title} className="flex flex-wrap gap-x-4 gap-y-1 text-xs">
        {visible.map((segment) => (
          <li key={segment.key} className="flex items-center gap-1.5">
            <span
              aria-hidden="true"
              className="size-2 rounded-[2px]"
              style={{ backgroundColor: segment.color }}
            />
            <span className="text-muted-foreground">{segment.label}</span>
            <span className="tabular-nums">{format(segment.value)}</span>
            <span className="sr-only">
              , {formatShare((segment.value / total) * 100)}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

// ── Harness list ────────────────────────────────────────────────────────────

/**
 * The big number and each harness's part of it, beside the daily chart:
 * a dot in the harness's colour, its icon and name, its share and a second
 * figure under, its amount on the right.
 */
export function HarnessBreakdown({
  hero,
  heroNote,
  entries,
  format,
}: {
  hero: ReactNode;
  heroNote?: ReactNode;
  entries: {
    agent: ReportAgent;
    value: number;
    /** A second figure under the share (a cost, a token count). */
    detail?: ReactNode;
    /** Drawn instead of `format(value)` (a dash for no price). */
    amount?: ReactNode;
    /** Nothing of it has a value (no price): its share is a dash, not 0%. */
    unpriced?: boolean;
  }[];
  format: (value: number) => string;
}) {
  const total = entries.reduce((sum, entry) => sum + entry.value, 0);
  return (
    <div className="flex min-w-0 flex-col gap-5">
      <div className="flex flex-col gap-1">
        <span className="text-5xl font-medium tracking-tight">{hero}</span>
        {heroNote && (
          <span className="text-muted-foreground text-xs">{heroNote}</span>
        )}
      </div>
      <ul className="flex flex-col gap-3.5">
        {entries.map((entry) => (
          <li key={entry.agent} className="flex items-start gap-2.5">
            <span
              aria-hidden="true"
              className="mt-1.5 size-2 shrink-0 rounded-full"
              style={{ backgroundColor: AGENT_COLOR[entry.agent] }}
            />
            <span className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="flex items-center gap-1.5 text-[length:calc(13px*var(--lw-font-scale,1))] font-medium">
                <AgentMark kind={entry.agent} className="size-3.5 shrink-0" />
                {AGENT_NAMES[entry.agent]}
              </span>
              <span className="text-muted-foreground flex flex-wrap gap-x-2 text-xs tabular-nums">
                <span>
                  {total > 0 && !entry.unpriced
                    ? formatShare((entry.value / total) * 100)
                    : "—"}
                </span>
                {entry.detail}
              </span>
            </span>
            <span className="text-[length:calc(13px*var(--lw-font-scale,1))] font-medium tabular-nums">
              {entry.amount ?? format(entry.value)}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

// ── Daily area chart ────────────────────────────────────────────────────────

export interface DailySeries {
  key: string;
  label: string;
  color: string;
  /** One value per day, oldest first. */
  values: number[];
}

const VIEW_W = 960;
const VIEW_H = 220;
const PLOT_TOP = 6;
const TICKS = 4;

/** Round ticks from 0 past `peak`: 1, 2 or 5 times a power of ten apart. */
function niceTicks(peak: number): number[] {
  if (peak <= 0) return [0];
  const raw = peak / TICKS;
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  const unit = raw / magnitude;
  const step = (unit > 5 ? 10 : unit > 2 ? 5 : unit > 1 ? 2 : 1) * magnitude;
  const top = Math.ceil(peak / step) * step;
  const ticks: number[] = [];
  for (let value = 0; value <= top + step * 1e-6; value += step)
    ticks.push(value);
  return ticks;
}

interface Point {
  x: number;
  y: number;
}

/**
 * A monotone cubic through `points` (Fritsch–Carlson): smooth, and never
 * overshooting above a peak or below zero between two days.
 */
function smoothPath(points: Point[]): string {
  if (points.length < 2) return "";
  const n = points.length;
  const slopes: number[] = [];
  for (let i = 0; i < n - 1; i++) {
    const a = points[i] as Point;
    const b = points[i + 1] as Point;
    slopes.push(b.x === a.x ? 0 : (b.y - a.y) / (b.x - a.x));
  }
  const tangents = points.map((_, i) => {
    if (i === 0) return slopes[0] ?? 0;
    if (i === n - 1) return slopes[n - 2] ?? 0;
    const before = slopes[i - 1] ?? 0;
    const after = slopes[i] ?? 0;
    return before * after <= 0 ? 0 : (before + after) / 2;
  });
  for (let i = 0; i < n - 1; i++) {
    const slope = slopes[i] ?? 0;
    if (slope === 0) {
      tangents[i] = 0;
      tangents[i + 1] = 0;
      continue;
    }
    const a = (tangents[i] ?? 0) / slope;
    const b = (tangents[i + 1] ?? 0) / slope;
    const size = a * a + b * b;
    if (size > 9) {
      const scale = 3 / Math.sqrt(size);
      tangents[i] = scale * a * slope;
      tangents[i + 1] = scale * b * slope;
    }
  }
  const first = points[0] as Point;
  let d = `M${first.x.toFixed(2)},${first.y.toFixed(2)}`;
  for (let i = 0; i < n - 1; i++) {
    const a = points[i] as Point;
    const b = points[i + 1] as Point;
    const dx = (b.x - a.x) / 3;
    d += ` C${(a.x + dx).toFixed(2)},${(a.y + (tangents[i] ?? 0) * dx).toFixed(2)} ${(b.x - dx).toFixed(2)},${(b.y - (tangents[i + 1] ?? 0) * dx).toFixed(2)} ${b.x.toFixed(2)},${b.y.toFixed(2)}`;
  }
  return d;
}

/**
 * One value a day per series, each from zero (layered, not stacked), with
 * a 10% wash under a 2px line, hairline gridlines and a tick axis.
 *
 * Every day is a column the pointer and the keyboard reach: the column is
 * one tab stop (arrows, Home and End move between days), and hovering or
 * focusing it draws the crosshair and opens a tooltip with every series'
 * value that day. A hidden table carries the same numbers for screen
 * readers.
 */
export function DailyAreaChart({
  title,
  days,
  series,
  format,
  formatTick,
}: {
  title: string;
  days: ReportDay[];
  series: DailySeries[];
  format: (value: number) => string;
  /** An axis tick's text; `format` when absent. */
  formatTick?: (value: number) => string;
}) {
  const [active, setActive] = useState(days.length - 1);
  const current = Math.min(active, days.length - 1);
  const peak = Math.max(0, ...series.flatMap((entry) => entry.values));
  const ticks = niceTicks(peak);
  const top = ticks[ticks.length - 1] || 1;
  const toY = (value: number) => VIEW_H - (value / top) * (VIEW_H - PLOT_TOP);
  const toX = (index: number) =>
    days.length < 2 ? VIEW_W / 2 : (index * VIEW_W) / (days.length - 1);
  // The biggest series first, so smaller ones draw on top of its wash.
  const drawn = [...series].sort(
    (a, b) =>
      b.values.reduce((s, v) => s + v, 0) - a.values.reduce((s, v) => s + v, 0),
  );
  const tick = formatTick ?? format;
  const middle = days[Math.floor((days.length - 1) / 2)];

  const move = (event: KeyboardEvent<HTMLSpanElement>, index: number) =>
    moveDayStrip(event, index, days, setActive);

  return (
    <div className="flex min-w-0 flex-col gap-2">
      <ChartTitle>{title}</ChartTitle>
      <div className="flex gap-2">
        <div aria-hidden="true" className="relative h-52 w-12 shrink-0">
          {ticks.map((value) => (
            <span
              key={value}
              className="text-muted-foreground absolute right-0 -translate-y-1/2 text-[length:calc(10px*var(--lw-font-scale,1))] tabular-nums"
              style={{ top: `${(toY(value) / VIEW_H) * 100}%` }}
            >
              {value === 0 ? "0" : tick(value)}
            </span>
          ))}
        </div>
        <div className="relative h-52 min-w-0 flex-1">
          <svg
            aria-hidden="true"
            className="absolute inset-0 h-full w-full overflow-visible"
            viewBox={`0 0 ${VIEW_W} ${VIEW_H}`}
            preserveAspectRatio="none"
          >
            {ticks.map((value) => (
              <line
                key={value}
                x1={0}
                x2={VIEW_W}
                y1={toY(value)}
                y2={toY(value)}
                stroke="currentColor"
                strokeWidth={1}
                className="text-border"
                vectorEffect="non-scaling-stroke"
              />
            ))}
            {days.length > 1 &&
              drawn.map((entry) => {
                const line = smoothPath(
                  entry.values.map((value, index) => ({
                    x: toX(index),
                    y: toY(value),
                  })),
                );
                return (
                  <g key={entry.key}>
                    <path
                      d={`${line} L${VIEW_W},${VIEW_H} L0,${VIEW_H} Z`}
                      fill={entry.color}
                      fillOpacity={0.1}
                    />
                    <path
                      d={line}
                      fill="none"
                      stroke={entry.color}
                      strokeWidth={2}
                      strokeLinejoin="round"
                      strokeLinecap="round"
                      vectorEffect="non-scaling-stroke"
                    />
                  </g>
                );
              })}
          </svg>
          {/* One column a day: the hit target, the crosshair and the dots. */}
          <TooltipProvider delay={0}>
            <div className="absolute inset-0 flex">
              {days.map((day, index) => (
                <Tooltip key={day}>
                  <TooltipTrigger
                    render={<span />}
                    tabIndex={index === current ? 0 : -1}
                    data-day={day}
                    aria-label={`${formatDay(day)}: ${series
                      .map(
                        (entry) =>
                          `${entry.label} ${format(entry.values[index] ?? 0)}`,
                      )
                      .join(", ")}`}
                    onKeyDown={(event) => move(event, index)}
                    onFocus={() => setActive(index)}
                    className="group/day relative h-full flex-1 cursor-default outline-none"
                  >
                    <span
                      aria-hidden="true"
                      className="bg-muted-foreground/60 absolute inset-y-0 w-px opacity-0 transition-opacity group-hover/day:opacity-100 group-focus-visible/day:opacity-100 group-data-[popup-open]/day:opacity-100"
                      style={{ left: dotLeft(index, days.length) }}
                    />
                    {series.map((entry) => {
                      const value = entry.values[index] ?? 0;
                      // A one-day window has no line: its dots are the marks.
                      const always = days.length === 1 && value > 0;
                      return (
                        <span
                          key={entry.key}
                          aria-hidden="true"
                          className={cn(
                            "ring-card absolute size-2 -translate-x-1/2 -translate-y-1/2 rounded-full ring-2 transition-opacity",
                            always
                              ? "opacity-100"
                              : "opacity-0 group-hover/day:opacity-100 group-focus-visible/day:opacity-100 group-data-[popup-open]/day:opacity-100",
                          )}
                          style={{
                            left: dotLeft(index, days.length),
                            top: `${(toY(value) / VIEW_H) * 100}%`,
                            backgroundColor: entry.color,
                          }}
                        />
                      );
                    })}
                  </TooltipTrigger>
                  <TooltipContent>
                    <DayReadout
                      day={day}
                      rows={series.map((entry) => ({
                        key: entry.key,
                        label: entry.label,
                        color: entry.color,
                        value: entry.values[index] ?? 0,
                      }))}
                      format={format}
                    />
                  </TooltipContent>
                </Tooltip>
              ))}
            </div>
          </TooltipProvider>
        </div>
      </div>
      <div
        aria-hidden="true"
        className="text-muted-foreground flex justify-between pl-14 text-[length:calc(10px*var(--lw-font-scale,1))] uppercase"
      >
        <span>{days[0] ? formatShortDay(days[0]) : ""}</span>
        {days.length > 2 && middle && <span>{formatShortDay(middle)}</span>}
        {days.length > 1 && (
          <span>{formatShortDay(days[days.length - 1] as ReportDay)}</span>
        )}
      </div>
      {series.length > 1 && (
        <ul
          aria-hidden="true"
          className="flex flex-wrap gap-x-4 gap-y-1 pl-14 text-xs"
        >
          {series.map((entry) => (
            <li key={entry.key} className="flex items-center gap-1.5">
              <span
                className="size-2 rounded-[2px]"
                style={{ backgroundColor: entry.color }}
              />
              <span className="text-muted-foreground">{entry.label}</span>
            </li>
          ))}
        </ul>
      )}
      <div className="sr-only">
        <table>
          <caption>{title}</caption>
          <thead>
            <tr>
              <th scope="col">Day</th>
              {series.map((entry) => (
                <th key={entry.key} scope="col">
                  {entry.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {days.map((day, index) => (
              <tr key={day}>
                <th scope="row">{formatDay(day)}</th>
                {series.map((entry) => (
                  <td key={entry.key}>{format(entry.values[index] ?? 0)}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/**
 * Where a day's point sits inside its own column, as a CSS left: the first
 * and last days sit on the plot's edges, the rest at their share between.
 */
function dotLeft(index: number, count: number): string {
  if (count < 2) return "50%";
  // Column `index` spans [index/count, (index+1)/count] of the plot; the
  // point is at index/(count-1) of it.
  const point = index / (count - 1);
  const start = index / count;
  return `${((point - start) * count * 100).toFixed(3)}%`;
}

/** A day's tooltip: the values lead, each keyed by a short line. */
function DayReadout({
  day,
  rows,
  format,
}: {
  day: ReportDay;
  rows: { key: string; label: string; color: string; value: number }[];
  format: (value: number) => string;
}) {
  const total = rows.reduce((sum, row) => sum + row.value, 0);
  return (
    <span className="flex min-w-36 flex-col gap-0.5 tabular-nums">
      <span className="font-medium opacity-90">{formatDay(day)}</span>
      {rows.map((row) => (
        <span key={row.key} className="flex items-center justify-between gap-4">
          <span className="flex items-center gap-1.5">
            <span
              aria-hidden="true"
              className="h-0.5 w-2.5 rounded-full"
              style={{ backgroundColor: row.color }}
            />
            {row.label}
          </span>
          <span className="font-medium">{format(row.value)}</span>
        </span>
      ))}
      {rows.length > 1 && (
        <span className="mt-0.5 flex items-center justify-between gap-4 pt-0.5">
          <span>Total</span>
          <span className="font-medium">{format(total)}</span>
        </span>
      )}
    </span>
  );
}
