import { Fragment, useState } from "react";
import type { ReportDay, TokenDayRow } from "#/../shared/reports";
import { SegmentedControl } from "#/components/shared/common/segmented-control";
import { TerminalKindIcon } from "#/components/shared/terminal/terminal-kind-icon";
import { cn } from "#/lib/utils";
import {
  AGENT_COLOR,
  DailyAreaChart,
  HarnessBreakdown,
  StatRow,
  StatTile,
} from "./reports-view.charts";
import {
  ExportCsvButton,
  HintLabel,
  Meter,
  ReportSection,
  SectionEmpty,
  TD,
  TD_NUM,
  TH,
  TH_NUM,
} from "./reports-view.parts";
import {
  AGENT_NAMES,
  type CostSums,
  type CsvCell,
  costByDay,
  costByModel,
  dailyByAgent,
  formatCompact,
  formatDay,
  formatShortDay,
  formatUsd,
  formatUsdShort,
  formatWhole,
  rowCost,
  sumCost,
  toCsv,
  UNKNOWN_MODEL,
} from "./reports-view.utils";

/** What the dollars are (FE-177/D3's words): the API's price, not a bill. */
export const APPROXIMATE_HINT =
  "What these tokens would cost on the API, not what a subscription bills. Claude Code and Codex are priced from their tokens with Lanework's price table, Anthropic's and OpenAI's published rates; Claude's cache writes at the input rate, so a little under. OpenCode's cost is as its transcripts report it. Models without a known price are left out.";

export const UNKNOWN_MODEL_HINT =
  "The transcript named no model. Its tokens still count in every total.";

type View = "model" | "day";

/** Cost and savings for the CSV: empty, not 0, when nothing was priced. */
function moneyCells(sums: CostSums): CsvCell[] {
  if (sums.usd === 0 && sums.unpricedTokens === sums.tokens)
    return [null, null];
  return [Number(sums.usd.toFixed(4)), Number(sums.savings.toFixed(4))];
}

/** A cost, a dash with no price, or a lower bound marked "+". */
function CostCell({ sums }: { sums: CostSums }) {
  if (sums.usd === 0 && sums.unpricedTokens > 0)
    return (
      <HintLabel hint="No known price for this model, so it is left out of the cost.">
        <span className="text-muted-foreground">—</span>
      </HintLabel>
    );
  if (sums.unpricedTokens === 0) return formatUsd(sums.usd);
  return (
    <HintLabel
      hint={`${formatCompact(sums.unpricedTokens)} tokens have no known price and are left out, so the real cost is higher.`}
    >
      {formatUsd(sums.usd)}+
    </HintLabel>
  );
}

function Savings({ value }: { value: number }) {
  return value > 0 ? (
    formatUsd(value)
  ) : (
    <span className="text-muted-foreground">—</span>
  );
}

/**
 * Cost (PD-13): what the window's tokens would cost at API prices, the
 * harnesses' parts of it day by day, what the prompt cache saved, and the
 * table by model or by day. Priced with the app's own table
 * (`lib/session-cost`), never a second one.
 */
export function CostSection({
  rows,
  days,
  fileStem,
}: {
  rows: TokenDayRow[];
  days: ReportDay[];
  fileStem: string;
}) {
  const [view, setView] = useState<View>("model");
  const total = sumCost(rows);
  const byModel = costByModel(rows);
  const byDay = costByDay(rows, days);
  const daily = dailyByAgent(rows, days, (row) => rowCost(row).usd ?? 0);
  const priciest = byDay.reduce<(typeof byDay)[number] | null>(
    (best, entry) => (entry.sums.usd > (best?.sums.usd ?? 0) ? entry : best),
    null,
  );
  const maxDay = Math.max(0.01, ...byDay.map((entry) => entry.sums.usd));
  const hasPrice = total.usd > 0;

  const csv = () =>
    view === "day"
      ? toCsv(
          [
            "Day",
            "Tokens",
            "Unpriced tokens",
            "Approx. cost (USD)",
            "Cache savings (USD)",
          ],
          byDay.map(({ day, sums }) => [
            day,
            sums.tokens,
            sums.unpricedTokens,
            ...moneyCells(sums),
          ]),
        )
      : toCsv(
          [
            "Harness",
            "Model",
            "Tokens",
            "Unpriced tokens",
            "Approx. cost (USD)",
            "Cache savings (USD)",
          ],
          byModel.flatMap(({ agent, models }) =>
            models.map(({ model, sums }) => [
              AGENT_NAMES[agent],
              model ?? UNKNOWN_MODEL,
              sums.tokens,
              sums.unpricedTokens,
              ...moneyCells(sums),
            ]),
          ),
        );

  return (
    <ReportSection
      id="reports-cost"
      title="Cost"
      hint={APPROXIMATE_HINT}
      controls={
        rows.length > 0 && (
          <>
            <SegmentedControl<View>
              label="Group cost"
              value={view}
              options={[
                { value: "model", label: "By model" },
                { value: "day", label: "By day" },
              ]}
              onChange={setView}
            />
            <ExportCsvButton
              filename={`cost-by-${view}-${fileStem}.csv`}
              build={csv}
            />
          </>
        )
      }
    >
      {rows.length === 0 ? (
        <SectionEmpty title="No tokens in these days" />
      ) : (
        <>
          <div className="@container border-b">
            <div className="grid min-w-0 gap-8 px-5 py-5 @3xl:grid-cols-[17rem_minmax(0,1fr)]">
              <HarnessBreakdown
                hero={hasPrice ? formatUsd(total.usd) : "—"}
                heroNote={
                  <HintLabel hint={APPROXIMATE_HINT}>
                    Approximate, at API prices
                  </HintLabel>
                }
                format={formatUsd}
                entries={byModel.map(({ agent, sums }) => ({
                  agent,
                  value: sums.usd,
                  detail: <span>{formatCompact(sums.tokens)} tokens</span>,
                  unpriced: sums.usd === 0 && sums.unpricedTokens > 0,
                  amount:
                    sums.usd === 0 && sums.unpricedTokens > 0 ? (
                      <HintLabel hint="No known price for its models, so it is left out of the cost.">
                        <span className="text-muted-foreground">—</span>
                      </HintLabel>
                    ) : undefined,
                }))}
              />
              {hasPrice ? (
                <DailyAreaChart
                  title="Daily cost"
                  days={days}
                  format={formatUsd}
                  formatTick={formatUsdShort}
                  series={daily
                    .filter((entry) => entry.total > 0)
                    .map((entry) => ({
                      key: entry.agent,
                      label: AGENT_NAMES[entry.agent],
                      color: AGENT_COLOR[entry.agent],
                      values: entry.values,
                    }))}
                />
              ) : (
                <SectionEmpty title="No priced tokens in these days" />
              )}
            </div>
          </div>
          <StatRow>
            <StatTile
              label="Cache savings"
              hint="Cache reads priced at the input rate minus at the cache-read rate, for models with a known price."
              value={hasPrice ? formatUsd(total.savings) : "—"}
            />
            <StatTile
              label="Per day"
              hint="The cost spread evenly over the days of the window."
              value={hasPrice ? formatUsd(total.usd / days.length) : "—"}
            />
            <StatTile
              label="Priciest day"
              value={priciest ? formatShortDay(priciest.day) : "—"}
            />
            {total.reportedUsd > 0 && (
              <StatTile
                label="Reported"
                hint="Of the cost, what transcripts gave themselves (OpenCode). The rest is priced from tokens."
                value={formatUsd(total.reportedUsd)}
              />
            )}
            <StatTile
              label="Unpriced tokens"
              hint="Tokens of models without a known price: counted everywhere else, left out of the cost."
              value={formatCompact(total.unpricedTokens)}
            />
          </StatRow>
          <table className="w-full min-w-[560px] border-t text-left">
            <thead className="border-b">
              <tr>
                <th scope="col" className={TH}>
                  {view === "day" ? "Day" : "Model"}
                </th>
                {view === "day" && (
                  <th scope="col" className={cn(TH, "w-[22%]")}>
                    <span className="sr-only">Share of the priciest day</span>
                  </th>
                )}
                <th scope="col" className={TH_NUM}>
                  Tokens
                </th>
                <th scope="col" className={TH_NUM}>
                  Cache savings
                </th>
                <th scope="col" className={TH_NUM}>
                  Cost
                </th>
              </tr>
            </thead>
            <tbody className="divide-border divide-y">
              {view === "model" &&
                byModel.map(({ agent, sums, models }) => (
                  <Fragment key={agent}>
                    <tr>
                      <th scope="rowgroup" className={cn(TD, "font-medium")}>
                        <span className="flex items-center gap-2">
                          <TerminalKindIcon
                            kind={agent}
                            className="size-3.5 shrink-0"
                          />
                          {AGENT_NAMES[agent]}
                        </span>
                      </th>
                      <td className={cn(TD_NUM, "font-medium")}>
                        {formatCompact(sums.tokens)}
                      </td>
                      <td className={cn(TD_NUM, "font-medium")}>
                        <Savings value={sums.savings} />
                      </td>
                      <td className={cn(TD_NUM, "font-medium")}>
                        <CostCell sums={sums} />
                      </td>
                    </tr>
                    {models.map(({ model, sums: modelSums }) => (
                      <tr key={model ?? ""}>
                        <th
                          scope="row"
                          className={cn(
                            TD,
                            "pl-10! font-normal",
                            model === null && "text-muted-foreground italic",
                          )}
                        >
                          {model ?? (
                            <HintLabel hint={UNKNOWN_MODEL_HINT}>
                              {UNKNOWN_MODEL}
                            </HintLabel>
                          )}
                        </th>
                        <td className={TD_NUM}>
                          {formatCompact(modelSums.tokens)}
                        </td>
                        <td className={TD_NUM}>
                          <Savings value={modelSums.savings} />
                        </td>
                        <td className={TD_NUM}>
                          <CostCell sums={modelSums} />
                        </td>
                      </tr>
                    ))}
                  </Fragment>
                ))}
              {view === "day" &&
                byDay.map(({ day, sums }) => (
                  <tr
                    key={day}
                    className={cn(sums.tokens === 0 && "text-muted-foreground")}
                  >
                    <th
                      scope="row"
                      className={cn(TD, "font-normal whitespace-nowrap")}
                    >
                      {formatDay(day)}
                    </th>
                    <td className={TD}>
                      <Meter percent={(sums.usd / maxDay) * 100} />
                    </td>
                    <td className={TD_NUM}>
                      {sums.tokens === 0 ? "—" : formatCompact(sums.tokens)}
                    </td>
                    <td className={TD_NUM}>
                      <Savings value={sums.savings} />
                    </td>
                    <td className={TD_NUM}>
                      {sums.tokens === 0 ? "—" : <CostCell sums={sums} />}
                    </td>
                  </tr>
                ))}
              <tr className="bg-muted/40 font-medium">
                <th
                  scope="row"
                  colSpan={view === "day" ? 2 : 1}
                  className={cn(TD, "text-left")}
                >
                  Total
                </th>
                <td className={TD_NUM}>
                  <HintLabel hint={`${formatWhole(total.tokens)} tokens`}>
                    {formatCompact(total.tokens)}
                  </HintLabel>
                </td>
                <td className={TD_NUM}>
                  <Savings value={total.savings} />
                </td>
                <td className={TD_NUM}>
                  <CostCell sums={total} />
                </td>
              </tr>
            </tbody>
          </table>
        </>
      )}
    </ReportSection>
  );
}
