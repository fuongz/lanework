// Relink project folders by git remote (FE-109): what the two channels do.
//
// `find` searches this Mac and answers rows; it writes nothing. `apply` links
// the rows the user ticked, checking each against the search main ran: the
// page sends a project and an id main minted, never a path.
//
// What leaves the machine: for each DISTINCT repo found, its normalized
// `host/owner/name` (as `https://host/owner/name`), to `GET /v1/boards?repo=`
// with the machine credential, the call readiness makes. No path, folder name
// or scan result, and no remote as git printed it: that can hold a token.
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import type {
  Project,
  RelinkResult,
  RelinkRow,
  RelinkScan,
} from "../../../shared/projects";
import { gitRead } from "../git/runner";
import { inPool } from "../in-pool";
import { fetchBoardsForRepo, fetchProjects } from "./client";
import { folderExists } from "./local-folder";
import {
  groupByRepo,
  remoteForService,
  scanForRepos,
  scanRoots,
} from "./remote-scan";
import {
  assertCanUse,
  authorizedRecord,
  cachedList,
  inLocalMode,
  LOCAL_RECORD,
} from "./session";
import { isSlug, readFolders, writeFolders } from "./store";

/** One git call's budget: a slow network share must not hold the search. */
const GIT_TIMEOUT = 5_000;

/** Distinct repos asked about, at most, and how many calls run at once. */
const LOOKUPS_MAX = 400;
const LOOKUP_CONCURRENCY = 4;

/** The searches main still holds: id → project slug → candidate id → path. */
const scans = new Map<string, Map<string, Map<string, string>>>();
const SCANS_KEPT = 5;

/** The folder's `origin` as git prints it; null when it has none. */
async function readOrigin(dir: string): Promise<string | null> {
  // `remote get-url` exits 2 when there is no such remote: an answer.
  const read = await gitRead(dir, ["remote", "get-url", "origin"], {
    ok: [2],
    timeout: GIT_TIMEOUT,
    maxBuffer: 16_384,
  });
  const remote = read.code === 0 ? read.stdout.trim() : "";
  return remote || null;
}

/**
 * Search this Mac for the clones of the cloud projects with no folder, or of
 * `only` when it is given.
 */
export async function findFolders(only: string | null): Promise<RelinkScan> {
  await assertCanUse();
  if (await inLocalMode())
    throw new Error("Sign in to find the folders of your projects.");
  const record = await authorizedRecord();
  const cloud: Project[] = cachedList(record) ?? (await fetchProjects(record));
  const linked = await readFolders(record);
  const targets = cloud.filter(
    (project) =>
      project.id &&
      !linked[project.slug]?.length &&
      (only === null || project.slug === only),
  );
  if (only !== null && !targets.length)
    throw new Error("That project already has a folder, or is not yours.");
  const id = randomUUID();
  const base: RelinkScan = {
    id,
    rows: [],
    truncated: false,
    visited: 0,
    repos: 0,
  };
  if (!targets.length) return base;

  // Roots: where this account's folders were linked before (the remaining
  // `folders.json` files, and the local account's), then the home folder.
  const before = [
    ...Object.values(linked).flat(),
    ...Object.values(await readFolders(LOCAL_RECORD).catch(() => ({}))).flat(),
  ];
  const scan = await scanForRepos({
    roots: scanRoots(before, homedir()),
    home: homedir(),
    readRemote: readOrigin,
  });
  const groups = groupByRepo(scan.repos);
  const repos = [...groups.keys()];
  const asked = repos.slice(0, LOOKUPS_MAX);

  // One call per distinct repo. A call that fails is remembered as failed,
  // never as "no boards".
  const boards = new Map<string, Set<string>>();
  let failed = 0;
  await inPool(asked, LOOKUP_CONCURRENCY, async (repo) => {
    try {
      const found = await fetchBoardsForRepo(record, remoteForService(repo));
      boards.set(repo, new Set(found.map((board) => board.workspaceId)));
    } catch {
      failed++;
    }
  });

  const held = new Map<string, Map<string, string>>();
  const rows: RelinkRow[] = targets.map((project): RelinkRow => {
    const paths = [
      ...new Set(
        [...boards]
          .filter(([, ids]) => project.id && ids.has(project.id))
          .flatMap(([repo]) => groups.get(repo) ?? []),
      ),
    ].sort();
    if (paths.length) {
      const own = new Map<string, string>();
      for (const path of paths) own.set(randomUUID(), path);
      held.set(project.slug, own);
      return {
        slug: project.slug,
        name: project.name,
        status: "candidates",
        candidates: [...own].map(([candidate, path]) => ({
          id: candidate,
          path,
        })),
      };
    }
    // A lookup failed, so this project's clone may be among the repos that
    // were not answered.
    if (failed > 0)
      return {
        slug: project.slug,
        name: project.name,
        status: "error",
        message:
          failed === 1
            ? "One repo lookup failed, so a match may be missing. Try again."
            : `${failed} repo lookups failed, so a match may be missing. Try again.`,
      };
    return { slug: project.slug, name: project.name, status: "none" };
  });

  scans.set(id, held);
  while (scans.size > SCANS_KEPT) {
    const oldest = scans.keys().next();
    if (oldest.done) break;
    scans.delete(oldest.value);
  }
  return {
    id,
    rows,
    truncated: scan.truncated || repos.length > asked.length,
    visited: scan.visited,
    repos: repos.length,
  };
}

/**
 * Link each ticked row: `slug` and one of its candidates' ids from search
 * `scanId`. Nothing the search did not find is written, a project that has a
 * folder by now is left alone, and a folder that is gone is skipped.
 */
export async function applyFolders(
  scanId: string,
  picks: { slug: string; folder: string }[],
): Promise<RelinkResult> {
  await assertCanUse();
  if (await inLocalMode())
    throw new Error("Sign in to find the folders of your projects.");
  const record = await authorizedRecord();
  const held = scans.get(scanId);
  if (!held) throw new Error("That search is no longer here. Search again.");
  const result: RelinkResult = { linked: [], skipped: [] };
  const seen = new Set<string>();
  for (const { slug, folder } of picks) {
    if (!isSlug(slug)) continue;
    if (seen.has(slug)) continue;
    seen.add(slug);
    const path = held.get(slug)?.get(folder);
    if (!path) {
      result.skipped.push({
        slug,
        reason: "That folder was not among the ones found.",
      });
      continue;
    }
    // Read again at the write: a folder linked since the search wins.
    if ((await readFolders(record))[slug]?.length) {
      result.skipped.push({ slug, reason: "It has a folder now." });
      continue;
    }
    if (!(await folderExists(path))) {
      result.skipped.push({ slug, reason: "That folder is gone." });
      continue;
    }
    await writeFolders(record, slug, [path]);
    result.linked.push(slug);
  }
  return result;
}
