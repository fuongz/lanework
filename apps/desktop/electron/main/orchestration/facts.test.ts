// Run with `bun test ./electron/main/orchestration/facts.test.ts`.
//
// FE-191: what counts as a failed fact, and what is only for the lead to see.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  type FactInput,
  judgeFacts,
  onlyPlaceholder,
  saysItCreates,
} from "./facts";
import type { WorkerFile } from "./git";

const LONG = "const value = 1;\n".repeat(100);

const file = (over: Partial<WorkerFile> = {}): WorkerFile => ({
  path: "src/a.ts",
  status: "M",
  present: true,
  before: Buffer.from(LONG),
  now: Buffer.from(LONG),
  added: 1,
  removed: 1,
  ...over,
});

const judge = (over: Partial<FactInput> = {}) => {
  const { check, certain } = judgeFacts({
    title: "Export",
    prompt: "Add an Export button.",
    messages: [],
    scopes: ["src/a.ts"],
    outside: [],
    files: [file()],
    unread: 0,
    jobs: false,
    ...over,
  });
  return {
    certain,
    states: Object.fromEntries(check.facts.map((f) => [f.id, f.state])),
  };
};
const PASSED = { exists: "passed", scope: "passed", intact: "passed" };
const emptied = file({ now: Buffer.from(""), added: 0, removed: 100 });
const halved = file({
  now: Buffer.from("const value = 1;\n".repeat(30)),
  added: 0,
  removed: 70,
});

describe("a worker's facts", () => {
  test("an ordinary change passes", () => {
    assert.deepEqual(judge(), { certain: [], states: PASSED });
  });

  test("a declared file emptied, cut, deleted or left as a TODO fails", () => {
    for (const hurt of [
      emptied,
      halved,
      file({ status: "D", present: false, before: null, now: null }),
      file({ now: Buffer.from("// TODO: write this\n") }),
    ]) {
      const { certain, states } = judge({ files: [hurt] });
      assert.equal(states.intact, "failed");
      assert.equal(certain.length, 1);
    }
  });

  test("a task that asks for a removal or a rewrite is unsure, never failed", () => {
    for (const [prompt, hurt] of [
      ["Delete the old exporter.", emptied],
      ["Refactor the exporter.", halved],
      ["Xoá phần xuất dữ liệu cũ.", emptied],
    ] as const) {
      const { certain, states } = judge({ prompt, files: [hurt] });
      assert.deepEqual([certain, states.intact], [[], "unsure"]);
    }
    assert.deepEqual(
      judge({ messages: ["Remove it after all."], files: [emptied] }).certain,
      [],
    );
  });

  test("a file's own name is not a request to empty it", () => {
    const path = "docs/empty-state.md";
    const of = (prompt: string) =>
      judge({ prompt, scopes: [path], files: [{ ...emptied, path }] }).states
        .intact;
    assert.equal(of(`Add a sentence to ${path}.`), "failed");
    assert.equal(of("Add a sentence to `empty-state.md`."), "failed");
    assert.equal(of(`Empty ${path}.`), "unsure");
  });

  test("a file under a folder scope, or moved elsewhere, is unsure", () => {
    assert.deepEqual(judge({ scopes: ["src"], files: [emptied] }).certain, []);
    const gone = file({ status: "D", present: false, before: null, now: null });
    assert.deepEqual(judge({ scopes: ["src"], files: [gone] }).states, PASSED);
    const moved = file({ path: "src/b.ts", status: "A", added: 100 });
    const { certain, states } = judge({ files: [emptied, moved] });
    assert.deepEqual([certain, states.intact], [[], "unsure"]);
  });

  test("a missing file fails only when the brief plainly creates it", () => {
    const missing = file({ status: null, present: false });
    const of = (prompt: string) => {
      const { certain, states } = judge({ prompt, files: [missing] });
      return [states.exists, certain.length];
    };
    assert.deepEqual(of("Create `src/a.ts` with a button."), ["failed", 1]);
    assert.deepEqual(of("Create src/a.ts if it helps."), ["unsure", 0]);
    assert.deepEqual(of("Add a button."), ["unsure", 0]);
  });

  test("a folder scope with nothing at it is not a missing file", () => {
    const { states } = judge({
      scopes: ["src/feature"],
      files: [file({ path: "src/feature", status: null, present: false })],
    });
    assert.deepEqual(states, PASSED);
  });

  test("files that could not be read are unsure, never passed", () => {
    const { certain, states } = judge({ files: [], failure: "no git" });
    assert.deepEqual(certain, []);
    assert.deepEqual(states, {
      exists: "unsure",
      scope: "passed",
      intact: "unsure",
    });
  });

  test("nothing is certain while a background job still runs", () => {
    const { certain, states } = judge({
      jobs: true,
      files: [emptied],
      outside: ["b.txt"],
    });
    assert.deepEqual(
      [certain, states.scope, states.intact],
      [[], "unsure", "unsure"],
    );
  });
});

describe("reading a brief and a file", () => {
  test("creating a file is said in one plain sentence about that path", () => {
    assert.ok(
      saysItCreates("First, create the new file src/a.ts.", "src/a.ts"),
    );
    assert.ok(!saysItCreates("Do not create src/a.ts.", "src/a.ts"));
    assert.ok(!saysItCreates("Create src/a.tsx.", "src/a.ts"));
  });

  test("a file with code beside its TODO is not a placeholder", () => {
    assert.ok(onlyPlaceholder("# TODO\n"));
    assert.ok(!onlyPlaceholder("// TODO: faster\nexport const a = 1;\n"));
    assert.ok(!onlyPlaceholder("// a note\n"));
  });
});
