// What the scanners share. Pure types, no Node and no Electron.
import type { LedgerState } from "./ledger";

/** What a scanner needs from the scan around it. */
export interface ScanContext {
  /**
   * The project slug a folder (or a recorded project id or slug) belongs to,
   * or "" for Outside Lanework.
   */
  project(cwd: string | null | undefined, project?: string | null): string;
  /** Answers on an earlier day are not counted (retention). */
  cutoffDay: string;
  /** The day for a line with no usable time: the file's own. */
  fallbackDay: string;
}

/** A scanner's own state, kept in `report_source.state`. */
export interface FileState extends LedgerState {
  /** Claude and Codex: the last folder a line named. */
  cwd?: string;
  /** Codex: the model of the turn in progress. */
  model?: string;
  /** Codex: the thread's running total, [input, cached, output]. */
  total?: [number, number, number];
  /**
   * Antigravity's live source: when Lanework first recorded one of the
   * conversation's turns. Its history file's calls from then on are the
   * live rows', so the backfill leaves them out (BE-25).
   */
  liveFirstAt?: number | null;
  /** Antigravity's history file: the live cut it was read with. */
  liveCut?: number | null;
  /** Antigravity's history file: rows whose shape it did not understand. */
  skipped?: number;
}
