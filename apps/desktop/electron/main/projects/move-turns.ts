// What a move to the cloud asks of the chat engine (FE-122, FE-121/D9).
//
// The conversation feature registers itself here; the move only reads. This
// file is the seam because `projects/index.ts` may not import
// `conversation/index.ts` (and the conversation feature already imports
// projects).
//
// NOTE: Nothing here stops a turn. The move waits for running turns before
// its cutover and lets idle processes go after it, so the next turn starts
// a process with the cloud board's binding. A turn that runs keeps the
// binding it started with.
//
// Electron-free, like the move it serves (`sync-to-cloud.ts`).

export interface ProjectTurns {
  /** How many chat turns run now in the projects keyed `keys` (their ids). */
  running(keys: readonly string[]): number;
  /**
   * Let the idle agent processes of `keys` go, so their next turn starts
   * a new one, which picks the board's binding again (`mcp-binding.ts`).
   * A process running a turn goes once that turn ends.
   */
  rebind(keys: readonly string[]): Promise<void>;
}

let turns: ProjectTurns | null = null;

/** Called once by the conversation feature, when its engines exist. */
export function watchProjectTurns(next: ProjectTurns): void {
  turns = next;
}

/** The registered watcher, or null before the conversation feature runs. */
export function projectTurns(): ProjectTurns | null {
  return turns;
}

/**
 * Wait until no chat turn runs in `keys`, polling every `everyMs`.
 *
 * @param onCount Told each new count, 0 included once at the end.
 * @throws The signal's reason when it is aborted first.
 */
export async function waitForTurns(
  watch: Pick<ProjectTurns, "running"> | null,
  keys: readonly string[],
  options: {
    signal?: AbortSignal;
    onCount?: (count: number) => void;
    everyMs?: number;
  } = {},
): Promise<void> {
  if (!watch) return;
  let last = -1;
  for (;;) {
    if (options.signal?.aborted) throw options.signal.reason;
    const count = watch.running(keys);
    if (count !== last) {
      last = count;
      options.onCount?.(count);
    }
    if (count === 0) return;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(done, options.everyMs ?? 500);
      function done() {
        options.signal?.removeEventListener("abort", aborted);
        resolve();
      }
      function aborted() {
        clearTimeout(timer);
        reject(options.signal?.reason);
      }
      options.signal?.addEventListener("abort", aborted, { once: true });
    });
  }
}
