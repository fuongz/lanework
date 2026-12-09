import { useCallback, useEffect, useRef, useState } from "react";
import { desktopSurface, findDesktopSurface } from "#/server/desktop";
import { useEnabledHarnesses } from "#/stores/harness-enabled";
import { useInstances } from "#/stores/instances";
import type { HarnessInstance } from "../../shared/accounts";
import {
  FORECAST_AGENTS,
  type ForecastAgent,
  type UsageHistory,
} from "../../shared/usage-forecast";

/** How often the samples are read again; a local read, no network. */
const REFRESH_MS = 60_000;

/**
 * Reads the usage samples on mount, every minute and when the window gets
 * focus, and the time they were read at.
 *
 * Shared by the forecast island (FE-181) and the Reports page's Quota
 * section (PD-13), so both judge the same readings.
 */
export function useUsageHistory(enabled: boolean): {
  history: UsageHistory | null;
  now: number;
  reload: () => Promise<void>;
} {
  const [state, setState] = useState<{
    history: UsageHistory | null;
    now: number;
  }>(() => ({ history: null, now: Date.now() }));
  const alive = useRef(true);
  const reload = useCallback(async () => {
    let read: Promise<UsageHistory>;
    try {
      read = desktopSurface("terminal").usageHistory();
    } catch {
      return;
    }
    try {
      const history = await read;
      if (alive.current) setState({ history, now: Date.now() });
    } catch {
      // Keep the last snapshot.
    }
  }, []);
  useEffect(() => {
    alive.current = true;
    if (!enabled) return;
    const load = () => {
      // FE-197: every other signed-in account is read on the same beat;
      // main records each reading, so its pace builds up as the default's.
      const { list, readQuota } = useInstances.getState();
      for (const entry of list?.instances ?? [])
        if (!entry.isDefault) void readQuota(entry.id);
      void reload();
    };
    load();
    const timer = window.setInterval(load, REFRESH_MS);
    window.addEventListener("focus", load);
    // An instance was added, removed or signed in again: read at once
    // rather than at the next minute.
    const off = findDesktopSurface("harness")?.instances?.onChanged(load);
    return () => {
      alive.current = false;
      window.clearInterval(timer);
      window.removeEventListener("focus", load);
      off?.();
    };
  }, [enabled, reload]);
  return { ...state, reload };
}

/** One agent's account a forecast is made for. */
export interface ForecastTarget {
  agent: ForecastAgent;
  /** Null: the agent's only account (or the list is not read yet). */
  account: HarnessInstance | null;
}

/**
 * Whose windows get a forecast: each agent's default (null: before the list
 * is read, or with no other account), else every account of it. A harness
 * turned off gets none (FE-202).
 */
export function useForecastTargets(): ForecastTarget[] {
  const list = useInstances((state) => state.list);
  const enabled = useEnabledHarnesses();
  return FORECAST_AGENTS.filter((agent) => enabled[agent]).flatMap((agent) => {
    const accounts = (list?.instances ?? []).filter(
      (entry) => entry.harness === agent,
    );
    return accounts.length > 1
      ? accounts.map((account) => ({ agent, account }))
      : [{ agent, account: null as HarnessInstance | null }];
  });
}
