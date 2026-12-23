import { LinkSquare02Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useRouter } from "@tanstack/react-router";
import { type ReactNode, useCallback, useMemo, useRef, useState } from "react";
import type { ImagePreview } from "#/../shared/conversation";
import { opensByDefault } from "#/../shared/worktree";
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

/** A file the lightbox can still show when the repository cannot. */
const IMAGE_FILE = /\.(?:png|jpe?g|gif|webp|avif|svg)$/i;

/**
 * Opens a file badge in the chat in the side panel, images included: the
 * file alone, without the tree, and the chat stays on screen. With
 * Repository › Files already in the main view, it opens there.
 *
 * - Main finds the file (`worktree.locate`): Claude writes paths relative to
 *   the project's folder, to the repository, absolute, or as a bare name. A
 *   folder (an `.app` bundle, a build output) opens in Finder instead.
 * - An image chip on a tool call opens the lightbox directly on Cmd/Ctrl-click
 *   or from its context menu (`ImageViewerContext`).
 * - An image drawn in place (a reply's `![alt](path)`, a generated image)
 *   is read through main the same way (`ImageSourceContext`), and kept for
 *   the conversation, so a re-render draws it at once.
 * - A badge's context menu (`FileActionsContext`) reveals the file in Finder,
 *   opens it in its default app (also the badge's Cmd/Ctrl-click) or copies
 *   its path, found the same way. One not found in the repository
 *   has no Finder to show; its path is copied as written.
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
  conversation: string;
  children: ReactNode;
}) {
  const router = useRouter();
  const openFile = useSidePane((state) => state.openFile);
  const reveal = useFiles((state) => state.reveal);
  const [asked, setAsked] = useState<string | null>(null);
  const [preview, setPreview] = useState<ImagePreview | null>(null);
  const [opening, setOpening] = useState(false);
  const latest = useRef(0);

  /** The lightbox, for an image only the conversation has. */
  const lightbox = useCallback(
    (path: string, mine: number) => {
      const surface = window.desktop?.conversation;
      setAsked(path);
      setPreview(null);
      if (!surface || !project || !IMAGE_FILE.test(path)) {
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

  const open = useCallback(
    (path: string) => {
      const mine = ++latest.current;
      const surface = window.desktop?.worktree;
      if (!surface) return lightbox(path, mine);
      void surface
        .locate(slug, path)
        .catch(() => null)
        .then((found) => {
          if (mine !== latest.current) return;
          if (!found) return lightbox(path, mine);
          // Files opens files; a folder (an `.app` bundle) shows in Finder.
          if (found.endsWith("/"))
            return void surface
              .reveal(slug, found.slice(0, -1))
              .catch((error: unknown) => console.warn(error));
          reveal(slug, found);
          const inMain = router.matchRoute({
            to: "/w/$slug/files",
            params: { slug },
          });
          if (!inMain) openFile(slug, found);
        });
    },
    [slug, reveal, router, openFile, lightbox],
  );

  /** Straight to the lightbox, for an image chip's Cmd/Ctrl-click or menu. */
  const view = useCallback(
    (path: string) => lightbox(path, ++latest.current),
    [lightbox],
  );

  /** A badge's context menu. Failures have no row to show on: logged. */
  const actions = useMemo((): FileActions => {
    const find = async (path: string) => {
      const surface = window.desktop?.worktree;
      if (!surface) return null;
      const found = await surface.locate(slug, path).catch(() => null);
      return found?.replace(/\/$/, "") ?? null;
    };
    const copy = (text: Promise<string>) =>
      void text
        .then((value) => navigator.clipboard.writeText(value))
        .catch((error: unknown) => console.warn(error));
    const reveal = async (path: string) => {
      const found = await find(path);
      if (!found) throw new Error(`${path} is not in this project.`);
      await window.desktop?.worktree.reveal(slug, found);
    };
    return {
      reveal: (path) =>
        void reveal(path).catch((e: unknown) => console.warn(e)),
      // The Files tree's "Open in Default App", with the same refusals; what
      // it must not run, or main refuses (an execute bit), shows in Finder.
      openDefault: (path) =>
        void find(path)
          .then(async (found) => {
            const surface = window.desktop?.worktree;
            if (!found || !surface || !opensByDefault(found))
              return reveal(path);
            await surface
              .openDefault(slug, found)
              .catch(() => surface.reveal(slug, found));
          })
          .catch((error: unknown) => console.warn(error)),
      copyRelativePath: (path) =>
        copy(find(path).then((found) => found ?? path)),
      // NOTE: The repository's folder comes with a listing; one directory,
      // the file's own, is the cheapest one to ask for.
      copyPath: (path) =>
        copy(
          find(path).then(async (found) => {
            const surface = window.desktop?.worktree;
            if (!found || !surface) return path;
            const dir = found.slice(0, found.lastIndexOf("/") + 1);
            const { root } = await surface.dir(slug, dir);
            return `${root.replace(/\/+$/, "")}/${found}`;
          }),
        ),
    };
  }, [slug]);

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
        if (!surface || !project || !IMAGE_FILE.test(path))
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
    if (!surface || !project || !asked || opening) return;
    setOpening(true);
    void surface
      .openImage(project, conversation, asked)
      .catch(() => undefined)
      .finally(() => setOpening(false));
  };

  const name = asked?.slice(asked.lastIndexOf("/") + 1) ?? "";
  const image = asked !== null && IMAGE_FILE.test(asked);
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
        }}
      >
        <DialogContent className="flex w-auto max-w-[min(92vw,1400px)] flex-col gap-3 p-3 sm:max-w-[min(92vw,1400px)]">
          {preview?.found ? (
            <img
              src={preview.url}
              alt={name}
              className="bg-foreground/[0.03] mx-auto block max-h-[78vh] max-w-full rounded-lg object-contain"
            />
          ) : preview ? (
            <div className="text-muted-foreground flex h-48 w-[min(92vw,28rem)] items-center justify-center rounded-lg text-[length:calc(13px*var(--lw-font-scale,1))]">
              {image ? "Image not found" : "Not found in this project’s files"}
            </div>
          ) : (
            <Skeleton className="h-64 w-[min(92vw,28rem)] rounded-lg" />
          )}
          <div className="flex min-w-0 items-center gap-2 pr-8">
            {asked && <FileTypeIcon path={asked} className="size-4 shrink-0" />}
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
        </DialogContent>
      </Dialog>
    </FileOpenerContext.Provider>
  );
}
