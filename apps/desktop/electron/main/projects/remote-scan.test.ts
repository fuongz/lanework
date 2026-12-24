import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { normalizeRepo } from "../../local-store/ids";
import {
  groupByRepo,
  remoteForService,
  SCAN_MAX_DEPTH,
  scanForRepos,
  scanRoots,
} from "./remote-scan";

// FE-109: the walk, the roots, and the remote that goes to the service.

const made: string[] = [];
function tree(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "lanework-scan-")));
  made.push(dir);
  return dir;
}
after(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

/** A folder with a `.git` directory. */
function repo(path: string): void {
  mkdirSync(join(path, ".git"), { recursive: true });
}

/** Remotes by folder name, as `git remote get-url origin` would print. */
function remotes(table: Record<string, string | null>) {
  const asked: string[] = [];
  return {
    asked,
    read: async (dir: string) => {
      asked.push(dir);
      const name = dir.split("/").at(-1) ?? "";
      if (!(name in table)) throw new Error("unreadable");
      return table[name] ?? null;
    },
  };
}

describe("normalizing remotes for the service", () => {
  test("every spelling of one remote gives one host/owner/name", () => {
    const spellings = [
      "git@github.com:Lanework-Dev/lanework.git",
      "https://github.com/lanework-dev/lanework",
      "ssh://git@github.com:22/lanework-dev/lanework.git/",
      "https://user:s3cret@github.com/lanework-dev/lanework.git",
    ];
    for (const spelling of spellings)
      assert.equal(
        normalizeRepo(spelling),
        "github.com/lanework-dev/lanework",
        spelling,
      );
  });

  test("what is sent holds no user name, token or scheme of its own", () => {
    const repo = normalizeRepo(
      "https://user:s3cret@github.com/lanework-dev/lanework.git",
    );
    assert.ok(repo);
    const sent = remoteForService(repo);
    assert.equal(sent, "https://github.com/lanework-dev/lanework");
    assert.ok(!sent.includes("s3cret"));
    assert.ok(!sent.includes("user"));
    // The service reads it back to the same repo.
    assert.equal(normalizeRepo(sent), repo);
  });

  test("a value that is no remote gives null", () => {
    assert.equal(normalizeRepo("not a remote"), null);
    assert.equal(normalizeRepo(""), null);
    assert.equal(normalizeRepo("/srv/git/project.git"), null);
  });
});

describe("scanRoots", () => {
  test("the parents of linked folders first, once each, then home", () => {
    assert.deepEqual(
      scanRoots(
        ["/Users/x/code/a", "/Users/x/code/b", "/Volumes/d/p/c"],
        "/Users/x",
      ),
      ["/Users/x/code", "/Volumes/d/p", "/Users/x"],
    );
  });
  test("home alone when nothing was linked", () => {
    assert.deepEqual(scanRoots([], "/Users/x"), ["/Users/x"]);
  });
});

describe("scanForRepos", () => {
  test("finds repos to depth 2 and no deeper, and reads each remote", async () => {
    const home = tree();
    repo(join(home, "a"));
    repo(join(home, "code", "b"));
    repo(join(home, "code", "deep", "c"));
    const { read, asked } = remotes({
      a: "git@github.com:o/a.git",
      b: "https://github.com/o/b",
      c: "https://github.com/o/c",
    });
    const out = await scanForRepos({ roots: [home], home, readRemote: read });
    assert.equal(SCAN_MAX_DEPTH, 2);
    assert.deepEqual(
      out.repos.map((entry) => [entry.path.replace(home, ""), entry.repo]),
      [
        ["/a", "github.com/o/a"],
        ["/code/b", "github.com/o/b"],
      ],
    );
    assert.equal(out.truncated, false);
    assert.equal(asked.length, 2);
  });

  test("skips node_modules, hidden folders and symlinks", async () => {
    const home = tree();
    repo(join(home, "node_modules", "dep"));
    repo(join(home, ".cache", "tool"));
    const real = join(home, "real");
    repo(real);
    mkdirSync(join(home, "links"));
    symlinkSync(real, join(home, "links", "alias"));
    symlinkSync(real, join(home, "alias"));
    const { read, asked } = remotes({ real: "https://github.com/o/real" });
    const out = await scanForRepos({ roots: [home], home, readRemote: read });
    assert.deepEqual(
      out.repos.map((entry) => entry.path),
      [real],
    );
    assert.deepEqual(asked, [real]);
  });

  test("skips Library, Music, Movies, Pictures and Public under home only", async () => {
    const home = tree();
    for (const name of ["Library", "Music", "Movies", "Pictures", "Public"])
      repo(join(home, name, "p"));
    repo(join(home, "Documents", "p"));
    // The same names deeper, or under another root, are ordinary folders.
    repo(join(home, "work", "Library"));
    const other = tree();
    repo(join(other, "Library"));
    const { read } = remotes({
      p: "https://github.com/o/p",
      Library: "https://github.com/o/lib",
    });
    const out = await scanForRepos({
      roots: [other, home],
      home,
      readRemote: read,
    });
    const paths = out.repos.map((entry) => entry.path);
    assert.ok(paths.includes(join(home, "Documents", "p")));
    assert.ok(paths.includes(join(home, "work", "Library")));
    assert.ok(paths.includes(join(other, "Library")));
    assert.ok(
      !paths.some((path) => /\/(Music|Movies|Pictures|Public)\//.test(path)),
    );
    assert.ok(!paths.includes(join(home, "Library", "p")));
  });

  test("does not look inside a repo, and counts a worktree's .git file", async () => {
    const home = tree();
    repo(join(home, "outer"));
    repo(join(home, "outer", "inner"));
    mkdirSync(join(home, "wt"));
    writeFileSync(join(home, "wt", ".git"), "gitdir: /elsewhere\n");
    const { read } = remotes({
      outer: "https://github.com/o/outer",
      inner: "https://github.com/o/inner",
      wt: "https://github.com/o/outer",
    });
    const out = await scanForRepos({ roots: [home], home, readRemote: read });
    assert.deepEqual(
      out.repos.map((entry) => entry.path.replace(home, "")),
      ["/outer", "/wt"],
    );
  });

  test("stops at the directory cap and says so", async () => {
    const home = tree();
    for (let n = 0; n < 12; n++) mkdirSync(join(home, `d${n}`));
    const { read } = remotes({});
    const out = await scanForRepos({
      roots: [home],
      home,
      readRemote: read,
      maxDirs: 5,
    });
    assert.equal(out.truncated, true);
    assert.equal(out.visited, 5);
  });

  test("a finished search under the cap is not truncated", async () => {
    const home = tree();
    mkdirSync(join(home, "a"));
    const { read } = remotes({});
    const out = await scanForRepos({
      roots: [home],
      home,
      readRemote: read,
      maxDirs: 50,
    });
    assert.equal(out.truncated, false);
  });

  test("a root listed twice, or inside another, is read once", async () => {
    const home = tree();
    repo(join(home, "code", "a"));
    const { read, asked } = remotes({ a: "https://github.com/o/a" });
    const out = await scanForRepos({
      roots: [join(home, "code"), home, join(home, "code")],
      home,
      readRemote: read,
    });
    assert.equal(out.repos.length, 1);
    assert.equal(asked.length, 1);
  });

  test("an unreadable remote is counted, not taken for none", async () => {
    const home = tree();
    repo(join(home, "broken"));
    repo(join(home, "bare"));
    repo(join(home, "fine"));
    const { read } = remotes({
      bare: null,
      fine: "https://github.com/o/fine",
    });
    const out = await scanForRepos({ roots: [home], home, readRemote: read });
    assert.equal(out.unreadable, 1);
    assert.deepEqual(
      out.repos.map((entry) => entry.repo),
      ["github.com/o/fine"],
    );
  });

  test("a root that is gone gives nothing and no error", async () => {
    const { read } = remotes({});
    const out = await scanForRepos({
      roots: [join(tree(), "missing")],
      home: tree(),
      readRemote: read,
    });
    assert.deepEqual(out.repos, []);
  });
});

describe("groupByRepo", () => {
  test("several clones of one repo are listed together", () => {
    const groups = groupByRepo([
      { path: "/a/one", repo: "github.com/o/r" },
      { path: "/b/two", repo: "github.com/o/r" },
      { path: "/c/x", repo: "github.com/o/other" },
    ]);
    assert.deepEqual(groups.get("github.com/o/r"), ["/a/one", "/b/two"]);
    assert.equal(groups.size, 2);
  });
});
