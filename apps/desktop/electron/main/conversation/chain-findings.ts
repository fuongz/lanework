// What a failing chain check found (BE-36): the check's output read for
// findings, with no model call, and the normalised keys that tell one
// round's findings from the next's.
//
// A finding is `{ what, where, fix }`. `fix` stays null in V1: no model
// writes one. The extractor is generic: it reads `path:line` lines with
// error wording, TypeScript `TSxxxx`, ESLint's stylish rows, test runners'
// failed cases, and (only when none of those matched) summary counts. An
// output with none of them yields one finding made of its last lines.
//
// Nothing here imports Electron.

import { createHash } from "node:crypto";
import { CHAIN_FINDINGS_MAX } from "../../../shared/conductor-chains";

/** A finding's `what`, cut to this. */
const WHAT_MAX = 200;
/** The last lines the fallback finding takes. */
const FALLBACK_LINES = 6;

export interface ChainFinding {
  what: string;
  /** `file:line` (relative when the check's folder is known), or null. */
  where: string | null;
  /** Reserved for a model-written fix; always null in V1. */
  fix: null;
}

/** One round's open findings, as a chain keeps them. */
export interface RoundFindings {
  round: number;
  /** The real number of open findings, not the capped list's length. */
  count: number;
  /**
   * The kept findings' normalised keys (NOTE: so the hash covers the first
   * {@link CHAIN_FINDINGS_MAX}, not the ones cut), at most {@link CHAIN_FINDINGS_MAX}. */
  keys: string[];
}

const ANSI = new RegExp(
  `${String.fromCharCode(27)}(?:\\[[0-?]*[ -/]*[@-~]|\\][^${String.fromCharCode(7)}]*(?:${String.fromCharCode(7)}|${String.fromCharCode(27)}\\\\)|[@-Z\\\\-_])`,
  "g",
);

/** `text` without ANSI escapes. */
export function stripAnsi(text: string): string {
  return text.replace(ANSI, "");
}

const TEMP_DIR =
  /(?:\/private)?\/(?:var\/folders\/[^\s/]+\/[^\s/]+\/T|tmp|var\/tmp)(?:\/[^\s:()'"]*)?/g;
const ABSOLUTE_PATH =
  /(?:[A-Za-z]:)?(?:\/|\\)(?:[^\s:()'"\\/]+(?:\/|\\))+[^\s:()'"\\/]*/g;
/** Where a project's own files usually start, below an unknown root. */
const ROOT_MARKERS = new Set([
  "src",
  "apps",
  "packages",
  "lib",
  "test",
  "tests",
  "electron",
  "shared",
  "app",
  "e2e",
  "scripts",
]);

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Make `text` comparable across runs: no ANSI, timestamps, durations, temp
 * dirs, hex ids or PIDs, and absolute paths made relative to `root` (or,
 * without one, to the first folder that looks like a project's own).
 */
export function normaliseText(text: string, root?: string): string {
  let out = stripAnsi(text).replace(/\r/g, "");
  out = out.replace(TEMP_DIR, "<tmp>");
  if (root) {
    const base = root.replace(/[\\/]+$/, "");
    if (base)
      out = out.replace(new RegExp(`${escapeRegExp(base)}[\\\\/]?`, "g"), "");
  }
  out = out.replace(ABSOLUTE_PATH, (path) => {
    if (path.startsWith("<tmp>")) return path;
    const parts = path.split(/[\\/]+/).filter(Boolean);
    const at = parts.findIndex((part) => ROOT_MARKERS.has(part));
    return (at >= 0 ? parts.slice(at) : parts.slice(-1)).join("/");
  });
  return (
    out
      // 2026-01-02T03:04:05.678Z, 03:04:05, 03:04:05.678
      .replace(
        /\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:[.,]\d+)?(?:Z|[+-]\d{2}:?\d{2})?/g,
        "",
      )
      .replace(/\b\d{1,2}:\d{2}:\d{2}(?:[.,]\d+)?\b/g, "")
      // 12ms, 1.5s, [3.2ms], (45 ms), "in 2.1 seconds"
      .replace(
        /[[(]?\b\d+(?:\.\d+)?\s?(?:ms|µs|us|ns|s|sec|secs|seconds|m|min)\b[\])]?/g,
        "",
      )
      // pid 1234, PID: 1234, [1234]
      .replace(/\bpid[:= ]\s*\d+/gi, "pid")
      .replace(/\[\d{3,}\]/g, "")
      // 0x1f2e3d, 7a3f9c1e… (8+ hex digits with at least one letter and one digit)
      .replace(/\b0x[0-9a-f]+\b/gi, "")
      .replace(/\b(?=[0-9a-f]*[a-f])(?=[0-9a-f]*\d)[0-9a-f]{8,}\b/gi, "")
      .replace(/\s+/g, " ")
      .trim()
  );
}

const TS_PAREN = /^(.+?)\((\d+),\d+\):\s*error\s+(TS\d+:.*)$/;
const TS_COLON = /^(.+?):(\d+):\d+\s+-\s+error\s+(TS\d+:.*)$/;
const LOCATED =
  /^\s*(?:[>●✖✗✘×!]\s*)?((?:[A-Za-z]:)?[^\s:()]*\.[A-Za-z0-9]+):(\d+)(?::\d+)?[:\s-]+(.*)$/;
const WORDING =
  /\b(?:error|errors|fail|failed|failure|failing|panic|fatal)\b|[✗✘×]/i;
const ESLINT_FILE = /^\s*((?:[A-Za-z]:)?[^\s:()]+\.[A-Za-z0-9]+)\s*$/;
const ESLINT_ROW = /^\s+(\d+):\d+\s+(?:error|warning)\s+(.*?)\s*$/;
const CASE =
  /^\s*(?:(?:[✗✘×]|\(fail\)|FAIL|FAILED|not ok(?: \d+)?(?: -)?)\s+)(.+)$/;
const SUMMARY = /\b(\d+)\s+(?:failed|failing|fail|errors?)\b/i;

function cut(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= WHAT_MAX ? flat : `${flat.slice(0, WHAT_MAX - 1)}…`;
}

/**
 * The findings in a check's output, at most {@link CHAIN_FINDINGS_MAX},
 * without repeats. Never empty for a non-empty output.
 *
 * @param root The check's folder: a finding's path is made relative to it.
 */
export function extractFindings(output: string, root?: string): ChainFinding[] {
  return extractFindingReport(output, root).findings;
}

/**
 * As {@link extractFindings}, with the real number found before the cap
 * (BE-36): progress is judged on `total`, so 50 errors falling to 40 reads
 * as falling though both lists hold 30.
 */
export function extractFindingReport(
  output: string,
  root?: string,
): { findings: ChainFinding[]; total: number } {
  const rel = (path: string) => normaliseText(path, root);
  const found: ChainFinding[] = [];
  const seen = new Set<string>();
  const add = (what: string, where: string | null) => {
    const finding: ChainFinding = {
      what: cut(normaliseForDisplay(what, root)),
      where,
      fix: null,
    };
    if (!finding.what) return;
    const key = findingKey(finding);
    if (seen.has(key)) return;
    seen.add(key);
    found.push(finding);
  };
  const lines = stripAnsi(output).split(/\r?\n/);
  let file: string | null = null;
  let summary: string | null = null;
  for (const line of lines) {
    const ts = TS_PAREN.exec(line) ?? TS_COLON.exec(line);
    if (ts) {
      add(ts[3] ?? "", `${rel(ts[1] ?? "")}:${ts[2]}`);
      continue;
    }
    const row = ESLINT_ROW.exec(line);
    if (row && file) {
      add(row[2] ?? "", `${rel(file)}:${row[1]}`);
      continue;
    }
    const header = ESLINT_FILE.exec(line);
    if (header) {
      file = header[1] ?? null;
      continue;
    }
    const located = LOCATED.exec(line);
    if (located && WORDING.test(located[3] ?? "")) {
      add(located[3] ?? "", `${rel(located[1] ?? "")}:${located[2]}`);
      continue;
    }
    const failed = CASE.exec(line);
    if (failed) {
      const name = (failed[1] ?? "").replace(/\s*\[[\d.]+\s?m?s\]\s*$/, "");
      const path =
        /^((?:[A-Za-z]:)?[^\s:()]*\.[A-Za-z0-9]+)\s+[>›]\s+(.+)$/.exec(name);
      if (path) add(path[2] ?? "", rel(path[1] ?? ""));
      else add(name, null);
      continue;
    }
    const count = SUMMARY.exec(line);
    if (count && !summary) summary = count[0];
  }
  if (found.length === 0 && summary) add(summary, null);
  if (found.length === 0) {
    const last = lines
      .map((line) => line.trim())
      .filter(Boolean)
      .slice(-FALLBACK_LINES)
      .join("\n");
    if (last) add(last, null);
  }
  return {
    findings: found.slice(0, CHAIN_FINDINGS_MAX),
    total: found.length,
  };
}

/** A finding's text for a prompt: its path made relative, nothing else dropped. */
function normaliseForDisplay(text: string, root?: string): string {
  let out = stripAnsi(text);
  if (root) {
    const base = root.replace(/[\\/]+$/, "");
    if (base) out = out.split(`${base}/`).join("");
  }
  return out;
}

/** A finding's key: the same finding in two rounds has the same key. */
export function findingKey(finding: ChainFinding): string {
  return normaliseText(`${finding.where ?? ""} ${finding.what}`);
}

/** The keys of `findings`, in order. */
export function findingKeys(findings: ChainFinding[]): string[] {
  return findings.map(findingKey);
}

/** A short, order-free hash of a set of keys, for the ledger. */
export function keysHash(keys: string[]): string {
  return createHash("sha256")
    .update([...keys].sort().join("\n"))
    .digest("hex")
    .slice(0, 16);
}

/**
 * `findings` as the numbered list `{{findings}}` fills; "" for none. With a
 * `total` past the list, it ends on "and N more".
 */
export function formatFindings(
  findings: ChainFinding[],
  total = findings.length,
): string {
  const lines = findings.map(
    (finding, index) =>
      `${index + 1}. ${finding.where ? `${finding.where}: ` : ""}${finding.what}`,
  );
  if (total > findings.length)
    lines.push(`…and ${total - findings.length} more`);
  return lines.join("\n");
}
