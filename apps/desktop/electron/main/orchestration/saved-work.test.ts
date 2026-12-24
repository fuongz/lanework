// Run with `bun test ./electron/main/orchestration/saved-work.test.ts`.
//
// BE-60: what a worker made is merged or kept before its worktree goes, its
// git-ignored files included. Real git in temp repos.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, test } from "node:test";
import {
  createWorktree,
  ignoredInScope,
  mergeIgnored,
  moveWorktree,
  notInCheckout,
  removeWorktree,
  runLeftovers,
  saveBranch,
  savedRef,
  saveWork,
  type WorkerCheckout,
  workerChanges,
} from "./git";

const roots: string[] = [];
after(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

const git = (cwd: string, ...args: string[]) =>
  execFileSync(
    "git",
    [
      "-c",
      "user.name=T",
      "-c",
      "user.email=t@example.com",
      "-c",
      "commit.gpgsign=false",
      ...args,
    ],
    { cwd, stdio: "pipe" },
  ).toString();

function put(root: string, path: string, text: string): void {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
}

const read = (root: string, path: string) =>
  readFileSync(join(root, path), "utf8");

const BRANCH = "lanework/r1/t1";

async function worker(): Promise<{ root: string; tree: WorkerCheckout }> {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "lanework-saved-")));
  roots.push(base);
  const root = join(base, "repo");
  mkdirSync(root);
  git(root, "init", "-q", "-b", "main");
  put(root, ".gitignore", ".agents/\nnode_modules/\ndist/\n");
  put(root, "a.txt", "a\n");
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "init");
  const tree = await createWorktree(root, join(base, "trees", "t1"), BRANCH);
  return { root, tree };
}

describe("git-ignored files of a worker", () => {
  test("lists those in scope, never installs or build output", async () => {
    const { tree } = await worker();
    put(tree.path, ".agents/research/sub/r.md", "r");
    put(tree.path, ".agents/scratch/z", "z");
    put(tree.path, "src/node_modules/m/i.js", "m");
    put(tree.path, "src/dist/o.js", "o");
    const of = async (...scopes: string[]) =>
      (await ignoredInScope(tree, scopes)).files;
    assert.deepEqual(await of(".agents/research", "src"), [
      ".agents/research/sub/r.md",
    ]);
    assert.deepEqual(await of("."), [
      ".agents/research/sub/r.md",
      ".agents/scratch/z",
    ]);
    assert.deepEqual(await of(), []);
  });

  test("merges a new one, and never writes over the user's", async () => {
    const { root, tree } = await worker();
    put(root, ".agents/r.md", "user");
    put(tree.path, ".agents/r.md", "worker");
    put(tree.path, ".agents/new.md", "new");
    const { files } = await ignoredInScope(tree, [".agents"]);
    assert.deepEqual(await mergeIgnored(root, tree, tree.baseline, files), {
      applied: [".agents/new.md"],
      aside: [".agents/r.md"],
    });
    assert.equal(read(root, ".agents/r.md"), "user");
  });

  test("a move onto new files carries them", async () => {
    const { root, tree } = await worker();
    put(tree.path, "a.txt", "worker\n");
    put(tree.path, ".agents/r.md", "r");
    put(root, "b.txt", "b\n");
    const moved = await moveWorktree(root, tree, BRANCH, tree.baseline, ["."]);
    assert.equal(read(moved.path, ".agents/r.md"), "r");
    assert.equal(read(moved.path, "a.txt"), "worker\n");
  });
});

describe("work saved before a worktree goes", () => {
  test("edits and ignored files can be read from the ref", async () => {
    const { root, tree } = await worker();
    put(tree.path, "a.txt", "edited\n");
    put(tree.path, ".agents/r.md", "r");
    put(tree.path, "node_modules/m/i.js", "m");
    const { files } = await ignoredInScope(tree, ["."]);
    const ref = await saveWork(root, tree, BRANCH, tree.baseline, files);
    assert.equal(ref, savedRef(BRANCH));
    await removeWorktree(root, tree.path, BRANCH);
    assert.ok(!existsSync(tree.path));
    assert.equal(git(root, "show", `${ref}:a.txt`), "edited\n");
    assert.equal(git(root, "show", `${ref}:.agents/r.md`), "r");
    assert.throws(() => git(root, "show", `${ref}:node_modules/m/i.js`));
    const left = await runLeftovers(root, "r1", dirname(tree.path));
    assert.ok(left.refs.includes(ref));
    assert.ok((left.savedAt?.[ref] ?? 0) > 0);
  });

  test("a second save never replaces the first", async () => {
    const { root, tree } = await worker();
    put(tree.path, "a.txt", "one\n");
    const first = await saveWork(root, tree, BRANCH, tree.baseline, []);
    put(tree.path, "a.txt", "two\n");
    const second = await saveWork(root, tree, BRANCH, tree.baseline, []);
    assert.equal(git(root, "show", `${first}:a.txt`), "one\n");
    assert.equal(git(root, "show", `${second}:a.txt`), "two\n");
  });

  test("what the checkout already holds is not unmerged", async () => {
    const { root, tree } = await worker();
    put(tree.path, "a.txt", "same\n");
    put(tree.path, "c.txt", "c\n");
    put(root, "a.txt", "same\n");
    const changes = await workerChanges(tree, tree.baseline);
    assert.deepEqual(
      (await notInCheckout(root, tree, changes)).map((change) => change.path),
      ["c.txt"],
    );
  });

  test("a branch at its baseline has nothing to save", async () => {
    const { root, tree } = await worker();
    assert.equal(await saveBranch(root, BRANCH, tree.baseline), null);
  });
});
