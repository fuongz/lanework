// Run with `bun test ./electron/main/orchestration/worktree-setup.test.ts`.
//
// BE-63: what a worker's checkout is given before the worker starts, and that
// none of it is ever the worker's change. Real git in temp repos.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, test } from "node:test";
import type { EngineState } from "../../../shared/conversation";
import type {
  ControlCall,
  OrchestrationRun,
  OrchestrationTask,
} from "../../../shared/orchestration";
import {
  checkWorktreeSetup,
  copyEntryError,
  suggestSetupCommand,
  type WorktreeSetup,
} from "../../../shared/worktree-setup";
import {
  CopyExposedError,
  createWorktree,
  ignoredInScope,
  mergeIgnored,
  moveWorktree,
  saveWork,
  type WorkerCheckout,
  workerChanges,
} from "./git";
import { type OrchestrationEngines, Orchestrator } from "./runtime";
import { prepareWorktree, worktreeSetupStore } from "./worktree-setup";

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

const BRANCH = "lanework/r1/t1";

function project() {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "lanework-setup-")));
  roots.push(base);
  const root = join(base, "repo");
  mkdirSync(root);
  git(root, "init", "-q", "-b", "main");
  put(root, ".gitignore", ".env*\nnode_modules/\n");
  put(root, "a.txt", "a\n");
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "init");
  const path = join(base, "trees", "t1");
  const log = `${path}.setup.log`;
  const prepare =
    (setup: Partial<WorktreeSetup>, signal?: AbortSignal) =>
    async (tree: string) => {
      const { copied } = await prepareWorktree({
        root,
        tree,
        setup: { copy: [], command: null, timeoutMinutes: 1, ...setup },
        log,
        signal,
      });
      return copied;
    };
  const make = (setup: Partial<WorktreeSetup>, signal?: AbortSignal) =>
    createWorktree(root, path, BRANCH, null, prepare(setup, signal));
  return { base, root, path, log, prepare, make };
}

describe("a saved setup", () => {
  test("refuses entries that leave the project or name git's folder", () => {
    for (const entry of [
      "",
      "../x",
      "a/../../x",
      "/etc/passwd",
      "C:/x",
      "~/.ssh/id",
      "a\\b",
      "a\0b",
      ".git",
      ".git/config",
      "sub/.GIT/config",
    ])
      assert.notEqual(copyEntryError(entry), null, JSON.stringify(entry));
    for (const entry of [".env", "apps/*/.env.local", "**/.env", "a..b"])
      assert.equal(copyEntryError(entry), null, entry);
  });

  test("is checked whole, its time limit clamped", () => {
    const base = { copy: [".env"], command: " npm ci ", timeoutMinutes: 500 };
    assert.deepEqual(checkWorktreeSetup(base), {
      copy: [".env"],
      command: "npm ci",
      timeoutMinutes: 60,
    });
    assert.equal(checkWorktreeSetup({ ...base, copy: ["../x"] }), null);
    assert.equal(
      checkWorktreeSetup({ ...base, copy: Array(51).fill(".env") }),
      null,
    );
  });

  test("is suggested from the first lockfile that matches", () => {
    const all = [
      "uv.lock",
      "Cargo.lock",
      "package-lock.json",
      "yarn.lock",
      "pnpm-lock.yaml",
      "bun.lock",
    ];
    const expected = [
      "bun install --frozen-lockfile",
      "pnpm install --frozen-lockfile",
      "yarn install --frozen-lockfile",
      "npm ci",
      "cargo fetch",
      "uv sync --frozen",
    ];
    for (const command of expected) {
      assert.equal(suggestSetupCommand(all), command);
      all.pop();
    }
    assert.equal(suggestSetupCommand(["README.md"]), null);
  });
});

describe("files copied into a worker's checkout", () => {
  test("are the owner's only, and never the worker's change", async () => {
    const { root, make } = project();
    put(root, ".env", "KEY=1\n");
    put(root, "apps/web/.env.local", "WEB=1\n");
    const tree = await make({ copy: [".env", "apps/*/.env.local"] });
    assert.equal(readFileSync(join(tree.path, ".env"), "utf8"), "KEY=1\n");
    assert.ok(existsSync(join(tree.path, "apps/web/.env.local")));
    assert.equal(statSync(join(tree.path, ".env")).mode & 0o077, 0);
    assert.deepEqual(await workerChanges(tree, tree.baseline), []);
    assert.deepEqual((await ignoredInScope(tree, ["."])).files, []);
    put(tree.path, ".env", "KEY=2\n");
    assert.deepEqual((await ignoredInScope(tree, ["."])).files, [".env"]);
  });

  test("the lead's own notes stay out, the user's new files come along", async () => {
    const { root, make } = project();
    put(root, ".agents/runs/r1/notes.md", "expect t1 to fail\n");
    put(root, ".agents/plan.md", "plan\n");
    const tree = await make({});
    assert.ok(!existsSync(join(tree.path, ".agents/runs")));
    assert.ok(existsSync(join(tree.path, ".agents/plan.md")));
  });

  test("a symlink that points outside the project is refused", async () => {
    const { base, root, path, make } = project();
    put(base, "secret", "s");
    symlinkSync(join(base, "secret"), join(root, ".env"));
    await assert.rejects(make({ copy: [".env"] }), /outside the project/);
    assert.ok(!existsSync(path));
  });

  test("one the checkout would not ignore is refused", async () => {
    const { root, make } = project();
    put(root, "local/.gitignore", "*\n");
    put(root, "local/key", "k");
    await assert.rejects(make({ copy: ["local/key"] }), /does not ignore/);
  });

  test("are copied again when the work moves", async () => {
    const { root, prepare, make } = project();
    put(root, ".env", "KEY=1\n");
    const setup = { copy: [".env"] };
    const tree = await make(setup);
    put(tree.path, "a.txt", "worker\n");
    put(root, "b.txt", "b\n");
    const moved = await moveWorktree(
      root,
      tree,
      BRANCH,
      tree.baseline,
      ["."],
      prepare(setup),
    );
    assert.equal(readFileSync(join(moved.path, ".env"), "utf8"), "KEY=1\n");
    assert.deepEqual(await workerChanges(moved, moved.baseline), [
      { status: "M", path: "a.txt" },
    ]);
  });
});

describe("the prepared files' own baseline", () => {
  const NONE = { files: [], tooMany: false, copied: [] };
  const IGNORE = ".env*\nlocal.yml\nvendor/\n";

  test("an untouched copy stays out when the user edits theirs", async () => {
    const { root, make } = project();
    put(root, ".gitignore", IGNORE);
    put(root, "local.yml", "a: 1\n");
    const tree = await make({ copy: ["local.yml"] });
    put(root, "local.yml", "a: 2\n");
    assert.deepEqual(await ignoredInScope(tree, ["."]), NONE);
  });

  test("an untouched copy stays out when the user deletes theirs", async () => {
    const { root, make } = project();
    put(root, ".env", "KEY=1\n");
    const tree = await make({ copy: [".env"] });
    rmSync(join(root, ".env"));
    assert.deepEqual(await ignoredInScope(tree, ["."]), NONE);
    // Found again after an app restart, the record still holds.
    assert.deepEqual(await ignoredInScope(await make({}), ["."]), NONE);
  });

  test("what the setup command made is not the worker's until changed", async () => {
    const { root, make } = project();
    put(root, ".gitignore", IGNORE);
    const tree = await make({
      command: "mkdir vendor && echo a > vendor/a && echo b > vendor/b",
    });
    assert.deepEqual(await ignoredInScope(tree, ["."]), NONE);
    put(tree.path, "vendor/a", "worker\n");
    put(tree.path, "vendor/new", "worker\n");
    assert.deepEqual(await ignoredInScope(tree, ["."]), {
      files: ["vendor/a", "vendor/new"],
      tooMany: false,
      copied: [],
    });
  });

  test("more files than the limit do not count when untouched", async () => {
    const { root, make, prepare } = project();
    put(root, ".gitignore", IGNORE);
    const setup = {
      command:
        "mkdir vendor && i=0; while [ $i -lt 2100 ]; do echo $i > vendor/$i; i=$((i+1)); done",
    };
    const tree = await make(setup);
    assert.deepEqual(await ignoredInScope(tree, ["."]), NONE);
    put(tree.path, "vendor/own", "worker\n");
    // A move carries the worker's file and records the new checkout's.
    const moved = await moveWorktree(
      root,
      tree,
      BRANCH,
      tree.baseline,
      ["."],
      prepare(setup),
    );
    assert.deepEqual((await ignoredInScope(moved, ["."])).files, [
      "vendor/own",
    ]);
  });

  test("a changed copy is set aside, not merged, when the user's is gone", async () => {
    const { root, make, prepare } = project();
    put(root, ".env", "KEY=1\n");
    const setup = { copy: [".env"] };
    const tree = await make(setup);
    put(tree.path, ".env", "KEY=worker\n");
    put(tree.path, ".env.new", "NEW=1\n");
    rmSync(join(root, ".env"));
    const ignored = await ignoredInScope(tree, ["."]);
    assert.deepEqual(ignored.copied, [".env"]);
    // Still a copy after a move, though the setup finds nothing to copy now.
    const moved = await moveWorktree(
      root,
      tree,
      BRANCH,
      tree.baseline,
      ["."],
      prepare(setup),
    );
    const after = await ignoredInScope(moved, ["."]);
    assert.deepEqual(after, ignored);
    // `review` names what is set aside under `notMerged`.
    assert.deepEqual(
      await mergeIgnored(
        root,
        moved,
        moved.baseline,
        after.files,
        after.copied,
      ),
      { applied: [".env.new"], aside: [".env"] },
    );
    assert.ok(!existsSync(join(root, ".env")));
  });
});

/** Every path any ref's or HEAD's commits hold, in the repo and its worktrees. */
const pathsInGit = (root: string) =>
  git(root, "rev-list", "--all", "--objects")
    .split("\n")
    .map((line) => line.slice(41));

/** A run with one task on `tree`, driven by a runtime of its own. */
async function runOf(
  base: string,
  root: string,
  tree: WorkerCheckout,
  over: Partial<OrchestrationTask> = {},
) {
  const dataDir = mkdtempSync(join(base, "data-"));
  const task: OrchestrationTask = {
    id: "t1",
    title: "T",
    agent: "claude",
    model: "claude-sonnet-5-6",
    effort: "medium",
    tier: null,
    prompt: "p",
    files: ["."],
    dependsOn: [],
    status: "completed",
    accepted: false,
    adoptedNote: null,
    limited: false,
    resumeAt: null,
    result: "done",
    error: null,
    needsInput: null,
    conversation: null,
    branch: BRANCH,
    createdAt: 1,
    updatedAt: 1,
    ...over,
  };
  put(
    dataDir,
    "runs/r1.json",
    JSON.stringify({
      version: 1,
      run: {
        id: "r1",
        project: "p",
        lead: "lead",
        leadAgent: "claude",
        status: "paused",
        reason: null,
        maxWorkers: 1,
        choices: [],
        jev: false,
        autoResume: false,
        teamLead: null,
        tasks: [task],
        createdAt: 1,
        updatedAt: 1,
      },
      folder: root,
      tasks: {
        t1: {
          worktree: tree.path,
          gitDir: tree.gitDir,
          scratch: null,
          baseline: tree.baseline,
          turn: null,
          seen: false,
          lastText: "",
          inputs: [],
        },
      },
      receipts: {},
    }),
  );
  const running = { state: "running" } as EngineState;
  const engines = {
    state: async () => running,
    send: async () => running,
    stop: async () => {},
    close: async () => {},
    release: async () => {},
    alive: () => [],
    settingsOf: () => null,
  } as unknown as OrchestrationEngines;
  const runs = new Orchestrator({
    engines: () => engines,
    folderOf: async () => root,
    dataDir,
    broadcast: () => {},
    cliPath: "lanework-control",
    endpoint: () => null,
    controlSecretFile: join(dataDir, "secret.key"),
  });
  await runs.resume("p", "r1");
  return async (action: "review" | "finish") =>
    (await runs.control(
      "r1",
      { action, input: { taskId: "t1" } } as ControlCall,
      action,
    )) as {
      task: OrchestrationTask;
      run: OrchestrationRun;
      merged?: string[];
      notMerged?: string;
    };
}

describe("a copied file never enters git", () => {
  const RULE = ".env*\nnode_modules/\n";
  const exposures: [string, (tree: string) => void, (tree: string) => void][] =
    [
      [
        "its ignore rule removed",
        (tree) => put(tree, ".gitignore", "node_modules/\n"),
        (tree) => put(tree, ".gitignore", RULE),
      ],
      [
        "staged with git add -f",
        (tree) => void git(tree, "add", "-f", ".env"),
        (tree) => void git(tree, "rm", "-q", "--cached", "--", ".env"),
      ],
    ];

  for (const [how, expose, repair] of exposures) {
    const exposed = async (changed: boolean) => {
      const made = project();
      put(made.root, ".env", "KEY=1\n");
      const tree = await made.make({ copy: [".env"] });
      put(tree.path, "a.txt", "worker\n");
      if (changed) put(tree.path, ".env", "KEY=2\n");
      expose(tree.path);
      return { ...made, tree };
    };

    for (const changed of [false, true]) {
      const which = `${how}, ${changed ? "changed" : "unchanged"}`;

      test(`review blocks, then passes once put right: ${which}`, async () => {
        const { base, root, tree } = await exposed(changed);
        const blocked = await (await runOf(base, root, tree))("review");
        assert.equal(blocked.task.status, "blocked");
        assert.match(blocked.task.error ?? "", /kept out of git: \.env\./);
        assert.equal(readFileSync(join(root, "a.txt"), "utf8"), "a\n");
        assert.ok(!pathsInGit(root).includes(".env"));
        repair(tree.path);
        const passed = await (await runOf(base, root, tree))("review");
        assert.equal(passed.task.accepted, true);
        assert.deepEqual(passed.merged, ["a.txt"]);
        assert.equal(readFileSync(join(root, ".env"), "utf8"), "KEY=1\n");
        assert.ok(!pathsInGit(root).includes(".env"));
      });

      test(`a move is refused with the work in place: ${which}`, async () => {
        const { root, tree, prepare } = await exposed(changed);
        await assert.rejects(
          moveWorktree(
            root,
            tree,
            BRANCH,
            tree.baseline,
            ["."],
            prepare({ copy: [".env"] }),
          ),
          CopyExposedError,
        );
        assert.equal(
          readFileSync(join(tree.path, "a.txt"), "utf8"),
          "worker\n",
        );
        assert.ok(!pathsInGit(root).includes(".env"));
      });

      test(`no ref is saved, the checkout stays: ${which}`, async () => {
        const { base, root, tree } = await exposed(changed);
        await assert.rejects(
          saveWork(root, tree, BRANCH, tree.baseline, []),
          CopyExposedError,
        );
        const finish = await runOf(base, root, tree, { accepted: true });
        const saved = (await finish("finish")).run.tasks[0]?.savedWork;
        assert.equal(saved?.ref, null);
        assert.equal(saved?.folder, tree.path);
        assert.deepEqual(saved?.files, [".env"]);
        assert.ok(existsSync(join(tree.path, ".env")));
        assert.equal(git(root, "for-each-ref", "refs/lanework/saved"), "");
        assert.ok(!pathsInGit(root).includes(".env"));
      });
    }
  }

  test("nor through a folder that is never listed", async () => {
    const { root, make } = project();
    put(root, ".gitignore", "build/\n");
    put(root, "build/key.json", "k");
    const tree = await make({ copy: ["build/key.json"] });
    git(tree.path, "add", "-f", "build/key.json");
    await assert.rejects(workerChanges(tree, tree.baseline), CopyExposedError);
  });

  test("nor when the setup command takes the rule away", async () => {
    const { root, path, make } = project();
    put(root, ".env", "KEY=1\n");
    await assert.rejects(
      make({ copy: [".env"], command: "echo > .gitignore" }),
      CopyExposedError,
    );
    assert.ok(!existsSync(path));
    assert.ok(!pathsInGit(root).includes(".env"));
  });

  test("a record that cannot be read counts as exposed", async () => {
    const { root, make } = project();
    put(root, ".env", "KEY=1\n");
    const tree = await make({ copy: [".env"] });
    writeFileSync(join(tree.gitDir, "lanework-prepared.json"), "{broken");
    await assert.rejects(workerChanges(tree, tree.baseline), CopyExposedError);
  });
});

test("review answers notMerged for a changed copy the user deleted", async () => {
  const { base, root, make } = project();
  put(root, ".env", "KEY=1\n");
  const tree = await make({ copy: [".env"] });
  put(tree.path, ".env", "KEY=2\n");
  put(tree.path, "a.txt", "worker\n");
  rmSync(join(root, ".env"));
  const answer = await (await runOf(base, root, tree))("review");
  assert.deepEqual(answer.merged, ["a.txt"]);
  assert.ok(answer.notMerged?.includes(tree.path));
  assert.equal(answer.task.savedWork?.ref, null);
  assert.deepEqual(answer.task.savedWork?.files, [".env"]);
  assert.ok(!existsSync(join(root, ".env")));
  assert.ok(!pathsInGit(root).includes(".env"));
});

describe("a project that gets a cloud id", () => {
  const setup = (command: string): WorktreeSetup => ({
    copy: [],
    command,
    timeoutMinutes: 10,
  });
  const storeOf = (rows: Record<string, WorktreeSetup>) => {
    let held = rows;
    return worktreeSetupStore({
      get: () => held,
      set: (next) => {
        held = next;
      },
    });
  };

  test("takes its setup along, once", () => {
    const store = storeOf({ local: setup("npm ci") });
    store.move("local", "cloud");
    store.move("local", "cloud");
    assert.equal(store.read("local"), null);
    assert.deepEqual(store.read("cloud"), setup("npm ci"));
    // Cleared by the user: the next launch does not bring it back.
    store.save("cloud", { copy: [], command: null, timeoutMinutes: 10 });
    store.move("local", "cloud");
    assert.equal(store.read("cloud"), null);
  });

  test("keeps a setup already saved under the new id", () => {
    const store = storeOf({ local: setup("npm ci"), cloud: setup("true") });
    store.move("local", "cloud");
    store.move("local", "cloud");
    assert.deepEqual(store.read("cloud"), setup("true"));
  });
});

describe("the setup command", () => {
  test("what it writes joins the baseline", async () => {
    const { make } = project();
    const tree = await make({ command: "echo made > made.txt" });
    assert.ok(existsSync(join(tree.path, "made.txt")));
    assert.deepEqual(await workerChanges(tree, tree.baseline), []);
  });

  test("a failure says the exit code and removes the checkout", async () => {
    const { path, log, make } = project();
    await assert.rejects(make({ command: "echo broken; exit 3" }), (error) => {
      const { message } = error as Error;
      assert.match(message, /^Setup command failed \(exit 3\)/);
      assert.match(message, /broken/);
      assert.ok(message.includes(log));
      return true;
    });
    assert.ok(!existsSync(path));
    assert.equal(statSync(log).mode & 0o077, 0);
    // A retry makes it again.
    const tree = await make({ command: "true" });
    assert.ok(existsSync(join(tree.path, "a.txt")));
  });

  test("a stop ends it", async () => {
    const { path, make } = project();
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 500);
    await assert.rejects(
      make({ command: "sleep 30" }, stop.signal),
      /Setup was stopped/,
    );
    assert.ok(!existsSync(path));
  });
});
