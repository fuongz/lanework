import { useState } from "react";
import type { LocDayRow, ReportDay } from "#/../shared/reports";
import { SegmentedControl } from "#/components/shared/common/segmented-control";
import { cn } from "#/lib/utils";
import {
  DailyAreaChart,
  formatShare,
  gray,
  StatRow,
  StatTile,
} from "./reports-view.charts";
import {
  DayCalendar,
  ExportCsvButton,
  ReportSection,
  SectionEmpty,
  TD,
  TD_NUM,
  TH,
  TH_NUM,
} from "./reports-view.parts";
import {
  type CsvCell,
  formatCompact,
  formatDay,
  formatWhole,
  type LocSums,
  locByDay,
  locByProject,
  sumLoc,
  toCsv,
} from "./reports-view.utils";

type View = "day" | "project";

const LOC_HEADER = [
  "Added by agents",
  "Removed by agents",
  "Added by you",
  "Removed by you",
  "Commits",
  "Commits by agents",
];

function locCells(sums: LocSums): CsvCell[] {
  return [
    sums.agentAdded,
    sums.agentRemoved,
    sums.userAdded,
    sums.userRemoved,
    sums.commits,
    sums.agentCommits,
  ];
}

/** The agents' share of the lines added, or null when none were. */
const agentShare = (sums: LocSums) =>
  sums.added === 0 ? null : (sums.agentAdded / sums.added) * 100;

/** "+610 −90", green and red, or a dash for a day with nothing. */
function Delta({ added, removed }: { added: number; removed: number }) {
  if (added === 0 && removed === 0)
    return <span className="text-muted-foreground">—</span>;
  return (
    <span className="inline-flex gap-1.5">
      <span className="text-emerald-600 dark:text-emerald-400">
        +{formatWhole(added)}
      </span>
      <span className="text-rose-600 dark:text-rose-400">
        −{formatWhole(removed)}
      </span>
    </span>
  );
}

/** Agents' lines then yours, as one bar, with the agents' share beside it. */
function ShareBar({ sums }: { sums: LocSums }) {
  const share = agentShare(sums);
  if (share === null) return <span className="text-muted-foreground">—</span>;
  return (
    <span className="flex items-center justify-end gap-2">
      <span
        aria-hidden="true"
        className="bg-foreground/15 flex h-1 w-20 overflow-hidden rounded-full"
      >
        <span
          className="bg-foreground/55 block h-full"
          style={{ width: `${share}%` }}
        />
      </span>
      <span className="w-9">{formatShare(share)}</span>
    </span>
  );
}

function LocCells({ sums }: { sums: LocSums }) {
  return (
    <>
      <td className={TD_NUM}>
        <Delta added={sums.agentAdded} removed={sums.agentRemoved} />
      </td>
      <td className={TD_NUM}>
        <Delta added={sums.userAdded} removed={sums.userRemoved} />
      </td>
      <td className={TD_NUM}>
        {sums.commits === 0 ? (
          <span className="text-muted-foreground">—</span>
        ) : (
          `${sums.agentCommits} of ${sums.commits}`
        )}
      </td>
      <td className={TD_NUM}>
        <ShareBar sums={sums} />
      </td>
    </>
  );
}

/**
 * Lines of code (PD-13/D10): what was committed each day, the agents' part
 * (commits with a Claude or Codex Co-Authored-By trailer) apart from yours.
 * Uncommitted work is not counted.
 */
export function LocSection({
  rows,
  days,
  allProjects,
  projectName,
  fileStem,
}: {
  rows: LocDayRow[];
  days: ReportDay[];
  allProjects: boolean;
  projectName: (slug: string) => string;
  fileStem: string;
}) {
  const [chosen, setChosen] = useState<View>("day");
  const view: View = allProjects ? chosen : "day";
  const total = sumLoc(rows);
  const share = agentShare(total);
  const daily = locByDay(rows, days).reverse();
  const byDay = view === "day" ? locByDay(rows, days) : [];
  const byProject = view === "project" ? locByProject(rows) : [];

  const csv = () =>
    view === "project"
      ? toCsv(
          ["Project", ...LOC_HEADER],
          byProject.map(({ project, sums }) => [
            projectName(project),
            ...locCells(sums),
          ]),
        )
      : toCsv(
          ["Day", ...LOC_HEADER],
          byDay.map(({ day, sums }) => [day, ...locCells(sums)]),
        );

  return (
    <ReportSection
      id="reports-loc"
      title="Lines of code"
      hint="Lines committed in the project's folder on this Mac. The agents' are those of commits with a Claude or Codex Co-Authored-By trailer; yours are the rest. Work not yet committed is not counted."
      controls={
        rows.length > 0 && (
          <>
            {allProjects && (
              <SegmentedControl<View>
                label="Group lines"
                value={view}
                options={[
                  { value: "day", label: "By day" },
                  { value: "project", label: "By project" },
                ]}
                onChange={setChosen}
              />
            )}
            <ExportCsvButton
              filename={`lines-by-${view}-${fileStem}.csv`}
              build={csv}
            />
          </>
        )
      }
    >
      {rows.length === 0 ? (
        <SectionEmpty title="No commits in these days" />
      ) : (
        <>
          <StatRow>
            <StatTile
              label="Added"
              value={
                <span className="text-emerald-600 dark:text-emerald-400">
                  +{formatWhole(total.added)}
                </span>
              }
            />
            <StatTile
              label="Removed"
              value={
                <span className="text-rose-600 dark:text-rose-400">
                  −{formatWhole(total.removed)}
                </span>
              }
            />
            <StatTile label="Commits" value={formatWhole(total.commits)} />
            <StatTile
              label="By agents"
              value={`${formatWhole(total.agentCommits)} of ${formatWhole(total.commits)}`}
            />
            <StatTile
              label="Agents' share"
              hint="Of the lines added, those in commits with an agent's trailer."
              value={share === null ? "—" : formatShare(share)}
            />
          </StatRow>
          <div className="border-t px-5 py-5">
            <DailyAreaChart
              title="Lines added per day"
              days={days}
              format={(value) => formatWhole(Math.round(value))}
              formatTick={formatCompact}
              series={[
                {
                  key: "agents",
                  label: "Agents",
                  color: gray(85),
                  values: daily.map((entry) => entry.sums.agentAdded),
                },
                {
                  key: "you",
                  label: "You",
                  color: gray(55),
                  values: daily.map((entry) => entry.sums.userAdded),
                },
              ]}
            />
          </div>
          {view === "day" ? (
            <DayCalendar
              items={byDay.map(({ day, sums }) => ({
                day,
                value: sums.added,
                primary:
                  sums.commits === 0 ? "—" : `+${formatCompact(sums.added)}`,
                valueLabel:
                  sums.commits === 0
                    ? "No commits"
                    : `+${formatCompact(sums.added)} lines, ${sums.commits} ${sums.commits === 1 ? "commit" : "commits"}`,
                secondary:
                  sums.commits > 0
                    ? `${formatWhole(sums.commits)} ${sums.commits === 1 ? "commit" : "commits"}`
                    : undefined,
                tooltip:
                  sums.commits > 0 ? (
                    <span className="flex flex-col gap-0.5 tabular-nums">
                      <span className="font-medium">{formatDay(day)}</span>
                      <span>
                        Agents: +{formatCompact(sums.agentAdded)} / -
                        {formatCompact(sums.agentRemoved)}
                      </span>
                      <span>
                        You: +{formatCompact(sums.userAdded)} / -
                        {formatCompact(sums.userRemoved)}
                      </span>
                      <span>
                        Commits: {formatWhole(sums.agentCommits)} /{" "}
                        {formatWhole(sums.commits)}
                      </span>
                    </span>
                  ) : undefined,
              }))}
            />
          ) : (
            <table className="w-full min-w-[640px] border-t text-left">
              <thead className="border-b">
                <tr>
                  <th scope="col" className={TH}>
                    Project
                  </th>
                  <th scope="col" className={TH_NUM}>
                    Agents
                  </th>
                  <th scope="col" className={TH_NUM}>
                    You
                  </th>
                  <th scope="col" className={TH_NUM}>
                    Commits by agents
                  </th>
                  <th scope="col" className={TH_NUM}>
                    Agents' share
                  </th>
                </tr>
              </thead>
              <tbody className="divide-border divide-y">
                {byProject.map(({ project, sums }) => (
                  <tr key={project}>
                    <th scope="row" className={cn(TD, "font-normal")}>
                      {projectName(project)}
                    </th>
                    <LocCells sums={sums} />
                  </tr>
                ))}
                <tr className="bg-muted/40 font-medium">
                  <th scope="row" className={cn(TD, "text-left")}>
                    Total
                  </th>
                  <LocCells sums={total} />
                </tr>
              </tbody>
            </table>
          )}
        </>
      )}
    </ReportSection>
  );
}
