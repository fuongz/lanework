// Archive an agent conversation the CLI's own way, and bring it back (FE-72).
//
// Codex has an archive: `codex archive <id>` moves the rollout into
// `~/.codex/archived_sessions/`, and `codex resume` no longer offers it — so
// Codex's own command does it. Claude Code has none for a local conversation,
// so Lanework does what Codex does: the transcript and its folder move out of
// `~/.claude/projects/` into `~/.claude/archived_sessions/`, where
// `claude --resume` never looks, and back.
//
// NOTE: Every path is built here from ids main has already checked against
// Lanework's session store (or this folder's archive); a page never names a
// file.
//
// Lanework's own record follows the files (FE-112): an archived conversation
// is marked archived in the session store, which takes it off the rail and
// drops its pin, and one deleted from the archive is dropped from it.
//
// Nothing here imports Electron: main passes the home, the Codex runner and
// the store.
import { createReadStream } from "node:fs";
import { mkdir, readdir, rename, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { createZstdDecompress } from "node:zlib";
import {
  type ArchivedAgentSession,
  isAgentSessionId,
  type TerminalAgent,
} from "../../../shared/terminal";
import { type SessionStore, sessionKey } from "../../session-store";
import { inPool } from "../in-pool";
import { CHUNK } from "../transcripts/jsonl";
import { dropCodexIndex, HEAD_READS } from "./agent-delete";
import {
  claudeProjectDir,
  claudeSession,
  codexNames,
  codexPrompt,
  codexRole,
  type Line,
  lines,
  META_CHUNK,
  readRange,
  tidy,
} from "./agent-sessions";

/** Runs `codex <args>`; throws what Codex said when it fails. */
export type CodexRunner = (args: string[]) => Promise<void>;

/** Claude's folder of `folder`'s live conversations. */
const claudeLive = (home: string, folder: string) =>
  join(home, ".claude", "projects", claudeProjectDir(folder));
/** Where Lanework moves `folder`'s archived Claude conversations. */
const claudeArchive = (home: string, folder: string) =>
  join(home, ".claude", "archived_sessions", claudeProjectDir(folder));
/** Codex's own archive, one flat folder for every project. */
const codexArchive = (home: string) =>
  join(home, ".codex", "archived_sessions");

async function exists(path: string): Promise<boolean> {
  return stat(path).then(
    () => true,
    () => false,
  );
}

/**
 * Move `<id>.jsonl` and its `<id>/` folder from one Claude folder to another.
 *
 * Refused when the other side already has the transcript: two copies of one
 * conversation would leave nobody sure which is the real one.
 *
 * @throws when `from` has no transcript, or `to` already has one.
 */
async function moveClaude(from: string, to: string, id: string) {
  const file = join(from, `${id}.jsonl`);
  if (!(await exists(file)))
    throw new Error("That conversation has no file here.");
  if (await exists(join(to, `${id}.jsonl`)))
    throw new Error("That conversation is already there.");
  await mkdir(to, { recursive: true });
  // The folder first: once the transcript moves the rail stops listing it,
  // and a sub-agent folder left behind would be an orphan nobody sees.
  if (await exists(join(from, id))) await rename(join(from, id), join(to, id));
  await rename(file, join(to, `${id}.jsonl`));
}

/**
 * Archive a conversation main has checked is one of `folder`'s.
 *
 * Once the CLI's files moved, `store` marks it archived (FE-112), which
 * also drops its pin (FE-72/D3); its name stays.
 *
 * @throws when `id` is not a session id, or the move or `codex archive`
 *   fails.
 */
export async function archiveAgentTranscript(
  home: string,
  folder: string,
  agent: TerminalAgent,
  id: string,
  codex: CodexRunner,
  store?: SessionStore,
): Promise<void> {
  if (!isAgentSessionId(id))
    throw new Error("A valid conversation is required");
  if (agent === "claude")
    await moveClaude(claudeLive(home, folder), claudeArchive(home, folder), id);
  // NOTE: Named, never "the other one": OpenCode keeps no archive (FE-104/D11).
  else if (agent !== "codex") throw new Error("This agent has no archive.");
  else await codex(["archive", id]);
  store?.setArchived(sessionKey(agent, id), true);
}

/**
 * Bring back a conversation main has checked is in `folder`'s archive.
 *
 * Once the CLI's files moved back, `store` lists it again (FE-112).
 *
 * @returns Whether `store` had it: one archived before Lanework kept a store
 *   has no row yet, and main reads it in.
 * @throws when `id` is not a session id, or the move or `codex unarchive`
 *   fails.
 */
export async function unarchiveAgentTranscript(
  home: string,
  folder: string,
  agent: TerminalAgent,
  id: string,
  codex: CodexRunner,
  store?: SessionStore,
): Promise<boolean> {
  if (!isAgentSessionId(id))
    throw new Error("A valid conversation is required");
  if (agent === "claude")
    await moveClaude(claudeArchive(home, folder), claudeLive(home, folder), id);
  // NOTE: Named, never "the other one": OpenCode keeps no archive (FE-104/D11).
  else if (agent !== "codex") throw new Error("This agent has no archive.");
  else await codex(["unarchive", id]);
  return store?.setArchived(sessionKey(agent, id), false) ?? false;
}

/**
 * The first {@link META_CHUNK} bytes of a rollout as text.
 *
 * Codex compresses the ones it has archived a while (`.jsonl.zst`): those
 * are inflated only that far.
 */
async function rolloutHead(file: string): Promise<string> {
  if (!file.endsWith(".zst")) return readRange(file, 0, META_CHUNK);
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    const source = createReadStream(file);
    const inflate = createZstdDecompress();
    const done = () => {
      source.destroy();
      inflate.destroy();
      resolve(Buffer.concat(chunks).subarray(0, META_CHUNK).toString("utf8"));
    };
    inflate.on("data", (chunk: Buffer) => {
      chunks.push(chunk);
      size += chunk.length;
      if (size >= META_CHUNK) done();
    });
    inflate.once("end", done);
    inflate.once("error", reject);
    source.once("error", reject);
    source.pipe(inflate);
  });
}

/** One rollout in Codex's archive that belongs to the folder. */
interface CodexArchived {
  file: string;
  id: string;
  /** The conversation that spawned it, for a spawned thread. */
  parent: string | null;
  head: Line[];
}

/** The rollouts in Codex's archive that are `folder`'s, helpers left out. */
async function codexArchived(
  home: string,
  folder: string,
): Promise<CodexArchived[]> {
  const dir = codexArchive(home);
  const names = await readdir(dir).catch(() => [] as string[]);
  const rollouts = names.filter(
    (name) =>
      name.startsWith("rollout-") &&
      (name.endsWith(".jsonl") || name.endsWith(".jsonl.zst")),
  );
  // Each head is its own small read: a few at a time, in the archive's order.
  const found = await inPool(
    rollouts,
    HEAD_READS,
    async (name): Promise<CodexArchived | null> => {
      const file = join(dir, name);
      try {
        const head = lines(await rolloutHead(file), { head: true });
        const meta = head.find((line) => line.type === "session_meta")
          ?.payload as Record<string, unknown> | undefined;
        if (!meta || meta.cwd !== folder || !isAgentSessionId(meta.id))
          return null;
        const role = codexRole(meta);
        if (role.kind === "helper") return null;
        return {
          file,
          id: meta.id,
          parent: role.kind === "spawned" ? role.root : null,
          head,
        };
      } catch {
        // Being written, gone, or not a rollout: the next one.
        return null;
      }
    },
  );
  return found.filter((entry) => entry !== null);
}

/**
 * Whether conversation `id` is one of `folder`'s, live or in the archive:
 * what main checks before it moves a chat an outside caller named, such as
 * `lwk chats archive` over the kit socket (FE-153).
 *
 * - Claude: its transcript is in `folder`'s live (or archive) folder, and
 *   the cwd it records, when it records one, is `folder` (the folder name
 *   alone is lossy: `a_b` and `a-b` share it).
 * - Codex, live: `rollout` (the caller found it by id) records `folder` as
 *   its cwd, and it is a conversation, not a spawned thread or a helper.
 * - Codex, archived: Codex's archive has it for `folder`, not as a thread.
 * - OpenCode: never; it keeps no archive (FE-104/D11).
 *
 * @throws Never: a file that cannot be read is not the folder's.
 */
export async function isFolderChat(
  home: string,
  folder: string,
  agent: TerminalAgent,
  id: string,
  where: "live" | "archive",
  rollout: string | null = null,
): Promise<boolean> {
  if (!isAgentSessionId(id)) return false;
  try {
    if (agent === "claude") {
      const dir =
        where === "live"
          ? claudeLive(home, folder)
          : claudeArchive(home, folder);
      const head = lines(await readRange(join(dir, `${id}.jsonl`), 0, CHUNK), {
        head: true,
      });
      const cwd = head.find((line) => typeof line.cwd === "string")?.cwd;
      return cwd === undefined || cwd === folder;
    }
    if (agent !== "codex") return false;
    if (where === "archive")
      return (await codexArchived(home, folder)).some(
        (entry) => entry.id === id && entry.parent === null,
      );
    if (!rollout) return false;
    const head = lines(await readRange(rollout, 0, META_CHUNK), { head: true });
    const meta = head.find((line) => line.type === "session_meta")?.payload as
      | Record<string, unknown>
      | undefined;
    return (
      !!meta &&
      meta.id === id &&
      meta.cwd === folder &&
      codexRole(meta).kind === "conversation"
    );
  } catch {
    return false;
  }
}

/**
 * What the kit's confirm dialog (BE-20) shows for one chat: its title and when
 * it was last written, read from the transcript.
 *
 * Claude: the live or archived transcript. Codex: its archive only, a live
 * rollout is not searched here. `null` when it cannot be read, and the dialog
 * shows the id instead.
 *
 * @throws Never.
 */
export async function describeChat(
  home: string,
  folder: string,
  agent: TerminalAgent,
  id: string,
): Promise<{ title: string; updatedAt: string } | null> {
  if (!isAgentSessionId(id)) return null;
  try {
    if (agent === "claude") {
      for (const dir of [
        claudeLive(home, folder),
        claudeArchive(home, folder),
      ]) {
        const found = await claudeSession(
          join(dir, `${id}.jsonl`),
          id,
          folder,
        ).catch(() => null);
        if (found) return { title: found.title, updatedAt: found.updatedAt };
      }
      return null;
    }
    if (agent !== "codex") return null;
    const entry = (await codexArchived(home, folder)).find(
      (one) => one.id === id && one.parent === null,
    );
    if (!entry) return null;
    const named = (await codexNames(home)).get(id);
    const title = named
      ? tidy(named)
      : entry.head.map(codexPrompt).find(Boolean);
    const info = await stat(entry.file).catch(() => null);
    return title && info
      ? { title, updatedAt: info.mtime.toISOString() }
      : null;
  } catch {
    return null;
  }
}

/** `folder`'s archived conversations, Claude's and Codex's, newest first. */
export async function listArchivedAgentSessions(
  home: string,
  folder: string,
): Promise<ArchivedAgentSession[]> {
  const claude = async (): Promise<ArchivedAgentSession[]> => {
    const dir = claudeArchive(home, folder);
    const names = await readdir(dir).catch(() => [] as string[]);
    const read = await Promise.all(
      names
        .filter((name) => name.endsWith(".jsonl"))
        .map((name) => name.slice(0, -6))
        .filter(isAgentSessionId)
        .map((id) =>
          claudeSession(join(dir, `${id}.jsonl`), id, folder).catch(() => null),
        ),
    );
    return read.flatMap((session) =>
      session
        ? [
            {
              id: session.id,
              agent: "claude" as const,
              title: session.title,
              updatedAt: session.updatedAt,
            },
          ]
        : [],
    );
  };
  const codex = async (): Promise<ArchivedAgentSession[]> => {
    const titles = await codexNames(home);
    const out: ArchivedAgentSession[] = [];
    for (const entry of await codexArchived(home, folder)) {
      if (entry.parent) continue;
      const named = titles.get(entry.id);
      const title = named
        ? tidy(named)
        : entry.head.map(codexPrompt).find(Boolean);
      if (!title) continue;
      const info = await stat(entry.file).catch(() => null);
      if (!info) continue;
      out.push({
        id: entry.id,
        agent: "codex",
        title,
        updatedAt: info.mtime.toISOString(),
      });
    }
    return out;
  };
  const [a, b] = await Promise.all([
    claude().catch(() => []),
    codex().catch(() => []),
  ]);
  return [...a, ...b].sort((x, y) => y.updatedAt.localeCompare(x.updatedAt));
}

/**
 * Delete an archived conversation for good.
 *
 * It removes the same files as deleting a live conversation, from the
 * archive instead. A Codex conversation takes its spawned threads with it.
 * Then `store` drops it, its name with it (FE-112).
 *
 * @throws when `id` is not a session id, or the archive has no file for it.
 */
export async function deleteArchivedTranscript(
  home: string,
  folder: string,
  agent: TerminalAgent,
  id: string,
  store?: SessionStore,
): Promise<void> {
  if (!isAgentSessionId(id))
    throw new Error("A valid conversation is required");
  if (agent === "claude") {
    const dir = claudeArchive(home, folder);
    await rm(join(dir, `${id}.jsonl`));
    await rm(join(dir, id), { recursive: true, force: true });
  } else {
    const doomed = (await codexArchived(home, folder)).filter(
      (entry) => entry.id === id || entry.parent === id,
    );
    if (doomed.length === 0)
      throw new Error("That conversation has no file here.");
    for (const entry of doomed) await rm(entry.file, { force: true });
    await dropCodexIndex(join(home, ".codex"), id);
  }
  store?.removeSession(sessionKey(agent, id));
}
