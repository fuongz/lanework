// The words a usage forecast is said in (FE-181), shared by the island and
// the Reports page's Quota section (PD-13), so both say the same sentence.

import type { HarnessInstance } from "../../shared/accounts";
import {
  ANTIGRAVITY_QUOTA_GROUP_LABELS,
  type AntigravityQuotaGroup,
  type ForecastAgent,
  type ForecastRateKind,
  type ForecastWindow,
  type UsageForecast,
} from "../../shared/usage-forecast";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export const FORECAST_NAMES: Record<ForecastAgent, string> = {
  claude: "Claude",
  codex: "Codex",
  antigravity: "Antigravity",
  opencode: "OpenCode",
};

export const FORECAST_WINDOW_NAMES: Record<ForecastWindow, string> = {
  "five-hour": "5-hour",
  weekly: "weekly",
};

/**
 * Whose quota: "Claude", or "Claude (Personal)" for another account.
 * Antigravity meters two model groups apart, named after it: "Antigravity
 * Gemini", "Antigravity Claude and GPT".
 */
export function whose(
  agent: ForecastAgent,
  account: HarnessInstance | null,
  group?: AntigravityQuotaGroup | null,
): string {
  const name = group
    ? `${FORECAST_NAMES[agent]} ${ANTIGRAVITY_QUOTA_GROUP_LABELS[group]}`
    : FORECAST_NAMES[agent];
  return account && !account.isDefault ? `${name} (${account.label})` : name;
}

/**
 * A clock time in the user's locale: the time alone today, with the day and
 * the date on any other day ("Thu, Dec 10, 12:35 PM" in en-US).
 */
export function formatTime(at: number, now: number): string {
  const date = new Date(at);
  const today = new Date(now).toDateString() === date.toDateString();
  return new Intl.DateTimeFormat(undefined, {
    ...(today ? {} : { weekday: "short", month: "short", day: "numeric" }),
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
}

/** `count` and its unit, singular for one: "1 hour", "35 hours". */
function plural(count: number, unit: string): string {
  return `${count} ${count === 1 ? unit : `${unit}s`}`;
}

/** A rough length: "about 3 hours", "about 40 minutes", "about 2 days". */
export function formatSpan(ms: number): string {
  if (ms >= 2 * DAY) return `about ${plural(Math.round(ms / DAY), "day")}`;
  if (ms >= HOUR) return `about ${plural(Math.round(ms / HOUR), "hour")}`;
  return `about ${plural(Math.max(1, Math.round(ms / MINUTE)), "minute")}`;
}

/** Which pace the forecast went by, as the Pace row names it. */
function rateLabel(kind: ForecastRateKind, window: ForecastWindow): string {
  if (kind === "recent") return "recent";
  return window === "weekly" ? "week average" : "window average";
}

/** The Pace row: "0.7% an hour, week average", "22% an hour, recent". */
export function formatRate(
  percentPerHour: number,
  kind: ForecastRateKind,
  window: ForecastWindow,
): string {
  const rounded =
    percentPerHour >= 10
      ? Math.round(percentPerHour)
      : Math.round(percentPerHour * 10) / 10;
  return `${rounded}% an hour, ${rateLabel(kind, window)}`;
}

/** "Claude weekly quota", "Codex (Work) 5-hour quota". */
export function quotaName(
  agent: ForecastAgent,
  account: HarnessInstance | null,
  window: ForecastWindow,
  group?: AntigravityQuotaGroup | null,
): string {
  return `${whose(agent, account, group)} ${FORECAST_WINDOW_NAMES[window]} quota`;
}

/** The pill's one line, and the sentence the island says. */
export function headline(
  agent: ForecastAgent,
  account: HarnessInstance | null,
  window: ForecastWindow,
  forecast: Pick<UsageForecast, "exhaustAt">,
  now: number,
  group?: AntigravityQuotaGroup | null,
): string {
  const quota = quotaName(agent, account, window, group);
  return forecast.exhaustAt <= now
    ? `${quota} has run out`
    : `${quota} may run out around ${formatTime(forecast.exhaustAt, now)}`;
}

/** The line under the headline: how long it is out before the reset. */
export function shortfallText(
  forecast: Pick<UsageForecast, "exhaustAt" | "shortByMs">,
  now: number,
): string {
  return forecast.exhaustAt <= now
    ? `It resets in ${formatSpan(forecast.shortByMs)}.`
    : `That is ${formatSpan(forecast.shortByMs)} before it resets.`;
}
