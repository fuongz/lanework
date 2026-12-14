// The chain ledger (BE-36/D8): an append-only JSONL file beside the chains
// file, one line per settled round and per settled chain.
//
// NOTE: The chains file keeps CHAINS_MAX chains and each step's latest
// session only, so a round's history is gone from it soon. The ledger is
// never trimmed and never rewritten; a line that cannot be written is
// logged and dropped, because a chain must not fail on its own bookkeeping.
//
// Nothing here imports Electron.

import { appendFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";

/** One settled round of a loop: its check's result and the sessions it used. */
export interface LedgerRound {
  v: 1;
  type: "round";
  chainId: string;
  taskId: string | null;
  round: number;
  /** The check's exit code; -1 when it could not run. */
  exitCode: number;
  /** Open findings; 0 for a pass or a tool error. */
  findings: number;
  keysHash: string;
  /** Every step session this round started, in order. */
  sessionIds: string[];
  startedAt: number;
  endedAt: number;
}

/** One settled chain (passed, failed, stopped or capped). */
export interface LedgerChain {
  v: 1;
  type: "chain";
  chainId: string;
  taskId: string | null;
  status: string;
  /** The rounds it ran. */
  rounds: number;
  /** Every session of every round. */
  sessionIds: string[];
  /** Its last check's exit code, or null before any. */
  exitCode: number | null;
  findings: number;
  keysHash: string;
  reason: string | null;
  startedAt: number;
  endedAt: number;
}

export type LedgerEntry = LedgerRound | LedgerChain;

export class ChainLedger {
  private writing: Promise<void> = Promise.resolve();

  constructor(readonly file: string) {}

  /** Append one line, after any line before it; never throws. */
  append(entry: LedgerEntry): Promise<void> {
    const line = `${JSON.stringify(entry)}\n`;
    this.writing = this.writing
      .catch(() => {})
      .then(async () => {
        await mkdir(dirname(this.file), { recursive: true });
        await appendFile(this.file, line, { mode: 0o600 });
      });
    return this.writing.catch((error: unknown) =>
      console.error("Unable to write the chain ledger", error),
    );
  }
}
