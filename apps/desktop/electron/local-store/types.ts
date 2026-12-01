import type {
  BoardCategory,
  BoardColumn,
  BoardLabel,
  ChecklistItemInput,
  IsoDate,
  Placement,
  Priority,
  StreamInput,
  TagPolicy,
  WorkItemType,
} from "@lanework/contracts";
import type { ProjectAvatar } from "../../shared/project-avatar";

/**
 * What a local board is configured with.
 *
 * The cloud's `BoardConfig` minus the cloud-only parts.
 */
export interface LocalBoardConfig {
  columns: BoardColumn[];
  categories: BoardCategory[];
  labels: BoardLabel[];
  tags: TagPolicy;
}

/** A row of `project`, decoded. */
export interface LocalProject {
  id: string;
  slug: string;
  name: string;
  /** Normalized `host/owner/name`, or null. */
  repo: string | null;
  config: LocalBoardConfig;
  /** Last sequence handed out per category key: `{ frontend: 12 }`. */
  taskHeads: Record<string, number>;
  cloudId: string | null;
  syncedAt: IsoDate | null;
  /** The chosen avatar (FE-162), or null for the default mark. */
  avatar: ProjectAvatar | null;
  /** The move to the cloud holding the board's write lock (FE-122), or null. */
  moveLock: MoveLock | null;
  createdAt: IsoDate;
  updatedAt: IsoDate;
  deletedAt: IsoDate | null;
}

/**
 * The write lock a move to the cloud holds on one local board (FE-122,
 * FE-121/D8).
 *
 * Kept in the file, not in memory: the offline MCP server and the checkpoint
 * hook are other processes, and a crash must leave the lock where the next
 * launch finds it.
 */
export interface MoveLock {
  /** The migration id: one per run, so only that run writes past the lock. */
  id: string;
  startedAt: IsoDate;
  /** The repo (`host/owner/name`) the cloud board is linked to, or null. */
  repo: string | null;
}

export interface ProjectCreateInput {
  name: string;
  /** Derived from `name` when absent; made unique with `-2`, `-3`, … */
  slug?: string;
  /** Any git remote spelling; stored normalized. */
  repo?: string | null;
  config?: Partial<LocalBoardConfig>;
}

export interface ProjectUpdateInput {
  name?: string;
  /** null clears it. */
  avatar?: ProjectAvatar | null;
  slug?: string;
  config?: Partial<LocalBoardConfig>;
  cloudId?: string | null;
  syncedAt?: IsoDate | null;
}

/**
 * What a card keeps from the source it is restored from.
 *
 * Used by `review-import` to keep an id a source already handed out
 * (`restore.taskId/taskSeq`). Both or neither, as the cloud demands.
 */
export interface WorkItemRestore {
  taskId?: string | null;
  taskSeq?: number | null;
  createdAt?: IsoDate | null;
  updatedAt?: IsoDate | null;
  /** Checked items here keep their `checkedAt`. Replaces `checklist`. */
  checklist?: (ChecklistItemInput & { checkedAt?: IsoDate | null })[];
}

export interface WorkItemCreateInput {
  title: string;
  type?: WorkItemType;
  body?: string | null;
  /** Default: the intake lane (`backlog` on the default board). */
  columnKey?: string | null;
  parentId?: string | null;
  priority?: Priority | null;
  categoryKey?: string | null;
  tags?: string[];
  checklist?: ChecklistItemInput[];
  streams?: StreamInput[] | null;
  placement?: Placement | null;
  restore?: WorkItemRestore | null;
}

/**
 * A card edit: the cloud's `CardPatchRequest`, plus a checklist replace.
 *
 * The revision precondition is in {@link WriteOptions}.
 */
export interface WorkItemUpdateInput {
  type?: WorkItemType;
  title?: string;
  body?: string | null;
  priority?: Priority | null;
  /** Changing the category does not re-mint the task id, as on the cloud. */
  categoryKey?: string | null;
  tags?: string[];
  parentId?: string | null;
  streams?: StreamInput[] | null;
  /** The whole checklist, replaced (`PUT /checklist`). */
  checklist?: ChecklistItemInput[];
  cloudId?: string | null;
}

export interface WorkItemListQuery {
  column?: string;
  category?: string | "none";
  /** A card id, or `none` for top-level cards only. */
  parent?: string | "none";
  priority?: Priority | "none";
  tag?: string;
  /** Include tombstoned cards. */
  includeDeleted?: boolean;
}

export interface WriteOptions {
  /** Refuse with `conflict` unless the card is still at this revision. */
  ifRevision?: number;
  /** The id of the move that holds the board's lock: its own writes pass. */
  asMove?: string;
}

export interface CheckpointWriter {
  /** `x-lanework-agent`; default `agent`. */
  agent?: string;
  /** Default `local`. */
  userId?: string;
  machineId?: string | null;
}

/** What every writer hears while a move holds the board's lock (FE-122). */
export const MOVING_MESSAGE =
  "This board is moving to the cloud; try again in a moment.";

/** What every writer hears once the board has moved (FE-52/D7a). */
export const MOVED_MESSAGE =
  "This board moved to the cloud. Open the cloud copy to change it.";

type LocalStoreErrorCode =
  | "not_found"
  | "invalid"
  | "conflict"
  | "closed"
  /** The board is moving or moved to the cloud: no write lands here. */
  | "locked";

export class LocalStoreError extends Error {
  readonly code: LocalStoreErrorCode;
  constructor(code: LocalStoreErrorCode, message: string) {
    super(message);
    this.name = "LocalStoreError";
    this.code = code;
  }
}
