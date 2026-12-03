// The working tree, as a tree.
//
// - Lazy below what git ignores. The first read is git's list plus the
//   ignored folders as empty rows; opening `node_modules/` reads that one
//   folder, and each folder inside it waits for its own click.
//   `@pierre/trees` has no "load children" hook, so the tree is watched
//   (`subscribe`) for an unread folder that has just been expanded.
// - A web component with its own shadow root, styled through variables on
//   the host: see `treeHostStyle`.
// - New File, New Folder, Rename, drag and drop and Delete are the only
//   writes. All go through main (`worktree.create`, `worktree.mkdir`,
//   `worktree.rename`, `worktree.move`, `worktree.remove`). A new entry, a
//   rename or a drop shows in the model before main answers and is put back
//   when main refuses; a drop on the blank space and a delete wait for main.
// - The blank space below the rows is the top folder: a right click there
//   offers New File, New Folder and Refresh, and a drop there moves to the
//   top (the library itself has no drop target off a row).
import {
  Cancel01Icon,
  FileAddIcon,
  FolderAddIcon,
  RefreshIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import type {
  FileTreeDirectoryHandle,
  FileTreeDropContext,
  FileTreeDropResult,
  FileTreeDropTarget,
  FileTreeItemHandle,
  GitStatus,
  GitStatusEntry,
} from "@pierre/trees";
import { FileTree, useFileTree } from "@pierre/trees/react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  LIST_ACTION,
  LIST_ACTION_ICON,
  ListSearch,
} from "#/components/shared/common/list-search";
import {
  FILE_TREE_ICONS,
  TREE_ICON_TINT_CSS,
} from "#/components/shared/diff/diff-icons.constants";
import {
  COMPACT_TREE_STYLE,
  FOLDER_ICON_CSS,
  FOLDER_STATUS_CSS,
  parents,
  rollUpFolders,
  treeHostStyle,
} from "#/components/shared/diff/tree-style";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "#/components/ui/alert-dialog";
import { Button } from "#/components/ui/button";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "#/components/ui/context-menu";
import { Kbd } from "#/components/ui/kbd";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "#/components/ui/tooltip";
import { useDark } from "#/hooks/use-dark";
import { ipcMessage } from "#/lib/ipc-error";
import { cn } from "#/lib/utils";
import { useBoard } from "#/stores/board";
import {
  type MovedPath,
  movedPath,
  parentDir,
  removedPath,
  useFiles,
} from "#/stores/files";
import { useTerminal } from "#/stores/terminal";
import {
  type FileListing,
  LAUNCHABLE,
  type WorktreeFile,
  type WorktreeFileStatus,
} from "../../../../shared/worktree";

/** Changes, in the tree's vocabulary (FE-66/D7). */
function toGitStatus(status: WorktreeFileStatus): GitStatus {
  switch (status) {
    case "added":
      return "added";
    case "deleted":
      return "deleted";
    case "renamed":
      return "renamed";
    case "untracked":
      return "untracked";
    case "modified":
    case "conflicted":
      return "modified";
  }
}

/**
 * The handle when it is a folder.
 *
 * `isDirectory()` does not narrow the union.
 */
function folder(
  item: FileTreeItemHandle | null,
): FileTreeDirectoryHandle | null {
  return item?.isDirectory() ? (item as FileTreeDirectoryHandle) : null;
}

/** What New File or New Folder makes. */
type NewKind = "file" | "folder";

/** The tree row an event happened on; its path crosses the shadow root. */
function rowPath(event: Event): string | undefined {
  const row = event
    .composedPath()
    .find(
      (node): node is HTMLElement =>
        node instanceof HTMLElement && node.dataset.itemPath !== undefined,
    );
  return row?.dataset.itemPath;
}

/**
 * Select `path` alone. The library's `select()` ADDS to the selection: a
 * second file opened would leave both selected, and the first of them is
 * the one opened. The others go first, so no step selects two.
 */
function selectOnly(
  model: {
    getSelectedPaths(): readonly string[];
    getItem(path: string): FileTreeItemHandle | null;
  },
  path: string,
): void {
  for (const other of model.getSelectedPaths())
    if (other !== path) model.getItem(other)?.deselect();
  const item = model.getItem(path);
  if (item && !item.isSelected()) item.select();
}

/** Whether a key went to a text field: a new row's name, a rename. */
function typingIn(event: Event): boolean {
  return event
    .composedPath()
    .some(
      (node) =>
        node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement,
    );
}

/** Every folder in a listing: the ones named and the ones paths sit in. */
function folders(list: Iterable<string>): Set<string> {
  const out = new Set<string>();
  for (const path of list) {
    for (const dir of parents(path)) out.add(dir);
    if (path.endsWith("/")) out.add(path);
  }
  return out;
}

/** The last part of a tree path, a folder's keeping its `/`: `c/` for `a/b/c/`. */
function baseName(path: string): string {
  return path.slice(parentDir(path).length);
}

/** A new row's model path: a folder's keeps the tree's trailing `/`. */
function placeholderOf(path: string, kind: NewKind): string {
  return kind === "folder" ? `${path}/` : path;
}

/** Whether a path is `.git` or inside one: never moved, never a target. */
function inGit(path: string): boolean {
  return path.split("/").some((part) => part.toLowerCase() === ".git");
}

/** The folder a drop lands in: `''` for the top, `null` for nowhere. */
function dropDir(target: FileTreeDropTarget): string | null {
  return target.kind === "root" ? "" : target.directoryPath;
}

/**
 * What the model did on a drop, as `worktree.move` reports it.
 *
 * Entries already in the target stay where they are; main skips those too.
 */
function plannedMoves(event: FileTreeDropContext): MovedPath[] {
  const dir = dropDir(event.target) ?? "";
  return event.draggedPaths
    .filter((from) => parentDir(from) !== dir)
    .map((from) => ({ from, to: `${dir}${baseName(from)}` }));
}

/** Whether two move lists say the same thing, in any order. */
function sameMoves(a: readonly MovedPath[], b: readonly MovedPath[]): boolean {
  const key = ({ from, to }: MovedPath) => `${from}\0${to}`;
  const left = new Set(a.map(key));
  return a.length === b.length && b.every((move) => left.has(key(move)));
}

/**
 * The folders left open in each tree, by `memoryKey`.
 *
 * The tree unmounts when another page is shown, and its model goes with it;
 * coming back opens the folders that were open, not a tree folded shut.
 * Memory only, for the app's lifetime.
 */
const openFolders = new Map<string, string[]>();

export function FilesTree({
  memoryKey,
  base,
  loaded,
  changes,
  onRefresh,
  refreshing,
}: {
  /** The project and folder this tree shows: whose open folders to keep. */
  memoryKey: string;
  base: FileListing;
  loaded: Record<string, FileListing>;
  changes: WorktreeFile[];
  /** Reads the tree again: the same read as the title bar's Refresh. */
  onRefresh: () => void;
  refreshing: boolean;
}) {
  const dark = useDark();
  const [query, setQuery] = useState("");
  /** The row the context menu was opened on; `''` for the blank space. */
  const [menuPath, setMenuPath] = useState<string | null>(null);
  /** A drag is over the blank space: a drop there lands at the top. */
  const [overTop, setOverTop] = useState(false);
  const openFile = useFiles((state) => state.openFile);
  const pin = useFiles((state) => state.pin);
  const loadDir = useFiles((state) => state.loadDir);
  const active = useFiles((state) => state.active);
  const slug = useFiles((state) => state.slug);
  const folderIndex = useFiles((state) => state.folder);
  const madeDirs = useFiles((state) => state.madeDirs);
  const addDir = useFiles((state) => state.addDir);
  const applyMove = useFiles((state) => state.applyMove);
  const applyRemove = useFiles((state) => state.applyRemove);
  /** The last write main refused, shown above the tree until dismissed. */
  const [failure, setFailure] = useState<string | null>(null);
  /** The rows Delete asks about, while its confirmation is open. */
  const [deleting, setDeleting] = useState<string[] | null>(null);
  /** The project's terminal key (its id, else its slug): Open in Terminal. */
  const terminalKey = useBoard((state) => {
    const found = slug
      ? state.projects.find((entry) => entry.slug === slug)
      : undefined;
    return found ? (found.id ?? found.slug) : null;
  });
  const openTerminalAt = useTerminal((state) => state.openAt);

  const paths = useMemo(() => {
    const seen = new Set(base.paths);
    for (const listing of Object.values(loaded))
      for (const path of listing.paths) seen.add(path);
    for (const dir of madeDirs) seen.add(dir);
    return [...seen];
  }, [base, loaded, madeDirs]);

  /** Folders listed but not read yet: the ones to watch for an expand. */
  const unread = useMemo(() => {
    const out = new Set(base.lazy);
    for (const listing of Object.values(loaded))
      for (const dir of listing.lazy) out.add(dir);
    for (const dir of Object.keys(loaded)) out.delete(dir);
    return out;
  }, [base, loaded]);

  const gitStatus = useMemo<GitStatusEntry[]>(() => {
    const status = new Map<string, GitStatus>();
    // Ignored is a property of the folder git named: what is read out of
    // `node_modules/` later is just as ignored, and greys out with it.
    const ignoredDirs = base.ignored.filter((path) => path.endsWith("/"));
    const ignored = (path: string) =>
      ignoredDirs.some((dir) => path.startsWith(dir));
    for (const path of base.ignored) status.set(path, "ignored");
    for (const [dir, listing] of Object.entries(loaded))
      if (ignored(dir))
        for (const path of listing.paths) status.set(path, "ignored");
    const changed = changes.map((file) => ({
      path: file.path,
      status: toGitStatus(file.status),
    }));
    for (const file of changed) status.set(file.path, file.status);
    // A folder takes the strongest change inside it.
    rollUpFolders(status, changed);
    return [...status].map(([path, value]) => ({ path, status: value }));
  }, [base, loaded, changes]);

  // NOTE: Construction-time callbacks, and the model is built once. Refs let
  // a fresh closure still be the one that runs.
  const openRef = useRef(openFile);
  useLayoutEffect(() => {
    openRef.current = openFile;
  });
  const dropRef = useRef<(event: FileTreeDropResult) => void>(() => {});
  const renameRef = useRef<
    (from: string, to: string, isFolder: boolean) => void
  >(() => {});
  const renameErrorRef = useRef<(error: string) => void>(() => {});
  /** Whether a drop may land: a folder or the top, read, outside `.git`. */
  const canDropRef = useRef<(event: FileTreeDropContext) => boolean>(
    () => false,
  );
  /**
   * The New File or New Folder row being named: a placeholder, its name
   * blank, that the library's own rename field edits. `committing` once
   * Enter has sent the name to main.
   */
  const creating = useRef<{
    placeholder: string;
    kind: NewKind;
    committing: boolean;
  } | null>(null);
  /** The rows a drag started here carries, for a drop on the blank space. */
  const dragging = useRef<string[] | null>(null);

  const { model } = useFileTree({
    paths,
    initialExpansion: "closed",
    initialExpandedPaths: openFolders.get(memoryKey),
    // One folder per row, as in the pull request's tree: a folded
    // `src/components/features` truncates every segment at sidebar width.
    flattenEmptyDirectories: false,
    // The filter box above drives `setSearch()`; `true` would draw the
    // library's own field as well (see `pulls/file-tree.tsx`).
    search: false,
    icons: FILE_TREE_ICONS,
    unsafeCSS: TREE_ICON_TINT_CSS + FOLDER_ICON_CSS + FOLDER_STATUS_CSS,
    // An editor's explorer, not a review list: 22px rows.
    density: "compact",
    itemHeight: 22,
    gitStatus,
    onSelectionChange: (selected) => {
      const [path] = selected;
      // Only a file on disk opens: mid-drop, the selection is already on a
      // path main has not moved anything to yet.
      if (path !== undefined && !path.endsWith("/") && shown.current.has(path))
        openRef.current(path);
    },
    // The library's rename field names a new row (New File, New Folder)
    // and renames a row (Rename…, Enter, F2). While a new row is being named, it
    // is the only one; `.git` is never renamed.
    renaming: {
      canRename: (item) =>
        creating.current === null
          ? !inGit(item.path)
          : !creating.current.committing &&
            placeholderOf(item.path, creating.current.kind) ===
              creating.current.placeholder,
      onRename: (event) =>
        renameRef.current(
          event.sourcePath,
          event.destinationPath,
          event.isFolder,
        ),
      onError: (error) => renameErrorRef.current(error),
    },
    dragAndDrop: {
      canDrag: (dragged) =>
        creating.current === null && !dragged.some((path) => inGit(path)),
      canDrop: (event) => canDropRef.current(event),
      onDropComplete: (event) => dropRef.current(event),
      // The model refused the move before main was asked: a name already
      // in the target folder.
      onDropError: (error) => setFailure(error),
    },
  });

  /**
   * The paths the model holds.
   *
   * Kept so a folder's contents arriving can be added rather than the whole
   * tree rebuilt: a rebuild folds every open folder shut.
   */
  const shown = useRef(new Set(paths));

  useEffect(() => {
    const next = new Set(paths);
    const kept = [...shown.current].every((path) => next.has(path));
    if (kept) {
      // A path the model already holds (a folder made here, or one a drop
      // emptied) is not added twice.
      const added = paths.filter(
        (path) => !shown.current.has(path) && model.getItem(path) === null,
      );
      if (added.length)
        model.batch(added.map((path) => ({ type: "add" as const, path })));
    } else {
      // Something went away (a refresh after a delete): rebuild, keeping
      // every folder that was open open.
      const still = folders(paths);
      const expanded = [...folders(shown.current)].filter((dir) => {
        if (!still.has(dir)) return false;
        return folder(model.getItem(dir))?.isExpanded() === true;
      });
      model.resetPaths(paths, { initialExpandedPaths: expanded });
      // A rebuild drops a New Folder row still being named.
      if (creating.current && !creating.current.committing)
        creating.current = null;
    }
    shown.current = next;
  }, [model, paths]);

  // Leaving, the open folders are kept for the next mount. `useFileTree`
  // cleans its model up a tick after unmount, so it still answers here.
  useEffect(
    () => () => {
      const open = [...folders(shown.current)].filter(
        (dir) => folder(model.getItem(dir))?.isExpanded() === true,
      );
      openFolders.set(memoryKey, open);
    },
    [model, memoryKey],
  );

  useEffect(() => {
    model.setGitStatus(gitStatus);
  }, [model, gitStatus]);

  useEffect(() => {
    model.setSearch(query.trim() === "" ? null : query);
  }, [model, query]);

  // An unread folder that has just been opened is read.
  const unreadRef = useRef(unread);
  useLayoutEffect(() => {
    unreadRef.current = unread;
  });
  useEffect(
    () =>
      model.subscribe(() => {
        for (const dir of unreadRef.current) {
          if (folder(model.getItem(dir))?.isExpanded()) void loadDir(dir);
        }
        // Escape, or Enter on a blank name: the library has removed the
        // new row by itself.
        const made = creating.current;
        if (
          made &&
          !made.committing &&
          model.getItem(made.placeholder) === null
        )
          creating.current = null;
      }),
    [model, loadDir],
  );

  const surface = window.desktop?.worktree;
  const report = (error: unknown, fallback: string) => {
    console.warn(error);
    setFailure(ipcMessage(error, fallback));
  };

  /** The folders open in the model, of those `dirs` names after `moves`. */
  const openAfter = (dirs: Iterable<string>, moves: readonly MovedPath[]) =>
    [...dirs].filter(
      (dir) =>
        folder(model.getItem(movedPath(dir, moves)))?.isExpanded() === true,
    );

  /**
   * New File or New Folder inside `parent` (`''` for the top), named in the
   * tree.
   *
   * A placeholder row with a blank name is added and handed to the
   * library's rename field: Enter sends the name (`renameRef`), Escape or a
   * blank name drops the row.
   */
  const newEntry = (parent: string, kind: NewKind) => {
    if (creating.current || !slug || !surface) return;
    setFailure(null);
    // Renaming clears the model's filter; the box above clears with it.
    setQuery("");
    if (parent) folder(model.getItem(parent))?.expand();
    let leaf = " ";
    while (
      model.getItem(`${parent}${leaf}/`) ||
      model.getItem(`${parent}${leaf}`)
    )
      leaf += " ";
    const placeholder = placeholderOf(`${parent}${leaf}`, kind);
    creating.current = { placeholder, kind, committing: false };
    model.add(placeholder);
    if (!model.startRenaming(placeholder, { removeIfCanceled: true })) {
      creating.current = null;
      model.remove(placeholder, { recursive: true });
      return;
    }
    model.scrollToPath(placeholder, { offset: "nearest" });
  };

  /**
   * Moves `from` into `toDir` (`''` for the top) once main has, then rebuilds
   * the model from what main moved, open folders kept: a drop on the blank
   * space, which the library never moved itself.
   */
  const moveInto = (from: string[], toDir: string) => {
    const paths = from.filter((path) => parentDir(path) !== toDir);
    if (!slug || !surface || paths.length === 0 || paths.some(inGit)) return;
    setFailure(null);
    void surface
      .move(slug, paths, toDir, folderIndex)
      .then(({ moved }) => {
        const before = shown.current;
        const next = new Set([...before].map((path) => movedPath(path, moved)));
        const open = openAfter(folders(before), []).map((dir) =>
          movedPath(dir, moved),
        );
        model.resetPaths([...next], { initialExpandedPaths: open });
        shown.current = next;
        applyMove(moved);
        onRefresh();
      })
      .catch((error: unknown) => {
        report(error, "The files could not be moved.");
        onRefresh();
      });
  };

  /**
   * Renames a row once the library has (it moves the row right after
   * `onRename` returns), and puts it back when main refuses. Open tabs and
   * the open folders follow the new name.
   */
  const renameEntry = (from: string, to: string, isFolder: boolean) => {
    if (!slug || !surface) return;
    const marker = isFolder ? "/" : "";
    const before = shown.current;
    const open = [...folders(before)].filter(
      (dir) => folder(model.getItem(dir))?.isExpanded() === true,
    );
    setFailure(null);
    void surface
      .rename(slug, `${from}${marker}`, `${to}${marker}`, folderIndex)
      .then((moved) => {
        shown.current = new Set(
          [...shown.current].map((path) => movedPath(path, [moved])),
        );
        applyMove([moved]);
        onRefresh();
      })
      .catch((error: unknown) => {
        model.resetPaths([...before], { initialExpandedPaths: open });
        shown.current = before;
        report(
          error,
          `${isFolder ? "The folder" : "The file"} could not be renamed.`,
        );
        onRefresh();
      });
  };

  /** Starts the rename field on a row; the filter clears with it. */
  const startRename = (path: string) => {
    if (creating.current || inGit(path)) return;
    setFailure(null);
    setQuery("");
    model.startRenaming(path);
  };

  // NOTE: Written after commit, not during render: a render React throws
  // away must not leave its closures behind for the tree to call.
  useLayoutEffect(() => {
    renameRef.current = (from, to, isFolder) => {
      const made = creating.current;
      if (!slug || !surface) return;
      if (!made || placeholderOf(from, made.kind) !== made.placeholder) {
        if (!made) renameEntry(from, to, isFolder);
        return;
      }
      made.committing = true;
      if (made.kind === "file") {
        // The library moves the row to `to` right after this returns. The
        // file joins the listing on the refresh; until then the model holds
        // it, and `shown` does not, so nothing rebuilds it away.
        void surface
          .create(slug, to, folderIndex)
          .then(() => {
            selectOnly(model, to);
            model.focusPath(to);
            model.scrollToPath(to, { offset: "nearest" });
            openRef.current(to);
            onRefresh();
          })
          .catch((error: unknown) => {
            if (model.getItem(to)) model.remove(to);
            report(error, "The file could not be made.");
          })
          .finally(() => {
            if (creating.current === made) creating.current = null;
          });
        return;
      }
      const dir = `${to}/`;
      // The library moves the row to `dir` right after this returns.
      void surface
        .mkdir(slug, to, folderIndex)
        .then(() => {
          shown.current.add(dir);
          addDir(dir);
          const parent = parentDir(dir);
          if (parent) folder(model.getItem(parent))?.expand();
          selectOnly(model, dir);
          model.focusPath(dir);
          model.scrollToPath(dir, { offset: "nearest" });
        })
        .catch((error: unknown) => {
          if (model.getItem(dir)) model.remove(dir, { recursive: true });
          report(error, "The folder could not be made.");
        })
        .finally(() => {
          if (creating.current === made) creating.current = null;
        });
    };

    // The name is taken in the model already: the row goes, and why is shown.
    renameErrorRef.current = (error) => {
      const made = creating.current;
      // A rename the model refused (the name is taken): the row stays.
      if (!made) {
        setFailure(error);
        return;
      }
      creating.current = null;
      if (model.getItem(made.placeholder))
        model.remove(made.placeholder, { recursive: true });
      setFailure(error);
    };

    canDropRef.current = ({ draggedPaths, target }) => {
      const dir = dropDir(target);
      if (dir === null || creating.current) return false;
      if (dir && (inGit(dir) || unread.has(dir))) return false;
      // Never a folder into itself or a folder inside it.
      if (
        draggedPaths.some((path) => path.endsWith("/") && dir.startsWith(path))
      )
        return false;
      // Somewhere else, at least one of them.
      return draggedPaths.some((path) => parentDir(path) !== dir);
    };

    dropRef.current = (event) => {
      const planned = plannedMoves(event);
      const toDir = dropDir(event.target) ?? "";
      const before = shown.current;
      if (!slug || !surface || planned.length === 0) {
        model.resetPaths([...before], {
          initialExpandedPaths: openAfter(folders(before), planned),
        });
        return;
      }
      setFailure(null);
      void surface
        .move(slug, [...event.draggedPaths], toDir, folderIndex)
        .then(({ moved }) => {
          const next = new Set(
            [...before].map((path) => movedPath(path, moved)),
          );
          if (!sameMoves(moved, planned)) {
            // Main moved something else than the model did: the model is
            // rebuilt from what main says.
            const open = openAfter(folders(before), planned).map((dir) =>
              movedPath(dir, moved),
            );
            model.resetPaths([...next], { initialExpandedPaths: open });
          }
          shown.current = next;
          applyMove(moved);
          onRefresh();
        })
        .catch((error: unknown) => {
          // Back as it was, open folders kept, then read again: a move that
          // failed half way has still moved what came before.
          model.resetPaths([...before], {
            initialExpandedPaths: openAfter(folders(before), planned),
          });
          report(error, "The files could not be moved.");
          onRefresh();
        });
    };
  });

  /**
   * Deletes `targets` (a folder with everything in it) once main has, one
   * after another, stopping at the first refusal.
   *
   * A row leaves the model where it is, so the folders open stay open; a
   * rebuild would fold them shut. Then the tree is read again.
   */
  const remove = async (targets: string[]) => {
    if (!slug || !surface) return;
    setFailure(null);
    for (const path of targets) {
      if (inGit(path)) continue;
      try {
        await surface.remove(slug, path, folderIndex);
      } catch (error) {
        // A folder can fail half way, with what came before already gone.
        report(
          error,
          `${path.endsWith("/") ? "The folder" : "The file"} could not be deleted.`,
        );
        break;
      }
      const gone = (other: string) => removedPath(other, path);
      if (model.getItem(path)) model.remove(path, { recursive: true });
      shown.current = new Set([...shown.current].filter((p) => !gone(p)));
      applyRemove(path);
    }
    onRefresh();
  };

  /**
   * What Delete removes for `path`: the selection when `path` is in it,
   * else `path` alone. A row inside a folder also going is left out.
   */
  const deleteTargets = (path?: string): string[] => {
    const selected = model.getSelectedPaths();
    const picked =
      path === undefined
        ? [...selected]
        : selected.includes(path)
          ? [...selected]
          : [path];
    const kept = picked.filter((entry) => !inGit(entry));
    return kept.filter(
      (entry) =>
        !kept.some(
          (other) =>
            other !== entry && other.endsWith("/") && entry.startsWith(other),
        ),
    );
  };

  /** One line of Delete's confirmation: what kind of row, and how much. */
  const describe = (path: string): string => {
    if (!path.endsWith("/")) return "File";
    if ([...unread].some((dir) => dir.startsWith(path)))
      return "Folder, contents not read yet";
    const count = paths.filter(
      (entry) => entry.startsWith(path) && !entry.endsWith("/"),
    ).length;
    return count === 0
      ? "Empty folder"
      : `Folder with ${count.toLocaleString()} ${count === 1 ? "file" : "files"}`;
  };

  /** Files git has changes for that Delete takes with it. */
  const uncommitted = (targets: string[]): number =>
    changes.filter((file) =>
      targets.some((path) =>
        path.endsWith("/") ? file.path.startsWith(path) : file.path === path,
      ),
    ).length;

  /** Open in Terminal: a shell in this folder, or a file's own. */
  const openInTerminal = (path: string) => {
    if (!terminalKey) return;
    const dir = path.endsWith("/") ? path : parentDir(path);
    void openTerminalAt(terminalKey, dir.replace(/\/$/, ""), folderIndex);
  };

  /**
   * What the menu asked for, started once it has closed: New File or New
   * Folder, in a folder, beside a file, or at the top.
   */
  const pendingNew = useRef<
    | { type: "new"; parent: string; kind: NewKind }
    | { type: "rename"; path: string }
    | null
  >(null);
  /**
   * An item that hands focus on (a new row's name field, Delete's dialog) was
   * picked: the closing menu then gives none back to the row. Cleared each
   * time the menu opens.
   */
  const handoff = useRef(false);

  // The tab on screen is the row selected. After a tab click, Quick Open or
  // a chat badge, the tree opens down to it, as an editor's explorer follows
  // its editor.
  //
  // A file inside an unread folder (`node_modules/x/y.js`) is reached one
  // folder at a time: expanding the unread one has the watcher above read it,
  // `unread` changes when it lands, and this runs again a level deeper.
  useEffect(() => {
    // NOTE: A selection that already holds it is left alone: a range the
    // user picked (shift-click) opens its first file, and must stay picked.
    if (!active || model.getSelectedPaths().includes(active)) return;
    for (const dir of parents(active)) {
      const item = folder(model.getItem(dir));
      if (!item) return;
      if (!item.isExpanded()) item.expand();
      if (unread.has(dir)) return;
    }
    if (!model.getItem(active)) return;
    selectOnly(model, active);
    model.scrollToPath(active, { offset: "nearest" });
  }, [model, active, unread]);

  /**
   * Opens `dir` and every folder below it, or shuts them all when it is open.
   *
   * NOTE: Only folders already read. An unread one (inside `node_modules`)
   * stays shut, or one ⌥-click would read a thousand folders. It still opens
   * a level at a time, the ordinary way.
   */
  const toggleBranch = (dir: string) => {
    const root = folder(model.getItem(dir));
    if (!root) return;
    const opening = !root.isExpanded();
    const below = new Set<string>();
    for (const path of paths) {
      if (!path.startsWith(dir) || path === dir) continue;
      for (const parent of parents(path))
        if (parent.length > dir.length) below.add(parent);
      if (path.endsWith("/")) below.add(path);
    }
    const reachable = (path: string) =>
      ![...unread].some((shut) => path.startsWith(shut) && path !== shut) &&
      !unread.has(path);
    if (opening) {
      root.expand();
      for (const path of below)
        if (reachable(path)) folder(model.getItem(path))?.expand();
    } else {
      for (const path of below) folder(model.getItem(path))?.collapse();
      root.collapse();
    }
  };

  const fileCount = base.paths.filter((path) => !path.endsWith("/")).length;

  return (
    <>
      <ListSearch
        query={query}
        onQuery={setQuery}
        label="Filter files"
        placeholder={`Filter ${fileCount.toLocaleString()} ${fileCount === 1 ? "file" : "files"}…`}
        className="shrink-0 px-2 pt-2 pb-1.5"
        actions={
          <>
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label="New file"
                    disabled={!slug || !surface}
                    onClick={() => newEntry("", "file")}
                    className={LIST_ACTION}
                  />
                }
              >
                <HugeiconsIcon
                  icon={FileAddIcon}
                  className={LIST_ACTION_ICON}
                  strokeWidth={1.8}
                  aria-hidden="true"
                />
              </TooltipTrigger>
              <TooltipContent>New file</TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label="New folder"
                    disabled={!slug || !surface}
                    onClick={() => newEntry("", "folder")}
                    className={LIST_ACTION}
                  />
                }
              >
                <HugeiconsIcon
                  icon={FolderAddIcon}
                  className={LIST_ACTION_ICON}
                  strokeWidth={1.8}
                  aria-hidden="true"
                />
              </TooltipTrigger>
              <TooltipContent>New folder</TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label="Refresh files"
                    disabled={refreshing}
                    onClick={onRefresh}
                    className={LIST_ACTION}
                  />
                }
              >
                <HugeiconsIcon
                  icon={RefreshIcon}
                  strokeWidth={1.8}
                  aria-hidden="true"
                  className={cn(LIST_ACTION_ICON, refreshing && "animate-spin")}
                />
              </TooltipTrigger>
              <TooltipContent>Refresh</TooltipContent>
            </Tooltip>
          </>
        }
      />
      {base.truncated && (
        <p className="text-muted-foreground shrink-0 px-3 pb-1.5 text-xs">
          Only the first {base.paths.length.toLocaleString()} paths are listed.
        </p>
      )}
      {failure && (
        <div
          role="alert"
          className="text-destructive flex shrink-0 items-start gap-1 px-3 pb-1.5 text-xs"
        >
          <p className="min-w-0 flex-1 pt-0.5 break-words">{failure}</p>
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label="Dismiss"
                  onClick={() => setFailure(null)}
                  className="text-muted-foreground shrink-0"
                />
              }
            >
              <HugeiconsIcon
                icon={Cancel01Icon}
                strokeWidth={1.8}
                aria-hidden="true"
              />
            </TooltipTrigger>
            <TooltipContent>Dismiss</TooltipContent>
          </Tooltip>
        </div>
      )}
      {/* The app's own context menu around the tree, not the library's:
          `@pierre/trees` anchors its menu at the row's right edge, and a
          right click should open where the pointer is, as every other menu
          here does. The row comes from the event's composed path, which
          crosses the tree's (open) shadow root. Off a row, the blank
          space's menu: the top folder's. */}
      <ContextMenu
        onOpenChange={(open) => {
          if (open) handoff.current = false;
        }}
        // A new row starts once the menu has gone, so nothing of the menu
        // is left to take focus from the field. Not enough by itself: Base
        // UI reads `finalFocus` only after this, as the popup unmounts, and
        // a focus given back to the row then blurs the field, which commits
        // a blank name, which drops the row. `handoff` says no.
        onOpenChangeComplete={(open) => {
          const pending = pendingNew.current;
          if (open || pending === null) return;
          pendingNew.current = null;
          if (pending.type === "rename") startRename(pending.path);
          else newEntry(pending.parent, pending.kind);
        }}
      >
        <ContextMenuTrigger
          render={<div className="relative flex min-h-0 flex-1 flex-col" />}
          // ⌥-click (Alt-click elsewhere) on a folder opens or shuts the
          // whole branch. Capture, so the click is taken before it reaches
          // the tree's shadow root and the library's own toggle never runs.
          onClickCapture={(event) => {
            if (!event.altKey) return;
            const path = rowPath(event.nativeEvent);
            if (!path?.endsWith("/")) return;
            event.preventDefault();
            event.stopPropagation();
            toggleBranch(path);
          }}
          // Enter renames the focused row, as Finder's does, instead of the
          // library's open/close. Capture, so the tree never sees it; not
          // while a name is being typed, where Enter commits it.
          onKeyDownCapture={(event) => {
            if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
            if (event.metaKey || event.ctrlKey || event.altKey) return;
            if (creating.current || typingIn(event.nativeEvent)) return;
            const path = model.getFocusedPath();
            if (!path || inGit(path)) return;
            event.preventDefault();
            event.stopPropagation();
            startRename(path);
          }}
          // Delete (⌫ on a Mac keyboard) asks to delete the selected rows.
          // Not while a name is being typed: the field's own ⌫ edits it.
          onKeyDown={(event) => {
            if (event.key !== "Backspace" && event.key !== "Delete") return;
            if (creating.current || typingIn(event.nativeEvent)) return;
            // The row the arrows moved to, not the one last clicked: the
            // selection when that row is in it, else that row alone.
            const focused = model.getFocusedPath();
            const targets = deleteTargets(focused ?? undefined);
            if (targets.length === 0) return;
            event.preventDefault();
            setDeleting(targets);
          }}
          onContextMenuCapture={(event) => {
            setMenuPath(rowPath(event.nativeEvent) ?? "");
          }}
          // A drop off a row: the library drops nothing there, so the move
          // to the top is made here. Bubble phase, after the library's own
          // handlers, which have ended their drag by then.
          onDragStart={(event) => {
            const path = rowPath(event.nativeEvent);
            // The library refuses a drag while filtering, naming or on `.git`.
            if (
              !path ||
              event.defaultPrevented ||
              creating.current ||
              query.trim() !== ""
            )
              return;
            const selected = model.getSelectedPaths();
            dragging.current = selected.includes(path) ? [...selected] : [path];
          }}
          onDragOver={(event) => {
            const blank =
              dragging.current !== null && !rowPath(event.nativeEvent);
            if (blank) event.preventDefault();
            setOverTop(
              blank &&
                dragging.current?.some((path) => parentDir(path) !== "") ===
                  true,
            );
          }}
          onDragLeave={(event) => {
            const next = event.relatedTarget;
            if (!(next instanceof Node && event.currentTarget.contains(next)))
              setOverTop(false);
          }}
          onDrop={(event) => {
            const dragged = dragging.current;
            dragging.current = null;
            setOverTop(false);
            if (!dragged || rowPath(event.nativeEvent)) return;
            event.preventDefault();
            moveInto(dragged, "");
          }}
          onDragEnd={() => {
            dragging.current = null;
            setOverTop(false);
          }}
        >
          <FileTree
            model={model}
            className="min-h-0 flex-1"
            style={{
              ...treeHostStyle(dark, "var(--color-background)"),
              ...COMPACT_TREE_STYLE,
            }}
            // A double click keeps the preview tab the first click opened
            // (FE-66/D3).
            onDoubleClick={() => {
              const [path] = model.getSelectedPaths();
              if (path !== undefined && !path.endsWith("/")) pin(path);
            }}
          />
          {overTop && (
            <div
              aria-hidden="true"
              className="bg-primary/5 ring-primary/40 pointer-events-none absolute inset-0 ring-1 ring-inset"
            />
          )}
        </ContextMenuTrigger>
        {menuPath === "" && (
          <BlankMenu
            disabled={!slug || !surface}
            refreshing={refreshing}
            onNew={(kind) => {
              handoff.current = true;
              pendingNew.current = { type: "new", parent: "", kind };
            }}
            onRefresh={onRefresh}
            onOpenTerminal={terminalKey ? () => openInTerminal("") : undefined}
            handsOff={() => handoff.current}
          />
        )}
        {menuPath && (
          <RowMenu
            path={menuPath}
            root={base.root}
            onNew={(kind) => {
              handoff.current = true;
              pendingNew.current = {
                type: "new",
                parent: menuPath.endsWith("/") ? menuPath : parentDir(menuPath),
                kind,
              };
            }}
            onRename={() => {
              handoff.current = true;
              pendingNew.current = { type: "rename", path: menuPath };
            }}
            onOpenTerminal={
              terminalKey ? () => openInTerminal(menuPath) : undefined
            }
            onDelete={() => {
              handoff.current = true;
              setDeleting(deleteTargets(menuPath));
            }}
            handsOff={() => handoff.current}
          />
        )}
      </ContextMenu>
      <DeleteDialog
        targets={deleting}
        describe={describe}
        uncommitted={uncommitted}
        onClose={() => setDeleting(null)}
        onDelete={(targets) => {
          setDeleting(null);
          void remove(targets);
        }}
      />
    </>
  );
}

/** The blank space's menu: new entries at the top, and Refresh. */
function BlankMenu({
  disabled,
  refreshing,
  onNew,
  onRefresh,
  onOpenTerminal,
  handsOff,
}: {
  disabled: boolean;
  refreshing: boolean;
  onNew: (kind: NewKind) => void;
  onRefresh: () => void;
  /** A shell at the repository's top; absent when there is no project. */
  onOpenTerminal?: () => void;
  handsOff: () => boolean;
}) {
  return (
    <ContextMenuContent finalFocus={() => !handsOff()}>
      <ContextMenuItem disabled={disabled} onClick={() => onNew("file")}>
        New File…
      </ContextMenuItem>
      <ContextMenuItem disabled={disabled} onClick={() => onNew("folder")}>
        New Folder…
      </ContextMenuItem>
      <ContextMenuSeparator />
      <ContextMenuItem disabled={!onOpenTerminal} onClick={onOpenTerminal}>
        Open in Terminal
      </ContextMenuItem>
      <ContextMenuItem disabled={refreshing} onClick={onRefresh}>
        Refresh
      </ContextMenuItem>
    </ContextMenuContent>
  );
}

/**
 * A row's context menu: new entries, Finder and the default app, then its
 * paths.
 *
 * A folder's path drops the tree's trailing `/`.
 */
function RowMenu({
  path,
  root,
  onNew,
  onRename,
  onOpenTerminal,
  onDelete,
  handsOff,
}: {
  path: string;
  root: string;
  /** New File or New Folder in this folder, or beside this file. */
  onNew: (kind: NewKind) => void;
  /** Rename this row in the tree. */
  onRename: () => void;
  /** A shell in this folder, or this file's; absent without a project. */
  onOpenTerminal?: () => void;
  /** Ask whether to delete this row. */
  onDelete: () => void;
  /** Whether focus went on elsewhere: it then stays off the tree's row. */
  handsOff: () => boolean;
}) {
  const slug = useFiles((state) => state.slug);
  const folder = useFiles((state) => state.folder);
  const relative = path.replace(/\/+$/, "");
  const absolute = `${root.replace(/\/+$/, "")}/${relative}`;
  const surface = window.desktop?.worktree;
  // Failures (the file went away, a refused executable) have no row to show
  // on; the menu has already closed. Logged, never thrown into the tree.
  const run = (action: () => Promise<void>) =>
    void action().catch((error: unknown) => console.warn(error));
  const copy = (text: string) => run(() => navigator.clipboard.writeText(text));

  return (
    <ContextMenuContent finalFocus={() => !handsOff()}>
      <ContextMenuItem
        disabled={!surface || !slug}
        onClick={() => onNew("file")}
      >
        New File…
      </ContextMenuItem>
      <ContextMenuItem
        disabled={!surface || !slug}
        onClick={() => onNew("folder")}
      >
        New Folder…
      </ContextMenuItem>
      <ContextMenuSeparator />
      <ContextMenuItem
        disabled={!surface || !slug}
        onClick={() =>
          slug && surface && run(() => surface.reveal(slug, relative, folder))
        }
      >
        Reveal in Finder
      </ContextMenuItem>
      <ContextMenuItem disabled={!onOpenTerminal} onClick={onOpenTerminal}>
        Open in Terminal
      </ContextMenuItem>
      <ContextMenuItem
        // Opening an app or a script runs it; main refuses those too. A
        // folder is refused as well (files only): Reveal in Finder opens it.
        disabled={
          !surface || !slug || path.endsWith("/") || LAUNCHABLE.test(path)
        }
        onClick={() =>
          slug &&
          surface &&
          run(() => surface.openDefault(slug, relative, folder))
        }
      >
        Open in Default App
      </ContextMenuItem>
      <ContextMenuSeparator />
      <ContextMenuItem onClick={() => copy(absolute)}>
        Copy Path
      </ContextMenuItem>
      <ContextMenuItem onClick={() => copy(relative)}>
        Copy Relative Path
      </ContextMenuItem>
      <ContextMenuSeparator />
      <ContextMenuItem
        disabled={!surface || !slug || inGit(path)}
        onClick={onRename}
      >
        Rename…
        <Kbd className="ml-auto">↩</Kbd>
      </ContextMenuItem>
      <ContextMenuItem
        variant="destructive"
        // `.git` is never moved, and never deleted from here either.
        disabled={!surface || !slug || inGit(path)}
        onClick={onDelete}
      >
        Delete…
        <Kbd className="ml-auto">⌫</Kbd>
      </ContextMenuItem>
    </ContextMenuContent>
  );
}

/**
 * Delete's confirmation: permanent, so Cancel has the focus.
 *
 * Says exactly what goes: every row by its path, what it is (a file, a
 * folder and how many files are in it), and how many files with changes git
 * has not committed go with it, since those are lost for good.
 *
 * NOTE: Open while `targets` is set. The rows stay on screen while the
 * dialog closes, so they are kept from the last open.
 */
function DeleteDialog({
  targets,
  describe,
  uncommitted,
  onClose,
  onDelete,
}: {
  targets: string[] | null;
  describe: (path: string) => string;
  uncommitted: (targets: string[]) => number;
  onClose: () => void;
  onDelete: (targets: string[]) => void;
}) {
  const cancel = useRef<HTMLButtonElement>(null);
  const [shown, setShown] = useState(targets);
  if (targets !== null && targets !== shown) setShown(targets);
  const rows = targets ?? shown ?? [];
  const single = rows.length === 1 ? rows[0] : undefined;
  const name = single ? baseName(single).replace(/\/$/, "") : "";
  const folders = rows.filter((path) => path.endsWith("/")).length;
  const lost = rows.length ? uncommitted(rows) : 0;
  const what =
    folders === 0
      ? rows.length === 1
        ? "This file is"
        : "These files are"
      : rows.length === 1
        ? "This folder and everything inside it are"
        : "These items, and everything inside the folders, are";
  return (
    <AlertDialog
      open={targets !== null}
      onOpenChange={(open) => !open && onClose()}
    >
      <AlertDialogContent initialFocus={cancel}>
        <AlertDialogHeader>
          <AlertDialogTitle className="break-all">
            {single
              ? `Delete ${name}?`
              : `Delete ${rows.length.toLocaleString()} items?`}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {what} deleted from disk permanently, not moved to the Trash. This
            cannot be undone.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <ul className="bg-muted/50 max-h-48 overflow-y-auto rounded-md border px-3 py-2 text-xs">
          {rows.map((path) => (
            <li key={path} className="flex items-baseline gap-3 py-0.5">
              <Tooltip>
                <TooltipTrigger
                  render={
                    <span className="min-w-0 flex-1 truncate font-mono" />
                  }
                >
                  {path.replace(/\/$/, "")}
                </TooltipTrigger>
                <TooltipContent>{path}</TooltipContent>
              </Tooltip>
              <span className="text-muted-foreground shrink-0">
                {describe(path)}
              </span>
            </li>
          ))}
        </ul>
        {lost > 0 && (
          <p className="text-destructive text-xs">
            {lost.toLocaleString()} {lost === 1 ? "file has" : "files have"}{" "}
            changes git has not committed. They are lost too.
          </p>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel ref={cancel}>Cancel</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            // As every destructive confirmation here: see
            // `projects-section.tsx`.
            className="border-0"
            onClick={() => targets !== null && onDelete(targets)}
          >
            Delete
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
