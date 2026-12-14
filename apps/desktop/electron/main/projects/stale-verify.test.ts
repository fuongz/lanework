// Run with `bun test apps/desktop/electron/main/projects/stale-verify.test.ts`.
// Written against `node:test`/`node:assert`, like the local store's tests.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, describe, test } from "node:test";
import type { BoardCard, BoardChecklistItem } from "../../../shared/projects";
import { staleVerify } from "./stale-verify";

let repo: string;

/** Run git with an explicit identity and dates, never the global config. */
function git(args: string[], date?: string) {
  execFileSync(
    "git",
    ["-c", "user.name=Test", "-c", "user.email=test@example.com", ...args],
    {
      cwd: repo,
      env: {
        ...process.env,
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_CONFIG_NOSYSTEM: "1",
        ...(date && { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date }),
      },
    },
  );
}

function commit(file: string, date: string, subject: string) {
  const path = join(repo, file);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${subject}\n`);
  git(["add", "--", file]);
  git(["commit", "-m", subject], date);
}

function item(
  key: string,
  checkedAt: string,
  stream: string | null = null,
): BoardChecklistItem {
  return {
    key,
    section: "verify",
    text: key,
    checked: true,
    checkedAt,
    note: null,
    group: null,
    stream,
  } as BoardChecklistItem;
}

function card(
  checklist: BoardChecklistItem[],
  owns: Record<string, string[]>,
): Pick<BoardCard, "id" | "checklist" | "streams"> {
  return {
    id: `card-${Math.random()}`,
    checklist,
    streams: Object.entries(owns).map(([key, own], position) => ({
      key,
      title: key,
      goal: "",
      role: "implement",
      owns: own,
      reads: [],
      dependsOn: [],
      isolation: "shared",
      position,
    })) as BoardCard["streams"],
  };
}

const TICKED = "2026-01-10T00:00:00.000Z";

before(() => {
  repo = mkdtempSync(join(tmpdir(), "lanework-stale-verify-"));
  git(["init", "-q"]);
  // Before the tick: never counts.
  commit("a/old.ts", "2026-01-01T00:00:00Z", "old a");
  commit("b/old.ts", "2026-01-01T00:00:00Z", "old b");
});

after(() => rmSync(repo, { recursive: true, force: true }));

describe("staleVerify", () => {
  test("nothing changed after the tick: nothing is stale", async () => {
    const found = await staleVerify(
      repo,
      card([item("V1", TICKED, "W1")], { W1: ["a/"] }),
      null,
    );
    assert.deepEqual(found, []);
  });

  test("no folder, or no repository: nothing", async () => {
    const plain = mkdtempSync(join(tmpdir(), "lanework-stale-plain-"));
    try {
      const target = card([item("V1", TICKED)], {});
      assert.deepEqual(await staleVerify(null, target, null), []);
      assert.deepEqual(await staleVerify(plain, target, null), []);
    } finally {
      rmSync(plain, { recursive: true, force: true });
    }
  });

  test("a commit after the tick touching an owned path marks the item", async () => {
    commit("a/new.ts", "2026-01-20T00:00:00Z", "touch a");
    const found = await staleVerify(
      repo,
      card([item("V1", TICKED, "W1")], { W1: ["a/"], W2: ["b/"] }),
      null,
    );
    assert.equal(found.length, 1);
    assert.equal(found[0].key, "V1");
    assert.equal(found[0].commits[0].subject, "touch a");
  });

  test("a commit touching another stream's path does not", async () => {
    const found = await staleVerify(
      repo,
      card([item("V2", TICKED, "W2")], { W1: ["a/"], W2: ["b/"] }),
      null,
    );
    assert.deepEqual(found, []);
  });

  test("an untagged item follows the union of every owns", async () => {
    const found = await staleVerify(
      repo,
      card([item("V3", TICKED)], { W1: ["a/"], W2: ["b/"] }),
      null,
    );
    assert.deepEqual(
      found.map((entry) => entry.key),
      ["V3"],
    );
  });

  test("an untagged item also follows the last checkpoint's files", async () => {
    const found = await staleVerify(
      repo,
      card([item("V3", TICKED)], { W2: ["b/"] }),
      { files: ["a/new.ts"] },
    );
    assert.deepEqual(
      found.map((entry) => entry.key),
      ["V3"],
    );
  });

  test("a card with no owns watches the whole repository", async () => {
    const found = await staleVerify(repo, card([item("V4", TICKED)], {}), null);
    assert.deepEqual(
      found.map((entry) => entry.key),
      ["V4"],
    );
  });

  test("a tick after the commit is not stale", async () => {
    const found = await staleVerify(
      repo,
      card([item("V5", "2026-02-01T00:00:00.000Z")], {}),
      null,
    );
    assert.deepEqual(found, []);
  });

  test("an uncommitted file among the owned paths, modified after the tick, marks it", async () => {
    // The file's mtime is now, long after a 2026-02-01 tick.
    writeFileSync(join(repo, "b/wip.ts"), "wip\n");
    const found = await staleVerify(
      repo,
      card([item("V6", "2026-02-01T00:00:00.000Z", "W2")], {
        W1: ["a/"],
        W2: ["b/"],
      }),
      null,
    );
    assert.equal(found.length, 1);
    assert.equal(found[0].uncommitted, 1);
    assert.deepEqual(found[0].commits, []);
  });
});
