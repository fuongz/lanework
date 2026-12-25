import {
  Add01Icon,
  ArrowExpand01Icon,
  CenterFocusIcon,
  MinusSignIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { cn } from "cn";
import { type ReactNode, useEffect, useRef, useState } from "react";
import {
  measureSvg,
  usePanZoom,
} from "#/components/shared/common/markdown-body.pan-zoom";
import { Button } from "#/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "#/components/ui/dialog";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "#/components/ui/tooltip";

/** The inline box is capped at this share of the window's height. */
const INLINE_HEIGHT_SHARE = 0.7;
/** The inline box's padding, top and bottom together (`p-3`). */
const INLINE_PADDING = 24;

/** One pill button: an icon, a tooltip that names it, an aria-label. */
function PillButton({
  label,
  icon,
  disabled,
  onClick,
}: {
  label: string;
  icon: typeof Add01Icon;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={label}
            disabled={disabled}
            onClick={onClick}
          />
        }
      >
        <HugeiconsIcon icon={icon} strokeWidth={1.8} aria-hidden="true" />
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

/**
 * A diagram's SVG in a box you can zoom and pan.
 *
 * Inline (no `fill`) the box is as tall as the fitted diagram, up to 70% of
 * the window; zooming pans inside it and never grows it. With `fill` it takes
 * its parent's whole area (the expand dialog) and Fit scales a small diagram
 * up to it. The controls float at the bottom-right: on hover or focus inside
 * the nearest `group/code` ancestor, or always with `fill`.
 *
 * The SVG is drawn at its natural size and moved by a transform. A new `svg`
 * of the same size (a theme switch) keeps the zoom; a different size fits.
 */
export function MermaidView({
  svg,
  fill = false,
  bare = false,
  onExpand,
}: {
  svg: SVGSVGElement;
  fill?: boolean;
  /** In the chat: straight on the page, with no box around it. */
  bare?: boolean;
  /** Shows the Expand button; the dialog's own view passes none. */
  onExpand?: () => void;
}) {
  const [windowHeight, setWindowHeight] = useState(() => window.innerHeight);
  useEffect(() => {
    const onResize = () => setWindowHeight(window.innerHeight);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  // Measured from the node itself, so the size is stable across a re-draw that
  // keeps the diagram's shape. Held in state because the hook compares sizes.
  const [size, setSize] = useState(() => measureSvg(svg));
  useEffect(() => {
    const next = measureSvg(svg);
    setSize((prev) =>
      prev && next && prev.width === next.width && prev.height === next.height
        ? prev
        : next,
    );
  }, [svg]);

  const zoom = usePanZoom({
    content: size,
    maxHeight: fill
      ? undefined
      : Math.max(120, windowHeight * INLINE_HEIGHT_SHARE - INLINE_PADDING),
    upscale: fill,
  });

  const slot = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!size) return;
    // Mermaid sizes its SVG to 100% of the box with a max-width; at a natural
    // size and a transform, neither applies.
    svg.style.maxWidth = "none";
    svg.style.width = `${size.width}px`;
    svg.style.height = `${size.height}px`;
    svg.style.display = "block";
    slot.current?.replaceChildren(svg);
  }, [svg, size]);

  const percent = Math.round(zoom.scale * 100);

  return (
    <TooltipProvider delay={300}>
      <div
        className={cn(
          "relative min-w-0",
          fill
            ? "h-full"
            : bare
              ? "py-1"
              : "bg-foreground/[0.04] rounded-lg p-3",
        )}
      >
        {/* biome-ignore lint/a11y/useSemanticElements: a fieldset is for form controls; this is a focusable pan/zoom surface with its own keys. */}
        <div
          role="group"
          {...zoom.viewportProps}
          aria-label="Diagram. Plus and minus zoom, 0 fits, arrow keys pan."
          style={fill ? undefined : { height: zoom.boxHeight }}
          className={cn(
            "focus-visible:ring-accent-brand relative overflow-hidden rounded-md outline-none focus-visible:ring-2",
            fill && "h-full",
            zoom.pannable && "touch-none select-none",
            zoom.pannable && (zoom.panning ? "cursor-grabbing" : "cursor-grab"),
          )}
        >
          <div
            ref={slot}
            style={zoom.contentStyle}
            className={cn(
              zoom.animated &&
                "transition-transform duration-150 ease-out motion-reduce:transition-none",
            )}
          />
        </div>
        <div
          className={cn(
            "bg-background/90 absolute right-1.5 bottom-1.5 flex items-center gap-0.5 rounded-md p-0.5 shadow-sm transition-opacity",
            !fill &&
              "opacity-0 group-focus-within/code:opacity-100 group-hover/code:opacity-100",
          )}
        >
          <PillButton
            label="Zoom out"
            icon={MinusSignIcon}
            disabled={zoom.atMin}
            onClick={zoom.zoomOut}
          />
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={`Zoom ${percent}%, press to fit`}
                  onClick={zoom.fit}
                  className="w-auto min-w-10 px-1 tabular-nums"
                />
              }
            >
              {percent}%
            </TooltipTrigger>
            <TooltipContent>Fit to view</TooltipContent>
          </Tooltip>
          <PillButton
            label="Zoom in"
            icon={Add01Icon}
            disabled={zoom.atMax}
            onClick={zoom.zoomIn}
          />
          <PillButton label="Fit" icon={CenterFocusIcon} onClick={zoom.fit} />
          {onExpand && (
            <PillButton
              label="Expand"
              icon={ArrowExpand01Icon}
              onClick={onExpand}
            />
          )}
        </div>
      </div>
    </TooltipProvider>
  );
}

/**
 * The diagram in a near-fullscreen dialog with the same controls, fitted to
 * the bigger area. Esc and the close button close it.
 */
export function MermaidDialog({
  svg,
  open,
  onOpenChange,
}: {
  /** A copy of the diagram: the inline view keeps its own node. */
  svg: SVGSVGElement;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}): ReactNode {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex h-[90vh] w-[94vw] max-w-none flex-col gap-2 sm:max-w-none">
        <DialogTitle className="sr-only">Diagram</DialogTitle>
        <DialogDescription className="sr-only">
          Zoom and pan the diagram. Escape closes it.
        </DialogDescription>
        <div className="min-h-0 flex-1">
          <MermaidView svg={svg} fill />
        </div>
      </DialogContent>
    </Dialog>
  );
}
