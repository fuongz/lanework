// OpenCode's database into the rollup, per answer where it keeps them.
//
// - Its newer schema keeps each answer in `session_message` (type
//   "assistant"), the older one in `message` (role "assistant"): both give
//   the answer's own time, model and tokens. Sessions that are in both
//   schemas count once, through the newer one.
// - A legacy session with tokens but no answer rows carries only its own
//   totals: those count under the day it was last updated, and move with it.
// - An answer is read again while it streams, so each is an entry under its
//   id and a re-read replaces it. The cursor is the newest `time_updated`
//   seen; the next read starts AT it, which replaces rather than doubles.
//
// NOTE: Read-only, through `withOpencodeDb`; a database it cannot read adds
// nothing. OpenCode's `input` leaves the cache out, so input is `input` plus
// cache writes, cached is cache reads, and output counts reasoning.
import type { DatabaseSync } from "node:sqlite";
import { reportDay } from "../../../../shared/reports";
import { num, withOpencodeDb } from "../../terminal/opencode-sessions";
import { Ledger } from "./ledger";
import type { FileState, ScanContext } from "./types";

const count = (value: unknown): number => {
  const n = num(value);
  return n !== null && n > 0 ? n : 0;
};

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" ? (value as Record<string, unknown>) : {};

function parse(data: unknown): Record<string, unknown> {
  if (typeof data !== "string") return {};
  try {
    return record(JSON.parse(data));
  } catch {
    return {};
  }
}

const has = (db: DatabaseSync, table: string): boolean =>
  db
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(table) !== undefined;

/** One answer's `data` JSON as an entry, or null when it has no tokens. */
function answerOf(
  data: Record<string, unknown>,
  directory: unknown,
  ctx: ScanContext,
) {
  const tokens = record(data.tokens);
  const cache = record(tokens.cache);
  const input = count(tokens.input) + count(cache.write);
  const output = count(tokens.output) + count(tokens.reasoning);
  const cached = count(cache.read);
  if (input + output + cached === 0) return null;
  const when = num(record(data.time).created);
  const day = when === null ? ctx.fallbackDay : reportDay(when);
  if (day < ctx.cutoffDay) return null;
  const model = record(data.model);
  const name =
    (typeof model.id === "string" && model.id) ||
    (typeof data.modelID === "string" && data.modelID) ||
    "";
  const cost = count(data.cost);
  return {
    day,
    project: ctx.project(typeof directory === "string" ? directory : null),
    model: name,
    input,
    output,
    cached,
    cost: cost > 0 ? cost : null,
  };
}

/**
 * Read what changed in `dataDir`'s database since `cursor` (0: all).
 *
 * @returns null when the database cannot be read; else the new cursor and
 *   the ledger holding the state and the rows' increments.
 */
export async function scanOpencode(
  dataDir: string,
  cursor: number,
  state: FileState | null,
  ctx: ScanContext,
): Promise<{ cursor: number; ledger: Ledger; state: FileState } | null> {
  const kept: FileState = state ?? { strings: [], entries: {}, buckets: {} };
  const ledger = new Ledger(kept);
  const read = await withOpencodeDb<number | null>(
    dataDir,
    null,
    (db, schema) => {
      let next = cursor;
      const take = (prefix: string, rows: Record<string, unknown>[]) => {
        for (const row of rows) {
          next = Math.max(next, num(row.updated) ?? 0);
          const answer = answerOf(parse(row.data), row.directory, ctx);
          if (answer) ledger.set(`${prefix}${String(row.id)}`, answer);
        }
      };
      const since = [cursor];
      if (schema.v2 && has(db, "session_message"))
        take(
          "v2:",
          db
            .prepare(
              `SELECT m.id AS id, m.time_updated AS updated, m.data AS data,
                      s.directory AS directory
                 FROM session_message m
                 JOIN session_v2 s ON s.id = m.session_id
                WHERE m.type = 'assistant' AND m.time_updated >= ?
                ORDER BY m.time_updated, m.id`,
            )
            .all(...since) as Record<string, unknown>[],
        );
      const legacySessions = has(db, "session");
      if (legacySessions && has(db, "message")) {
        const notNewer = schema.v2
          ? "AND s.id NOT IN (SELECT id FROM session_v2)"
          : "";
        take(
          "m:",
          db
            .prepare(
              `SELECT m.id AS id, m.time_updated AS updated, m.data AS data,
                      s.directory AS directory
                 FROM message m
                 JOIN session s ON s.id = m.session_id
                WHERE m.time_updated >= ?
                  AND json_extract(m.data, '$.role') = 'assistant'
                  ${notNewer}
                ORDER BY m.time_updated, m.id`,
            )
            .all(...since) as Record<string, unknown>[],
        );
      }
      if (legacySessions) {
        const answered = has(db, "message")
          ? `AND NOT EXISTS (
               SELECT 1 FROM message m
                WHERE m.session_id = s.id
                  AND json_extract(m.data, '$.role') = 'assistant'
                  AND json_extract(m.data, '$.tokens.input') > 0)`
          : "";
        const notNewer = schema.v2
          ? "AND s.id NOT IN (SELECT id FROM session_v2)"
          : "";
        const columns = new Set(
          (
            db.prepare("PRAGMA table_info(session)").all() as unknown as {
              name: unknown;
            }[]
          ).map((column) => String(column.name)),
        );
        if (columns.has("tokens_input")) {
          const rows = db
            .prepare(
              `SELECT s.id AS id, s.directory AS directory,
                      s.time_updated AS updated, s.model AS model, s.cost AS cost,
                      s.tokens_input AS input, s.tokens_output AS output,
                      s.tokens_reasoning AS reasoning,
                      s.tokens_cache_read AS cache_read,
                      s.tokens_cache_write AS cache_write
                 FROM session s
                WHERE s.time_updated >= ?
                  AND s.tokens_input + s.tokens_output + s.tokens_cache_read > 0
                  ${answered} ${notNewer}`,
            )
            .all(...since) as Record<string, unknown>[];
          for (const row of rows) {
            next = Math.max(next, num(row.updated) ?? 0);
            const updated = num(row.updated);
            const model = parse(row.model);
            const answer = answerOf(
              {
                tokens: {
                  input: row.input,
                  output: row.output,
                  reasoning: row.reasoning,
                  cache: { read: row.cache_read, write: row.cache_write },
                },
                time: { created: updated },
                model: { id: model.id },
                cost: row.cost,
              },
              row.directory,
              ctx,
            );
            if (answer) ledger.set(`s:${String(row.id)}`, answer);
          }
        }
      }
      return next;
    },
  );
  if (read === null) return null;
  return { cursor: read, ledger, state: kept };
}
