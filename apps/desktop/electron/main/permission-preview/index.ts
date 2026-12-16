// FE-235: the preview behind a Bash permission card's Files block.
//
// Read-only. For each plain `git add` step of the card's command it runs, with
// a fixed argv through `git/runner.ts` (no shell, `--literal-pathspecs`, no
// hooks, no optional locks, 1.5 s each):
//   git diff --no-ext-diff --no-textconv --relative --numstat -z HEAD [-- <paths>]
//   git ls-files --others --exclude-standard -z [-- <paths>]   (not for `-u`)
//   git rev-parse --show-prefix                                (for `-A`)
// in the card's own folder. Any failure answers nothing for that step and the
// card shows its plain path list; it never delays or changes Allow and Deny.
//
// NOTE: A repository with no HEAD (before its first commit) makes the diff
// fail, so it gets no preview on purpose: there is nothing to count against.
//
// NOTE: Not in `permissions/`: this decides nothing. The paths come from the
// card's own command, which main re-parses here with the shared parser, never
// from the page.
import { isAbsolute, relative, resolve, sep } from "node:path";
import {
  type AddTarget,
  displayCommand,
} from "../../../shared/command-display";
import {
  type AddPreview,
  type PermissionPreview,
  type PreviewFile,
  permissionPreviewChannels,
} from "../../../shared/permission-preview";
import type { PendingPermissionCard } from "../conversation";
import { gitRead } from "../git/runner";
import { trustState } from "../git/trust-gate";
import { handle } from "../ipc";
import { arity, id } from "../ipc-args";

export interface PermissionPreviewDeps {
  /** A card a conversation shows now (`conversation.pendingPermission`). */
  pendingPermission: (
    project: unknown,
    conversation: unknown,
    id: string,
  ) => Promise<PendingPermissionCard | null>;
}

const TIMEOUT = 1500;
/** Files listed for one step; the rest is counted. */
const MAX_FILES = 300;
/** Paths a step may name before it is not previewed. */
const MAX_PATHS = 50;
const MAX_OUTPUT = 4 * 1024 * 1024;

/**
 * The paths as git pathspecs inside `folder`, or null when one is not a plain
 * relative path inside it: starts with `-`, has a NUL, or resolves outside.
 */
function pathspecs(folder: string, paths: string[]): string[] | null {
  if (!paths.length || paths.length > MAX_PATHS) return null;
  const out: string[] = [];
  for (const path of paths) {
    if (!path || path.startsWith("-") || path.includes("\0")) return null;
    const inside = relative(folder, resolve(folder, path));
    if (inside === ".." || inside.startsWith(`..${sep}`) || isAbsolute(inside))
      return null;
    out.push(inside === "" ? "." : inside.split(sep).join("/"));
  }
  return out;
}

/** `--numstat -z` into counts by path; a rename's new name wins. */
function parseNumstat(raw: string): Map<string, PreviewFile> {
  const map = new Map<string, PreviewFile>();
  const tokens = raw.split("\0");
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (!token) continue;
    const [add, del, path] = token.split("\t");
    let name = path ?? "";
    if (name === "") {
      i++;
      name = tokens[++i] ?? "";
    }
    if (!name) continue;
    const binary = add === "-" && del === "-";
    map.set(name, {
      path: name,
      state: binary ? "binary" : "modified",
      additions: binary ? 0 : Number(add) || 0,
      deletions: binary ? 0 : Number(del) || 0,
    });
  }
  return map;
}

async function previewOf(
  folder: string,
  target: AddTarget,
): Promise<AddPreview | null> {
  if (target.kind === "glob") return null;
  const all = target.kind === "all";
  const specs = all ? [] : pathspecs(folder, target.paths);
  if (specs === null) return null;
  const options = { timeout: TIMEOUT, maxBuffer: MAX_OUTPUT };
  // `-A` with no path adds the whole repository, not this folder: from a
  // subfolder the preview would show the wrong set, so there is none.
  if (all) {
    const prefix = await gitRead(
      folder,
      ["rev-parse", "--show-prefix"],
      options,
    );
    if (prefix.stdout.trim() !== "") return null;
  }
  const tail = specs.length ? ["--", ...specs] : [];
  const [tracked, untracked] = await Promise.all([
    // `--relative`: paths come back relative to this folder, as the
    // pathspecs and `ls-files` have them, and only this folder's.
    gitRead(
      folder,
      [
        "diff",
        "--no-ext-diff",
        "--no-textconv",
        "--relative",
        "--numstat",
        "-z",
        "HEAD",
        ...tail,
      ],
      options,
    ),
    // `git add -u` never stages an untracked file.
    target.update
      ? Promise.resolve({ stdout: "" })
      : gitRead(
          folder,
          ["ls-files", "--others", "--exclude-standard", "-z", ...tail],
          options,
        ),
  ]);
  const files = parseNumstat(tracked.stdout);
  for (const path of untracked.stdout.split("\0")) {
    if (path && !files.has(path))
      files.set(path, { path, state: "new", additions: 0, deletions: 0 });
  }
  // A named path that changes nothing is still listed: it is what runs.
  // Matched on the same normalised pathspecs git was given, so `./a` and
  // `src/../a` are the file `a`.
  for (const spec of specs) {
    const clean = spec === "." ? "" : spec.replace(/\/+$/, "");
    const covered =
      clean === "" ||
      [...files.keys()].some(
        (name) => name === clean || name.startsWith(`${clean}/`),
      );
    if (!covered)
      files.set(clean, {
        path: clean,
        state: "none",
        additions: 0,
        deletions: 0,
      });
  }
  const list = [...files.values()].sort((a, b) => a.path.localeCompare(b.path));
  return {
    all,
    files: list.slice(0, MAX_FILES),
    more: Math.max(0, list.length - MAX_FILES),
  };
}

/**
 * What a pending card's `git add` steps would stage, by the step's offset in
 * the command; null for a card that is no Claude Bash card, has no plain
 * `git add`, or whose folder git settings could run a program.
 *
 * NOTE: One body for the page's IPC and the mobile gateway, so a phone sees
 * what the Mac shows and neither names a path.
 */
export async function addsOfCard(
  card: PendingPermissionCard | null,
): Promise<PermissionPreview | null> {
  if (card?.agent !== "claude" || card.request.tool !== "Bash") return null;
  let command: unknown;
  try {
    command = (JSON.parse(card.request.input) as { command?: unknown }).command;
  } catch {
    return null;
  }
  if (typeof command !== "string") return null;
  const shown = displayCommand(command);
  if (!shown.ok) return null;
  const adds = shown.steps.filter((step) => step.add);
  if (!adds.length) return null;
  // NOTE: Load-bearing, not redundant with `gitRead`'s own flags.
  // `git diff HEAD` runs a `filter.<name>.clean` command that
  // `.gitattributes` names, and `--no-ext-diff --no-textconv` do not stop
  // it. A repo-local filter in the git config is what makes the repo
  // risky here, so such a repo gets no preview. A folder whose git
  // settings could run a program is not read without the user's say-so;
  // this never asks.
  const trust = await trustState(card.folder);
  if (trust.state !== "safe" && trust.state !== "allowed") return null;
  const out: PermissionPreview = {};
  await Promise.all(
    adds.map(async (step) => {
      // `step.add` only: the parser leaves it off a step after a `cd`,
      // whose paths are not this folder's. Never re-derive it from text.
      const target = step.add;
      if (!target) return;
      try {
        const preview = await previewOf(card.folder, target);
        if (preview) out[step.start] = preview;
      } catch {
        // No preview for this step: its plain path list shows.
      }
    }),
  );
  return Object.keys(out).length ? out : null;
}

export function registerPermissionPreview(
  devUrl: string | undefined,
  deps: PermissionPreviewDeps,
): void {
  handle(
    permissionPreviewChannels.adds,
    devUrl,
    async (args): Promise<PermissionPreview | null> => {
      const [project, conversation, requestId] = arity(
        args,
        3,
        "A project, a conversation and a request are required",
      );
      return addsOfCard(
        await deps.pendingPermission(project, conversation, id(requestId)),
      );
    },
  );
}
