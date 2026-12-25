// The board IPCs, served from the local SQLite store instead of the control
// plane. `index.ts` routes a call here when its project id names a local
// board: in local mode, and signed in too (FE-52/D6a: local boards stay in the
// list beside the cloud ones).
//
// NOTE: Electron-free and network-free. Nothing here may import code that
// calls `fetch`. FE-52/V2 is "local mode sends no request to the control
// plane", and the cheapest way to keep that true is a local path with nowhere
// to send one from. It reuses only `client.ts`'s parsers, so it answers the
// same `BoardCard` shape as the cloud path and the renderer tells the two
// apart only by `Project.origin`.
import { existsSync } from "node:fs";
import type { Card, CardDetail, LatestCheckpoint } from "@lanework/contracts";
import {
  type BoardCard,
  type BoardCardDraft,
  type BoardCardPatch,
  type BoardChanges,
  type BoardChecklistDraft,
  type BoardGroupPage,
  type BoardPlacement,
  type BoardQuery,
  type BoardStats,
  type BoardView,
  type BoardWrite,
  boardQueryKey,
  type CardCheckpoint,
  DEFAULT_BOARD_QUERY,
  matchesSearch,
  normalizeTag,
  type Project,
} from "../../../shared/projects";
import {
  type LocalProject,
  type LocalStore,
  LocalStoreError,
  localStorePath,
  openLocalStore,
  MOVED_MESSAGE as STORE_MOVED_MESSAGE,
  type WorkItemListQuery,
} from "../../local-store";
import { reportDatabaseError } from "../database-error";
import { groupSpecs, parseBoardConfig, parseCard } from "./client";

// ── The store ────────────────────────────────────────────────────────────────

let opened: LocalStore | null = null;

/**
 * The one connection this process holds, opened on first use.
 *
 * NOTE: `create: false` (every read) does not create the file. A signed-in
 * user who never chose local mode must not grow a `data.sqlite` because the
 * app checked whether some board id was local, so "no file" answers "no local
 * boards" without opening anything.
 */
export function localStore(
  options: { create?: boolean } = {},
): LocalStore | null {
  if (opened) return opened;
  if (!options.create && !existsSync(localStorePath())) return null;
  try {
    opened = openLocalStore();
  } catch (error) {
    reportDatabaseError(error);
    throw error;
  }
  return opened;
}

/** Close the connection, on app quit or when a test switches homes. */
export function closeLocalStore(): void {
  opened?.close();
  opened = null;
  seen = null;
}

/** The store, created if need be, for the writes that start a local board. */
function requireLocalStore(): LocalStore {
  const store = localStore({ create: true });
  if (!store) throw new Error("Could not open the board on this machine.");
  return store;
}

// ── Projects ───────────────────────────────────────────────────────────────

/** A local board as the project list carries it. */
export function toProject(
  project: LocalProject,
  path: string | null = null,
): Project {
  return {
    id: project.id,
    slug: project.slug,
    name: project.name,
    path,
    baseBranch: null,
    origin: "local",
    // Moved only once the upload was sealed. A cloud id with no `syncedAt` is
    // a sync that stopped half way: the local board is still the real one.
    movedTo: project.syncedAt ? project.cloudId : null,
    // FE-122: a move this machine is running, or one that stopped part way
    // (a cloud board to continue into, not sealed yet).
    ...(project.moveLock ? { moving: true } : {}),
    ...(!project.syncedAt && project.cloudId ? { moveStopped: true } : {}),
    avatar: project.avatar,
  };
}

export function listLocalProjects(): LocalProject[] {
  return localStore()?.listProjects() ?? [];
}

/**
 * The local board `key` names: by id always, by slug only when asked.
 *
 * NOTE: Board calls address a project by id, and a local id is a UUIDv7 no
 * cloud board shares. A slug can be shared (a board and the cloud copy it
 * moved to usually have the same one), so the slug match is opt-in, for
 * callers that have nothing else: the folder links, keyed by slug.
 */
export function findLocalProject(
  key: string,
  options: { bySlug?: boolean } = {},
): LocalProject | null {
  const store = localStore();
  if (!store) return null;
  const found = store.getProject(key);
  if (!found) return null;
  if (found.id === key) return found;
  return options.bySlug ? found : null;
}

// ── Refusals ─────────────────────────────────────────────────────────────────

/** The refusal for a feature that lives on the control plane (FE-52/D10). */
const CLOUD_ONLY_SUFFIX =
  "is only on cloud boards. Sync this board to the cloud to use it.";

/**
 * Refuse a cloud-only feature on a local board (FE-52/D10).
 *
 * @param what A noun phrase read as one thing: "Commenting", "Agent presence".
 * @throws Always, with the refusal for `what`.
 */
export function cloudOnly(what: string): never {
  throw new Error(`${what} ${CLOUD_ONLY_SUFFIX}`);
}

/** The store says it too, to the MCP server and the hook (FE-122). */
export const MOVED_MESSAGE = STORE_MOVED_MESSAGE;

// ── Change watch ─────────────────────────────────────────────────────────────

/** The `dataVersion` the renderer is known to have seen. */
let seen: number | null = null;

/**
 * Run `write`, and move the watch past it when it was the only write since
 * the last look.
 *
 * The window that made the write already has the answer; a refresh event for
 * its own edit would make it read the board twice.
 */
function noting<T>(store: LocalStore, write: () => T): T {
  const before = store.dataVersion();
  const result = write();
  const after = store.dataVersion();
  if (seen === before && after === before + 1) seen = after;
  return result;
}

/** Live local boards with a card changed after `since`. */
function changedProjects(store: LocalStore, since: number): string[] {
  const ids: string[] = [];
  for (const project of store.listProjects())
    if (store.listChanges(project.id, since).items.length) ids.push(project.id);
  return ids;
}

/**
 * Poll the store's `dataVersion` and call `onChange` when it moves.
 *
 * The offline MCP server and the Stop hook write the same file from other
 * processes, and SQLite tells no one.
 *
 * NOTE: The ids are the boards with a card that changed. A write that touched
 * no card (a board created, renamed or deleted) reports `[]`, which the
 * renderer reads as "re-read every local thing".
 *
 * @returns A function that stops the watch.
 */
export function watchLocalStore(
  onChange: (projectIds: string[]) => void,
  options: { intervalMs?: number; active?: () => boolean } = {},
): () => void {
  const timer = setInterval(() => {
    if (options.active && !options.active()) return;
    try {
      const store = localStore();
      if (!store) return;
      const version = store.dataVersion();
      if (seen === null) {
        seen = version;
        return;
      }
      if (version === seen) return;
      const since = seen;
      seen = version;
      onChange(changedProjects(store, since));
    } catch {
      // A busy or vanished file is a missed tick; the next one looks again.
    }
  }, options.intervalMs ?? 750);
  timer.unref?.();
  return () => clearInterval(timer);
}

// ── One board ────────────────────────────────────────────────────────────────

function droppedTags(requested: string[] | undefined, kept: string[]) {
  if (!requested?.length) return [];
  const landed = new Set(kept.map(normalizeTag));
  const seenTags = new Set<string>();
  return requested.filter((tag) => {
    const key = normalizeTag(tag);
    if (!key || landed.has(key) || seenTags.has(key)) return false;
    seenTags.add(key);
    return true;
  });
}

const cardOf = (card: Card | CardDetail): BoardCard => {
  const parsed = parseCard(card);
  if (!parsed) throw new Error("The local board holds a card it cannot read.");
  return parsed;
};

const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

function toCheckpoint(latest: LatestCheckpoint | null): CardCheckpoint | null {
  if (!latest?.summary) return null;
  return {
    agent: latest.agent,
    host: latest.host ?? null,
    createdAt: latest.createdAt,
    request: latest.request ?? null,
    summary: latest.summary,
    nextStep: latest.nextStep ?? null,
    nextStepFrom: latest.nextStepFrom
      ? {
          agent: latest.nextStepFrom.agent,
          createdAt: latest.nextStepFrom.createdAt,
        }
      : null,
    files: latest.files ?? [],
    git: latest.git
      ? {
          branch: latest.git.branch ?? null,
          head: latest.git.head ?? null,
          wipRef: latest.git.wipRef ?? null,
        }
      : null,
  };
}

/** `BoardQuery.filters` as the store's list query states them. */
function listQuery(query: BoardQuery): WorkItemListQuery {
  const { status, category, priority, tag } = query.filters;
  return {
    ...(status ? { column: status } : {}),
    ...(category ? { category } : {}),
    ...(priority
      ? { priority: priority as WorkItemListQuery["priority"] }
      : {}),
    ...(tag ? { tag } : {}),
  };
}

function countBy(cards: BoardCard[], key: (card: BoardCard) => string | null) {
  const out: Record<string, number> = {};
  for (const card of cards) {
    const value = key(card) ?? "none";
    out[value] = (out[value] ?? 0) + 1;
  }
  return out;
}

/**
 * One local board, bound to the project row it was resolved from.
 *
 * - Every write answers a {@link BoardWrite} as the cloud path does: a stale
 *   revision is a `conflict` carrying the card as it stands, never a thrown
 *   string, so the renderer's conflict dialog works on both.
 * - NOTE: A board that was moved (FE-52/D7a) refuses every write. Its cards
 *   are on the cloud; an edit here would be one the cloud never sees.
 */
export class LocalBoard {
  constructor(
    readonly store: LocalStore,
    readonly project: LocalProject,
  ) {}

  get moved(): boolean {
    return this.project.syncedAt !== null;
  }

  /**
   * The board's tag cap, applied as the cloud applies it: the first `max`
   * tags land and the rest are reported as dropped.
   *
   * The store refuses a card over the cap, so an agent hears about it. A
   * person typing in the composer gets the cloud's behaviour instead, so both
   * boards read the same.
   */
  #capTags(tags: string[] | undefined): string[] | undefined {
    if (!tags) return tags;
    const max = this.project.config.tags.max;
    const kept: string[] = [];
    for (const tag of tags) {
      const key = normalizeTag(tag);
      if (!key || kept.some((entry) => normalizeTag(entry) === key)) continue;
      kept.push(tag);
    }
    return max > 0 ? kept.slice(0, max) : kept;
  }

  #config() {
    return parseBoardConfig({
      board: this.store.boardConfig(this.project.id),
    });
  }

  #cards(query: BoardQuery): BoardCard[] {
    return this.store
      .listWorkItems(this.project.id, listQuery(query))
      .map(cardOf);
  }

  #stats(query: BoardQuery): { stats: BoardStats; total: number } {
    const cards = this.#cards(query);
    const filtered = Object.values(query.filters).some(Boolean);
    return {
      stats: {
        total: cards.length,
        byColumn: countBy(cards, (card) => card.columnKey),
        byCategory: countBy(cards, (card) => card.categoryKey),
        byPriority: countBy(cards, (card) => card.priority),
      },
      total: filtered
        ? this.store.listWorkItems(this.project.id).length
        : cards.length,
    };
  }

  /**
   * The whole board under `query`, every group complete.
   *
   * Read in one go, as there is no round trip to save, but stated in the
   * group shape (`groups` with null cursors, `stats`). The renderer takes the
   * same path as for a paged cloud board and never asks for "more".
   */
  view(query: BoardQuery = DEFAULT_BOARD_QUERY): BoardView {
    const config = this.#config();
    const cards = this.#cards(query);
    const counts = this.#stats(query);
    const groups = Object.fromEntries(
      groupSpecs(query, config.columns, config.categories).map((spec) => [
        spec.key,
        { cursor: null, limit: spec.limit },
      ]),
    );
    return {
      projectId: this.project.id,
      columns: config.columns,
      categories: config.categories,
      labels: config.labels,
      members: [],
      cards,
      migrated: false,
      fetchedAt: new Date().toISOString(),
      stale: false,
      stats: counts.stats,
      total: counts.total,
      query: boardQueryKey(query),
      groups,
      head: this.store.dataVersion(),
    };
  }

  stats(query: BoardQuery): { stats: BoardStats; total: number } {
    return this.#stats(query);
  }

  /** Every group is complete on a local board; there is never a next page. */
  more(): BoardGroupPage {
    return { cards: [], cursor: null, head: this.store.dataVersion() };
  }

  search(query: string): BoardCard[] {
    return this.store
      .listWorkItems(this.project.id)
      .map(cardOf)
      .filter((card) => matchesSearch(card, query))
      .slice(0, 20);
  }

  card(cardId: string): BoardCard {
    const detail = this.store.getWorkItem(cardId, {
      project: this.project.id,
    });
    if (!detail) throw new Error("That card is no longer on this board.");
    return cardOf(detail);
  }

  lookup(taskId: string): BoardCard | null {
    const detail = this.store.getWorkItem(taskId, {
      project: this.project.id,
    });
    return detail ? cardOf(detail) : null;
  }

  changes(since: number): BoardChanges {
    const { head, items } = this.store.listChanges(this.project.id, since);
    return {
      head,
      nextSince: head,
      hasMore: false,
      cards: items.map(cardOf),
      events: [],
    };
  }

  checkpoint(cardId: string): CardCheckpoint | null {
    try {
      return toCheckpoint(
        this.store.listCheckpoints(cardId, { project: this.project.id }).latest,
      );
    } catch (error) {
      if (error instanceof LocalStoreError && error.code === "not_found")
        return null;
      throw error;
    }
  }

  /**
   * One write, answered as the cloud answers it.
   *
   * A `conflict` from the store means the card moved past the revision the
   * person is looking at. The answer carries the card as it is now, so the
   * dialog can show both sides.
   */
  #write(
    cardId: string | null,
    run: () => CardDetail,
    requestedTags?: string[],
  ): BoardWrite {
    if (this.moved) return { kind: "error", message: MOVED_MESSAGE };
    try {
      const card = cardOf(noting(this.store, run));
      return {
        kind: "ok",
        card,
        droppedTags: droppedTags(requestedTags, card.tags),
      };
    } catch (error) {
      if (error instanceof LocalStoreError) {
        if (error.code === "conflict" && cardId) {
          const current = this.store.getWorkItem(cardId, {
            project: this.project.id,
          });
          if (current)
            return {
              kind: "conflict",
              message: "Someone else changed this card.",
              current: cardOf(current),
            };
        }
        if (error.code === "not_found")
          return {
            kind: "error",
            message: "That card is no longer on this board.",
          };
        return { kind: "error", message: messageOf(error) };
      }
      throw error;
    }
  }

  create(draft: BoardCardDraft): BoardWrite {
    return this.#write(
      null,
      () =>
        this.store.createWorkItem(this.project.id, {
          title: draft.title,
          body: draft.body ?? null,
          categoryKey: draft.categoryKey ?? null,
          columnKey: draft.columnKey ?? null,
          priority: draft.priority ?? null,
          tags: this.#capTags(draft.tags) ?? [],
        }),
      draft.tags,
    );
  }

  update(cardId: string, patch: BoardCardPatch, revision: number): BoardWrite {
    // NOTE: Refused, not dropped. A write that "worked" while ignoring the
    // field somebody changed is the one outcome nobody can see.
    if (patch.assignees)
      return { kind: "error", message: `Assigning ${CLOUD_ONLY_SUFFIX}` };
    if (patch.dueAt !== undefined && patch.dueAt !== null)
      return { kind: "error", message: `A due date ${CLOUD_ONLY_SUFFIX}` };
    if (patch.estimate !== undefined && patch.estimate !== null)
      return { kind: "error", message: `An estimate ${CLOUD_ONLY_SUFFIX}` };
    const type =
      patch.type === "epic" || patch.type === "issue" || patch.type === "task"
        ? patch.type
        : undefined;
    return this.#write(
      cardId,
      () =>
        this.store.updateWorkItem(
          cardId,
          {
            ...(patch.title !== undefined ? { title: patch.title } : {}),
            ...(patch.body !== undefined ? { body: patch.body } : {}),
            ...(patch.priority !== undefined
              ? { priority: patch.priority }
              : {}),
            ...(patch.tags !== undefined
              ? { tags: this.#capTags(patch.tags) }
              : {}),
            ...(patch.categoryKey !== undefined
              ? { categoryKey: patch.categoryKey }
              : {}),
            ...(patch.parentId !== undefined
              ? { parentId: patch.parentId }
              : {}),
            ...(type ? { type } : {}),
          },
          { project: this.project.id, ifRevision: revision },
        ),
      patch.tags,
    );
  }

  move(
    cardId: string,
    columnKey: string | null,
    placement: BoardPlacement | undefined,
  ): BoardWrite {
    return this.#write(cardId, () =>
      this.store.setStatus(cardId, columnKey, {
        project: this.project.id,
        placement: placement ?? null,
      }),
    );
  }

  toggle(
    cardId: string,
    key: string,
    checked: boolean,
    revision: number,
  ): BoardWrite {
    return this.#write(cardId, () =>
      this.store.toggleChecklistItem(
        cardId,
        key,
        { checked },
        { project: this.project.id, ifRevision: revision },
      ),
    );
  }

  setChecklist(
    cardId: string,
    items: BoardChecklistDraft[],
    revision: number,
  ): BoardWrite {
    return this.#write(cardId, () =>
      this.store.updateWorkItem(
        cardId,
        { checklist: items },
        { project: this.project.id, ifRevision: revision },
      ),
    );
  }

  /** "Delete": a tombstone, as on the cloud. Already gone is a success. */
  archive(cardId: string): void {
    if (this.moved) throw new Error(MOVED_MESSAGE);
    const live = this.store.getWorkItem(cardId, {
      project: this.project.id,
    });
    if (!live) {
      const gone = this.store.getWorkItem(cardId, {
        project: this.project.id,
        includeDeleted: true,
      });
      if (gone) return;
      throw new Error("That card is no longer on this board.");
    }
    noting(this.store, () =>
      this.store.deleteWorkItem(live.id, { project: this.project.id }),
    );
  }

  /** Every card off the board, confirmed by the board's own slug. */
  purge(slug: string): { deleted: number } {
    if (this.moved) throw new Error(MOVED_MESSAGE);
    if (slug !== this.project.slug)
      throw new Error("Type the project's key exactly to remove its issues.");
    const cards = this.store.listWorkItems(this.project.id);
    for (const card of cards)
      noting(this.store, () =>
        this.store.deleteWorkItem(card.id, { project: this.project.id }),
      );
    return { deleted: cards.length };
  }
}

/** The local board `projectId` names, or null when it is not a local id. */
export function localBoard(projectId: string): LocalBoard | null {
  const project = findLocalProject(projectId);
  const store = localStore();
  return project && store ? new LocalBoard(store, project) : null;
}

/** Project-level writes, with the watch moved past them like card writes. */
export function writeLocal<T>(write: (store: LocalStore) => T): T {
  const store = requireLocalStore();
  return noting(store, () => write(store));
}
