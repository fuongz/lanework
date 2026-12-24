// INF-18 (docs/releasing.md): `mise run release:tag`.
// After the release PR is merged: tags the commit that bumped
// apps/desktop/package.json on origin/main as `vX.Y.Z`. A squash or rebase
// merge gives that commit a new SHA, so the local bump commit is never the one
// to tag. Checks that the commit is on origin/main and that gate, secrets and
// audit passed on it (read-only `gh`). Never pushes: `git push origin vX.Y.Z`
// starts the release workflow, and that stays a person's call.
import { execFileSync } from "node:child_process";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

const fail = (message) => {
  console.error(message);
  process.exit(1);
};

const here = dirname(fileURLToPath(import.meta.url));
const root = execFileSync("git", ["rev-parse", "--show-toplevel"], {
  cwd: here,
  encoding: "utf8",
}).trim();
const run = (cmd, ...args) =>
  execFileSync(cmd, args, { cwd: root, encoding: "utf8" }).trim();
const PKG = "apps/desktop/package.json";

run("git", "fetch", "origin", "main", "--quiet");
const version = JSON.parse(run("git", "show", `origin/main:${PKG}`)).version;
if (!/^\d+\.\d+\.\d+$/.test(version)) {
  fail(`origin/main package.json version ${version} is not X.Y.Z.`);
}
const tag = `v${version}`;
if (run("git", "tag", "--list", tag))
  fail(`Tag ${tag} already exists locally.`);
if (run("git", "ls-remote", "--tags", "origin", `refs/tags/${tag}`)) {
  fail(`Tag ${tag} already exists on origin.`);
}

// The newest commit on origin/main that touched the version, which must be
// the release commit: its subject says so (a squash adds " (#N)").
const sha = run("git", "log", "origin/main", "-1", "--format=%H", "--", PKG);
const subject = run("git", "log", "-1", "--format=%s", sha);
if (!subject.startsWith(`chore(release): ${tag}`)) {
  fail(
    `The last commit on origin/main to touch ${PKG} is "${subject}", not the ${tag} release commit. Merge the release PR first.`,
  );
}

// gate, secrets and audit must be green on that exact commit.
let runs;
try {
  const repo = run(
    "gh",
    "repo",
    "view",
    "--json",
    "nameWithOwner",
    "-q",
    ".nameWithOwner",
  );
  runs = JSON.parse(
    run("gh", "api", `repos/${repo}/commits/${sha}/check-runs?per_page=100`),
  ).check_runs;
} catch {
  fail("Could not read the checks with gh: sign in (gh auth login) and retry.");
}
for (const name of ["gate", "secrets", "audit"]) {
  const found = runs.filter((r) => r.name === name);
  if (!found.some((r) => r.conclusion === "success")) {
    const state =
      found.map((r) => r.conclusion ?? r.status).join(", ") || "not found";
    fail(
      `${name} is not green on ${sha.slice(0, 7)} (${state}). Wait for it, then retry.`,
    );
  }
}

run("git", "tag", "-a", tag, "-m", tag, sha);
console.log(`Tagged ${tag} on ${sha.slice(0, 7)} (${subject}).`);
console.log(`Release it with: git push origin ${tag}`);
