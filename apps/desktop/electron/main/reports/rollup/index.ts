// Reports' daily rollup (PD-13, W1): keeps report_day and report_quota_day
// in app.sqlite current from the CLIs' transcripts and the usage history.
// Never calls an LLM.
//
// - Tokens: a background scan (a few minutes apart, and `refreshReports`)
//   reads the transcripts on from their cursors; the first one is the
//   backfill.
// - Quota: written as the forecast records its readings (`quota-day.ts`),
//   so it only exists from install on.
import type { ReportsStatus } from "../../../../shared/reports";
import { appDb } from "../../app-db/db";
import { getSetting, setSetting } from "../../app-db/settings";
import { emitReportsChanged, onReportsChanged } from "./events";
import { appSources } from "./homes";
import { appProjectResolver } from "./projects";
import { runScan } from "./scan";

export {
  type AntigravityTurnUsage,
  recordAntigravityTurn,
} from "./antigravity";
export { onReportsChanged };

/** Between background scans. */
const TICK_MS = 4 * 60_000;
/** After start, so the scan does not compete with the window opening. */
const FIRST_SCAN_DELAY_MS = 20_000;

interface RollupSetting {
  /** The first full scan has finished. */
  backfilled: boolean;
  scannedAt: number | null;
}

const checkSetting = (raw: unknown): RollupSetting => {
  const value = (raw && typeof raw === "object" ? raw : {}) as Record<
    string,
    unknown
  >;
  return {
    backfilled: value.backfilled === true,
    scannedAt: typeof value.scannedAt === "number" ? value.scannedAt : null,
  };
};

const readSetting = () =>
  getSetting("reports", checkSetting, { backfilled: false, scannedAt: null });

let timer: NodeJS.Timeout | null = null;
let first: NodeJS.Timeout | null = null;
let running: Promise<ReportsStatus> | null = null;
let stopping = false;
/** The same resolver the live turn path maps a project id with. */
const projects = appProjectResolver;

/** Start the background scan (first run backfills); idempotent. */
export function startReportsRollup(): void {
  if (timer || first) return;
  stopping = false;
  first = setTimeout(() => {
    first = null;
    void refreshReports();
  }, FIRST_SCAN_DELAY_MS);
  first.unref();
  timer = setInterval(() => void refreshReports(), TICK_MS);
  timer.unref();
}

/** Stop the scan at quit; a scan going on stops at its next file. */
export function stopReportsRollup(): void {
  stopping = true;
  if (timer) clearInterval(timer);
  if (first) clearTimeout(first);
  timer = null;
  first = null;
}

/** Scan now; resolves once that scan (or the one already running) ends. */
export function refreshReports(): Promise<ReportsStatus> {
  if (running) return running;
  running = scan().finally(() => {
    running = null;
  });
  return running;
}

async function scan(): Promise<ReportsStatus> {
  try {
    const before = readSetting();
    const result = await runScan({
      db: appDb(),
      sources: appSources,
      projects,
      now: Date.now,
      stopped: () => stopping,
    });
    if (result.complete) {
      setSetting("reports", {
        backfilled: true,
        scannedAt: Date.now(),
      } satisfies RollupSetting);
      // The first scan says nothing of which days it touched.
      if (!before.backfilled) emitReportsChanged({ days: null });
      else if (result.days.length > 0)
        emitReportsChanged({ days: result.days });
    }
  } catch (error) {
    console.error("Reports: the scan failed", error);
  }
  return reportsStatus();
}

/** Where the rollup stands. */
export function reportsStatus(): ReportsStatus {
  const setting = readSetting();
  let quotaSince: string | null = null;
  try {
    const row = appDb()
      .prepare("SELECT MIN(day) AS day FROM report_quota_day")
      .get();
    quotaSince = typeof row?.day === "string" ? row.day : null;
  } catch {
    // No database: no snapshot to speak of.
  }
  return {
    backfilling: !setting.backfilled,
    scannedAt: setting.scannedAt,
    quotaSince,
  };
}
