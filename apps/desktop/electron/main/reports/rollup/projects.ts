// Which Lanework project a conversation's folder belongs to, the way the
// app maps a folder already: the project whose linked folder holds it.
// Nothing matches: "" (Outside Lanework).
import { readFileSync, realpathSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";

/** Project slug to its linked folders, primary first. */
export type LinkedFolders = Record<string, readonly string[]>;

const within = (root: string, path: string): boolean => {
  const rel = relative(root, path);
  return (
    rel === "" ||
    (!rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel))
  );
};

const real = (path: string): string | null => {
  try {
    return realpathSync(path);
  } catch {
    return null;
  }
};

/**
 * The repo a linked git worktree belongs to, from its `.git` file; null for
 * a folder that is not one.
 *
 * NOTE: Lanework's own worktrees (orchestration) live outside the project's
 * folder, so a prefix test alone would file their work under Outside.
 */
function worktreeRepo(cwd: string): string | null {
  try {
    const text = readFileSync(resolve(cwd, ".git"), "utf8");
    const match = /^gitdir:\s*(.+?)\s*$/m.exec(text);
    const dir = match?.[1];
    if (!dir) return null;
    const at = dir.indexOf(`${sep}.git${sep}worktrees${sep}`);
    return at > 0 ? dir.slice(0, at) : null;
  } catch {
    return null;
  }
}

export interface ProjectResolver {
  /** Read the linked folders again; call before a scan. */
  refresh(): Promise<void>;
  /** The slug `cwd` is in, or "". */
  of(cwd: string | null | undefined): string;
}

/** @param load Where the linked folders come from; a failure keeps the last. */
export function createProjectResolver(
  load: () => Promise<LinkedFolders>,
): ProjectResolver {
  let roots: { slug: string; root: string }[] = [];
  const cache = new Map<string, string>();

  const match = (path: string): string => {
    for (const { slug, root } of roots) if (within(root, path)) return slug;
    return "";
  };

  return {
    async refresh() {
      let linked: LinkedFolders;
      try {
        linked = await load();
      } catch {
        return;
      }
      const next: { slug: string; root: string }[] = [];
      for (const [slug, folders] of Object.entries(linked))
        for (const folder of folders) {
          if (!isAbsolute(folder)) continue;
          next.push({ slug, root: resolve(folder) });
          const resolved = real(folder);
          if (resolved) next.push({ slug, root: resolved });
        }
      // The deepest folder wins when one project's folder sits in another's.
      next.sort((a, b) => b.root.length - a.root.length);
      roots = next;
      cache.clear();
    },
    of(cwd) {
      if (!cwd || !isAbsolute(cwd)) return "";
      const known = cache.get(cwd);
      if (known !== undefined) return known;
      let slug = match(resolve(cwd));
      if (!slug) {
        const repo = worktreeRepo(cwd);
        if (repo) slug = match(repo);
      }
      cache.set(cwd, slug);
      return slug;
    },
  };
}

/** The app's own linked folders: the local boards', and the account's when signed in. */
export async function appLinkedFolders(): Promise<LinkedFolders> {
  // Loaded here, not at the top: these pull in the auth and project stack,
  // which a script driving the scanners never needs.
  const { authorizedRecord, inLocalMode, LOCAL_RECORD } = await import(
    "../../projects/session"
  );
  const { readFolders } = await import("../../projects/store");
  const records = [LOCAL_RECORD];
  if (!(await inLocalMode())) {
    const record = await authorizedRecord().catch(() => null);
    if (record) records.push(record);
  }
  const out: Record<string, string[]> = {};
  for (const record of records) {
    const linked = await readFolders(record).catch(() => ({}));
    for (const [slug, folders] of Object.entries(linked))
      out[slug] = [...new Set([...(out[slug] ?? []), ...folders])];
  }
  return out;
}
