// Pull requests through `gh pr …` and issues through `gh issue …`, from the
// main process only.
//
// - A subcommand wherever `gh` has one. `gh api` is used only for what no
//   subcommand reaches: one commit's diff, one file at one commit, and a
//   comment's reactions, viewer rights, edit and delete (GraphQL).
// - Every argument here is validated before it is built: a repo is a parsed
//   `RepoRef`, a number is an integer, a sha is hex. Free text (a review, a
//   comment) goes through stdin, never argv.
import {
  type CheckState,
  type CommentMeta,
  type CommentUpdate,
  type CommitAgent,
  type CommitDiff,
  type FileText,
  formatRepoRef,
  type GitHubIssue,
  type GitHubIssueComment,
  type GitHubIssueDetail,
  type GitHubIssuesView,
  type IssueLabel,
  MAX_ISSUES,
  MAX_PULL_CHECKS,
  MAX_PULL_FILES,
  MAX_TIMELINE_ITEMS,
  MERGE_METHODS,
  type MergeMethod,
  type PullActivity,
  type PullAuthor,
  type PullCheck,
  type PullChecks,
  type PullCommit,
  type PullDetail,
  type PullFile,
  type PullFileStatus,
  type PullMergeState,
  type PullRequest,
  type PullState,
  type PullStatus,
  type PullsView,
  type PullTimelineItem,
  REACTIONS,
  type Reaction,
  type ReactionCount,
  type RepoRef,
  type ReviewVerdict,
} from "../../../shared/git";
import { GitHubError, gh, ghJson } from "./gh";

export { GitHubError } from "./gh";

/** `value` when it is a non-empty string, else null. */
function str(value: unknown): string | null {
  return typeof value === "string" && value ? value : null;
}

/** `value` when it is a finite number, else 0. */
function num(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

/** `value` when it is a plain object, else null. */
function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** `value` when it is an array, else an empty one. */
function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

/** A repo as `gh --repo` takes it: `owner/name`. */
function repoArg(ref: RepoRef): string {
  return formatRepoRef(ref);
}

/**
 * An avatar for a login.
 *
 * `gh` does not return avatar URLs. GitHub serves one at this address for
 * every user login. A bot login such as `app/dependabot` has a slash in it
 * and gets none.
 */
function avatarFor(login: string): string | null {
  return /^[A-Za-z0-9-]+$/.test(login)
    ? `https://avatars.githubusercontent.com/${login}`
    : null;
}

/** An author from `gh`'s `{ login }`; null when it has no login. */
function toAuthor(value: unknown): PullAuthor | null {
  const login = str(record(value)?.login);
  return login ? { login, avatarUrl: avatarFor(login) } : null;
}

/** A pull request's state; anything not merged or closed reads as open. */
function toState(raw: string | null): PullState {
  const value = (raw ?? "").toLowerCase();
  return value === "merged" || value === "closed" ? value : "open";
}

/** Whether two logins or shas are both set and equal, ignoring case. */
function same(a: string | null | undefined, b: string | null | undefined) {
  return Boolean(a && b && a.toLowerCase() === b.toLowerCase());
}

/** The fields one row of the list draws. Shared by `list` and `view`. */
const PULL_FIELDS = [
  "number",
  "title",
  "url",
  "state",
  "isDraft",
  "author",
  "createdAt",
  "updatedAt",
  "headRefName",
  "baseRefName",
  "additions",
  "deletions",
  "changedFiles",
  "reviewDecision",
  "reviewRequests",
];

/**
 * One row of `gh pr list` or `gh pr view` as a pull request.
 *
 * @param viewer The signed-in login: what `authored` and `reviewRequested`
 *   are measured against.
 * @returns null for a row with no number.
 */
function toPull(
  node: Record<string, unknown>,
  viewer: string | null,
): PullRequest | null {
  if (typeof node.number !== "number") return null;
  const author = toAuthor(node.author);
  return {
    number: node.number,
    title: str(node.title) ?? "(untitled)",
    url: str(node.url) ?? "",
    state: toState(str(node.state)),
    author,
    headRef: str(node.headRefName) ?? "",
    baseRef: str(node.baseRefName) ?? "",
    draft: node.isDraft === true,
    additions: num(node.additions),
    deletions: num(node.deletions),
    changedFiles: num(node.changedFiles),
    createdAt: str(node.createdAt) ?? "",
    updatedAt: str(node.updatedAt) ?? "",
    // A team request has no `login`, so only a direct request counts.
    reviewRequested: list(node.reviewRequests).some((item) =>
      same(str(record(item)?.login), viewer),
    ),
    authored: same(author?.login, viewer),
    reviewDecision: str(node.reviewDecision),
  };
}

/** How many pull requests one read brings back. A screen, not an archive. */
const PULLS_PAGE = 50;

/**
 * The `gh pr list` filter for a status.
 *
 * NOTE: `--state closed` includes merged pull requests in `gh`. The search
 * qualifier `is:unmerged` keeps "closed" to what was thrown away, so the
 * two lists never overlap.
 */
function stateArgs(status: PullStatus): string[] {
  if (status === "closed")
    return ["--state", "closed", "--search", "is:unmerged"];
  return ["--state", status];
}

/**
 * One page of a repo's pull requests with a status, most recently updated
 * first.
 *
 * @throws {@link GitHubError} when `gh` fails.
 */
export async function fetchPulls(
  ref: RepoRef,
  status: PullStatus,
  viewer: string | null,
): Promise<PullsView> {
  const rows = await ghJson([
    "pr",
    "list",
    "--repo",
    repoArg(ref),
    ...stateArgs(status),
    "--limit",
    String(PULLS_PAGE),
    "--json",
    PULL_FIELDS.join(","),
  ]);
  const pulls: PullRequest[] = [];
  for (const entry of list(rows)) {
    const node = record(entry);
    const pull = node ? toPull(node, viewer) : null;
    if (pull) pulls.push(pull);
  }
  // `gh pr list` answers newest-created first. The screen reads by activity.
  pulls.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return {
    repo: ref,
    status,
    viewer,
    pulls,
    fetchedAt: new Date().toISOString(),
    stale: false,
  };
}

/** `gh`'s `changeType` words as the file statuses REST uses. */
const CHANGE_TYPES: Record<string, PullFileStatus> = {
  ADDED: "added",
  DELETED: "removed",
  REMOVED: "removed",
  MODIFIED: "modified",
  RENAMED: "renamed",
  COPIED: "copied",
  CHANGED: "changed",
  UNCHANGED: "unchanged",
};

/** One file's slice of a unified diff, keyed for lookup. */
interface DiffPart {
  path: string;
  previousPath: string | null;
  patch: string | null;
}

/** A path from a diff header, with git's C-style quoting undone. */
function diffPath(raw: string, prefix: "a/" | "b/"): string | null {
  let value = raw.trim();
  if (value === "/dev/null") return null;
  if (value.startsWith('"') && value.endsWith('"')) {
    try {
      value = JSON.parse(value);
    } catch {
      value = value.slice(1, -1);
    }
  }
  return value.startsWith(prefix) ? value.slice(prefix.length) : value;
}

/** A patch bigger than this is left out, as GitHub's own file list does. */
const MAX_PATCH_CHARS = 1024 * 1024;

/**
 * Split `gh pr diff` into one patch per file.
 *
 * NOTE: The patch keeps only the hunks, from the first `@@` on. That is the
 * shape GitHub's REST `patch` field has, and what the diff viewer parses.
 * A binary file or a pure rename has no hunks, so its patch is null.
 */
export function splitDiff(diff: string): DiffPart[] {
  const parts: DiffPart[] = [];
  const sections = diff.split(/^(?=diff --git )/m);
  for (const section of sections) {
    if (!section.startsWith("diff --git ")) continue;
    const lines = section.split("\n");
    let oldPath: string | null = null;
    let newPath: string | null = null;
    let renameFrom: string | null = null;
    let renameTo: string | null = null;
    let hunk = -1;
    for (let i = 1; i < lines.length; i++) {
      const line = lines[i];
      if (line.startsWith("@@")) {
        hunk = i;
        break;
      }
      if (line.startsWith("--- ")) oldPath = diffPath(line.slice(4), "a/");
      else if (line.startsWith("+++ ")) newPath = diffPath(line.slice(4), "b/");
      else if (line.startsWith("rename from "))
        renameFrom = diffPath(line.slice(12), "a/");
      else if (line.startsWith("rename to "))
        renameTo = diffPath(line.slice(10), "b/");
    }
    let path = newPath ?? renameTo ?? oldPath;
    if (!path) {
      // No `---`/`+++` (binary, mode-only): `diff --git a/x b/x` names the
      // file twice, so its second half is the path.
      const header = lines[0].slice("diff --git ".length);
      const half = header.length / 2;
      const second = header.slice(Math.ceil(half)).trim();
      path = diffPath(second, "b/");
    }
    if (!path) continue;
    let patch: string | null = null;
    if (hunk > 0) {
      const body = lines.slice(hunk).join("\n").replace(/\n$/, "");
      patch = body.length > MAX_PATCH_CHARS ? null : body;
    }
    const previous =
      renameFrom ?? (oldPath && oldPath !== path ? oldPath : null);
    parts.push({ path, previousPath: previous, patch });
  }
  return parts;
}

/** What one repo allows, read once per detail and merge. */
interface RepoPolicy {
  canMerge: boolean;
  methods: MergeMethod[];
}

/**
 * Whether the viewer may merge in a repo, and by which methods.
 *
 * @returns null when `gh` could not read it.
 */
async function repoPolicy(ref: RepoRef): Promise<RepoPolicy | null> {
  const data = record(
    await ghJson([
      "repo",
      "view",
      repoArg(ref),
      "--json",
      "viewerPermission,mergeCommitAllowed,squashMergeAllowed,rebaseMergeAllowed",
    ]).catch(() => null),
  );
  if (!data) return null;
  const permission = str(data.viewerPermission);
  const allowed: Record<MergeMethod, unknown> = {
    merge: data.mergeCommitAllowed,
    squash: data.squashMergeAllowed,
    rebase: data.rebaseMergeAllowed,
  };
  return {
    canMerge:
      permission === "ADMIN" ||
      permission === "MAINTAIN" ||
      permission === "WRITE",
    methods: MERGE_METHODS.filter((method) => allowed[method] === true),
  };
}

/** `gh`'s `mergeable`; null while GitHub has not worked it out. */
function toMergeable(raw: string | null): boolean | null {
  if (raw === "MERGEABLE") return true;
  if (raw === "CONFLICTING") return false;
  return null;
}

/** What the merge button needs: mergeability, the viewer's rights, methods. */
function mergeState(
  data: Record<string, unknown>,
  policy: RepoPolicy | null,
): PullMergeState {
  return {
    mergeable: toMergeable(str(data.mergeable)),
    // `mergeStateStatus` uses REST's `mergeable_state` words in upper case.
    state: str(data.mergeStateStatus)?.toLowerCase() ?? null,
    canMerge: policy?.canMerge ?? false,
    methods: policy?.methods ?? [],
  };
}

/** The fields `gh pr view` reads for a pull request's detail. */
const DETAIL_FIELDS = [
  ...PULL_FIELDS,
  "body",
  "files",
  "mergeable",
  "mergeStateStatus",
  "headRefOid",
  "baseRefOid",
];

/**
 * One pull request and its diff.
 *
 * Three reads at once: `gh pr view` for the facts, `gh pr diff` for the
 * hunks and `gh repo view` for merge permissions.
 *
 * NOTE: A failed diff costs the patches, not the screen. GitHub refuses
 * `pr diff` for very large pull requests, and the file list still renders
 * with every patch null.
 *
 * @throws {@link GitHubError} when the pull request cannot be read.
 */
export async function fetchPull(
  ref: RepoRef,
  number: number,
  viewer: string | null,
): Promise<PullDetail> {
  const repo = repoArg(ref);
  const [raw, diff, policy] = await Promise.all([
    ghJson([
      "pr",
      "view",
      String(number),
      "--repo",
      repo,
      "--json",
      DETAIL_FIELDS.join(","),
    ]),
    gh(["pr", "diff", String(number), "--repo", repo, "--color", "never"], {
      maxBuffer: 64 * 1024 * 1024,
      timeoutMs: 60_000,
    }).catch(() => null),
    repoPolicy(ref),
  ]);
  const data = record(raw);
  const pull = data ? toPull(data, viewer) : null;
  if (!data || !pull)
    throw new GitHubError("failed", "The GitHub CLI returned unreadable data.");
  const headSha = str(data.headRefOid);
  if (!headSha)
    throw new GitHubError(
      "failed",
      "GitHub did not say which commit to diff against.",
    );

  const parts = new Map<string, DiffPart>();
  if (diff !== null)
    for (const part of splitDiff(diff)) parts.set(part.path, part);

  const rows = list(data.files);
  const files: PullFile[] = [];
  for (const entry of rows) {
    const row = record(entry);
    const path = str(row?.path);
    if (!path) continue;
    const part = parts.get(path);
    files.push({
      path,
      previousPath: part?.previousPath ?? null,
      status: CHANGE_TYPES[str(row?.changeType) ?? ""] ?? "modified",
      additions: num(row?.additions),
      deletions: num(row?.deletions),
      patch: part?.patch ?? null,
    });
    if (files.length >= MAX_PULL_FILES) break;
  }

  return {
    repo: ref,
    pull,
    body: str(data.body) ?? "",
    merge: mergeState(data, policy),
    headSha,
    // Empty rather than a throw: only expanding the diff needs the old side.
    baseSha: str(data.baseRefOid) ?? "",
    files,
    truncated: rows.length > files.length || pull.changedFiles > files.length,
    fetchedAt: new Date().toISOString(),
  };
}

/** A menu-sized cap on the commit list. */
const MAX_PULL_COMMITS = 250;

/** Who wrote a commit: a login, else the name in the commit. */
function commitAuthor(entry: Record<string, unknown>): string | null {
  // `authors[0]` is who wrote it. Its `login` is empty for an email GitHub
  // could not match, and the written name is then the only label there is.
  const first = record(list(entry.authors)[0]);
  return str(first?.login) ?? str(first?.name);
}

/**
 * The coding agents among a commit's authors, by the address their
 * `Co-Authored-By:` trailer uses (or the login GitHub matched it to).
 */
function commitAgents(entry: Record<string, unknown>): CommitAgent[] {
  const found = new Set<CommitAgent>();
  for (const raw of list(entry.authors).slice(1)) {
    const author = record(raw);
    const email = (str(author?.email) ?? "").toLowerCase();
    const login = (str(author?.login) ?? "").toLowerCase();
    if (email === "noreply@anthropic.com" || login === "claude")
      found.add("claude");
    else if (email === "noreply@openai.com" || login === "codex")
      found.add("codex");
  }
  return [...found];
}

/**
 * The commits in a pull request, oldest first.
 *
 * GitHub's order, not sorted here: sorting by date would move a rebased or
 * cherry-picked commit to a place its branch never had it.
 *
 * @throws {@link GitHubError} when `gh` fails.
 */
export async function fetchPullCommits(
  ref: RepoRef,
  number: number,
): Promise<PullCommit[]> {
  const data = record(
    await ghJson([
      "pr",
      "view",
      String(number),
      "--repo",
      repoArg(ref),
      "--json",
      "commits",
    ]),
  );
  const commits: PullCommit[] = [];
  for (const entry of list(data?.commits)) {
    const row = record(entry);
    const sha = str(row?.oid);
    if (!row || !sha) continue;
    commits.push({
      sha,
      shortSha: sha.slice(0, 7),
      subject: str(row.messageHeadline)?.trim() || "(no message)",
      authorLogin: commitAuthor(row),
      agents: commitAgents(row),
      committedAt: str(row.committedDate) ?? "",
    });
  }
  return commits.slice(0, MAX_PULL_COMMITS);
}

/** The file statuses REST may answer with. */
const FILE_STATUS = new Set<PullFileStatus>([
  "added",
  "removed",
  "modified",
  "renamed",
  "copied",
  "changed",
  "unchanged",
]);

/** A file from REST's `files[]`, as `GET /commits/{sha}` returns it. */
function toRestFile(entry: unknown): PullFile | null {
  const row = record(entry);
  const path = str(row?.filename);
  if (!path) return null;
  const status = str(row?.status);
  return {
    path,
    previousPath: str(row?.previous_filename),
    status:
      status && FILE_STATUS.has(status as PullFileStatus)
        ? (status as PullFileStatus)
        : "modified",
    additions: num(row?.additions),
    deletions: num(row?.deletions),
    // Absent for binary files and diffs GitHub finds too large.
    patch: str(row?.patch),
  };
}

/**
 * One commit's diff, against its first parent.
 *
 * `gh api` because no `gh` subcommand reads one commit of a repo that may
 * not be cloned here.
 *
 * @throws {@link GitHubError} when `gh` fails or answers unreadable data.
 */
export async function fetchCommitDiff(
  ref: RepoRef,
  sha: string,
): Promise<CommitDiff> {
  const data = record(
    await ghJson(
      [
        "api",
        `repos/${ref.owner}/${ref.repo}/commits/${encodeURIComponent(sha)}`,
      ],
      { maxBuffer: 64 * 1024 * 1024 },
    ),
  );
  if (!data)
    throw new GitHubError("failed", "The GitHub CLI returned unreadable data.");

  const headSha = str(data.sha) ?? sha;
  // NOTE: The FIRST parent. On a merge commit the second parent is the
  // merged branch, and diffing against it would show that whole branch as
  // this commit's work.
  const baseSha = str(record(list(data.parents)[0])?.sha) ?? "";

  const files: PullFile[] = [];
  for (const row of list(data.files)) {
    const file = toRestFile(row);
    if (file) files.push(file);
  }
  return {
    sha: headSha,
    headSha,
    baseSha,
    files: files.slice(0, MAX_PULL_FILES),
    // GitHub caps this response at 300 files and sends no flag for it.
    truncated: files.length >= MAX_PULL_FILES,
  };
}

/**
 * The largest file read whole, in bytes.
 *
 * A bigger file is not worth reading for context lines.
 */
const MAX_BLOB_BYTES = 2 * 1024 * 1024;

/**
 * One file's contents at a commit, or null.
 *
 * Null for every reason a file cannot be read: absent on this side, too
 * large, refused. The caller is a diff already on screen, and each of those
 * only means the unchanged lines stay folded.
 *
 * @throws {@link GitHubError} for a failure that is not about the file, such
 *   as being signed out.
 * @throws When a segment of `path` is `.` or `..` (FE-78/D7).
 */
export async function fetchFileText(
  ref: RepoRef,
  path: string,
  sha: string,
): Promise<FileText | null> {
  const segments = path.split("/");
  // NOTE: `encodeURIComponent` leaves dots alone, and the API collapses a dot
  // segment: `contents/../../..` would climb out of the repo's contents and
  // GET any endpoint with this user's GitHub token. No file in a diff has one.
  if (segments.some((segment) => segment === "." || segment === ".."))
    throw new Error("That file path is not one this app can read.");
  const endpoint = `repos/${ref.owner}/${ref.repo}/contents/${segments
    .map(encodeURIComponent)
    .join("/")}?ref=${encodeURIComponent(sha)}`;
  try {
    const text = await gh(
      ["api", endpoint, "-H", "Accept: application/vnd.github.raw"],
      { maxBuffer: MAX_BLOB_BYTES },
    );
    return { text };
  } catch (error) {
    if (
      error instanceof GitHubError &&
      (error.kind === "not-found" || error.kind === "failed")
    )
      return null;
    throw error;
  }
}

/** The `gh pr review` flag for each verdict. */
const REVIEW_FLAGS: Record<ReviewVerdict, string> = {
  APPROVE: "--approve",
  REQUEST_CHANGES: "--request-changes",
  COMMENT: "--comment",
};

/**
 * Approve, request changes, or comment on a pull request.
 *
 * PR-level only. Line comments need a position model this app does not have.
 *
 * @throws {@link GitHubError} when a comment or a change request is empty,
 *   or `gh` fails.
 */
export async function submitReview(
  ref: RepoRef,
  number: number,
  verdict: ReviewVerdict,
  body: string,
): Promise<void> {
  const text = body.trim();
  // GitHub refuses these two with an empty body. Saying so here is clearer
  // than passing its refusal through.
  if (verdict !== "APPROVE" && !text)
    throw new GitHubError(
      "failed",
      verdict === "COMMENT"
        ? "A comment needs something in it."
        : "Requesting changes needs a note saying what to change.",
    );
  const args = [
    "pr",
    "review",
    String(number),
    "--repo",
    repoArg(ref),
    REVIEW_FLAGS[verdict],
  ];
  if (text) args.push("--body-file", "-");
  await gh(args, text ? { input: text } : {});
}

/**
 * Merge a pull request at the head commit the user reviewed.
 *
 * NOTE: `--match-head-commit` is what makes "merge what I reviewed" true.
 * Without it a push that landed after the screen loaded would be merged
 * unseen.
 *
 * @throws {@link GitHubError} when the pull request is not open, is a draft,
 *   has a new head, conflicts, or the viewer or repo does not allow the
 *   merge.
 */
/** A branch name `git` would take, never one `gh` could read as a flag. */
const BRANCH = /^(?!-)(?!.*\.\.)(?!.*\/\/)[A-Za-z0-9._/-]{1,250}(?<![./])$/;

/**
 * The repo's branches by name, and which one is the default: what a pull
 * request's base can be changed to.
 *
 * NOTE: Capped at 300 (three pages). A repo with more is read up to there;
 * the picker filters what it has, and the current base is always offered.
 */
export async function listBranches(
  ref: RepoRef,
): Promise<{ branches: string[]; defaultBranch: string | null }> {
  const repo = repoArg(ref);
  const [names, info] = await Promise.all([
    gh([
      "api",
      `repos/${repo}/branches?per_page=100`,
      "--paginate",
      "--jq",
      ".[].name",
    ]),
    ghJson(["repo", "view", repo, "--json", "defaultBranchRef"]),
  ]);
  const branches = names
    .split("\n")
    .map((name) => name.trim())
    .filter((name) => BRANCH.test(name))
    .slice(0, 300);
  const head = record(record(info)?.defaultBranchRef);
  return { branches, defaultBranch: str(head?.name) || null };
}

/** Points an open pull request at another base branch. */
export async function changeBase(
  ref: RepoRef,
  number: number,
  base: string,
): Promise<void> {
  if (!BRANCH.test(base))
    throw new GitHubError("failed", "That is not a branch name.");
  await gh([
    "pr",
    "edit",
    String(number),
    "--repo",
    repoArg(ref),
    "--base",
    base,
  ]);
}

export async function mergePull(
  ref: RepoRef,
  number: number,
  method: MergeMethod,
  headSha: string,
): Promise<void> {
  if (!MERGE_METHODS.includes(method) || !/^[0-9a-f]{40,64}$/i.test(headSha))
    throw new GitHubError(
      "failed",
      "A valid merge method and full head commit are required.",
    );
  const repo = repoArg(ref);
  const [raw, policy] = await Promise.all([
    ghJson([
      "pr",
      "view",
      String(number),
      "--repo",
      repo,
      "--json",
      "state,isDraft,headRefOid,mergeable,mergeStateStatus",
    ]),
    repoPolicy(ref),
  ]);
  const pull = record(raw);
  if (!pull)
    throw new GitHubError("failed", "The GitHub CLI returned unreadable data.");
  if (str(pull.state) !== "OPEN")
    throw new GitHubError(
      "conflict",
      "This pull request is no longer open. Refresh it.",
    );
  if (pull.isDraft === true)
    throw new GitHubError(
      "conflict",
      "Mark this pull request ready for review before merging.",
    );
  if (!same(str(pull.headRefOid), headSha))
    throw new GitHubError(
      "conflict",
      "The head commit changed. Refresh and review the new changes before merging.",
    );
  if (policy && !policy.canMerge)
    throw new GitHubError(
      "forbidden",
      "Write access to this repository is required to merge.",
    );
  if (policy && !policy.methods.includes(method))
    throw new GitHubError(
      "failed",
      "This merge method is disabled in the repository settings.",
    );
  if (toMergeable(str(pull.mergeable)) === false)
    throw new GitHubError(
      "conflict",
      "Resolve the merge conflicts before merging.",
    );

  try {
    await gh(
      [
        "pr",
        "merge",
        String(number),
        "--repo",
        repo,
        `--${method}`,
        "--match-head-commit",
        headSha,
      ],
      { timeoutMs: 60_000 },
    );
  } catch (error) {
    if (
      !(error instanceof GitHubError) ||
      (error.kind !== "server" && error.kind !== "timeout")
    )
      throw error;
    await settleMerge(repo, number, error);
  }
}

/**
 * After a merge GitHub failed on or never answered, whether it landed.
 *
 * NOTE: GitHub can merge and still fail the request, so the error alone says
 * nothing. The pull request's state does: merged is success, open is "not
 * merged, try again", and an unreadable state sends the user to refresh.
 *
 * @throws {@link GitHubError} of `cause`'s kind unless the pull request is merged.
 */
async function settleMerge(
  repo: string,
  number: number,
  cause: GitHubError,
): Promise<void> {
  let state: string | null = null;
  try {
    state = str(
      record(
        await ghJson([
          "pr",
          "view",
          String(number),
          "--repo",
          repo,
          "--json",
          "state",
        ]),
      )?.state,
    );
  } catch {
    // Reported below as unknown.
  }
  if (state === "MERGED") return;
  const said =
    cause.kind === "timeout"
      ? "GitHub did not answer in time"
      : "GitHub had an internal error";
  throw new GitHubError(
    cause.kind,
    state === "OPEN"
      ? `${said} and did not merge this pull request. Try again.`
      : `${said}. Refresh to see whether this pull request was merged.`,
  );
}

/** GitHub's check vocabularies, narrowed to the four a reviewer acts on. */
function toCheckState(raw: string | null): CheckState {
  switch ((raw ?? "").toUpperCase()) {
    case "SUCCESS":
      return "success";
    case "FAILURE":
    case "ERROR":
    case "TIMED_OUT":
    case "STARTUP_FAILURE":
      return "failure";
    case "QUEUED":
    case "IN_PROGRESS":
    case "PENDING":
    case "WAITING":
    case "REQUESTED":
    case "EXPECTED":
      return "pending";
    default:
      // ACTION_REQUIRED, CANCELLED, NEUTRAL, SKIPPED, STALE: not a pass, not
      // a failure, and no longer running.
      return "neutral";
  }
}

/**
 * The checks on the head commit, from `statusCheckRollup`.
 *
 * - `gh` gives no check ids, so one is made from the position and name.
 *   It only has to be unique within this list.
 * - `gh` gives no overall state either. It is computed the way GitHub's
 *   rollup reads: any failure fails, then anything running is pending.
 */
function toChecks(rollup: unknown): PullChecks {
  const nodes = list(rollup);
  // No contexts at all means NO CHECKS, not a failed read.
  if (!nodes.length) return { state: null, checks: [], truncated: false };

  const checks: PullCheck[] = [];
  nodes.forEach((raw, index) => {
    const node = record(raw);
    if (!node) return;
    if (node.__typename === "StatusContext") {
      const name = str(node.context) ?? "Status";
      checks.push({
        id: `status:${index}:${name}`,
        name,
        state: toCheckState(str(node.state)),
        url: str(node.targetUrl),
      });
      return;
    }
    // A run that has not finished has no conclusion yet; `status` says it
    // is still going.
    const name = str(node.name) ?? "Check";
    checks.push({
      id: `check:${index}:${name}`,
      name,
      state: toCheckState(str(node.conclusion) ?? str(node.status)),
      url: str(node.detailsUrl),
    });
  });

  const states = new Set(checks.map((check) => check.state));
  const state: CheckState = states.has("failure")
    ? "failure"
    : states.has("pending")
      ? "pending"
      : states.has("success")
        ? "success"
        : "neutral";
  return {
    state,
    checks: checks.slice(0, MAX_PULL_CHECKS),
    truncated: checks.length > MAX_PULL_CHECKS,
  };
}

/**
 * A pull request's timeline and CI, from one `gh pr view`.
 *
 * - `gh` has no timeline field, so the timeline is built from `comments`,
 *   `reviews` and `commits`, ordered by time. Label, rename and
 *   review-request events are not available, and the screen does not draw
 *   them.
 * - "Opened" is made from the pull request's own `createdAt`.
 * - A run of commits folds into one `N commits` entry.
 *
 * @throws {@link GitHubError} when the pull request cannot be read.
 */
export async function fetchPullActivity(
  ref: RepoRef,
  number: number,
): Promise<PullActivity> {
  const pull = record(
    await ghJson([
      "pr",
      "view",
      String(number),
      "--repo",
      repoArg(ref),
      "--json",
      "author,createdAt,comments,reviews,commits,statusCheckRollup",
    ]),
  );
  if (!pull)
    throw new GitHubError("not-found", "That pull request no longer exists.");

  type Event =
    | { kind: "comment" | "review"; item: PullTimelineItem }
    | { kind: "commit"; id: string; actor: string | null; at: string };
  const events: Event[] = [];

  for (const entry of list(pull.comments)) {
    const row = record(entry);
    const id = str(row?.id);
    if (!row || !id) continue;
    events.push({
      kind: "comment",
      item: {
        kind: "comment",
        id,
        actor: str(record(row.author)?.login),
        at: str(row.createdAt) ?? "",
        body: str(row.body) ?? "",
        ...ghMeta(row, false),
      },
    });
  }
  for (const entry of list(pull.reviews)) {
    const row = record(entry);
    const id = str(row?.id);
    // A review still being written is the reviewer's draft, not an event.
    if (!row || !id || str(row.state) === "PENDING") continue;
    events.push({
      kind: "review",
      item: {
        kind: "review",
        id,
        actor: str(record(row.author)?.login),
        at: str(row.submittedAt) ?? "",
        verdict: str(row.state),
        body: str(row.body) ?? "",
        ...ghMeta(row, true),
      },
    });
  }
  for (const entry of list(pull.commits)) {
    const row = record(entry);
    const id = str(row?.oid);
    if (!row || !id) continue;
    events.push({
      kind: "commit",
      id,
      actor: commitAuthor(row),
      at: str(row.committedDate) ?? "",
    });
  }

  const at = (event: Event) =>
    event.kind === "commit" ? event.at : event.item.at;
  // Stable sort: equal times keep GitHub's own order.
  events.sort((a, b) => at(a).localeCompare(at(b)));

  const items: PullTimelineItem[] = [];
  for (const event of events) {
    if (event.kind !== "commit") {
      items.push(event.item);
      continue;
    }
    const last = items[items.length - 1];
    if (last?.kind === "commits") {
      last.count += 1;
      last.at = event.at || last.at;
      continue;
    }
    items.push({
      kind: "commits",
      id: event.id,
      actor: event.actor,
      at: event.at,
      count: 1,
    });
  }

  // The LAST entries: a long-running pull request's interesting end is the
  // recent one.
  const kept = items.slice(-MAX_TIMELINE_ITEMS);
  // A review with no note draws as one line with no actions; only words
  // someone wrote are asked about.
  await withViewerMeta(
    kept.filter(
      (item): item is Extract<PullTimelineItem, CommentMeta> =>
        item.kind === "comment" ||
        (item.kind === "review" && item.body.trim() !== ""),
    ),
  );
  return {
    number,
    items: [
      {
        kind: "opened",
        id: `opened-${number}`,
        actor: str(record(pull.author)?.login),
        at: str(pull.createdAt) ?? new Date().toISOString(),
      },
      ...kept,
    ],
    truncated: items.length > kept.length,
    checks: toChecks(pull.statusCheckRollup),
    fetchedAt: new Date().toISOString(),
  };
}

/**
 * Leave an ordinary comment on a pull request.
 *
 * Not {@link submitReview}: a review carries a verdict that can block a
 * merge, and a comment never does.
 *
 * @throws {@link GitHubError} when the comment is empty or `gh` fails.
 */
export async function addComment(
  ref: RepoRef,
  number: number,
  body: string,
): Promise<void> {
  const text = body.trim();
  if (!text)
    throw new GitHubError("failed", "A comment needs something in it.");
  await gh(
    [
      "pr",
      "comment",
      String(number),
      "--repo",
      repoArg(ref),
      "--body-file",
      "-",
    ],
    { input: text },
  );
}

/** The fields one row of the issue list draws. Shared by `list` and `view`. */
const ISSUE_FIELDS = [
  "number",
  "title",
  "url",
  "state",
  "author",
  "labels",
  "assignees",
  "comments",
  "createdAt",
  "updatedAt",
];

/** A label from `gh`'s `{ name, color }`; null when it has no name. */
function toLabel(value: unknown): IssueLabel | null {
  const row = record(value);
  const name = str(row?.name);
  if (!name) return null;
  const color = str(row?.color)?.replace(/^#/, "") ?? "";
  // ⚠️ The renderer puts this in a style. Anything but six hex digits is grey.
  return { name, color: /^[0-9a-f]{6}$/i.test(color) ? color : "808080" };
}

/**
 * One row of `gh issue list` or `gh issue view` as an issue.
 *
 * `comments` is a count after the list's `--jq`, and the comments themselves
 * from `gh issue view`; both are read.
 *
 * @returns null for a row with no number.
 */
function toIssue(node: Record<string, unknown>): GitHubIssue | null {
  if (typeof node.number !== "number") return null;
  const assignees: GitHubIssue["assignees"] = [];
  for (const entry of list(node.assignees)) {
    const who = toAuthor(entry);
    if (who) assignees.push(who);
  }
  const labels: IssueLabel[] = [];
  for (const entry of list(node.labels)) {
    const label = toLabel(entry);
    if (label) labels.push(label);
  }
  return {
    number: node.number,
    title: str(node.title) ?? "(untitled)",
    url: str(node.url) ?? "",
    state: str(node.state)?.toLowerCase() === "closed" ? "closed" : "open",
    author: toAuthor(node.author),
    labels,
    assignees,
    comments: Array.isArray(node.comments)
      ? node.comments.length
      : num(node.comments),
    createdAt: str(node.createdAt) ?? "",
    updatedAt: str(node.updatedAt) ?? "",
  };
}

/**
 * A repo's open issues, the {@link MAX_ISSUES} most recently updated first.
 *
 * - ⚠️ `--search "sort:updated-desc"`, not only a sort here. `gh issue list`
 *   answers the newest-CREATED fifty, and sorting those would leave out an
 *   old issue that is being argued over today, the one this list is for.
 * - ⚠️ `--jq` turns `comments` into a count inside `gh`. The field is the
 *   comments themselves, up to a hundred per issue with their bodies, and
 *   fifty of those is megabytes of text for one number per row. The count
 *   stops at 100 for the same reason.
 * - Pull requests never appear: `gh issue list` leaves them out.
 *
 * @throws {@link GitHubError} when `gh` fails, including for a repo with
 *   issues turned off, which `gh` refuses in its own words.
 */
export async function fetchIssues(ref: RepoRef): Promise<GitHubIssuesView> {
  const rows = await ghJson(
    [
      "issue",
      "list",
      "--repo",
      repoArg(ref),
      "--state",
      "open",
      "--search",
      "sort:updated-desc",
      "--limit",
      String(MAX_ISSUES),
      "--json",
      ISSUE_FIELDS.join(","),
      "--jq",
      "map(.comments |= length)",
    ],
    { maxBuffer: 64 * 1024 * 1024 },
  );
  const issues: GitHubIssue[] = [];
  for (const entry of list(rows)) {
    const node = record(entry);
    const issue = node ? toIssue(node) : null;
    if (issue) issues.push(issue);
  }
  // The search index can trail an edit by a moment. Sorted again so the order
  // on screen agrees with the times it shows.
  issues.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return {
    repo: ref,
    issues: issues.slice(0, MAX_ISSUES),
    fetchedAt: new Date().toISOString(),
    stale: false,
  };
}

/**
 * One issue with its body and comments, oldest comment first.
 *
 * The issue is read-only (FE-75/D6a); its comments are written through
 * {@link reactTo}, {@link editComment} and {@link deleteComment}.
 *
 * @throws {@link GitHubError} when the issue cannot be read.
 */
export async function fetchIssue(
  ref: RepoRef,
  number: number,
): Promise<GitHubIssueDetail> {
  const data = record(
    await ghJson(
      [
        "issue",
        "view",
        String(number),
        "--repo",
        repoArg(ref),
        "--json",
        [...ISSUE_FIELDS, "body"].join(","),
      ],
      { maxBuffer: 64 * 1024 * 1024 },
    ),
  );
  const issue = data ? toIssue(data) : null;
  if (!data || !issue)
    throw new GitHubError("failed", "The GitHub CLI returned unreadable data.");

  const comments: GitHubIssueComment[] = [];
  for (const entry of list(data.comments)) {
    const row = record(entry);
    const id = str(row?.id);
    if (!row || !id) continue;
    comments.push({
      id,
      author: toAuthor(row.author),
      body: str(row.body) ?? "",
      createdAt: str(row.createdAt) ?? "",
      ...ghMeta(row, false),
    });
  }
  // Stable sort: equal times keep GitHub's own order.
  comments.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  await withViewerMeta(comments);
  return { repo: ref, issue, body: str(data.body) ?? "", comments };
}

/** Whether `value` is one of GitHub's reaction names. */
function isReaction(value: unknown): value is Reaction {
  return REACTIONS.includes(value as Reaction);
}

/**
 * Reactions from `gh`'s or GraphQL's `reactionGroups`, in picker order.
 *
 * `gh` names the count `users.totalCount` and never says who; GraphQL here
 * asks for `reactors.totalCount` and `viewerHasReacted`. Both are read. A
 * group nobody used is dropped.
 */
function toReactions(value: unknown): ReactionCount[] {
  const found = new Map<Reaction, ReactionCount>();
  for (const entry of list(value)) {
    const row = record(entry);
    const content = row?.content;
    if (!row || !isReaction(content)) continue;
    const count = num(
      record(row.reactors)?.totalCount ?? record(row.users)?.totalCount,
    );
    if (count <= 0) continue;
    found.set(content, {
      content,
      count,
      viewerReacted: row.viewerHasReacted === true,
    });
  }
  return REACTIONS.flatMap((content) => found.get(content) ?? []);
}

/**
 * A comment's meta from what `gh pr view` / `gh issue view` printed.
 *
 * The fallback for when the GraphQL read in {@link withViewerMeta} fails:
 * counts without "you reacted", and rights guessed from `viewerDidAuthor`
 * (which reviews do not carry).
 */
function ghMeta(row: Record<string, unknown>, review: boolean): CommentMeta {
  const mine = row.viewerDidAuthor === true;
  return {
    url: str(row.url) ?? "",
    reactions: toReactions(row.reactionGroups),
    viewerCanEdit: mine,
    viewerCanDelete: !review && mine,
  };
}

/** A GitHub node id, as `gh` prints it (`IC_kw…`, `PRR_kw…`). */
const NODE_ID = /^[A-Za-z0-9_=-]{4,200}$/;

/**
 * The fields every comment read and write answers with.
 *
 * Two kinds only: an `IssueComment` (on an issue or a pull request) and a
 * `PullRequestReview`. `repository` is what a write is checked against.
 */
const COMMENT_FIELDS = `
  __typename
  id
  ... on IssueComment {
    body url viewerCanUpdate viewerCanDelete
    repository { nameWithOwner }
    reactionGroups { content viewerHasReacted reactors { totalCount } }
  }
  ... on PullRequestReview {
    body url viewerCanUpdate
    repository { nameWithOwner }
    reactionGroups { content viewerHasReacted reactors { totalCount } }
  }
`;

/** One comment node, read by {@link toCommentNode}. */
interface CommentNode extends CommentUpdate {
  review: boolean;
  /** `owner/name`, as GitHub spells it. */
  repo: string;
}

/** A GraphQL node as a comment; null for anything else. */
function toCommentNode(value: unknown): CommentNode | null {
  const node = record(value);
  const id = str(node?.id);
  const type = str(node?.__typename);
  if (!node || !id) return null;
  if (type !== "IssueComment" && type !== "PullRequestReview") return null;
  const review = type === "PullRequestReview";
  return {
    id,
    review,
    repo: str(record(node.repository)?.nameWithOwner) ?? "",
    body: str(node.body) ?? "",
    url: str(node.url) ?? "",
    reactions: toReactions(node.reactionGroups),
    viewerCanEdit: node.viewerCanUpdate === true,
    // GitHub deletes only a pending review; a shown one never is.
    viewerCanDelete: !review && node.viewerCanDelete === true,
  };
}

/**
 * Run one GraphQL document through `gh api graphql`.
 *
 * Query and variables go in on stdin as one JSON body, so a comment's text is
 * never an argument.
 *
 * @returns `data`, the part a caller reads.
 * @throws {@link GitHubError} when `gh` fails or GraphQL answers errors.
 */
async function graphql(
  query: string,
  variables: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const out = record(
    await ghJson(["api", "graphql", "--input", "-"], {
      input: JSON.stringify({ query, variables }),
    }),
  );
  const data = record(out?.data);
  if (!data)
    throw new GitHubError("failed", "The GitHub CLI returned unreadable data.");
  return data;
}

/**
 * Fill in what `gh`'s own fields cannot say: whether the viewer reacted, may
 * edit or may delete, and a review's link. Changes `items` in place.
 *
 * - One `nodes` query per hundred comments, GitHub's cap per call.
 * - ⚠️ Best effort. A failure keeps {@link ghMeta}'s guess: a page that
 *   cannot show "you reacted" still shows the comments.
 */
async function withViewerMeta(
  items: ({ id: string } & CommentMeta)[],
): Promise<void> {
  for (let start = 0; start < items.length; start += 100) {
    const batch = items.slice(start, start + 100);
    try {
      const data = await graphql(
        `query($ids: [ID!]!) { nodes(ids: $ids) { ${COMMENT_FIELDS} } }`,
        { ids: batch.map((item) => item.id) },
      );
      const byId = new Map<string, CommentNode>();
      for (const entry of list(data.nodes)) {
        const node = toCommentNode(entry);
        if (node) byId.set(node.id, node);
      }
      for (const item of batch) {
        const node = byId.get(item.id);
        if (!node) continue;
        item.url = node.url || item.url;
        item.reactions = node.reactions;
        item.viewerCanEdit = node.viewerCanEdit;
        item.viewerCanDelete = node.viewerCanDelete;
      }
    } catch {
      return;
    }
  }
}

/** The fields of a {@link CommentNode} a renderer may see. */
function toUpdate(node: CommentNode): CommentUpdate {
  const { review: _review, repo: _repo, ...update } = node;
  return update;
}

/**
 * Read one comment and check it is in `ref`.
 *
 * NOTE: Every write starts here. The renderer names a node id, and an id
 * names a comment anywhere the login can reach; the project's repo is the
 * only one a write here may touch.
 *
 * @throws {@link GitHubError} when the id is malformed, gone, not a comment
 *   or in another repo.
 */
async function commentIn(ref: RepoRef, id: string): Promise<CommentNode> {
  if (!NODE_ID.test(id))
    throw new GitHubError("failed", "That is not a GitHub comment.");
  const data = await graphql(
    `query($id: ID!) { node(id: $id) { ${COMMENT_FIELDS} } }`,
    { id },
  );
  const node = toCommentNode(data.node);
  if (!node)
    throw new GitHubError("not-found", "That comment no longer exists.");
  if (!same(node.repo, repoArg(ref)))
    throw new GitHubError(
      "forbidden",
      "That comment is not in this project's repository.",
    );
  return node;
}

/**
 * Add or take back the viewer's reaction on a comment or a review.
 *
 * @returns The comment after the write, read in the same request.
 * @throws {@link GitHubError} when the comment is not in `ref` or `gh` fails.
 */
export async function reactTo(
  ref: RepoRef,
  id: string,
  content: Reaction,
  on: boolean,
): Promise<CommentUpdate> {
  if (!isReaction(content))
    throw new GitHubError("failed", "That is not a GitHub reaction.");
  await commentIn(ref, id);
  const field = on ? "addReaction" : "removeReaction";
  const data = await graphql(
    `mutation($id: ID!, $content: ReactionContent!) {
      ${field}(input: { subjectId: $id, content: $content }) {
        subject { ${COMMENT_FIELDS} }
      }
    }`,
    { id, content },
  );
  const node = toCommentNode(record(data[field])?.subject);
  if (!node)
    throw new GitHubError("failed", "The GitHub CLI returned unreadable data.");
  return toUpdate(node);
}

/**
 * Replace the text of a comment or of a submitted review.
 *
 * @throws {@link GitHubError} when the text is empty, the comment is not in
 *   `ref`, or `gh` fails (including when the login may not edit it).
 */
export async function editComment(
  ref: RepoRef,
  id: string,
  body: string,
): Promise<CommentUpdate> {
  const text = body.trim();
  if (!text)
    throw new GitHubError("failed", "A comment needs something in it.");
  const target = await commentIn(ref, id);
  const [field, input, result] = target.review
    ? ["updatePullRequestReview", "pullRequestReviewId", "pullRequestReview"]
    : ["updateIssueComment", "id", "issueComment"];
  const data = await graphql(
    `mutation($id: ID!, $body: String!) {
      ${field}(input: { ${input}: $id, body: $body }) {
        ${result} { ${COMMENT_FIELDS} }
      }
    }`,
    { id, body: text },
  );
  const node = toCommentNode(record(data[field])?.[result]);
  if (!node)
    throw new GitHubError("failed", "The GitHub CLI returned unreadable data.");
  return toUpdate(node);
}

/**
 * Delete a comment on an issue or a pull request.
 *
 * @throws {@link GitHubError} for a review (GitHub deletes only pending
 *   ones), a comment outside `ref`, or a `gh` failure.
 */
export async function deleteComment(ref: RepoRef, id: string): Promise<void> {
  const target = await commentIn(ref, id);
  if (target.review)
    throw new GitHubError(
      "forbidden",
      "A submitted review cannot be deleted. Edit its text instead.",
    );
  await graphql(
    `mutation($id: ID!) {
      deleteIssueComment(input: { id: $id }) { clientMutationId }
    }`,
    { id },
  );
}
