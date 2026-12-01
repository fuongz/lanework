// "Sync to cloud": move a local board to the signed-in account (FE-52/D7a).
//
// The upload is the migration path the cloud already has for
// `.agents/reviews/` folders: `PUT /config`, then `POST /import` in batches,
// then `POST /migrated` to seal. Only the records come from the local store.
// Task ids, checklist ticks (with when they were ticked), lanes, streams and
// parent links all go across. Only once the cloud has sealed the board is the
// local copy marked as moved (`synced_at`) and turned read-only.
//
// NOTE: Nothing local changes until the end, and nothing local is ever
// deleted. A failure before the seal leaves every card where it was, still
// writable. The one local write before then is the cloud id of the board
// being filled, so the next run continues into that board instead of creating
// a second one. The cloud keys every record on `(source.kind, source.ref)`,
// the local card's uuid, so a re-run skips what already landed.
//
// FE-122 (FE-121/D8) adds three things around it:
// - A write lock, kept in the store (`move_lock`), so the app, the offline
//   MCP server and the checkpoint hook all refuse writes to the board while
//   its cards go up. Its id is the migration id: a crash leaves it in the
//   file, and the next run with the same id takes it over and resumes.
// - The repo link: a board whose folders are clones of one repo is linked to
//   it once sealed. A repo that already has ANOTHER board stops the move
//   before anything is created (FE-121/D5); nothing is merged.
// - `beforeSeal`: the caller waits there for chat turns that started during
//   the upload, before the cutover. Throwing there stops the move unsealed.
//
// Electron-free: `tests/` and `bun test` drive it against a stub plane.
import { createHash, randomUUID } from "node:crypto";
import type { CardDetail, ChecklistItem, Stream } from "@lanework/contracts";
import type { LocalProject, LocalStore } from "../../local-store";
import type { MachineRecord } from "../auth/store";
import {
  createProject,
  fetchBoardConfig,
  fetchBoardsForRepo,
  importRecords,
  linkRepoToBoard,
  putBoardConfig,
  sealBoardMigration,
} from "./client";
import { IMPORT_BATCH, parseTaskSeq } from "./review-import";

/** The `source.kind` a card moved from this machine's local board carries. */
const LOCAL_SOURCE_KIND = "lanework-local";

export interface SyncRecord {
  title: string;
  body: string;
  type: string;
  columnKey: string;
  categoryKey: string | null;
  priority: string | null;
  tags: string[];
  streams: {
    key: string;
    title: string;
    goal: string;
    role: string;
    owns: string[];
    reads: string[];
    depends_on: string[];
    isolation: string;
  }[];
  parentId?: string;
  metadata: Record<string, unknown>;
  source: { kind: string; ref: string; checksum: string };
  restore: {
    taskId: string | null;
    taskSeq: number | null;
    createdAt: string | null;
    updatedAt: string | null;
    checklist: {
      key: string;
      section: string;
      text: string;
      checked?: boolean;
      checkedAt?: string;
      note?: string;
      group?: string;
      stream?: string;
    }[];
  };
}

/** One card to send, with the local parent it hangs under. */
interface PlannedCard {
  localId: string;
  parentLocalId: string | null;
  record: SyncRecord;
}

interface SyncOutcome {
  localId: string;
  cloudId: string;
  /** The cloud project's slug: the key this machine's folder link moves to. */
  cloudSlug: string;
  /** Cards the cloud board now holds from this one. */
  cards: number;
  /** The repo linked to the cloud board, or null when none was asked for. */
  link: { repo: string; error: string | null } | null;
}

/** The repo a move links the cloud board to: its key and its remote. */
export interface SyncRepo {
  /** `host/owner/name`. */
  key: string;
  /** The remote as git printed it, read in main; what the service gets. */
  remote: string;
}

const checksum = (detail: CardDetail) =>
  createHash("sha1")
    .update(`${detail.id}:${detail.revision}:${detail.updatedAt}`)
    .digest("hex")
    .slice(0, 12);

function checklistOf(items: ChecklistItem[], fallbackAt: string) {
  return items.map((item) => ({
    key: item.key,
    section: item.section,
    text: item.text,
    // NOTE: The import requires `checkedAt` with `checked: true`, and refuses
    // the record otherwise. A tick the store holds without a moment (written
    // before it stamped one) gets the card's last change, the latest moment
    // the store can vouch for.
    ...(item.checked
      ? { checked: true, checkedAt: item.checkedAt ?? fallbackAt }
      : {}),
    ...(item.note ? { note: item.note } : {}),
    ...(item.group ? { group: item.group } : {}),
    ...(item.stream ? { stream: item.stream } : {}),
  }));
}

function streamsOf(streams: Stream[]): SyncRecord["streams"] {
  return [...streams]
    .sort((a, b) => a.position - b.position)
    .map((stream) => ({
      key: stream.key,
      title: stream.title,
      goal: stream.goal,
      role: stream.role,
      owns: stream.owns,
      reads: stream.reads,
      depends_on: stream.dependsOn,
      isolation: stream.isolation,
    }));
}

/**
 * The records a move sends, parents before children, in lane order.
 *
 * - Sent in `(lane, rank)` order without a rank, like the folder migration.
 *   The cloud appends each record to the bottom of its lane, so arriving in
 *   order is the order. A local rank string is not the cloud's fractional
 *   index; sending it would need a second copy of that code that agrees with
 *   the first forever.
 * - A task id travels only with its sequence and a category, as the import
 *   demands. One whose category was cleared after it was minted goes without
 *   it, and the cloud mints a new one when the card is next categorized.
 */
function planSync(store: LocalStore, project: LocalProject): PlannedCard[] {
  const categories = new Map(
    project.config.categories.map((category) => [category.key, category]),
  );
  const columns = new Map(
    project.config.columns.map((column, index) => [
      column.key,
      column.position ?? index,
    ]),
  );
  const cards = store.listWorkItems(project.id);
  const live = new Set(cards.map((card) => card.id));
  const ordered = [...cards].sort(
    (a, b) =>
      (columns.get(a.columnKey) ?? 0) - (columns.get(b.columnKey) ?? 0) ||
      a.rank.localeCompare(b.rank) ||
      a.id.localeCompare(b.id),
  );
  return ordered.flatMap((card): PlannedCard[] => {
    const detail = store.getWorkItem(card.id, { project: project.id });
    if (!detail) return [];
    const category = detail.categoryKey
      ? categories.get(detail.categoryKey)
      : undefined;
    const taskSeq =
      detail.taskId && category
        ? parseTaskSeq(detail.taskId, {
            prefix: category.prefix,
            format:
              (category as { format?: string }).format ?? "{prefix}-{seq}",
          })
        : null;
    const taskId = taskSeq ? detail.taskId : null;
    const at = detail.updatedAt ?? detail.createdAt ?? new Date().toISOString();
    return [
      {
        localId: detail.id,
        // A parent that is not on the board any more is no parent at all.
        parentLocalId:
          detail.parentId && live.has(detail.parentId) ? detail.parentId : null,
        record: {
          title: detail.title,
          body: detail.body ?? "",
          type: detail.type,
          columnKey: detail.columnKey,
          categoryKey: detail.categoryKey,
          priority: detail.priority,
          tags: detail.tags,
          streams: streamsOf(detail.streams ?? []),
          metadata: {
            import: {
              tool: "lanework-desktop",
              from: "local-board",
              // NOTE: Card metadata the cloud keeps, so it keeps the name
              // every card imported before FE-107 carries.
              localWorkspaceId: project.id,
              localId: detail.id,
            },
          },
          source: {
            kind: LOCAL_SOURCE_KIND,
            ref: detail.id,
            checksum: checksum(detail),
          },
          restore: {
            taskId,
            taskSeq,
            createdAt: detail.createdAt,
            updatedAt: detail.updatedAt,
            checklist: checklistOf(detail.checklist, at),
          },
        },
      },
    ];
  });
}

/** Parents first: depth 0 (top level), then their children, and so on. */
function byDepth(cards: PlannedCard[]): PlannedCard[][] {
  const parentOf = new Map(
    cards.map((card) => [card.localId, card.parentLocalId]),
  );
  const depthOf = (id: string): number => {
    let depth = 0;
    for (
      let cursor = parentOf.get(id) ?? null;
      cursor && depth < 100;
      cursor = parentOf.get(cursor) ?? null
    )
      depth += 1;
    return depth;
  };
  const levels: PlannedCard[][] = [];
  for (const card of cards) {
    const depth = depthOf(card.localId);
    const level = levels[depth] ?? [];
    level.push(card);
    levels[depth] = level;
  }
  return levels.filter(Boolean);
}

/** The board config the cloud board is created with: the local one, as is. */
function configOf(project: LocalProject) {
  return {
    columns: project.config.columns.map((column, position) => ({
      ...column,
      position: column.position ?? position,
    })),
    categories: project.config.categories.map((category, position) => ({
      ...category,
      position: (category as { position?: number }).position ?? position,
    })),
    labels: project.config.labels,
    tags: project.config.tags,
  };
}

/**
 * The cloud project the board moves into.
 *
 * The one a stopped run already made, or a new one under the local board's
 * slug (`-2`, `-3`, … when the account already has that slug).
 */
async function cloudTarget(
  store: LocalStore,
  record: MachineRecord,
  project: LocalProject,
  path: string | null,
  moveId: string,
): Promise<{ id: string; slug: string }> {
  if (project.cloudId) return { id: project.cloudId, slug: project.slug };
  for (let attempt = 1; attempt <= 6; attempt += 1) {
    const slug = attempt === 1 ? project.slug : `${project.slug}-${attempt}`;
    try {
      const created = await createProject(record, {
        slug,
        name: project.name,
        ...(path ? { path } : {}),
      });
      // NOTE: Written down at once, before a single card is sent. This one
      // local write before the seal makes a stopped run resumable: the next
      // run continues into this board instead of making a second project with
      // half the cards in each.
      store.updateProject(
        project.id,
        { cloudId: created.id },
        { asMove: moveId },
      );
      return { id: created.id, slug: created.slug };
    } catch (error) {
      if (
        error instanceof Error &&
        /already uses the key/.test(error.message) &&
        attempt < 6
      )
        continue;
      throw error;
    }
  }
  throw new Error("Could not find a free project key on your account.");
}

type Receipt = {
  ref: string;
  status: string;
  itemId?: string;
  taskId?: string | null;
  error?: string;
};

const stopped = (reason: string) =>
  new Error(
    `${reason} Nothing on this machine was changed — run Sync to cloud again to continue where it stopped.`,
  );

/**
 * Refuse a repo that already has a board other than `own` (FE-121/D5).
 *
 * A repo keeps one board. Moving a second one in beside it, or merging the
 * two, would split where every agent on that repo writes its cards; the user
 * decides, on the cloud, which board the repo keeps.
 */
export async function checkRepoFree(
  record: MachineRecord,
  repo: SyncRepo,
  own: string | null,
): Promise<void> {
  let boards: { workspaceId: string; name: string }[];
  try {
    boards = await fetchBoardsForRepo(record, repo.remote);
  } catch (error) {
    throw stopped(error instanceof Error ? error.message : String(error));
  }
  const others = boards
    .filter((board) => board.workspaceId !== own)
    .map((board) => board.name);
  if (others.length)
    throw new Error(
      `${repo.key} already has a board on the cloud: ${others.join(", ")}. Nothing was moved. A repo keeps one board, so this one is not merged into it; open that board instead, or unlink the repo from it first.`,
    );
}

/**
 * Which of the board's repos a move links (FE-122).
 *
 * @param repos The distinct repos the board's folders are clones of.
 * @param chosen The one the person picked, or null.
 * @returns The repo to link, or null when the folders have no origin.
 * @throws When `chosen` is not among them, or several are and none was
 *   picked: guessing would decide where every agent on it writes cards.
 */
export function pickRepo(
  repos: readonly string[],
  chosen: string | null,
): string | null {
  if (chosen) {
    if (!repos.includes(chosen))
      throw new Error(
        `None of this board's folders has ${chosen} as its origin any more. Check the folders, then sync again.`,
      );
    return chosen;
  }
  if (repos.length > 1)
    throw new Error(
      `This board's folders are clones of ${repos.length} repos. Sync it from the sidebar to choose the one its cloud board is linked to.`,
    );
  return repos[0] ?? null;
}

/** Link `repo` to the sealed cloud board; a failure is reported, not thrown. */
async function linkRepo(
  record: MachineRecord,
  cloudId: string,
  repo: SyncRepo,
): Promise<{ repo: string; error: string | null }> {
  try {
    const moved = await linkRepoToBoard(record, cloudId, repo.remote, false);
    return moved.ok
      ? { repo: repo.key, error: null }
      : {
          repo: repo.key,
          error: `the cloud board is linked to ${moved.linked} already`,
        };
  } catch (error) {
    return {
      repo: repo.key,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

export interface SyncOptions {
  /** The folder the cloud project is created with, or null. */
  path?: string | null;
  /** The repo to link the cloud board to; null or absent links none. */
  repo?: SyncRepo | null;
  /**
   * The migration id the write lock is held under. Absent, a new one. Pass
   * the id of a lock a crash left behind to take it over and resume.
   */
  moveId?: string;
  /** Told once the board is locked and its cards start going up. */
  onLocked?: () => void;
  /**
   * Awaited after the last card went up, before the seal and the cutover.
   * Throwing stops the move unsealed, as resumable as any other failure.
   */
  beforeSeal?: () => Promise<void>;
}

/**
 * Move `localId` to the account `record` belongs to.
 *
 * Holds the board's write lock from before the first card is read until the
 * end, on success and on failure.
 *
 * @throws On any failure before the seal, with the local board untouched.
 */
export async function syncLocalProject(
  store: LocalStore,
  record: MachineRecord,
  localId: string,
  options: SyncOptions = {},
): Promise<SyncOutcome> {
  const found = store.getProject(localId);
  if (!found || found.id !== localId)
    throw new Error("That board is not on this machine.");
  if (found.syncedAt && found.cloudId)
    throw new Error("This board was already moved to the cloud.");
  const repo = options.repo ?? null;
  // Before the lock and before any board is made: a repo with another board
  // stops here, with nothing changed (FE-121/D5).
  if (repo) await checkRepoFree(record, repo, found.cloudId);

  const moveId = options.moveId ?? randomUUID();
  store.lockForMove(localId, { id: moveId, repo: repo?.key ?? null });
  try {
    options.onLocked?.();
    return await moveLocked(store, record, localId, moveId, repo, options);
  } finally {
    // NOTE: Released on every way out. A board that moved stays read-only
    // without it (`synced_at`); one that did not is writable again.
    try {
      store.releaseMoveLock(localId, moveId);
    } catch (error) {
      console.warn("Could not release the board's move lock", error);
    }
  }
}

/** The move proper, under the write lock `moveId`. */
async function moveLocked(
  store: LocalStore,
  record: MachineRecord,
  localId: string,
  moveId: string,
  repo: SyncRepo | null,
  options: SyncOptions,
): Promise<SyncOutcome> {
  // Read again under the lock: what it says now is what goes up.
  const project = store.getProject(localId) as LocalProject;
  const target = await cloudTarget(
    store,
    record,
    project,
    options.path ?? null,
    moveId,
  );

  // A run that stopped after the seal, while marking the local copy, has
  // nothing left to send: the cloud owns the board already.
  const sealedBefore = project.cloudId
    ? await fetchBoardConfig(record, target.id)
        .then((config) => config.migratedAt)
        .catch(() => null)
    : null;

  const planned = planSync(store, project);
  const cloudIds = new Map<string, string>();
  let accounted = 0;

  if (!sealedBefore) {
    try {
      await putBoardConfig(record, target.id, configOf(project));
    } catch (error) {
      throw stopped(error instanceof Error ? error.message : String(error));
    }

    const receipts: Receipt[] = [];
    for (const level of byDepth(planned)) {
      for (let at = 0; at < level.length; at += IMPORT_BATCH) {
        const batch = level
          .slice(at, at + IMPORT_BATCH)
          .map(({ record: body, parentLocalId }) => {
            const parentId = parentLocalId
              ? cloudIds.get(parentLocalId)
              : undefined;
            return parentId ? { ...body, parentId } : body;
          });
        let answer: Awaited<ReturnType<typeof importRecords>>;
        try {
          answer = await importRecords(record, target.id, batch);
        } catch (error) {
          throw stopped(error instanceof Error ? error.message : String(error));
        }
        for (const receipt of answer.receipts as Receipt[]) {
          receipts.push(receipt);
          if (receipt.itemId) cloudIds.set(receipt.ref, receipt.itemId);
        }
      }
    }

    // NOTE: A conflict or a failure is a card the cloud board does not hold.
    // Sealing over it would make the local copy, the only one left with that
    // card, read-only. Stop and name them instead.
    const refused = receipts.filter(
      (receipt) => receipt.status === "conflict" || receipt.status === "failed",
    );
    if (refused.length)
      throw stopped(
        `The cloud refused ${refused.length} card(s): ${refused
          .slice(0, 3)
          .map((receipt) => receipt.error ?? receipt.status)
          .join("; ")}.`,
      );
    accounted = receipts.filter((receipt) =>
      ["imported", "updated", "skipped"].includes(receipt.status),
    ).length;

    // Turns that started during the upload may still be running: the
    // caller waits for them here, or stops the move, before the cutover.
    await options.beforeSeal?.();

    const manifest = createHash("sha256")
      .update(JSON.stringify(receipts))
      .digest("hex");
    const sealed = await sealBoardMigration(
      record,
      target.id,
      accounted,
      manifest,
    );
    if (sealed.error)
      throw stopped(`The cloud did not seal the board: ${sealed.error}.`);
  } else {
    accounted = planned.length;
  }

  // Sealed: the repo now points at a complete board. Linked before the local
  // copy goes read-only; a link that fails is said, the cards moved anyway.
  const link = repo ? await linkRepo(record, target.id, repo) : null;

  // ── Sealed: the cloud owns these cards. Mark the local copy as moved. ──────
  for (const card of planned) {
    const cloudId = cloudIds.get(card.localId);
    if (!cloudId) continue;
    try {
      store.updateWorkItem(
        card.localId,
        { cloudId },
        { project: project.id, asMove: moveId },
      );
    } catch {
      // A card's pointer is a convenience; the board's is what matters.
    }
  }
  store.updateProject(
    project.id,
    { cloudId: target.id, syncedAt: new Date().toISOString() },
    { asMove: moveId },
  );

  return {
    localId,
    cloudId: target.id,
    cloudSlug: target.slug,
    cards: accounted,
    link,
  };
}
