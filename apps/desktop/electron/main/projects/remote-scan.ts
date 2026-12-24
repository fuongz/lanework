// Find the clones on this Mac (FE-109): a bounded walk for git folders, and
// the remote each one points at.
//
// Electron-free, and no git of its own: the caller passes `readRemote`, so
// the app runs `git` through its safe runner (`git/runner.ts`) and the spec
// runs it against a fake.
//
// What it reads: directory listings, and the one remote per folder that has a
// `.git`. No other file of a repo is opened.
//
// NOTE: macOS asks the user before an app lists some folders (Desktop,
// Documents, Downloads, removable and network volumes). The walk never
// starts by itself, and it skips the home folders that hold no projects.
import type { Dirent } from "node:fs";
import { readdir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { normalizeRepo } from "../../local-store/ids";

/** How many directories one search lists, at most. */
export const SCAN_MAX_DIRS = 4_000;

/** How deep below a root: the root is 0, its children 1, theirs 2. */
export const SCAN_MAX_DEPTH = 2;

/**
 * Folders of the home directory that hold no projects, and that would ask for
 * the user's permission to be listed (Library's app containers, the media
 * folders, Public). Skipped under `~/` only.
 */
export const HOME_SKIPPED = [
  "Library",
  "Music",
  "Movies",
  "Pictures",
  "Public",
] as const;

/** A repo the walk found: its folder, and its remote as `host/owner/name`. */
export interface ScannedRepo {
  path: string;
  repo: string;
}

export interface ScanOutcome {
  repos: ScannedRepo[];
  /** Directories listed. */
  visited: number;
  /** The directory cap stopped the search before it finished. */
  truncated: boolean;
  /** Folders with a `.git` whose remote could not be read. */
  unreadable: number;
}

export interface ScanOptions {
  roots: readonly string[];
  /** The home directory: {@link HOME_SKIPPED} is skipped directly under it. */
  home: string;
  /** The remote of origin in `dir` as git prints it; null when it has none. */
  readRemote: (dir: string) => Promise<string | null>;
  maxDirs?: number;
  maxDepth?: number;
  /** Remotes read at once. */
  concurrency?: number;
}

/**
 * Where to look: the parent of every folder linked before, then the home
 * directory. Each once, the nearest first, so the cap spends itself where the
 * user already keeps projects.
 */
export function scanRoots(linked: readonly string[], home: string): string[] {
  const roots: string[] = [];
  for (const path of [...linked.map((folder) => dirname(folder)), home]) {
    const root = resolve(path);
    if (!roots.includes(root)) roots.push(root);
  }
  return roots;
}

/**
 * The remote as the service is asked for it: `https://host/owner/name`, from
 * the normalized form.
 *
 * NOTE: Never the remote as git printed it. That can hold a user name or a
 * token (`https://user:token@host/…`), and `normalizeRepo` keeps only host,
 * owner and name. The scheme is there because the service reads a URL or an
 * scp-like address, not a bare `host/owner/name`.
 */
export function remoteForService(repo: string): string {
  return `https://${repo}`;
}

/**
 * Walk `roots` and read the origin of every git folder.
 *
 * - Skips `node_modules`, hidden directories and symlinks, and does not look
 *   inside a repo (a nested clone is not a project's folder).
 * - Lists at most `maxDirs` directories, breadth first; `truncated` says the
 *   cap stopped it.
 * - A folder whose `git` call fails is counted in `unreadable`, never taken
 *   for "no remote".
 */
export async function scanForRepos(options: ScanOptions): Promise<ScanOutcome> {
  const maxDirs = options.maxDirs ?? SCAN_MAX_DIRS;
  const maxDepth = options.maxDepth ?? SCAN_MAX_DEPTH;
  const home = resolve(options.home);
  const seen = new Set<string>();
  const found: string[] = [];
  let visited = 0;
  let truncated = false;
  let level: string[] = [];
  for (const root of options.roots) {
    const path = resolve(root);
    if (!seen.has(path)) {
      seen.add(path);
      level.push(path);
    }
  }
  for (let depth = 0; depth <= maxDepth && level.length; depth++) {
    const next: string[] = [];
    for (const dir of level) {
      if (visited >= maxDirs) {
        truncated = true;
        break;
      }
      visited++;
      let entries: Dirent[];
      try {
        entries = await readdir(dir, { withFileTypes: true });
      } catch {
        // Gone, or no permission: nothing to find here.
        continue;
      }
      const git = entries.find(
        (entry) =>
          entry.name === ".git" && (entry.isDirectory() || entry.isFile()),
      );
      if (git) {
        found.push(dir);
        continue;
      }
      if (depth === maxDepth) continue;
      for (const entry of entries) {
        if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
        if (entry.name.startsWith(".") || entry.name === "node_modules")
          continue;
        if (
          dir === home &&
          (HOME_SKIPPED as readonly string[]).includes(entry.name)
        )
          continue;
        const path = join(dir, entry.name);
        if (seen.has(path)) continue;
        seen.add(path);
        next.push(path);
      }
    }
    if (truncated) break;
    level = next;
  }
  // The folders left in the queue when the cap hit are never read.
  let unreadable = 0;
  const repos: ScannedRepo[] = [];
  const limit = Math.max(1, options.concurrency ?? 8);
  let at = 0;
  const worker = async () => {
    while (at < found.length) {
      const path = found[at++] as string;
      try {
        const remote = await options.readRemote(path);
        const repo = remote ? normalizeRepo(remote) : null;
        if (repo) repos.push({ path, repo });
      } catch {
        unreadable++;
      }
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(limit, found.length) }, worker),
  );
  repos.sort((a, b) => a.path.localeCompare(b.path));
  return { repos, visited, truncated, unreadable };
}

/** Group clones by repo: `host/owner/name` → their folders, in path order. */
export function groupByRepo(
  repos: readonly ScannedRepo[],
): Map<string, string[]> {
  const groups = new Map<string, string[]>();
  for (const { path, repo } of repos) {
    const paths = groups.get(repo);
    if (paths) paths.push(path);
    else groups.set(repo, [path]);
  }
  return groups;
}
