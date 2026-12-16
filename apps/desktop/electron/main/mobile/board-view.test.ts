// Run with `bun test ./electron/main/mobile/board-view.test.ts` from apps/desktop.
//
// BE-42 slice 7: the board as the phone reads it. Plain objects in, the
// contract's own shape guards out.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  isBoardView,
  isCardDetailView,
  MOBILE_LIMITS,
} from "@lanework/contracts";
import type {
  BoardCard,
  BoardColumn,
  CardCheckpoint,
} from "../../../shared/projects";
import {
  boardCursorOk,
  boardViewOf,
  cardDetailViewOf,
  type PhoneBoardRead,
} from "./board-view";

const KEY = `sk-ant-${"a1b2c3d4".repeat(4)}`;

const columns: BoardColumn[] = [
  { key: "done", name: "Done", role: "done", icon: "", tone: "", position: 3 },
  {
    key: "todo",
    name: "To do",
    role: "start",
    icon: "",
    tone: "",
    position: 0,
  },
  {
    key: "review",
    name: "Review",
    role: "review",
    icon: "",
    tone: "",
    position: 2,
  },
  { key: "doing", name: "Doing", role: null, icon: "", tone: "", position: 1 },
];

function card(id: string, over: Partial<BoardCard> = {}): BoardCard {
  return {
    id,
    revision: 3,
    taskId: `BE-${id.length}`,
    title: `Card ${id}`,
    body: "",
    columnKey: "todo",
    categoryKey: "backend",
    priority: "high",
    tags: ["secret-tag"],
    rank: id,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-16T09:00:00.000Z",
    type: "issue",
    parentId: null,
    estimate: null,
    dueAt: null,
    checklist: null,
    checklistProgress: { done: 1, total: 4 },
    stale: null,
    changesRequested: null,
    assignees: { users: ["someone"], agents: [] },
    subscribers: null,
    subscribed: null,
    favorite: null,
    commentCount: null,
    attachments: null,
    ...over,
  } as BoardCard;
}

const read = (cards: BoardCard[], over: Partial<PhoneBoardRead> = {}) => ({
  columns,
  cards,
  counts: null,
  complete: true,
  ...over,
});

test("lanes come in board order with their roles and counts", () => {
  const view = boardViewOf(
    "p1",
    read([card("a"), card("b", { columnKey: "doing" })]),
  );
  assert.ok(view && isBoardView(view));
  assert.deepEqual(
    view.lanes.map((lane) => [lane.key, lane.role, lane.count]),
    [
      ["todo", "start", 1],
      ["doing", null, 1],
      ["review", "review", 0],
      ["done", "done", 0],
    ],
  );
  assert.equal(view.project, "p1");
});

test("the service's counts win over what was loaded", () => {
  const view = boardViewOf("p1", read([card("a")], { counts: { todo: 120 } }));
  assert.equal(view?.lanes.find((lane) => lane.key === "todo")?.count, 120);
});

test("a card carries only the contract's fields", () => {
  const view = boardViewOf("p1", read([card("a")]));
  assert.deepEqual(view?.cards[0], {
    id: "a",
    taskId: "BE-1",
    title: "Card a",
    lane: "todo",
    category: "backend",
    priority: "high",
    progress: { done: 1, total: 4 },
    updatedAt: "2026-12-16T09:00:00.000Z",
  });
  const text = JSON.stringify(view);
  assert.equal(text.includes("secret-tag"), false);
  assert.equal(text.includes("someone"), false);
});

test("a title is redacted, one line and capped", () => {
  const view = boardViewOf(
    "p1",
    read([card("a", { title: `fix ${KEY}\nnow ${"x".repeat(400)}` })]),
  );
  const title = view?.cards[0]?.title ?? "";
  assert.doesNotMatch(title, /sk-ant/);
  assert.doesNotMatch(title, /\n/);
  assert.equal(title.length <= 300, true);
  assert.ok(view && isBoardView(view));
});

test("a progress that is out of range is clamped and a bad priority is dropped", () => {
  const view = boardViewOf(
    "p1",
    read([
      card("a", {
        checklistProgress: { done: 9, total: 4 },
        priority: "urgent" as never,
      }),
      card("b", { checklistProgress: null, updatedAt: "not a date" }),
    ]),
  );
  assert.deepEqual(view?.cards[0]?.progress, { done: 4, total: 4 });
  assert.equal(view?.cards[0]?.priority, null);
  assert.deepEqual(view?.cards[1]?.progress, { done: 0, total: 0 });
  assert.equal(view?.cards[1]?.updatedAt, null);
});

test("cards are in lane order, then rank, and a page holds at most 50", () => {
  const cards = [
    ...Array.from({ length: 60 }, (_, at) =>
      card(`t${String(at).padStart(3, "0")}`),
    ),
    card("d1", { columnKey: "doing" }),
  ];
  const first = boardViewOf("p1", read(cards.reverse()));
  assert.ok(first && isBoardView(first));
  assert.equal(first.cards.length, MOBILE_LIMITS.boardCards);
  assert.equal(first.cards[0]?.id, "t000");
  assert.ok(first.nextCursor);
  const second = boardViewOf("p1", read(cards), {
    cursor: first.nextCursor ?? "",
  });
  assert.ok(second && isBoardView(second));
  assert.equal(second.cards.length, 11);
  assert.equal(second.cards[0]?.id, "t050");
  assert.equal(second.cards.at(-1)?.id, "d1");
  assert.equal(second.nextCursor, null);
});

test("a cursor names a place: a card added before it shifts nothing", () => {
  const cards = Array.from({ length: 70 }, (_, at) =>
    card(`t${String(at).padStart(3, "0")}`),
  );
  const first = boardViewOf("p1", read(cards));
  const moved = [card("t000a"), ...cards];
  const second = boardViewOf("p1", read(moved), {
    cursor: first?.nextCursor ?? "",
  });
  assert.equal(second?.cards[0]?.id, "t050");
});

test("a lane filter shows that lane only, and an unknown lane is empty", () => {
  const cards = [card("a"), card("b", { columnKey: "doing" })];
  const doing = boardViewOf("p1", read(cards), { lane: "doing" });
  assert.deepEqual(
    doing?.cards.map((entry) => entry.id),
    ["b"],
  );
  assert.equal(doing?.lanes.length, 4);
  const none = boardViewOf("p1", read(cards), { lane: "nope" });
  assert.ok(none && isBoardView(none));
  assert.deepEqual(none.cards, []);
});

test("a card repeated by two pages is sent once", () => {
  const view = boardViewOf("p1", read([card("a"), card("a")]));
  assert.equal(view?.cards.length, 1);
});

test("a cursor that is not ours reads from the start and is not ok", () => {
  assert.equal(boardCursorOk("garbage"), false);
  assert.equal(
    boardCursorOk(Buffer.from('["a"]').toString("base64url")),
    false,
  );
  const view = boardViewOf("p1", read([card("a")]), { cursor: "garbage" });
  assert.equal(view?.cards.length, 1);
});

test("lanes are capped at 30 and a lane key too long for the wire is dropped", () => {
  const many: BoardColumn[] = Array.from({ length: 40 }, (_, at) => ({
    key: `l${at}`,
    name: `Lane ${at}`,
    role: null,
    icon: "",
    tone: "",
    position: at,
  }));
  many.push({ ...many[0], key: "k".repeat(81), position: 99 } as BoardColumn);
  const view = boardViewOf("p1", { ...read([]), columns: many });
  assert.ok(view && isBoardView(view));
  assert.equal(view.lanes.length, 30);
});

const checkpoint = (over: Partial<CardCheckpoint> = {}): CardCheckpoint => ({
  agent: "claude",
  host: "mac",
  createdAt: "2026-12-16T10:00:00.000Z",
  request: null,
  summary: "Did the work",
  nextStep: "Run the build",
  nextStepFrom: null,
  files: ["/Users/me/secret.ts"],
  git: { branch: "main", head: "abc", wipRef: null },
  ...over,
});

test("a card's page has its checklist and newest checkpoint, and nothing else", () => {
  const detail = cardDetailViewOf({
    card: card("a", {
      body: `body ${KEY}`,
      checklist: [
        {
          key: "k1",
          section: "decisions",
          text: "Pick one",
          checked: true,
          checkedAt: null,
          note: `note ${KEY}`,
          group: null,
          evidence: { command: `curl -H ${KEY}`, ok: true },
        },
        {
          key: "k2",
          section: "verify",
          text: "bun run build",
          checked: false,
          checkedAt: null,
          note: null,
          group: null,
        },
      ],
    }),
    checkpoint: checkpoint(),
  });
  assert.ok(detail && isCardDetailView(detail));
  assert.deepEqual(detail.checklist, [
    { section: "decisions", text: "Pick one", checked: true },
    { section: "verify", text: "bun run build", checked: false },
  ]);
  assert.deepEqual(detail.latestCheckpoint, {
    at: "2026-12-16T10:00:00.000Z",
    text: "Did the work\n\nNext: Run the build",
  });
  const text = JSON.stringify(detail);
  assert.equal(text.includes("sk-ant"), false);
  assert.equal(text.includes("curl"), false);
  assert.equal(text.includes("secret.ts"), false);
  assert.equal(text.includes("secret-tag"), false);
});

test("body, checklist and checkpoint respect their caps", () => {
  const detail = cardDetailViewOf({
    card: card("a", {
      body: "b".repeat(20_000),
      checklist: Array.from({ length: 250 }, (_, at) => ({
        key: `k${at}`,
        section: "verify" as const,
        text: "t".repeat(900),
        checked: false,
        checkedAt: null,
        note: null,
        group: null,
      })),
    }),
    checkpoint: checkpoint({ summary: "s".repeat(5_000), nextStep: null }),
  });
  assert.ok(detail && isCardDetailView(detail));
  assert.equal(detail.body.length, 16 * 1024);
  assert.equal(detail.checklist.length, 200);
  assert.equal(detail.checklist[0]?.text.length, 500);
  assert.equal(detail.latestCheckpoint?.text.length, 2000);
});

test("a card with no checklist read or no checkpoint says so", () => {
  const detail = cardDetailViewOf({ card: card("a"), checkpoint: null });
  assert.ok(detail && isCardDetailView(detail));
  assert.deepEqual(detail.checklist, []);
  assert.equal(detail.latestCheckpoint, null);
  const odd = cardDetailViewOf({
    card: card("a"),
    checkpoint: checkpoint({ createdAt: "garbage" }),
  });
  assert.equal(odd?.latestCheckpoint, null);
});
