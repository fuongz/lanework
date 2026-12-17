import { useNavigate } from "@tanstack/react-router";
import type { ComponentProps } from "react";
import { opensByDefault } from "#/../shared/worktree";
import {
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
} from "#/components/ui/context-menu";
import { useProjectKey } from "#/hooks/use-project-key";
import { parentDir, useFiles } from "#/stores/files";
import { useTerminal } from "#/stores/terminal";

/** The `@pierre/trees` row an event happened on; its path crosses the shadow root. */
export function rowPath(event: Event): string | undefined {
  const row = event
    .composedPath()
    .find(
      (node): node is HTMLElement =>
        node instanceof HTMLElement && node.dataset.itemPath !== undefined,
    );
  return row?.dataset.itemPath;
}

export interface PathMenuItemsProps {
  /** Path relative to the repository root; a trailing `/` marks a folder. */
  path: string;
  /** Absolute path to the repository root, used by Copy Path. */
  root: string | null;
  /** Project slug, used for worktree actions, terminal, and Open in Files. */
  slug: string | null;
  /** Linked folder index when the tree shows a secondary worktree. */
  folder?: number;
  /** Whether `path` is a folder (defaults to `path.endsWith("/")`). */
  isFolder?: boolean;
  /**
   * Whether the path exists on disk locally. When false, items that need the
   * local file are hidden and only the Copy items stay.
   */
  exists?: boolean;
  /** Whether to include "Open in Files" (hidden inside the Files tree itself). */
  showOpenInFiles?: boolean;
}

/**
 * Shared path actions for file-tree and change-list context menus: Finder,
 * Terminal, Default App, Open in Files, and clipboard paths.
 *
 * A folder's path drops any trailing `/`.
 */
export function PathMenuItems({
  path,
  root,
  slug,
  folder,
  isFolder,
  exists = true,
  showOpenInFiles = true,
}: PathMenuItemsProps) {
  const navigate = useNavigate();
  const revealInFiles = useFiles((state) => state.reveal);
  const terminalKey = useProjectKey(slug ?? undefined);
  const openTerminalAt = useTerminal((state) => state.openAt);

  const isDir = isFolder ?? path.endsWith("/");
  const relative = path.replace(/\/+$/, "");
  const absolute = root ? `${root.replace(/\/+$/, "")}/${relative}` : null;
  const surface = window.desktop?.worktree;

  // Failures (the file went away, a refused executable) have no row to show
  // on; the menu has already closed. Logged, never thrown into the tree.
  const run = (action: () => Promise<void>) =>
    void action().catch((error: unknown) => console.warn(error));
  const copy = (text: string) => run(() => navigator.clipboard.writeText(text));

  const openInTerminal = () => {
    if (!terminalKey) return;
    const dir = isDir ? relative : parentDir(relative).replace(/\/$/, "");
    void openTerminalAt(terminalKey, dir, folder ?? 0);
  };

  const openInFiles = () => {
    if (!slug) return;
    // Files opens file tabs; a folder falls back to Reveal in Finder, as
    // `file-opener.tsx` does.
    if (isDir) {
      if (!surface) return;
      run(() => surface.reveal(slug, relative, folder));
      return;
    }
    revealInFiles(slug, relative);
    void navigate({ to: "/w/$slug/files", params: { slug } });
  };

  return (
    <>
      {exists && (
        <>
          <ContextMenuItem
            disabled={!surface || !slug}
            onClick={() =>
              slug &&
              surface &&
              run(() => surface.reveal(slug, relative, folder))
            }
          >
            Reveal in Finder
          </ContextMenuItem>
          <ContextMenuItem disabled={!terminalKey} onClick={openInTerminal}>
            Open in Terminal
          </ContextMenuItem>
          <ContextMenuItem
            // Opening an app or a script runs it; main refuses those too. A
            // folder is refused as well (files only): Reveal in Finder opens it.
            disabled={!surface || !slug || isDir || !opensByDefault(relative)}
            onClick={() =>
              slug &&
              surface &&
              run(() => surface.openDefault(slug, relative, folder))
            }
          >
            Open in Default App
          </ContextMenuItem>
          {showOpenInFiles && (
            <ContextMenuItem
              disabled={!slug || (isDir && !surface)}
              onClick={openInFiles}
            >
              Open in Files
            </ContextMenuItem>
          )}
          <ContextMenuSeparator />
        </>
      )}
      <ContextMenuItem
        disabled={!absolute}
        onClick={() => absolute && copy(absolute)}
      >
        Copy Path
      </ContextMenuItem>
      <ContextMenuItem onClick={() => copy(relative)}>
        Copy Relative Path
      </ContextMenuItem>
    </>
  );
}

/** Standalone context menu popup wrapping {@link PathMenuItems}. */
export function PathMenu({
  finalFocus,
  ...props
}: PathMenuItemsProps &
  Pick<ComponentProps<typeof ContextMenuContent>, "finalFocus">) {
  return (
    <ContextMenuContent finalFocus={finalFocus}>
      <PathMenuItems {...props} />
    </ContextMenuContent>
  );
}
