// The rollup's rows in app.sqlite: the increments a scan applies, the
// sources' cursors, UUID-to-slug migration, and retention.
import { shiftDay } from "../../../../shared/reports";
import type { SqlDatabase } from "../../../local-store/driver";
import { isUuid } from "../../../local-store/ids";
import {
  type Bucket,
  bucketKey,
  type LedgerState,
  splitBucketKey,
} from "./ledger";
import type { ProjectResolver } from "./projects";
import type { FileState } from "./types";

export interface SourceRow {
  path: string;
  agent: string;
  instance: string;
  size: number;
  mtime: number;
  offset: number;
  state: string | null;
}

/** Run `body` as one transaction. */
export function inTransaction<T>(db: SqlDatabase, body: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const out = body();
    db.exec("COMMIT");
    return out;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

/** Every source's cursor, without its (large) state. */
export function loadSources(
  db: SqlDatabase,
): Map<string, Omit<SourceRow, "state">> {
  const rows = db
    .prepare(
      "SELECT path, agent, instance, size, mtime, offset FROM report_source",
    )
    .all();
  return new Map(
    rows.map((row) => [
      String(row.path),
      {
        path: String(row.path),
        agent: String(row.agent),
        instance: String(row.instance),
        size: Number(row.size),
        mtime: Number(row.mtime),
        offset: Number(row.offset),
      },
    ]),
  );
}

/** One source's saved state text, or null. */
export function loadState(db: SqlDatabase, path: string): string | null {
  const row = db
    .prepare("SELECT state FROM report_source WHERE path = ?")
    .get(path);
  return typeof row?.state === "string" ? row.state : null;
}

/**
 * Add `deltas` (negative takes back) to the day rows of one agent and
 * instance. A row never goes below zero.
 *
 * @returns The days whose rows were touched.
 */
export function applyDeltas(
  db: SqlDatabase,
  agent: string,
  instance: string,
  deltas: ReadonlyMap<string, Bucket>,
): Set<string> {
  const days = new Set<string>();
  const upsert = db.prepare(
    `INSERT INTO report_day
       (day, project, agent, model, instance, input, output, cached, cost_usd)
     VALUES (?, ?, ?, ?, ?, MAX(?, 0), MAX(?, 0), MAX(?, 0), MAX(?, 0))
     ON CONFLICT(day, project, agent, model, instance) DO UPDATE SET
       input = MAX(0, input + ?),
       output = MAX(0, output + ?),
       cached = MAX(0, cached + ?),
       cost_usd = CASE
         WHEN ? IS NULL THEN cost_usd
         ELSE MAX(0, COALESCE(cost_usd, 0) + ?) END`,
  );
  for (const [key, [input, output, cached, cost]] of deltas) {
    if (input === 0 && output === 0 && cached === 0 && !cost) continue;
    const [day, project, model] = splitBucketKey(key);
    upsert.run(
      day,
      project,
      agent,
      model,
      instance,
      input,
      output,
      cached,
      cost,
      input,
      output,
      cached,
      cost,
      cost,
    );
    days.add(day);
  }
  return days;
}

/** Save a source's cursor and state. */
export function saveSource(db: SqlDatabase, row: SourceRow, now: number): void {
  db.prepare(
    `INSERT INTO report_source
       (path, agent, instance, size, mtime, offset, state, scanned_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(path) DO UPDATE SET
       agent = excluded.agent, instance = excluded.instance,
       size = excluded.size, mtime = excluded.mtime, offset = excluded.offset,
       state = excluded.state, scanned_at = excluded.scanned_at`,
  ).run(
    row.path,
    row.agent,
    row.instance,
    row.size,
    row.mtime,
    row.offset,
    row.state,
    now,
  );
}

/** Drop rows past retention, and rows that went back to nothing. */
export function prune(
  db: SqlDatabase,
  today: string,
  retentionDays: number,
): void {
  const cutoff = shiftDay(today, -retentionDays);
  const [y, m, d] = cutoff.split("-").map(Number) as [number, number, number];
  const cutoffMs = new Date(y, m - 1, d).getTime();
  db.prepare("DELETE FROM report_day WHERE day < ?").run(cutoff);
  db.prepare("DELETE FROM report_quota_day WHERE day < ?").run(cutoff);
  db.prepare(
    "DELETE FROM report_day WHERE input = 0 AND output = 0 AND cached = 0 AND COALESCE(cost_usd, 0) = 0",
  ).run();
  // A file untouched since before the cutoff holds nothing inside it.
  db.prepare(
    "DELETE FROM report_source WHERE mtime < ? AND agent != 'opencode'",
  ).run(cutoffMs);
}
