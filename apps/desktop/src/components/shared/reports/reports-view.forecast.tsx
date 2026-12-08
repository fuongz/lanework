import { Alert02Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { AgentMark } from "#/components/shared/agents/agent-mark";
import { useForecastTargets } from "#/hooks/use-usage-history";
import { clamp, usageTone } from "#/lib/agent-usage";
import {
  formatRate,
  formatTime,
  headline,
  quotaName,
  shortfallText,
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

interface Row {
  key: string;
  agent: ForecastAgent;
  account: HarnessInstance | null;
  /** Antigravity's quota group; null for the harnesses with one quota. */
  group: AntigravityQuotaGroup | null;
  window: ForecastWindow;
  outlook: UsageOutlook;
}

/** Used, pace and reset, spaced apart: the island panel's three rows. */
function Facts({ row, now }: { row: Row; now: number }) {
  const { outlook, window } = row;
  const used = clamp(outlook.usedPercent);
  return (
    <dl className="text-muted-foreground flex flex-wrap gap-x-4 gap-y-0.5 text-xs tabular-nums">
      <div className="flex gap-1">
        <dt>Used</dt>
        <dd className={cn("text-foreground", usageTone(used).text)}>
          {Math.round(used)}%
        </dd>
      </div>
      <div className="flex gap-1">
        <dt>Pace</dt>
        <dd className="text-foreground">
          {outlook.pace
            ? formatRate(
                outlook.pace.ratePercentPerHour,
                outlook.pace.rateKind,
                window,
              )
            : "not measured yet"}
        </dd>
      </div>
      <div className="flex gap-1">
        <dt>Resets</dt>
        <dd className="text-foreground">{formatTime(outlook.resetsAt, now)}</dd>
      </div>
    </dl>
  );
}

/** One window's sentence: when it runs out, or that it lasts. */
function OutlookRow({ row, now }: { row: Row; now: number }) {
  const { agent, account, group, window, outlook } = row;
  const { pace } = outlook;
  // Runs out before the reset: the island's own sentence, with no margin
  // and no floor on use, since nothing here interrupts anyone.
  const short =
    pace && pace.exhaustAt !== null && pace.shortByMs !== null
      ? pace.shortByMs > 0
        ? { exhaustAt: pace.exhaustAt, shortByMs: pace.shortByMs }
        : null
      : null;
  const title = short
    ? headline(agent, account, window, short, now, group)
    : pace
      ? `${quotaName(agent, account, window, group)} lasts until it resets`
      : quotaName(agent, account, window, group);
  const detail = short
    ? shortfallText(short, now)
    : pace
      ? "At this pace it runs out after the reset, if at all."
      : "Too few readings in this window to measure a pace yet.";
  return (
    <li
      className="flex items-start gap-3 px-4 py-3"
      data-testid="reports-quota-outlook"
      data-outlook={short ? "runs-out" : pace ? "lasts" : "unknown"}
    >
      <span className="mt-0.5 grid size-4 shrink-0 place-items-center">
        {short ? (
          <HugeiconsIcon
            icon={Alert02Icon}
            className="text-tone-amber size-4"
            strokeWidth={2}
            aria-label="May run out"
          />
        ) : (
          <AgentMark kind={agent} className="size-3.5" />
        )}
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex min-w-0 flex-col gap-0.5">
          <p className="text-[13px] font-medium">{title}</p>
          <p className="text-muted-foreground text-xs">{detail}</p>
        </div>
        <Facts row={row} now={now} />
      </div>
    </li>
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
    <section aria-label="Quota now" className="border-b">
      <h3 className="text-muted-foreground border-b px-4 py-2 text-[11px] font-medium">
        Now
      </h3>
      <ul className="divide-border divide-y">
        {rows.map((row) => (
          <OutlookRow key={row.key} row={row} now={now} />
        ))}
      </ul>
    </section>
  );
}
