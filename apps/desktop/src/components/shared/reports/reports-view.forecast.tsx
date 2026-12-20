import { AgentMark } from "#/components/shared/agents/agent-mark";
import { useForecastTargets } from "#/hooks/use-usage-history";
import { clamp, usageTone } from "#/lib/agent-usage";
import {
  formatRate,
  formatTime,
  shortfallText,
  whose,
} from "#/lib/usage-forecast-text";
import { cn } from "#/lib/utils";
import type { HarnessInstance } from "../../../../shared/accounts";
import {
  ANTIGRAVITY_QUOTA_GROUPS,
  type AntigravityQuotaGroup,
  FORECAST_WINDOWS,
  type ForecastAgent,
  type ForecastWindow,
  historyKey,
  outlookOf,
  type UsageHistory,
  type UsageOutlook,
} from "../../../../shared/usage-forecast";
import {
  Meter,
  ReportSection,
  TD,
  TD_NUM,
  TH,
  TH_NUM,
} from "./reports-view.parts";
import { WINDOW_NAMES } from "./reports-view.utils";

interface Row {
  key: string;
  agent: ForecastAgent;
  account: HarnessInstance | null;
  /** Antigravity's quota group; null for the harnesses with one quota. */
  group: AntigravityQuotaGroup | null;
  window: ForecastWindow;
  outlook: UsageOutlook;
}

type HealthKind = "good" | "warning" | "error" | "pending";

function HealthGlyph({ kind }: { kind: HealthKind }) {
  if (kind === "pending") {
    return (
      <svg
        viewBox="0 0 16 16"
        aria-hidden="true"
        className="text-muted-foreground size-4 shrink-0"
        fill="currentColor"
      >
        <circle cx="8" cy="2.5" r="1.05" />
        <circle cx="11.23" cy="3.55" r="1.05" />
        <circle cx="13.23" cy="6.3" r="1.05" />
        <circle cx="13.23" cy="9.7" r="1.05" />
        <circle cx="11.23" cy="12.45" r="1.05" />
        <circle cx="8" cy="13.5" r="1.05" />
        <circle cx="4.77" cy="12.45" r="1.05" />
        <circle cx="2.77" cy="9.7" r="1.05" />
        <circle cx="2.77" cy="6.3" r="1.05" />
        <circle cx="4.77" cy="3.55" r="1.05" />
      </svg>
    );
  }
  if (kind === "good") {
    return (
      <svg
        viewBox="0 0 16 16"
        aria-hidden="true"
        className="text-tone-emerald size-4 shrink-0"
        fill="currentColor"
      >
        <path
          fillRule="evenodd"
          d="M 8 1.5 A 6.5 6.5 0 1 0 8 14.5 A 6.5 6.5 0 1 0 8 1.5 Z M 4.8 8.3 L 5.9 7.2 L 7.3 8.6 L 10.3 5.3 L 11.4 6.4 L 7.3 10.8 Z"
        />
      </svg>
    );
  }
  if (kind === "warning") {
    return (
      <svg
        viewBox="0 0 16 16"
        aria-hidden="true"
        className="text-tone-amber size-4 shrink-0"
        fill="currentColor"
      >
        <path
          fillRule="evenodd"
          d="M 8 1.5 A 6.5 6.5 0 1 0 8 14.5 A 6.5 6.5 0 1 0 8 1.5 Z M 7.1 5.1 A 0.9 0.9 0 0 1 8.9 5.1 L 8.9 8.1 A 0.9 0.9 0 0 1 7.1 8.1 Z M 8 9.95 A 0.95 0.95 0 1 0 8 11.85 A 0.95 0.95 0 1 0 8 9.95 Z"
        />
      </svg>
    );
  }
  return (
    <svg
      viewBox="0 0 16 16"
      aria-hidden="true"
      className="text-tone-rose size-4 shrink-0"
      fill="currentColor"
    >
      <path
        fillRule="evenodd"
        d="M 5.3 1.5 L 10.7 1.5 L 14.5 5.3 L 14.5 10.7 L 10.7 14.5 L 5.3 14.5 L 1.5 10.7 L 1.5 5.3 Z M 8 6.9 L 9.7 5.2 L 10.8 6.3 L 9.1 8 L 10.8 9.7 L 9.7 10.8 L 8 9.1 L 6.3 10.8 L 5.2 9.7 L 6.9 8 L 5.2 6.3 L 6.3 5.2 Z"
      />
    </svg>
  );
}

function healthOf(
  used: number,
  pace: UsageOutlook["pace"],
  short: { exhaustAt: number; shortByMs: number } | null,
  now: number,
): { kind: HealthKind; label: string; reason: string | null } {
  if (used >= 100 || (short && short.exhaustAt <= now)) {
    return {
      kind: "error",
      label: "Exhausted",
      reason: short ? shortfallText(short, now) : "Quota reached 100%",
    };
  }
  if (short) {
    return {
      kind: "warning",
      label: "Warning",
      // One sentence, no separators: the island's shortfall line with its
      // "That is" lead-in dropped, since it now follows a clause.
      reason: `Runs out around ${formatTime(short.exhaustAt, now)}, ${shortfallText(short, now).replace(/^That is /, "")}`,
    };
  }
  if (pace) {
    return {
      kind: "good",
      label: "Good",
      reason: null,
    };
  }
  return {
    kind: "pending",
    label: "Pending",
    reason: null,
  };
}

/** One window's compact row: instance, health + reason, used meter, pace and reset. */
function OutlookRow({ row, now }: { row: Row; now: number }) {
  const { agent, account, group, window, outlook } = row;
  const { pace } = outlook;
  const used = clamp(outlook.usedPercent);
  // Runs out before the reset: the island's own sentence, with no margin
  // and no floor on use, since nothing here interrupts anyone.
  const short =
    pace && pace.exhaustAt !== null && pace.shortByMs !== null
      ? pace.shortByMs > 0
        ? { exhaustAt: pace.exhaustAt, shortByMs: pace.shortByMs }
        : null
      : null;
  const health = healthOf(used, pace, short, now);
  return (
    <tr
      data-testid="reports-quota-outlook"
      // Derived from the health shown beside it, so a window already
      // exhausted never reads as if it lasts.
      data-outlook={
        health.kind === "error" || health.kind === "warning"
          ? "runs-out"
          : health.kind === "good"
            ? "lasts"
            : "unknown"
      }
    >
      <th scope="row" className={cn(TD, "font-normal")}>
        <span className="flex min-w-0 items-center gap-2">
          <AgentMark kind={agent} className="size-3.5 shrink-0" />
          <span className="min-w-0 truncate">
            {whose(agent, account, group)}
          </span>
          <span className="bg-muted text-muted-foreground shrink-0 rounded-md px-1.5 text-[length:calc(11px*var(--lw-font-scale,1))] leading-4">
            {WINDOW_NAMES[window]}
          </span>
        </span>
      </th>
      <td className={TD}>
        <span className="flex min-w-0 items-center gap-2">
          <HealthGlyph kind={health.kind} />
          <span className="text-foreground shrink-0 font-medium">
            {health.label}
          </span>
          {health.reason && (
            <span className="text-muted-foreground truncate text-xs">
              {health.reason}
            </span>
          )}
        </span>
      </td>
      <td className={TD_NUM}>
        <span className="flex items-center justify-end gap-2">
          <Meter percent={used} tone="quota" className="w-12" />
          <span className={cn("w-9 font-medium", usageTone(used).text)}>
            {Math.round(used)}%
          </span>
        </span>
      </td>
      <td className={TD_NUM}>
        {pace ? (
          formatRate(pace.ratePercentPerHour, pace.rateKind, window)
        ) : (
          <span className="text-muted-foreground">—</span>
        )}
      </td>
      <td className={TD_NUM}>{formatTime(outlook.resetsAt, now)}</td>
    </tr>
  );
}

/**
 * Where each account's 5-hour and weekly windows stand now (PD-13), from the
 * same readings and the same arithmetic as the forecast island (FE-181):
 * when one may run out, or that it lasts until its reset, with the used
 * percent, the pace and the reset.
 *
 * The top of the Quota section's card. Draws nothing until a window has a
 * reading that says when it resets.
 */
export function QuotaOutlook({
  history,
  now,
}: {
  /** The usage readings, read once by the Quota section. */
  history: UsageHistory | null;
  now: number;
}) {
  const targets = useForecastTargets();
  const rows: Row[] = targets.flatMap(({ agent, account }) =>
    // Antigravity meters its Gemini and its Claude and GPT models apart.
    (agent === "antigravity" ? [...ANTIGRAVITY_QUOTA_GROUPS] : [null]).flatMap(
      (group) =>
        FORECAST_WINDOWS.flatMap((window) => {
          const key = historyKey(agent, window, account?.id, group);
          const outlook = outlookOf(history?.[key] ?? [], window, now);
          return outlook
            ? [{ key, agent, account, group, window, outlook }]
            : [];
        }),
    ),
  );
  if (rows.length === 0) return null;
  return (
    <ReportSection id="reports-quota-now" title="Quota now">
      <table className="w-full min-w-[640px] text-left">
        <thead className="border-b">
          <tr>
            <th scope="col" className={TH}>
              Instance
            </th>
            <th scope="col" className={TH}>
              Health
            </th>
            <th scope="col" className={TH_NUM}>
              Used
            </th>
            <th scope="col" className={TH_NUM}>
              Pace
            </th>
            <th scope="col" className={TH_NUM}>
              Resets
            </th>
          </tr>
        </thead>
        <tbody className="divide-border divide-y">
          {rows.map((row) => (
            <OutlookRow key={row.key} row={row} now={now} />
          ))}
        </tbody>
      </table>
    </ReportSection>
  );
}
