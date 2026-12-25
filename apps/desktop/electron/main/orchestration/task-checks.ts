// A finished worker's check commands (FE-191): the ones its proposal named
// and the user approved, run in the worker's checkout one after another.
//
// - Every command runs, also after one failed: the lead hears it all at once.
// - What it reports is the command's own exit status, never a reading of it.
// - A command runs what the worker may have written (a package script, a
//   test), so it gets the worker's git guard (BE-35).
// - The output kept is its last lines, credentials removed. The whole of it
//   is in a file only while the command runs.
//
// Nothing here imports Electron.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CheckRun } from "../../../shared/orchestration";
import { runInCheckout, tailOf } from "./worktree-setup";

/** How long one command may take. */
export const CHECK_TIMEOUT_MS = 10 * 60_000;
/** The most of a command's output a task keeps, in characters. */
const OUTPUT_MAX = 2_000;

/** Commands not run yet. */
export const waitingRuns = (commands: readonly string[]): CheckRun[] =>
  commands.map((command) => ({
    command,
    state: "waiting",
    exit: null,
    ms: null,
    output: "",
  }));

async function runOne(
  command: string,
  tree: string,
  timeoutMs: number,
  signal: AbortSignal,
): Promise<CheckRun> {
  const run: CheckRun = {
    command,
    state: "failed",
    exit: null,
    ms: null,
    output: "",
  };
  // Outside the checkout: it must not become one of the worker's files.
  const dir = await mkdtemp(join(tmpdir(), "lanework-check-"));
  const log = join(dir, "output.log");
  try {
    const { status, killed, ms } = await runInCheckout(command, {
      tree,
      log,
      timeoutMs,
      signal,
      guarded: true,
    });
    return {
      ...run,
      ms,
      exit: killed ? null : status,
      state: killed ?? (status === 0 ? "passed" : "failed"),
      output: (await tailOf(log)).slice(-OUTPUT_MAX),
    };
  } catch (error) {
    return {
      ...run,
      output: `Could not run: ${error instanceof Error ? error.message : String(error)}`,
    };
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * Run `commands` in `tree`. Never throws: one that cannot start has failed,
 * with no exit status. Once `signal` aborts, the running one is killed and
 * no other starts.
 *
 * @param onChange Told each time a command starts or ends.
 */
export async function runTaskChecks({
  commands,
  tree,
  signal,
  timeoutMs = CHECK_TIMEOUT_MS,
  onChange,
}: {
  commands: readonly string[];
  tree: string;
  signal: AbortSignal;
  timeoutMs?: number;
  onChange: (runs: CheckRun[]) => void;
}): Promise<CheckRun[]> {
  let runs = waitingRuns(commands);
  const set = (at: number, run: CheckRun) => {
    runs = runs.map((entry, index) => (index === at ? run : entry));
    onChange(runs);
  };
  for (const [at, run] of runs.entries()) {
    if (signal.aborted) break;
    set(at, { ...run, state: "running" });
    set(
      at,
      await runOne(run.command, tree, timeoutMs, signal).catch((error) => ({
        ...run,
        state: "failed" as const,
        output: `Could not run: ${String(error)}`,
      })),
    );
  }
  return runs;
}
