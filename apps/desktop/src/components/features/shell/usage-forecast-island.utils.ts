import {
  type AntigravityQuotaGroup,
  type ForecastAgent,
  type ForecastWindow,
  historyKey,
  isHistoryKey,
  type UsageForecast,
} from "../../../../shared/usage-forecast";

export const MINUTE = 60_000;

export const HOUR = 60 * MINUTE;

/** How long Snooze hides a forecast. */
export const SNOOZE_MS = HOUR;

/**
 * How far two `resetsAt` may drift and still name the same window. Providers
 * recompute the reset on every call, so it jitters by seconds.
 */
const SAME_RESET_MS = 5 * MINUTE;

/** One account's window, as Dismiss and Snooze key it: a {@link historyKey}. */
export type ForecastKey = string;

/**
 * The forecasts the user quieted, by {@link ForecastKey}.
 *
 * - `dismissed`: the `resetsAt` of the window dismissed. It holds until that
 *   window resets or its forecast clears.
 * - `snoozed`: the epoch ms until which the forecast stays hidden.
 */
export interface ForecastQuiet {
  dismissed: Partial<Record<ForecastKey, number>>;
  snoozed: Partial<Record<ForecastKey, number>>;
}

export const NO_QUIET: ForecastQuiet = { dismissed: {}, snoozed: {} };

function numbers(value: unknown): Partial<Record<ForecastKey, number>> {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return {};
  const out: Partial<Record<ForecastKey, number>> = {};
  for (const [key, at] of Object.entries(value as Record<string, unknown>))
    if (isHistoryKey(key) && typeof at === "number" && Number.isFinite(at))
      out[key] = at;
  return out;
}

/** Reads what {@link FORECAST_QUIET_STORAGE_KEY} holds. Never throws. */
export function readForecastQuiet(raw: string | null): ForecastQuiet {
  if (!raw) return NO_QUIET;
  try {
    const value: unknown = JSON.parse(raw);
    if (typeof value !== "object" || value === null) return NO_QUIET;
    const record = value as Record<string, unknown>;
    return {
      dismissed: numbers(record.dismissed),
      snoozed: numbers(record.snoozed),
    };
  } catch {
    return NO_QUIET;
  }
}

/** Whether a forecast stays off the island at `now`. */
export function isForecastQuiet(
  quiet: ForecastQuiet,
  key: ForecastKey,
  forecast: UsageForecast,
  now: number,
): boolean {
  const until = quiet.snoozed[key];
  if (until !== undefined && now < until) return true;
  const dismissed = quiet.dismissed[key];
  return (
    dismissed !== undefined &&
    Math.abs(dismissed - forecast.resetsAt) <= SAME_RESET_MS
  );
}

/** Dismiss a forecast until its window resets or it clears. */
export function dismissForecast(
  quiet: ForecastQuiet,
  key: ForecastKey,
  resetsAt: number,
): ForecastQuiet {
  return { ...quiet, dismissed: { ...quiet.dismissed, [key]: resetsAt } };
}

/** Hide a forecast for {@link SNOOZE_MS}. */
export function snoozeForecast(
  quiet: ForecastQuiet,
  key: ForecastKey,
  now: number,
): ForecastQuiet {
  return { ...quiet, snoozed: { ...quiet.snoozed, [key]: now + SNOOZE_MS } };
}

/**
 * Drops what no longer applies: a dismissal whose forecast cleared or whose
 * window reset, and a snooze that ran out.
 *
 * @param forecasts Every window's forecast now, by key; null where it cleared.
 * @returns `quiet` itself when nothing changed, so a caller can skip a write.
 */
export function settleForecastQuiet(
  quiet: ForecastQuiet,
  forecasts: Partial<Record<ForecastKey, UsageForecast | null>>,
  now: number,
): ForecastQuiet {
  let changed = false;
  const dismissed: ForecastQuiet["dismissed"] = {};
  for (const [key, resetsAt] of Object.entries(quiet.dismissed) as [
    ForecastKey,
    number,
  ][]) {
    const forecast = forecasts[key];
    if (
      forecast &&
      resetsAt > now &&
      Math.abs(resetsAt - forecast.resetsAt) <= SAME_RESET_MS
    )
      dismissed[key] = resetsAt;
    else changed = true;
  }
  const snoozed: ForecastQuiet["snoozed"] = {};
  for (const [key, until] of Object.entries(quiet.snoozed) as [
    ForecastKey,
    number,
  ][]) {
    if (until > now) snoozed[key] = until;
    else changed = true;
  }
  return changed ? { dismissed, snoozed } : quiet;
}

/** The island id of one account's window; the default's as before FE-197. */
export function usageForecastIslandId(
  agent: ForecastAgent,
  window: ForecastWindow,
  instance: string | null = null,
  group: AntigravityQuotaGroup | null = null,
): string {
  return `usage-forecast:${historyKey(agent, window, instance, group)}`;
}
