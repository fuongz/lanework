// Codex rollouts into the rollup: each turn's tokens on the day of its
// `token_count`, under the model the turn named.
//
// NOTE: A `token_count` carries the thread's running total and the last
// turn's usage. The turn is the total's growth since the previous one: that
// equals `last_token_usage` and also drops a `token_count` Codex wrote
// twice. A total that went DOWN (a rollout resumed or compacted) starts over
// from `last_token_usage`. Codex's input counts its cached part, so
// input = input_tokens - cached_input_tokens; output counts reasoning.
import { reportDay } from "../../../../shared/reports";
import { eachLine } from "../../transcripts/jsonl";
import { Ledger } from "./ledger";
import type { FileState, ScanContext } from "./types";

const num = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" ? (value as Record<string, unknown>) : {};

/** `[input, cached, output]` of a usage object. */
const triple = (usage: Record<string, unknown>): [number, number, number] => [
  num(usage.input_tokens),
  num(usage.cached_input_tokens),
  num(usage.output_tokens),
];

/** One line of a rollout into `ledger`. */
export function codexLine(
  text: string,
  ledger: Ledger,
  state: FileState,
  ctx: ScanContext,
): void {
  const meta = text.includes('"session_meta"');
  const turn = text.includes('"turn_context"');
  const tokens = text.includes('"token_count"');
  if (!meta && !turn && !tokens) return;
  let line: Record<string, unknown>;
  try {
    const value: unknown = JSON.parse(text);
    if (!value || typeof value !== "object") return;
    line = value as Record<string, unknown>;
  } catch {
    // A session_meta cut at the read's step: the turn lines name the cwd too.
    return;
  }
  const payload = record(line.payload);
  if (line.type === "session_meta" || line.type === "turn_context") {
    if (typeof payload.cwd === "string" && payload.cwd) state.cwd = payload.cwd;
    if (line.type === "turn_context" && typeof payload.model === "string")
      state.model = payload.model;
    return;
  }
  if (line.type !== "event_msg" || payload.type !== "token_count") return;
  const info = record(payload.info);
  if (!info.total_token_usage) return;
  const total = triple(record(info.total_token_usage));
  const before = state.total;
  let delta: [number, number, number];
  if (!before) delta = total;
  else if (total.every((value, i) => value >= (before[i] ?? 0)))
    delta = [
      total[0] - (before[0] ?? 0),
      total[1] - (before[1] ?? 0),
      total[2] - (before[2] ?? 0),
    ];
  else delta = triple(record(info.last_token_usage));
  state.total = total;
  if (delta[0] === 0 && delta[1] === 0 && delta[2] === 0) return;

  const stamp =
    typeof line.timestamp === "string" ? Date.parse(line.timestamp) : NaN;
  const day = Number.isFinite(stamp) ? reportDay(stamp) : ctx.fallbackDay;
  if (day < ctx.cutoffDay) return;
  ledger.add({
    day,
    project: ctx.project(state.cwd),
    model: state.model ?? "",
    input: Math.max(0, delta[0] - delta[1]),
    output: delta[2],
    cached: delta[1],
    cost: null,
  });
}

/** Read `file` on from `offset` (0 with no `state`); see {@link scanClaudeFile}. */
export async function scanCodexFile(
  file: string,
  offset: number,
  state: FileState | null,
  ctx: ScanContext,
): Promise<{ offset: number; ledger: Ledger; state: FileState }> {
  const kept: FileState = state ?? { strings: [], entries: {}, buckets: {} };
  const ledger = new Ledger(kept);
  const end = await eachLine(file, offset, (text) =>
    codexLine(text, ledger, kept, ctx),
  );
  return { offset: end, ledger, state: kept };
}
