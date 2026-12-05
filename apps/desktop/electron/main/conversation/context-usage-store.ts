// The last count of what filled each Claude conversation's window (FE-224),
// as one JSON file under the app's userData, beside the composer settings.
//
// The CLI answers `get_context_usage` only while its process runs, and a
// conversation's process ends: idle, at the warm cap, when the app quits or
// (in development) restarts on every main change. The engine counts as each
// turn ends; this keeps that count so the context popover still has it.
// Nothing here imports Electron.
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import {
  type ContextUsage,
  checkContextUsage,
} from "../../../shared/context-usage";
import { isAgentSessionId } from "../../../shared/terminal";

/** Conversations kept, at most; the least recently counted go first. */
const KEEP = 200;

export type ContextUsageStore = ReturnType<typeof createContextUsageStore>;

/** The store main made, for the delete path in `terminal/` (FE-224). */
let shared: ContextUsageStore | null = null;

/** The store main made; null before it is made. */
export function sharedContextUsageStore(): ContextUsageStore | null {
  return shared;
}

/**
 * The last count per conversation, kept in `file`.
 *
 * Writes are queued one after another; a failed write leaves the memory
 * copy answering this run.
 */
export function createContextUsageStore(file: string) {
  let cache: Map<string, ContextUsage> | null = null;
  let writing: Promise<void> = Promise.resolve();

  async function load(): Promise<Map<string, ContextUsage>> {
    if (cache) return cache;
    const read = new Map<string, ContextUsage>();
    try {
      const value = JSON.parse(await readFile(file, "utf8")) as unknown;
      const entries =
        value && typeof value === "object" && !Array.isArray(value)
          ? Object.entries(value as Record<string, unknown>)
          : [];
      for (const [id, usage] of entries) {
        const checked = checkContextUsage(usage);
        if (isAgentSessionId(id) && checked) read.set(id, checked);
      }
    } catch {
      // No file yet, or an unreadable one: start empty.
    }
    cache ??= read;
    return cache;
  }

  function persist(value: Map<string, ContextUsage>): void {
    const body = JSON.stringify(Object.fromEntries(value));
    writing = writing
      .then(async () => {
        await mkdir(dirname(file), { recursive: true });
        const temp = `${file}.${process.pid}.tmp`;
        await writeFile(temp, body);
        await rename(temp, file);
      })
      .catch(() => undefined);
  }

  const store = {
    /** The last count of `conversation`, never live; null when none. */
    async of(conversation: string): Promise<ContextUsage | null> {
      const kept = (await load()).get(conversation);
      return kept ? { ...kept, live: false } : null;
    },

    /** Keep `usage` as `conversation`'s last count. */
    async remember(conversation: string, usage: ContextUsage): Promise<void> {
      if (!isAgentSessionId(conversation)) return;
      const all = await load();
      all.delete(conversation);
      all.set(conversation, { ...usage, live: false });
      while (all.size > KEEP) all.delete(all.keys().next().value as string);
      persist(all);
    },

    /** Drop `conversation`'s count: it was deleted. */
    async forget(conversation: string): Promise<void> {
      const all = await load();
      if (all.delete(conversation)) persist(all);
    },
  };
  shared = store;
  return store;
}
