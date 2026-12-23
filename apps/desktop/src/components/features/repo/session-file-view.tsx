// A file of a conversation's own worktree (a routine run's, an orchestration
// worker's), read only, in the side panel (FE-257/D4a). Files shows the
// linked folders only, so this is the worktree's copy, not the linked
// folder's, and nothing here writes.
import type { CodeViewItem } from "@pierre/diffs";
import { CodeView, type CodeViewHandle } from "@pierre/diffs/react";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import type { FileView } from "#/../shared/worktree";
import {
  FloatingFoot,
  FOOT_BAR,
  FOOT_BAR_PANE,
  FOOT_BAR_PANE_PX,
} from "#/components/shared/conversation/floating-foot";
import { FileTypeIcon } from "#/components/shared/diff/diff-icons";
import { DocumentSkeleton } from "#/components/shared/loading/skeletons";
import { RepoMessage } from "#/components/shared/repo/repo-empty";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "#/components/ui/tooltip";
import { useDark } from "#/hooks/use-dark";
import { fileSize } from "#/lib/file-size";
import { cn } from "#/lib/utils";

/** The read-only text, as the Files editor draws it, without the editor. */
function ReadOnlyCode({
  path,
  text,
  line,
}: {
  path: string;
  text: string;
  line?: number;
}) {
  const dark = useDark();
  const view = useRef<CodeViewHandle<undefined, undefined>>(null);
  const options = useMemo(
    () => ({
      theme: { dark: "pierre-dark", light: "pierre-light" },
      themeType: dark ? ("dark" as const) : ("light" as const),
      overflow: "scroll" as const,
      unsafeCSS:
        ":host { --diffs-dark-bg: var(--editor); --diffs-light-bg: var(--editor); }",
      disableFileHeader: true,
      // NOTE: The JS highlighter; the window's CSP blocks the wasm one.
      preferredHighlighter: "shiki-js" as const,
      tokenizeMaxLineLength: 2_000,
      tokenizeMaxLength: 400_000,
      layout: { paddingTop: 4, paddingBottom: 8 + FOOT_BAR_PANE_PX, gap: 0 },
    }),
    [dark],
  );
  const items = useMemo<CodeViewItem<undefined>[]>(
    () => [
      {
        id: path,
        type: "file",
        // No `cacheKey`: two worktrees hold different copies of one path.
        file: { name: path, contents: text },
      },
    ],
    [path, text],
  );

  // `file.ts:42` (FE-257/D5): scroll there and mark the line, once CodeView
  // has laid the text out.
  useEffect(() => {
    if (!line) return;
    let frame = 0;
    let tries = 0;
    const attempt = () => {
      const handle = view.current;
      if (!handle && tries++ < 30) {
        frame = requestAnimationFrame(attempt);
        return;
      }
      handle?.scrollTo({
        type: "line",
        id: path,
        lineNumber: line,
        align: "center",
      });
      handle?.setSelectedLines({ id: path, range: { start: line, end: line } });
    };
    frame = requestAnimationFrame(attempt);
    return () => cancelAnimationFrame(frame);
  }, [line, path]);

  return (
    <CodeView
      ref={view}
      items={items}
      options={options}
      className="min-h-0 min-w-0 flex-1 overflow-y-auto"
    />
  );
}

/**
 * File `path` of conversation `conversation`'s worktree, read through main,
 * which works out the worktree from the id.
 */
export function SessionFileView({
  slug,
  conversation,
  path,
  line,
}: {
  slug: string;
  conversation: string;
  path: string;
  line?: number;
}) {
  const [view, setView] = useState<FileView | null>(null);
  const [failed, setFailed] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    setView(null);
    setFailed(null);
    const surface = window.desktop?.worktree;
    if (!surface) {
      setFailed("Files open in the desktop app only.");
      return;
    }
    surface
      .sessionView(slug, conversation, path)
      .then((next) => {
        if (live) setView(next);
      })
      .catch((error: unknown) => {
        if (live)
          setFailed(error instanceof Error ? error.message : String(error));
      });
    return () => {
      live = false;
    };
  }, [slug, conversation, path]);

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
        description="It is not in this conversation's worktree any more."
      />
    );
  else if (view.kind === "image")
    body = (
      <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto p-6 pb-[calc(var(--chat-foot,0px)+1.5rem)]">
        <img
          src={view.url}
          alt={path}
          className="max-h-full max-w-full object-contain"
        />
      </div>
    );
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
  else body = <ReadOnlyCode path={path} text={view.text} line={line} />;

  return (
    <div className="bg-editor relative flex min-h-0 min-w-0 flex-1 flex-col">
      {body}
      <FloatingFoot {...FOOT_BAR_PANE}>
        <div className={cn(FOOT_BAR, "gap-2")}>
          <FileTypeIcon path={path} className="size-3.5 shrink-0" />
          <span className="text-foreground min-w-0 flex-1 truncate text-xs">
            {path}
          </span>
          <Tooltip>
            <TooltipTrigger
              render={
                <span className="text-muted-foreground shrink-0 text-xs" />
              }
            >
              Worktree copy, read only
            </TooltipTrigger>
            <TooltipContent className="max-w-xs">
              This conversation worked in its own worktree. The copy here may
              differ from the one in your project's folder.
            </TooltipContent>
          </Tooltip>
          {view && view.kind !== "missing" && (
            <span className="text-muted-foreground shrink-0 text-xs tabular-nums">
              {fileSize(view.size)}
            </span>
          )}
        </div>
      </FloatingFoot>
    </div>
  );
}
