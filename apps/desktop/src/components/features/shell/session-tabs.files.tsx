// The open files as window tabs (FE-214), after the chats: the Files page
// keeps no strip of its own. A single click in the tree opens a file in the
// preview tab (italic), which the next one replaces; a double click, or an
// edit, keeps it. A file already open is switched to, not opened again.
import { Cancel01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useNavigate } from "@tanstack/react-router";
import { FileTypeIcon } from "#/components/shared/diff/diff-icons";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "#/components/ui/tooltip";
import { cn } from "#/lib/utils";
import { useFiles } from "#/stores/files";

type FileTab = ReturnType<typeof useFiles.getState>["tabs"][number];

function basename(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

const NO_FILES: FileTab[] = [];

/** A file tab's `data-tab` key in the strip, and in its shortcut order. */
export const fileTabKey = (path: string) => `file:${path}`;

/**
 * The project's open file tabs, in the strip's order. The store holds one
 * project's files at a time: another's are not these.
 */
export function useFileTabs(slug: string | undefined): FileTab[] {
  const filesSlug = useFiles((state) => state.slug);
  const tabs = useFiles((state) => state.tabs);
  return slug && filesSlug === slug ? tabs : NO_FILES;
}

/** Opens a file tab as a click on its chip does. */
export function useShowFile(slug: string | undefined, onFiles: boolean) {
  const navigate = useNavigate();
  const activate = useFiles((state) => state.activate);
  return (path: string) => {
    activate(path);
    if (!onFiles && slug)
      void navigate({ to: "/w/$slug/files", params: { slug } });
  };
}

export function FileChips({
  slug,
  onFiles,
  activeClass,
}: {
  slug: string;
  /** The Files page is on screen: its file's tab is the open one. */
  onFiles: boolean;
  /** The open chip's look, the chats' own. */
  activeClass: string;
}) {
  const tabs = useFileTabs(slug);
  const show = useShowFile(slug, onFiles);
  const active = useFiles((state) => state.active);
  const buffers = useFiles((state) => state.buffers);
  const pin = useFiles((state) => state.pin);
  const requestClose = useFiles((state) => state.requestClose);
  if (tabs.length === 0) return null;

  return (
    <>
      {tabs.map((tab) => {
        const selected = onFiles && tab.path === active;
        const dirty = buffers[tab.path]?.dirty === true;
        const name = basename(tab.path);
        return (
          <div
            key={tab.path}
            data-tab={fileTabKey(tab.path)}
            onAuxClick={(event) => {
              if (event.button !== 1) return;
              event.preventDefault();
              requestClose([tab.path]);
            }}
            className={cn(
              "group/tab relative flex h-8 max-w-56 min-w-28 shrink-0 items-center rounded-lg border transition-colors duration-150",
              selected
                ? activeClass
                : "text-muted-foreground hover:text-foreground border-transparent bg-foreground/[0.04] hover:bg-rail-hover",
            )}
          >
            <Tooltip>
              <TooltipTrigger
                render={
                  <button
                    type="button"
                    role="tab"
                    aria-selected={selected}
                    onClick={() => show(tab.path)}
                    // A double click keeps it, as an editor's preview tab.
                    onDoubleClick={() => pin(tab.path)}
                    className="flex h-full min-w-0 flex-1 items-center gap-2 px-2.5 text-left text-[length:calc(13px*var(--lw-font-scale,1))] outline-none"
                  />
                }
              >
                <span className="grid size-4 shrink-0 place-items-center transition-opacity duration-150 group-hover/tab:opacity-0 group-has-[button:focus-visible]/tab:opacity-0">
                  {dirty ? (
                    <>
                      <span
                        aria-hidden="true"
                        className="bg-foreground/70 size-2 rounded-full"
                      />
                      <span className="sr-only">Unsaved</span>
                    </>
                  ) : (
                    <FileTypeIcon path={tab.path} className="size-3.5" />
                  )}
                </span>
                <span
                  className={cn(
                    "truncate pr-0.5",
                    selected && "font-medium",
                    tab.preview && "italic",
                  )}
                >
                  {name}
                </span>
              </TooltipTrigger>
              <TooltipContent>{tab.path}</TooltipContent>
            </Tooltip>
            <button
              type="button"
              aria-label={`Close ${name}`}
              onClick={() => requestClose([tab.path])}
              className={cn(
                "text-muted-foreground hover:text-foreground hover:bg-foreground/[0.06] absolute top-1/2 left-2 grid size-5 -translate-y-1/2 place-items-center rounded-md transition-opacity duration-150",
                "opacity-0 group-hover/tab:opacity-100 focus-visible:opacity-100",
              )}
            >
              <HugeiconsIcon
                icon={Cancel01Icon}
                className="size-3"
                strokeWidth={2}
                aria-hidden="true"
              />
            </button>
          </div>
        );
      })}
    </>
  );
}
