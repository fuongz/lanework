// What a finished worker's files show by themselves (FE-191), before anyone
// reads its report: no model, only git and the disk.
//
// - `exists`: each file its brief says it creates is there.
// - `scope`: nothing outside its write scope changed.
// - `intact`: no file was emptied, shrank below half, or holds only a TODO.
//
// A certain failure costs the worker a turn (the run engine sends it back
// once), so only what cannot be read another way is one. Anything the brief
// may have asked for is `unsure`, which is for the lead to look at.
//
// NOTE: A write scope is what a task MAY write, never what it must: a scope
// with no file at it is not a failure by itself. Only a scope that names one
// file exactly is a declared file; one under a folder scope is at most unsure.
//
// Nothing here imports Electron.
import type {
  FactCheck,
  FactId,
  FactResult,
} from "../../../shared/orchestration";
import { type WorkerFile, type WorkerTree, workerFiles } from "./git";

/** The most findings one fact keeps. */
const DETAILS_MAX = 20;
/** A file shorter than this (spaces aside) is not judged for shrinking. */
const SHRINK_FROM = 400;

export interface FactInput {
  title: string;
  prompt: string;
  /** What the lead told the worker since. */
  messages: readonly string[];
  /** The task's write scopes. */
  scopes: readonly string[];
  /** Changed files it may not write. */
  outside: readonly string[];
  files: readonly WorkerFile[];
  /** Files too many to read: said, never taken as fine. */
  unread: number;
  /** Background jobs it left still run: its files may still change. */
  jobs: boolean;
  /** Why the files could not be read; absent when they were. */
  failure?: string;
}

export interface Facts {
  check: FactCheck;
  /** What failed for certain, in words for the worker; empty for nothing. */
  certain: string[];
}

/** Words that may ask for a file to go, to be emptied, or to be a stub. */
const REMOVES =
  /\b(?:delet|remov|empt|clear|drop(?!down)|blank|truncat|strip|mov(?:e|ing)|stub|placeholder|todo|fixme|reset|renam|replac|retir|prun|skeleton|scaffold)/i;
/** Words that may ask for a file to get much shorter, on top of those. */
const SHRINKS =
  /\b(?:refactor|simplif|split|extract|rewrit|migrat|dedup|duplicat|reduc|short|shrink|small|trim|clean|consolidat|merg|inlin|condens|slim|cut|convert|generat|rework|restructur|redesign|unif|compress|minif)/i;
/** A letter outside a-z: the word lists above cannot read this brief. */
const OTHER_LANGUAGE = /(?![a-z])\p{L}/iu;
/** A sentence with one of these does not plainly say a file is created. */
const HEDGED =
  /\b(?:if|unless|when|where|optional(?:ly)?|may|might|can|could|should|consider|not|never|without|either|or|maybe|instead|already|e\.g|example|needed|necessary)\b|n't\b/i;
/** Files that are empty on purpose. */
const EMPTY_BY_NAME = /(?:^|\/)(?:__init__\.py|py\.typed|\.(?:git)?keep)$/i;

/** Whether the brief plainly says it creates the file at `path`. */
export function saysItCreates(brief: string, path: string): boolean {
  const name = path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const says = new RegExp(
    `\\b(?:(?:create|write)\\s+(?:(?:a|an|the|new|file|module|component|script|test|spec)\\s+){0,4}|add\\s+(?:a\\s+|the\\s+)?new\\s+file\\s+)[\`"']?${name}(?=[\`"'\\s,;:)]|\\.?$|\\.\\s)`,
    "i",
  );
  return brief
    .split(/\r?\n|(?<=[.!?;])\s+/)
    .some((sentence) => says.test(sentence) && !HEDGED.test(sentence));
}

/**
 * `brief` without the names of `paths`: a file called `empty-state.md` does
 * not ask for anything to be emptied.
 *
 * NOTE: Only names that cannot be a plain word (a slash or an extension in
 * them): a folder `remove` would take the verb out of the brief with it.
 */
function withoutNames(brief: string, paths: readonly string[]): string {
  const names = paths
    .flatMap((path) => [path, path.slice(path.lastIndexOf("/") + 1)])
    .filter((name) => /[^/]\/[^/]|[^./]\.[a-z0-9]+$/i.test(name))
    .sort((a, b) => b.length - a.length);
  return names.reduce((text, name) => text.replaceAll(name, " "), brief);
}

const isBinary = (bytes: Buffer) => bytes.subarray(0, 8000).includes(0);
/** How many characters it holds, spaces aside. */
const ink = (text: string) => text.replace(/\s+/g, "").length;

/** Whether all a file holds is comments or bare lines that say TODO. */
export function onlyPlaceholder(text: string): boolean {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const left = /\b(?:TODO|FIXME|TBD|placeholder)\b/i;
  return (
    lines.length > 0 &&
    lines.length <= 20 &&
    lines.some((line) => left.test(line)) &&
    lines.every(
      (line) =>
        /^(?:\/\/|\/\*|\*|#|--|<!--|;|\{\/\*)/.test(line) ||
        /^(?:TODO|FIXME|TBD|placeholder)\b[^(){}=;]*$/i.test(line),
    )
  );
}

/** How a file lost what it held, or null when it did not. */
function damage(
  file: WorkerFile,
): { kind: "gone" | "hollow" | "halved"; text: string } | null {
  const { path, before, now } = file;
  if (file.status === "D") return { kind: "gone", text: `${path} was deleted` };
  // A link, or a file git does not hold: nothing to compare.
  if (!now || (file.status !== "A" && file.status !== "M")) return null;
  if ((before && isBinary(before)) || isBinary(now))
    return before?.length && !now.length
      ? { kind: "hollow", text: `${path} is empty now` }
      : null;
  const text = now.toString("utf8");
  const had = before?.toString("utf8") ?? null;
  const size = ink(text);
  const was = had === null ? 0 : ink(had);
  if (!size) {
    if (had !== null)
      return was ? { kind: "hollow", text: `${path} is empty now` } : null;
    return EMPTY_BY_NAME.test(path)
      ? null
      : { kind: "hollow", text: `${path} is a new file with nothing in it` };
  }
  if (onlyPlaceholder(text) && !(had && onlyPlaceholder(had)))
    return { kind: "hollow", text: `${path} holds only a placeholder` };
  if (was >= SHRINK_FROM && size * 2 < was)
    return {
      kind: "halved",
      text: `${path} shrank from ${was} to ${size} characters, spaces aside`,
    };
  return null;
}

/** Judge what was read. */
export function judgeFacts(input: FactInput): Facts {
  const { files, scopes, outside, messages } = input;
  const brief = [input.title, input.prompt, ...messages].join("\n");
  const words = withoutNames(brief, [
    ...scopes,
    ...files.map((file) => file.path),
  ]);
  const foreign = OTHER_LANGUAGE.test(brief);
  const certain: string[] = [];
  const found: Record<FactId, { failed: string[]; unsure: string[] }> = {
    exists: { failed: [], unsure: [] },
    scope: { failed: [], unsure: [] },
    intact: { failed: [], unsure: [] },
  };
  const add = (id: FactId, sure: boolean, text: string) => {
    if (sure && !input.jobs) {
      found[id].failed.push(text);
      certain.push(text);
    } else found[id].unsure.push(text);
  };

  for (const path of outside)
    add("scope", true, `${path} changed, outside its write scope`);

  for (const file of files) {
    const declared = scopes.includes(file.path);
    if (declared && !file.present && file.status !== "D") {
      const asked = saysItCreates(brief, file.path);
      if (asked || /\.[a-z0-9]+$/i.test(file.path))
        add(
          "exists",
          // A later message may have dropped it.
          asked && !messages.length && !foreign,
          asked
            ? `${file.path} does not exist, and the task says to create it`
            : `${file.path} is in its write scope and does not exist`,
        );
      continue;
    }
    // Deleted under a folder scope: ordinary work, and the diff shows it.
    if (!declared && file.status === "D") continue;
    const hurt = damage(file);
    if (!hurt) continue;
    // What it held may be in another file now: moved, not lost.
    const moved =
      file.removed > 0 &&
      files.some((other) => other !== file && other.added * 2 >= file.removed);
    const asked =
      REMOVES.test(words) || (hurt.kind === "halved" && SHRINKS.test(words));
    add("intact", declared && !foreign && !asked && !moved, hurt.text);
  }
  if (input.failure)
    for (const id of ["exists", "intact"] as const)
      add(id, false, `its files could not be read: ${input.failure}`);
  if (input.unread)
    add(
      "intact",
      false,
      `${input.unread} more changed files were not read: too many`,
    );
  if (input.jobs)
    for (const fact of Object.values(found))
      if (fact.unsure.length)
        fact.unsure.push("a background job still runs, so this may change");

  const facts: FactResult[] = (["exists", "scope", "intact"] as const).map(
    (id) => {
      const { failed, unsure } = found[id];
      return {
        id,
        state: failed.length ? "failed" : unsure.length ? "unsure" : "passed",
        details: [...failed, ...unsure].slice(0, DETAILS_MAX),
      };
    },
  );
  return { check: { facts, at: Date.now() }, certain };
}

/** Read a stopped worker's files and judge them. */
export async function checkFacts(
  tree: WorkerTree,
  baseline: string,
  input: Omit<FactInput, "files" | "unread">,
): Promise<Facts> {
  return judgeFacts({
    ...input,
    ...(await workerFiles(tree, baseline, input.scopes)),
  });
}
