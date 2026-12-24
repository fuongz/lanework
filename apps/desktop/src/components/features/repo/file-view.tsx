// The editor side of Repository › Files: tabs, the open file's header, and
// the file itself. A text file is editable (`file-editor.tsx`, loaded on
// demand); images, binaries and files too large stay read-only.
import {
  Alert02Icon,
  FileViewIcon,
  UndoIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { cn } from "cn";
import { lazy, type ReactNode, Suspense, useMemo, useState } from "react";
import { isOpenableUrl } from "#/../shared/conversation";
import {
  type LinkRenderer,
  MarkdownBody,
} from "#/components/shared/common/markdown-body";
import {
  FloatingFoot,
  FOOT_BAR,
  FOOT_BAR_PANE,
  FOOT_BAR_PANE_PX,
  FOOT_SPACE,
} from "#/components/shared/conversation/floating-foot";
import { DocumentSkeleton } from "#/components/shared/loading/skeletons";
import { RepoMessage } from "#/components/shared/repo/repo-empty";
import { Alert, AlertDescription, AlertTitle } from "#/components/ui/alert";
import { Button } from "#/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "#/components/ui/tooltip";
import { fileSize } from "#/lib/file-size";
import { resolveRepoLink } from "#/lib/repo-link";
import { desktopSurface } from "#/server/desktop";
import { isMarkdown, useFiles } from "#/stores/files";
import { notify } from "#/stores/notify";
import type {
  WorktreeFile,
  WorktreeFileStatus,
} from "../../../../shared/worktree";
import { FileCrumbs } from "./file-crumbs";

const STATUS_LETTER: Record<WorktreeFileStatus, string> = {
  added: "A",
  modified: "M",
  deleted: "D",
  renamed: "R",
  untracked: "U",
  conflicted: "!",
};

const STATUS_TONE: Record<WorktreeFileStatus, string> = {
  added: "text-emerald-600 dark:text-emerald-400",
  modified: "text-amber-600 dark:text-amber-400",
  deleted: "text-rose-600 dark:text-rose-400",
  renamed: "text-violet-600 dark:text-violet-400",
  untracked: "text-emerald-600 dark:text-emerald-400",
  conflicted: "text-rose-600 dark:text-rose-400",
};

/** The editor's code, fetched the first time a text file opens. */
const FileEditor = lazy(() =>
  import("./file-editor").then((module) => ({ default: module.FileEditor })),
);

function basename(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

function FileHeader({
  path,
  status,
  markdown,
  size,
  floating,
}: {
  path: string;
  status: WorktreeFileStatus | undefined;
  markdown: boolean;
  /** The file's size on disk, in bytes; null until it is read. */
  size: number | null;
  /** Over the foot of the file, not a row above it. */
  floating: boolean;
}) {
  const rendered = useFiles((state) => state.rendered[path] === true);
  const toggleRendered = useFiles((state) => state.toggleRendered);
  const dirty = useFiles((state) => state.buffers[path]?.dirty === true);
  const revert = useFiles((state) => state.revert);

  return (
    <div
      className={
        floating
          ? cn(FOOT_BAR, "gap-2")
          : "border-editor-rule flex h-9 shrink-0 items-center gap-2 border-b px-3"
      }
    >
      <nav
        aria-label="File path"
        className="text-muted-foreground flex min-w-0 flex-1 items-center gap-1 text-xs"
      >
        <FileCrumbs path={path} pin={floating} />
        {status && (
          <Tooltip>
            <TooltipTrigger
              render={
                <span
                  className={cn("shrink-0 font-medium", STATUS_TONE[status])}
                />
              }
            >
              {STATUS_LETTER[status]}
            </TooltipTrigger>
            <TooltipContent className="capitalize">{status}</TooltipContent>
          </Tooltip>
        )}
      </nav>
      {dirty && (
        <Tooltip>
          <TooltipTrigger
            render={
              <Button variant="ghost" size="sm" onClick={() => revert(path)} />
            }
          >
            <HugeiconsIcon
              icon={UndoIcon}
              strokeWidth={1.8}
              aria-hidden="true"
            />
            Revert File
          </TooltipTrigger>
          <TooltipContent>Drop the unsaved edits</TooltipContent>
        </Tooltip>
      )}
      {/* Reveal, Copy Path and the file's changes live in the tree's menu;
          the header keeps what acts on the view. */}
      {markdown && (
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="Preview"
                aria-pressed={rendered}
                onClick={() => toggleRendered(path)}
                className={cn(rendered && "bg-accent text-accent-foreground")}
              />
            }
          >
            <HugeiconsIcon
              icon={FileViewIcon}
              strokeWidth={1.8}
              aria-hidden="true"
            />
          </TooltipTrigger>
          <TooltipContent>
            {rendered ? "Show the source" : "Preview the Markdown"}
          </TooltipContent>
        </Tooltip>
      )}
      {size !== null && (
        <span className="text-muted-foreground shrink-0 text-xs tabular-nums">
          {fileSize(size)}
        </span>
      )}
    </div>
  );
}

/**
 * Why the edits and the disk disagree, above the editor, with the two ways
 * out: take the disk's text, or write the edits over it.
 */
function ConflictBanner({ path }: { path: string }) {
  const conflict = useFiles((state) => state.buffers[path]?.conflict ?? null);
  const saving = useFiles((state) => state.buffers[path]?.saving === true);
  const reload = useFiles((state) => state.reload);
  const overwrite = useFiles((state) => state.overwrite);
  if (!conflict) return null;
  const copy =
    conflict.kind === "changed"
      ? {
          title: "Changed on disk",
          description:
            "Another program changed this file after it was opened. Reload takes its version and drops your edits; Overwrite saves yours over it.",
        }
      : conflict.kind === "missing"
        ? {
            title: "Deleted on disk",
            description:
              "The file was moved or deleted after it was opened. Overwrite saves your edits as a new file at this path.",
          }
        : { title: "Not saved", description: conflict.message };
  return (
    <div className="border-border shrink-0 border-b p-2">
      <Alert className="flex items-start gap-2">
        <HugeiconsIcon
          icon={Alert02Icon}
          strokeWidth={1.8}
          aria-hidden="true"
          className="mt-0.5 size-3.5 shrink-0 text-amber-600 dark:text-amber-400"
        />
        <div className="min-w-0 flex-1">
          <AlertTitle>{copy.title}</AlertTitle>
          <AlertDescription>{copy.description}</AlertDescription>
        </div>
        <div className="flex shrink-0 items-center gap-1.5 self-center">
          <Button
            variant="outline"
            size="sm"
            disabled={saving}
            onClick={() => void reload(path)}
          >
            Reload
          </Button>
          <Button
            variant="default"
            size="sm"
            disabled={saving}
            onClick={() => void overwrite(path)}
          >
            {saving ? "Saving…" : "Overwrite"}
          </Button>
        </div>
      </Alert>
    </div>
  );
}

/**
 * An image, whole, on a checkerboard so a transparent PNG still has edges.
 *
 * Its natural size and weight go underneath, as an editor's preview shows.
 */
function ImageBody({
  path,
  url,
  size,
}: {
  path: string;
  url: string;
  size: number;
}) {
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null);
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 overflow-auto p-6 pb-[calc(var(--chat-foot,0px)+1.5rem)]">
      <img
        src={url}
        alt={basename(path)}
        onLoad={(event) =>
          setNatural({
            w: event.currentTarget.naturalWidth,
            h: event.currentTarget.naturalHeight,
          })
        }
        className="max-h-full min-h-0 max-w-full rounded-md object-contain [background:repeating-conic-gradient(var(--color-muted)_0_25%,transparent_0_50%)_0_0/16px_16px]"
      />
      <p className="text-muted-foreground flex shrink-0 gap-3 text-xs tabular-nums">
        {natural && (
          <span>
            {natural.w} × {natural.h}
          </span>
        )}
        <span>{fileSize(size)}</span>
      </p>
    </div>
  );
}

/**
 * A link in the open Markdown file that names a file in the repository.
 *
 * Whether the target exists is asked when it is pressed, not while the page is
 * drawn: a missing file turns the link muted and says so in a toast.
 */
function FileLink({
  text,
  path,
  line,
}: {
  text: string;
  path: string;
  line?: number;
}) {
  const [missing, setMissing] = useState(false);

  const open = async () => {
    const { slug, folder, views, openFile } = useFiles.getState();
    if (!slug) return;
    const known = views[path];
    if (known && known.kind !== "missing") {
      openFile(path, true, line);
      return;
    }
    try {
      const view = await desktopSurface("worktree").view(slug, path, folder);
      if (view.kind === "missing") {
        setMissing(true);
        notify("error", "File not found", { description: path });
        return;
      }
    } catch {
      // A read that failed is the viewer's to report once the file opens.
    }
    openFile(path, true, line);
  };

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            onClick={() => void open()}
            className={cn(
              "cursor-pointer text-left underline underline-offset-2",
              missing
                ? "text-muted-foreground decoration-muted-foreground/50 decoration-dotted"
                : "text-accent-brand decoration-accent-brand/40 hover:decoration-accent-brand",
            )}
          />
        }
      >
        {text}
      </TooltipTrigger>
      <TooltipContent>
        {missing ? `${path} was not found` : `Open ${path}`}
        {line ? `, line ${line}` : ""}
      </TooltipContent>
    </Tooltip>
  );
}

/** The links of the Markdown file open at `from`. */
function useFileLinks(from: string): LinkRenderer {
  return useMemo<LinkRenderer>(
    () => (span) => {
      const target = resolveRepoLink(span.href, from);
      if (target.kind === "web") {
        if (!isOpenableUrl(target.url)) return span.text;
        return (
          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  onClick={() =>
                    void window.desktop?.conversation
                      .openLink(target.url)
                      .catch(() => {
                        // Main refused the address; there is nothing to open.
                      })
                  }
                  className="text-accent-brand decoration-accent-brand/40 hover:decoration-accent-brand cursor-pointer text-left underline underline-offset-2"
                />
              }
            >
              {span.text}
            </TooltipTrigger>
            <TooltipContent>{target.url}</TooltipContent>
          </Tooltip>
        );
      }
      if (target.kind === "plain") return span.text;
      return (
        <FileLink text={span.text} path={target.path} line={target.line} />
      );
    },
    [from],
  );
}

export function FileView({
  slug,
  changes,
  floating = false,
  pinned,
}: {
  slug: string;
  changes: WorktreeFile[];
  /** Alone in the side panel: its path and size float over its foot. */
  floating?: boolean;
  /** Shown instead of the store's active file. */
  pinned?: string;
}) {
  const storeActive = useFiles((state) => state.active);
  const active = pinned ?? storeActive;
  const view = useFiles((state) => (active ? state.views[active] : undefined));
  const failed = useFiles((state) =>
    active ? state.viewErrors[active] : undefined,
  );
  const rendered = useFiles((state) =>
    active ? state.rendered[active] === true : false,
  );
  const slugNow = useFiles((state) => state.slug);
  const folder = useFiles((state) => state.folder);
  // The live buffer: Preview renders the edits, not the file on disk.
  const bufferText = useFiles((state) =>
    active ? state.buffers[active]?.text : undefined,
  );

  const link = useFileLinks(active ?? "");

  if (!active)
    return (
      <RepoMessage
        title="No file open"
        description="Pick a file in the tree, or press ⌘P to find one by name."
      />
    );

  const markdown = isMarkdown(active);
  const status = changes.find((file) => file.path === active)?.status;

  let body: ReactNode;
  if (failed)
    body = (
      <RepoMessage title="This file could not be read" description={failed} />
    );
  else if (!view) body = <DocumentSkeleton label="Reading the file" code />;
  else if (view.kind === "missing")
    body = (
      <RepoMessage
        title="The file is gone"
        description="It was moved or deleted since the tree was read."
      />
    );
  else if (view.kind === "image")
    body = <ImageBody path={active} url={view.url} size={view.size} />;
  else if (view.kind === "binary")
    body = (
      <RepoMessage
        title="Binary file"
        description={`${fileSize(view.size)} — there is no text to show.`}
      />
    );
  else if (view.kind === "too-large")
    body = (
      <RepoMessage
        title="Too large to show"
        description={`${fileSize(view.size)}. Files over 2 MB open in your editor, not here.`}
      />
    );
  else if (markdown && rendered)
    body = (
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-3xl px-8 py-6">
          <MarkdownBody
            source={bufferText ?? view.text}
            link={link}
            empty="This file is empty."
          />
        </div>
        {floating && <div aria-hidden="true" className={FOOT_SPACE} />}
      </div>
    );
  else if (bufferText === undefined)
    body = <DocumentSkeleton label="Reading the file" code />;
  else if (pinned && pinned === storeActive)
    // Two editors on one buffer would each save over what the other typed.
    body = (
      <RepoMessage
        title="Open on the Files page"
        description="Edit it there. It comes back here when that page shows another file."
      />
    );
  else {
    // NOTE: The side panel's editor has a key of its own. Pierre throws when
    // two editors hold one key, and the panel's and the Files page's can
    // overlap for a moment while the route changes.
    const editKey = `${floating ? "pane:" : ""}${slugNow ?? slug}#${folder}:${active}`;
    body = (
      <Suspense fallback={<DocumentSkeleton label="Opening the editor" code />}>
        <FileEditor
          key={editKey}
          editKey={editKey}
          path={active}
          footSpace={floating ? FOOT_BAR_PANE_PX : 0}
        />
      </Suspense>
    );
  }

  const header = (
    <FileHeader
      path={active}
      status={status}
      markdown={markdown && view?.kind === "text"}
      size={view && view.kind !== "missing" ? view.size : null}
      floating={floating}
    />
  );

  return (
    <div className="bg-editor relative flex min-h-0 min-w-0 flex-1 flex-col">
      {!floating && header}
      {view?.kind === "text" && <ConflictBanner path={active} />}
      {body}
      {floating && <FloatingFoot {...FOOT_BAR_PANE}>{header}</FloatingFoot>}
    </div>
  );
}
