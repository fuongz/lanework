// Claude transcripts into the rollup: every answer once, on the local day
// of its line and under its own model.
//
// NOTE: Counts as `transcripts/tokens.ts` does, so a day's rows add up to
// what the chat view shows. An answer is named by `message.id` (else
// `requestId`); Claude writes it as several lines that repeat its `usage`
// as it streams, and a resumed session copies earlier ones in again, so a
// repeat keeps each field's larger value. The one difference is the split:
// there `cacheWrite` is its own figure, here `input` is `input_tokens` plus
// `cache_creation_input_tokens` (writing the cache is input, and reading it
// is `cached`), so a total agrees with tokens.ts's input + cacheWrite +
// cacheRead + output.
import { reportDay } from "../../../../shared/reports";
import { eachLine } from "../../transcripts/jsonl";
import { Ledger } from "./ledger";
import type { FileState, ScanContext } from "./types";

const count = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;

/** One line of a transcript into `ledger`; lines with no usage are skipped. */
export function claudeLine(
  text: string,
  at: number,
  ledger: Ledger,
  state: FileState,
  ctx: ScanContext,
): void {
  // Cheap tell first: most lines carry no usage.
  if (!text.includes('"usage"')) return;
  let line: Record<string, unknown>;
  try {
    const value: unknown = JSON.parse(text);
    if (!value || typeof value !== "object") return;
    line = value as Record<string, unknown>;
  } catch {
    return;
  }
  if (line.type !== "assistant") return;
  const message = line.message as {
    id?: unknown;
    model?: unknown;
    usage?: Record<string, unknown>;
  } | null;
  const usage = message?.usage;
  if (!usage || typeof usage !== "object") return;

  if (typeof line.cwd === "string" && line.cwd) state.cwd = line.cwd;
  const id =
    typeof message?.id === "string"
      ? message.id
      : typeof line.requestId === "string"
        ? `req:${line.requestId}`
        : `@${at}`;
  const input = count(usage.input_tokens);
  const output = count(usage.output_tokens);
  const cached = count(usage.cache_read_input_tokens);
  const written = count(usage.cache_creation_input_tokens);

  const before = ledger.get(id);
  if (before) {
    // Same answer again: keep the larger of each field, where it first was.
    const was = before.extra ?? 0;
    const w = Math.max(was, written);
    ledger.set(id, {
      ...before,
      input: Math.max(before.input - was, input) + w,
      output: Math.max(before.output, output),
      cached: Math.max(before.cached, cached),
      extra: w,
    });
    return;
  }
  const stamp =
    typeof line.timestamp === "string" ? Date.parse(line.timestamp) : NaN;
  const day = Number.isFinite(stamp) ? reportDay(stamp) : ctx.fallbackDay;
  if (day < ctx.cutoffDay) return;
  ledger.set(id, {
    day,
    project: ctx.project(state.cwd),
    model: typeof message?.model === "string" ? message.model : "",
    input: input + written,
    output,
    cached,
    cost: null,
    extra: written,
  });
}

/**
 * Read `file` on from `offset` (0 with no `state`).
 *
 * @returns Where the whole lines read end, and the ledger holding the
 *   state and the rows' increments.
 */
export async function scanClaudeFile(
  file: string,
  offset: number,
  state: FileState | null,
  ctx: ScanContext,
): Promise<{ offset: number; ledger: Ledger; state: FileState }> {
  const kept: FileState = state ?? { strings: [], entries: {}, buckets: {} };
  const ledger = new Ledger(kept);
  let at = offset;
  const end = await eachLine(file, offset, (text) => {
    claudeLine(text, at, ledger, kept, ctx);
    at += Buffer.byteLength(text) + 1;
  });
  return { offset: end, ledger, state: kept };
}
