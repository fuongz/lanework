import {
  Alert02Icon,
  MultiplicationSignIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useEffect, useRef, useState } from "react";
import type {
  ForecastKey,
  ForecastQuiet,
} from "#/components/features/shell/usage-forecast-island.utils";
import {
  dismissForecast,
  HOUR,
  isForecastQuiet,
  MINUTE,
  NO_QUIET,
  readForecastQuiet,
  settleForecastQuiet,
  snoozeForecast,
  usageForecastIslandId,
} from "#/components/features/shell/usage-forecast-island.utils";
import { accountName } from "#/components/shared/accounts/instance-picker.utils";
import { HarnessIcon } from "#/components/shared/agents/harness-island";
import { Button } from "#/components/ui/button";
import { cn } from "#/lib/utils";
import { desktopSurface, findDesktopSurface } from "#/server/desktop";
import { useEnabledHarnesses } from "#/stores/harness-enabled";
import { useHarnessInstances, useInstances } from "#/stores/instances";
import {
  announceIsland,
  ISLAND_PRIORITY,
  markIslandRead,
  setIslandOpen,
  useIslandContent,
  useIslandFoldOutside,
  useIslandShowing,
} from "#/stores/island";
import { usePreferences } from "#/stores/preferences";
import {
  defaultInstanceId,
  type HarnessInstance,
} from "../../../../shared/accounts";
import {
  FORECAST_AGENTS,
  FORECAST_WINDOWS,
  type ForecastAgent,
  type ForecastRateKind,
  type ForecastWindow,
  forecastOf,
  type HeldForecast,
  historyKey,
  holdForecast,
  type UsageForecast,
  type UsageHistory,
} from "../../../../shared/usage-forecast";

const DAY = 24 * HOUR;

/** How often the samples are read again; a local read, no network. */
const REFRESH_MS = MINUTE;

/** Where Dismiss and Snooze are kept, so a reload does not nag again. */
export const FORECAST_QUIET_STORAGE_KEY = "lanework.usage-forecast.quiet";

const NAMES: Record<ForecastAgent, string> = {
  claude: "Claude",
  codex: "Codex",
};
const WINDOW_NAMES: Record<ForecastWindow, string> = {
  "five-hour": "5-hour",
  weekly: "weekly",
};

function loadQuiet(): ForecastQuiet {
  try {
    return readForecastQuiet(localStorage.getItem(FORECAST_QUIET_STORAGE_KEY));
  } catch {
    return NO_QUIET;
  }
}

function saveQuiet(quiet: ForecastQuiet): void {
  try {
    localStorage.setItem(FORECAST_QUIET_STORAGE_KEY, JSON.stringify(quiet));
  } catch {
    // A full or blocked storage only means the island may ask again.
  }
}

/** Whose quota: "Claude", or "Claude (Personal)" for another account. */
function whose(agent: ForecastAgent, account: HarnessInstance | null): string {
  return account && !account.isDefault
    ? `${NAMES[agent]} (${account.label})`
    : NAMES[agent];
}

/**
 * A clock time in the user's locale: the time alone today, with the day and
 * the date on any other day ("Thu, Dec 10, 12:35 PM" in en-US).
 */
function formatTime(at: number, now: number): string {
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
function formatSpan(ms: number): string {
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
function formatRate(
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

/** The pill's one line, and the sentence the island says. */
function headline(
  agent: ForecastAgent,
  account: HarnessInstance | null,
  window: ForecastWindow,
  forecast: UsageForecast,
  now: number,
): string {
  const quota = `${whose(agent, account)} ${WINDOW_NAMES[window]} quota`;
  return forecast.exhaustAt <= now
    ? `${quota} has run out`
    : `${quota} may run out around ${formatTime(forecast.exhaustAt, now)}`;
}

/**
 * Reads the usage samples on mount, every minute and when the window gets
 * focus, and the time they were read at.
 */
function useUsageHistory(enabled: boolean): {
  history: UsageHistory | null;
  now: number;
} {
  const [state, setState] = useState<{
    history: UsageHistory | null;
    now: number;
  }>(() => ({ history: null, now: Date.now() }));
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    const load = () => {
      // FE-197: every other signed-in account is read on the same beat;
      // main records each reading, so its pace builds up as the default's.
      const { list, readQuota } = useInstances.getState();
      for (const entry of list?.instances ?? [])
        if (!entry.isDefault) void readQuota(entry.id);
      let read: Promise<UsageHistory>;
      try {
        read = desktopSurface("terminal").usageHistory();
      } catch {
        return;
      }
      read
        .then((history) => {
          if (alive) setState({ history, now: Date.now() });
        })
        .catch(() => {});
    };
    load();
    const timer = window.setInterval(load, REFRESH_MS);
    window.addEventListener("focus", load);
    // An instance was added, removed or signed in again: read at once
    // rather than at the next minute.
    const off = findDesktopSurface("harness")?.instances?.onChanged(load);
    return () => {
      alive = false;
      window.clearInterval(timer);
      window.removeEventListener("focus", load);
      off?.();
    };
  }, [enabled]);
  return state;
}

/**
 * Every account of `agent` but `account`, for the panel's lines (FE-197/D4a):
 * how much each has left of the same window.
 *
 * NOTE: Lines only. Lanework never suggests running on another account; each
 * conversation picks its own.
 */
function useOtherAccounts(
  agent: ForecastAgent,
  account: HarnessInstance | null,
): HarnessInstance[] {
  const instances = useHarnessInstances(agent);
  const own = account?.id ?? defaultInstanceId(agent);
  return instances.filter((entry) => entry.id !== own);
}

/**
 * The usage forecast on the island (FE-181).
 *
 * It warns when Claude's or Codex's pace would use up a rate-limit window
 * (five-hour or weekly) well before it resets, one content per agent and
 * window. The quota is the account's, so other apps on it count too.
 *
 * - Each account has its own samples and its own warning (FE-197): the
 *   default's are recorded by the terminal's reading, another's when it is
 *   read on the same beat. A warning names its account when it is not the
 *   default; the panel lists what the others have left. It never suggests
 *   switching (D4a): each conversation picks its account.
 *
 * - A pill that opens on hover or a click: nothing the user just did caused
 *   it. Dismiss hides it until that window resets; Snooze hides it for an
 *   hour. Both survive a reload.
 * - It ranks under `notify()` toasts and over update offers
 *   ({@link ISLAND_PRIORITY}).
 *
 * Draws nothing itself: `<IslandHost/>` in the shell does.
 */
export function UsageForecastIsland() {
  const settings = usePreferences((state) => state.usageForecast);
  const { history, now } = useUsageHistory(settings.enabled);
  const [quiet, setQuiet] = useState(loadQuiet);

  // NOTE: What each window showed last, kept for `HOLD_MS[window]` once its forecast
  // stops holding (V5): a pace near the margin tips on and off between two
  // whole-percent readings, and the island would flicker with it. Written
  // while rendering, but only from (previous, reading, time), so a second
  // render of the same reading lands on the same value.
  const held = useRef<Partial<Record<ForecastKey, HeldForecast | null>>>({});
  const forecasts: Partial<Record<ForecastKey, UsageForecast | null>> = {};
  const list = useInstances((state) => state.list);
  // Each agent's default (null: before the list is read, or with no other
  // account), then every other account of it.
  // FE-202: a harness turned off gets no forecast.
  const enabled = useEnabledHarnesses();
  const targets = FORECAST_AGENTS.filter((agent) => enabled[agent]).flatMap(
    (agent) => {
      const accounts = (list?.instances ?? []).filter(
        (entry) => entry.harness === agent,
      );
      return accounts.length > 1
        ? accounts.map((account) => ({ agent, account }))
        : [{ agent, account: null as HarnessInstance | null }];
    },
  );
  for (const { agent, account } of targets)
    for (const window of FORECAST_WINDOWS) {
      const key = historyKey(agent, window, account?.id);
      const samples = history?.[key] ?? [];
      const fresh =
        history && settings.enabled
          ? forecastOf(samples, window, now, settings)
          : null;
      // No samples at all means the account changed and main forgot the
      // last one's (FE-195): nothing of its warning is held over.
      const keep =
        history && settings.enabled && samples.length > 0
          ? holdForecast(held.current[key] ?? null, fresh, now, window)
          : null;
      held.current[key] = keep;
      forecasts[key] = keep?.forecast ?? null;
    }

  // Drop dismissals whose forecast cleared, once there is a reading to judge
  // by: before the first one every forecast reads null.
  const settled = history ? settleForecastQuiet(quiet, forecasts, now) : quiet;
  useEffect(() => {
    if (settled === quiet) return;
    setQuiet(settled);
    saveQuiet(settled);
  }, [settled, quiet]);

  const update = (next: ForecastQuiet) => {
    setQuiet(next);
    saveQuiet(next);
  };

  return (
    <>
      {targets.flatMap(({ agent, account }) =>
        FORECAST_WINDOWS.map((window) => {
          const key = historyKey(agent, window, account?.id);
          const forecast = forecasts[key] ?? null;
          const shown =
            forecast && !isForecastQuiet(quiet, key, forecast, now)
              ? forecast
              : null;
          return (
            <ForecastContent
              key={key}
              agent={agent}
              account={account}
              window={window}
              forecast={shown}
              now={now}
              onDismiss={(resetsAt) =>
                update(dismissForecast(quiet, key, resetsAt))
              }
              onSnooze={() => update(snoozeForecast(quiet, key, Date.now()))}
            />
          );
        }),
      )}
    </>
  );
}

/** One agent's window on the island, while it has a forecast to show. */
function ForecastContent({
  agent,
  account,
  window,
  forecast,
  now,
  onDismiss,
  onSnooze,
}: {
  agent: ForecastAgent;
  /** The account it is of; null for the default. */
  account: HarnessInstance | null;
  window: ForecastWindow;
  forecast: UsageForecast | null;
  now: number;
  onDismiss: (resetsAt: number) => void;
  onSnooze: () => void;
}) {
  const id = usageForecastIslandId(
    agent,
    window,
    account && !account.isDefault ? account.id : null,
  );
  const showing = useIslandShowing(id);
  useIslandFoldOutside(id, { escapeAnywhere: true });
  const others = useOtherAccounts(agent, account);
  const quotas = useInstances((state) => state.quotas);
  const readQuota = useInstances((state) => state.readQuota);
  const refresh = () => {
    for (const entry of others) if (!entry.isDefault) void readQuota(entry.id);
  };

  // Gone means folded: the next time it shows, it starts as a pill.
  useEffect(() => {
    if (!showing) setIslandOpen(id, false);
  }, [showing, id]);

  // Said once, when the forecast first appears.
  const present = forecast !== null;
  const said = forecast
    ? `${headline(agent, account, window, forecast, now)}.`
    : "";
  // biome-ignore lint/correctness/useExhaustiveDependencies: speaks on appearance only, not on each new reading.
  useEffect(() => {
    if (present) announceIsland(said);
  }, [present]);

  useIslandContent(
    forecast
      ? {
          id,
          priority: ISLAND_PRIORITY.usageForecast,
          tone: "warning",
          label: `${whose(agent, account)} ${WINDOW_NAMES[window]} usage forecast`,
          swapKey: `${id}:${forecast.exhaustAt <= now ? "out" : "ahead"}`,
          history: {
            title: headline(agent, account, window, forecast, now),
            description:
              forecast.exhaustAt <= now
                ? `It resets in ${formatSpan(forecast.shortByMs)}.`
                : `That is ${formatSpan(forecast.shortByMs)} before it resets.`,
            route: "/settings/usage",
            projectSlug: null,
          },
          attributes: {
            "data-testid": "usage-forecast-island",
            "data-agent": agent,
            "data-window": window,
          },
          pill: (context) => (
            <button
              type="button"
              onClick={() => context.setOpen(true, true)}
              aria-expanded={false}
              aria-label={`${said} Show the forecast.`}
              className="flex h-7 items-center gap-1.5 rounded-[inherit] pr-2.5 pl-2 text-[12px] font-medium whitespace-nowrap outline-none focus-visible:ring-2 focus-visible:ring-white/40"
            >
              <HugeiconsIcon
                icon={Alert02Icon}
                className="size-3.5 text-amber-400"
                strokeWidth={2.2}
                aria-hidden="true"
              />
              <span>{headline(agent, account, window, forecast, now)}</span>
            </button>
          ),
          panel: (context) => (
            <Panel
              agent={agent}
              account={account}
              window={window}
              forecast={forecast}
              now={now}
              others={others.map((instance) => ({
                instance,
                used: quotas[instance.id]?.windows[window]?.usedPercent ?? null,
              }))}
              onOpen={refresh}
              onDismiss={() => {
                markIslandRead(id);
                onDismiss(forecast.resetsAt);
                context.setOpen(false);
              }}
              onSnooze={() => {
                markIslandRead(id);
                onSnooze();
                context.setOpen(false);
              }}
            />
          ),
        }
      : null,
  );
  return null;
}

const PILL_BUTTON =
  "h-7 rounded-full px-3 text-[12px] focus-visible:ring-white/40 disabled:opacity-100";

/** The open island: when, by how much, and the way to quiet it. */
function Panel({
  agent,
  account,
  window,
  forecast,
  now,
  others,
  onOpen,
  onDismiss,
  onSnooze,
}: {
  agent: ForecastAgent;
  account: HarnessInstance | null;
  window: ForecastWindow;
  forecast: UsageForecast;
  now: number;
  /** Each other account and how much of this window it has used, if read. */
  others: { instance: HarnessInstance; used: number | null }[];
  /** Told once when the panel opens, to read the other instances again. */
  onOpen: () => void;
  onDismiss: () => void;
  onSnooze: () => void;
}) {
  const out = forecast.exhaustAt <= now;
  const title = headline(agent, account, window, forecast, now);
  // biome-ignore lint/correctness/useExhaustiveDependencies: once per opening, not on each new reading.
  useEffect(() => {
    onOpen();
  }, []);
  return (
    <section
      aria-label={`${whose(agent, account)} ${WINDOW_NAMES[window]} usage forecast`}
      className="flex w-[min(380px,calc(100vw-32px))] flex-col gap-3 p-4 pt-3.5"
    >
      <header className="flex items-start gap-2.5">
        <HarnessIcon agent={agent} className="mt-0.5 size-4 shrink-0" />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <h2 className="text-[13px] font-semibold tracking-tight">{title}</h2>
          <p className="text-[12px] text-white/60">
            {out
              ? `It resets in ${formatSpan(forecast.shortByMs)}.`
              : `That is ${formatSpan(forecast.shortByMs)} before it resets.`}
            {/* With more than one, say whose. */}
            {others.length > 0 &&
              ` This is the ${account && !account.isDefault ? account.label : "Default"} account's quota.`}
          </p>
        </div>
        <Button
          variant="ghost"
          size="icon"
          aria-label="Dismiss"
          title="Not again until this window resets"
          className="-mt-1 -mr-1.5 rounded-full text-white/60 hover:bg-white/10 hover:text-white dark:hover:bg-white/10"
          onClick={onDismiss}
        >
          <HugeiconsIcon
            icon={MultiplicationSignIcon}
            className="size-3.5"
            strokeWidth={2}
            aria-hidden="true"
          />
        </Button>
      </header>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-[12px]">
        <dt className="text-white/60">Used</dt>
        <dd className="tabular-nums">{Math.round(forecast.usedPercent)}%</dd>
        <dt className="text-white/60">Pace</dt>
        <dd className="tabular-nums">
          {formatRate(forecast.ratePercentPerHour, forecast.rateKind, window)}
        </dd>
        <dt className="text-white/60">Resets</dt>
        <dd className="tabular-nums">{formatTime(forecast.resetsAt, now)}</dd>
      </dl>
      {others.length > 0 && (
        <ul
          data-testid="usage-forecast-instances"
          className="flex flex-col gap-0.5 text-[12px] text-white/70"
        >
          {others.map(({ instance, used }) => (
            <li key={instance.id} className="flex justify-between gap-3">
              <span className="truncate">{accountName(instance)}</span>
              <span className="shrink-0 tabular-nums">
                {used === null
                  ? "Not read"
                  : `${Math.max(0, Math.round(100 - used))}% left`}
              </span>
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          onClick={onDismiss}
          className={cn(PILL_BUTTON, "bg-white text-black hover:bg-white/85")}
        >
          Dismiss
        </Button>
        <Button
          onClick={onSnooze}
          className={cn(
            PILL_BUTTON,
            "bg-white/[0.14] text-white hover:bg-white/[0.22]",
          )}
        >
          Snooze 1 hour
        </Button>
      </div>
      <p className="text-[12px] text-white/50">
        The quota belongs to the account, so other apps signed in to it count
        too.
      </p>
    </section>
  );
}
