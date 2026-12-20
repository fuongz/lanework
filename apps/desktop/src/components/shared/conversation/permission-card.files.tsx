// FE-235: the "Files" block of a Bash card's `git add` step: the paths it
// names as the Changes list draws them (same tree, marks and +N −N), with
// counts read by a read-only preview. Display only: the step's own text
// stays above it, and a preview that does not arrive leaves the plain paths.
import {
  ArrowRight01Icon,
  Folder01Icon,
  FolderOpenIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useEffect, useMemo, useState } from "react";
import type { AddTarget } from "#/../shared/command-display";
import type {
  AddPreview,
  PermissionPreview,
  PreviewFile,
} from "#/../shared/permission-preview";
import { FileTypeIcon } from "#/components/shared/diff/diff-icons";
import { splitPath } from "#/components/shared/diff/patch-view-file-header.utils";
import { Counts } from "#/components/shared/repo/change-counts";
import {
  buildTree,
  type Folder,
  INDENT,
  MARK,
  visibleRows,
} from "#/components/shared/repo/file-tree";
import { cn } from "#/lib/utils";
import { findDesktopSurface } from "#/server/desktop";

/** Where a card's preview is read: its project, conversation and request. */
export interface PreviewSource {
  project: string;
  conversation: string;
  requestId: string;
}

/**
 * The preview main reads for this card, once: null until it arrives, and
 * for good when it fails, so the plain path list stays.
 */
export function usePermissionPreview(
  source: PreviewSource | null,
  wanted: boolean,
): PermissionPreview | null {
  const [preview, setPreview] = useState<PermissionPreview | null>(null);
  const project = source?.project;
  const conversation = source?.conversation;
  const requestId = source?.requestId;
  useEffect(() => {
    if (!wanted || !project || !conversation || !requestId) return;
    let gone = false;
    findDesktopSurface("permissionPreview")
      ?.adds(project, conversation, requestId)
      .then((answer) => {
        if (!gone) setPreview(answer);
      })
      .catch(() => {});
    return () => {
      gone = true;
    };
  }, [wanted, project, conversation, requestId]);
  return preview;
}

/** A preview's file, or a path listed with nothing known about it. */
type RowFile = Omit<PreviewFile, "state"> & {
  state: PreviewFile["state"] | "plain";
};

const STATE_MARK = {
  modified: MARK.modified,
  binary: MARK.modified,
  new: MARK.untracked,
} as const;

function Row({
  file,
  depth,
  gutter,
}: {
  file: RowFile;
  depth: number;
  /** Room for the folders' chevrons, so files line up with folder icons. */
  gutter: boolean;
}) {
  const { name } = splitPath(file.path);
  const mark =
    file.state === "none" || file.state === "plain"
      ? null
      : STATE_MARK[file.state];
  return (
    <div
      className="flex h-[22px] min-w-0 items-center gap-[5px] text-xs"
      style={{ paddingLeft: depth * INDENT + (gutter ? 17 : 4) }}
    >
      <FileTypeIcon path={file.path} className="size-3.5 shrink-0" />
      <span className="min-w-0 truncate">{name}</span>
      {mark && (
        <span
          className={`shrink-0 font-mono text-[length:calc(10px*var(--lw-font-scale,1))] font-semibold ${mark.tone}`}
        >
          {mark.letter}
        </span>
      )}
      <span className="ml-auto" />
      {file.state === "new" && (
        <span className="text-muted-foreground shrink-0 text-[length:calc(11px*var(--lw-font-scale,1))]">
          new
        </span>
      )}
      {file.state === "binary" && (
        <span className="text-muted-foreground shrink-0 text-[length:calc(11px*var(--lw-font-scale,1))]">
          binary
        </span>
      )}
      {file.state === "none" && (
        <span className="text-muted-foreground shrink-0 text-[length:calc(11px*var(--lw-font-scale,1))]">
          no changes
        </span>
      )}
      {file.state === "modified" && (
        <Counts additions={file.additions} deletions={file.deletions} />
      )}
    </div>
  );
}

/**
 * What a step does beyond its plain form, as small labels in a block's
 * header: the step's own line is not drawn, so a flag must not vanish with it.
 */
export function FlagLabels({ flags }: { flags: string[] }) {
  return flags.map((flag) => (
    <span
      key={flag}
      className="bg-foreground/[0.07] text-foreground/80 rounded px-1.5 py-px font-mono text-[length:calc(10px*var(--lw-font-scale,1))] font-normal"
    >
      {flag}
    </span>
  ));
}

/**
 * A folder row: a chevron, its icon and name, and what is under it, summed,
 * so a collapsed folder still tells its story. The whole row is the button.
 */
function FolderRow({
  folder,
  depth,
  shut,
  counted,
  onToggle,
}: {
  folder: Folder<RowFile>;
  depth: number;
  shut: boolean;
  /** Whether lines were counted: without a preview there is nothing to sum. */
  counted: boolean;
  onToggle: () => void;
}) {
  let additions = 0;
  let deletions = 0;
  let fresh = 0;
  for (const file of folder.files) {
    additions += file.additions;
    deletions += file.deletions;
    if (file.state === "new") fresh++;
  }
  return (
    <button
      type="button"
      aria-expanded={!shut}
      aria-label={`${shut ? "Expand" : "Collapse"} ${folder.path}`}
      onClick={onToggle}
      style={{ paddingLeft: depth * INDENT }}
      className="hover:bg-foreground/[0.04] focus-visible:ring-accent-brand flex h-[22px] w-full min-w-0 items-center gap-[5px] rounded pr-1.5 text-left text-xs outline-none focus-visible:ring-2 focus-visible:ring-inset"
    >
      <HugeiconsIcon
        icon={ArrowRight01Icon}
        className={cn(
          "text-muted-foreground size-3 shrink-0 transition-transform motion-reduce:transition-none",
          !shut && "rotate-90",
        )}
        strokeWidth={2}
        aria-hidden="true"
      />
      <HugeiconsIcon
        icon={shut ? Folder01Icon : FolderOpenIcon}
        className="text-muted-foreground size-3.5 shrink-0"
        strokeWidth={1.5}
        aria-hidden="true"
      />
      <span className="text-muted-foreground min-w-0 truncate">
        {folder.name}
      </span>
      <span className="ml-auto" />
      {counted && fresh > 0 && (
        <span className="text-muted-foreground shrink-0 text-[length:calc(11px*var(--lw-font-scale,1))] tabular-nums">
          {fresh} new
        </span>
      )}
      {counted && <Counts additions={additions} deletions={deletions} />}
    </button>
  );
}

/**
 * What a `git add` stages. `preview` is main's answer for the step, or null:
 * then a literal path list, and for `.` or `-A` a line saying so.
 */
export function FilesBlock({
  target,
  preview,
  flags,
  capped = true,
}: {
  target: AddTarget;
  preview: AddPreview | null;
  /** What the add does beyond naming paths: force (-f), all (-A)… */
  flags: string[];
  /** Scrolls inside itself: off when the whole command body scrolls. */
  capped?: boolean;
}) {
  const files = useMemo<RowFile[]>(() => {
    if (preview) return preview.files;
    if (target.kind === "all") return [];
    return target.paths.map((path) => ({
      path: path.replace(/^\.\//, ""),
      state: "plain" as const,
      additions: 0,
      deletions: 0,
    }));
  }, [preview, target]);
  const tree = useMemo(() => buildTree(files), [files]);
  // Every folder starts collapsed; what the reader opens is this prompt's.
  const [open, setOpen] = useState<Set<string>>(() => new Set());
  const rows = useMemo(() => {
    const shut = new Set<string>();
    const walk = (nodes: typeof tree) => {
      for (const node of nodes) {
        if (node.kind !== "folder") continue;
        if (!open.has(node.path)) shut.add(node.path);
        walk(node.children);
      }
    };
    walk(tree);
    return visibleRows(tree, shut).map((row) => ({
      ...row,
      shut: row.kind === "folder" && shut.has(row.folder.path),
    }));
  }, [tree, open]);
  const toggle = (path: string) =>
    setOpen((was) => {
      const next = new Set(was);
      if (!next.delete(path)) next.add(path);
      return next;
    });
  const all = target.kind === "all";
  const totals = useMemo(
    () =>
      files.reduce(
        (sum, file) => ({
          additions: sum.additions + file.additions,
          deletions: sum.deletions + file.deletions,
        }),
        { additions: 0, deletions: 0 },
      ),
    [files],
  );
  return (
    // No box: the tree sits on the card, inset like the Commit message
    // block's text (ps-2.5/pe-2.5) so the two line up.
    <div className="px-2.5">
      <div className="text-muted-foreground flex items-center gap-2 pb-1 font-sans text-[length:calc(11px*var(--lw-font-scale,1))] font-medium">
        Files
        {all && <span className="font-normal">All changes</span>}
        <FlagLabels flags={flags} />
        <span className="ml-auto" />
        {preview && (
          <Counts additions={totals.additions} deletions={totals.deletions} />
        )}
      </div>
      {/* A long list scrolls inside the block, like the message below it. */}
      <div
        className={cn(
          "-ms-1 font-sans",
          capped && "max-h-[min(14rem,25vh)] overflow-y-auto",
        )}
      >
        {rows.map((row) =>
          row.kind === "folder" ? (
            <FolderRow
              key={`d:${row.folder.path}`}
              folder={row.folder}
              depth={row.depth}
              shut={row.shut}
              counted={preview !== null}
              onToggle={() => toggle(row.folder.path)}
            />
          ) : (
            <Row
              key={`f:${row.file.path}`}
              file={row.file}
              depth={row.depth}
              gutter={tree.some((node) => node.kind === "folder")}
            />
          ),
        )}
        {!files.length && (
          <p className="text-muted-foreground px-1 py-0.5 text-xs">
            {all
              ? preview
                ? "Nothing to add."
                : "Every change in the folder."
              : "Nothing to add."}
          </p>
        )}
        {preview && preview.more > 0 && (
          <p className="text-muted-foreground px-1 py-0.5 text-xs">
            and {preview.more.toLocaleString()} more
          </p>
        )}
      </div>
    </div>
  );
}
