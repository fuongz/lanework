// Which instance each conversation runs on (FE-197/D2a): the one store every
// spawn site reads a conversation's instance from.
//
// NOTE: `conversations.json` in the accounts folder, `{ v, at: { key: id } }`.
// A key is `<harness>:<conversation id>` for a conversation, the same id
// whether a tab or a chat runs it, so moving between the two keeps the
// account; `routine:<id>` for a routine. A conversation on its harness's
// default instance has no entry: absent IS the default, so a machine with
// no other instance never writes this file and runs as before FE-195.
//
// Node only, no Electron: `instances.ts` passes the folder in.
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdir, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { isInstanceId } from "../../../shared/accounts";

/** More than anyone keeps open; the oldest entries go first past it. */
const MAX_ENTRIES = 5_000;

/** What a key may look like: a harness or `routine`, then an id. */
const KEY = /^[a-z]{1,16}:[A-Za-z0-9._-]{1,200}$/;

export type AssignmentStore = ReturnType<typeof createAssignmentStore>;

export function createAssignmentStore(dataDir: string) {
  const file = join(dataDir, "conversations.json");
  let map: Map<string, string> | null = null;
  let writing: Promise<void> = Promise.resolve();

  /** Read once, synchronously: a spawn asks and cannot wait. */
  function load(): Map<string, string> {
    if (map) return map;
    map = new Map();
    try {
      const raw: unknown = JSON.parse(readFileSync(file, "utf8"));
      const at =
        raw && typeof raw === "object" ? (raw as { at?: unknown }).at : null;
      if (at && typeof at === "object")
        for (const [key, id] of Object.entries(at))
          if (KEY.test(key) && isInstanceId(id)) map.set(key, id);
    } catch {
      // None yet, or unreadable: every conversation on its default.
    }
    return map;
  }

  /** Write it; writes run one after another, the last one wins. */
  function save(): Promise<void> {
    const text = `${JSON.stringify({ v: 1, at: Object.fromEntries(load()) })}\n`;
    const next = writing.then(async () => {
      await mkdir(dataDir, { recursive: true, mode: 0o700 });
      const temp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
      await writeFile(temp, text, { mode: 0o600 });
      await rename(temp, file);
    });
    writing = next.catch((error) =>
      console.error(
        "[accounts] could not save the conversations' instances:",
        error,
      ),
    );
    return next;
  }

  return {
    /** The instance id stored for `key`, or null (its default). */
    get(key: string): string | null {
      return load().get(key) ?? null;
    },

    /**
     * Store `id` for `key`; null drops the entry (back to the default).
     *
     * @returns Whether anything changed.
     */
    set(key: string, id: string | null): boolean {
      if (!KEY.test(key)) return false;
      const all = load();
      if ((all.get(key) ?? null) === id) return false;
      // Deleted first so a set moves the key to the newest end.
      all.delete(key);
      if (id !== null) all.set(key, id);
      while (all.size > MAX_ENTRIES)
        all.delete(all.keys().next().value as string);
      void save().catch(() => undefined);
      return true;
    },

    /** Drop every entry naming `id`: its instance was removed. */
    forget(id: string): void {
      const all = load();
      let changed = false;
      for (const [key, value] of all)
        if (value === id) {
          all.delete(key);
          changed = true;
        }
      if (changed) void save().catch(() => undefined);
    },
  };
}
