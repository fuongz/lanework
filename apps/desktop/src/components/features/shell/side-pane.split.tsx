import { type ReactNode, useEffect, useRef, useState } from "react";
import { usePanelRef } from "react-resizable-panels";
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "#/components/ui/resizable";
import { useSidePane } from "#/stores/side-pane";

/** As in app.css, and as the chat's own ease beside a docked panel. */
const GLIDE_MS = 280;
const MIN_PX = 280;

/**
 * The page with the side panel on its right, which glides open and shut.
 *
 * - The panel is always in the layout, at no width while shut: both columns
 *   then have a size to move from, as the rail has (`glide()` in app-shell).
 * - What it shows mounts first and starts to move a frame later, so a heavy
 *   tab delays the glide rather than eating its first frames. It stays until
 *   the panel has shut.
 * - `--side-w` pins it at its full width meanwhile: it slides in from the edge
 *   instead of wrapping again at each frame.
 */
export function SidePaneSplit({
  pane,
  children,
}: {
  pane: ReactNode;
  children: ReactNode;
}) {
  const open = useSidePane((state) => state.open);
  const setWidth = useSidePane((state) => state.setWidth);
  const togglePane = useSidePane((state) => state.togglePane);
  const panelRef = usePanelRef();
  const element = useRef<HTMLDivElement | null>(null);
  const [present, setPresent] = useState(open);
  if (open && !present) setPresent(true);

  useEffect(() => {
    const panel = panelRef.current;
    const group = element.current?.parentElement;
    if (!panel || !group) return;
    // There already: dragged shut, or toggled back before it moved.
    if (panel.isCollapsed() !== open) {
      delete group.dataset.sideGliding;
      if (!open) setPresent(false);
      return;
    }
    const { width } = useSidePane.getState();
    const px = open
      ? Math.max(MIN_PX, (group.clientWidth * width) / 100)
      : panel.getSize().inPixels;
    // On the element, not through a render: in force before the size changes.
    group.style.setProperty("--side-w", `${px}px`);
    group.dataset.sideGliding = "true";
    let timer: number | undefined;
    const frame = window.requestAnimationFrame(() => {
      if (open) panel.resize(`${width}%`);
      else panel.collapse();
      const still = window.matchMedia(
        "(prefers-reduced-motion: reduce)",
      ).matches;
      timer = window.setTimeout(
        () => {
          delete group.dataset.sideGliding;
          if (!open) setPresent(false);
        },
        still ? 0 : GLIDE_MS + 40,
      );
    });
    return () => {
      window.cancelAnimationFrame(frame);
      window.clearTimeout(timer);
    };
  }, [open, panelRef]);

  return (
    <ResizablePanelGroup
      id="lanework:content-split"
      orientation="horizontal"
      onLayoutChanged={(layout, { isUserInteraction }) => {
        if (!isUserInteraction) return;
        const size = layout["side-pane"];
        if (typeof size !== "number") return;
        // Dragged shut past its minimum: that is a hide, its tabs kept.
        if (size < 1) togglePane();
        else setWidth(size);
      }}
    >
      <ResizablePanel id="outlet" minSize="30%">
        {children}
      </ResizablePanel>
      <ResizableHandle
        aria-label="Resize side panel"
        data-testid="side-pane-handle"
        className={present ? undefined : "hidden"}
      />
      <ResizablePanel
        id="side-pane"
        panelRef={panelRef}
        elementRef={element}
        defaultSize="0%"
        minSize={`${MIN_PX}px`}
        maxSize="70%"
        collapsible
        collapsedSize="0px"
      >
        {present && (
          <div
            inert={!open}
            className="side-pane-slot flex min-h-0 w-full flex-1 flex-col"
          >
            {pane}
          </div>
        )}
      </ResizablePanel>
    </ResizablePanelGroup>
  );
}
