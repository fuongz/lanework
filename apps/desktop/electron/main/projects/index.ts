import { BrowserWindow } from "electron";
import { parseProjectAvatar } from "../../../shared/project-avatar";
import {
  type BoardActivityPage,
  type BoardAttachment,
  type BoardCard,
  type BoardChanges,
  type BoardMoveWrite,
  type BoardQuery,
  type BoardStats,
  type BoardView,
  type BoardWrite,
  boardQueryKey,
  type CloudExportResult,
  DEFAULT_BOARD_QUERY,
  type ImportPreview,
  type ImportReport,
  type LocalFolderState,
  type LocalSyncRepos,
  type LocalSyncResult,
  type LocalSyncStatus,
  type OriginScan,
  type PickedFolder,
  type Project,
  type ProjectAnswer,
  type ProjectRoots,
  type ProjectSnapshot,
  projectChannels,
  type StaleVerifyItem,
} from "../../../shared/projects";
import { isBoardId } from "../../../shared/terminal";
import type { MachineRecord } from "../auth/store";
import { broadcast, handle } from "../ipc";
import type { PhoneBoardRead, PhoneCardRead } from "../mobile/board-view";
import { onQuit } from "../quit";
import {
  archiveCard,
  attachFile,
  createCard,
  createComment,
  createProject,
  deleteComment,
  deleteProject,
  detachFile,
  editComment,
  fetchActivity,
  fetchBoardConfig,
  fetchBoardsForRepo,
  fetchCard,
  fetchCards,
  fetchChanges,
  fetchCheckpoint,
  fetchGroup,
  fetchPresence,
  fetchProjects,
  fetchStats,
  type GroupSpec,
  groupSpecs,
  importRecords,
  linkRepoToBoard,
  lookupCard,
  moveCard,
  purgeIssues,
  putBoardConfig,
  renameProject,
  reorderProjects,
  replaceChecklist,
  sealBoardMigration,
  searchCards,
  setFavorite,
  setProjectAvatar,
  setSubscription,
  toggleChecklistItem,
  updateCard,
} from "./client";
import { readCloudBoard, writeLocalCopy } from "./export-to-local";
import {
  chooseFolders,
  folderFor,
  pickFolder,
  registerDropped,
  registerFolder,
  revealFolder,
} from "./folder-chooser";
import { projectIcon } from "./icon";
import {
  cloudOnly,
  findLocalProject,
  localStore,
  watchLocalStore,
  writeLocal,
} from "./local-backend";
import { folderExists, readLocalFolder } from "./local-folder";
import { projectTurns, waitForTurns } from "./move-turns";
import { readOrigin, remoteFor, scanOrigins } from "./origin-scan";
import {
  commentBody,
  parseAttachmentDraft,
  parseChecklistDraft,
  parseDestination,
  parseDraft,
  parseFolderIdList,
  parseFolderIds,
  parsePatch,
  parsePlacement,
  parseReason,
  requireId,
  requireQuery,
} from "./payloads";
import { applyFolders, findFolders } from "./relink";
import { IMPORT_BATCH, planMigration } from "./review-import";
import {
  assertCanUse,
  assertSameSession,
  authorizedRecord,
  cachedList,
  folderRecordFor,
  forgetList,
  inLocalMode,
  LOCAL_RECORD,
  loadLocal,
  localList,
  localTarget,
  projectFolders,
  rememberList,
  terminalFolder,
} from "./session";
import { slugify } from "./slug";
import { staleVerify } from "./stale-verify";
import {
  indexProjects,
  isSlug,
  readActive,
  readBoardCache,
  readFolders,
  readMigrationRun,
  writeActive,
  writeBoardCache,
  writeFolders,
  writeMigrationRun,
} from "./store";
import {
  checkRepoFree,
  pickRepo,
  type SyncRepo,
  syncLocalProject,
} from "./sync-to-cloud";

// Moved to `session.ts` (FE-82/D1); re-exported so the features that import
// them from here keep compiling unchanged.
export {
  authorizedRecord,
  knownProject,
  menuBarProjects,
  projectFolders,
  terminalFolder,
} from "./session";

/** Syncs running now, by local id — one click is one move. */
const syncing = new Set<string>();

/**
 * What else moves with a synced board (FE-142): its conversations and its
 * conductors, keyed by the project id. Main wires it (`main/index.ts`), as
 * the stores that hold them import this module.
 */
type ProjectMover = (from: string, to: string) => Promise<void>;
let mover: ProjectMover | null = null;

export function onProjectMoved(next: ProjectMover): void {
  mover = next;
  // FE-122: a move a crash cut off resumes once its conversations have
  // somewhere to follow it to, i.e. now, not when the IPCs register.
  void recoverMoves().catch((error: unknown) =>
    console.warn("Could not recover the board moves", error),
  );
}

/**
 * The cloud board a local board was synced into, by local id; null for any
 * other key. Its old key must no longer collect conversations (FE-142).
 */
export function movedProjectTarget(key: string): string | null {
  const project = findLocalProject(key);
  return project?.syncedAt && project.cloudId ? project.cloudId : null;
}

/**
 * Hand everything a synced board kept under its local id to its cloud id
 * (FE-142). Run after every sync, and once at launch for boards synced before
 * the move existed; a board with nothing left under its old id costs a read.
 */
export async function adoptMovedProjects(): Promise<void> {
  if (!mover) return;
  for (const project of localStore()?.listProjects() ?? []) {
    if (!project.syncedAt || !project.cloudId) continue;
    try {
      await mover(project.id, project.cloudId);
    } catch (error) {
      console.warn(`Could not move ${project.slug}'s conversations`, error);
    }
  }
}

/** Where each running move is (FE-122), by local id; absent = idle. */
const statuses = new Map<string, LocalSyncStatus>();
/** The cancel of each move, live only while it waits for chat turns. */
const cancels = new Map<string, AbortController>();

function tellStatus(
  localId: string,
  phase: LocalSyncStatus["phase"],
  waitingFor = 0,
): void {
  const status: LocalSyncStatus = { localId, phase, waitingFor };
  if (phase === "idle") statuses.delete(localId);
  else statuses.set(localId, status);
  broadcast(projectChannels.syncStatus, status);
}

/** The words a cancelled move rejects with; the banner shows none. */
const CANCELLED = "Sync cancelled. Nothing was moved.";

/**
 * Wait for the chat turns running in the project, as a cancellable phase.
 *
 * NOTE: Only waits. A turn may be writing cards; stopping it would lose
 * them, and the person running it decides when it ends (FE-122).
 */
async function waitForProjectTurns(
  localId: string,
  keys: readonly string[],
  phaseAfter: LocalSyncStatus["phase"] | null,
): Promise<void> {
  const watch = projectTurns();
  if (!watch || watch.running(keys) === 0) return;
  const cancel = new AbortController();
  cancels.set(localId, cancel);
  try {
    await waitForTurns(watch, keys, {
      signal: cancel.signal,
      onCount: (count) => {
        if (count > 0) tellStatus(localId, "waiting", count);
      },
    });
  } catch {
    throw new Error(CANCELLED);
  } finally {
    cancels.delete(localId);
  }
  if (phaseAfter) tellStatus(localId, phaseAfter);
}

/**
 * The ticked verify items of a card whose code changed since the tick
 * (BE-33): the card, its checkpoint and the project's folder read here, then
 * one {@link staleVerify}.
 *
 * @param card The card's id, or its task id (`BE-33`), as a terminal tab's
 *   brief names it.
 * @returns Nothing for a card with no ticked verify row, which asks git
 *   nothing, and for any read that fails: a hint never blocks its caller.
 */
export async function staleVerifyFor(
  projectId: string,
  card: string,
): Promise<StaleVerifyItem[]> {
  const local = await localTarget(projectId);
  const record = local ? null : await authorizedRecord();
  const found = isBoardId(card)
    ? await (local
        ? local.card(card)
        : fetchCard(record as MachineRecord, projectId, card))
    : await (local
        ? local.lookup(card)
        : lookupCard(record as MachineRecord, projectId, card));
  if (
    !found?.checklist?.some((item) => item.section === "verify" && item.checked)
  )
    return [];
  const checkpoint = await Promise.resolve()
    .then(() =>
      local
        ? local.checkpoint(found.id)
        : fetchCheckpoint(record as MachineRecord, projectId, found.id),
    )
    .catch(() => null);
  const [folder] = await projectFolders(projectId).catch(() => []);
  return staleVerify(folder ?? null, found, checkpoint);
}

/** The local board's folders on this machine, as origin-scan reads them. */
async function localFolders(
  slug: string,
): Promise<{ id: string; path: string }[]> {
  const paths = (await readFolders(LOCAL_RECORD))[slug] ?? [];
  return paths.map((path) => ({ id: path, path }));
}

/** The repos a local board's folders are clones of (FE-122). */
async function syncRepos(localId: string): Promise<LocalSyncRepos> {
  const project = findLocalProject(localId);
  if (!project) throw new Error("That board is not on this machine.");
  const record = (await inLocalMode()) ? null : await authorizedRecord();
  const scan = await scanOrigins(await localFolders(project.slug), record);
  return { repos: scan.repos };
}

/**
 * The repo a move links, read again here from the board's folders.
 *
 * - `chosen` names one: it must still be one of them.
 * - None chosen: the only one, or null when the folders have no origin.
 * - Several and none chosen: refused, the sidebar asks which.
 */
async function repoForMove(
  slug: string,
  chosen: string | null,
): Promise<SyncRepo | null> {
  const folders = await localFolders(slug);
  if (!folders.length) {
    if (chosen)
      throw new Error(
        `This board has no folder on this machine, so ${chosen} cannot be linked.`,
      );
    return null;
  }
  const scan = await scanOrigins(folders, null);
  // NOTE: A failed read is not "no repo" (FE-121/D7): moving unlinked
  // because git could not answer would leave the repo's agents on no board.
  // A folder that is gone has no repo to read, so it is skipped.
  let failed: (typeof scan.folders)[number] | undefined;
  for (const folder of scan.folders) {
    if (folder.status !== "error" || !(await folderExists(folder.path)))
      continue;
    failed = folder;
    break;
  }
  if (failed)
    throw new Error(
      `Could not read the repo of ${failed.name}: ${failed.error ?? "git did not answer"}. Nothing was moved.`,
    );
  const key = pickRepo(
    scan.repos.map((entry) => entry.repo),
    chosen,
  );
  if (!key) return null;
  const found = await remoteFor(folders, key);
  if (!found)
    throw new Error(
      `None of this board's folders has ${key} as its origin any more. Check the folders, then sync again.`,
    );
  return { key, remote: found.remote };
}

/**
 * Moves a local board to the signed-in account, then opens its cloud copy
 * (FE-52/D7a, FE-122).
 *
 * The folder link goes with it, so the terminal and the agent setup of the
 * project keep working on the cloud board. In order:
 * 1. The repo: the folders' origins, read again here (FE-121/D5).
 * 2. Chat turns running in the project are waited for (cancellable).
 * 3. The board is locked, its cards go up; turns that started meanwhile are
 *    waited for before the seal.
 * 4. Cutover: sealed, linked, the local copy read-only, and the project's
 *    conversations bound to the cloud board from their next turn.
 *
 * @param resume The migration id of a lock a crash left (launch only).
 */
async function syncToCloud(
  localId: string,
  chosenRepo: string | null = null,
  resume?: string,
): Promise<LocalSyncResult> {
  const record = await authorizedRecord();
  const store = localStore();
  const project = findLocalProject(localId);
  if (!store || !project) throw new Error("That board is not on this machine.");
  if (syncing.has(localId))
    throw new Error("This board is already being synced.");
  syncing.add(localId);
  // NOTE: Conversations are keyed by project id (FE-142), never the slug: a
  // cloud project often shares the slug, and its turns are not this board's.
  const keys = [localId];
  try {
    const repo = await repoForMove(project.slug, chosenRepo);
    // Said before waiting on anyone: a repo with another board stops here.
    if (repo) await checkRepoFree(record, repo, project.cloudId);
    await waitForProjectTurns(localId, keys, null);
    const paths = (await readFolders(LOCAL_RECORD))[project.slug] ?? [];
    const outcome = await syncLocalProject(store, record, localId, {
      path: paths[0] ?? null,
      repo,
      ...(resume ? { moveId: resume } : {}),
      onLocked: () => {
        tellStatus(localId, "uploading");
        notifyLocal([localId]);
      },
      beforeSeal: () => waitForProjectTurns(localId, keys, "uploading"),
    });
    await assertSameSession(record);
    // A fresh read: the account has a project it did not have a moment ago.
    forgetList();
    const listed = await load();
    const cloud = listed.projects.find(
      (entry) => entry.id === outcome.cloudId && entry.origin !== "local",
    );
    const slug = cloud?.slug ?? outcome.cloudSlug;
    const linked = (await readFolders(record))[slug] ?? [];
    if (paths.length && !linked.length) await writeFolders(record, slug, paths);
    // The board's conversations and conductors follow it (FE-142). The
    // cards are on the cloud already: a failure here leaves them where they
    // were, for the next launch to move.
    await mover?.(localId, outcome.cloudId).catch((error: unknown) =>
      console.warn("Could not move the board's conversations", error),
    );
    // FE-121/D9: each conversation picks the cloud board's binding when its
    // next turn starts a process. A turn that runs keeps its own.
    const turns = projectTurns();
    await turns?.rebind(keys).catch((error: unknown) => {
      console.warn("Could not rebind the board's conversations", error);
    });
    const snapshot = await load(outcome.cloudId);
    return {
      localId,
      cloudId: outcome.cloudId,
      cards: outcome.cards,
      link: outcome.link,
      snapshot,
    };
  } finally {
    syncing.delete(localId);
    tellStatus(localId, "idle");
    // The rows say "moving" no more: the board list reads them again.
    notifyLocal([localId]);
  }
}

/** Tell windows the local board changed here (its lock came or went). */
function notifyLocal(ids: string[]): void {
  broadcast(projectChannels.localChanged, ids);
}

/**
 * Release every lock this app holds, on quit: a move cut off by the quit is
 * unsealed, so the board is the real one again, and the next click resumes
 * into the same cloud board (its id stays written down).
 */
function releaseMoveLocks(): void {
  const store = localStore();
  if (!store) return;
  for (const localId of syncing) {
    try {
      store.releaseMoveLock(localId);
    } catch (error) {
      console.warn("Could not release a move lock", error);
    }
  }
}

/**
 * The locks a crash left (FE-122): resumed under the same migration id when
 * this machine is signed in, released otherwise. Either way the board is
 * never left locked with no run behind it.
 */
async function recoverMoves(): Promise<void> {
  const store = localStore();
  if (!store) return;
  for (const project of store.listProjects()) {
    const lock = project.moveLock;
    if (!lock || syncing.has(project.id)) continue;
    const release = () => {
      try {
        store.releaseMoveLock(project.id, lock.id);
        notifyLocal([project.id]);
      } catch (error) {
        console.warn("Could not release a stale move lock", error);
      }
    };
    if (project.syncedAt || (await inLocalMode().catch(() => true))) {
      release();
      continue;
    }
    try {
      await syncToCloud(project.id, lock.repo, lock.id);
    } catch (error) {
      console.warn(`Could not resume moving ${project.slug}`, error);
      release();
    }
  }
}

/**
 * Create a project whose board is the one linked to `repo` (FE-121).
 *
 * - The repo's remote is read again here from the picked folders, never sent
 *   by the renderer.
 * - No board linked to it: a new cloud board, linked to the repo (BE-20).
 * - One board: that board is opened and the folders are attached to it on
 *   this machine (FE-121/D5). Nothing is created, nothing merged.
 * - Several: refused. Picking one by name or by order would be a guess about
 *   where every agent writes its cards.
 *
 * The clones of `repo` come first among the folders, so the folder Git and
 * pull requests read is a checkout of the repo the board is linked to.
 */
async function createForRepo(
  record: MachineRecord,
  name: string,
  repo: string,
  folders: { id: string; path: string }[],
): Promise<ProjectSnapshot> {
  const found = await remoteFor(folders, repo);
  if (!found)
    throw new Error(
      `None of these folders has ${repo} as its origin any more. Check the folders again.`,
    );
  const clones = new Set(found.folderIds);
  const paths = [
    ...folders.filter((folder) => clones.has(folder.id)),
    ...folders.filter((folder) => !clones.has(folder.id)),
  ].map((folder) => folder.path);
  const boards = await fetchBoardsForRepo(record, found.remote);
  await assertSameSession(record);
  if (boards.length > 1)
    throw new Error(
      `${repo} is linked to ${boards.length} boards. Keep it on one board, then try again.`,
    );
  const [board] = boards;
  if (board) {
    // A fresh read: the board may have been made on another machine.
    forgetList();
    const listed = await fetchProjects(record);
    const existing = listed.find((entry) => entry.id === board.workspaceId);
    if (!existing?.id)
      throw new Error(
        `${repo} is linked to ${board.name}, which this account cannot open.`,
      );
    const linked = (await readFolders(record))[existing.slug] ?? [];
    const added = paths.filter((path) => !linked.includes(path));
    if (added.length)
      await writeFolders(record, existing.slug, [...linked, ...added]);
    return load(existing.id);
  }
  if (!name) throw new Error("A project name is required");
  const created = await createProject(record, {
    slug: slugify(name),
    name,
    ...(paths[0] ? { path: paths[0] } : {}),
  });
  if (paths.length) await writeFolders(record, created.slug, paths);
  // NOTE: Created first, linked second: the service has no call that does
  // both. A link that fails leaves a working, unlinked cloud project. That
  // is said out loud, never passed off as linked; Setup links it later.
  const moved = await linkRepoToBoard(
    record,
    created.id,
    found.remote,
    false,
  ).catch((failure: unknown) => ({
    ok: false as const,
    linked: failure instanceof Error ? failure.message : String(failure),
  }));
  if (!moved.ok) {
    forgetList();
    throw new Error(
      `${created.name} was created, but ${repo} could not be linked to it (${moved.linked}). Link it from the project's Setup.`,
    );
  }
  return load(created.id);
}

/** Exports running now, by cloud id — one click is one copy. */
const exporting = new Set<string>();

/**
 * Copies a cloud board to a new local board on this machine (FE-110).
 *
 * The cloud board is only read. The folder link is copied too (FE-110/D6), so
 * the local board opens on the same checkout. The cloud project stays the one
 * selected; the copy joins the list beside it.
 */
async function exportToLocal(projectId: string): Promise<CloudExportResult> {
  const record = await authorizedRecord();
  const source = (cachedList(record) ?? (await fetchProjects(record))).find(
    (entry) => entry.id === projectId && entry.origin !== "local",
  );
  if (!source?.id) throw new Error("That project is not on your account.");
  if (exporting.has(projectId))
    throw new Error("This board is already being copied.");
  exporting.add(projectId);
  try {
    const copy = await readCloudBoard(record, source.id);
    await assertSameSession(record);
    const outcome = writeLocal((store) =>
      writeLocalCopy(
        store,
        { id: source.id as string, slug: source.slug, name: source.name },
        copy,
      ),
    );
    const paths = (await readFolders(record))[source.slug] ?? [];
    if (paths.length)
      await writeFolders(LOCAL_RECORD, outcome.project.slug, paths);
    const snapshot = await load(source.id);
    return {
      cloudId: source.id,
      localId: outcome.project.id,
      localSlug: outcome.project.slug,
      cards: outcome.cards,
      snapshot,
    };
  } finally {
    exporting.delete(projectId);
  }
}

/**
 * The project list, and which one is selected.
 *
 * NOTE: Selection is by CLOUD PROJECT ID, because every board call is
 * `/v1/boards/:workspaceId/…`. Remembering the slug instead would mean
 * resolving it to an id on every start, from a list that may not have loaded
 * yet. A `v1` file that still names a slug is resolved once and rewritten.
 */
async function load(id?: string): Promise<ProjectSnapshot> {
  // Local mode lists the local boards and nothing else, and asks the control
  // plane nothing.
  if (await inLocalMode()) return loadLocal(id);
  const record = await authorizedRecord();
  // Local boards stay in the list, after the account's own (FE-52/D6a).
  const locals = await localList();
  const matches = (entry: Project) => entry.id === id || entry.slug === id;
  const known = id !== undefined ? cachedList(record) : null;
  // A selection the remembered list does not know is read fresh: it may be a
  // project made on another machine since. A LOCAL selection needs no fresh
  // read of the account.
  const cloud =
    known && (known.some(matches) || locals.some(matches))
      ? known
      : await fetchProjects(record);
  rememberList(record, cloud);
  // FE-108: a fresh read is the account's whole list, so it names every
  // project folder and settles what waited in `.pending`.
  if (cloud !== known) await indexProjects(record, cloud);
  const projects = [...cloud, ...locals];
  const saved = await readActive(record);
  await assertSameSession(record);

  // NOTE: A selector is matched against the id AND the slug. The renderer
  // sends `id ?? slug`, and against a service that predates the id field
  // every id is null. Matching on the id alone would make every Open button
  // answer "this project is no longer available", the one sentence that is
  // certainly false when the row was just listed.
  const selector = id ?? saved?.value;
  const active =
    (selector
      ? projects.find(
          (project) => project.id === selector || project.slug === selector,
        )
      : undefined) ?? null;

  if (id !== undefined && !active)
    throw new Error(
      "This project is no longer available. Refresh the list and choose another.",
    );
  // Write when the caller chose one, when an older shape was just resolved,
  // or when what was saved no longer exists.
  if (id !== undefined || saved?.by === "slug" || (saved !== null && !active))
    await writeActive(record, {
      id: active?.id ?? null,
      slug: active?.slug ?? null,
    });
  await assertSameSession(record);
  return { projects, active };
}

/** The counts under `query`, and the unfiltered total the rail shows. */
async function countsFor(
  record: MachineRecord,
  projectId: string,
  query: BoardQuery,
): Promise<{ stats: BoardStats; total: number } | null> {
  const filtered = Object.values(query.filters).some(Boolean);
  const [stats, all] = await Promise.all([
    fetchStats(record, projectId, query.filters),
    filtered ? fetchStats(record, projectId, {}) : null,
  ]);
  if (!stats) return null;
  return { stats, total: (all ?? stats).total };
}

/**
 * A board, or the last good copy of it with `stale: true`.
 *
 * Read one group at a time: the counts, and the first page of every group
 * `query` draws — all at once, not one after another.
 *
 * NOTE: It never answers with an empty board on failure. That is the reason
 * the cache exists: a board that reads as empty invites somebody to start
 * typing a card that already exists, and no error dialog undoes that.
 *
 * - The groups are planned from the SAVED copy's lanes when there is one, so
 *   they go out alongside the config instead of waiting for it. A lane the
 *   config then adds is read right after; one it no longer has is dropped.
 * - A service without `/stats` gets the whole-board read. Its counts can only
 *   come from having every card, and the board stays correct against an API
 *   that has not been deployed yet.
 */
async function board(
  projectId: string,
  query: BoardQuery = DEFAULT_BOARD_QUERY,
): Promise<BoardView> {
  const record = await authorizedRecord();
  const startedAt = Date.now();
  try {
    const saved = await readBoardCache(record, projectId);
    const configRead = fetchBoardConfig(record, projectId);
    const countsRead = countsFor(record, projectId, query);
    // Settled into the read below; a failure here must not go unhandled
    // while the groups are still out.
    configRead.catch(() => undefined);
    countsRead.catch(() => undefined);

    const read = (specs: GroupSpec[]) =>
      Promise.all(
        specs.map(async (spec) => ({
          spec,
          page: await fetchGroup(record, projectId, spec),
        })),
      );
    const planned = saved
      ? groupSpecs(query, saved.columns, saved.categories)
      : groupSpecs(
          query,
          (await configRead).columns,
          (await configRead).categories,
        );
    const firstPages = read(planned);
    firstPages.catch(() => undefined);

    const [config, counts] = await Promise.all([configRead, countsRead]);
    let cards: BoardCard[];
    let groups: BoardView["groups"];
    let head: number | null = null;
    if (counts) {
      const wanted = groupSpecs(query, config.columns, config.categories);
      const have = new Set(planned.map((spec) => spec.key));
      const pages = [
        ...(await firstPages),
        ...(await read(wanted.filter((spec) => !have.has(spec.key)))),
      ].filter(({ spec }) => wanted.some((entry) => entry.key === spec.key));
      const byId = new Map<string, BoardCard>();
      for (const { page } of pages)
        for (const card of page.cards) byId.set(card.id, card);
      cards = [...byId.values()];
      const heads = pages.flatMap(({ page }) =>
        page.head === null ? [] : [page.head],
      );
      head =
        heads.length === pages.length && heads.length
          ? Math.min(...heads)
          : null;
      groups = Object.fromEntries(
        pages.map(({ spec, page }) => [
          spec.key,
          { cursor: page.cursor, limit: spec.limit },
        ]),
      );
    } else {
      cards = await fetchCards(record, projectId);
      groups = undefined;
    }
    await assertSameSession(record);
    const view: BoardView = {
      projectId,
      columns: config.columns,
      categories: config.categories,
      labels: config.labels,
      members: config.members,
      cards,
      migrated: Boolean(config.migratedAt),
      fetchedAt: new Date().toISOString(),
      stale: false,
      stats: counts?.stats ?? null,
      total: counts?.total ?? null,
      query: boardQueryKey(query),
      groups,
      head,
    };
    await writeBoardCache(record, projectId, view);
    return view;
  } catch (error) {
    // Logged even though the caller is answered normally. Serving the cache
    // is the right answer and a SILENT one: "Offline — showing a saved board"
    // reads the same for a dropped connection, an HTTP 500, a 15s timeout and
    // a changed session, and this catch is the last place that still knows
    // which of them it was. The elapsed time is here for the same reason: a
    // failure at ~15000ms is the request timing out, not the network being
    // off.
    //
    // One line, no stack: this is a WARNED-ABOUT, expected fallback — the
    // message itself is the information, and a stack of normal code is to
    // find a bug, which nobody here believes happened.
    console.warn(
      `[board] ${projectId.slice(0, 8)} fell back to the cache after ${
        Date.now() - startedAt
      }ms: ${error instanceof Error ? error.message : String(error)}`,
    );
    const cached = await readBoardCache(record, projectId);
    if (cached) return cached;
    throw error;
  }
}

/**
 * A board for `projectId` under `query`: the local board when there is one,
 * else the cloud's.
 *
 * NOTE: The one read behind both the `board` channel and the mobile gateway
 * (BE-42). The account token stays in `board()`: a caller gets the view, never
 * the credential. A caller that takes its query from outside (a phone) builds
 * it itself rather than passing the outside value through.
 */
export async function boardView(
  projectId: string,
  query: BoardQuery = DEFAULT_BOARD_QUERY,
): Promise<BoardView> {
  const local = await localTarget(projectId);
  if (local) return local.view(query);
  return board(projectId, query);
}

/** Pages of one lane a phone read follows on a cloud board, at most. */
const PHONE_LANE_PAGES = 6;

/**
 * What the phone's `board.view` reads: the lanes and the cards of the lane
 * asked for, or the first page of every lane.
 *
 * NOTE: The query is fixed here, never taken from the phone: status grouping,
 * and a `status` filter only when a lane was named. On a cloud board a named
 * lane is followed through its next pages (at most six); with no lane the
 * first page of each lane is what is read, and `complete` says whether a lane
 * has more, which the phone asks for by naming it.
 */
export async function boardForPhone(
  projectId: string,
  lane: string | null,
): Promise<PhoneBoardRead> {
  const filters: BoardQuery["filters"] =
    lane && lane.length <= 40 ? { status: lane } : {};
  const query: BoardQuery = { groupBy: "status", filters };
  const view = await boardView(projectId, query);
  const cards = [...view.cards];
  const groups = view.groups ?? {};
  let complete = Object.values(groups).every((group) => group.cursor === null);
  const first = lane ? groups[lane] : undefined;
  if (lane && first?.cursor) {
    const spec = groupSpecs(query, view.columns, view.categories).find(
      (entry) => entry.key === lane,
    );
    const record = await authorizedRecord();
    let cursor: string | null = first.cursor;
    for (let page = 0; spec && cursor && page < PHONE_LANE_PAGES; page += 1) {
      const next = await fetchGroup(record, projectId, spec, cursor);
      cards.push(...next.cards);
      cursor = next.cursor;
    }
    complete = cursor === null;
  }
  return {
    columns: view.columns,
    cards,
    counts: view.stats?.byColumn ?? null,
    complete,
  };
}

/**
 * One card and its newest checkpoint for the phone, or null when the card is
 * not on that board.
 *
 * NOTE: A cloud read that fails any other way throws: "not there" and "could
 * not ask" are different answers.
 */
export async function boardCardForPhone(
  projectId: string,
  cardId: string,
): Promise<PhoneCardRead | null> {
  const local = await localTarget(projectId);
  if (local) {
    const card = local.lookup(cardId);
    return card ? { card, checkpoint: local.checkpoint(card.id) } : null;
  }
  const record = await authorizedRecord();
  let card: BoardCard;
  try {
    card = await fetchCard(record, projectId, cardId);
  } catch (error) {
    if (error instanceof Error && /HTTP 404\b/.test(error.message)) return null;
    throw error;
  }
  const checkpoint = await fetchCheckpoint(record, projectId, card.id).catch(
    () => null,
  );
  return { card, checkpoint };
}

/**
 * Whether this project has a folder on this machine, and what is in it.
 *
 * A linked folder that has since moved is `missing`, not `none`. Answering
 * "no folder linked" would invite the user to link it again, and tell them
 * nothing about why the one they chose stopped working.
 */
async function folderState(slug: string): Promise<LocalFolderState> {
  const record = await folderRecordFor(slug);
  // The PRIMARY, which is the first. Every surface below this one — the
  // migration reader, "open in file manager" — is about one folder, and the
  // list says which one that is.
  const [path, ...others] = (await readFolders(record))[slug] ?? [];
  if (!path) return { kind: "none" };
  // `readLocalFolder` can describe a folder that is not a project; a folder
  // that is not THERE is the one case it cannot, so it is checked first.
  if (!(await folderExists(path))) return { kind: "missing", path };
  return { kind: "linked", summary: await readLocalFolder(path), others };
}

const NO_FOLDER =
  "No folder is linked to this project on this machine. Choose one first.";

/** The migration plan for whichever folder is linked to this project. */
async function planFor(projectId: string): Promise<{
  plan: Awaited<ReturnType<typeof planMigration>> | null;
  folder: string | null;
}> {
  const record = await authorizedRecord();
  const { projects } = await load();
  // NOTE: Matched on the id OR the slug, because the link is keyed by slug and
  // the caller addresses a board by id. Looking up one from the other here
  // keeps the renderer from having to know both.
  const project = projects.find(
    (entry) => entry.id === projectId || entry.slug === projectId,
  );
  const folder = project
    ? ((await readFolders(record))[project.slug]?.[0] ?? null)
    : null;
  if (!folder) return { plan: null, folder: null };
  return { plan: await planMigration(folder), folder };
}

/**
 * How many cards the board should hold if the last run is what it says.
 *
 * NOTE: Every record the run ACCOUNTED FOR, not just the new ones. A re-run
 * reports a card that is already there as `skipped`, so counting `imported`
 * alone makes the second seal of the same project fail by the number of cards
 * that did land. `conflict` and `failed` are excluded for the mirror reason:
 * those are the records the board does not hold.
 */
function sealableCount(summary: Record<string, number>): number {
  return (
    (summary.imported ?? 0) + (summary.updated ?? 0) + (summary.skipped ?? 0)
  );
}

export function registerProjects(devUrl?: string): void {
  // NOTE: The two reads answer a RESULT, not a rejection: the board being
  // unreachable is a normal state (offline, the laptop reading a local
  // board), and the renderer already turns `message` into what is on
  // screen. Thrown invokes would make Electron print `Error occurred in
  // handler` here for an error a person has already seen in the app.
  const answer = async (snapshot: () => Promise<ProjectSnapshot>) => {
    try {
      return { ok: true, snapshot: await snapshot() } as ProjectAnswer;
    } catch (error) {
      return {
        ok: false,
        message: error instanceof Error ? error.message : String(error),
      } as ProjectAnswer;
    }
  };
  handle(projectChannels.load, devUrl, (args) => {
    if (args.length) throw new Error("This operation takes no arguments");
    return answer(load);
  });
  handle(projectChannels.select, devUrl, (args) => {
    const [id] = requireId(args, 1);
    return answer(() => load(id));
  });
  handle(projectChannels.icon, devUrl, async (args) => {
    const [projectId] = requireId(args.slice(0, 1), 1);
    const key = args[1];
    if (
      args.length !== 2 ||
      !(key === null || (typeof key === "string" && key.length <= 300))
    )
      throw new Error("A valid project is required");
    // A local board has no icon: the service is what reads one.
    if (await localTarget(projectId)) return null;
    return projectIcon(await authorizedRecord(), projectId, key);
  });
  handle(
    projectChannels.createProject,
    devUrl,
    async (args): Promise<ProjectSnapshot> => {
      if (
        args.length > 3 ||
        typeof args[0] !== "string" ||
        args[0].length > 200
      )
        throw new Error("A project name is required");
      const name = args[0].trim();
      const destination = parseDestination(args[2]);
      // NOTE: Ids, resolved HERE against folders this app's own chooser
      // handed out. A create call cannot name a path, so it cannot link a
      // folder the user never picked — see `folder-chooser.ts`.
      const ids = parseFolderIdList(args[1]);
      const paths = parseFolderIds(ids, folderFor);
      // FE-121/D5: opening the board a repo already has takes no new name.
      if (!name && destination?.kind !== "repo")
        throw new Error("A project name is required");
      // A local board: in local mode always, and signed in when the user
      // chose Local (FE-121/D1). Created on this machine, linked to its
      // folders, and opened, like the cloud one.
      if (destination?.kind === "local" || (await inLocalMode())) {
        if (destination?.kind === "repo")
          throw new Error("Sign in to link a repo. Or choose Local for now.");
        if (!name) throw new Error("A project name is required");
        // The primary folder's origin, so the board answers list_boards({
        // repo }) from the start and no agent has to ask which board this
        // repo belongs to. Only when no other local board has that repo: a
        // repo is never taken from a board without asking.
        const origin = paths[0]
          ? await readOrigin("primary", paths[0]).catch(() => null)
          : null;
        const created = writeLocal((store) =>
          store.createProject({
            name,
            slug: slugify(name),
            ...(origin?.remote &&
            store.findProjectsByRepo(origin.remote).length === 0
              ? { repo: origin.remote }
              : {}),
          }),
        );
        if (paths.length) await writeFolders(LOCAL_RECORD, created.slug, paths);
        return load(created.id);
      }
      const record = await authorizedRecord();
      if (destination?.kind === "repo")
        return createForRepo(
          record,
          name,
          destination.repo,
          ids.map((id, index) => ({ id, path: paths[index] as string })),
        );
      const created = await createProject(record, {
        slug: slugify(name),
        name,
        // NOTE: The PRIMARY folder, so the account records where this project
        // lives on this machine from the moment it exists. Every other
        // surface reads that back as `project.path`; leaving it unset would
        // make a project created here look, to a second machine, like one
        // nobody has a checkout of.
        ...(paths[0] ? { path: paths[0] } : {}),
      });
      // NOTE: Linked under the slug the SERVICE answered with, not the one
      // this app derived. They are the same today and the folder link is
      // keyed by slug; deriving it twice is how the two would eventually
      // disagree, and a link under a slug nothing looks up is a folder that
      // vanished.
      if (paths.length) await writeFolders(record, created.slug, paths);
      // Created AND opened, in one act. A project that appeared in the list
      // and left the user to click "Open" would be two steps for one
      // intention, and `load` is what writes the selection down — so this
      // also survives a relaunch, which is the whole promise of the picker.
      return load(created.id);
    },
  );
  handle(
    projectChannels.folderOrigins,
    devUrl,
    async (args): Promise<OriginScan> => {
      if (args.length !== 1) throw new Error("Name the folders to read");
      const ids = parseFolderIdList(args[0]);
      const paths = parseFolderIds(ids, folderFor);
      // Authorized as `folderChoose` is. Signed out, the repos are listed
      // but their boards are not looked up: nothing leaves the machine.
      await assertCanUse();
      const record = (await inLocalMode()) ? null : await authorizedRecord();
      return scanOrigins(
        ids.map((id, index) => ({ id, path: paths[index] as string })),
        record,
      );
    },
  );
  handle(
    projectChannels.renameProject,
    devUrl,
    async (args): Promise<ProjectSnapshot> => {
      // Its own check rather than `requireId`: that helper's message names a
      // project and a card, and the second argument here is a human's typing.
      if (
        args.length !== 2 ||
        !args.every(
          (arg) => typeof arg === "string" && arg.trim() && arg.length <= 200,
        )
      )
        throw new Error("A project and a new name are required");
      const [id, name] = args as [string, string];
      if (await localTarget(id)) {
        // NOTE: The NAME only, as on the cloud: the folder link is keyed by
        // slug, and a rename that moved the slug would strand it.
        writeLocal((store) => store.updateProject(id, { name: name.trim() }));
        return load();
      }
      const record = await authorizedRecord();
      await renameProject(record, id, name.trim());
      // NOTE: `load()`, NOT `load(id)`. Passing the id would write it down as
      // the selection, so renaming a project from Settings would quietly open
      // it — and the one being renamed is usually not the one on screen.
      // Nothing local needs rewriting either, unlike the delete below: the
      // service will not change a slug, so the folder link and the saved
      // selection still name this project.
      return load();
    },
  );
  handle(
    projectChannels.setProjectAvatar,
    devUrl,
    async (args): Promise<ProjectSnapshot> => {
      const [id, raw] = args;
      if (
        args.length !== 2 ||
        typeof id !== "string" ||
        !id.trim() ||
        id.length > 200
      )
        throw new Error("A project is required");
      // Checked here too: what the renderer sends is never trusted as is.
      const avatar = raw === null ? null : parseProjectAvatar(raw);
      if (raw !== null && !avatar) throw new Error("That avatar is not one");
      if (await localTarget(id)) {
        writeLocal((store) => store.updateProject(id, { avatar }));
        return load();
      }
      const record = await authorizedRecord();
      await setProjectAvatar(record, id, avatar);
      // `load()`, not `load(id)`, as after a rename: never a selection.
      return load();
    },
  );
  handle(
    projectChannels.reorderProjects,
    devUrl,
    async (args): Promise<ProjectSnapshot> => {
      const [ids] = args;
      if (
        args.length !== 1 ||
        !Array.isArray(ids) ||
        ids.length === 0 ||
        ids.length > 500 ||
        !ids.every((id) => typeof id === "string" && id && id.length <= 64)
      )
        throw new Error("A list of project ids is required");
      // Local boards have no saved order — they follow the account's
      // projects, oldest first — and the service refuses an order naming an
      // id it does not hold, so only the cloud ids are sent.
      if (await inLocalMode()) return load();
      const cloudIds = (ids as string[]).filter((id) => !findLocalProject(id));
      const record = await authorizedRecord();
      if (cloudIds.length) await reorderProjects(record, cloudIds);
      // `load()`, not `load(id)`: a fresh read, in the order the service now
      // answers with, and no change to which project is open.
      return load();
    },
  );
  handle(
    projectChannels.deleteProject,
    devUrl,
    async (args): Promise<ProjectSnapshot> => {
      // NOTE: BOTH keys, and they are not redundant. The service deletes by
      // cloud id — a slug is refused with a 400 — while the folder link on
      // this machine is keyed by slug, and main holds no id→slug map to
      // derive one from without asking the account a second time.
      const [id, slug] = requireId(args, 2);
      const local = await localTarget(id);
      if (local) {
        // A tombstone: its cards stay in the file, unreachable, like the
        // cloud's own delete leaves an audit trail behind.
        writeLocal((store) => store.deleteProject(id));
        await writeFolders(LOCAL_RECORD, local.project.slug, null);
        return load();
      }
      const record = await authorizedRecord();
      await deleteProject(record, id);
      // `load` re-reads the account and drops a saved selection that no longer
      // exists, which is the state deleting the open project leaves.
      const snapshot = await load();
      // NOTE: Checked BEFORE the local link is dropped, and this is not
      // belt-and-braces. A service one release behind still answers the
      // slug-keyed route, whose validator ACCEPTS a uuid — so it removes
      // nothing and replies 200. Trusting that would report a success that
      // never happened and take the folder link with it, leaving a project on
      // the account that this machine can no longer point at anything.
      if (snapshot.projects.some((project) => project.id === id))
        throw new Error(
          "The service did not delete that project. Update it, then try again.",
        );
      // NOTE: The local link goes with it. A folder still linked to a slug the
      // account no longer has is a row that can never be reached again, and
      // the next project to take that slug would inherit somebody else's
      // folder.
      await writeFolders(record, slug, null);
      return snapshot;
    },
  );
  handle(projectChannels.board, devUrl, async (args) => {
    if (args.length < 1 || args.length > 2)
      throw new Error("A valid project is required");
    const [projectId] = requireId(args.slice(0, 1), 1);
    const query = requireQuery(args[1]);
    return boardView(projectId, query);
  });
  handle(projectChannels.search, devUrl, async (args) => {
    // The query is typing, not an id: `..` is a search like any other, so
    // only the project goes through `requireId`.
    if (args.length !== 2) throw new Error("A valid project is required");
    const [projectId] = requireId(args.slice(0, 1), 1);
    const query = args[1];
    if (
      typeof query !== "string" ||
      query.trim().length < 2 ||
      query.length > 100
    )
      throw new Error("A search is 2 to 100 characters");
    const local = await localTarget(projectId);
    if (local) return local.search(query.trim());
    return searchCards(await authorizedRecord(), projectId, query.trim());
  });
  handle(projectChannels.more, devUrl, async (args) => {
    if (args.length !== 4) throw new Error("A valid board group is required");
    const [projectId, group, cursor] = requireId(
      [args[0], args[2], args[3]],
      3,
    );
    const query = requireQuery(args[1]);
    const local = await localTarget(projectId);
    if (local) return local.more();
    const record = await authorizedRecord();
    // NOTE: The group is re-derived from the board's lanes rather than trusted
    // as a URL fragment: a renderer can only ask for a group its query draws.
    const config = await readBoardCache(record, projectId);
    const spec = groupSpecs(
      query,
      config?.columns ?? [],
      config?.categories ?? [],
    ).find((entry) => entry.key === group);
    if (!spec) throw new Error("That group is not on this board");
    return fetchGroup(record, projectId, spec, cursor);
  });
  handle(projectChannels.stats, devUrl, async (args) => {
    if (args.length !== 2) throw new Error("A valid project is required");
    const [projectId] = requireId(args.slice(0, 1), 1);
    const query = requireQuery(args[1]);
    const local = await localTarget(projectId);
    if (local) return local.stats(query);
    return countsFor(await authorizedRecord(), projectId, query);
  });
  handle(projectChannels.presence, devUrl, async (args) => {
    const [projectId] = requireId(args, 1);
    if (await localTarget(projectId)) cloudOnly("Agent presence");
    return fetchPresence(await authorizedRecord(), projectId);
  });
  handle(projectChannels.checkpoint, devUrl, async (args) => {
    const [projectId, cardId] = requireId(args, 2);
    const local = await localTarget(projectId);
    if (local) return local.checkpoint(cardId);
    return fetchCheckpoint(await authorizedRecord(), projectId, cardId);
  });
  handle(projectChannels.staleVerify, devUrl, async (args) => {
    const [projectId, cardId] = requireId(args, 2);
    return staleVerifyFor(projectId, cardId);
  });
  handle(projectChannels.card, devUrl, async (args): Promise<BoardCard> => {
    const [projectId, cardId] = requireId(args, 2);
    const local = await localTarget(projectId);
    if (local) return local.card(cardId);
    return fetchCard(await authorizedRecord(), projectId, cardId);
  });
  handle(
    projectChannels.lookup,
    devUrl,
    async (args): Promise<BoardCard | null> => {
      const [projectId, taskId] = requireId(args, 2);
      const local = await localTarget(projectId);
      if (local) return local.lookup(taskId);
      return lookupCard(await authorizedRecord(), projectId, taskId);
    },
  );
  handle(projectChannels.update, devUrl, async (args): Promise<BoardWrite> => {
    if (
      args.length !== 4 ||
      typeof args[3] !== "number" ||
      !Number.isInteger(args[3])
    )
      throw new Error("A card, an edit and a revision are required");
    const [projectId, cardId] = requireId(args.slice(0, 2), 2);
    // NOTE: Parsed BEFORE the session is resolved. Inline as an argument it
    // would run after `await authorizedRecord()`, so a malformed edit from a
    // signed-out window would be answered "sign in" — advice that cannot
    // fix it, and which hides a caller's bug behind a state the caller will
    // eventually leave.
    const patch = parsePatch(args[2]);
    const local = await localTarget(projectId);
    if (local) return local.update(cardId, patch, args[3]);
    return updateCard(
      await authorizedRecord(),
      projectId,
      cardId,
      patch,
      args[3],
    );
  });
  handle(
    projectChannels.move,
    devUrl,
    async (args): Promise<BoardMoveWrite> => {
      // NOTE: Five arguments always. `columnKey` is null for a reorder inside
      // one lane, `placement` is null for an append and `reason` (BE-23) is
      // null for any move that is not a send-back, and a channel whose
      // argument count varied would make "is this call well-formed?"
      // unanswerable here.
      if (args.length !== 5)
        throw new Error("A card and a destination are required");
      if (!(args[2] === null || typeof args[2] === "string"))
        throw new Error("A card and a destination are required");
      const [projectId, cardId] = requireId(args.slice(0, 2), 2);
      const columnKey = args[2] === null ? null : requireId([args[2]], 1)[0];
      const placement = parsePlacement(args[3]);
      const reason = parseReason(args[4]);
      if (columnKey === null && !placement)
        throw new Error("A move needs a column or a placement");
      const local = await localTarget(projectId);
      // A local board keeps no history, so it has nowhere to put a reason.
      if (local) return local.move(cardId, columnKey, placement);
      return moveCard(
        await authorizedRecord(),
        projectId,
        cardId,
        columnKey,
        placement,
        reason,
      );
    },
  );
  handle(
    projectChannels.changes,
    devUrl,
    async (args): Promise<BoardChanges> => {
      if (
        args.length !== 2 ||
        typeof args[1] !== "number" ||
        !Number.isInteger(args[1]) ||
        args[1] < 0
      )
        throw new Error("A project and a cursor are required");
      const [projectId] = requireId(args.slice(0, 1), 1);
      const local = await localTarget(projectId);
      if (local) return local.changes(args[1]);
      return fetchChanges(await authorizedRecord(), projectId, args[1]);
    },
  );
  handle(projectChannels.toggle, devUrl, async (args): Promise<BoardWrite> => {
    if (
      args.length !== 5 ||
      typeof args[3] !== "boolean" ||
      typeof args[4] !== "number" ||
      !Number.isInteger(args[4])
    )
      throw new Error(
        "A card, a checklist key, a state and a revision are required",
      );
    const [projectId, cardId, key] = requireId(args.slice(0, 3), 3);
    const local = await localTarget(projectId);
    if (local) return local.toggle(cardId, key, args[3], args[4]);
    return toggleChecklistItem(
      await authorizedRecord(),
      projectId,
      cardId,
      key,
      args[3],
      args[4],
    );
  });
  handle(
    projectChannels.setChecklist,
    devUrl,
    async (args): Promise<BoardWrite> => {
      if (
        args.length !== 4 ||
        typeof args[3] !== "number" ||
        !Number.isInteger(args[3])
      )
        throw new Error("A card, a checklist and a revision are required");
      const [projectId, cardId] = requireId(args.slice(0, 2), 2);
      // Shape first, session second: a malformed list is the caller's bug and
      // must not be reported as "sign in".
      const items = parseChecklistDraft(args[2]);
      const local = await localTarget(projectId);
      if (local) return local.setChecklist(cardId, items, args[3]);
      return replaceChecklist(
        await authorizedRecord(),
        projectId,
        cardId,
        items,
        args[3],
      );
    },
  );
  handle(
    projectChannels.activity,
    devUrl,
    async (args): Promise<BoardActivityPage> => {
      // NOTE: Three arguments always, with `null` for "the first page". The
      // sender check reads argument COUNT, so a call that sometimes sends two
      // and sometimes three is one no rule here can state.
      if (
        args.length !== 3 ||
        !(args[2] === null || typeof args[2] === "string")
      )
        throw new Error("A card and a cursor are required");
      const [projectId, cardId] = requireId(args.slice(0, 2), 2);
      // A local board keeps no activity yet: an empty thread, not an error
      // logged on every card opened (the card shows no activity either way).
      if (await localTarget(projectId)) return { events: [], cursor: null };
      return fetchActivity(
        await authorizedRecord(),
        projectId,
        cardId,
        args[2],
      );
    },
  );
  handle(
    projectChannels.comment,
    devUrl,
    async (args): Promise<{ id: string }> => {
      const [projectId, cardId] = requireId(args.slice(0, 2), 2);
      const body = commentBody(args, 3);
      if (await localTarget(projectId)) cloudOnly("Commenting");
      return createComment(await authorizedRecord(), projectId, cardId, body);
    },
  );
  handle(projectChannels.commentEdit, devUrl, async (args): Promise<void> => {
    const [projectId, cardId, commentId] = requireId(args.slice(0, 3), 3);
    const body = commentBody(args, 4);
    if (await localTarget(projectId)) cloudOnly("Commenting");
    return editComment(
      await authorizedRecord(),
      projectId,
      cardId,
      commentId,
      body,
    );
  });
  handle(projectChannels.commentDelete, devUrl, async (args): Promise<void> => {
    const [projectId, cardId, commentId] = requireId(args, 3);
    if (await localTarget(projectId)) cloudOnly("Commenting");
    return deleteComment(
      await authorizedRecord(),
      projectId,
      cardId,
      commentId,
    );
  });
  handle(projectChannels.subscribe, devUrl, async (args): Promise<boolean> => {
    if (args.length !== 3 || typeof args[2] !== "boolean")
      throw new Error("A card and a state are required");
    const [projectId, cardId] = requireId(args.slice(0, 2), 2);
    if (await localTarget(projectId)) cloudOnly("Following a card");
    return setSubscription(
      await authorizedRecord(),
      projectId,
      cardId,
      args[2],
    );
  });
  handle(projectChannels.favorite, devUrl, async (args): Promise<boolean> => {
    if (args.length !== 3 || typeof args[2] !== "boolean")
      throw new Error("A card and a state are required");
    const [projectId, cardId] = requireId(args.slice(0, 2), 2);
    if (await localTarget(projectId)) cloudOnly("Starring a card");
    return setFavorite(await authorizedRecord(), projectId, cardId, args[2]);
  });
  handle(
    projectChannels.attach,
    devUrl,
    async (args): Promise<BoardAttachment> => {
      if (args.length !== 3) throw new Error("A card and a file are required");
      const [projectId, cardId] = requireId(args.slice(0, 2), 2);
      if (await localTarget(projectId)) cloudOnly("Attaching files");
      return attachFile(
        await authorizedRecord(),
        projectId,
        cardId,
        parseAttachmentDraft(args[2]),
      );
    },
  );
  handle(projectChannels.detach, devUrl, async (args): Promise<void> => {
    const [projectId, cardId, attachmentId] = requireId(args, 3);
    if (await localTarget(projectId)) cloudOnly("Attaching files");
    return detachFile(
      await authorizedRecord(),
      projectId,
      cardId,
      attachmentId,
    );
  });
  handle(projectChannels.archive, devUrl, async (args): Promise<void> => {
    const [projectId, cardId] = requireId(args, 2);
    const local = await localTarget(projectId);
    if (local) return local.archive(cardId);
    return archiveCard(await authorizedRecord(), projectId, cardId);
  });
  handle(projectChannels.purge, devUrl, async (args) => {
    const [projectId, slug] = requireId(args, 2);
    const local = await localTarget(projectId);
    if (local) return local.purge(slug);
    return purgeIssues(await authorizedRecord(), projectId, slug);
  });
  handle(projectChannels.create, devUrl, async (args): Promise<BoardWrite> => {
    if (args.length !== 2)
      throw new Error("A project and a title are required");
    // FE-78/D7: the same 200-character, no-dot-segment check as every other
    // handler; this one used to take any non-blank string.
    const [projectId] = requireId(args.slice(0, 1), 1);
    const draft = parseDraft(args[1]);
    const local = await localTarget(projectId);
    if (local) return local.create(draft);
    return createCard(await authorizedRecord(), projectId, draft);
  });
  handle(
    projectChannels.syncToCloud,
    devUrl,
    async (args): Promise<LocalSyncResult> => {
      // One argument from a caller before FE-122, two since: the repo, or
      // null for "the only one, or none".
      if (args.length < 1 || args.length > 2)
        throw new Error("A board to move is required");
      const [localId] = requireId(args.slice(0, 1), 1);
      const repo = args[1] ?? null;
      if (
        repo !== null &&
        !(typeof repo === "string" && repo.length > 0 && repo.length <= 300)
      )
        throw new Error("That repo is not one of this board's.");
      return syncToCloud(localId, repo);
    },
  );
  handle(
    projectChannels.syncRepos,
    devUrl,
    async (args): Promise<LocalSyncRepos> => {
      const [localId] = requireId(args, 1);
      return syncRepos(localId);
    },
  );
  handle(projectChannels.syncCancel, devUrl, async (args) => {
    const [localId] = requireId(args, 1);
    const cancel = cancels.get(localId);
    if (!cancel) return false;
    cancel.abort();
    return true;
  });
  handle(projectChannels.syncStatuses, devUrl, async (args) => {
    if (args.length) throw new Error("This operation takes no arguments");
    return [...statuses.values()];
  });
  // FE-122: never quit holding a board's lock; a crash's lock is resumed or
  // released at the next launch (`onProjectMoved`).
  onQuit("projects", releaseMoveLocks);
  handle(
    projectChannels.exportToLocal,
    devUrl,
    async (args): Promise<CloudExportResult> => {
      const [projectId] = requireId(args, 1);
      return exportToLocal(projectId);
    },
  );
  handle(
    projectChannels.importPreview,
    devUrl,
    async (args): Promise<ImportPreview> => {
      const [projectId] = requireId(args, 1);
      if (await localTarget(projectId)) cloudOnly("Importing a review folder");
      const { plan, folder } = await planFor(projectId);
      return {
        projectId,
        folder,
        cards: plan?.inventory.cards ?? 0,
        byColumn: plan?.inventory.byColumn ?? {},
        checklistItems: plan?.inventory.checklistItems ?? 0,
        withTaskId: plan?.inventory.withTaskId ?? 0,
        duplicateTaskIds: plan?.inventory.duplicateTaskIds ?? [],
        inferredCheckedAt: plan?.inventory.inferredCheckedAt ?? 0,
        groups: plan?.inventory.groups ?? 0,
        dropped: plan?.inventory.dropped ?? 0,
        attachments: plan?.inventory.attachments ?? 0,
        // Null, not 0: the local lifecycle history lives in the board's own
        // database, which this app does not open. Zero would claim there is
        // no history to leave behind.
        auditEventsLeftBehind: null,
        blocked: plan?.blocked ?? (folder ? null : NO_FOLDER),
        problems: plan?.inventory.problems ?? [],
      };
    },
  );
  handle(
    projectChannels.importRun,
    devUrl,
    async (args): Promise<ImportReport> => {
      const [projectId] = requireId(args, 1);
      if (await localTarget(projectId)) cloudOnly("Importing a review folder");
      const record = await authorizedRecord();
      const { plan, folder } = await planFor(projectId);
      if (!plan || !folder)
        return { summary: {}, receipts: [], error: NO_FOLDER };
      if (plan.blocked)
        return { summary: {}, receipts: [], error: plan.blocked };
      if (!plan.records.length)
        return {
          summary: {},
          receipts: [],
          error: "That folder holds no review cards to send.",
        };

      // The lanes and categories go FIRST: a card cannot land in a lane the
      // board does not have yet.
      await putBoardConfig(record, projectId, plan.config);

      const receipts: ImportReport["receipts"] = [];
      const summary: Record<string, number> = {};
      let failure: string | null = null;
      for (let at = 0; at < plan.records.length; at += IMPORT_BATCH) {
        try {
          const batch = await importRecords(
            record,
            projectId,
            plan.records.slice(at, at + IMPORT_BATCH),
          );
          receipts.push(...batch.receipts);
          for (const [key, value] of Object.entries(batch.summary))
            summary[key] = (summary[key] ?? 0) + value;
        } catch (error) {
          // Stop, keep what landed, and SAY so. Nothing is lost by stopping:
          // records already accepted are keyed on their source ref, so the
          // next run skips them rather than duplicating them.
          failure =
            error instanceof Error ? error.message : "The import stopped.";
          break;
        }
      }

      const run = await writeMigrationRun(record, {
        projectId,
        at: new Date().toISOString(),
        summary,
        receipts,
        migratedAt: null,
      });
      return {
        summary: run.summary,
        receipts: run.receipts,
        migratedAt: null,
        error: failure,
      };
    },
  );
  handle(
    projectChannels.importSeal,
    devUrl,
    async (args): Promise<ImportReport> => {
      const [projectId] = requireId(args, 1);
      if (await localTarget(projectId)) cloudOnly("Importing a review folder");
      const record = await authorizedRecord();
      const run = await readMigrationRun(record, projectId);
      if (!run)
        return {
          summary: {},
          receipts: [],
          error: "Send the cards first — there is no result to verify against.",
        };

      const sealed = await sealBoardMigration(
        record,
        projectId,
        sealableCount(run.summary),
        run.digest,
      );
      if (sealed.error)
        return {
          summary: run.summary,
          receipts: run.receipts,
          migratedAt: null,
          error: sealed.error,
        };
      await writeMigrationRun(record, {
        ...run,
        migratedAt: sealed.migratedAt,
      });
      return {
        summary: run.summary,
        receipts: run.receipts,
        migratedAt: sealed.migratedAt,
      };
    },
  );
  handle(
    projectChannels.folderState,
    devUrl,
    async (args): Promise<LocalFolderState> => {
      const [slug] = requireId(args, 1);
      return folderState(slug);
    },
  );
  handle(
    projectChannels.folderChoose,
    devUrl,
    async (args): Promise<PickedFolder[]> => {
      if (args.length) throw new Error("This operation takes no arguments");
      // NOTE: Authorized like everything else here even though it writes
      // nothing: a signed-out window has no business opening a chooser, and a
      // folder picked before sign-in belongs to no account. Local mode may:
      // its folders are filed under the local board.
      await assertCanUse();
      return chooseFolders("Add source folders");
    },
  );
  handle(
    projectChannels.folderDrop,
    devUrl,
    async (args): Promise<PickedFolder[]> => {
      // FE-106: paths the preload read from dropped files. Shape first, and
      // bounded: a drop is a handful of folders, never thousands.
      const [paths] = args;
      if (
        args.length !== 1 ||
        !Array.isArray(paths) ||
        paths.length > 100 ||
        !paths.every((path) => typeof path === "string" && path.length < 4096)
      )
        throw new Error("A list of dropped folders is required");
      // Authorized as `folderChoose` is, for the same reason.
      await assertCanUse();
      return registerDropped(paths);
    },
  );
  handle(
    projectChannels.folderPick,
    devUrl,
    async (args): Promise<LocalFolderState> => {
      const [slug] = requireId(args, 1);
      const record = await folderRecordFor(slug);
      const chosen = await pickFolder(`Choose the folder for ${slug}`);
      // Cancelling is not a failure and must not clear an existing link: the
      // honest answer is whatever was already true.
      if (!chosen) return folderState(slug);
      // Written even when the folder turns out to hold no cards. The user
      // chose it, and the screen has to be able to say "this folder has no
      // .agents" about the folder they are looking at; a link this app
      // refused to remember would read as the picker doing nothing.
      await writeFolders(record, slug, [chosen]);
      return {
        kind: "linked",
        summary: await readLocalFolder(chosen),
        others: [],
      };
    },
  );
  handle(
    projectChannels.folderList,
    devUrl,
    async (args): Promise<PickedFolder[]> => {
      const [slug] = requireId(args, 1);
      const record = await folderRecordFor(slug);
      return ((await readFolders(record))[slug] ?? []).map(registerFolder);
    },
  );
  // NOTE (FE-132): what a lead agent is told its checkout is. Both come from
  // the links main wrote down, so the renderer names a project and nothing
  // else; a path it sent would never be read.
  handle(
    projectChannels.folderRoots,
    devUrl,
    async (args): Promise<ProjectRoots> => {
      const [slug] = requireId(args, 1);
      const [primary, all] = await Promise.all([
        terminalFolder(slug),
        projectFolders(slug),
      ]);
      return { primary, others: all.filter((folder) => folder !== primary) };
    },
  );
  handle(
    projectChannels.folderLink,
    devUrl,
    async (args): Promise<LocalFolderState> => {
      if (args.length !== 2)
        throw new Error("A project and folders are required");
      const [slug] = requireId(args.slice(0, 1), 1);
      // Shape first, session second: a malformed list is the caller's bug and
      // must not be reported as "sign in".
      const paths = parseFolderIds(args[1], folderFor);
      await writeFolders(await folderRecordFor(slug), slug, paths);
      return folderState(slug);
    },
  );
  // FE-109: search this Mac for the clones of projects with no folder, and
  // link the rows the user ticked. The page never sends a path.
  handle(projectChannels.folderRelinkFind, devUrl, async (args) => {
    if (args.length !== 1) throw new Error("This operation takes one argument");
    const [slug] = args;
    if (slug === null) return findFolders(null);
    if (typeof slug !== "string" || !isSlug(slug))
      throw new Error("A project is required");
    return findFolders(slug);
  });
  handle(projectChannels.folderRelinkApply, devUrl, async (args) => {
    const [scan, picks] = args;
    if (
      args.length !== 2 ||
      typeof scan !== "string" ||
      scan.length > 64 ||
      !Array.isArray(picks) ||
      picks.length > 500
    )
      throw new Error("A search and its rows are required");
    const rows = picks.map((pick: unknown) => {
      const row = (pick ?? {}) as { slug?: unknown; folder?: unknown };
      if (
        typeof row.slug !== "string" ||
        !isSlug(row.slug) ||
        typeof row.folder !== "string" ||
        row.folder.length > 64
      )
        throw new Error("A search and its rows are required");
      return { slug: row.slug, folder: row.folder };
    });
    return applyFolders(scan, rows);
  });
  handle(
    projectChannels.folderForget,
    devUrl,
    async (args): Promise<LocalFolderState> => {
      const [slug] = requireId(args, 1);
      await writeFolders(await folderRecordFor(slug), slug, null);
      return { kind: "none" };
    },
  );
  handle(projectChannels.folderReveal, devUrl, async (args): Promise<void> => {
    const [slug] = requireId(args, 1);
    const path = (await readFolders(await folderRecordFor(slug)))[slug]?.[0];
    // NOTE: The path comes from this app's own file, never from the
    // renderer. A channel that opened a path it was handed is a channel
    // that opens anything the user can read.
    if (!path) throw new Error("No folder is linked to this project.");
    await revealFolder(path);
  });

  // The offline MCP server and the Stop hook write the local board from other
  // processes. Polled only while a window is open to show it.
  watchLocalStore(
    (projectIds) => broadcast(projectChannels.localChanged, projectIds),
    { active: () => BrowserWindow.getAllWindows().length > 0 },
  );
}
