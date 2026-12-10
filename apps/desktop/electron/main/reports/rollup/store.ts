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

/** One `report_day` row as the migration reads and writes it. */
interface ReportDayRow {
  day: string;
  project: string;
  agent: string;
  model: string;
  instance: string;
  input: number;
  output: number;
  cached: number;
  cost: number | null;
}

/** What the UUID-to-slug migration changed. */
export interface SlugMigrationResult {
  /** Days whose rows changed, for the page to reload. */
  days: string[];
  /** Rows summed into a row that already had their slug. */
  merged: number;
  /** Antigravity `report_source.state` values rewritten. */
  states: number;
}

const emptyBucket = (bucket: Bucket): boolean =>
  bucket[0] === 0 && bucket[1] === 0 && bucket[2] === 0 && !bucket[3];

/** Sum two rows' cost: unknown only while both are. */
const addCost = (a: number | null, b: number | null): number | null =>
  a === null ? b : b === null ? a : a + b;

/** Sum `by` into `now`, the way `Ledger.bump` does. */
function sumBucket(now: Bucket | undefined, by: Bucket): Bucket {
  const at = now ?? [0, 0, 0, null];
  return [at[0] + by[0], at[1] + by[1], at[2] + by[2], addCost(at[3], by[3])];
}

function parseFileState(text: string | null): FileState | null {
  if (!text) return null;
  try {
    const value = JSON.parse(text) as FileState;
    return value &&
      typeof value === "object" &&
      Array.isArray(value.strings) &&
      value.entries &&
      value.buckets
      ? value
      : null;
  } catch {
    return null;
  }
}

/**
 * One source's state with its project UUIDs moved onto their slugs, or null
 * when it names no slug it knows. Entries keep their numbers; buckets that
 * meet on the same key are summed, so nothing is lost or counted twice.
 */
function rewriteFileState(
  state: FileState,
  resolver: ProjectResolver,
): FileState | null {
  const slugOf = (project: string): string | null =>
    isUuid(project) ? resolver.slugOfUuid(project) : null;
  const mapped =
    state.strings.some((text) => slugOf(text) !== null) ||
    Object.keys(state.buckets).some(
      (key) => slugOf(splitBucketKey(key)[1]) !== null,
    );
  if (!mapped) return null;

  // Rebuild `strings` without duplicates, and remember where each old index
  // went: entries point at them by index.
  const strings: string[] = [];
  const at = new Map<string, number>();
  const moved = new Map<number, number>();
  for (const [index, text] of state.strings.entries()) {
    const next = slugOf(text) ?? text;
    let kept = at.get(next);
    if (kept === undefined) {
      kept = strings.push(next) - 1;
      at.set(next, kept);
    }
    moved.set(index, kept);
  }
  const entries: LedgerState["entries"] = {};
  for (const [id, entry] of Object.entries(state.entries))
    entries[id] = [
      moved.get(entry[0]) ?? entry[0],
      moved.get(entry[1]) ?? entry[1],
      moved.get(entry[2]) ?? entry[2],
      entry[3],
      entry[4],
      entry[5],
      entry[6],
      entry[7],
    ];
  const buckets: LedgerState["buckets"] = {};
  for (const [key, values] of Object.entries(state.buckets)) {
    const [day, project, model] = splitBucketKey(key);
    const next = bucketKey(day, slugOf(project) ?? project, model);
    const summed = sumBucket(buckets[next], values);
    if (emptyBucket(summed)) delete buckets[next];
    else buckets[next] = summed;
  }
  return { ...state, strings, entries, buckets };
}

/**
 * Move Antigravity's rows off the project UUID and onto its slug, the key
 * every other agent and the page use. Reports filtered by slug used to miss
 * Antigravity's tokens because `report_day.project` held the board UUID.
 *
 * Safe to run on every scan: it finds nothing to move once the UUIDs are
 * gone (a UUID it cannot resolve is left alone), and the move is one
 * transaction. A row that already has the slug in its key is summed with the
 * moved one, so a migration never adds or drops a number.
 */
export function migrateAntigravityProjectSlugs(
  db: SqlDatabase,
  resolver: ProjectResolver,
): SlugMigrationResult {
  const result: SlugMigrationResult = { days: [], merged: 0, states: 0 };
  const days = new Set<string>();
  const rows = db
    .prepare(
      `SELECT day, project, agent, model, instance, input, output, cached, cost_usd
         FROM report_day
        WHERE agent = 'antigravity'`,
    )
    .all();
  const kept = new Map<string, ReportDayRow>();
  let moved = false;
  for (const raw of rows) {
    const row: ReportDayRow = {
      day: String(raw.day),
      project: String(raw.project),
      agent: String(raw.agent),
      model: String(raw.model),
      instance: String(raw.instance),
      input: Number(raw.input),
      output: Number(raw.output),
      cached: Number(raw.cached),
      cost: raw.cost_usd === null ? null : Number(raw.cost_usd),
    };
    const slug = isUuid(row.project) ? resolver.slugOfUuid(row.project) : null;
    if (slug && slug !== row.project) {
      row.project = slug;
      moved = true;
    }
    const key = JSON.stringify([
      row.day,
      row.project,
      row.agent,
      row.model,
      row.instance,
    ]);
    const found = kept.get(key);
    if (!found) {
      kept.set(key, row);
      continue;
    }
    found.input += row.input;
    found.output += row.output;
    found.cached += row.cached;
    found.cost = addCost(found.cost, row.cost);
    result.merged += 1;
    moved = true;
    days.add(row.day);
  }

  const rewrites: { path: string; state: string }[] = [];
  const sources = db
    .prepare(
      "SELECT path, state FROM report_source WHERE agent = 'antigravity'",
    )
    .all();
  for (const raw of sources) {
    const state = parseFileState(
      typeof raw.state === "string" ? raw.state : null,
    );
    if (!state) continue;
    const next = rewriteFileState(state, resolver);
    if (!next) continue;
    rewrites.push({ path: String(raw.path), state: JSON.stringify(next) });
    result.states += 1;
  }

  if (!moved && rewrites.length === 0) return result;
  inTransaction(db, () => {
    if (moved) {
      db.prepare("DELETE FROM report_day WHERE agent = 'antigravity'").run();
      const insert = db.prepare(
        `INSERT INTO report_day
           (day, project, agent, model, instance, input, output, cached, cost_usd)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const row of kept.values()) {
        insert.run(
          row.day,
          row.project,
          row.agent,
          row.model,
          row.instance,
          row.input,
          row.output,
          row.cached,
          row.cost,
        );
        days.add(row.day);
      }
    }
    const update = db.prepare(
      "UPDATE report_source SET state = ? WHERE path = ?",
    );
    for (const rewrite of rewrites) update.run(rewrite.state, rewrite.path);
  });
  result.days = [...days].sort();
  return result;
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
