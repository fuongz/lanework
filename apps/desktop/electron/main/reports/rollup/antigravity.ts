// Antigravity's tokens in the rollup (BE-25/D16): the live turns, and the
// backfill from agy's own conversation files.
//
// - Live: `recordAntigravityTurn` counts each turn's ACP usage into
//   `report_day` (agent `antigravity`) as it ends. A turn is an entry under
//   its id, so recording it again replaces it instead of adding.
// - Backfill: `scanAntigravity` reads `conversations/*.db` under every
//   history root (`antigravity/paths.ts`) with `antigravity-decode.ts`.
// - One conversation is never counted twice, whichever of the two saw it:
//   a conversation that has live turns is backfilled only for the calls
//   made before its first live turn (`liveFirstAt`), and the same
//   conversation found under two roots (a backup copy) is read from the
//   largest file only.
// - A file is read whole and replaces its earlier contribution (its
//   `buckets` are taken back first), so a rerun, or a file that grew, never
//   adds twice. An unchanged file is not read at all.
// - Model ids are stored as `agy:<id>`, as Lanework names them elsewhere:
//   the price table prices only the Gemini ones (`session-cost.ts`).
import { readdir, realpath, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import { isInstanceId } from "../../../../shared/accounts";
import { reportDay } from "../../../../shared/reports";
import {
  AGY_DEFAULT_INSTANCE_ID,
  antigravityHomeDir,
  historyRoots,
} from "../../antigravity/paths";
import { appDb } from "../../app-db/db";
import { decodeConversation } from "./antigravity-decode";
import { emitReportsChanged } from "./events";
import { Ledger, splitBucketKey, takeBack } from "./ledger";
import { appProjectResolver } from "./projects";
import {
  applyDeltas,
  inTransaction,
  loadSources,
  loadState,
  saveSource,
} from "./store";
import type { FileState, ScanContext } from "./types";

/** The `report_source` path of a conversation's live turns. */
export const LIVE_PREFIX = "antigravity-live:";

/** What `session/prompt` reported for one turn (ACP `usage`). */
export interface AntigravityTurnUsage {
  /** agy's conversation id: the `<id>` of its `conversations/<id>.db`. */
  sessionId: string;
  /** Unique within the conversation; recording the same one again replaces it. */
  turnId: string;
  /** When the turn ended, epoch ms. */
  at: number;
  /** The model it ran on, `agy:<id>` or bare; null when unknown. */
  model: string | null;
  /**
   * The project the conversation is in: its board UUID or, when already
   * known, the slug the rows keep. Null for outside Lanework.
   */
  project: string | null;
  /** The folder it ran in, for a UUID the resolver has not seen yet. */
  cwd?: string | null;
  /** Tokens sent, cache reads left out (agy 1.5+). */
  inputTokens: number;
  /** Tokens written, thinking included (agy 1.5+). */
  outputTokens: number;
  /** Input read from the cache. */
  cachedReadTokens?: number | null;
  /** Input written to the cache; counted as input, as OpenCode's is. */
  cachedWriteTokens?: number | null;
}

const count = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) && value > 0
    ? Math.round(value)
    : 0;

/** A model as the rows keep it: `agy:<id>`; `""` when none was named. */
export function agyModelOf(model: string | null | undefined): string {
  if (!model) return "";
  return model.startsWith("agy:") ? model : `agy:${model}`;
}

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

/**
 * Count one turn's tokens (the ACP `usage` of a finished prompt).
 *
 * Input is `inputTokens` plus cache writes, never the cache reads, which
 * are `cached`; output is `outputTokens`, which already holds the thinking.
 * Best-effort: a database that cannot be written costs the row, never the
 * turn.
 */
export function recordAntigravityTurn(turn: AntigravityTurnUsage): void {
  const input = count(turn.inputTokens) + count(turn.cachedWriteTokens);
  const output = count(turn.outputTokens);
  const cached = count(turn.cachedReadTokens);
  if (input + output + cached === 0 || !turn.sessionId || !turn.turnId) return;
  if (!Number.isFinite(turn.at)) return;
  try {
    const db = appDb();
    const path = `${LIVE_PREFIX}${turn.sessionId}`;
    const day = reportDay(turn.at);
    const days = inTransaction(db, () => {
      const state = parseState(loadState(db, path));
      const ledger = new Ledger(state);
      ledger.set(turn.turnId, {
        day,
        // The same resolver the backfill and every other agent key a
        // project with: the board UUID becomes its slug (BE-25).
        project: appProjectResolver.of(turn.cwd ?? null, turn.project),
        model: agyModelOf(turn.model),
        input,
        output,
        cached,
        cost: null,
      });
      const kept = ledger.state as FileState;
      kept.liveFirstAt = Math.min(state?.liveFirstAt ?? turn.at, turn.at);
      const touched = applyDeltas(db, "antigravity", "", ledger.deltas);
      saveSource(
        db,
        {
          path,
          agent: "antigravity",
          instance: "",
          size: 0,
          mtime: Date.now(),
          offset: 0,
          state: JSON.stringify(kept),
        },
        Date.now(),
      );
      return touched;
    });
    emitReportsChanged({ days: [...days] });
  } catch (error) {
    console.error("Could not record an Antigravity turn", error);
  }
}

// ── Backfill ────────────────────────────────────────────────────────────

/**
 * The folders to scan: every history root agy and its IDE keep, then
 * Lanework's profile of each Antigravity instance found on disk.
 */
export async function antigravityHistoryRoots(home: string): Promise<string[]> {
  const found = await readdir(join(antigravityHomeDir(), "profiles")).catch(
    () => [] as string[],
  );
  const ids = found.filter(isInstanceId);
  return historyRoots({
    home,
    instanceIds: ids.length ? ids : [AGY_DEFAULT_INSTANCE_ID],
  });
}

/** How deep under a root a `conversations` folder is looked for. */
const WALK_DEPTH = 4;

/** Every `conversations/*.db` under `root` (symlinks are not followed). */
async function conversationFiles(root: string): Promise<string[]> {
  const out: string[] = [];
  const walk = async (dir: string, depth: number): Promise<void> => {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (basename(dir) === "conversations") continue;
        if (entry.name === "conversations") {
          for (const file of await readdir(path, { withFileTypes: true }).catch(
            () => [],
          ))
            if (file.isFile() && file.name.endsWith(".db"))
              out.push(join(path, file.name));
        } else if (depth < WALK_DEPTH && entry.name !== "node_modules")
          await walk(path, depth + 1);
      }
    }
  };
  await walk(root, 0);
  return out;
}

interface Found {
  path: string;
  id: string;
  /** The file and its write-ahead log: what changes when a turn is written. */
  size: number;
  mtime: number;
}

/** A file's size and mtime, with its `-wal` (which holds the newest rows). */
async function lookWithWal(
  path: string,
): Promise<{ size: number; mtime: number } | null> {
  const main = await stat(path).catch(() => null);
  if (!main?.isFile()) return null;
  const wal = await stat(`${path}-wal`).catch(() => null);
  return {
    size: main.size + (wal?.size ?? 0),
    mtime: Math.floor(Math.max(main.mtimeMs, wal?.mtimeMs ?? 0)),
  };
}

export interface AntigravityScanDeps {
  db: ReturnType<typeof appDb>;
  roots: readonly string[];
  now: () => number;
  stopped: () => boolean;
  /** Answers on an earlier day are not counted (retention). */
  cutoffDay: string;
  /** Files older than this (epoch ms) hold nothing inside retention. */
  cutoffMs: number;
}

export interface AntigravityScanResult {
  /** Files read this scan. */
  read: number;
  /** Rows and files whose shape was not understood: skipped, never fatal. */
  skipped: number;
  /** Conversation files left alone: another copy of the same one is larger. */
  duplicates: number;
  days: Set<string>;
}

const yieldNow = () => new Promise<void>((done) => setImmediate(done));

/** The project a live source was recorded under, from its own entries. */
function stateProject(state: FileState | null): string | null {
  if (!state) return null;
  for (const entry of Object.values(state.entries)) {
    const project = state.strings[entry[1]];
    if (project) return project;
  }
  for (const key of Object.keys(state.buckets)) {
    const project = splitBucketKey(key)[1];
    if (project) return project;
  }
  return null;
}

interface LiveCut {
  /** When Lanework first recorded a turn of the conversation. */
  first: number;
  /** The slug its live turns were recorded under, when one was known. */
  project: string | null;
}

/** The live cut and project of each conversation that has live turns, by id. */
function liveCuts(db: ReturnType<typeof appDb>): Map<string, LiveCut> {
  const out = new Map<string, LiveCut>();
  const rows = db
    .prepare("SELECT path, state FROM report_source WHERE path LIKE ?")
    .all(`${LIVE_PREFIX}%`);
  for (const row of rows) {
    const state = parseState(typeof row.state === "string" ? row.state : null);
    const first = state?.liveFirstAt;
    if (typeof first === "number" && Number.isFinite(first))
      out.set(String(row.path).slice(LIVE_PREFIX.length), {
        first,
        project: stateProject(state),
      });
  }
  return out;
}

/**
 * Read agy's conversation files into the rollup.
 *
 * Each file is one source: read whole when it is new, changed, or when its
 * conversation's live cut changed, and then its earlier contribution is
 * taken back before the new one is applied. Never calls an LLM.
 */
export async function scanAntigravity(
  deps: AntigravityScanDeps,
  ctx: Pick<ScanContext, "project">,
): Promise<AntigravityScanResult> {
  const { db } = deps;
  const result: AntigravityScanResult = {
    read: 0,
    skipped: 0,
    duplicates: 0,
    days: new Set(),
  };
  // One real file seen once, whichever root or link reached it.
  const seen = new Set<string>();
  const found: Found[] = [];
  for (const root of deps.roots) {
    for (const path of await conversationFiles(root)) {
      const real = await realpath(path).catch(() => path);
      if (seen.has(real)) continue;
      seen.add(real);
      const look = await lookWithWal(path);
      if (!look || look.mtime < deps.cutoffMs) continue;
      found.push({ path, id: basename(path, ".db"), ...look });
    }
  }
  // The same conversation under two roots (a backup): the larger file is the
  // fuller one and counts; the first root wins a tie.
  const owners = new Map<string, Found>();
  for (const file of found) {
    const owner = owners.get(file.id);
    if (!owner || file.size > owner.size) owners.set(file.id, file);
  }
  const known = loadSources(db);
  const cuts = liveCuts(db);

  for (const file of found) {
    if (deps.stopped()) return result;
    await yieldNow();
    const prior = known.get(file.path);
    const priorState = prior ? parseState(loadState(db, file.path)) : null;
    // A state that cannot be read cannot be taken back: left as it is.
    if (prior && !priorState) continue;
    const owned = owners.get(file.id) === file;
    if (!owned) {
      result.duplicates += 1;
      // It counted once as the only copy; its rows go back out.
      if (priorState && Object.keys(priorState.buckets).length > 0)
        retire(deps, file, priorState, result);
      continue;
    }
    const live = cuts.get(file.id) ?? null;
    const cut = live?.first ?? null;
    if (
      prior &&
      priorState &&
      prior.size === file.size &&
      prior.mtime === file.mtime &&
      (priorState.liveCut ?? null) === cut
    )
      continue;
    try {
      const decoded = await decodeConversation(file.path, file.mtime);
      if (decoded === null) continue; // not a conversation store
      const ledger = new Ledger();
      let skipped = 0;
      if (decoded === "unreadable") skipped = 1;
      else {
        skipped = decoded.skipped;
        for (const call of decoded.records) {
          // The live rows have this call and the ones after it.
          if (cut !== null && call.at >= cut) continue;
          const day = reportDay(call.at);
          if (day < deps.cutoffDay) continue;
          ledger.add({
            day,
            // A conversation with live turns already knows its project; the
            // shared resolver turns that id (or slug) into the rows' slug.
            // One counted only here has no project to tell, so it stays "".
            project: ctx.project(null, live?.project ?? null),
            model: agyModelOf(call.model),
            input: call.input,
            output: call.output,
            cached: call.cached,
            cost: null,
          });
        }
      }
      const kept = ledger.state as FileState;
      kept.liveCut = cut;
      kept.skipped = skipped;
      inTransaction(db, () => {
        if (priorState)
          for (const day of applyDeltas(
            db,
            "antigravity",
            "",
            takeBack(priorState),
          ))
            result.days.add(day);
        for (const day of applyDeltas(db, "antigravity", "", ledger.deltas))
          result.days.add(day);
        saveSource(
          db,
          {
            path: file.path,
            agent: "antigravity",
            instance: "",
            size: file.size,
            mtime: file.mtime,
            offset: 0,
            state: JSON.stringify(kept),
          },
          deps.now(),
        );
      });
      result.read += 1;
      result.skipped += skipped;
    } catch (error) {
      console.error(`Reports: could not read ${file.path}`, error);
    }
  }
  return result;
}

/** Take a duplicate copy's earlier contribution back out. */
function retire(
  deps: AntigravityScanDeps,
  file: Found,
  state: FileState,
  result: AntigravityScanResult,
): void {
  const { db } = deps;
  inTransaction(db, () => {
    for (const day of applyDeltas(db, "antigravity", "", takeBack(state)))
      result.days.add(day);
    saveSource(
      db,
      {
        path: file.path,
        agent: "antigravity",
        instance: "",
        // A stamp no file has, so that this copy is read in full if the
        // larger one ever goes and it becomes the owner.
        size: -1,
        mtime: -1,
        offset: 0,
        state: JSON.stringify({ strings: [], entries: {}, buckets: {} }),
      },
      deps.now(),
    );
  });
}
