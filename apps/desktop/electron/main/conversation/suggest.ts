// What `/` and `@` offer in the composer (FE-62/D8): slash commands and
// skills, or files in the project's folder, fuzzy-matched. A conversation
// on OpenCode is offered OpenCode's, read from its config folders, no
// OpenCode service needed (FE-105/D3). Files come from lwk's `find_files`
// with git signals (FE-159). Nothing here imports Electron.
import { constants } from "node:fs";
import { open, readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import {
  type CommandSource,
  type ConversationAgent,
  commandLabel,
  type Suggestion,
} from "../../../shared/conversation";
import type { FileHit } from "../../../shared/fs-search";
import { gitReadOut } from "../git/runner";
import { readsAllowed } from "../git/trust-gate";
import { codexHome } from "../handoff/codex";
import { findFilesIn, listFilesIn } from "../lwk-search";

/** The most suggestions one query returns. */
const LIMIT = 50;
/** The most files taken from git's list. */
const FILES_MAX = 50_000;
/** The most files lwk lists, when git cannot list the folder's. */
const WALK_MAX = 20_000;
/** How long a folder's file list is reused. */
const CACHE_MS = 10_000;
/** The longest description shown, in characters. */
const DESCRIPTION_MAX = 160;

/** As listed, with a label, the kind and the source. */
function builtIns(items: readonly { value: string; detail: string }[]) {
  return items.map(
    (item): Suggestion => ({
      ...item,
      label: commandLabel(item.value),
      kind: "builtin",
      source: "builtin",
    }),
  );
}

/** Claude's built-in commands that work in a headless session. */
const BUILT_IN: Suggestion[] = builtIns([
  {
    value: "/compact",
    detail: "Compact the conversation, keeping a summary",
  },
  { value: "/context", detail: "Show what fills the context window" },
  { value: "/cost", detail: "Show this session's cost and duration" },
  { value: "/init", detail: "Write a CLAUDE.md for this codebase" },
  { value: "/review", detail: "Review a pull request" },
  {
    value: "/security-review",
    detail: "Security review of the pending changes",
  },
  {
    value: "/pr-comments",
    detail: "Get comments from a GitHub pull request",
  },
  { value: "/release-notes", detail: "Show the release notes" },
]);

/** OpenCode's built-in commands, as it describes them (FE-105/D3). */
const OPENCODE_BUILT_IN: Suggestion[] = builtIns([
  { value: "/init", detail: "Guided AGENTS.md setup" },
  {
    value: "/review",
    detail: "Review changes: a commit, a branch or a PR, else the uncommitted",
  },
]);

/** How well `query` matches `text`: higher is better, null is no match. */
function fuzzyScore(text: string, query: string): number | null {
  if (!query) return 0;
  const hay = text.toLowerCase();
  const needle = query.toLowerCase();
  const base = hay.slice(hay.lastIndexOf("/") + 1);
  if (base.startsWith(needle)) return 1000 - hay.length;
  if (base.includes(needle)) return 800 - hay.length;
  const at = hay.indexOf(needle);
  if (at >= 0) return 600 - at - hay.length / 10;
  // Every character in order.
  let from = 0;
  let gaps = 0;
  for (const char of needle) {
    const found = hay.indexOf(char, from);
    if (found < 0) return null;
    gaps += found - from;
    from = found + 1;
  }
  return 300 - gaps - hay.length / 10;
}

/**
 * The best `limit` of `files` for `query`, best first: what `fsSearch:files`
 * answers when lwk cannot (FE-159).
 */
export function rankFiles(
  files: readonly string[],
  query: string,
  limit: number,
): FileHit[] {
  const hits: FileHit[] = [];
  for (const path of files) {
    const score = fuzzyScore(path, query);
    if (score !== null) hits.push({ path, score });
  }
  return hits.sort((a, b) => b.score - a.score).slice(0, limit);
}

/** The best {@link LIMIT} matches of `query`, best first. */
function rank(
  items: Suggestion[],
  query: string,
  key: (item: Suggestion) => string,
) {
  return items
    .map((item) => ({ item, score: fuzzyScore(key(item), query) }))
    .filter(
      (entry): entry is { item: Suggestion; score: number } =>
        entry.score !== null,
    )
    .sort((a, b) => b.score - a.score)
    .slice(0, LIMIT)
    .map((entry) => entry.item);
}

/** How much of a command or skill file is read for its description. */
const HEAD_BYTES = 16 * 1024;

/**
 * The first {@link HEAD_BYTES} of `file`, or "" unless it is a regular file.
 *
 * A project's `.claude/` is the project's to fill (SX-07): a link to
 * `/dev/zero` must not be read whole, and a FIFO must not block. Stat'ed
 * first, opened without blocking, and checked again on the open handle.
 */
async function readHead(file: string): Promise<string> {
  try {
    if (!(await stat(file)).isFile()) return "";
    const handle = await open(
      file,
      constants.O_RDONLY | (constants.O_NONBLOCK ?? 0),
    );
    try {
      if (!(await handle.stat()).isFile()) return "";
      const buffer = Buffer.alloc(HEAD_BYTES);
      const { bytesRead } = await handle.read(buffer, 0, HEAD_BYTES, 0);
      return buffer.subarray(0, bytesRead).toString("utf8");
    } finally {
      await handle.close();
    }
  } catch {
    return "";
  }
}

/**
 * A markdown file's frontmatter `name`, and its `description` or else its
 * first line of text.
 */
async function describe(
  file: string,
): Promise<{ name: string | null; description: string | null }> {
  const text = await readHead(file);
  const front = /^---\n([\s\S]*?)\n---/.exec(text)?.[1] ?? "";
  const field = (key: string) => {
    const value = new RegExp(`^${key}:\\s*(.+)$`, "m").exec(front)?.[1]?.trim();
    return value ? value.replace(/^["']|["']$/g, "") : null;
  };
  const body = front ? text.slice(text.indexOf("---", 3) + 3) : text;
  const first = body
    .split("\n")
    .map((line) => line.replace(/^#+\s*/, "").trim())
    .find(Boolean);
  const description = field("description") ?? first ?? null;
  return {
    name: field("name"),
    description: description ? description.slice(0, DESCRIPTION_MAX) : null,
  };
}

/**
 * Every `.md` under `dir` as `/name`.
 *
 * A file in a subfolder is `/folder:name`, as Claude names it; OpenCode
 * names it `/folder/name`, so it passes `/` as `separator` (FE-105/D3).
 */
async function commandsIn(
  dir: string,
  source: CommandSource,
  separator = ":",
): Promise<Suggestion[]> {
  const out: Suggestion[] = [];
  const walk = async (at: string, prefix: string, depth: number) => {
    const entries = await readdir(at, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (entry.isDirectory() && depth < 3)
        await walk(
          join(at, entry.name),
          `${prefix}${entry.name}${separator}`,
          depth + 1,
        );
      else if (entry.isFile() && entry.name.endsWith(".md")) {
        const { description } = await describe(join(at, entry.name));
        const value = `/${prefix}${entry.name.slice(0, -3)}`;
        out.push({
          value,
          detail: description,
          label: commandLabel(value),
          kind: "command",
          source,
        });
      }
    }
  };
  await walk(dir, "", 0);
  return out;
}

/**
 * `<dir>/<skill>/SKILL.md` as `/skill`.
 *
 * A dot folder is skipped: Codex keeps the skills it ships in `.system`.
 */
async function skillsIn(
  dir: string,
  source: CommandSource,
): Promise<Suggestion[]> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  const out: Suggestion[] = [];
  for (const entry of entries) {
    if (entry.name.startsWith(".")) continue;
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
    const file = join(dir, entry.name, "SKILL.md");
    if (!(await stat(file).catch(() => null))?.isFile()) continue;
    const { name, description } = await describe(file);
    const value = `/${name ?? entry.name}`;
    out.push({
      value,
      detail: description,
      label: commandLabel(value),
      kind: "skill",
      source,
    });
  }
  return out;
}

/**
 * OpenCode's global config folders, where its user commands and skills live
 * (FE-105/D3): `$XDG_CONFIG_HOME/opencode`, else `~/.config/opencode`, then
 * `$OPENCODE_CONFIG_DIR` when it is set.
 *
 * NOTE: The environment counts only for the real home, as in
 * `opencodeDataDir` (`terminal/opencode-sessions.ts`): a spec points `home`
 * somewhere else and must not read the machine's commands through it.
 */
export function opencodeConfigDirs(
  home: string,
  env: NodeJS.ProcessEnv = process.env,
  realHome = home === homedir(),
): string[] {
  const base =
    realHome && env.XDG_CONFIG_HOME
      ? join(env.XDG_CONFIG_HOME, "opencode")
      : join(home, ".config", "opencode");
  const extra = realHome ? env.OPENCODE_CONFIG_DIR : undefined;
  return extra && extra !== base ? [base, extra] : [base];
}

/**
 * A config folder's commands and skills, the way OpenCode reads them: its
 * `command/` and `commands/` (`.md`, named by path), and its `skill/` and
 * `skills/` (`<name>/SKILL.md`).
 */
function opencodeIn(dir: string, source: CommandSource) {
  return [
    commandsIn(join(dir, "command"), source, "/"),
    commandsIn(join(dir, "commands"), source, "/"),
    skillsIn(join(dir, "skill"), source),
    skillsIn(join(dir, "skills"), source),
  ];
}

/**
 * What OpenCode offers (FE-105/D3): the project's `.opencode`, then the
 * user's config folders ({@link opencodeConfigDirs}).
 *
 * NOTE: OpenCode also reads the skills other agents share, `.claude/skills`
 * and `.agents/skills`, in the project and in the home (its compatibility
 * sources, checked in OpenCode 2.2), so those are offered too. It walks up
 * from the folder for `.opencode`; only the folder's own is read here.
 */
function opencodeGroups(home: string, folder: string | null) {
  return [
    ...(folder ? opencodeIn(join(folder, ".opencode"), "project") : []),
    folder ? skillsIn(join(folder, ".claude", "skills"), "project") : [],
    folder ? skillsIn(join(folder, ".agents", "skills"), "project") : [],
    ...opencodeConfigDirs(home).flatMap((dir) => opencodeIn(dir, "personal")),
    skillsIn(join(home, ".claude", "skills"), "personal"),
    skillsIn(join(home, ".agents", "skills"), "personal"),
  ];
}

/**
 * What Claude and Codex offer: the project's, then the user's, which are
 * Claude's (`~/.claude`), then Codex's (`~/.agents/skills`, then
 * `$CODEX_HOME/skills`) (FE-92/D3).
 */
function claudeGroups(home: string, folder: string | null) {
  return [
    folder ? commandsIn(join(folder, ".claude", "commands"), "project") : [],
    folder ? skillsIn(join(folder, ".claude", "skills"), "project") : [],
    folder ? skillsIn(join(folder, ".agents", "skills"), "project") : [],
    commandsIn(join(home, ".claude", "commands"), "personal"),
    skillsIn(join(home, ".claude", "skills"), "personal"),
    skillsIn(join(home, ".agents", "skills"), "personal"),
    skillsIn(join(codexHome(home), "skills"), "personal"),
  ];
}

/**
 * Every slash command and skill, unranked.
 *
 * The project's come first, then the user's, then the agent's built-in
 * ones. OpenCode's are read from its own folders (FE-105/D3); Claude's and
 * Codex's as before. Antigravity has none (BE-57).
 *
 * @param folder The project's folder; null leaves out the project's own.
 * @param agent The conversation's agent; Claude's list when not known.
 */
export async function listCommands(
  home: string,
  folder: string | null,
  agent: ConversationAgent = "claude",
): Promise<Suggestion[]> {
  // NOTE: agy has no command or skill list Lanework can read, and Claude's
  // would reach it as plain text (BE-57).
  if (agent === "antigravity") return [];
  const opencode = agent === "opencode";
  const groups = await Promise.all(
    opencode ? opencodeGroups(home, folder) : claudeGroups(home, folder),
  );
  const builtIn = opencode ? OPENCODE_BUILT_IN : BUILT_IN;
  const seen = new Set<string>();
  const all: Suggestion[] = [];
  // The project's first: it wins a name both have.
  for (const item of [...groups.flat(), ...builtIn]) {
    if (seen.has(item.value)) continue;
    seen.add(item.value);
    all.push(item);
  }
  return all;
}

/** The commands of {@link listCommands} that match `query`, best first. */
export function rankCommands(all: Suggestion[], query: string): Suggestion[] {
  const clean = query.replace(/^\//, "");
  return rank(all, clean, (item) => item.value.slice(1));
}

/**
 * The folder's tracked and untracked, non-ignored files, as git lists them.
 *
 * Through the runner's read flags (FE-77/D1). An automatic read (D6): a
 * folder whose git config the user has not trusted is listed by lwk
 * instead.
 *
 * @returns null when git cannot list them: not a repo, git failed, or the
 *   folder is not trusted for automatic reads.
 */
async function gitFiles(folder: string): Promise<string[] | null> {
  try {
    if (!(await readsAllowed(folder))) return null;
    const stdout = await gitReadOut(
      folder,
      ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
      { timeout: 5_000, maxBuffer: 32 * 1024 * 1024 },
    );
    return stdout.split("\0").filter(Boolean).slice(0, FILES_MAX);
  } catch {
    return null;
  }
}

/**
 * The folder's files when git cannot list them: lwk's `list_files`, which
 * honours `.gitignore` (FE-159). Empty when lwk cannot answer.
 */
function walkFiles(folder: string): Promise<string[]> {
  return listFilesIn(folder, WALK_MAX);
}

/** The last file lists, by folder; at most 16 are kept. */
const fileCache = new Map<string, { at: number; files: Promise<string[]> }>();

/**
 * The folder's files, relative to it.
 *
 * Git's list, else lwk's; reused for {@link CACHE_MS}.
 */
export function projectFiles(folder: string): Promise<string[]> {
  const cached = fileCache.get(folder);
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.files;
  const files = gitFiles(folder).then((listed) => listed ?? walkFiles(folder));
  fileCache.set(folder, { at: Date.now(), files });
  if (fileCache.size > 16)
    fileCache.delete(fileCache.keys().next().value as string);
  return files;
}

/** The folders that hold `files`, by file list (FE-93/D2). */
const folderCache = new WeakMap<string[], string[]>();

function foldersOf(files: string[]): string[] {
  const cached = folderCache.get(files);
  if (cached) return cached;
  const seen = new Set<string>();
  for (const file of files) {
    let dir = dirname(file);
    while (dir !== "." && !seen.has(dir)) {
      seen.add(dir);
      dir = dirname(dir);
    }
  }
  const folders = [...seen];
  folderCache.set(files, folders);
  return folders;
}

/** `path`'s folder, or null at the top. */
const parentOf = (path: string) =>
  dirname(path) === "." ? null : dirname(path);

/** A file as `@path`, or a folder as `@path/`. */
function fileSuggestion(path: string, kind: "file" | "folder"): Suggestion {
  return {
    value: kind === "folder" ? `@${path}/` : `@${path}`,
    detail: parentOf(path),
    label: basename(path),
    kind,
  };
}

/** The most folders offered ahead of lwk's files. */
const FOLDERS_MAX = 3;

/**
 * The folders of `hits` (their parents, all the way up) whose own name
 * holds the query's last segment, best first, at most {@link FOLDERS_MAX}.
 *
 * NOTE: lwk's `find_files` answers files only; `@` also offers folders
 * (FE-93/D2), and a folder that matters holds a file that matched.
 */
function hitFolders(hits: readonly FileHit[], query: string): string[] {
  const trimmed = query.replace(/\/+$/, "");
  const segment = trimmed.slice(trimmed.lastIndexOf("/") + 1).toLowerCase();
  if (!segment) return [];
  const scored = new Map<string, number>();
  for (const hit of hits) {
    for (let dir = dirname(hit.path); dir !== "."; dir = dirname(dir)) {
      if (scored.has(dir)) continue;
      const name = basename(dir).toLowerCase();
      const score = name.includes(segment) ? fuzzyScore(dir, trimmed) : null;
      scored.set(dir, score ?? Number.NEGATIVE_INFINITY);
    }
  }
  return [...scored]
    .filter(([, score]) => score !== Number.NEGATIVE_INFINITY)
    .sort((a, b) => b[1] - a[1])
    .slice(0, FOLDERS_MAX)
    .map(([dir]) => dir);
}

/**
 * The project's files and folders that match `query`: `@path`, and a
 * folder as `@path/` (FE-93/D2).
 *
 * lwk's `find_files` answers, git signals on (FE-159), with the folders of
 * its files that match ahead of them. With no query, or when lwk cannot
 * answer, the folder's file list is ranked here. `signal` aborts a query a
 * newer keystroke replaced; it then answers an empty list.
 */
export async function suggestFiles(
  folder: string,
  query: string,
  signal?: AbortSignal,
): Promise<Suggestion[]> {
  const clean = query.replace(/^@/, "");
  const found = await findFilesIn(folder, clean, { limit: LIMIT, signal });
  if (found) {
    const folders = hitFolders(found, clean).map((dir) =>
      fileSuggestion(dir, "folder"),
    );
    const files = found.map((hit) => fileSuggestion(hit.path, "file"));
    return [...folders, ...files].slice(0, LIMIT);
  }
  if (signal?.aborted) return [];
  const files = await projectFiles(folder);
  const items: Suggestion[] = [
    ...foldersOf(files).map((dir) => fileSuggestion(dir, "folder")),
    ...files.map((path) => fileSuggestion(path, "file")),
  ];
  return rank(items, clean, (item) => item.value.slice(1).replace(/\/$/, ""));
}
