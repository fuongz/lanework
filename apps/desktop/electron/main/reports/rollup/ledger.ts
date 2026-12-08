// What one source (a transcript, a database) has contributed to
// `report_day`, kept in its `report_source.state`.
//
// - Every answer is an entry under its id. Setting an entry again replaces
//   the earlier one: the difference is what reaches the day's row, so a
//   streamed answer that grows, or a session re-read, never counts twice.
// - `buckets` is the sum of the entries by day, project and model. A source
//   read from its start again (it shrank, or was replaced) first takes that
//   sum back out of the rows.
//
// NOTE: Pure, no Node and no Electron, so a script can drive it.

/** Tokens and cost: input, output, cached, cost (null when never known). */
export type Bucket = [number, number, number, number | null];

/** One answer: day, project, model (indexes of `strings`), then its numbers. */
type Entry = [
  number,
  number,
  number,
  number,
  number,
  number,
  number | null,
  number,
];

/** An answer as a scanner states it. */
export interface Answer {
  day: string;
  project: string;
  model: string;
  input: number;
  output: number;
  cached: number;
  cost: number | null;
  /** A part of `input` a scanner needs back later (Claude's cache writes). */
  extra?: number;
}

export interface LedgerState {
  strings: string[];
  entries: Record<string, Entry>;
  buckets: Record<string, Bucket>;
}

/** The key of one `report_day` row, less agent and instance. */
export const bucketKey = (day: string, project: string, model: string) =>
  `${day}\t${project}\t${model}`;

export const splitBucketKey = (key: string) =>
  key.split("\t") as [string, string, string];

const isEmpty = (b: Bucket) => b[0] === 0 && b[1] === 0 && b[2] === 0 && !b[3];

export class Ledger {
  readonly state: LedgerState;
  /** What changed since this ledger was made: the rows' increments. */
  readonly deltas = new Map<string, Bucket>();
  private readonly index = new Map<string, number>();

  constructor(state?: LedgerState | null) {
    this.state = state ?? { strings: [], entries: {}, buckets: {} };
    for (const [at, text] of this.state.strings.entries())
      this.index.set(text, at);
  }

  private intern(text: string): number {
    const known = this.index.get(text);
    if (known !== undefined) return known;
    const at = this.state.strings.push(text) - 1;
    this.index.set(text, at);
    return at;
  }

  /** The answer under `id`, when one was set. */
  get(id: string): Answer | null {
    const e = this.state.entries[id];
    if (!e) return null;
    const s = this.state.strings;
    return {
      day: s[e[0]] ?? "",
      project: s[e[1]] ?? "",
      model: s[e[2]] ?? "",
      input: e[3],
      output: e[4],
      cached: e[5],
      cost: e[6],
      extra: e[7],
    };
  }

  private bump(key: string, by: Bucket): void {
    const add = (now: Bucket | undefined): Bucket => {
      const at = now ?? [0, 0, 0, null];
      return [
        at[0] + by[0],
        at[1] + by[1],
        at[2] + by[2],
        by[3] === null ? at[3] : (at[3] ?? 0) + by[3],
      ];
    };
    this.deltas.set(key, add(this.deltas.get(key)));
    const next = add(this.state.buckets[key]);
    if (isEmpty(next)) delete this.state.buckets[key];
    else this.state.buckets[key] = next;
  }

  /** Count `a` once with no entry kept: for a source that never repeats one. */
  add(a: Answer): void {
    this.bump(bucketKey(a.day, a.project, a.model), [
      a.input,
      a.output,
      a.cached,
      a.cost,
    ]);
  }

  /** Set (or replace) the answer under `id`. */
  set(id: string, a: Answer): void {
    const before = this.get(id);
    if (before)
      this.bump(bucketKey(before.day, before.project, before.model), [
        -before.input,
        -before.output,
        -before.cached,
        before.cost === null ? null : -before.cost,
      ]);
    this.bump(bucketKey(a.day, a.project, a.model), [
      a.input,
      a.output,
      a.cached,
      a.cost,
    ]);
    this.state.entries[id] = [
      this.intern(a.day),
      this.intern(a.project),
      this.intern(a.model),
      a.input,
      a.output,
      a.cached,
      a.cost,
      a.extra ?? 0,
    ];
  }
}

/** The rows' increments that take an earlier read's contribution back out. */
export function takeBack(state: LedgerState): Map<string, Bucket> {
  const out = new Map<string, Bucket>();
  for (const [key, [input, output, cached, cost]] of Object.entries(
    state.buckets,
  ))
    out.set(key, [-input, -output, -cached, cost === null ? null : -cost]);
  return out;
}
