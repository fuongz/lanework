// Antigravity's own conversation history, decoded for the token backfill
// (BE-25/D16): one SQLite file per conversation (`conversations/<id>.db`),
// whose generations and steps carry protobuf blobs with the usage of each
// model call.
//
// The field numbers and the merging below follow t3 code's reader
// (`antigravityUsageReader.ts`), which learned them from agy's files, so the
// two read the same numbers off the same file. They are not a published
// format: a shape this reads wrongly is skipped and counted (`skipped`),
// never fatal, and a file that is not a conversation store reads as null.
//
// NOTE: Read-only. A file is opened `readOnly`, inside one transaction, and
// nothing in it is written or deleted.
import { stat } from "node:fs/promises";

type FieldValue = number | bigint | Uint8Array;
type Fields = Map<number, FieldValue[]>;

const utf8 = new TextDecoder("utf-8", { fatal: true });

// The protobuf messages' fields read; every other field is skipped unread.
const ROOT_FIELDS: ReadonlySet<number> = new Set([1]);
const GEN_FIELDS: ReadonlySet<number> = new Set([3, 4, 9, 17, 19, 21]);
const STEP_FIELDS: ReadonlySet<number> = new Set([1, 8, 9, 24, 28]);
const STEP_MODEL_FIELDS: ReadonlySet<number> = new Set([1, 8, 12]);
const USAGE_FIELDS: ReadonlySet<number> = new Set([
  1, 2, 3, 4, 5, 7, 9, 10, 11, 12,
]);
const RETRY_FIELDS: ReadonlySet<number> = new Set([2]);
const TIME_WRAPPER_FIELDS: ReadonlySet<number> = new Set([4]);
const TIMESTAMP_FIELDS: ReadonlySet<number> = new Set([1, 2]);
const TRAJECTORY_FIELDS: ReadonlySet<number> = new Set([2]);

/** Read the wanted fields of one protobuf message; throws on a bad one. */
export function fields(
  bytes: Uint8Array,
  wanted?: ReadonlySet<number>,
): Fields {
  let offset = 0;
  const result: Fields = new Map();
  const varint = (): number | bigint => {
    const first = bytes[offset++];
    if (first === undefined) throw new Error("Invalid protobuf varint");
    if (first < 128) return first;
    let value = BigInt(first & 127);
    for (let shift = 7n; shift < 70n; shift += 7n) {
      const byte = bytes[offset++];
      if (byte === undefined || (shift === 63n && byte > 1))
        throw new Error("Invalid protobuf varint");
      value |= BigInt(byte & 127) << shift;
      if (byte < 128)
        return value > BigInt(Number.MAX_SAFE_INTEGER) ? value : Number(value);
    }
    throw new Error("Invalid protobuf varint");
  };
  while (offset < bytes.length) {
    const tag = varint();
    if (typeof tag !== "number") throw new Error("Invalid protobuf field");
    const number = Math.floor(tag / 8);
    const wire = tag % 8;
    if (number === 0) throw new Error("Invalid protobuf field");
    let value: FieldValue;
    if (wire === 0) value = varint();
    else if (wire === 1 || wire === 5 || wire === 2) {
      const length = wire === 2 ? varint() : wire === 1 ? 8 : 4;
      if (typeof length !== "number")
        throw new Error("Invalid protobuf field length");
      if (length > bytes.length - offset)
        throw new Error("Truncated protobuf field");
      if (wire !== 2 || (wanted !== undefined && !wanted.has(number))) {
        offset += length;
        continue;
      }
      value = bytes.subarray(offset, offset + length);
      offset += length;
    } else throw new Error("Unsupported protobuf wire type");
    if (wanted !== undefined && !wanted.has(number)) continue;
    const entries = result.get(number);
    if (entries === undefined) result.set(number, [value]);
    else entries.push(value);
  }
  return result;
}

const numberAt = (value: Fields, key: number): number => {
  const entry = value.get(key)?.[0];
  return typeof entry === "number" ? entry : 0;
};
const bytesAt = (value: Fields, key: number): Uint8Array | undefined => {
  const entry = value.get(key)?.[0];
  return entry instanceof Uint8Array ? entry : undefined;
};
const nested = (
  value: Fields,
  key: number,
  wanted?: ReadonlySet<number>,
): Fields => {
  const bytes = bytesAt(value, key);
  return bytes === undefined ? new Map() : fields(bytes, wanted);
};
const textAt = (value: Fields, key: number): string => {
  const bytes = bytesAt(value, key);
  return bytes === undefined ? "" : utf8.decode(bytes).trim();
};
const timestamp = (value: Fields): number | null => {
  const seconds = numberAt(value, 1);
  return seconds > 0
    ? seconds * 1000 + Math.floor(numberAt(value, 2) / 1_000_000)
    : null;
};

/**
 * Model names for the numbers agy writes when a record carries no name.
 * t3 code's table, cross-checked there against ccusage's Antigravity parser;
 * a name read from the file itself always wins over it.
 */
const MODEL_IDS: Record<number, string> = {
  246: "gemini-2.5-pro",
  312: "gemini-2.5-flash",
  313: "gemini-2.5-flash-thinking",
  329: "gemini-2.5-flash-thinking",
  330: "gemini-2.5-flash-lite",
  281: "claude-sonnet-4",
  282: "claude-sonnet-4",
  290: "claude-opus-4",
  291: "claude-opus-4",
  333: "claude-sonnet-4-5",
  334: "claude-sonnet-4-5",
  340: "claude-haiku-4-5",
  341: "claude-haiku-4-5",
  342: "gpt-oss-120b-medium",
  1026: "claude-opus-4-6",
  1035: "claude-sonnet-4-6",
  1016: "gemini-3.1-pro",
  1036: "gemini-3.1-pro",
  1037: "gemini-3.1-pro",
  1018: "gemini-3-flash-preview",
  1084: "gemini-3-flash-preview",
  1047: "gemini-3-flash-preview",
  1020: "gemini-3.5-flash-medium",
  1021: "gemini-3.1-flash-image",
  1050: "gemini-3.1-flash-lite",
  1071: "gemini-3.6-flash-high",
  1072: "gemini-3.6-flash-medium",
  1073: "gemini-3.6-flash-low",
  1132: "gemini-3.5-flash-high",
  1133: "gemini-3.5-flash-high",
  1187: "gemini-3.5-flash-extra-low",
  1196: "gemini-3.6-flash",
  1266: "gemini-3.6-flash",
  1298: "gemini-3.7-flash-high",
  1299: "gemini-3.7-flash-medium",
  1300: "gemini-3.7-flash-low",
  1301: "gemini-3.7-flash-tiered",
  1318: "gemini-3.8-flash-high",
  1319: "gemini-3.8-flash-medium",
  1320: "gemini-3.8-flash-low",
  1322: "gemini-3.8-flash-tiered",
  1402: "claude-opus-5-5",
  1417: "gemini-4-argon",
  1418: "gemini-4-argon",
  1419: "gemini-4-argon",
  1427: "gemini-4-carbon",
  1437: "gemini-4-carbon",
  1525: "gemini-4-hydrogen",
  1526: "gemini-4-hydrogen",
  1527: "gemini-4-hydrogen",
  1532: "gemini-4-neon",
  1533: "gemini-4-neon",
};

/** A name as agy wrote it, as an id: `Gemini 3 Pro (High)` to `gemini-3-pro-high`. */
function modelName(name: string): string {
  if (!name) return "";
  const normalized = name
    .toLowerCase()
    .replace(/\s*\(([^)]*)\)\s*$/, "-$1")
    .replace(/\s+/g, "-");
  return normalized.startsWith("claude-")
    ? normalized
        .replace(/^claude-(\d+(?:\.\d+)?)-(sonnet|opus|haiku)/, "claude-$2-$1")
        .replaceAll(".", "-")
    : normalized;
}

const isConcrete = (model: string): boolean =>
  /^(?:gemini-\d|claude-(?:sonnet|opus|haiku)-\d|gpt-)/.test(model) &&
  !/^gemini-3-flash-(?:agent(?:-[ab])?|[ab])$/.test(model);

/** The base model a routing or effort variant is priced as. */
export function baseModel(model: string): string {
  return model.replace(
    /-(?:extra-low|low|medium|high|tiered|control|thinking|agent|orchestrator|trial|n|r)$/,
    "",
  );
}

function rememberModel(
  models: Map<number, string | null>,
  id: number,
  model: string,
): void {
  const previous = models.get(id);
  if (previous === undefined) models.set(id, model);
  else if (
    previous !== model &&
    (previous === null || baseModel(previous) !== baseModel(model))
  )
    models.set(id, null);
}

interface Metadata {
  model: string;
  modelId: number;
  timestampMs: number | null;
  usages: Fields[];
}

function metadata(bytes: Uint8Array, step: boolean): Metadata {
  const root = fields(bytes, step ? STEP_FIELDS : ROOT_FIELDS);
  if (!step && bytesAt(root, 1) === undefined)
    throw new Error("Missing generation metadata");
  const data = step ? root : nested(root, 1, GEN_FIELDS);
  const model = step ? nested(data, 24, STEP_MODEL_FIELDS) : data;
  const usage = bytesAt(data, step ? 9 : 4);
  // Copied: a subarray would keep the row's whole blob alive.
  const primary =
    usage === undefined ? undefined : fields(usage.slice(), USAGE_FIELDS);
  const usages = primary === undefined ? [] : [primary];
  for (const retry of data.get(step ? 28 : 17) ?? []) {
    if (!(retry instanceof Uint8Array)) throw new Error("Invalid retry");
    const inner = bytesAt(fields(retry, RETRY_FIELDS), 2);
    if (inner !== undefined) usages.push(fields(inner.slice(), USAGE_FIELDS));
  }
  const names = [
    textAt(model, step ? 12 : 19),
    textAt(model, step ? 8 : 21),
  ].map(modelName);
  return {
    model:
      names.find(isConcrete) ??
      names.find((name) => name && !/^model[_-]/.test(name)) ??
      "",
    modelId:
      numberAt(model, step ? 1 : 3) ||
      (primary === undefined ? 0 : numberAt(primary, 1)),
    timestampMs: step
      ? (timestamp(nested(data, 8, TIMESTAMP_FIELDS)) ??
        timestamp(nested(data, 1, TIMESTAMP_FIELDS)))
      : timestamp(
          nested(nested(data, 9, TIME_WRAPPER_FIELDS), 4, TIMESTAMP_FIELDS),
        ),
    usages,
  };
}

/** One model call's tokens, as the file states them. */
export interface UsageRecord {
  /** Epoch ms; the best time the file gave, else the fallback. */
  at: number;
  /** The model's name, `""` when none could be told. */
  model: string;
  /** Input the call sent, cache writes included, cache reads not. */
  input: number;
  /** Output, thinking included. */
  output: number;
  /** Input read from the cache. */
  cached: number;
}

interface Candidate {
  record: UsageRecord;
  modelId: number;
  modelQuality: number;
  timestampQuality: number;
  keys: string[];
}

function candidatesOf(
  generations: { idx: number; entry: Metadata }[],
  steps: { idx: number; entry: Metadata }[],
  trajectoryAt: number | null,
  fallbackAt: number,
): Candidate[] {
  const out: Candidate[] = [];
  const generationAt = new Map(
    generations.map(({ idx, entry }) => [idx, entry]),
  );
  for (const [source, entries] of [
    ["step", steps],
    ["generation", generations],
  ] as const)
    for (const { idx, entry } of entries)
      for (const usage of entry.usages) {
        const modelId = numberAt(usage, 1) || entry.modelId;
        const generation =
          source === "step" ? generationAt.get(idx) : undefined;
        // A retry can use another model than its generation or step.
        const matches = (m: Metadata) => modelId === 0 || m.modelId === modelId;
        const model =
          matches(entry) && entry.model
            ? entry.model
            : generation && matches(generation)
              ? generation.model
              : "";
        // Field 3 is the output; 9 and 10 its parts (thinking, then text).
        const output = Math.max(
          numberAt(usage, 3),
          numberAt(usage, 9) + numberAt(usage, 10),
        );
        const input = numberAt(usage, 2) + numberAt(usage, 4);
        const cached = numberAt(usage, 5);
        if (input + output + cached === 0) continue;
        out.push({
          record: {
            at: entry.timestampMs ?? trajectoryAt ?? fallbackAt,
            model,
            input,
            output,
            cached,
          },
          modelId,
          modelQuality: isConcrete(model) ? 4 : model ? 1 : 0,
          timestampQuality:
            entry.timestampMs !== null ? 2 : trajectoryAt !== null ? 1 : 0,
          keys: ([11, 12, 7] as const).flatMap((key) => {
            const id = textAt(usage, key);
            return id ? [`antigravity:${key}:${id}`] : [];
          }),
        });
      }
  return out;
}

/**
 * Calls that name the same request (a step and its generation, a retry
 * written twice) are one: they are merged on the ids they share, keeping the
 * larger of each count, the better name and the earlier trustworthy time.
 */
function mergeCandidates(
  candidates: Candidate[],
  learned: Map<number, string | null>,
): UsageRecord[] {
  const parent: number[] = [];
  const group: Candidate[] = [];
  const identities = new Map<string, number>();
  const find = (index: number): number => {
    let root = index;
    while (parent[root] !== root) root = parent[root] as number;
    while (index !== root) {
      const next = parent[index] as number;
      parent[index] = root;
      index = next;
    }
    return root;
  };
  for (const candidate of candidates) {
    const known = learned.get(candidate.modelId);
    const fallback = known === null ? undefined : MODEL_IDS[candidate.modelId];
    const model =
      (candidate.modelQuality === 4 ? candidate.record.model : "") ||
      known ||
      fallback ||
      candidate.record.model ||
      "";
    const resolved: Candidate = {
      ...candidate,
      record: { ...candidate.record, model },
      modelQuality:
        candidate.modelQuality === 4
          ? 4
          : known
            ? 3
            : fallback
              ? 2
              : candidate.modelQuality,
    };
    const index = group.push(resolved) - 1;
    parent[index] = index;
    for (const key of resolved.keys) {
      const existing = identities.get(key);
      if (existing !== undefined) {
        const a = find(index);
        const b = find(existing);
        if (a !== b) {
          const target = group[a] as Candidate;
          const source = group[b] as Candidate;
          const better =
            source.modelQuality > target.modelQuality ? source : target;
          const earlier =
            source.timestampQuality > target.timestampQuality ||
            (source.timestampQuality === target.timestampQuality &&
              source.record.at < target.record.at)
              ? source
              : target;
          target.record = {
            at: earlier.record.at,
            model: better.record.model,
            input: Math.max(target.record.input, source.record.input),
            output: Math.max(target.record.output, source.record.output),
            cached: Math.max(target.record.cached, source.record.cached),
          };
          target.modelQuality = better.modelQuality;
          target.timestampQuality = earlier.timestampQuality;
          parent[b] = a;
        }
      }
      identities.set(key, find(index));
    }
  }
  return group.flatMap((candidate, index) =>
    parent[index] === index ? [candidate.record] : [],
  );
}

/** What one conversation file held. */
export interface DecodedConversation {
  records: UsageRecord[];
  /** Rows (or the trajectory's time) whose shape was not understood. */
  skipped: number;
}

const GENERATION_PAGE_ROWS = 1;
const STEP_PAGE_ROWS = 256;
const yieldNow = () => new Promise<void>((done) => setImmediate(done));

/**
 * The model calls of one conversation file.
 *
 * @param fallbackAt The time for a call the file gave none: the file's.
 * @returns Null when the file is not a conversation store (an index such as
 *   `conversation_summaries.db`); "unreadable" when SQLite cannot open it
 *   (or it vanished): a file to count as skipped, and to try again once it
 *   changes.
 */
export async function decodeConversation(
  path: string,
  fallbackAt: number,
): Promise<DecodedConversation | null | "unreadable"> {
  if (!(await stat(path).catch(() => null))?.isFile()) return "unreadable";
  let db: import("node:sqlite").DatabaseSync | null = null;
  try {
    const driver = await import("node:sqlite");
    db = new driver.DatabaseSync(path, { readOnly: true });
    db.exec("PRAGMA busy_timeout = 100");
    db.exec("BEGIN");
    const tables = new Set(
      db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
        .all()
        .map((row) => String(row.name)),
    );
    if (!tables.has("gen_metadata") && !tables.has("steps")) return null;
    let skipped = 0;
    const readMetadata = async (
      query: string,
      pageRows: number,
      step: boolean,
    ) => {
      const statement = (db as import("node:sqlite").DatabaseSync).prepare(
        query,
      );
      const entries: { idx: number; entry: Metadata }[] = [];
      let after = Number.NEGATIVE_INFINITY;
      for (;;) {
        const rows = statement.all(after, pageRows);
        let last = after;
        for (const row of rows) {
          if (typeof row.row_id === "number") last = row.row_id;
          const data = row.data;
          if (data === null || data === undefined) continue;
          try {
            if (typeof row.idx !== "number" || !(data instanceof Uint8Array))
              throw new Error("Unexpected row");
            entries.push({ idx: row.idx, entry: metadata(data, step) });
          } catch {
            // A shape this does not know: counted, never fatal.
            skipped += 1;
          }
        }
        if (rows.length < pageRows) break;
        after = last;
        await yieldNow();
      }
      return entries.sort((a, b) => a.idx - b.idx);
    };
    const generations = tables.has("gen_metadata")
      ? await readMetadata(
          "SELECT rowid AS row_id, idx, data FROM gen_metadata WHERE rowid > ? ORDER BY rowid LIMIT ?",
          GENERATION_PAGE_ROWS,
          false,
        )
      : [];
    let trajectoryAt: number | null = null;
    if (tables.has("trajectory_metadata_blob")) {
      for (const row of db
        .prepare("SELECT data FROM trajectory_metadata_blob")
        .all()) {
        try {
          if (!(row.data instanceof Uint8Array)) throw new Error("Unexpected");
          trajectoryAt ??= timestamp(
            nested(fields(row.data, TRAJECTORY_FIELDS), 2, TIMESTAMP_FIELDS),
          );
        } catch {
          skipped += 1;
        }
      }
    }
    const steps = tables.has("steps")
      ? await readMetadata(
          "SELECT rowid AS row_id, idx, metadata AS data FROM steps WHERE rowid > ? ORDER BY rowid LIMIT ?",
          STEP_PAGE_ROWS,
          true,
        )
      : [];
    const learned = new Map<number, string | null>();
    for (const { entry } of [...generations, ...steps])
      if (entry.modelId > 0 && isConcrete(entry.model))
        rememberModel(learned, entry.modelId, entry.model);
    return {
      records: mergeCandidates(
        candidatesOf(generations, steps, trajectoryAt, fallbackAt),
        learned,
      ),
      skipped,
    };
  } catch {
    return "unreadable";
  } finally {
    try {
      db?.exec("ROLLBACK");
    } catch {
      // Not in a transaction: nothing to end.
    }
    try {
      db?.close();
    } catch {
      // Closed already.
    }
  }
}
