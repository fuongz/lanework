// What the scanners share. Pure types, no Node and no Electron.
import type { LedgerState } from "./ledger";

/** What a scanner needs from the scan around it. */
export interface ScanContext {
  /** The project slug a folder is in, or "". */
  project(cwd: string | null | undefined): string;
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
}
