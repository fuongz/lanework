// Which Lanework project a conversation belongs to: by its recorded project
// id/slug when Lanework ran it, or by the project whose linked folder holds
// its working directory. Nothing matches: "" (Outside Lanework).
import { readdirSync, readFileSync, realpathSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { isUuid } from "../../../local-store/ids";
import { appHomeDir, projectsDir } from "../../paths";
import { listLocalProjects } from "../../projects/local-backend";
import { isSlug } from "../../projects/store";

/** Project slug to its linked folders, primary first. */
export type LinkedFolders = Record<string, readonly string[]>;

/** Known project UUID to its canonical project slug. */
export type ProjectSlugs = Record<string, string>;

/** Minimum gap between synchronous disk reloads on a cache miss. */
const SYNC_RELOAD_COOLDOWN_MS = 1_000;

const isCanonicalSlug = (value: string): boolean =>
  isSlug(value) && !isUuid(value);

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
  /** Read the linked folders and project ids again; call before a scan. */
  refresh(): Promise<void>;
  /**
   * The canonical slug `cwd` (and/or a recorded `project` UUID or slug)
   * belongs to, or "" for Outside Lanework.
   */
  of(cwd: string | null | undefined, project?: string | null): string;
  /** The canonical slug of a known project UUID, or null when unknown. */
  slugOfUuid(id: string | null | undefined): string | null;
  /** Snapshot of known lowercased project UUIDs to canonical slugs. */
  knownSlugs(): ReadonlyMap<string, string>;
}

export interface ProjectResolverOptions {
  loadSlugs?: () => Promise<ProjectSlugs>;
  loadSlugsSync?: () => ProjectSlugs;
  loadFoldersSync?: () => LinkedFolders;
}

/** @param load Where the linked folders come from; a failure keeps the last. */
export function createProjectResolver(
  load: () => Promise<LinkedFolders>,
  options: ProjectResolverOptions = {},
): ProjectResolver {
  let roots: { slug: string; root: string }[] | null = null;
  let slugsByUuid: Map<string, string> | null = null;
  let lastFoldersSyncAt = 0;
  let lastSlugsSyncAt = 0;
  const cache = new Map<string, string>();

  const applyFolders = (linked: LinkedFolders): void => {
    const next: { slug: string; root: string }[] = [];
    for (const [slug, folders] of Object.entries(linked)) {
      if (!isCanonicalSlug(slug)) continue;
      for (const folder of folders) {
        if (!isAbsolute(folder)) continue;
        next.push({ slug, root: resolve(folder) });
        const resolved = real(folder);
        if (resolved) next.push({ slug, root: resolved });
      }
    }
    // The deepest folder wins when one project's folder sits in another's.
    next.sort((a, b) => b.root.length - a.root.length);
    roots = next;
    cache.clear();
  };

  const applySlugs = (raw: ProjectSlugs): void => {
    const next = new Map<string, string>();
    for (const [id, slug] of Object.entries(raw))
      if (isUuid(id) && isSlug(slug) && slug.toLowerCase() !== id.toLowerCase())
        next.set(id.toLowerCase(), slug);
    slugsByUuid = next;
  };

  const ensureFoldersSync = (force = false): void => {
    if (roots !== null && !force) return;
    if (!options.loadFoldersSync) {
      roots ??= [];
      return;
    }
    const now = Date.now();
    if (force && now - lastFoldersSyncAt < SYNC_RELOAD_COOLDOWN_MS) return;
    lastFoldersSyncAt = now;
    try {
      applyFolders(options.loadFoldersSync());
    } catch {
      roots ??= [];
    }
  };

  const ensureSlugsSync = (force = false): Map<string, string> => {
    if (slugsByUuid !== null && !force) return slugsByUuid;
    if (!options.loadSlugsSync) {
      slugsByUuid ??= new Map();
      return slugsByUuid;
    }
    const now = Date.now();
    if (force && now - lastSlugsSyncAt < SYNC_RELOAD_COOLDOWN_MS)
      return slugsByUuid ?? new Map();
    lastSlugsSyncAt = now;
    try {
      applySlugs(options.loadSlugsSync());
    } catch {
      slugsByUuid ??= new Map();
    }
    return slugsByUuid ?? new Map();
  };

  const match = (path: string): string => {
    for (const { slug, root } of roots ?? [])
      if (within(root, path)) return slug;
    return "";
  };

  const matchCwd = (cwd: string | null | undefined): string => {
    if (!cwd || !isAbsolute(cwd)) return "";
    ensureFoldersSync(false);
    const known = cache.get(cwd);
    if (known !== undefined && known !== "") return known;
    if (
      known === "" &&
      Date.now() - lastFoldersSyncAt >= SYNC_RELOAD_COOLDOWN_MS
    )
      ensureFoldersSync(true);
    const cachedAfter = cache.get(cwd);
    if (cachedAfter !== undefined) return cachedAfter;
    let slug = match(resolve(cwd));
    if (!slug) {
      const repo = worktreeRepo(cwd);
      if (repo) slug = match(repo);
    }
    if (!slug && options.loadFoldersSync) {
      ensureFoldersSync(true);
      slug = match(resolve(cwd));
      if (!slug) {
        const repo = worktreeRepo(cwd);
        if (repo) slug = match(repo);
      }
    }
    cache.set(cwd, slug);
    return slug;
  };

  const slugOfUuid = (id: string | null | undefined): string | null => {
    if (!id || !isUuid(id)) return null;
    const key = id.toLowerCase();
    let found = ensureSlugsSync(false).get(key) ?? null;
    if (!found && options.loadSlugsSync)
      found = ensureSlugsSync(true).get(key) ?? null;
    return found;
  };

  return {
    async refresh() {
      const [linkedResult, slugsResult] = await Promise.allSettled([
        load(),
        options.loadSlugs ? options.loadSlugs() : Promise.resolve(null),
      ]);
      if (linkedResult.status === "fulfilled") {
        applyFolders(linkedResult.value);
        lastFoldersSyncAt = Date.now();
      }
      if (slugsResult.status === "fulfilled" && slugsResult.value !== null) {
        applySlugs(slugsResult.value);
        lastSlugsSyncAt = Date.now();
      } else if (options.loadSlugsSync) {
        ensureSlugsSync(true);
      }
    },
    of(cwd, project) {
      if (project) {
        if (isUuid(project)) {
          const mapped = slugOfUuid(project);
          if (mapped) return mapped;
        } else if (isSlug(project)) {
          return project;
        }
      }
      return matchCwd(cwd);
    },
    slugOfUuid,
    knownSlugs() {
      return ensureSlugsSync(false);
    },
  };
}

function readJsonSync(file: string): unknown {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function isLocalModeSync(home = appHomeDir()): boolean {
  const data = readJsonSync(join(home, "local-mode.json")) as {
    v?: unknown;
    enabled?: unknown;
  } | null;
  return data?.v === 1 && data.enabled === true;
}

function readAccountSlugsSync(dir: string, out: Record<string, string>): void {
  let hasIndex = false;
  const index = readJsonSync(join(dir, "projects.json")) as {
    v?: unknown;
    slugs?: unknown;
  } | null;
  if (index?.v === 1 && index.slugs && typeof index.slugs === "object") {
    hasIndex = true;
    for (const [id, slug] of Object.entries(
      index.slugs as Record<string, unknown>,
    ))
      if (isUuid(id) && typeof slug === "string" && isSlug(slug))
        out[id.toLowerCase()] = slug;
  }
  const active = readJsonSync(join(dir, "active.json")) as {
    v?: unknown;
    activeId?: unknown;
    activeSlug?: unknown;
  } | null;
  if (
    active?.v === 2 &&
    typeof active.activeId === "string" &&
    isUuid(active.activeId) &&
    typeof active.activeSlug === "string" &&
    isSlug(active.activeSlug)
  )
    out[active.activeId.toLowerCase()] = active.activeSlug;
  if (hasIndex) return;
  // Fallback when `projects.json` has not been written yet: `<slug>/board.json`
  // names the project's UUID in `view.workspaceId`.
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return;
  }
  for (const slug of entries) {
    if (!isCanonicalSlug(slug)) continue;
    const board = readJsonSync(join(dir, slug, "board.json")) as {
      v?: unknown;
      view?: { workspaceId?: unknown };
    } | null;
    const id = board?.view?.workspaceId;
    if (board?.v === 1 && typeof id === "string" && isUuid(id))
      out[id.toLowerCase()] = slug;
  }
}

/**
 * Known project UUID → slug mappings on disk: each account's `projects.json`
 * (and `active.json` / `board.json`) plus local boards in `data.sqlite`.
 */
export function appProjectSlugsSync(): ProjectSlugs {
  const out: Record<string, string> = {};
  const root = projectsDir();
  let accounts: string[] = [];
  try {
    accounts = readdirSync(root);
  } catch {
    accounts = [];
  }
  for (const account of accounts) {
    if (account.startsWith(".")) continue;
    readAccountSlugsSync(join(root, account), out);
  }
  for (const local of listLocalProjects()) {
    if (!isSlug(local.slug)) continue;
    const cloudKey =
      local.cloudId && isUuid(local.cloudId)
        ? local.cloudId.toLowerCase()
        : null;
    const canonical = (cloudKey ? out[cloudKey] : undefined) ?? local.slug;
    if (isUuid(local.id)) out[local.id.toLowerCase()] = canonical;
    if (cloudKey && !out[cloudKey]) out[cloudKey] = canonical;
  }
  return out;
}

/**
 * Synchronous read of linked folders on disk, used only before the first async
 * `refresh()` runs or on a live-turn cache miss.
 */
export function appLinkedFoldersSync(): LinkedFolders {
  const out: Record<string, string[]> = {};
  const root = projectsDir();
  let accounts: string[];
  try {
    accounts = isLocalModeSync() ? ["local"] : readdirSync(root);
  } catch {
    return out;
  }
  const ordered = [
    ...(accounts.includes("local") ? ["local"] : []),
    ...accounts.filter((name) => name !== "local" && !name.startsWith(".")),
  ];
  for (const account of ordered) {
    let slugs: string[];
    try {
      slugs = readdirSync(join(root, account));
    } catch {
      continue;
    }
    for (const slug of slugs) {
      if (!isCanonicalSlug(slug)) continue;
      const data = readJsonSync(join(root, account, slug, "folders.json")) as {
        v?: unknown;
        paths?: unknown;
      } | null;
      if (data?.v !== 1 || !Array.isArray(data.paths)) continue;
      const paths = data.paths.filter(
        (p): p is string => typeof p === "string" && p.length > 0,
      );
      if (paths.length)
        out[slug] = [...new Set([...(out[slug] ?? []), ...paths])];
    }
  }
  return out;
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

/** Known project UUID → slug mappings, overlaid with the active signed-in session's list. */
export async function appProjectSlugs(): Promise<ProjectSlugs> {
  const out = appProjectSlugsSync();
  const { authorizedRecord, cachedList, inLocalMode } = await import(
    "../../projects/session"
  );
  const { accountDir } = await import("../../projects/store");
  if (!(await inLocalMode())) {
    const record = await authorizedRecord().catch(() => null);
    if (record) {
      readAccountSlugsSync(accountDir(record), out);
      for (const project of cachedList(record) ?? [])
        if (project.id && isUuid(project.id) && isSlug(project.slug))
          out[project.id.toLowerCase()] = project.slug;
    }
  }
  return out;
}

/** Shared resolver used by both live turn recording and the background rollup scan. */
export const appProjectResolver: ProjectResolver = createProjectResolver(
  appLinkedFolders,
  {
    loadSlugs: appProjectSlugs,
    loadSlugsSync: appProjectSlugsSync,
    loadFoldersSync: appLinkedFoldersSync,
  },
);
