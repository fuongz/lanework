import { LinkSquare02Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useRouter } from "@tanstack/react-router";
import { cn } from "cn";
import {
  type KeyboardEvent,
  type ReactNode,
  useCallback,
  useMemo,
  useRef,
  useState,
} from "react";
import type { ImagePreview } from "#/../shared/conversation";
import type { PickedFolder } from "#/../shared/projects";
import { type FileMatch, opensByDefault } from "#/../shared/worktree";
import {
  type FileActions,
  FileActionsContext,
  FileOpenerContext,
  type ImageSource,
  ImageSourceContext,
  ImageViewerContext,
} from "#/components/shared/common/markdown-body.context";
import { FileTypeIcon } from "#/components/shared/diff/diff-icons";
import { Button } from "#/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "#/components/ui/dialog";
import { Skeleton } from "#/components/ui/skeleton";
import { useFiles } from "#/stores/files";
import { useSidePane } from "#/stores/side-pane";
import { MissingFile } from "./file-opener.missing";

/** A file the lightbox can still show when the repository cannot. */
const IMAGE_FILE = /\.(?:png|jpe?g|gif|webp|avif|svg)$/i;

/**
 * Opens a file badge in the chat in the side panel, images included: the
 * file alone, without the tree, and the chat stays on screen. With
 * Repository › Files already in the main view, it opens there.
 *
 * - Main finds the file (`worktree.find`, FE-257): Claude writes paths
 *   relative to the project's folder, to the repository, absolute, with `~`
 *   or `..`, with folders that are wrong, or as a bare name. One match
 *   opens, at its line for `file.ts:42`; several are listed in the dialog,
 *   closest first. A match in another linked folder opens in that folder; one
 *   in the conversation's own worktree opens its copy, read only. A folder
 *   (an `.app` bundle, a build output) opens in Finder instead.
 * - An image chip on a tool call opens the lightbox directly on Cmd/Ctrl-click
 *   or from its context menu (`ImageViewerContext`).
 * - An image drawn in place (a reply's `![alt](path)`, a generated image)
 *   is read through main the same way (`ImageSourceContext`), and kept for
 *   the conversation, so a re-render draws it at once.
 * - A badge's context menu (`FileActionsContext`) reveals the file in Finder,
 *   opens it in its default app (also the badge's Cmd/Ctrl-click) or copies
 *   its path, found the same way and acting on the file a click opens. One
 *   not found, or with several matches, has no Finder to show; its path is
 *   copied as written.
 * - The lightbox stays for what the repository does not hold. An image pasted
 *   into this conversation lives outside the folder, and Files cannot open
 *   it. Anything else that cannot be found says so, in the same dialog.
 */
export function FileOpenerProvider({
  slug,
  project,
  conversation,
  children,
}: {
  slug: string;
  project: string | null;
  /** Null for messages of no conversation: only the linked folders are read. */
  conversation: string | null;
  children: ReactNode;
}) {
  const router = useRouter();
  const openFile = useSidePane((state) => state.openFile);
  const openSessionFile = useSidePane((state) => state.openSessionFile);
  const reveal = useFiles((state) => state.reveal);
  const [asked, setAsked] = useState<string | null>(null);
  const [preview, setPreview] = useState<ImagePreview | null>(null);
  const [opening, setOpening] = useState(false);
  /** Several files match `asked`: the list to pick from (FE-257/D2a). */
  const [choices, setChoices] = useState<{
    matches: FileMatch[];
    line?: number;
    folders: PickedFolder[];
  } | null>(null);
  const [selected, setSelected] = useState(0);
  const latest = useRef(0);
  const popup = useRef<HTMLDivElement>(null);

  /** The project's linked folders, read when a match is in one past the primary. */
  const foldersFor = useCallback(
    async (matches: FileMatch[]): Promise<PickedFolder[]> => {
      const api = window.desktop?.projects.folder;
      if (
        !api ||
        !matches.some((m) => typeof m.folder === "number" && m.folder > 0)
      )
        return [];
      return api.list(slug).catch(() => []);
    },
    [slug],
  );

  /** Every file `path` may mean, closest first; none when main cannot say. */
  const find = useCallback(
    async (path: string) => {
      const surface = window.desktop?.worktree;
      if (!surface) return { matches: [] as FileMatch[], byName: false };
      return surface
        .find(slug, path, conversation ?? undefined)
        .catch(() => ({ matches: [] as FileMatch[], byName: false }));
    },
    [slug, conversation],
  );

  /** The lightbox, for an image only the conversation has. */
  const lightbox = useCallback(
    (path: string, mine: number) => {
      const surface = window.desktop?.conversation;
      setAsked(path);
      setPreview(null);
      setChoices(null);
      if (!surface || !project || !conversation || !IMAGE_FILE.test(path)) {
        setPreview({ found: false, path });
        return;
      }
      void surface
        .image(project, conversation, path)
        .catch((): ImagePreview => ({ found: false, path }))
        .then((found) => {
          if (mine === latest.current) setPreview(found);
        });
    },
    [project, conversation],
  );

  /** Opens one match: in Files, in the worktree's read-only view, or Finder. */
  const go = useCallback(
    (match: FileMatch, folders: PickedFolder[], line?: number) => {
      const surface = window.desktop?.worktree;
      if (!surface) return;
      // Files opens files; a folder (an `.app` bundle) shows in Finder.
      if (match.path.endsWith("/")) {
        const dir = match.path.slice(0, -1);
        const shown =
          match.folder !== "session"
            ? surface.reveal(slug, dir, match.folder)
            : conversation && surface.sessionReveal(slug, conversation, dir);
        if (shown) void shown.catch((error: unknown) => console.warn(error));
        return;
      }
      if (match.folder === "session") {
        if (conversation) openSessionFile(slug, conversation, match.path, line);
        return;
      }
      const linked = folders[match.folder];
      const folder =
        match.folder > 0 && linked
          ? { index: match.folder, path: linked.path }
          : undefined;
      reveal(slug, match.path, { folder, line });
      const inMain = router.matchRoute({
        to: "/w/$slug/files",
        params: { slug },
      });
      if (!inMain) openFile(slug, match.path, folder);
    },
    [slug, conversation, reveal, router, openFile, openSessionFile],
  );

  const open = useCallback(
    (path: string, line?: number) => {
      const mine = ++latest.current;
      if (!window.desktop?.worktree) return lightbox(path, mine);
      void find(path).then(async ({ matches }) => {
        if (mine !== latest.current) return;
        if (!matches.length) return lightbox(path, mine);
        const folders = await foldersFor(matches);
        if (mine !== latest.current) return;
        const [only] = matches;
        if (only && matches.length === 1) return go(only, folders, line);
        setAsked(path);
        setPreview(null);
        setSelected(0);
        setChoices({ matches, line, folders });
      });
    },
    [find, foldersFor, go, lightbox],
  );

  /** A match picked from the list. */
  const pick = (match: FileMatch) => {
    if (!choices) return;
    const { folders, line } = choices;
    latest.current++;
    setAsked(null);
    setChoices(null);
    go(match, folders, line);
  };

  const onListKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!choices) return;
    const last = choices.matches.length - 1;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      setSelected((at) => Math.min(last, Math.max(0, at + step)));
    } else if (event.key === "Enter") {
      event.preventDefault();
      const match = choices.matches[selected];
      if (match) pick(match);
    }
  };

  /** Where a listed match is: the worktree, or a linked folder past the primary. */
  const placeOf = (match: FileMatch): string | null =>
    match.folder === "session"
      ? "Worktree"
      : match.folder > 0
        ? (choices?.folders[match.folder]?.name ?? null)
        : null;

  /** Straight to the lightbox, for an image chip's Cmd/Ctrl-click or menu. */
  const view = useCallback(
    (path: string) => lightbox(path, ++latest.current),
    [lightbox],
  );

  /**
   * A badge's context menu, on the file a click opens: the one match, or
   * none when there are several to choose from. Failures have no row to
   * show on: logged.
   */
  const actions = useMemo((): FileActions => {
    const one = async (path: string): Promise<FileMatch | null> => {
      const { matches } = await find(path);
      return matches.length === 1 ? (matches[0] ?? null) : null;
    };
    const copy = (text: Promise<string>) =>
      void text
        .then((value) => navigator.clipboard.writeText(value))
        .catch((error: unknown) => console.warn(error));
    const showIn = async (match: FileMatch) => {
      const surface = window.desktop?.worktree;
      const at = match.path.replace(/\/$/, "");
      if (!surface) return;
      if (match.folder !== "session")
        await surface.reveal(slug, at, match.folder);
      else if (conversation)
        await surface.sessionReveal(slug, conversation, at);
    };
    const revealPath = async (path: string) => {
      const match = await one(path);
      if (!match) throw new Error(`${path} is not one file in this project.`);
      await showIn(match);
    };
    return {
      reveal: (path) =>
        void revealPath(path).catch((e: unknown) => console.warn(e)),
      // The Files tree's "Open in Default App", with the same refusals; what
      // it must not run, or main refuses (an execute bit), shows in Finder.
      // A worktree's copy always shows in Finder.
      openDefault: (path) =>
        void one(path)
          .then(async (match) => {
            const surface = window.desktop?.worktree;
            if (!match)
              throw new Error(`${path} is not one file in this project.`);
            const at = match.path.replace(/\/$/, "");
            if (!surface || match.folder === "session" || !opensByDefault(at))
              return showIn(match);
            await surface
              .openDefault(slug, at, match.folder)
              .catch(() => showIn(match));
          })
          .catch((error: unknown) => console.warn(error)),
      copyRelativePath: (path) =>
        copy(one(path).then((match) => match?.path.replace(/\/$/, "") ?? path)),
      copyPath: (path) => copy(one(path).then((match) => match?.full ?? path)),
    };
  }, [slug, conversation, find]);

  /**
   * Images drawn in place, read once per conversation. A miss is not kept: a
   * generated image may land on disk after the reply that names it.
   */
  const images = useMemo((): ImageSource => {
    const read = new Map<string, ImagePreview>();
    const asking = new Map<string, Promise<ImagePreview>>();
    return {
      cached: (path) => read.get(path),
      read: (path) => {
        const surface = window.desktop?.conversation;
        if (!surface || !project || !conversation || !IMAGE_FILE.test(path))
          return Promise.resolve({ found: false, path });
        let pending = asking.get(path);
        if (!pending) {
          pending = surface
            .image(project, conversation, path)
            .catch((): ImagePreview => ({ found: false, path }))
            .then((found) => {
              asking.delete(path);
              if (found.found) read.set(path, found);
              return found;
            });
          asking.set(path, pending);
        }
        return pending;
      },
    };
  }, [project, conversation]);

  const openInApp = () => {
    const surface = window.desktop?.conversation;
    if (!surface || !project || !conversation || !asked || opening) return;
    setOpening(true);
    void surface
      .openImage(project, conversation, asked)
      .catch(() => undefined)
      .finally(() => setOpening(false));
  };

  const name = asked?.slice(asked.lastIndexOf("/") + 1) ?? "";
  const image = asked !== null && IMAGE_FILE.test(asked);
  /** Looked for and not there: the dialog says so instead of naming a file. */
  const missing = preview !== null && !preview.found;
  return (
    <FileOpenerContext.Provider value={open}>
      <ImageViewerContext.Provider value={view}>
        <ImageSourceContext.Provider value={images}>
          <FileActionsContext.Provider value={actions}>
            {children}
          </FileActionsContext.Provider>
        </ImageSourceContext.Provider>
      </ImageViewerContext.Provider>
      <Dialog
        open={asked !== null}
        onOpenChange={(next) => {
          if (next) return;
          latest.current++;
          setAsked(null);
          setPreview(null);
          setChoices(null);
        }}
      >
        <DialogContent
          ref={popup}
          // The dialog itself takes focus, so no button opens with a ring; the
          // list of matches takes its own.
          initialFocus={choices ? undefined : popup}
          className="flex w-auto max-w-[min(92vw,1400px)] flex-col gap-3 p-3 sm:max-w-[min(92vw,1400px)]"
        >
          {choices ? (
            <div
              role="listbox"
              aria-label={`Files that match ${asked ?? ""}`}
              aria-activedescendant={`file-match-${selected}`}
              tabIndex={0}
              // biome-ignore lint/a11y/noAutofocus: the list is the dialog's only control; arrows and Enter pick from it.
              autoFocus
              onKeyDown={onListKey}
              className="flex max-h-[60vh] w-[min(92vw,36rem)] flex-col gap-0.5 overflow-y-auto rounded-lg outline-none"
            >
              <p className="text-muted-foreground px-2 pt-1 pb-1.5 text-[length:calc(12px*var(--lw-font-scale,1))]">
                {choices.matches.length} files match. Pick one, or use the arrow
                keys and Enter.
              </p>
              {choices.matches.map((match, index) => {
                const place = placeOf(match);
                return (
                  <div
                    key={`${match.folder}:${match.path}`}
                    id={`file-match-${index}`}
                    role="option"
                    tabIndex={-1}
                    aria-selected={index === selected}
                    data-match={match.path}
                    onClick={() => pick(match)}
                    onKeyDown={onListKey}
                    onPointerMove={() => setSelected(index)}
                    className={cn(
                      "flex min-w-0 cursor-default items-start gap-2 rounded-md px-2 py-1.5",
                      index === selected && "bg-accent text-accent-foreground",
                    )}
                  >
                    <FileTypeIcon
                      path={match.path}
                      className="mt-0.5 size-4 shrink-0"
                    />
                    <span className="min-w-0 flex-1 font-mono text-xs [overflow-wrap:anywhere]">
                      {match.path}
                    </span>
                    {place && (
                      <span className="text-muted-foreground shrink-0 text-xs">
                        {place}
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
          ) : preview?.found ? (
            <img
              src={preview.url}
              alt={name}
              className="bg-foreground/[0.03] mx-auto block max-h-[78vh] max-w-full rounded-lg object-contain"
            />
          ) : missing ? (
            <MissingFile path={asked ?? ""} image={image} />
          ) : (
            <Skeleton className="h-64 w-[min(92vw,28rem)] rounded-lg" />
          )}
          {!missing && (
            <div className="flex min-w-0 items-center gap-2 pr-8">
              {asked && (
                <FileTypeIcon path={asked} className="size-4 shrink-0" />
              )}
              <DialogTitle
                title={preview?.path ?? asked ?? ""}
                className="min-w-0 flex-1 truncate font-mono text-xs font-normal"
              >
                {preview?.found ? preview.path : asked}
              </DialogTitle>
              {preview?.found && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={openInApp}
                  disabled={opening}
                >
                  <HugeiconsIcon icon={LinkSquare02Icon} strokeWidth={1.8} />
                  Open in default app
                </Button>
              )}
            </div>
          )}
        </DialogContent>
      </Dialog>
    </FileOpenerContext.Provider>
  );
}
