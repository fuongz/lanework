// FE-235: a Bash command laid out to be read, never to be run.
//
// `displayCommand` cuts the text into steps at the top-level `&&`, `||`, `;`
// and newlines, finds the commit message of a `git commit` and names what a
// git/gh/mise step does when it is risky. It only ever returns offsets into
// the original text: each step's `text` plus its `sep` joined, in order, is the
// input character for character. It never runs a shell and never expands
// `$VAR`, globs or `~`. What it cannot read with confidence (an unclosed
// quote, a heredoc without its end marker, a `$( )` that never closes, text
// over COMMAND_DISPLAY_MAX) comes back as `ok: false` with one verbatim step.
//
// The permission matcher (`electron/main/permissions/matcher.ts`) has its own
// splitter and decides what is allowed; this one decides nothing.

/** Longer commands are not parsed: shown as one verbatim block. */
export const COMMAND_DISPLAY_MAX = 4000;

/**
 * The commit message of a `git commit -F - <<EOF` step: the heredoc body,
 * `start..end` being the lines between the opener's line and the end
 * marker's line. The step shows its opener before it and the end marker
 * after it. A `-m` message has none: the step's text already holds it.
 */
export interface CommandMessage {
  start: number;
  end: number;
  text: string;
}

/**
 * What a stretch of a commit message is, for colour only. Every kind is
 * drawn as the text it is: nothing is rendered, hidden or unescaped.
 */
export type SpanKind =
  | "text"
  | "type" // `feat(scope)!:` of a conventional subject
  | "heading" // a `# ` line
  | "bullet" // the `-` or `*` of a list line
  | "code" // a `backtick span`
  | "bold" // a `**bold**` span, markers included
  | "key" // `Co-Authored-By:` of a trailer line
  | "value"; // the rest of a trailer line

/** `input.slice(start, end)`; a step's spans are contiguous, in order. */
export interface MessageSpan {
  start: number;
  end: number;
  kind: SpanKind;
}

/**
 * What a `git add` step stages, read from its words (FE-235). `paths` are
 * literal; `all` is `.`, `-A`, `-u` and friends with no narrower path; `glob`
 * names a pattern that only git can expand.
 */
export type AddTarget =
  /** `update`: `-u`, which never stages an untracked file. */
  | { kind: "paths"; paths: string[]; update?: true }
  | { kind: "all"; update?: true }
  | { kind: "glob"; paths: string[] };

export interface CommandStep {
  /** Offsets into the input: `text` is `input.slice(start, end)`. */
  start: number;
  end: number;
  text: string;
  /**
   * What follows the step up to the next one: whitespace, the operator and
   * the whitespace after it. Empty after a fallback's only step.
   */
  sep: string;
  /** Short labels for what the step does when it matters: "push origin main". */
  risk: string[];
  message?: CommandMessage;
  /**
   * The commit message cut into coloured ranges: the heredoc body when
   * `message` is set, else the inside of the quotes of the step's single
   * `-m "…"` or `-m '…'`. Absent for anything odder (`$'…'`, a variable,
   * several `-m`): plain text.
   */
  spans?: MessageSpan[];
  /** Set for a `git` step: its subcommand and first positional argument. */
  git?: { sub: string; arg?: string };
  /**
   * Set for a plain `git add` read with confidence, and not after a `cd`
   * (the paths would be relative to another folder).
   */
  add?: AddTarget;
  /**
   * What the step does beyond its plain form ({@link extraFlags}), set with
   * `add` or `spans` when the step's whole text is accounted for: a card may
   * then show the paths or the message in the step's place, flags as labels.
   */
  flags?: string[];
  /**
   * A plain read of git state (log, status, diff…): a card may leave its line
   * out when something else is shown ({@link layoutSteps}).
   */
  readOnly?: true;
}

export interface CommandDisplay {
  /** False: not read with confidence; one verbatim step holds everything. */
  ok: boolean;
  steps: CommandStep[];
}

class Unreadable extends Error {}

function fail(): never {
  throw new Unreadable();
}

const SPACE = /[ \t\r\n]/;

interface Heredoc {
  marker: string;
  /** `<<-`: leading tabs of a body line (and the marker's) do not count. */
  strip: boolean;
  bodyStart: number;
  /** Where the end marker's line starts. */
  bodyEnd: number;
  /** Where the end marker's line ends. */
  markerEnd: number;
}

function skipSingle(t: string, i: number): number {
  const j = t.indexOf("'", i + 1);
  if (j < 0) fail();
  return j + 1;
}

function skipTick(t: string, i: number): number {
  let k = i + 1;
  while (k < t.length) {
    if (t[k] === "\\") k += 2;
    else if (t[k] === "`") return k + 1;
    else k++;
  }
  return fail();
}

function skipDouble(t: string, i: number): number {
  let k = i + 1;
  while (k < t.length) {
    const c = t[k];
    if (c === "\\") k += 2;
    else if (c === '"') return k + 1;
    else if (c === "$" && t[k + 1] === "(") k = skipParen(t, k + 1);
    else if (c === "$" && t[k + 1] === "{") k = skipBrace(t, k + 1);
    else if (c === "`") k = skipTick(t, k);
    else k++;
  }
  return fail();
}

/** `i` at `{` of `${`: the index after its `}`. */
function skipBrace(t: string, i: number): number {
  let k = i + 1;
  while (k < t.length) {
    const c = t[k];
    if (c === "\\") k += 2;
    else if (c === "'") k = skipSingle(t, k);
    else if (c === '"') k = skipDouble(t, k);
    else if (c === "$" && t[k + 1] === "{") k = skipBrace(t, k + 1);
    else if (c === "}") return k + 1;
    else k++;
  }
  return fail();
}

/** `<<`, `<<-` and the delimiter word at `i`; null for a here-string (`<<<`). */
function readOpener(
  t: string,
  i: number,
): { marker: string; strip: boolean; next: number } | null {
  if (t[i + 2] === "<") return null;
  let k = i + 2;
  const strip = t[k] === "-";
  if (strip) k++;
  while (t[k] === " " || t[k] === "\t") k++;
  let marker = "";
  const first = k;
  while (k < t.length && !SPACE.test(t[k]) && !";&|<>()".includes(t[k])) {
    const c = t[k];
    if (c === "'" || c === '"') {
      const j = t.indexOf(c, k + 1);
      if (j < 0) fail();
      marker += t.slice(k + 1, j);
      k = j + 1;
    } else if (c === "\\") {
      if (k + 1 >= t.length) fail();
      marker += t[k + 1];
      k += 2;
    } else {
      marker += c;
      k++;
    }
  }
  if (k === first || marker === "") fail();
  return { marker, strip, next: k };
}

/**
 * The bodies of the pending heredocs, which begin at `from` (just after the
 * newline that ends the opener's line). Returns the end of the last marker's
 * line.
 */
function readBodies(t: string, from: number, pending: Heredoc[]): number {
  let at = from;
  let end = from;
  for (const h of pending) {
    h.bodyStart = at;
    let ls = at;
    for (;;) {
      if (ls > t.length) fail();
      const nl = t.indexOf("\n", ls);
      const le = nl < 0 ? t.length : nl;
      const line = t.slice(ls, le);
      if ((h.strip ? line.replace(/^\t+/, "") : line) === h.marker) {
        h.bodyEnd = ls;
        h.markerEnd = le;
        end = le;
        at = le + 1;
        break;
      }
      if (nl < 0) fail();
      ls = nl + 1;
    }
  }
  pending.length = 0;
  return end;
}

/** `i` at `(`: the index after its matching `)`, heredocs and quotes inside. */
function skipParen(t: string, i: number): number {
  let depth = 1;
  let k = i + 1;
  const pending: Heredoc[] = [];
  while (k < t.length) {
    const c = t[k];
    if (c === "\\") k += 2;
    else if (c === "'") k = skipSingle(t, k);
    else if (c === '"') k = skipDouble(t, k);
    else if (c === "`") k = skipTick(t, k);
    else if (c === "$" && t[k + 1] === "{") k = skipBrace(t, k + 1);
    else if (c === "<" && t[k + 1] === "<") {
      const opener = readOpener(t, k);
      if (opener) {
        pending.push({
          marker: opener.marker,
          strip: opener.strip,
          bodyStart: 0,
          bodyEnd: 0,
          markerEnd: 0,
        });
        k = opener.next;
      } else k += 3;
    } else if (c === "\n" && pending.length) k = readBodies(t, k + 1, pending);
    else if (c === "#" && (k === 0 || SPACE.test(t[k - 1]))) {
      while (k < t.length && t[k] !== "\n") k++;
    } else if (c === "(") {
      depth++;
      k++;
    } else if (c === ")") {
      depth--;
      k++;
      if (depth === 0) return k;
    } else k++;
  }
  return fail();
}

interface Cut {
  start: number;
  end: number;
  sep: string;
  heredocs: Heredoc[];
}

function operatorAt(t: string, k: number): number {
  if (t.startsWith("&&", k) || t.startsWith("||", k)) return 2;
  if (t[k] === ";") return 1;
  return 0;
}

/** Cuts the text into steps at the top level, or throws {@link Unreadable}. */
function cut(t: string): Cut[] {
  const cuts: Cut[] = [];
  const n = t.length;
  let start = 0;
  let heredocs: Heredoc[] = [];
  const pending: Heredoc[] = [];
  let k = 0;
  if (operatorAt(t, 0)) fail();

  const close = (boundary: number) => {
    let end = boundary;
    while (end > start && SPACE.test(t[end - 1]) && t[end - 1] !== "\n") end--;
    let q = boundary;
    let operator = operatorAt(t, q);
    q += operator;
    while (q < n && SPACE.test(t[q])) q++;
    if (!operator) {
      operator = operatorAt(t, q);
      q += operator;
      while (q < n && SPACE.test(t[q])) q++;
    }
    if (end === start) fail();
    cuts.push({ start, end, sep: t.slice(end, q), heredocs });
    heredocs = [];
    if (q < n && operatorAt(t, q)) fail();
    start = q;
    k = q;
  };

  while (k < n) {
    const c = t[k];
    if (c === "\\") k += 2;
    else if (c === "'") k = skipSingle(t, k);
    else if (c === '"') k = skipDouble(t, k);
    else if (c === "`") k = skipTick(t, k);
    else if (c === "$" && t[k + 1] === "(") k = skipParen(t, k + 1);
    else if (c === "$" && t[k + 1] === "{") k = skipBrace(t, k + 1);
    else if (c === "(") k = skipParen(t, k);
    else if (c === "#" && (k === 0 || SPACE.test(t[k - 1]))) {
      while (k < n && t[k] !== "\n") k++;
    } else if (c === "<" && t[k + 1] === "<") {
      const opener = readOpener(t, k);
      if (opener) {
        const h: Heredoc = {
          marker: opener.marker,
          strip: opener.strip,
          bodyStart: 0,
          bodyEnd: 0,
          markerEnd: 0,
        };
        pending.push(h);
        heredocs.push(h);
        k = opener.next;
      } else k += 3;
    } else if (c === "\n") {
      if (pending.length) k = readBodies(t, k + 1, pending);
      else {
        close(k);
        if (k >= n) break;
      }
    } else if (operatorAt(t, k)) {
      // A step whose heredoc body comes after the operator reads out of order.
      if (pending.length) fail();
      close(k);
    } else k++;
  }
  if (pending.length) fail();
  let end = n;
  while (end > start && SPACE.test(t[end - 1])) end--;
  if (end === start) {
    if (start === 0) fail();
    // The text ends on a separator: it already holds the trailing whitespace.
    return cuts;
  }
  cuts.push({ start, end, sep: t.slice(end), heredocs });
  return cuts;
}

interface Word {
  start: number;
  end: number;
  value: string;
}

function unescapeDouble(inner: string): string {
  return inner.replace(/\\([\s\S])/g, (all, c: string) =>
    c === "\n" ? "" : '"\\$`'.includes(c) ? c : all,
  );
}

/**
 * The words of a command up to its first pipe, `&`, or redirect, quotes
 * removed. Nothing is expanded: `$HOME` stays `$HOME`.
 */
function words(t: string, from: number, to: number): Word[] {
  const out: Word[] = [];
  let k = from;
  for (;;) {
    while (k < to && (SPACE.test(t[k]) || t.startsWith("\\\n", k)))
      k += t[k] === "\\" ? 2 : 1;
    if (k >= to || "|&<>".includes(t[k])) return out;
    if (t[k] === "#") return out;
    const start = k;
    let value = "";
    let quoted = false;
    while (k < to && !SPACE.test(t[k]) && !"|&<>;".includes(t[k])) {
      const c = t[k];
      if (c === "\\") {
        if (t[k + 1] !== "\n") value += t[k + 1] ?? "";
        k += 2;
      } else if (c === "'") {
        const j = skipSingle(t, k);
        value += t.slice(k + 1, j - 1);
        k = j;
        quoted = true;
      } else if (c === '"') {
        const j = skipDouble(t, k);
        value += unescapeDouble(t.slice(k + 1, j - 1));
        k = j;
        quoted = true;
      } else {
        value += c;
        k++;
      }
    }
    // `2>&1`: the digit belongs to the redirect, not to the arguments.
    if (!quoted && /^\d+$/.test(value) && "<>".includes(t[k] ?? "")) continue;
    if (k === start) return out;
    out.push({ start, end: k, value });
  }
}

const PLAIN = /^[A-Za-z0-9._/@-]+$/;
const PUSH_VALUE_FLAGS = new Set([
  "-o",
  "--push-option",
  "--repo",
  "--receive-pack",
  "--exec",
]);

const isFlag = (v: string) => v.startsWith("-") && v !== "-";
/** A short-flag cluster such as `-fd`: holds the letter `ch`. */
const cluster = (v: string, ch: string) =>
  /^-[A-Za-z]+$/.test(v) && v.includes(ch);

/** `-m`, `-am`, `--message`: the next word is a commit message. */
const takesMessage = (v: string) =>
  v === "--message" || (/^-[A-Za-z]*m$/.test(v) && !v.startsWith("--"));
const takesFile = (v: string) =>
  v === "--file" || (/^-[A-Za-z]*F$/.test(v) && !v.startsWith("--"));

function gitLabels(args: Word[]): {
  risk: string[];
  sub: string;
  rest: Word[];
} {
  let i = 0;
  while (i < args.length) {
    const v = args[i].value;
    if (["-C", "-c", "--git-dir", "--work-tree", "--namespace"].includes(v))
      i += 2;
    else if (isFlag(v)) i++;
    else break;
  }
  const sub = args[i]?.value ?? "";
  const rest = args.slice(i + 1);
  const values = rest.map((w) => w.value);
  const risk: string[] = [];
  if (sub === "push") {
    const positional: string[] = [];
    let force = false;
    let tags = false;
    let del = false;
    for (let j = 0; j < values.length; j++) {
      const v = values[j];
      if (PUSH_VALUE_FLAGS.has(v)) j++;
      else if (isFlag(v)) {
        if (v === "--force" || v.startsWith("--force-") || cluster(v, "f"))
          force = true;
        if (v === "--tags" || v === "--follow-tags") tags = true;
        if (v === "--delete" || (!v.startsWith("--") && cluster(v, "d")))
          del = true;
      } else {
        positional.push(v);
        if (v.startsWith("+")) force = true;
        if (v.startsWith(":") && v.length > 1) del = true;
      }
    }
    const plain =
      positional.length === 2 && !del && positional.every((p) => PLAIN.test(p));
    risk.push(plain ? `push ${positional[0]} ${positional[1]}` : "push");
    if (force) risk.push("force push");
    if (tags) risk.push("tag");
    if (del) risk.push("branch delete");
  } else if (sub === "tag") risk.push("tag");
  else if (sub === "reset") {
    if (values.includes("--hard")) risk.push("reset --hard");
  } else if (sub === "clean") {
    if (values.some((v) => v === "--force" || cluster(v, "f")))
      risk.push("clean -f");
  } else if (sub === "branch") {
    if (
      values.some(
        (v) =>
          v === "--delete" ||
          (!v.startsWith("--") && /^-[A-Za-z]*[dD]/.test(v)),
      )
    )
      risk.push("branch delete");
  } else if (
    sub === "rebase" ||
    sub === "filter-branch" ||
    sub === "filter-repo"
  )
    risk.push("rewrites history");
  else if (sub === "commit") {
    for (let j = 0; j < values.length; j++) {
      const v = values[j];
      if (takesMessage(v) || takesFile(v)) j++;
      else if (v === "--amend") {
        risk.push("rewrites history");
        break;
      }
    }
  }
  return { risk, sub, rest };
}

/**
 * The message of a `git commit -F - <<EOF` step: the heredoc body. A `-m`
 * message has no block of its own; the step's text already holds it.
 */
function messageOf(
  t: string,
  rest: Word[],
  heredocs: Heredoc[],
): CommandMessage | undefined {
  if (heredocs.length !== 1) return undefined;
  let stdin = false;
  for (let j = 0; j < rest.length; j++) {
    const v = rest[j].value;
    if (takesFile(v)) {
      if (rest[j + 1]?.value === "-") stdin = true;
      j++;
    } else if (takesMessage(v)) j++;
    else if (v === "-F-" || v === "--file=-") stdin = true;
  }
  if (!stdin) return undefined;
  const h = heredocs[0];
  return {
    start: h.bodyStart,
    end: h.bodyEnd,
    text: t.slice(h.bodyStart, h.bodyEnd),
  };
}

const TRAILER_KEYS =
  /^(co-authored-by|signed-off-by|assisted-by|reviewed-by|acked-by|tested-by|reported-by|suggested-by|helped-by|cc)$/i;
const SUBJECT = /^[A-Za-z]+(\([^()\s]*\))?!?:(?=\s)/;
const INLINE = /`[^`\n]+`|\*\*[^*\n]+\*\*/g;

/**
 * Cuts `t.slice(from, to)` into coloured ranges that join back into it. Line
 * breaks stay in `text` ranges; nothing is unescaped (`\n` and `\"` are just
 * characters here).
 */
export function messageSpans(
  t: string,
  from: number,
  to: number,
): MessageSpan[] {
  const out: MessageSpan[] = [];
  const push = (start: number, end: number, kind: SpanKind) => {
    if (end <= start) return;
    const last = out[out.length - 1];
    if (last && last.kind === kind && last.end === start && kind === "text")
      last.end = end;
    else out.push({ start, end, kind });
  };
  const inline = (start: number, end: number) => {
    const line = t.slice(start, end);
    let at = 0;
    for (const m of line.matchAll(INLINE)) {
      const i = m.index ?? 0;
      push(start + at, start + i, "text");
      push(
        start + i,
        start + i + m[0].length,
        m[0][0] === "`" ? "code" : "bold",
      );
      at = i + m[0].length;
    }
    push(start + at, end, "text");
  };
  let ls = from;
  let first = true;
  while (ls < to) {
    const nl = t.indexOf("\n", ls);
    const le = nl < 0 || nl >= to ? to : nl;
    const line = t.slice(ls, le);
    const subject = first ? line.match(SUBJECT) : null;
    const bullet = line.match(/^(\s*)([-*])(?=\s)/);
    const trailer = first ? null : line.match(/^([A-Za-z][A-Za-z-]*):(?=\s|$)/);
    if (subject) {
      push(ls, ls + subject[0].length, "type");
      inline(ls + subject[0].length, le);
    } else if (/^#{1,6}\s/.test(line)) push(ls, le, "heading");
    else if (bullet) {
      push(ls, ls + bullet[1].length, "text");
      push(ls + bullet[1].length, ls + bullet[0].length, "bullet");
      inline(ls + bullet[0].length, le);
    } else if (trailer && TRAILER_KEYS.test(trailer[1])) {
      push(ls, ls + trailer[0].length, "key");
      push(ls + trailer[0].length, le, "value");
    } else inline(ls, le);
    // The line break itself.
    push(le, Math.min(le + 1, to), "text");
    ls = le + 1;
    first = false;
  }
  return out;
}

/**
 * The inside of the quotes of a step's one `-m "…"` / `-m '…'`, as offsets;
 * undefined for several `-m`, an unquoted or mixed word, `$'…'`, or a double
 * quoted text that expands something (`$VAR`, `$( )`, backticks).
 */
function inlineMessage(
  t: string,
  rest: Word[],
): { start: number; end: number } | undefined {
  let found: Word | undefined;
  for (let j = 0; j < rest.length; j++) {
    const v = rest[j].value;
    if (takesFile(v)) j++;
    else if (takesMessage(v)) {
      if (found || !rest[j + 1]) return undefined;
      found = rest[j + 1];
      j++;
    } else if (v.startsWith("--message=")) return undefined;
  }
  if (!found) return undefined;
  const q = t[found.start];
  try {
    if (q === "'") {
      if (skipSingle(t, found.start) !== found.end) return undefined;
    } else if (q === '"') {
      if (skipDouble(t, found.start) !== found.end) return undefined;
      const inner = t.slice(found.start + 1, found.end - 1);
      if (/(^|[^\\])(\\\\)*[$`]/.test(inner)) return undefined;
    } else return undefined;
  } catch {
    return undefined;
  }
  return { start: found.start + 1, end: found.end - 1 };
}

const ADD_ALL = new Set(["-A", "--all", "-u", "--update"]);
const ADD_QUIET = new Set([
  "--force",
  "--verbose",
  "--dry-run",
  "--intent-to-add",
  "--sparse",
  "--renormalize",
  "--ignore-errors",
  "--no-all",
]);

/**
 * What a `git add` step stages; null for anything odd (`-p`, `-C dir`,
 * `FOO=1 git add`, a `$VAR`, `~` or `:(magic)` path, an unknown flag, no
 * path at all). `all`: `.`, or `-A`/`-u` with no path. A path with `*`, `?`
 * or `[` is a `glob`, which only git can expand.
 */
export function addTarget(text: string): AddTarget | null {
  let all: Word[];
  try {
    all = words(text, 0, text.length);
  } catch {
    return null;
  }
  return addTargetOf(all);
}

function addTargetOf(all: Word[]): AddTarget | null {
  if (all[0]?.value !== "git" || all[1]?.value !== "add") return null;
  let everything = false;
  let updating = false;
  let adding = false;
  let dashdash = false;
  const paths: string[] = [];
  for (const { value: v } of all.slice(2)) {
    if (!dashdash && v === "--") dashdash = true;
    else if (!dashdash && isFlag(v)) {
      if (ADD_ALL.has(v)) {
        everything = true;
        if (v === "-u" || v === "--update") updating = true;
        else adding = true;
      } else if (ADD_QUIET.has(v) || /^-[fvnN]+$/.test(v)) continue;
      else return null;
    } else {
      if (!v || /[$`]/.test(v) || v.startsWith("~") || v.startsWith(":"))
        return null;
      paths.push(v);
    }
  }
  // `-u` stages changes to tracked files only: untracked files are never
  // added. With `-A` beside it, the add-everything flag decides.
  const update = updating && !adding;
  const mark = update ? { update: true as const } : {};
  if (!paths.length) return everything ? { kind: "all", ...mark } : null;
  if (paths.some((x) => x === "." || x === "./"))
    return { kind: "all", ...mark };
  if (paths.some((x) => /[*?[]/.test(x))) return { kind: "glob", paths };
  return { kind: "paths", paths, ...mark };
}

const ADD_LABEL: Record<string, string> = {
  A: "all (-A)",
  u: "update (-u)",
  f: "force (-f)",
  v: "verbose",
  n: "dry run",
  N: "intent to add",
};
const ADD_LONG: Record<string, string> = {
  "--all": ADD_LABEL.A,
  "--update": ADD_LABEL.u,
  "--force": ADD_LABEL.f,
  "--verbose": ADD_LABEL.v,
  "--dry-run": ADD_LABEL.n,
  "--intent-to-add": ADD_LABEL.N,
};
const COMMIT_LABEL: Record<string, string> = {
  a: "all (-a)",
  n: "no-verify",
  s: "signoff",
  S: "gpg sign",
};
const COMMIT_LONG: Record<string, string> = {
  "--amend": "amend",
  "--all": COMMIT_LABEL.a,
  "--no-verify": "no-verify",
  "--signoff": "signoff",
  "--allow-empty": "allow empty",
  "--no-edit": "no-edit",
  "--no-gpg-sign": "no gpg sign",
};

/**
 * What a plain `git add` or `git commit` step does beyond its plain form,
 * as short labels, so a card that stands a Files or Commit message block in
 * its place hides no flag that changes what runs (FE-235, D8). Plain is
 * `git add [--] <paths>` and `git commit [-q] -m <msg>` or `-F -`.
 *
 * - add: `-A` "all (-A)", `-u` "update (-u)", `-f` "force (-f)", `-v`
 *   "verbose", `-n` "dry run", `-N` "intent to add".
 * - commit: `--amend` "amend", `--no-verify`/`-n` "no-verify", `-a` "all
 *   (-a)", `-s` "signoff", `-S` "gpg sign", `--allow-empty`, `--no-edit`;
 *   `-q` is plain and adds nothing.
 * - Anything else, a path after `commit` included, is its own text.
 * - Labels are in the order met, each once. A short cluster (`-am`, `-fv`)
 *   gives one per letter.
 *
 * @returns null when the step is not `git add` or `git commit` written
 *   plainly, with no global option or variable before `git`.
 */
export function extraFlags(text: string): string[] | null {
  let all: Word[];
  try {
    all = words(text, 0, text.length);
  } catch {
    return null;
  }
  if (all[0]?.value !== "git") return null;
  const sub = all[1]?.value;
  if (sub !== "add" && sub !== "commit") return null;
  const out: string[] = [];
  const put = (label: string) => {
    if (!out.includes(label)) out.push(label);
  };
  let dashdash = false;
  for (let j = 2; j < all.length; j++) {
    const v = all[j].value;
    if (!dashdash && v === "--") {
      dashdash = true;
      continue;
    }
    const flag = !dashdash && isFlag(v);
    if (sub === "add") {
      if (!flag) continue;
      const long = ADD_LONG[v];
      if (long) put(long);
      else if (/^-[A-Za-z]+$/.test(v))
        for (const letter of v.slice(1)) put(ADD_LABEL[letter] ?? `-${letter}`);
      else put(v);
      continue;
    }
    if (!flag) {
      put(v); // a path after `commit` commits only that
      continue;
    }
    if (v === "-q" || v === "--quiet" || v === "--file=-" || v === "-F-")
      continue;
    if (v === "-F" || v === "--file") {
      if (all[j + 1]?.value === "-") j++;
      else put(v);
      continue;
    }
    if (v === "--message") {
      j++;
      continue;
    }
    const long = COMMIT_LONG[v];
    if (long) put(long);
    else if (/^-[A-Za-z]+$/.test(v)) {
      for (const letter of v.slice(1)) {
        if (letter === "q") continue;
        if (letter === "m") {
          j++; // the message word
          break;
        }
        put(COMMIT_LABEL[letter] ?? `-${letter}`);
      }
    } else put(v);
  }
  return out;
}

const DIFFISH = [
  "--stat",
  "--shortstat",
  "--numstat",
  "--name-only",
  "--name-status",
  "--cached",
  "--staged",
  "-p",
  "--patch",
  "--no-color",
  "--color",
  "--summary",
  "--check",
  "-w",
  "--no-renames",
  "--compact-summary",
  "--minimal",
  "--no-patch",
  "-s",
  "--oneline",
  "--abbrev-commit",
  "-M",
  "--raw",
];
/** Flags a read-only git step may carry, by subcommand. Anything else: not. */
const READ_FLAGS_OK: Record<string, Set<string>> = {
  log: new Set([
    ...DIFFISH,
    "-n",
    "--graph",
    "--decorate",
    "--all",
    "--no-merges",
    "--merges",
    "--reverse",
    "--first-parent",
    "--follow",
    "--date-order",
    "--topo-order",
    "--full-history",
    "--author-date-order",
  ]),
  show: new Set(DIFFISH),
  diff: new Set(DIFFISH),
  status: new Set([
    "-s",
    "--short",
    "-b",
    "--branch",
    "--porcelain",
    "--ignored",
    "-z",
    "--long",
    "-v",
    "--verbose",
    "--show-stash",
    "-u",
  ]),
  "rev-parse": new Set([
    "--show-toplevel",
    "--abbrev-ref",
    "--git-dir",
    "--git-common-dir",
    "--absolute-git-dir",
    "--verify",
    "--is-inside-work-tree",
    "--is-bare-repository",
    "--show-prefix",
    "--symbolic-full-name",
    "--short",
    "-q",
    "--quiet",
  ]),
  "ls-files": new Set([
    "--cached",
    "--others",
    "--modified",
    "--deleted",
    "--ignored",
    "--exclude-standard",
    "-z",
    "--stage",
    "-s",
    "-m",
    "-d",
    "--full-name",
    "--error-unmatch",
  ]),
  branch: new Set([
    "-a",
    "-r",
    "-v",
    "-vv",
    "--list",
    "--all",
    "--remotes",
    "--verbose",
    "--show-current",
    "--no-color",
    "--color",
  ]),
};
/** `--name=value` and `-N` forms that only choose what is shown. */
const READ_VALUE_FLAGS =
  /^(--(pretty|format|since|until|after|before|author|committer|grep|date|max-count|skip|stat-width|abbrev|diff-filter|porcelain|untracked-files|ignored|abbrev-ref|short|color)=[^$`]*|-U\d+|-\d+|-n\d+|-u(no|normal|all))$/;

/**
 * Whether a step is a plain read of git state, so a card may leave its line
 * out (FE-235). Strict: `git <log|status|diff|show|rev-parse|ls-files|branch>`
 * with nothing before `git` (no env, `-C`, `-c`), nothing after the words (no
 * redirect, pipe or comment), no `$` or backtick in a word, and only the
 * flags listed for that subcommand: an unknown flag, `--output`, `-o`,
 * `--ext-diff` or `--textconv` makes it not read-only. A `branch` takes no
 * name, so `git branch x` and `git branch -D x` are not reads.
 */
function isPlainRead(all: Word[], bare: boolean): boolean {
  if (!bare || all[0]?.value !== "git") return false;
  const sub = all[1]?.value ?? "";
  const ok = READ_FLAGS_OK[sub];
  if (!ok) return false;
  let dashdash = false;
  for (const { value: v } of all.slice(2)) {
    if (/[$`]/.test(v)) return false;
    if (!dashdash && v === "--") dashdash = true;
    else if (!dashdash && isFlag(v)) {
      if (!ok.has(v) && !READ_VALUE_FLAGS.test(v)) return false;
    } else if (sub === "branch") return false;
  }
  return true;
}

function describe(
  t: string,
  c: Cut,
): {
  risk: string[];
  message?: CommandMessage;
  spans?: MessageSpan[];
  git?: { sub: string; arg?: string };
  add?: AddTarget;
  flags?: string[];
  readOnly?: true;
} {
  const all = words(t, c.start, c.end);
  let at = 0;
  while (at < all.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(all[at].value))
    at++;
  const command = all[at]?.value;
  const args = all.slice(at + 1);
  if (command === "git") {
    const { risk, sub, rest } = gitLabels(args);
    const git = {
      sub,
      arg: rest.find((w) => !isFlag(w.value))?.value,
    };
    // Words end at a redirect, a pipe or a comment: text after the last word
    // is something the words did not account for, so no block replaces it.
    const last = all[all.length - 1];
    const bare = t.slice(last.end, c.end).trim() === "";
    if (isPlainRead(all, bare)) return { risk, git, readOnly: true };
    if (sub === "add") {
      const add = addTargetOf(all);
      const flags = bare && add ? extraFlags(t.slice(c.start, c.end)) : null;
      return flags && add
        ? { risk, git, add, flags }
        : { risk, git, ...(add && bare ? { add } : {}) };
    }
    if (sub !== "commit") return { risk, git };
    const message = messageOf(t, rest, c.heredocs);
    const region =
      message ?? (c.heredocs.length ? undefined : inlineMessage(t, rest));
    const spans = region
      ? messageSpans(t, region.start, region.end)
      : undefined;
    // Only the commit's own words, its opener and its end marker may sit
    // around the message: nothing else is replaced by the block.
    let whole = false;
    if (region && message) {
      const opener = t.slice(last.end, message.start);
      whole =
        /^\s*<<-?\s*(['"]?)[^\s'"]+\1[ \t]*\n$/.test(opener) &&
        t.slice(message.end, c.end).replace(/^\t+/, "") ===
          c.heredocs[0].marker;
    } else if (region) whole = bare;
    const flags = whole ? extraFlags(t.slice(c.start, c.end)) : null;
    return {
      risk,
      git,
      message,
      spans,
      ...(flags ? { flags } : {}),
    };
  }
  if (command === "gh") {
    const sub = args.find((w) => !isFlag(w.value))?.value;
    return { risk: sub === "release" ? ["release"] : [] };
  }
  if (command === "mise") {
    const rest = args.filter((w) => !isFlag(w.value)).map((w) => w.value);
    const task = rest[0] === "run" || rest[0] === "r" ? rest[1] : rest[0];
    return { risk: task?.startsWith("release") ? ["release"] : [] };
  }
  return { risk: [] };
}

function verbatim(text: string): CommandDisplay {
  return {
    ok: false,
    steps: [{ start: 0, end: text.length, text, sep: "", risk: [] }],
  };
}

/**
 * Lays a Bash command out for reading. Pure: the same text gives the same
 * steps, and `steps.map((s) => s.text + s.sep).join("")` is the text.
 */
export function displayCommand(text: string): CommandDisplay {
  if (!text.trim() || text.length > COMMAND_DISPLAY_MAX) return verbatim(text);
  try {
    const cuts = cut(text);
    if (!cuts.length) return verbatim(text);
    // After a `cd`, a path no longer names a file of the session's folder.
    let moved = false;
    const steps: CommandStep[] = cuts.map((c) => {
      const { risk, message, spans, git, add, flags, readOnly } = describe(
        text,
        c,
      );
      const here = !moved;
      if (/^\s*(cd|pushd|popd)(\s|$)/.test(text.slice(c.start, c.end)))
        moved = true;
      // Ranges that do not join back into their region are dropped.
      const region = message ?? spans?.[0] ?? null;
      const ok =
        spans?.length &&
        region &&
        spans[0].start === region.start &&
        spans.every((x, i) => i === 0 || x.start === spans[i - 1].end) &&
        spans.every((x) => x.end > x.start && x.end <= text.length) &&
        (!message || spans[spans.length - 1].end === message.end) &&
        spans.map((x) => text.slice(x.start, x.end)).join("") ===
          text.slice(spans[0].start, spans[spans.length - 1].end);
      return {
        start: c.start,
        end: c.end,
        text: text.slice(c.start, c.end),
        sep: c.sep,
        risk,
        ...(message ? { message } : {}),
        ...(ok && spans ? { spans } : {}),
        ...(git ? { git } : {}),
        ...(add && here ? { add } : {}),
        // Set only with the thing a block replaces the step by: the paths
        // of an add, the message of a commit.
        ...(flags && ((add && here) || (ok && spans)) ? { flags } : {}),
        ...(readOnly ? { readOnly } : {}),
      };
    });
    // The pieces must be the input, or nothing is shown from them.
    if (steps.map((s) => s.text + s.sep).join("") !== text)
      return verbatim(text);
    return { ok: true, steps };
  } catch {
    return verbatim(text);
  }
}

// FE-235: the permission card's title for a git command.
//
// Rules (display only; the block under the title shows every step):
// - null unless at least one step is `git`; an unparseable command has no git
//   step, so it is null too, and so is a command with a `|`, `$(` or backtick
//   inside a git step (something else may run there: keep the plain header).
// - Each writing git step gives a verb: add, commit, push, ... Verbs are
//   joined in order, deduplicated, first one capitalised: "Add, commit and
//   push". A subcommand with no verb of its own is its name.
// - Read-only steps (log, status, diff, show, a bare `branch`/`tag`/`remote`,
//   `stash list`) add no verb when a writing step exists. Only read-only git
//   steps: one step reads "Git <sub>" ("Git status"), several "Read git state".
// - Risk is never hidden. A push says "push", a force push (`-f`,
//   `--force-with-lease`, `+ref`) "force push", `reset --hard` "hard reset",
//   and a non-git step that carries a risk label ("release") adds its verb.
//   More than 3 verbs show 3 then "and N more", but every risky verb stays
//   in the 3 (all of them when there are more than 3).
// - Other non-git steps (`cd x`, `bun run build`) add no verb, but the title
//   ends with ", plus N other step(s)" so the header never hides a step. A
//   non-git step that carries a risk label is a verb, not counted there.

const READ_ONLY = new Set([
  "log",
  "status",
  "diff",
  "show",
  "blame",
  "rev-parse",
  "rev-list",
  "ls-files",
  "ls-remote",
  "ls-tree",
  "describe",
  "shortlog",
  "reflog",
  "grep",
  "cat-file",
  "whatchanged",
  "help",
  "version",
]);

const VERBS: Record<string, string> = {
  add: "Add",
  commit: "Commit",
  push: "Push",
  pull: "Pull",
  fetch: "Fetch",
  merge: "Merge",
  rebase: "Rebase",
  reset: "Reset",
  tag: "Tag",
  checkout: "Checkout",
  switch: "Switch",
  stash: "Stash",
  restore: "Restore",
  revert: "Revert",
  "cherry-pick": "Cherry-pick",
  clean: "Clean",
  rm: "Remove",
  mv: "Move",
  clone: "Clone",
  init: "Init",
  branch: "Branch",
  remote: "Remote",
  config: "Config",
  worktree: "Worktree",
  submodule: "Submodule",
  apply: "Apply",
  am: "Apply patch",
  "filter-branch": "Rewrite history",
  "filter-repo": "Rewrite history",
};

interface Verb {
  text: string;
  risky: boolean;
}

/** The verbs of one git step, or null when the step only reads. */
function gitVerbs(step: CommandStep, sub: string, arg?: string): Verb[] | null {
  const has = (label: string) => step.risk.includes(label);
  if (READ_ONLY.has(sub)) return null;
  if (sub === "branch" && !has("branch delete") && arg === undefined)
    return null;
  if (sub === "tag" && arg === undefined) return null;
  if (sub === "remote" && (arg === undefined || arg === "show")) return null;
  if (sub === "stash" && (arg === "list" || arg === "show")) return null;
  if (sub === "config" && step.text.match(/--(get|list)|\s-l(\s|$)/))
    return null;
  const out: Verb[] = [];
  if (sub === "push") {
    if (has("force push")) out.push({ text: "force push", risky: true });
    else if (has("tag") && step.text.match(/--(follow-)?tags/))
      out.push({ text: "push tags", risky: true });
    else out.push({ text: "push", risky: true });
    if (has("branch delete")) out.push({ text: "delete branch", risky: true });
    return out;
  }
  if (sub === "reset")
    return [
      has("reset --hard")
        ? { text: "hard reset", risky: true }
        : { text: "reset", risky: false },
    ];
  if (sub === "commit" && has("rewrites history"))
    return [{ text: "amend", risky: true }];
  if (sub === "branch" && has("branch delete"))
    return [{ text: "delete branch", risky: true }];
  const text = (VERBS[sub] ?? sub).toLowerCase();
  const risky =
    sub === "tag" ||
    sub === "clean" ||
    sub === "rebase" ||
    sub === "filter-branch" ||
    sub === "filter-repo";
  return [{ text: sub === "tag" ? "tag" : text, risky }];
}

function join(words: string[]): string {
  const text =
    words.length < 2
      ? words.join("")
      : `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`;
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** The card title for a parsed command, or null when it is not a git one. */
export function gitTitle(steps: CommandStep[]): string | null {
  const gitSteps = steps.filter((s) => s.git);
  if (!gitSteps.length) return null;
  if (gitSteps.some((s) => /[|`]|\$\(/.test(s.text))) return null;
  const verbs: Verb[] = [];
  let others = 0;
  let commits = 0;
  const add = (v: Verb) => {
    const seen = verbs.find((x) => x.text === v.text);
    if (seen) seen.risky ||= v.risky;
    else verbs.push({ ...v });
  };
  for (const step of steps) {
    if (!step.git) {
      if (step.risk.includes("release")) add({ text: "release", risky: true });
      else others++;
      continue;
    }
    for (const v of gitVerbs(step, step.git.sub, step.git.arg) ?? []) {
      if (v.text === "commit") commits++;
      add(v);
    }
  }
  // Several commits read as "2 commits": each one's `git add` is part of it.
  if (commits > 1) {
    const at = verbs.findIndex((v) => v.text === "commit");
    verbs[at].text = `${commits} commits`;
    const adds = verbs.findIndex((v) => v.text === "add");
    if (adds >= 0) verbs.splice(adds, 1);
  }
  const plus = others
    ? `, plus ${others} other ${others === 1 ? "step" : "steps"}`
    : "";
  if (!verbs.length) {
    if (gitSteps.length === 1) return `Git ${gitSteps[0].git?.sub}${plus}`;
    return `Read git state${plus}`;
  }
  if (verbs.length <= 3) return join(verbs.map((v) => v.text)) + plus;
  const risky = verbs.filter((v) => v.risky).length;
  let room = Math.max(0, 3 - risky);
  const shown = verbs.filter((v) => v.risky || room-- > 0);
  const more = verbs.length - shown.length;
  const words = shown.map((v) => v.text);
  if (!more) return join(words) + plus;
  const head = words.join(", ");
  return `${head.charAt(0).toUpperCase()}${head.slice(1)} and ${more} more${plus}`;
}

/**
 * One piece of a card's body, by step index (FE-235).
 *
 * - `line`: the step's own text, with its risk labels.
 * - `files`, `message`: an add or a commit as its own block, no pairing.
 * - `section`: the adds that lead to a commit, then the commit; `n` of `of`
 *   (number the sections when `of` is above 1). A commit with no add
 *   before it has `adds: []`.
 */
export type LayoutItem =
  | { kind: "line"; step: number }
  | { kind: "files"; step: number }
  | { kind: "message"; step: number }
  | { kind: "section"; adds: number[]; commit: number; n: number; of: number };

/**
 * How a card lays its steps out, in command order. Pure.
 *
 * - Read-only steps ({@link CommandStep.readOnly}) are left out when any
 *   other step exists; a chain of only reads keeps them all, so the body is
 *   never empty.
 * - An add that is shown as a Files block (`add` and `flags`) and the commit
 *   that follows it (`spans` and `flags`) are one section. Consecutive adds
 *   before one commit are stacked in that section, each its own Files block.
 *   A commit with no add before it is a section of its message alone.
 * - Pairing needs the steps from the first add to its commit to be adds or
 *   hidden reads joined by plain `&&`. Any other order (an add with no
 *   commit after it, a changing step or an odd separator between) gives no
 *   sections at all: every add and commit is its own block, in order.
 * - Every other step stays a line, in place.
 */
export function layoutSteps(steps: CommandStep[]): LayoutItem[] {
  const hide = steps.some((s) => !s.readOnly);
  const shown: number[] = [];
  steps.forEach((s, i) => {
    if (!(hide && s.readOnly)) shown.push(i);
  });
  const addable = (i: number) => !!(steps[i].add && steps[i].flags);
  const commitable = (i: number) => !!(steps[i].spans && steps[i].flags);

  const items: LayoutItem[] = [];
  let pending: number[] = [];
  let paired = true;
  let commits = 0;
  for (const i of shown) {
    if (addable(i)) pending.push(i);
    else if (commitable(i)) {
      for (let j = pending[0] ?? i; j < i; j++)
        if (steps[j].sep.trim() !== "&&") paired = false;
      items.push({ kind: "section", adds: pending, commit: i, n: 0, of: 0 });
      pending = [];
      commits++;
    } else {
      if (pending.length) paired = false;
      items.push({ kind: "line", step: i });
    }
  }
  if (pending.length) paired = false;
  if (!paired) {
    return shown.map((i): LayoutItem => {
      if (addable(i)) return { kind: "files", step: i };
      if (commitable(i)) return { kind: "message", step: i };
      return { kind: "line", step: i };
    });
  }
  let n = 0;
  for (const item of items) {
    if (item.kind !== "section") continue;
    item.n = ++n;
    item.of = commits;
  }
  return items;
}
