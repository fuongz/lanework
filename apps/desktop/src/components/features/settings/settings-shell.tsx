import { ArrowLeft02Icon, Search01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { Link, useRouterState } from "@tanstack/react-router";
import type { CSSProperties, ReactNode } from "react";
import {
  BroadcastBadge,
  WindowTitlebarHost,
} from "#/components/shared/navigation/window-titlebar";
import { SettingsHeader } from "#/components/shared/settings/settings-header";
import { Input } from "#/components/ui/input";
import { useSettingsSearch } from "#/stores/settings-search";
import { SettingsNav } from "./settings-nav";

const WIDE = /^\/settings\/(config|skills|memory|instructions)(\/|$)/;

/**
 * The full-window settings view: a sidebar of sections beside the open one.
 *
 * Outside `AppShell`. Settings replaces the whole window rather than sitting
 * inside the app's chrome, so it carries its own way back; the app's nav
 * would offer a second, competing one.
 *
 * The sidebar's background lives in CSS (`.settings-sidebar`), not a utility
 * class: the window's opaque ground (`.window-ground`, app.css).
 */
const CARD =
  "bg-background border-panel-edge my-1.5 mr-1.5 flex-1 rounded-lg border";

export function SettingsShell({ children }: { children: ReactNode }) {
  const query = useSettingsSearch((state) => state.query);
  const setQuery = useSettingsSearch((state) => state.setQuery);
  // Config files and Skills are a tree beside an editor (FE-47/D8); Memory
  // and Instructions are a list beside the open file. They take the whole
  // pane and draw their own headers, not a column of rows.
  const wide = useRouterState({
    select: (state) => WIDE.test(state.location.pathname),
  });

  return (
    // The same window as the app shell: a title bar across it, and under it
    // the rail beside an inset card. Every page heads its card with a
    // breadcrumb (`SettingsHeader`, FE-145): drawn here above the pages made
    // of rows, by the file pages (Skills, Config files) themselves.
    //
    // NOTE: The split is stated, not read from `--rail-width`. That variable
    // is the app rail's, and it stays on <html> at whatever width the rail had
    // when the app shell went away.
    // NOTE: `relative overflow-clip`, as the app shell's (app-shell.tsx):
    // a switch's hidden input deep in a long page must not grow the document.
    <div className="window-ground bg-sidebar relative flex h-screen flex-col overflow-clip">
      {/* The title bar holds nothing of a page's any more (the project
          picker left it, FE-145), so it spans the rail only: the window's
          controls and its drag region above "Back to app", and the card
          rises to the top of the window beside it. */}
      <WindowTitlebarHost
        className="settings-titlebar absolute top-0 left-0 z-10 w-60"
        style={{ "--titlebar-split": "15rem" } as CSSProperties}
      />
      <BroadcastBadge className="absolute top-3 right-5 z-20" />
      <div className="flex min-h-0 flex-1">
        {/* Only the nav scrolls: "Back to app" and the search stay put. */}
        <aside className="settings-sidebar flex min-h-0 w-60 shrink-0 flex-col px-2.5 pt-11">
          <Link
            to="/"
            className="hover:bg-rail-hover mt-2 flex h-[30px] shrink-0 items-center gap-2.5 rounded-md px-2 text-[length:calc(13px*var(--lw-font-scale,1))] transition-[background-color,scale] duration-150 ease-out active:scale-[0.98]"
          >
            <HugeiconsIcon
              icon={ArrowLeft02Icon}
              className="size-4"
              strokeWidth={1.5}
            />
            Back to app
          </Link>
          <div className="relative mt-1 mb-1 shrink-0">
            <HugeiconsIcon
              icon={Search01Icon}
              className="text-muted-foreground pointer-events-none absolute top-1/2 left-2 size-4 -translate-y-1/2"
              strokeWidth={1.5}
            />
            <Input
              aria-label="Search settings"
              placeholder="Search settings…"
              // - `md:` too: the base Input drops to `text-xs` at that
              //   breakpoint, which would undo this in any window wider than
              //   768px.
              // - `border-0`, not a transparent border: the base Input's
              //   `border-input` wins the colour, and a transparent border
              //   still leaves a 1px gap under `bg-clip-padding`.
              className="bg-foreground/[0.035] h-[30px] rounded-md border-0 pl-7.5 text-[length:calc(13px*var(--lw-font-scale,1))] md:text-[length:calc(13px*var(--lw-font-scale,1))]"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>
          <div className="-mx-2.5 min-h-0 flex-1 overflow-y-auto px-2.5">
            <SettingsNav />
          </div>
        </aside>
        {wide ? (
          <div className={`${CARD} min-w-0 overflow-hidden`}>{children}</div>
        ) : (
          // The header stays put above the scroller, as a chat's does.
          <div className={`${CARD} flex min-w-0 flex-col overflow-hidden`}>
            <SettingsHeader />
            {/* NOTE: `relative` so a section's `sr-only` heading (absolute) is
                placed in this scroller. Without it the heading's containing
                block is the window: a long page grows <html> and the whole
                window scrolls past the shell. */}
            <div className="relative min-h-0 flex-1 overflow-y-auto">
              <div className="mx-auto max-w-3xl px-10 pt-4 pb-20">
                {children}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
