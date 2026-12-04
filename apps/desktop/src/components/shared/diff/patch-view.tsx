import { GitCompareIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import {
  type CodeViewItem,
  type FileContents,
  type FileDiffLoadedFiles,
  type FileDiffMetadata,
  parsePatchFiles,
} from "@pierre/diffs";
import { CodeView, type CodeViewHandle } from "@pierre/diffs/react";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { DiffFileHeader } from "#/components/shared/diff/patch-view.file-header";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "#/components/ui/empty";
import { useDark } from "#/hooks/use-dark";

interface FileCounts {
  additions: number;
  deletions: number;
}

interface PreviewAnnotation {
  previousPath?: string;
}

/** Both sides of one file in full, to expand the lines a patch leaves out. */
export type LoadSides = (
  oldPath: string,
  newPath: string,
) => Promise<{ oldText: string; newText: string }>;

/**
 * A unified patch, rendered by `@pierre/diffs`: the part of the pull request
 * diff that does not care where the patch came from.
 *
 * Shared by the pull request's Code tab and the local repository's Changes
 * and History. It takes a PATCH, not a pull request's file list: GitHub hands
 * over hunks that need headers first, local git prints a whole patch, and
 * both end here as the same string.
 *
 * `CodeView`, not `PatchDiff`. `PatchDiff` refuses a patch naming more than
 * one file ("Provided patch must contain exactly 1 file diff"), and
 * `CodeView` virtualizes, so a forty-file change renders what is on screen,
 * not all of it.
 */
export function PatchView({
  patch,
  counts,
  loadSides,
  diffStyle,
  focus,
  header,
  fileLeading,
  fileActions,
  preview,
}: {
  patch: string;
  /**
   * Line counts by path, from whoever produced the patch.
   *
   * NOTE: The caller's numbers, not ones summed from parsed hunks: they are
   * the numbers the list beside the diff already shows, and a patch GitHub
   * truncated has hunks that add up to less than what changed.
   */
  counts: Map<string, FileCounts>;
  loadSides: LoadSides;
  diffStyle: "split" | "unified";
  /** A file to bring on screen; `at` moves on every request, even a repeat. */
  focus: { path: string; at: number } | null;
  /** Drawn above the first file, inside the scroller. */
  header?: ReactNode;
  /** Per-file controls before the name: a stage checkbox. */
  fileLeading?: (path: string) => ReactNode;
  /** Per-file controls after the counts: restore. */
  fileActions?: (path: string) => ReactNode;
  /** Non-text files use a file-level annotation in the same virtual scroller. */
  preview?: {
    paths: ReadonlySet<string>;
    render: (path: string, previousPath?: string) => ReactNode;
  };
}) {
  const dark = useDark();
  // Which files are folded shut, by item id. Held HERE, not by the library:
  // `collapsed` is a field on each item and `CodeView` is controlled, so the
  // host owns the state and the control that flips it.
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});

  // The handle `focus` steers. NOTE: `scrollTo` is the only way to reach a
  // file virtualization has not rendered yet. An anchor or `scrollIntoView`
  // on the header works for the files on screen and silently does nothing
  // for the rest.
  const view = useRef<CodeViewHandle<PreviewAnnotation, undefined>>(null);
  // VirtualizedFile's prepared layout and rendered file must share identity,
  // including when a collapsed/offscreen preview is brought back on screen.
  const previewFiles = useRef(new Map<string, FileContents>());

  // Called only when somebody expands something, never to draw the diff. A
  // change touching forty files would otherwise be eighty reads for context
  // nobody asked to see.
  const loadDiffFiles = useCallback(
    async (fileDiff: FileDiffMetadata): Promise<FileDiffLoadedFiles> => {
      const newPath = fileDiff.name;
      const oldPath = fileDiff.prevName ?? fileDiff.name;
      const { oldText, newText } = await loadSides(oldPath, newPath);
      return {
        oldFile: { name: oldPath, contents: oldText },
        newFile: { name: newPath, contents: newText },
      };
    },
    [loadSides],
  );

  const options = useMemo(
    () => ({
      theme: { dark: "pierre-dark", light: "pierre-light" },
      themeType: dark ? ("dark" as const) : ("light" as const),
      diffStyle,
      overflow: "scroll" as const,
      stickyHeaders: true,
      // Only previews are `file` items here. Hide the empty source line the
      // library supplies below their file-level annotation, including its gutter.
      unsafeCSS: `[data-file] [data-line], [data-file] [data-gutter] { display: none; }
        [data-file] [data-content] { grid-column: 1 / -1; }`,
      // NOTE: The JS highlighter, not the wasm one. This window's CSP is
      // `script-src 'self'` with no `wasm-unsafe-eval` (see `protocol.ts`), so
      // the wasm engine would be blocked, silently, at highlight time.
      preferredHighlighter: "shiki-js" as const,
      // `gap: 0` so the files read as one list instead of a column of loose
      // cards; the hairline on each header does the separating.
      layout: { paddingTop: 0, paddingBottom: 8, gap: 0 },
      // NOTE: The custom header's real height (`h-9` in `DiffFileHeader`),
      // not the library's 44px default. CodeView lays out a collapsed file
      // from this estimate: left at 44, three folded files reserve 24px more
      // than they draw, and the sticky stack sits that far down from the top
      // as a blank band. Change both together.
      itemMetrics: { diffHeaderHeight: 36 },
      loadDiffFiles,
    }),
    [dark, diffStyle, loadDiffFiles],
  );

  const files = useMemo(
    () =>
      patch ? parsePatchFiles(patch).flatMap((parsed) => parsed.files) : [],
    [patch],
  );
  const items = useMemo<CodeViewItem<PreviewAnnotation>[]>(() => {
    const paths = new Set(files.map((file) => file.name));
    for (const path of previewFiles.current.keys())
      if (!paths.has(path)) previewFiles.current.delete(path);
    return files.map((fileDiff, index) => {
      // The name is unique within one change; the index rides along so a
      // malformed entry cannot collide with a real one.
      const id = `${index}:${fileDiff.name}`;
      const shut = collapsed[id] === true;
      if (preview?.paths.has(fileDiff.name)) {
        let file = previewFiles.current.get(fileDiff.name);
        if (!file) {
          file = { name: fileDiff.name, contents: "", lang: "text" };
          previewFiles.current.set(fileDiff.name, file);
        }
        return {
          id,
          type: "file" as const,
          file,
          annotations: [
            { lineNumber: 0, metadata: { previousPath: fileDiff.prevName } },
          ],
          collapsed: shut,
          version: shut ? 1 : 0,
        };
      }
      return {
        id,
        type: "diff" as const,
        fileDiff,
        collapsed: shut,
        // NOTE: `version` has to move when the item's value does. CodeView
        // diffs items by it, so it ignores a changed `collapsed` with an
        // unchanged version: the button clicks and nothing folds.
        version: shut ? 1 : 0,
      };
    });
  }, [files, collapsed, preview?.paths]);

  const idByPath = useMemo(
    () =>
      new Map(files.map((file, index) => [file.name, `${index}:${file.name}`])),
    [files],
  );

  const renderCustomHeader = useCallback(
    (item: CodeViewItem<PreviewAnnotation>) => {
      const path = item.type === "diff" ? item.fileDiff.name : item.file.name;
      const previousPath =
        item.type === "diff"
          ? item.fileDiff.prevName
          : item.annotations?.[0]?.metadata.previousPath;
      const file = counts.get(path);
      return (
        <DiffFileHeader
          path={path}
          previousPath={previousPath ?? null}
          additions={file?.additions ?? 0}
          deletions={file?.deletions ?? 0}
          collapsed={collapsed[item.id] === true}
          leading={fileLeading?.(path)}
          actions={fileActions?.(path)}
          onToggle={() =>
            setCollapsed((current) => ({
              ...current,
              [item.id]: current[item.id] !== true,
            }))
          }
        />
      );
    },
    [collapsed, counts, fileActions, fileLeading],
  );

  // Unfolding is part of the answer. Landing on a collapsed header would look
  // exactly like a click that did nothing. NOTE: unfolded in the render that
  // asks (or once its file arrives), so the file is never drawn folded first.
  const focusId = focus ? idByPath.get(focus.path) : undefined;
  const [unfoldedFor, setUnfoldedFor] = useState<{
    focus: typeof focus;
    id: string | undefined;
  } | null>(null);
  if (unfoldedFor?.focus !== focus || unfoldedFor.id !== focusId) {
    setUnfoldedFor({ focus, id: focusId });
    if (focusId !== undefined && collapsed[focusId] === true)
      setCollapsed({ ...collapsed, [focusId]: false });
  }
  // The scroll alone stays an effect: it reaches into the virtualized view.
  useEffect(() => {
    if (!focus) return;
    const id = idByPath.get(focus.path);
    if (id === undefined) return;
    view.current?.scrollTo({
      type: "item",
      id,
      align: "start",
      behavior: "instant",
    });
  }, [focus, idByPath]);

  if (!items.length)
    return (
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
        {header}
        <Empty>
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <HugeiconsIcon icon={GitCompareIcon} strokeWidth={1.8} />
            </EmptyMedia>
            <EmptyTitle>Nothing to show</EmptyTitle>
            <EmptyDescription>
              There is no change in this diff.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      </div>
    );

  return (
    <CodeView
      ref={view}
      items={items}
      options={options}
      renderCustomHeader={renderCustomHeader}
      // NOTE: `@pierre/diffs` 1.6 passes the file or diff being drawn second
      // and the item third. The item is the one this view built, so its name
      // is the path the preview was asked for.
      renderAnnotation={(annotation, _fileOrDiff, item) =>
        item.type === "file"
          ? preview?.render(item.file.name, annotation.metadata.previousPath)
          : null
      }
      // NOTE: `overflow-y-auto` HERE, on CodeView's own root. It virtualizes
      // against this element, so it must be the scroller, but it does not set
      // `overflow` itself: without this the root computes `visible` and the
      // nearest `overflow-hidden` ancestor clips it. Nor may it sit inside a
      // second scroller, which would leave it no viewport to measure.
      className="min-h-0 min-w-0 flex-1 overflow-y-auto"
      renderCodeViewHeader={header ? () => header : undefined}
    />
  );
}
