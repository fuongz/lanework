// One scan of everything the rollup reads: lists the transcripts, skips the
// unchanged, reads the rest on from their cursor and applies the increments.
//
// - A file is a unit: its read, its rows' increments and its cursor commit
//   in one transaction, so a crash leaves the rows and the cursor agreeing.
// - A file that shrank, or one never seen, is read from its start; what an
//   earlier read put in the rows is taken back first (its `buckets`), so a
//   rewrite replaces instead of adding.
// - Yields between files; never calls an LLM.
import { join } from "node:path";
import {
  REPORT_RETENTION_DAYS,
  reportDay,
  shiftDay,
} from "../../../../shared/reports";
import type { SqlDatabase } from "../../../local-store/driver";
import { scanClaudeFile } from "./claude";
import { scanCodexFile } from "./codex";
import { type Candidate, candidates, look, type Sources } from "./homes";
import type { Bucket } from "./ledger";
import { scanOpencode } from "./opencode";
import type { ProjectResolver } from "./projects";
import {
  applyDeltas,
  loadSources,
  loadState,
  prune,
  saveSource,
} from "./store";
import type { FileState, ScanContext } from "./types";

export interface ScanDeps {
  db: SqlDatabase;
  sources: () => Promise<Sources>;
  projects: ProjectResolver;
  now: () => number;
  /** True once the scan should stop at its next file. */
  stopped: () => boolean;
}

export interface ScanResult {
  /** False when it was stopped before it listed everything. */
  complete: boolean;
  /** The days whose rows changed. */
  days: string[];
  /** Files read this scan. */
  read: number;
}

const yieldNow = () => new Promise<void>((done) => setImmediate(done));

function parseState(text: string | null): FileState | null {
  if (!text) return null;
  try {
    const value = JSON.parse(text) as FileState;
    return value && typeof value === "object" && value.entries && value.buckets
      ? value
      : null;
  } catch {
    return null;
  }
}

/** Run `body` as one transaction. */
function inTransaction<T>(db: SqlDatabase, body: () => T): T {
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

/** The rows' increments that take an earlier read's contribution back out. */
function takeBack(state: FileState): Map<string, Bucket> {
  const out = new Map<string, Bucket>();
  for (const [key, [input, output, cached, cost]] of Object.entries(
    state.buckets,
  ))
    out.set(key, [-input, -output, -cached, cost === null ? null : -cost]);
  return out;
}

/** A scan over `deps`. */
export async function runScan(deps: ScanDeps): Promise<ScanResult> {
  const { db } = deps;
  const today = reportDay(deps.now());
  const cutoffDay = shiftDay(today, -REPORT_RETENTION_DAYS);
  const days = new Set<string>();
  let read = 0;

  await deps.projects.refresh();
  const sources = await deps.sources();
  const known = loadSources(db);
  const list = await candidates(sources.homes);
  const cutoffMs = Date.now() - REPORT_RETENTION_DAYS * 86_400_000;

  for (const candidate of list) {
    if (deps.stopped()) return { complete: false, days: [...days], read };
    await yieldNow();
    const seen = await look(candidate.path);
    if (!seen || seen.mtime < cutoffMs) continue;
    const prior = known.get(candidate.path);
    if (prior && prior.size === seen.size && prior.mtime === seen.mtime)
      continue;
    try {
      await scanFile(deps, candidate, seen, prior, cutoffDay, days);
      read += 1;
    } catch (error) {
      console.error(`Reports: could not read ${candidate.path}`, error);
    }
  }

  if (sources.opencodeDir && !deps.stopped()) {
    try {
      if (await scanOpencodeSource(deps, sources.opencodeDir, cutoffDay, days))
        read += 1;
    } catch (error) {
      console.error("Reports: could not read OpenCode's database", error);
    }
  }
  if (deps.stopped()) return { complete: false, days: [...days], read };

  inTransaction(db, () => prune(db, today, REPORT_RETENTION_DAYS));
  return { complete: true, days: [...days].sort(), read };
}

async function scanFile(
  deps: ScanDeps,
  candidate: Candidate,
  seen: { size: number; mtime: number },
  prior: { offset: number } | undefined,
  cutoffDay: string,
  days: Set<string>,
): Promise<void> {
  const { db } = deps;
  const ctx: ScanContext = {
    project: (cwd) => deps.projects.of(cwd),
    cutoffDay,
    fallbackDay: reportDay(seen.mtime),
  };
  const priorState = prior ? parseState(loadState(db, candidate.path)) : null;
  // A state that cannot be read cannot be taken back, so reading the file
  // again would count it twice: its rows are left as they are.
  if (prior && !priorState) return;
  // A shorter file was replaced: read it from its start.
  const fresh = !prior || seen.size < prior.offset;
  const from = fresh ? 0 : (prior?.offset ?? 0);
  const state = fresh ? null : priorState;
  const scan = candidate.agent === "claude" ? scanClaudeFile : scanCodexFile;
  const done = await scan(candidate.path, from, state, ctx);
  const text = JSON.stringify(done.state);
  inTransaction(db, () => {
    const touched = new Set<string>();
    if (fresh && priorState)
      for (const day of applyDeltas(
        db,
        candidate.agent,
        candidate.instance,
        takeBack(priorState),
      ))
        touched.add(day);
    for (const day of applyDeltas(
      db,
      candidate.agent,
      candidate.instance,
      done.ledger.deltas,
    ))
      touched.add(day);
    saveSource(
      db,
      {
        path: candidate.path,
        agent: candidate.agent,
        instance: candidate.instance,
        size: seen.size,
        mtime: seen.mtime,
        offset: done.offset,
        state: text,
      },
      deps.now(),
    );
    for (const day of touched) days.add(day);
  });
}

/** OpenCode has no file to size: its cursor is the newest `time_updated`. */
async function scanOpencodeSource(
  deps: ScanDeps,
  dataDir: string,
  cutoffDay: string,
  days: Set<string>,
): Promise<boolean> {
  const { db } = deps;
  const path = join(dataDir, "opencode.db");
  const prior = loadSources(db).get(path);
  const state = prior ? parseState(loadState(db, path)) : null;
  const ctx: ScanContext = {
    project: (cwd) => deps.projects.of(cwd),
    cutoffDay,
    fallbackDay: reportDay(deps.now()),
  };
  const done = await scanOpencode(
    dataDir,
    state ? (prior?.offset ?? 0) : 0,
    state,
    ctx,
  );
  if (!done) return false;
  inTransaction(db, () => {
    for (const day of applyDeltas(db, "opencode", "", done.ledger.deltas))
      days.add(day);
    saveSource(
      db,
      {
        path,
        agent: "opencode",
        instance: "",
        size: 0,
        mtime: 0,
        offset: done.cursor,
        state: JSON.stringify(done.state),
      },
      deps.now(),
    );
  });
  return true;
}
