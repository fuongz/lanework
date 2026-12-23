// The open file's path, a step at a time: each step drops a menu of what sits
// beside it, folders first, and a folder in it opens as a submenu.
//
// Read from the tree's own listing in the Files store, so a menu asks the disk
// only for a folder git ignores that nobody has opened yet.
import { Folder01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { cn } from "cn";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { FileTypeIcon } from "#/components/shared/diff/diff-icons";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "#/components/ui/dropdown-menu";
import { Skeleton } from "#/components/ui/skeleton";
import { useFiles } from "#/stores/files";

/**
 * The rows scroll in a box of their own. The menu's glass is painted inside
 * the popup, so a popup that scrolls takes its own background away with it.
 */
const MENU = "w-56 overflow-hidden p-0";
const MENU_ROWS =
  "max-h-[min(var(--available-height,20rem),20rem)] overflow-x-hidden overflow-y-auto overscroll-contain p-1";

const byName = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: "base",
});

interface Entry {
  /** A tree path: a folder's ends in "/". */
  path: string;
  name: string;
  folder: boolean;
}

/** What `dir` ("" at the top, else "a/b/") holds; null while it is unread. */
function useEntries(dir: string): Entry[] | null {
  const base = useFiles((state) => state.base);
  const loaded = useFiles((state) => state.loaded);
  const madeDirs = useFiles((state) => state.madeDirs);
  const loadDir = useFiles((state) => state.loadDir);

  const unread = useMemo(
    () =>
      !loaded[dir] &&
      [base, ...Object.values(loaded)].some((read) => read?.lazy.includes(dir)),
    [base, loaded, dir],
  );
  // A folder that cannot be read stays unread: shown empty, as in the tree.
  const [asked, setAsked] = useState(false);
  useEffect(() => {
    if (unread) void loadDir(dir).finally(() => setAsked(true));
  }, [unread, dir, loadDir]);

  return useMemo(() => {
    if (unread && !asked) return null;
    const found = new Map<string, Entry>();
    const add = (path: string) => {
      if (path === dir || !path.startsWith(dir)) return;
      const slash = path.indexOf("/", dir.length);
      const folder = slash >= 0;
      const own = folder ? path.slice(0, slash + 1) : path;
      if (found.has(own)) return;
      const name = path.slice(dir.length, folder ? slash : undefined);
      found.set(own, { path: own, name, folder });
    };
    for (const read of [base, ...Object.values(loaded)])
      read?.paths.forEach(add);
    madeDirs.forEach(add);
    return [...found.values()].sort(
      (a, b) =>
        Number(b.folder) - Number(a.folder) || byName.compare(a.name, b.name),
    );
  }, [base, loaded, madeDirs, dir, unread, asked]);
}

/** The rows of one menu. `current` is the open file's path. */
function Entries({
  dir,
  current,
  onOpen,
}: {
  dir: string;
  current: string;
  onOpen: (path: string) => void;
}) {
  const entries = useEntries(dir);
  const here = useRef<HTMLDivElement>(null);
  // The step the menu came from is in view, however long the folder.
  const ready = entries !== null;
  useLayoutEffect(() => {
    if (ready) here.current?.scrollIntoView({ block: "nearest" });
  }, [ready]);

  if (!entries)
    return (
      <div role="status" aria-label="Reading the folder" className="p-2">
        <Skeleton className="h-3 w-32" />
      </div>
    );
  if (entries.length === 0)
    return (
      <p className="text-muted-foreground px-2 py-1.5 text-xs">Empty folder</p>
    );
  return entries.map(({ path, name, folder }) => {
    const on = folder ? current.startsWith(path) : current === path;
    const row = {
      ref: on ? here : undefined,
      "aria-current": on || undefined,
      className: cn(
        on ? "bg-foreground/5 text-foreground" : "text-muted-foreground",
      ),
    };
    if (!folder)
      return (
        <DropdownMenuItem key={path} {...row} onClick={() => onOpen(path)}>
          <FileTypeIcon path={path} className="size-3.5" />
          <span className="truncate">{name}</span>
        </DropdownMenuItem>
      );
    return (
      <DropdownMenuSub key={path}>
        <DropdownMenuSubTrigger {...row}>
          <HugeiconsIcon
            icon={Folder01Icon}
            strokeWidth={1.8}
            aria-hidden="true"
          />
          <span className="truncate">{name}</span>
        </DropdownMenuSubTrigger>
        <DropdownMenuSubContent className={MENU}>
          <div className={MENU_ROWS}>
            <Entries dir={path} current={current} onOpen={onOpen} />
          </div>
        </DropdownMenuSubContent>
      </DropdownMenuSub>
    );
  });
}

export function FileCrumbs({
  path,
  pin,
}: {
  path: string;
  /** Open a picked file in a tab of its own, not in the preview tab. */
  pin: boolean;
}) {
  const openFile = useFiles((state) => state.openFile);
  const segments = path.split("/");
  return segments.map((segment, index) => {
    const last = index === segments.length - 1;
    const dir = segments
      .slice(0, index)
      .map((part) => `${part}/`)
      .join("");
    return (
      <span
        key={dir}
        className={cn(
          "flex min-w-0 items-center gap-1",
          last ? "shrink" : "shrink-[2]",
        )}
      >
        {index > 0 && <span aria-hidden="true">›</span>}
        <DropdownMenu>
          <DropdownMenuTrigger
            className={cn(
              "hover:text-foreground data-popup-open:text-foreground focus-visible:ring-ring/50 flex min-w-0 items-center gap-1 rounded-sm outline-none focus-visible:ring-2",
              last && "text-foreground",
            )}
          >
            {last && <FileTypeIcon path={path} className="size-3.5 shrink-0" />}
            <span className="truncate">{segment}</span>
          </DropdownMenuTrigger>
          {/* Clear of the header's row, or of the card in the side panel. */}
          <DropdownMenuContent sideOffset={14} className={MENU}>
            <div className={MENU_ROWS}>
              <Entries
                dir={dir}
                current={path}
                onOpen={(next) => {
                  if (next !== path) openFile(next, pin);
                }}
              />
            </div>
          </DropdownMenuContent>
        </DropdownMenu>
      </span>
    );
  });
}
