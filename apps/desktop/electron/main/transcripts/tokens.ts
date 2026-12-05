// A Claude session's tokens, summed from its transcript's own usage records
// (FE-226): every answer once, its sub-agents' transcripts added.
//
// NOTE: Node only, no Electron, as the rest of `transcripts/`.
import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { CLAUDE_SUBAGENT_FILE, eachLine } from "./jsonl";

/** The tokens of one answer, as Claude's `usage` splits them. */
interface Usage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

/** A transcript's answers, read up to `end`, kept for the next read. */
interface Tally {
  dev: number;
  ino: number;
  /** Where the whole lines read end: the next read starts there. */
  end: number;
  /** Each answer by its `message.id` (else `requestId`), counted once. */
  answers: Map<string, Usage>;
  /** What `answers` add up to, kept so a read of nothing new costs nothing. */
  sum: Usage;
}

/** The transcripts read, newest used last. */
const tallies = new Map<string, Tally>();
/** Most transcripts remembered: a busy conductor's sessions and their agents. */
const TALLIES_MAX = 512;

const zero = (): Usage => ({
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
});

/** A non-negative finite number, or 0. */
const count = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;

/** `a` plus `b`, into `a`. */
function add(a: Usage, b: Usage, sign = 1): void {
  a.input += sign * b.input;
  a.output += sign * b.output;
  a.cacheRead += sign * b.cacheRead;
  a.cacheWrite += sign * b.cacheWrite;
}

/**
 * The answer one line records, with what names it, or null.
 *
 * NOTE: Claude writes one answer as several lines (one per content block,
 * and again as it streams), each repeating the whole answer's `usage` under
 * the same `message.id`; a resumed session may copy the earlier lines in
 * again. So an answer is named by its `message.id`, else its `requestId`,
 * and only a line naming neither stands alone.
 */
function answerOf(
  text: string,
  at: number,
): { key: string; usage: Usage } | null {
  // Cheap tell first: most lines carry no usage.
  if (!text.includes('"usage"')) return null;
  let line: Record<string, unknown>;
  try {
    const value: unknown = JSON.parse(text);
    if (!value || typeof value !== "object") return null;
    line = value as Record<string, unknown>;
  } catch {
    return null;
  }
  if (line.type !== "assistant") return null;
  const message = line.message as {
    id?: unknown;
    usage?: Record<string, unknown>;
  } | null;
  const usage = message?.usage;
  if (!usage || typeof usage !== "object") return null;
  const key =
    typeof message?.id === "string"
      ? message.id
      : typeof line.requestId === "string"
        ? `req:${line.requestId}`
        : `@${at}`;
  return {
    key,
    usage: {
      input: count(usage.input_tokens),
      output: count(usage.output_tokens),
      cacheRead: count(usage.cache_read_input_tokens),
      cacheWrite: count(usage.cache_creation_input_tokens),
    },
  };
}

/**
 * `file`'s answers summed, read on from where the last read ended.
 *
 * A transcript is only appended to, so only the bytes past the last read are
 * read. The file is read from its start again when it is another one (device
 * or inode) or shorter than the last read got: it was replaced. A line still
 * being written waits for the next read.
 *
 * NOTE: When two lines of one answer differ (a streamed line written before
 * the answer ended), each field keeps the larger: the answer's own total.
 *
 * @returns null when the file cannot be read.
 */
async function tallyOf(file: string): Promise<Usage | null> {
  const info = await stat(file).catch(() => null);
  if (!info?.isFile()) {
    tallies.delete(file);
    return null;
  }
  let tally = tallies.get(file);
  if (
    !tally ||
    tally.dev !== info.dev ||
    tally.ino !== info.ino ||
    info.size < tally.end
  )
    tally = {
      dev: info.dev,
      ino: info.ino,
      end: 0,
      answers: new Map(),
      sum: zero(),
    };
  tallies.delete(file);
  if (info.size > tally.end) {
    const kept = tally;
    let at = kept.end;
    const end = await eachLine(file, kept.end, (text) => {
      const answer = answerOf(text, at);
      at += Buffer.byteLength(text) + 1;
      if (!answer) return;
      const before = kept.answers.get(answer.key);
      if (!before) {
        kept.answers.set(answer.key, answer.usage);
        add(kept.sum, answer.usage);
        return;
      }
      const most: Usage = {
        input: Math.max(before.input, answer.usage.input),
        output: Math.max(before.output, answer.usage.output),
        cacheRead: Math.max(before.cacheRead, answer.usage.cacheRead),
        cacheWrite: Math.max(before.cacheWrite, answer.usage.cacheWrite),
      };
      add(kept.sum, before, -1);
      add(kept.sum, most);
      kept.answers.set(answer.key, most);
    }).catch(() => null);
    if (end === null) return null;
    kept.end = end;
  }
  tallies.set(file, tally);
  if (tallies.size > TALLIES_MAX)
    tallies.delete(tallies.keys().next().value as string);
  return { ...tally.sum };
}

/**
 * Every sub-agent transcript of a Claude session: `<id>/subagents/`, the
 * workflow runs' agents under it included (`subagents/workflows/<run>/`).
 */
async function subagentFiles(dir: string, id: string): Promise<string[]> {
  const folder = join(dir, id, "subagents");
  const names = await readdir(folder, { recursive: true }).catch(
    () => [] as string[],
  );
  return names
    .filter((name) => {
      const base = name.split(/[\\/]/).at(-1) ?? "";
      return CLAUDE_SUBAGENT_FILE.test(base);
    })
    .map((name) => join(folder, name));
}

/**
 * Claude session `id`'s tokens: its transcript `<dir>/<id>.jsonl` and every
 * sub-agent's beside it, each answer counted once.
 *
 * @param dir Claude's folder for the project.
 * @returns null when the transcript cannot be read or holds no usage yet.
 */
export async function claudeSessionTokens(
  dir: string,
  id: string,
): Promise<{ usage: Usage; subagents: boolean } | null> {
  const own = await tallyOf(join(dir, `${id}.jsonl`));
  if (!own) return null;
  const total = { ...own };
  let subagents = false;
  for (const file of await subagentFiles(dir, id)) {
    const sub = await tallyOf(file);
    if (!sub) continue;
    if (sub.input + sub.output + sub.cacheRead + sub.cacheWrite > 0)
      subagents = true;
    add(total, sub);
  }
  if (total.input + total.output + total.cacheRead + total.cacheWrite === 0)
    return null;
  return { usage: total, subagents };
}
