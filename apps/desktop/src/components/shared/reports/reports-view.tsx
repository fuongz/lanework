import {
  Calendar03Icon,
  ChartHistogramIcon,
  Loading03Icon,
  Refresh01Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useNavigate, useParams, useSearch } from "@tanstack/react-router";
import { useState } from "react";
import {
  DEFAULT_REPORT_PRESET,
  daysBetween,
  isReportDay,
  presetRange,
  REPORT_RETENTION_DAYS,
  type ReportDay,
  type ReportPreset,
  type ReportsResponse,
  reportDay,
  shiftDay,
} from "#/../shared/reports";
import { ErrorState } from "#/components/shared/common/error-state";
import { SegmentedControl } from "#/components/shared/common/segmented-control";
import { ListSkeleton } from "#/components/shared/loading/skeletons";
import {
  WINDOW_TITLE,
  WindowTitlebar,
} from "#/components/shared/navigation/window-titlebar";
import { SettingsHeading } from "#/components/shared/settings/settings-page";
import { Button } from "#/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "#/components/ui/dialog";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "#/components/ui/empty";
import { Input } from "#/components/ui/input";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "#/components/ui/tooltip";
import { useClock } from "#/hooks/use-clock";
import {
  DEFAULT_REPORT_SECTION,
  type ReportSectionKey,
} from "#/lib/reports-search";
import { cn } from "#/lib/utils";
import { useBoard } from "#/stores/board";
import { SERIES_SCOPE } from "./reports-view.charts";
import { CostSection } from "./reports-view.cost";
import { useReports } from "./reports-view.data";
import { LocSection } from "./reports-view.loc";
import { HintLabel } from "./reports-view.parts";
import { QuotaSection } from "./reports-view.quota";
import { TokensSection } from "./reports-view.tokens";
import { formatDay, WEEKLY_LOOKBACK_DAYS } from "./reports-view.utils";

const PRESET_OPTIONS: readonly { value: ReportPreset; label: string }[] = [
  { value: "day", label: "Today" },
  { value: "week", label: "7 days" },
  { value: "month", label: "30 days" },
  { value: "custom", label: "Custom" },
];

const SECTION_OPTIONS: readonly { value: ReportSectionKey; label: string }[] = [
  { value: "cost", label: "Cost" },
  { value: "tokens", label: "Tokens" },
  { value: "quota", label: "Quota" },
  { value: "code", label: "Code" },
];

/** A project's Reports page (PD-13/D7): that project's numbers only. */
export function ReportsPage() {
  const { slug } = useParams({ from: "/_app/w/$slug/reports" });
  // A new project starts on the default window, not the last one's.
  return <ReportsView key={slug} project={slug} frame="page" />;
}

/**
 * Settings → Reports (PD-13/D7): every project's numbers, Outside Lanework
 * included. The same view as a project's page, with no project.
 */
export function ReportsSettingsPage() {
  return <ReportsView project={null} frame="settings" />;
}

/** Reports in a modal dialog, opened from the bottom bar. */
export function ReportsDialog({
  open,
  onOpenChange,
  project,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  project: string | null;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[85vh] min-h-0 flex-col gap-0 overflow-hidden p-0 sm:max-w-4xl">
        {open && (
          <ReportsView
            key={project ?? "all"}
            project={project}
            frame="dialog"
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

/** "Updated 4m ago", from the last finished scan. */
function scannedText(at: number | null, now: number): string | null {
  if (at === null) return null;
  const minutes = Math.max(0, Math.floor((now - at) / 60_000));
  if (minutes === 0) return "Updated just now";
  if (minutes < 60) return `Updated ${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `Updated ${hours}h ago`;
  return `Updated ${Math.floor(hours / 24)}d ago`;
}

/** ⟳: rescans now instead of waiting for the background tick. */
function ScanButton({
  scanning,
  onScan,
}: {
  scanning: boolean;
  onScan: () => void;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            variant="ghost"
            size="icon"
            aria-label="Scan again"
            aria-busy={scanning}
            disabled={scanning}
            onClick={onScan}
          />
        }
      >
        <HugeiconsIcon
          icon={Refresh01Icon}
          strokeWidth={2}
          className={cn(scanning && "animate-spin motion-reduce:animate-none")}
        />
      </TooltipTrigger>
      <TooltipContent>Scan again</TooltipContent>
    </Tooltip>
  );
}

/**
 * The Reports page (PD-13): cost at API prices, tokens by harness and model,
 * quota per instance per day, and lines of code per day, the agents' apart
 * from yours, over a window of days, one section at a time. Every number is
 * read from what the app already has; none comes from a model.
 */
function ReportsView({
  project,
  frame,
}: {
  /** The project's slug, or null for every project. */
  project: string | null;
  /**
   * `page`: a project's page, with its own header and scroller. `settings`:
   * inside Settings, which draws the breadcrumb and scrolls. `dialog`: inside
   * `ReportsDialog`, with local section state and a scrollable body.
   */
  frame: "page" | "settings" | "dialog";
}) {
  const now = useClock();
  const today = reportDay(now);
  const oldest = shiftDay(today, 1 - REPORT_RETENTION_DAYS);
  const [preset, setPreset] = useState<ReportPreset>(DEFAULT_REPORT_PRESET);
  const [custom, setCustom] = useState(() =>
    presetRange("week", reportDay(Date.now())),
  );
  const range = preset === "custom" ? custom : presetRange(preset, today);
  const days = daysBetween(range.from, range.to);
  // A weekly window's use on the first day on screen is that day's end
  // minus the last reading before it in the same window, so the read reaches
  // back that far; only the quota rows use those days, and the span stays
  // inside the cap.
  const lookbackFrom = shiftDay(range.from, -WEEKLY_LOOKBACK_DAYS);
  const spanFloor = shiftDay(range.to, 1 - REPORT_RETENTION_DAYS);
  const fetchFrom = lookbackFrom > spanFloor ? lookbackFrom : spanFloor;
  const reports = useReports({ project, from: fetchFrom, to: range.to });
  const projects = useBoard((state) => state.projects);
  const projectName = (slug: string) =>
    projects.find((entry) => entry.slug === slug)?.name ?? slug;

  const choosePreset = (next: ReportPreset) => {
    // Custom starts from the window on screen, to be nudged from there.
    if (next === "custom" && preset !== "custom") setCustom(range);
    setPreset(next);
  };
  const setFrom = (value: string) => {
    if (!isReportDay(value) || value < oldest || value > today) return;
    setCustom((current) => ({
      from: value,
      to: current.to < value ? value : current.to,
    }));
  };
  const setTo = (value: string) => {
    if (!isReportDay(value) || value < oldest || value > today) return;
    setCustom((current) => ({
      from: current.from > value ? value : current.from,
      to: value,
    }));
  };

  const [localSection, setLocalSection] = useState<ReportSectionKey>(
    DEFAULT_REPORT_SECTION,
  );
  const { section: routeSection = DEFAULT_REPORT_SECTION } = useSearch({
    strict: false,
  });
  const navigate = useNavigate();
  const section = frame === "dialog" ? localSection : routeSection;
  const chooseSection = (next: ReportSectionKey) => {
    if (frame === "dialog") {
      setLocalSection(next);
      return;
    }
    void navigate({
      to: ".",
      search: (current: Record<string, unknown>) => ({
        ...current,
        section: next === DEFAULT_REPORT_SECTION ? undefined : next,
      }),
      replace: true,
    });
  };

  const data = reports.data;
  const status = data?.status ?? null;
  const updated = scannedText(status?.scannedAt ?? null, now);
  const fileStem = `${project ?? "all-projects"}-${range.from}-to-${range.to}`;

  const scan = () => void reports.scan();
  // The window and the section: the page header's right side, as t3code's
  // Usage bar has them.
  const switches = (
    <div className="flex shrink-0 items-center gap-2">
      <SegmentedControl<ReportPreset>
        label="Report window"
        value={preset}
        options={PRESET_OPTIONS}
        onChange={choosePreset}
      />
      <SegmentedControl<ReportSectionKey>
        label="Report section"
        semantics="tabs"
        value={section}
        options={SECTION_OPTIONS}
        onChange={chooseSection}
      />
      <ScanButton scanning={reports.scanning} onScan={scan} />
    </div>
  );
  const content = (
    <>
      <div className="flex min-h-7 min-w-0 flex-wrap items-center gap-x-4 gap-y-2 px-1 text-xs">
        {preset === "custom" ? (
          <div className="flex items-center gap-2">
            <Input
              type="date"
              aria-label="From"
              className="h-7 w-36 tabular-nums"
              value={custom.from}
              min={oldest}
              max={today}
              onChange={(event) => setFrom(event.target.value)}
            />
            <span className="text-muted-foreground">to</span>
            <Input
              type="date"
              aria-label="To"
              className="h-7 w-36 tabular-nums"
              value={custom.to}
              min={oldest}
              max={today}
              onChange={(event) => setTo(event.target.value)}
            />
          </div>
        ) : (
          <span className="font-medium tabular-nums">
            {range.from === range.to
              ? formatDay(range.from)
              : `${formatDay(range.from)} to ${formatDay(range.to)}`}
          </span>
        )}
        {status?.backfilling && (
          <span
            role="status"
            className="text-muted-foreground flex items-center gap-1.5"
          >
            <HugeiconsIcon
              icon={Loading03Icon}
              strokeWidth={2}
              className="size-3.5 animate-spin motion-reduce:animate-none"
            />
            <HintLabel hint="Lanework is still reading your history, so older days may still grow.">
              Reading history
            </HintLabel>
          </span>
        )}
        {updated && (
          <span className="text-muted-foreground ml-auto">{updated}</span>
        )}
      </div>

      <ReportsBody
        reports={reports}
        data={data}
        days={days}
        range={range}
        section={section}
        project={project}
        projectName={projectName}
        fileStem={fileStem}
        onWiden={preset === "month" ? null : () => choosePreset("month")}
      />
    </>
  );

  if (frame === "settings")
    return (
      <div className={cn("flex min-w-0 flex-col gap-5", SERIES_SCOPE)}>
        <div className="flex flex-col gap-2.5">
          <SettingsHeading
            title="Reports"
            description="Every project, conversations outside Lanework included."
            actions={switches}
          />
        </div>
        {content}
      </div>
    );

  if (frame === "dialog")
    return (
      <div className={cn("flex min-h-0 min-w-0 flex-1 flex-col", SERIES_SCOPE)}>
        <DialogHeader className="border-border shrink-0 flex-row flex-wrap items-center justify-between gap-2 border-b px-5 py-3 pr-11">
          <DialogTitle className="flex items-center">
            Reports
            {project !== null && (
              <span className="text-muted-foreground ml-2 font-normal">
                {projectName(project)}
              </span>
            )}
          </DialogTitle>
          {switches}
        </DialogHeader>
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
          <div className="flex w-full min-w-0 flex-col gap-4 px-5 py-4">
            {content}
          </div>
        </div>
      </div>
    );

  return (
    <div className={cn("flex min-h-0 min-w-0 flex-1 flex-col", SERIES_SCOPE)}>
      <WindowTitlebar className="justify-between">
        <h1 className={WINDOW_TITLE}>
          Reports
          {project !== null && (
            <span className="text-muted-foreground ml-2 font-normal">
              {projectName(project)}
            </span>
          )}
        </h1>
        {switches}
      </WindowTitlebar>
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
        <div className="flex w-full min-w-0 flex-col gap-4 px-5 pt-1 pb-10">
          {content}
        </div>
      </div>
    </div>
  );
}

const SECTION_NAMES: Record<ReportSectionKey, string> = {
  cost: "Cost",
  tokens: "Tokens",
  quota: "Quota",
  code: "Code",
};

function ReportsBody({
  reports,
  data,
  days,
  range,
  section,
  project,
  projectName,
  fileStem,
  onWiden,
}: {
  reports: ReturnType<typeof useReports>;
  data: ReportsResponse | null;
  days: ReportDay[];
  /** The days on screen; `data` reaches further back for the quota. */
  range: { from: ReportDay; to: ReportDay };
  section: ReportSectionKey;
  project: string | null;
  projectName: (slug: string) => string;
  fileStem: string;
  /** Show the last 30 days instead; null when that is the window already. */
  onWiden: (() => void) | null;
}) {
  if (!data && reports.error)
    return (
      <ErrorState
        title="Could not read the reports"
        message={reports.error}
        onRetry={reports.reload}
      />
    );
  if (!data)
    return <ListSkeleton label="Reading reports" rows={10} icon={false} />;

  const shown = <T extends { day: ReportDay }>(rows: T[]) =>
    rows.filter((row) => row.day >= range.from && row.day <= range.to);
  const tokens = shown(data.tokens);
  const quota = shown(data.quota);
  const loc = shown(data.loc);
  const nothing = tokens.length === 0 && quota.length === 0 && loc.length === 0;
  if (nothing)
    return (
      <Empty className="py-16">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <HugeiconsIcon icon={ChartHistogramIcon} strokeWidth={1.8} />
          </EmptyMedia>
          <EmptyTitle>
            {data.status.backfilling
              ? "Reading your history"
              : "Nothing to report in these days"}
          </EmptyTitle>
          <EmptyDescription>
            {data.status.backfilling
              ? "Days appear here as Lanework reads them."
              : "Try a longer window, or scan again."}
          </EmptyDescription>
        </EmptyHeader>
        <EmptyContent className="flex-row justify-center gap-2">
          {onWiden && (
            <Button size="sm" variant="outline" onClick={onWiden}>
              <HugeiconsIcon
                icon={Calendar03Icon}
                strokeWidth={1.8}
                data-icon="inline-start"
                aria-hidden="true"
              />
              Show 30 days
            </Button>
          )}
          <Button
            size="sm"
            variant="outline"
            disabled={reports.scanning}
            onClick={() => void reports.scan()}
          >
            <HugeiconsIcon
              icon={Refresh01Icon}
              strokeWidth={1.8}
              data-icon="inline-start"
              aria-hidden="true"
            />
            {reports.scanning ? "Scanning…" : "Scan again"}
          </Button>
        </EmptyContent>
      </Empty>
    );

  return (
    <div
      aria-busy={reports.reading}
      className={cn(
        "flex min-w-0 flex-col gap-4 transition-opacity duration-150",
        reports.reading && "opacity-60",
      )}
    >
      {reports.error && (
        <p role="alert" className="text-tone-amber px-1 text-xs">
          {reports.error} Showing the last numbers read.
        </p>
      )}
      <div role="tabpanel" aria-label={SECTION_NAMES[section]}>
        {section === "cost" && (
          <CostSection rows={tokens} days={days} fileStem={fileStem} />
        )}
        {section === "tokens" && (
          <TokensSection
            rows={tokens}
            days={days}
            allProjects={project === null}
            projectName={projectName}
            fileStem={fileStem}
          />
        )}
        {section === "quota" && (
          <QuotaSection
            // The strip's page offset belongs to one range: on a new range,
            // remount so it opens on the newest week instead of a stale page.
            key={`${range.from}-to-${range.to}`}
            rows={quota}
            lookback={data.quota.filter((row) => row.day < range.from)}
            days={days}
            quotaSince={data.status.quotaSince}
            fileStem={fileStem}
          />
        )}
        {section === "code" && (
          <LocSection
            rows={loc}
            days={days}
            allProjects={project === null}
            projectName={projectName}
            fileStem={fileStem}
          />
        )}
      </div>
    </div>
  );
}
