import { createContext } from "react";
import type { ImagePreview } from "#/../shared/conversation";

/**
 * What a file badge does when clicked: opens the file in Repository › Files.
 *
 * Only the chat provides one, since it alone knows the project a path is
 * relative to, so every other reader's badges stay plain.
 */
type FileOpener = (path: string) => void;

export const FileOpenerContext = createContext<FileOpener | null>(null);

/**
 * Shows an image the chat names in the lightbox, without going through
 * Repository › Files: an image badge or a tool call's image chip, on
 * Cmd/Ctrl-click or its context menu. The chat alone provides one, as with {@link FileOpenerContext}.
 */
export const ImageViewerContext = createContext<FileOpener | null>(null);

/**
 * A file badge's context menu, after "Open in Files": Finder, then its paths,
 * the Files tree's menu without "Open in Default App". The chat alone
 * provides one, as with {@link FileOpenerContext}.
 */
export interface FileActions {
  reveal: (path: string) => void;
  copyPath: (path: string) => void;
  copyRelativePath: (path: string) => void;
}

export const FileActionsContext = createContext<FileActions | null>(null);

/**
 * Reads an image the chat names, for drawing it in place: `read` asks main
 * (which keeps it to the conversation's own images), `cached` answers at once
 * for one already read, so a re-render never flashes its skeleton again. The
 * chat alone provides one, as with {@link FileOpenerContext}.
 */
export interface ImageSource {
  read: (path: string) => Promise<ImagePreview>;
  cached: (path: string) => ImagePreview | undefined;
}

export const ImageSourceContext = createContext<ImageSource | null>(null);
