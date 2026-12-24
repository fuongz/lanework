// INF-10 (docs/releasing.md): `mise run release:bump <patch|minor|major>`.
// Moves apps/desktop/package.json to the next release version and commits only
// that file as `chore(release): vX.Y.Z`, on a `release/vX.Y.Z` branch (made
// from the current one when you are on main: main is protected, INF-18).
// It never tags and never pushes. The tag goes on the commit that lands on
// origin/main, which a squash or rebase merge makes with a new SHA, so
// `mise run release:tag` (release-tag.mjs) makes it after the merge.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const fail = (message) => {
  console.error(message);
  process.exit(1);
};

const part = process.argv[2];
if (!["patch", "minor", "major"].includes(part)) {
  fail("Usage: release:bump <patch|minor|major>");
}

const pkgPath = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "package.json",
);
// Every git call runs from the repo root, so the root-relative path below
// means the same thing whatever directory mise starts the task in.
const root = execFileSync("git", ["rev-parse", "--show-toplevel"], {
  cwd: dirname(pkgPath),
  encoding: "utf8",
}).trim();
const git = (...args) =>
  execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
const pkgRel = relative(root, pkgPath);

if (git("status", "--porcelain", "--", pkgRel)) {
  fail(`${pkgRel} has uncommitted changes: commit or stash them first.`);
}
if (git("diff", "--cached", "--name-only")) {
  fail(
    "Something is already staged: the release commit holds package.json alone.",
  );
}

const text = readFileSync(pkgPath, "utf8");
const pkg = JSON.parse(text);
const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(pkg.version);
if (!match) fail(`package.json version ${pkg.version} is not X.Y.Z.`);
let [major, minor, patch] = match.slice(1).map(Number);
if (part === "major") [major, minor, patch] = [major + 1, 0, 0];
if (part === "minor") [minor, patch] = [minor + 1, 0];
if (part === "patch") patch += 1;
const next = `${major}.${minor}.${patch}`;
const tag = `v${next}`;

if (git("tag", "--list", tag)) fail(`Tag ${tag} already exists.`);
const branch = git("branch", "--show-current");
if (!branch) fail("HEAD is detached: switch to a branch first.");

// main takes no direct push: the bump travels in its own branch and PR.
if (branch === "main") git("switch", "-c", `release/${tag}`);

// Replace the one field in place so the file keeps its formatting.
const updated = text.replace(/("version"\s*:\s*")[^"]+(")/, `$1${next}$2`);
writeFileSync(pkgPath, updated);

git("add", "--", pkgRel);
git("commit", "-m", `chore(release): ${tag}`);

const head = git("branch", "--show-current");
console.log(`${pkg.version} -> ${next}: committed on ${head}. Not tagged yet.`);
console.log(`Next:
  git push -u origin ${head}
  gh pr create --title "chore(release): ${tag}" --body "Release ${tag}."
  # when gate, secrets and audit are green: merge it on GitHub (rebase or squash), then
  mise run release:tag      # tags the merged commit on origin/main
  git push origin ${tag}    # the tag alone starts the release workflow`);
