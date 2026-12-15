import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, before, describe, test } from "node:test";
import { DEFAULT_SETTINGS } from "../../../shared/conversation";
import { engineArgs } from "../conversation/engine-args";
import { opencodeRules } from "../conversation/opencode-engine";
import {
  agentEnv,
  type EngineTarget,
  setEngineTap,
  workerToolDeny,
} from "./engine-tap";
import { auditWorkerHead, createWorktree, rogueRef } from "./git";
import {
  clearGitGuard,
  gitGuardEnv,
  installGitGuard,
  withGitGuard,
  workerGitDeny,
  workerGitRule,
} from "./git-guard";

// BE-35: run workers never commit. Layer 1 is the deny rules (Claude args,
// OpenCode rules, and the command reader Codex and agy refuse with), layer 2
// the hooks a worker's env points git at, layer 3 the audit when it ends.

const session = "00000000-0000-4000-8000-000000000001";
const IDENTITY = ["-c", "user.name=Test", "-c", "user.email=test@example.com"];

/** The test process's env, with nothing that would point git elsewhere. */
function cleanEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(process.env))
    if (value !== undefined && !name.startsWith("GIT_")) env[name] = value;
  env.GIT_TERMINAL_PROMPT = "0";
  return env;
}

function git(
  cwd: string,
  args: string[],
  env: Record<string, string> = cleanEnv(),
) {
  const run = spawnSync("git", [...IDENTITY, ...args], {
    cwd,
    env,
    encoding: "utf8",
  });
  return { code: run.status, out: run.stdout.trim(), err: run.stderr.trim() };
}

const roots: string[] = [];
function scratch(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "lanework-guard-")));
  roots.push(dir);
  return dir;
}

/** A repo with one commit on `main`. */
function repo(): string {
  const root = join(scratch(), "repo");
  mkdirSync(root);
  git(root, ["init", "-q", "-b", "main"]);
  writeFileSync(join(root, "a.txt"), "one\n");
  git(root, ["add", "-A"]);
  assert.equal(git(root, ["commit", "-q", "-m", "first"]).code, 0);
  return root;
}

after(() => {
  for (const dir of roots) rmSync(dir, { recursive: true, force: true });
});

describe("git guard: env", () => {
  test("adds core.hooksPath after the entries the env already has", () => {
    assert.deepEqual(gitGuardEnv({}, "/hooks"), {
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: "core.hooksPath",
      GIT_CONFIG_VALUE_0: "/hooks",
    });
    assert.deepEqual(gitGuardEnv({ GIT_CONFIG_COUNT: "2" }, "/hooks"), {
      GIT_CONFIG_COUNT: "3",
      GIT_CONFIG_KEY_2: "core.hooksPath",
      GIT_CONFIG_VALUE_2: "/hooks",
    });
    // Not a count: treated as none rather than clobbering anything.
    assert.equal(
      gitGuardEnv({ GIT_CONFIG_COUNT: "x" }, "/h").GIT_CONFIG_COUNT,
      "1",
    );
  });

  test("withGitGuard keeps the env's own entries", async () => {
    const dir = join(scratch(), "hooks");
    await installGitGuard(dir);
    try {
      const out = withGitGuard({
        PATH: "/bin",
        GIT_CONFIG_COUNT: "1",
        GIT_CONFIG_KEY_0: "user.name",
        GIT_CONFIG_VALUE_0: "mine",
      });
      assert.equal(out.GIT_CONFIG_COUNT, "2");
      assert.equal(out.GIT_CONFIG_KEY_0, "user.name");
      assert.equal(out.GIT_CONFIG_VALUE_0, "mine");
      assert.equal(out.GIT_CONFIG_KEY_1, "core.hooksPath");
      assert.equal(out.GIT_CONFIG_VALUE_1, dir);
      assert.equal(out.PATH, "/bin");
    } finally {
      clearGitGuard();
    }
  });
});

describe("git guard: hooks on a temp repo", () => {
  let env: Record<string, string>;
  before(async () => {
    const dir = await installGitGuard(join(scratch(), "hooks"));
    env = { ...cleanEnv(), ...gitGuardEnv({}, dir) };
    clearGitGuard();
  });

  test("commit, commit --no-verify through -C, tag and push fail", () => {
    const root = repo();
    const remote = join(scratch(), "remote.git");
    git(scratch(), ["init", "-q", "--bare", remote]);
    git(root, ["remote", "add", "origin", remote]);
    writeFileSync(join(root, "a.txt"), "two\n");
    git(root, ["add", "-A"], env);
    const head = git(root, ["rev-parse", "HEAD"]).out;

    const commit = git(root, ["commit", "-q", "-m", "x"], env);
    assert.notEqual(commit.code, 0);
    assert.match(commit.err, /run workers may not commit/);
    const bypass = git(
      root,
      ["-C", ".", "commit", "--no-verify", "-m", "x"],
      env,
    );
    assert.notEqual(bypass.code, 0);
    assert.notEqual(git(root, ["tag", "x"], env).code, 0);
    assert.notEqual(git(root, ["push", "origin", "main"], env).code, 0);
    assert.equal(git(root, ["rev-parse", "HEAD"]).out, head);
    assert.equal(git(root, ["tag", "--list"]).out, "");
  });

  test("rebase fails", () => {
    const root = repo();
    git(root, ["checkout", "-q", "-b", "side"]);
    writeFileSync(join(root, "s.txt"), "s\n");
    git(root, ["add", "-A"]);
    git(root, ["commit", "-q", "-m", "side"]);
    git(root, ["checkout", "-q", "main"]);
    writeFileSync(join(root, "m.txt"), "m\n");
    git(root, ["add", "-A"]);
    git(root, ["commit", "-q", "-m", "main"]);
    git(root, ["checkout", "-q", "side"]);
    const before = git(root, ["rev-parse", "side"]).out;
    assert.notEqual(git(root, ["rebase", "main"], env).code, 0);
    git(root, ["rebase", "--abort"]);
    assert.equal(git(root, ["rev-parse", "side"]).out, before);
  });

  test("status, diff and add work", () => {
    const root = repo();
    writeFileSync(join(root, "a.txt"), "changed\n");
    writeFileSync(join(root, "b.txt"), "new\n");
    assert.equal(git(root, ["status", "--short"], env).code, 0);
    assert.match(git(root, ["diff"], env).out, /changed/);
    assert.equal(git(root, ["add", "-A"], env).code, 0);
    assert.match(git(root, ["status", "--short"], env).out, /A\s+b\.txt/);
  });
});

describe("worker deny rules", () => {
  afterEach(() => setEngineTap({}));

  test("a Claude worker's args merge them into its one --disallowedTools", () => {
    const args = engineArgs(
      session,
      DEFAULT_SETTINGS,
      false,
      true,
      null,
      null,
      false,
      null,
      null,
      false,
      { deny: ["Slack"], strict: false },
      false,
      [],
      [],
      null,
      true,
      false,
      workerGitDeny,
    );
    const flags = args.filter((arg) => arg === "--disallowedTools");
    assert.equal(flags.length, 1);
    const value = args[args.indexOf("--disallowedTools") + 1] ?? "";
    assert.ok(value.includes("mcp__Slack__*"));
    for (const command of [
      "commit",
      "push",
      "tag",
      "merge",
      "rebase",
      "cherry-pick",
      "switch",
      "worktree",
    ])
      assert.ok(value.includes(`Bash(git ${command}:*)`), command);
  });

  test("any other Claude process gets none of them", () => {
    const args = engineArgs(session, DEFAULT_SETTINGS);
    assert.ok(!args.join(" ").includes("Bash(git commit"));
  });

  test("only a run worker's target has a worker deny list", () => {
    const target: EngineTarget = {
      project: "p",
      conversation: session,
      folder: "/tree",
    };
    assert.deepEqual(workerToolDeny(target), []);
    setEngineTap({ worker: () => false });
    assert.deepEqual(workerToolDeny(target), []);
    setEngineTap({ worker: () => true });
    assert.deepEqual(workerToolDeny(target), [...workerGitDeny]);
  });

  test("an OpenCode worker's rules deny them, last, in every mode", () => {
    for (const mode of [
      "manual",
      "acceptEdits",
      "bypassPermissions",
    ] as const) {
      const rules = opencodeRules(mode, true);
      const denied = rules.filter((rule) => rule.effect === "deny");
      assert.ok(denied.length > 0, mode);
      assert.ok(denied.every((rule) => rule.action === "bash"));
      assert.ok(denied.some((rule) => rule.resource === "git commit*"));
      assert.ok(denied.some((rule) => rule.resource === "git -C * push*"));
      // They come after every allow, so they win.
      assert.equal(rules.at(-1)?.effect, "deny");
      assert.equal(
        opencodeRules(mode).some((rule) => rule.effect === "deny"),
        false,
      );
    }
  });

  // NOTE: Codex (`item/commandExecution/requestApproval`) and agy
  // (`onPermission`) both decline when this reads a rule, so it is what is
  // tested for them; the engines need a live CLI.
  test("Codex and agy refuse what workerGitRule reads", () => {
    for (const command of [
      "git commit -m x",
      "git -C . commit --no-verify",
      "git -c user.name=x commit -m y",
      "git --no-pager tag v1",
      "git add -A && git commit -m x",
      "git push origin main",
      "git rebase main",
      "git cherry-pick abc",
      "git switch -c other",
      "git worktree add ../x",
      "git merge main",
      "echo hi | git tag x",
    ])
      assert.notEqual(workerGitRule(command), null, command);
    for (const command of [
      "git status",
      "git diff --stat",
      "git add -A",
      "git log --oneline",
      "git show HEAD",
      "git restore a.txt",
      "ls -la",
    ])
      assert.equal(workerGitRule(command), null, command);
  });
});

describe("main's own git beside the guard", () => {
  afterEach(() => {
    setEngineTap({});
    clearGitGuard();
    for (const name of Object.keys(process.env))
      if (name.startsWith("GIT_CONFIG_")) delete process.env[name];
  });

  test("agentEnv guards a worker's process env alone", async () => {
    const dir = await installGitGuard(join(scratch(), "hooks"));
    const target: EngineTarget = {
      project: "p",
      conversation: session,
      folder: "/tree",
    };
    setEngineTap({ worker: () => true });
    const worker = agentEnv({ PATH: "/bin" }, target);
    assert.equal(worker.GIT_CONFIG_KEY_0, "core.hooksPath");
    assert.equal(worker.GIT_CONFIG_VALUE_0, dir);
    setEngineTap({ worker: () => false });
    assert.equal(
      agentEnv({ PATH: "/bin" }, target).GIT_CONFIG_COUNT,
      undefined,
    );
  });

  test("main commits and resets in a worker's worktree even if the guard leaked into its env", async () => {
    const dir = await installGitGuard(join(scratch(), "hooks"));
    const root = repo();
    // The worst case: the worker env reached the app's own process.
    Object.assign(process.env, gitGuardEnv({}, dir));
    const path = join(scratch(), "tree");
    const checkout = await createWorktree(root, path, "lanework/r1/t1");
    assert.match(checkout.baseline, /^[0-9a-f]{40}$/);
    assert.equal(
      git(root, ["rev-parse", "lanework/r1/t1"]).out,
      checkout.baseline,
    );
  });
});

describe("end-of-worker audit", () => {
  test("a branch still on its baseline is left alone", async () => {
    const root = repo();
    const checkout = await createWorktree(
      root,
      join(scratch(), "t"),
      "lanework/r1/t1",
    );
    writeFileSync(join(checkout.path, "a.txt"), "edited\n");
    const found = await auditWorkerHead(
      root,
      checkout,
      "lanework/r1/t1",
      checkout.baseline,
      "r1",
      "t1",
    );
    assert.equal(found, null);
    assert.equal(git(root, ["for-each-ref", "refs/lanework/rogue"]).out, "");
  });

  test("a worker that committed is reset, marked, and its commits kept in a ref", async () => {
    const root = repo();
    const branch = "lanework/r1/t1";
    const checkout = await createWorktree(root, join(scratch(), "t"), branch);
    // It commits anyway (an unguarded env, or `-c core.hooksPath=`).
    writeFileSync(join(checkout.path, "a.txt"), "rogue\n");
    writeFileSync(join(checkout.path, "new.txt"), "new\n");
    git(checkout.path, ["add", "-A"]);
    assert.equal(git(checkout.path, ["commit", "-q", "-m", "rogue"]).code, 0);
    const rogue = git(checkout.path, ["rev-parse", "HEAD"]).out;
    assert.notEqual(rogue, checkout.baseline);

    const found = await auditWorkerHead(
      root,
      checkout,
      branch,
      checkout.baseline,
      "r1",
      "t1",
    );
    assert.deepEqual(found, { ref: rogueRef("r1", "t1"), count: 1 });
    // The commits are kept; the branch and HEAD are back on the baseline.
    assert.equal(git(root, ["rev-parse", rogueRef("r1", "t1")]).out, rogue);
    assert.equal(git(root, ["rev-parse", branch]).out, checkout.baseline);
    assert.equal(
      git(checkout.path, ["rev-parse", "HEAD"]).out,
      checkout.baseline,
    );
    // The changes stay in the worktree, uncommitted.
    assert.equal(readFileSync(join(checkout.path, "a.txt"), "utf8"), "rogue\n");
    const status = git(checkout.path, ["status", "--short"]).out;
    assert.match(status, /M a\.txt/);
    assert.match(status, /\?\? new\.txt/);
  });

  test("a second offence keeps its commits in its own ref", async () => {
    const root = repo();
    const branch = "lanework/r1/t1";
    const checkout = await createWorktree(root, join(scratch(), "t"), branch);
    const offend = async (text: string) => {
      writeFileSync(join(checkout.path, "a.txt"), text);
      assert.equal(
        git(checkout.path, ["commit", "-q", "-a", "-m", text]).code,
        0,
      );
      return auditWorkerHead(
        root,
        checkout,
        branch,
        checkout.baseline,
        "r1",
        "t1",
      );
    };
    // NOTE: Not "one\n": repo() commits a.txt with that, leaving nothing to commit.
    const first = await offend("rogue one\n");
    const second = await offend("rogue two\n");
    assert.equal(first?.ref, rogueRef("r1", "t1"));
    assert.equal(second?.ref, `${rogueRef("r1", "t1")}-2`);
  });
});
