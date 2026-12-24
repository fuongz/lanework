import { Outlet, useNavigate, useParams } from "@tanstack/react-router";
import { useEffect } from "react";
import { RoutineForm } from "#/components/shared/routines/routine-form";
import { RoutinesList } from "#/components/shared/routines/routines-list";
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "#/components/ui/resizable";
import { usePersistedLayout } from "#/hooks/use-persisted-layout";
import { useRoutines } from "#/stores/routines";

/**
 * The Routines screen (FE-99): the list that stays, and one routine
 * beside it, as the pull request screen is laid out.
 *
 * Main pushes every change (`routines.onChanged`), so there is no poll;
 * focus reads again only to catch what happened while a window was asleep.
 */
export function RoutinesLayout() {
  const { slug } = useParams({ from: "/_app/w/$slug/routines" });
  const navigate = useNavigate();
  const open = useRoutines((state) => state.open);
  const refresh = useRoutines((state) => state.refresh);
  const watch = useRoutines((state) => state.watch);
  const loadRuns = useRoutines((state) => state.loadRuns);
  // A string, so the effect below runs again only when a routine is added
  // or removed, not on every list read that returns new objects. Sorted,
  // since the list is by name and a rename would reorder it.
  const ids = useRoutines(
    (state) =>
      state.routines
        ?.map((entry) => entry.id)
        .sort()
        .join("\n") ?? "",
  );
  const editor = useRoutines((state) => state.editor);
  const closeEditor = useRoutines((state) => state.closeEditor);
  const editing = useRoutines((state) =>
    editor?.kind === "edit"
      ? state.routines?.find((entry) => entry.id === editor.id)
      : undefined,
  );
  const { defaultLayout, onLayoutChanged } = usePersistedLayout(
    "lanework:routines",
    ["list", "detail"],
  );

  useEffect(() => {
    void open(slug);
  }, [open, slug]);

  useEffect(() => watch(), [watch]);

  // Every row says whether its routine is running, failing or when it last
  // ran, and that lives in the runs. Read each once; `watch` keeps loaded
  // runs current from then on.
  useEffect(() => {
    for (const id of ids ? ids.split("\n") : []) void loadRuns(id);
  }, [ids, loadRuns]);

  useEffect(() => {
    const onFocus = () => void refresh();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [refresh]);

  // The dialog is the screen's: leaving the screen closes it.
  useEffect(() => closeEditor, [closeEditor]);

  return (
    <>
      <ResizablePanelGroup
        id="lanework:routines"
        defaultLayout={defaultLayout}
        onLayoutChanged={onLayoutChanged}
      >
        <ResizablePanel
          id="list"
          data-list-column=""
          defaultSize="340px"
          minSize="280px"
          maxSize="45%"
          groupResizeBehavior="preserve-pixel-size"
        >
          <aside aria-label="Routines" className="flex h-full min-h-0 flex-col">
            <RoutinesList />
          </aside>
        </ResizablePanel>
        <ResizableHandle aria-label="Resize routine list" />
        <ResizablePanel id="detail" minSize="40%">
          <Outlet />
        </ResizablePanel>
      </ResizablePanelGroup>
      {editor && (editor.kind === "new" || editing) && (
        <RoutineForm
          key={editor.kind === "new" ? "new" : editor.id}
          routine={editing}
          onClose={closeEditor}
          onSaved={(saved) => {
            closeEditor();
            void navigate({
              to: "/w/$slug/routines/$id",
              params: { slug, id: saved.id },
            });
          }}
        />
      )}
    </>
  );
}
