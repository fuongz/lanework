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
  isForecastQuiet,
  NO_QUIET,
  readForecastQuiet,
  settleForecastQuiet,
  snoozeForecast,
  usageForecastIslandId,
} from "#/components/features/shell/usage-forecast-island.utils";
import { accountName } from "#/components/shared/accounts/instance-picker.utils";
import { HarnessIcon } from "#/components/shared/agents/harness-island";
import { Button } from "#/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "#/components/ui/tooltip";
import { useForecastTargets, useUsageHistory } from "#/hooks/use-usage-history";
import {
  FORECAST_WINDOW_NAMES,
  formatRate,
  formatTime,
  headline,
  shortfallText,
  whose,
} from "#/lib/usage-forecast-text";
import { cn } from "#/lib/utils";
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
  ANTIGRAVITY_QUOTA_GROUPS,
  type AntigravityQuotaGroup,
  FORECAST_WINDOWS,
  type ForecastAgent,
  type ForecastWindow,
  forecastOf,
  type HeldForecast,
  historyKey,
  holdForecast,
  type UsageForecast,
} from "../../../../shared/usage-forecast";

/** Where Dismiss and Snooze are kept, so a reload does not nag again. */
export const FORECAST_QUIET_STORAGE_KEY = "lanework.usage-forecast.quiet";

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

/** The quota groups an agent meters apart: Antigravity's two, none for the rest. */
function groupsOf(agent: ForecastAgent): (AntigravityQuotaGroup | null)[] {
  return agent === "antigravity" ? [...ANTIGRAVITY_QUOTA_GROUPS] : [null];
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
  // Each agent's default, else every account of it; none for a harness
  // turned off (FE-202).
  const targets = useForecastTargets();
  for (const { agent, account } of targets)
    for (const group of groupsOf(agent))
      for (const window of FORECAST_WINDOWS) {
        const key = historyKey(agent, window, account?.id, group);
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
        groupsOf(agent).flatMap((group) =>
          FORECAST_WINDOWS.map((window) => {
            const key = historyKey(agent, window, account?.id, group);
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
                group={group}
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
        ),
      )}
    </>
  );
}

/** One agent's window on the island, while it has a forecast to show. */
function ForecastContent({
  agent,
  account,
  group,
  window,
  forecast,
  now,
  onDismiss,
  onSnooze,
}: {
  agent: ForecastAgent;
  /** The account it is of; null for the default. */
  account: HarnessInstance | null;
  /** Antigravity's quota group; null for the agents with one quota. */
  group: AntigravityQuotaGroup | null;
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
    group,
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
    ? `${headline(agent, account, window, forecast, now, group)}.`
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
          label: `${whose(agent, account, group)} ${FORECAST_WINDOW_NAMES[window]} usage forecast`,
          swapKey: `${id}:${forecast.exhaustAt <= now ? "out" : "ahead"}`,
          history: {
            title: headline(agent, account, window, forecast, now, group),
            description: shortfallText(forecast, now),
            route: "/settings/usage",
            projectSlug: null,
          },
          attributes: {
            "data-testid": "usage-forecast-island",
            "data-agent": agent,
            "data-window": window,
            ...(group ? { "data-group": group } : {}),
          },
          pill: (context) => (
            <button
              type="button"
              onClick={() => context.setOpen(true, true)}
              aria-expanded={false}
              aria-label={`${said} Show the forecast.`}
              className="flex h-7 items-center gap-1.5 rounded-[inherit] pr-2.5 pl-2 text-[length:calc(12px*var(--lw-font-scale,1))] font-medium whitespace-nowrap outline-none focus-visible:ring-2 focus-visible:ring-white/40"
            >
              <HugeiconsIcon
                icon={Alert02Icon}
                className="size-3.5 text-amber-400"
                strokeWidth={2.2}
                aria-hidden="true"
              />
              <span>
                {headline(agent, account, window, forecast, now, group)}
              </span>
            </button>
          ),
          panel: (context) => (
            <Panel
              agent={agent}
              account={account}
              group={group}
              window={window}
              forecast={forecast}
              now={now}
              // An account's quota is read per window, not per group, so
              // Antigravity's panel lists no other accounts.
              others={(group ? [] : others).map((instance) => ({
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
  "h-7 rounded-full px-3 text-[length:calc(12px*var(--lw-font-scale,1))] focus-visible:ring-white/40 disabled:opacity-100";

/** The open island: when, by how much, and the way to quiet it. */
function Panel({
  agent,
  account,
  group,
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
  group: AntigravityQuotaGroup | null;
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
  const title = headline(agent, account, window, forecast, now, group);
  // biome-ignore lint/correctness/useExhaustiveDependencies: once per opening, not on each new reading.
  useEffect(() => {
    onOpen();
  }, []);
  return (
    <section
      aria-label={`${whose(agent, account, group)} ${FORECAST_WINDOW_NAMES[window]} usage forecast`}
      className="flex w-[min(380px,calc(100vw-32px))] flex-col gap-3 p-4 pt-3.5"
    >
      <header className="flex items-start gap-2.5">
        <HarnessIcon agent={agent} className="mt-0.5 size-4 shrink-0" />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <h2 className="text-[length:calc(13px*var(--lw-font-scale,1))] font-semibold tracking-tight">
            {title}
          </h2>
          <p className="text-[length:calc(12px*var(--lw-font-scale,1))] text-white/60">
            {shortfallText(forecast, now)}
            {/* With more than one, say whose. */}
            {others.length > 0 &&
              ` This is the ${account && !account.isDefault ? account.label : "Default"} account's quota.`}
          </p>
        </div>
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                variant="ghost"
                size="icon"
                aria-label="Dismiss"
                className="-mt-1 -mr-1.5 rounded-full text-white/60 hover:bg-white/10 hover:text-white dark:hover:bg-white/10"
                onClick={onDismiss}
              />
            }
          >
            <HugeiconsIcon
              icon={MultiplicationSignIcon}
              className="size-3.5"
              strokeWidth={2}
              aria-hidden="true"
            />
          </TooltipTrigger>
          <TooltipContent>Not again until this window resets</TooltipContent>
        </Tooltip>
      </header>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-[length:calc(12px*var(--lw-font-scale,1))]">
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
          className="flex flex-col gap-0.5 text-[length:calc(12px*var(--lw-font-scale,1))] text-white/70"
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
      <p className="text-[length:calc(12px*var(--lw-font-scale,1))] text-white/50">
        The quota belongs to the account, so other apps signed in to it count
        too.
      </p>
    </section>
  );
}
