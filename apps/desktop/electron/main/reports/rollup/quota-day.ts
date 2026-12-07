// The daily quota snapshot: per rate window, the day's highest reading and
// its last one. Written from the readings the forecast already takes, so it
// starts at install and cannot be backfilled.
import { reportDay } from "../../../../shared/reports";
import { appDb } from "../../app-db/db";
import { emitReportsChanged } from "./events";

/**
 * Fold one reading into its local day's row.
 *
 * Best-effort: a database that cannot be written costs the snapshot, never
 * the caller's forecast.
 *
 * @param at When the provider took the reading, epoch ms.
 * @param instance The account's id; null for the default.
 */
export function recordQuotaDay(
  agent: string,
  instance: string | null,
  window: string,
  percent: number,
  at: number,
): void {
  if (!Number.isFinite(percent) || !Number.isFinite(at)) return;
  const day = reportDay(at);
  try {
    // `end_percent` follows the newest reading, so a late older one cannot
    // overwrite it; `peak` and `samples` take every reading.
    appDb()
      .prepare(
        `INSERT INTO report_quota_day
           (day, agent, instance, "window", peak_percent, end_percent, samples, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 1, ?)
         ON CONFLICT(day, agent, instance, "window") DO UPDATE SET
           peak_percent = MAX(peak_percent, excluded.peak_percent),
           end_percent = CASE WHEN excluded.updated_at >= updated_at
             THEN excluded.end_percent ELSE end_percent END,
           samples = samples + 1,
           updated_at = MAX(updated_at, excluded.updated_at)`,
      )
      .run(day, agent, instance ?? "", window, percent, percent, at);
  } catch (error) {
    console.error("Could not record the quota snapshot", error);
    return;
  }
  emitReportsChanged({ days: [day] });
}
