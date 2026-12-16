// The board as the phone reads it (BE-42 slice 7): `board.view` and
// `board.card`, read only.
//
// Pure: no Electron, no sockets, no clock. `rpc.ts` calls these; tests run
// them on plain objects.
//
// NOTE: Only what the contract names crosses. A lane is `{key, name, role,
// count}`, a card `{id, taskId, title, lane, category, priority, progress,
// updatedAt}`; a card's page adds its body, its checklist lines (section,
// text, ticked) and the newest checkpoint as one text. Tags, assignees,
// members, revisions, ranks, notes, evidence commands, files, branches and
// the account never leave: the contract has no field for them. Every text goes
// through `redact()` and a cap; the contract carries no `truncated` flag on
// the board, so a cut text simply ends at its cap.
import {
  type BoardView,
  type CardDetailView,
  type CardView,
  CHECKLIST_SECTIONS,
  type ChecklistLineView,
  COLUMN_ROLES,
  isBoardView,
  isCardDetailView,
  type LaneView,
  MOBILE_LIMITS,
  PRIORITIES,
} from "@lanework/contracts";
import type {
  BoardCard,
  BoardColumn,
  CardCheckpoint,
} from "../../../shared/projects";
import { redact } from "../../hook/redact";
import { cut, isoOf, lineOf } from "./wire";

/** What `board.view` reads from the board: lanes in order and the loaded cards. */
export interface PhoneBoardRead {
  columns: BoardColumn[];
  cards: BoardCard[];
  /** Cards per lane key from the service's counts, or null when it sent none. */
  counts: Record<string, number> | null;
  /** Every card of what was asked is in `cards`. */
  complete: boolean;
}

/** What `board.card` reads: the card and its newest checkpoint. */
export interface PhoneCardRead {
  card: BoardCard;
  checkpoint: CardCheckpoint | null;
}

/** Lanes a board page names: the contract's list cap. */
const LANES_MAX = 30;
const KEY_MAX = 80;
const BODY_MAX = 16 * 1024;
const LINE_MAX = 500;
const CHECKLIST_MAX = 200;
const CHECKPOINT_MAX = 2000;

const dedupeIds = (cards: readonly BoardCard[]): BoardCard[] => {
  const seen = new Set<string>();
  return cards.filter((card) => {
    if (seen.has(card.id)) return false;
    seen.add(card.id);
    return true;
  });
};

/** A lane's key as the wire has it: kept whole or not at all (a cut key matches nothing). */
const keyOf = (key: unknown): string | null =>
  typeof key === "string" && key.length > 0 && key.length <= KEY_MAX
    ? key
    : null;

/** The lanes of the board, in board order, with their roles and counts. */
export function lanesOf(
  columns: readonly BoardColumn[],
  cards: readonly BoardCard[],
  counts: Record<string, number> | null,
): LaneView[] {
  const loaded = new Map<string, number>();
  for (const card of cards)
    loaded.set(card.columnKey, (loaded.get(card.columnKey) ?? 0) + 1);
  const lanes: LaneView[] = [];
  for (const column of [...columns].sort((a, b) => a.position - b.position)) {
    const key = keyOf(column.key);
    if (!key || lanes.length >= LANES_MAX) continue;
    const count = counts?.[key] ?? loaded.get(key) ?? 0;
    lanes.push({
      key,
      name: lineOf(column.name, KEY_MAX) || key,
      role: (COLUMN_ROLES as readonly string[]).includes(column.role ?? "")
        ? column.role
        : null,
      count: Number.isInteger(count) && count >= 0 ? count : 0,
    });
  }
  return lanes;
}

/** A card in a list, or null when it has no id or no lane the wire can name. */
export function cardViewOf(card: BoardCard): CardView | null {
  const lane = keyOf(card.columnKey);
  const id = cut(card.id ?? "", 200).text;
  if (!lane || id.length === 0) return null;
  const progress = card.checklistProgress;
  const total = Math.max(0, Math.trunc(progress?.total ?? 0));
  const done = Math.min(total, Math.max(0, Math.trunc(progress?.done ?? 0)));
  return {
    id,
    taskId: card.taskId ? lineOf(card.taskId, 40) || null : null,
    title: lineOf(card.title, 300),
    lane,
    category: card.categoryKey ? lineOf(card.categoryKey, 80) || null : null,
    priority: (PRIORITIES as readonly string[]).includes(card.priority ?? "")
      ? card.priority
      : null,
    progress: { done, total },
    updatedAt: isoOf(card.updatedAt),
  };
}

/** A cursor: the place after the last card sent, in (lane, rank, id) order. */
function cursorOf(card: BoardCard): string | null {
  const text = Buffer.from(
    JSON.stringify([card.columnKey, card.rank, card.id]),
  ).toString("base64url");
  return text.length <= 200 ? text : null;
}

function cursorAt(
  cursor: string,
): { lane: string; rank: string; id: string } | null {
  try {
    const value: unknown = JSON.parse(
      Buffer.from(cursor, "base64url").toString("utf8"),
    );
    if (
      Array.isArray(value) &&
      value.length === 3 &&
      value.every((part) => typeof part === "string")
    )
      return { lane: value[0], rank: value[1], id: value[2] };
  } catch {
    // Not ours.
  }
  return null;
}

/** Whether `cursor` is one `boardViewOf` made. */
export const boardCursorOk = (cursor: string): boolean =>
  cursorAt(cursor) !== null;

/**
 * A board page: the lanes, and at most `boardCards` cards after `cursor`, in
 * lane order and then board rank.
 *
 * NOTE: A cursor names a place, not a count, so a card moved or added between
 * two pages shifts nothing. One that is not ours reads from the start.
 * `lane`, when given, shows that lane only; an unknown one is an empty page.
 * `nextCursor` is set only when this read holds more cards after the page, and
 * a lane with more on the Mac than was read shows it in its `count` (the phone
 * names the lane to read further).
 */
export function boardViewOf(
  project: string,
  read: PhoneBoardRead,
  query: { lane?: string; cursor?: string } = {},
): BoardView | null {
  const lanes = lanesOf(read.columns, read.cards, read.counts);
  const order = new Map(lanes.map((lane, at) => [lane.key, at]));
  const place = query.cursor ? cursorAt(query.cursor) : null;
  const sorted = dedupeIds(read.cards)
    .filter(
      (card) =>
        order.has(card.columnKey) &&
        (!query.lane || card.columnKey === query.lane),
    )
    .sort(
      (a, b) =>
        (order.get(a.columnKey) ?? 0) - (order.get(b.columnKey) ?? 0) ||
        (a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : 0) ||
        (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    );
  const after = place
    ? sorted.filter((card) => {
        const lane = order.get(card.columnKey) ?? 0;
        const at = order.get(place.lane) ?? -1;
        if (lane !== at) return lane > at;
        if (card.rank !== place.rank) return card.rank > place.rank;
        return card.id > place.id;
      })
    : sorted;
  const page: CardView[] = [];
  let last: BoardCard | null = null;
  let taken = 0;
  for (const card of after) {
    if (taken >= MOBILE_LIMITS.boardCards) break;
    taken += 1;
    last = card;
    const view = cardViewOf(card);
    if (view) page.push(view);
  }
  const view: BoardView = {
    project,
    lanes,
    cards: page,
    nextCursor: last && taken < after.length ? cursorOf(last) : null,
  };
  return isBoardView(view) ? view : null;
}

/** The checklist lines the wire carries: no note, no evidence, no tick author. */
export function checklistOf(card: BoardCard): ChecklistLineView[] {
  return (card.checklist ?? []).slice(0, CHECKLIST_MAX).flatMap((item) =>
    (CHECKLIST_SECTIONS as readonly string[]).includes(item.section)
      ? [
          {
            section: item.section,
            text: lineOf(item.text, LINE_MAX),
            checked: item.checked === true,
          },
        ]
      : [],
  );
}

/** The newest checkpoint as one text: its summary, then the next step. */
export function checkpointOf(
  checkpoint: CardCheckpoint | null,
): CardDetailView["latestCheckpoint"] {
  const at = checkpoint ? isoOf(checkpoint.createdAt) : null;
  if (!checkpoint || !at) return null;
  const parts = [checkpoint.summary];
  if (checkpoint.nextStep) parts.push(`Next: ${checkpoint.nextStep}`);
  return {
    at,
    text: cut(redact(parts.join("\n\n")).trim(), CHECKPOINT_MAX).text,
  };
}

/** A card's page, or null when it does not fit the contract. */
export function cardDetailViewOf(read: PhoneCardRead): CardDetailView | null {
  const base = cardViewOf(read.card);
  if (!base) return null;
  const view: CardDetailView = {
    ...base,
    body: cut(redact(read.card.body ?? ""), BODY_MAX).text,
    checklist: checklistOf(read.card),
    latestCheckpoint: checkpointOf(read.checkpoint),
  };
  return isCardDetailView(view) ? view : null;
}
