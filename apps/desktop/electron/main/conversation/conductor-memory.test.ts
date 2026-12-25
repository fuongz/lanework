// Run with `bun test ./electron/main/conversation/conductor-memory.test.ts`.
// BE-62: a bad read never wipes notes, and a stale write is refused.
import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import {
  MEMORY_WRITE_NEEDS_VERSION,
  parseSessionInput,
} from "../../../shared/conductor-sessions";
import { UnreadableFileError } from "../json-file";
import {
  ConductorMemoryStore,
  StaleNotesError,
  stampNote,
} from "./conductor-memory";

let dir: string;
let store: ConductorMemoryStore;
let counter = 0;

const fileOf = (id: string) => join(dir, id, "memory.json");

before(async () => {
  dir = await mkdtemp(join(tmpdir(), "lanework-memory-"));
  store = new ConductorMemoryStore({
    fileOf: async (_project, id) => fileOf(id),
  });
});

after(async () => {
  await rm(dir, { recursive: true, force: true });
});

const fresh = () => {
  counter += 1;
  return `lead-${counter}`;
};

describe("a memory file that cannot be read", () => {
  test("V1: broken JSON survives an append; the append is refused", async () => {
    const id = fresh();
    await store.appendNotes("p", id, "first");
    const file = fileOf(id);
    const broken = '{"notes": "precious", "ledger": [';
    await writeFile(file, broken);
    await assert.rejects(
      store.appendNotes("p", id, "second"),
      UnreadableFileError,
    );
    assert.equal(await readFile(file, "utf8"), broken);
    const names = await readdir(join(dir, id));
    assert.deepEqual(
      names.filter((name) => name.includes(".tmp")),
      [],
    );
  });

  test("every other write is refused too, and the file is unchanged", async () => {
    const id = fresh();
    await store.appendNotes("p", id, "kept");
    const file = fileOf(id);
    const broken = "not json at all";
    await writeFile(file, broken);
    await assert.rejects(store.read("p", id), UnreadableFileError);
    await assert.rejects(
      store.writeNotes("p", id, "x", { expectedNotesUpdatedAt: 0 }),
      UnreadableFileError,
    );
    await assert.rejects(
      store.record("p", id, {
        sessionId: "s",
        title: "t",
        agent: "claude",
        model: "m",
        status: "idle",
        summary: "",
      } as never),
      UnreadableFileError,
    );
    assert.equal(await readFile(file, "utf8"), broken);
  });

  test("a JSON value that is not an object is broken too", async () => {
    const id = fresh();
    await store.appendNotes("p", id, "kept");
    await writeFile(fileOf(id), "[]");
    await assert.rejects(store.read("p", id), UnreadableFileError);
  });

  test("a missing file, or a blank one, is an empty memory", async () => {
    const id = fresh();
    assert.equal((await store.read("p", id)).notes, "");
    await store.appendNotes("p", id, "x");
    await writeFile(fileOf(id), "  \n");
    assert.equal((await store.read("p", id)).notesUpdatedAt, 0);
  });

  test("start over copies the broken file aside, then replaces it", async () => {
    const id = fresh();
    await store.appendNotes("p", id, "x");
    const file = fileOf(id);
    await writeFile(file, "{broken");
    await store.writeNotes("p", id, "fresh notes", { startOver: true });
    const copies = (await readdir(join(dir, id))).filter((name) =>
      name.startsWith("memory.json.broken-"),
    );
    assert.equal(copies.length, 1);
    assert.equal(
      await readFile(join(dir, id, copies[0] as string), "utf8"),
      "{broken",
    );
    assert.equal((await store.read("p", id)).notes, "fresh notes");
  });

  test("start over is refused on a file that reads fine", async () => {
    const id = fresh();
    await store.appendNotes("p", id, "x");
    await assert.rejects(
      store.writeNotes("p", id, "y", { startOver: true }),
      /reads fine/,
    );
    assert.match((await store.read("p", id)).notes, /x$/);
  });
});

describe("notesUpdatedAt", () => {
  test("V2: a second writer with an old version is refused, nothing is lost", async () => {
    const id = fresh();
    const first = await store.writeNotes("p", id, "A's notes", {
      expectedNotesUpdatedAt: 0,
    });
    const read = (await store.read("p", id)).notesUpdatedAt;
    assert.equal(read, first.notesUpdatedAt);
    // Writer A and writer B both read `read`; A writes first.
    const a = await store.writeNotes("p", id, "A merged", {
      expectedNotesUpdatedAt: read,
    });
    await assert.rejects(
      store.writeNotes("p", id, "B's version", {
        expectedNotesUpdatedAt: read,
      }),
      (error: unknown) =>
        error instanceof StaleNotesError &&
        error.current === a.notesUpdatedAt &&
        error.message.includes(`now notesUpdatedAt ${a.notesUpdatedAt}`),
    );
    assert.equal((await store.read("p", id)).notes, "A merged");
  });

  test("a ledger write does not change the notes version", async () => {
    const id = fresh();
    const { notesUpdatedAt } = await store.appendNotes("p", id, "note");
    await store.recordRun("p", id, {
      runId: "r",
      title: "t",
      status: "done",
      endedAt: Date.now(),
      tasks: [],
    } as never);
    assert.equal((await store.read("p", id)).notesUpdatedAt, notesUpdatedAt);
  });

  test("two writes in one millisecond still differ", async () => {
    const id = fresh();
    const one = await store.appendNotes("p", id, "one");
    const two = await store.appendNotes("p", id, "two");
    assert.ok(two.notesUpdatedAt > one.notesUpdatedAt);
  });

  test("an old file gets 0 with no notes, else its updatedAt", async () => {
    const id = fresh();
    await store.appendNotes("p", id, "x");
    await writeFile(
      fileOf(id),
      JSON.stringify({ notes: "old", ledger: [], updatedAt: 1234 }),
    );
    assert.equal((await store.read("p", id)).notesUpdatedAt, 1234);
    await writeFile(
      fileOf(id),
      JSON.stringify({ notes: "", ledger: [], updatedAt: 99 }),
    );
    assert.equal((await store.read("p", id)).notesUpdatedAt, 0);
  });

  test("memory.write without notesUpdatedAt is refused by the parser", () => {
    assert.throws(
      () => parseSessionInput("memory.write", { notes: "x" }),
      (error: unknown) =>
        error instanceof Error && error.message === MEMORY_WRITE_NEEDS_VERSION,
    );
    assert.deepEqual(
      parseSessionInput("memory.write", { notes: " x ", notesUpdatedAt: 0 }),
      { action: "memory.write", input: { notes: "x", notesUpdatedAt: 0 } },
    );
  });
});

describe("dated notes", () => {
  test("an appended line carries today's date", async () => {
    const id = fresh();
    await store.appendNotes("p", id, "use bun");
    assert.match(
      (await store.read("p", id)).notes,
      /^\d{4}-\d{2}-\d{2} use bun$/,
    );
  });

  test("a line that starts with a date is not stamped twice", () => {
    assert.equal(stampNote("2026-01-02 already"), "2026-01-02 already");
    assert.equal(stampNote("fact", new Date(2026, 0, 5)), "2026-01-05 fact");
  });

  test("the file is left whole: no temp file stays", async () => {
    const id = fresh();
    await store.appendNotes("p", id, "x");
    const names = await readdir(join(dir, id));
    assert.deepEqual(names, ["memory.json"]);
  });
});
