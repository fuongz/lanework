import { Fragment, useState } from "react";
import type { ReportDay, TokenDayRow } from "#/../shared/reports";
import { SegmentedControl } from "#/components/shared/common/segmented-control";
import { TerminalKindIcon } from "#/components/shared/terminal/terminal-kind-icon";
import { cn } from "#/lib/utils";
import {
  AGENT_COLOR,
  DailyAreaChart,
  gray,
  HarnessBreakdown,
  ShareBar,
  StatRow,
  StatTile,
} from "./reports-view.charts";
import { APPROXIMATE_HINT, UNKNOWN_MODEL_HINT } from "./reports-view.cost";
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
  type CsvCell,
  costByModel,
  dailyByAgent,
  formatCompact,
  formatDay,
  formatUsd,
  formatWhole,
  OUTSIDE_LANEWORK,
  sumCost,
  sumTokens,
  type TokenSums,
  toCsv,
  tokensByDay,
  tokensByModel,
  tokensByProject,
  UNKNOWN_MODEL,
} from "./reports-view.utils";

type View = "model" | "day" | "project";

const OUTSIDE_HINT =
  "Conversations started in a folder no project here holds. They count in every total.";

const SUM_HEADER = ["Uncached input", "Output", "Cached input", "Total"];

function sumCells(sums: TokenSums): CsvCell[] {
  return [sums.input, sums.output, sums.cached, sums.total];
}

/** Uncached input, output, cached and total: the columns every view ends with. */
function SumCells({ sums, strong }: { sums: TokenSums; strong?: boolean }) {
  return (
    <>
      <td className={TD_NUM}>{formatCompact(sums.input)}</td>
      <td className={TD_NUM}>{formatCompact(sums.output)}</td>
      <td className={TD_NUM}>{formatCompact(sums.cached)}</td>
      <td className={cn(TD_NUM, strong && "font-medium")}>
        <HintLabel hint={`${formatWhole(sums.total)} tokens`}>
          {formatCompact(sums.total)}
        </HintLabel>
      </td>
    </>
  );
}

function SumHeaders() {
  return (
    <>
      <th scope="col" className={TH_NUM}>
        Uncached input
      </th>
      <th scope="col" className={TH_NUM}>
        Output
      </th>
      <th scope="col" className={TH_NUM}>
        Cached input
      </th>
      <th scope="col" className={TH_NUM}>
        Total
      </th>
    </>
  );
}

function TotalRow({ sums, span = 1 }: { sums: TokenSums; span?: number }) {
  return (
    <tr className="bg-muted/40 font-medium">
      <th scope="row" colSpan={span} className={cn(TD, "text-left")}>
        Total
      </th>
      <SumCells sums={sums} strong />
    </tr>
  );
}

/**
 * Tokens (PD-13): by harness and model, by day, or by project, with input,
 * output and cached apart. Unknown model and Outside Lanework are rows of
 * their own and count in the totals (D25).
 */
export function TokensSection({
  rows,
  days,
  allProjects,
  projectName,
  fileStem,
}: {
  rows: TokenDayRow[];
  days: ReportDay[];
  allProjects: boolean;
  projectName: (slug: string) => string;
  fileStem: string;
}) {
  const [chosen, setChosen] = useState<View>("model");
  // "By project" exists only on the all-projects page.
  const view: View = chosen === "project" && !allProjects ? "model" : chosen;
  const total = sumTokens(rows);
  const cost = sumCost(rows);
  const harnesses = costByModel(rows);
  const daily = dailyByAgent(
    rows,
    days,
    (row) => row.input + row.output + row.cached,
  );
  const options = [
    { value: "model" as const, label: "By model" },
    { value: "day" as const, label: "By day" },
    ...(allProjects
      ? [{ value: "project" as const, label: "By project" }]
      : []),
  ];

  const byModel = view === "model" ? tokensByModel(rows) : [];
  const byDay = view === "day" ? tokensByDay(rows, days) : [];
  const byProject = view === "project" ? tokensByProject(rows) : [];
  const maxDay = Math.max(1, ...byDay.map((entry) => entry.sums.total));

  const csv = () => {
    if (view === "day")
      return toCsv(
        ["Day", ...SUM_HEADER],
        byDay.map(({ day, sums }) => [day, ...sumCells(sums)]),
      );
    if (view === "project")
      return toCsv(
        ["Project", ...SUM_HEADER],
        byProject.map(({ project, sums }) => [
          project === null ? OUTSIDE_LANEWORK : projectName(project),
          ...sumCells(sums),
        ]),
      );
    return toCsv(
      ["Harness", "Model", ...SUM_HEADER],
      byModel.flatMap(({ agent, models }) =>
        models.map(({ model, sums }) => [
          AGENT_NAMES[agent],
          model ?? UNKNOWN_MODEL,
          ...sumCells(sums),
        ]),
      ),
    );
  };

  return (
    <ReportSection
      id="reports-tokens"
      title="Tokens"
      hint="Read from Claude Code, Codex and OpenCode transcripts on this Mac. Uncached input includes cache writes."
      controls={
        rows.length > 0 && (
          <>
            <SegmentedControl<View>
              label="Group tokens"
              value={view}
              options={options}
              onChange={setChosen}
            />
            <ExportCsvButton
              filename={`tokens-by-${view}-${fileStem}.csv`}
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
          <StatRow>
            <StatTile
              label="Processed tokens"
              hint={`${formatWhole(total.total)} tokens`}
              value={formatCompact(total.total)}
            />
            <StatTile
              label="Cached input"
              value={formatCompact(total.cached)}
            />
            <StatTile
              label="Uncached input"
              hint="Input not read from the cache. Claude Code's includes its cache writes."
              value={formatCompact(total.input)}
            />
            <StatTile label="Output" value={formatCompact(total.output)} />
            <StatTile
              label="Cache savings"
              hint={APPROXIMATE_HINT}
              value={cost.savings > 0 ? formatUsd(cost.savings) : "—"}
            />
          </StatRow>
          <div className="border-t px-5 py-4">
            <ShareBar
              title="Tokens by type"
              format={formatCompact}
              segments={[
                {
                  key: "input",
                  label: "Uncached input",
                  value: total.input,
                  color: gray(55),
                },
                {
                  key: "cached",
                  label: "Cache read",
                  value: total.cached,
                  color: gray(30),
                },
                {
                  key: "output",
                  label: "Output",
                  value: total.output,
                  color: gray(85),
                },
              ]}
            />
          </div>
          <div className="@container border-t">
            <div className="grid min-w-0 gap-8 px-5 py-5 @3xl:grid-cols-[17rem_minmax(0,1fr)]">
              <HarnessBreakdown
                hero={formatCompact(total.total)}
                heroNote="Processed tokens"
                format={formatCompact}
                entries={harnesses.map(({ agent, sums }) => ({
                  agent,
                  value: sums.tokens,
                  detail:
                    sums.usd > 0 ? (
                      <HintLabel hint={APPROXIMATE_HINT}>
                        ≈{formatUsd(sums.usd)}
                      </HintLabel>
                    ) : undefined,
                }))}
              />
              <DailyAreaChart
                title="Daily processed tokens"
                days={days}
                format={formatCompact}
                series={daily.map((entry) => ({
                  key: entry.agent,
                  label: AGENT_NAMES[entry.agent],
                  color: AGENT_COLOR[entry.agent],
                  values: entry.values,
                }))}
              />
            </div>
          </div>
          <table className="w-full min-w-[640px] border-t text-left">
            <thead className="border-b">
              <tr>
                <th scope="col" className={TH}>
                  {view === "day"
                    ? "Day"
                    : view === "project"
                      ? "Project"
                      : "Model"}
                </th>
                {view === "day" && (
                  <th scope="col" className={cn(TH, "w-[18%]")}>
                    <span className="sr-only">Share of the busiest day</span>
                  </th>
                )}
                <SumHeaders />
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
                      <SumCells sums={sums} strong />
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
                        <SumCells sums={modelSums} />
                      </tr>
                    ))}
                  </Fragment>
                ))}
              {view === "day" &&
                byDay.map(({ day, sums }) => (
                  <tr
                    key={day}
                    className={cn(sums.total === 0 && "text-muted-foreground")}
                  >
                    <th
                      scope="row"
                      className={cn(TD, "font-normal whitespace-nowrap")}
                    >
                      {formatDay(day)}
                    </th>
                    <td className={TD}>
                      <Meter percent={(sums.total / maxDay) * 100} />
                    </td>
                    <SumCells sums={sums} />
                  </tr>
                ))}
              {view === "project" &&
                byProject.map(({ project, sums }) => (
                  <tr key={project ?? ""}>
                    <th
                      scope="row"
                      className={cn(
                        TD,
                        "font-normal",
                        project === null && "text-muted-foreground italic",
                      )}
                    >
                      {project === null ? (
                        <HintLabel hint={OUTSIDE_HINT}>
                          {OUTSIDE_LANEWORK}
                        </HintLabel>
                      ) : (
                        projectName(project)
                      )}
                    </th>
                    <SumCells sums={sums} />
                  </tr>
                ))}
              <TotalRow sums={total} span={view === "day" ? 2 : 1} />
            </tbody>
          </table>
        </>
      )}
    </ReportSection>
  );
}
