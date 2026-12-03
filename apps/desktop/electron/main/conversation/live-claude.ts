// Which live `claude` process is on a conversation, from the file the CLI
// keeps for itself at `~/.claude/sessions/<pid>.json`.
//
// The single-writer rule's fallback (FE-62/D3): it sees a Claude on the
// conversation wherever it runs, a Lanework tab or a terminal app.
//
// NOTE: Not a documented interface. A file that is missing, unreadable or of
// another shape says nothing, and a pid that is no longer alive is no writer.
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { isAgentSessionId } from "../../../shared/terminal";
import { inPool } from "../in-pool";

/** Whether process `pid` is alive, ours or another user's. */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: alive, someone else's.
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** The pids of live Claude processes on `conversation`, minus `ours`. */
export async function claudePidsOn(
  home: string,
  conversation: string,
  ours: ReadonlySet<number>,
): Promise<number[]> {
  if (!isAgentSessionId(conversation)) return [];
  const dir = join(home, ".claude", "sessions");
  const names = await readdir(dir).catch(() => [] as string[]);
  const found = await inPool(names, 8, async (name) => {
    const pid = Number(/^(\d+)\.json$/.exec(name)?.[1]);
    if (!Number.isInteger(pid) || pid <= 0 || ours.has(pid)) return null;
    try {
      const value = JSON.parse(await readFile(join(dir, name), "utf8")) as {
        pid?: unknown;
        sessionId?: unknown;
      };
      if (value.pid !== pid || value.sessionId !== conversation) return null;
      return alive(pid) ? pid : null;
    } catch {
      // Being written, or not ours.
      return null;
    }
  });
  return found.filter((pid): pid is number => pid !== null);
}
