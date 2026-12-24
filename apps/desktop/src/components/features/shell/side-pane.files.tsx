import { useMatchRoute, useRouter } from "@tanstack/react-router";
import { useEffect, useLayoutEffect } from "react";
import { FilesLayout } from "#/components/shared/repo/embedded-repo";
import { useFiles } from "#/stores/files";
import { type SidePaneFileTab, useSidePane } from "#/stores/side-pane";

/** Whether the Files store has `tab`'s project and folder on screen. */
function holds(tab: SidePaneFileTab): boolean {
  const files = useFiles.getState();
  return files.slug === tab.slug && files.folder === (tab.folder?.index ?? 0);
}

/**
 * One file alone, without the tree. The Files store shows one file at a time:
 * the tab on screen puts its own there. Beside the project's Files page, which
 * picks that one file, the tab keeps to its own instead.
 */
export function SidePaneFile({ tab }: { tab: SidePaneFileTab }) {
  const matchRoute = useMatchRoute();
  const beside = Boolean(
    matchRoute({ to: "/w/$slug/files", params: { slug: tab.slug } }),
  );
  const held = useFiles(
    (state) =>
      state.slug === tab.slug &&
      state.folder === (tab.folder?.index ?? 0) &&
      state.tabs.some((item) => item.path === tab.path),
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: only another tab, or the Files page leaving, puts its file on screen; the store's own changes are `useFileTabs`'.
  useLayoutEffect(() => {
    const files = useFiles.getState();
    if (holds(tab) && files.active === tab.path) return;
    if (beside && held) return;
    files.reveal(tab.slug, tab.path, { folder: tab.folder });
  }, [tab.key, beside]);
  return (
    <FilesLayout
      slug={tab.slug}
      tree={false}
      pinned={beside && held ? tab.path : undefined}
    />
  );
}

/** Closes a file's tab, asking first when it has unsaved edits. */
export function closeFileTab(tab: SidePaneFileTab) {
  const { closeTab } = useSidePane.getState();
  // Another folder's draft is kept, and asked about on quit.
  if (!holds(tab)) return closeTab(tab.key);
  const files = useFiles.getState();
  files.confirmDiscard({
    reason: "close",
    paths: [tab.path],
    proceed: () => {
      files.close(tab.path);
      closeTab(tab.key);
    },
  });
}

/**
 * Keeps the file tabs with the Files store: a file closed or deleted there
 * takes its tab with it, a renamed one keeps it, and one opened from a file
 * tab (a Markdown link, ⌘P, a ⌘⇧F result) gets its own. Not while the
 * project's Files page is on screen: that one shows it.
 */
export function useFileTabs() {
  const router = useRouter();
  useEffect(
    () =>
      useFiles.subscribe((now, before) => {
        // Another project or folder came on screen: no file was opened.
        if (now.slug !== before.slug || now.folder !== before.folder) return;
        if (now.tabs === before.tabs && now.active === before.active) return;
        const pane = useSidePane.getState();
        const open = new Set(now.tabs.map((item) => item.path));
        const shown = pane.tabs.find((tab) => tab.key === pane.activeId);
        for (const tab of pane.tabs) {
          if (tab.kind !== "file" || !holds(tab) || open.has(tab.path))
            continue;
          const at = before.tabs.findIndex((item) => item.path === tab.path);
          if (at < 0) continue;
          // Renamed, or a preview another file took over: the same place.
          const next =
            now.tabs.length === before.tabs.length ? now.tabs[at] : undefined;
          if (next) pane.moveFile(tab.key, next.path);
          else pane.closeTab(tab.key);
        }
        if (
          shown?.kind === "file" &&
          holds(shown) &&
          open.has(shown.path) &&
          now.active &&
          now.active !== before.active &&
          !router.matchRoute({
            to: "/w/$slug/files",
            params: { slug: shown.slug },
          })
        )
          pane.openFile(shown.slug, now.active, shown.folder);
      }),
    [router],
  );
}
