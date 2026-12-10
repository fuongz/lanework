import {
  type KeyboardEvent,
  type PointerEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

/** The zoom range and the factor one button press or key press applies. */
export const MIN_SCALE = 0.25;
export const MAX_SCALE = 4;
export const ZOOM_STEP = 1.2;

/** How far a key press pans, in pixels. */
const KEY_PAN = 48;
/** How much of a zoomed diagram may be dragged out of view, at most. */
const PAN_SLACK = 64;
/** Below this gap a scale counts as being at Fit. */
const FIT_EPSILON = 0.001;

export interface Size {
  width: number;
  height: number;
}

interface View {
  scale: number;
  x: number;
  y: number;
}

/** Either "at Fit" (derived, so a resize keeps it centred) or a user view. */
type Mode = { kind: "fit" } | ({ kind: "free" } & View);

interface Options {
  /** The diagram's natural size; null while there is none. */
  content: Size | null;
  /**
   * Inline use: the box is as tall as the fitted diagram, up to this many
   * pixels. Omit it for a box that fills its parent (the dialog), which is
   * measured instead.
   */
  maxHeight?: number;
  /** Let Fit scale a small diagram up to the box (the dialog), not past 100%. */
  upscale?: boolean;
}

const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value));

/** Where one axis of the content sits: centred if it fits, else kept in reach. */
function place(offset: number, content: number, box: number): number {
  if (content <= box) return (box - content) / 2;
  const slack = Math.min(PAN_SLACK, box / 4);
  return clamp(offset, box - content - slack, slack);
}

/** The natural size of an SVG, from its viewBox (Mermaid's own width is 100%). */
export function measureSvg(svg: SVGSVGElement): Size | null {
  const box = svg.viewBox.baseVal;
  if (box.width > 0 && box.height > 0)
    return { width: box.width, height: box.height };
  const width = Number.parseFloat(svg.getAttribute("width") ?? "");
  const height = Number.parseFloat(svg.getAttribute("height") ?? "");
  return width > 0 && height > 0 ? { width, height } : null;
}

/**
 * Zoom and pan for one box: a CSS transform over the content, pointer events
 * for dragging, a non-passive wheel listener for Ctrl/Cmd zoom and pinch.
 *
 * The scale is absolute (1 is the diagram's natural size). Fit is the scale
 * that shows all of it, and a box at Fit stays centred through a resize.
 * Zooming never changes the box's size; it pans inside it.
 */
export function usePanZoom({ content, maxHeight, upscale = false }: Options) {
  const [viewport, setViewport] = useState<HTMLElement | null>(null);
  const [measured, setMeasured] = useState<Size>({ width: 0, height: 0 });
  const [mode, setMode] = useState<Mode>({ kind: "fit" });
  const [animated, setAnimated] = useState(false);
  const [panning, setPanning] = useState(false);
  const drag = useRef<{
    id: number;
    x: number;
    y: number;
    from: View;
  } | null>(null);

  useEffect(() => {
    if (!viewport) return;
    const read = () =>
      setMeasured({
        width: viewport.clientWidth,
        height: viewport.clientHeight,
      });
    read();
    const observer = new ResizeObserver(read);
    observer.observe(viewport);
    return () => observer.disconnect();
  }, [viewport]);

  const cw = content?.width ?? 0;
  const ch = content?.height ?? 0;

  // Fit and the box height. Inline, the box follows the fitted diagram, so its
  // own height cannot feed back into Fit: the cap does.
  const fitScale = useMemo(() => {
    if (cw <= 0 || ch <= 0 || measured.width <= 0) return 1;
    const byWidth = measured.width / cw;
    const byHeight =
      maxHeight !== undefined
        ? maxHeight / ch
        : measured.height > 0
          ? measured.height / ch
          : byWidth;
    const fit = Math.min(byWidth, byHeight);
    return upscale ? fit : Math.min(1, fit);
  }, [cw, ch, measured, maxHeight, upscale]);

  const boxHeight =
    maxHeight !== undefined && ch > 0
      ? Math.min(Math.ceil(ch * fitScale), maxHeight)
      : undefined;
  const boxW = measured.width;
  const boxH = boxHeight ?? measured.height;

  const min = Math.min(MIN_SCALE, fitScale);
  const max = Math.max(MAX_SCALE, fitScale);

  const view: View = useMemo(() => {
    if (mode.kind === "fit")
      return {
        scale: fitScale,
        x: (boxW - cw * fitScale) / 2,
        y: (boxH - ch * fitScale) / 2,
      };
    return {
      scale: clamp(mode.scale, min, max),
      x: place(mode.x, cw * mode.scale, boxW),
      y: place(mode.y, ch * mode.scale, boxH),
    };
  }, [mode, fitScale, boxW, boxH, cw, ch, min, max]);

  const atFit =
    mode.kind === "fit" || Math.abs(view.scale - fitScale) < FIT_EPSILON;
  const pannable = !atFit && (cw * view.scale > boxW || ch * view.scale > boxH);

  // The latest view, read by handlers that must not re-bind on every frame.
  const live = useRef({
    view,
    fitScale,
    min,
    max,
    boxW,
    boxH,
    cw,
    ch,
    pannable,
  });
  live.current = { view, fitScale, min, max, boxW, boxH, cw, ch, pannable };

  /** Move to a view, snapping to Fit when the scale lands on it. */
  const commit = useCallback((next: View, animate: boolean) => {
    const l = live.current;
    setAnimated(animate);
    if (Math.abs(next.scale - l.fitScale) < FIT_EPSILON) {
      // Written at once, so a second wheel event in the same frame builds on it.
      live.current = {
        ...l,
        view: {
          scale: l.fitScale,
          x: (l.boxW - l.cw * l.fitScale) / 2,
          y: (l.boxH - l.ch * l.fitScale) / 2,
        },
      };
      setMode({ kind: "fit" });
      return;
    }
    live.current = {
      ...l,
      view: {
        scale: next.scale,
        x: place(next.x, l.cw * next.scale, l.boxW),
        y: place(next.y, l.ch * next.scale, l.boxH),
      },
    };
    setMode({ kind: "free", ...next });
  }, []);

  /** Zoom by `factor`, keeping the viewport point (px, py) where it is. */
  const zoomAt = useCallback(
    (px: number, py: number, factor: number, animate = false) => {
      const l = live.current;
      if (l.cw <= 0) return;
      const scale = clamp(l.view.scale * factor, l.min, l.max);
      if (scale === l.view.scale) return;
      const ratio = scale / l.view.scale;
      commit(
        {
          scale,
          x: px - (px - l.view.x) * ratio,
          y: py - (py - l.view.y) * ratio,
        },
        animate,
      );
    },
    [commit],
  );

  const zoomIn = useCallback(() => {
    const l = live.current;
    zoomAt(l.boxW / 2, l.boxH / 2, ZOOM_STEP, true);
  }, [zoomAt]);

  const zoomOut = useCallback(() => {
    const l = live.current;
    zoomAt(l.boxW / 2, l.boxH / 2, 1 / ZOOM_STEP, true);
  }, [zoomAt]);

  const fit = useCallback(() => {
    setAnimated(true);
    setMode({ kind: "fit" });
  }, []);

  /** Pan by a delta, when there is something to pan to. */
  const panBy = useCallback(
    (dx: number, dy: number, animate: boolean) => {
      const l = live.current;
      if (!l.pannable) return;
      commit({ ...l.view, x: l.view.x + dx, y: l.view.y + dy }, animate);
    },
    [commit],
  );

  // A redrawn diagram (source or theme change) keeps the user's zoom if its
  // size is unchanged, and fits again if not.
  const lastSize = useRef<Size | null>(null);
  useEffect(() => {
    const prev = lastSize.current;
    lastSize.current = content ? { width: cw, height: ch } : null;
    if (!content) return;
    if (
      prev &&
      Math.abs(prev.width - cw) < 0.5 &&
      Math.abs(prev.height - ch) < 0.5
    )
      return;
    setAnimated(false);
    setMode({ kind: "fit" });
  }, [content, cw, ch]);

  // Ctrl/Cmd+wheel and a trackpad pinch (a wheel with ctrlKey in Chromium)
  // zoom at the cursor. A plain wheel is left alone so the page scrolls, which
  // is why this listener is native and non-passive: React's is passive.
  useEffect(() => {
    if (!viewport) return;
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 100 : 1;
      const delta = clamp(event.deltaY * unit, -30, 30);
      const rect = viewport.getBoundingClientRect();
      zoomAt(
        event.clientX - rect.left,
        event.clientY - rect.top,
        Math.exp(-delta * 0.0061),
      );
    };
    viewport.addEventListener("wheel", onWheel, { passive: false });
    return () => viewport.removeEventListener("wheel", onWheel);
  }, [viewport, zoomAt]);

  const onPointerDown = useCallback((event: PointerEvent<HTMLElement>) => {
    const l = live.current;
    if (event.button !== 0 || !l.pannable) return;
    // Stops a text selection starting; focus is taken by hand so the keys work.
    event.preventDefault();
    event.currentTarget.focus({ preventScroll: true });
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      from: l.view,
    };
    setPanning(true);
  }, []);

  const onPointerMove = useCallback(
    (event: PointerEvent<HTMLElement>) => {
      const d = drag.current;
      if (!d || d.id !== event.pointerId) return;
      commit(
        {
          ...d.from,
          x: d.from.x + event.clientX - d.x,
          y: d.from.y + event.clientY - d.y,
        },
        false,
      );
    },
    [commit],
  );

  const endDrag = useCallback((event: PointerEvent<HTMLElement>) => {
    if (drag.current?.id !== event.pointerId) return;
    drag.current = null;
    setPanning(false);
    if (event.currentTarget.hasPointerCapture(event.pointerId))
      event.currentTarget.releasePointerCapture(event.pointerId);
  }, []);

  const onKeyDown = useCallback(
    (event: KeyboardEvent<HTMLElement>) => {
      if (event.target !== event.currentTarget) return;
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      const pan: Record<string, [number, number]> = {
        ArrowLeft: [KEY_PAN, 0],
        ArrowRight: [-KEY_PAN, 0],
        ArrowUp: [0, KEY_PAN],
        ArrowDown: [0, -KEY_PAN],
      };
      if (event.key === "+" || event.key === "=") zoomIn();
      else if (event.key === "-") zoomOut();
      else if (event.key === "0") fit();
      else if (pan[event.key]) {
        // At Fit there is nothing to pan, and the arrows keep scrolling the page.
        if (!live.current.pannable) return;
        const [dx, dy] = pan[event.key] as [number, number];
        panBy(dx, dy, true);
      } else return;
      event.preventDefault();
    },
    [zoomIn, zoomOut, fit, panBy],
  );

  return {
    /** Attach to the clipping box: `ref`, focus, keys, drag, double-click. */
    viewportProps: {
      ref: setViewport,
      tabIndex: 0,
      onPointerDown,
      onPointerMove,
      onPointerUp: endDrag,
      onPointerCancel: endDrag,
      onKeyDown,
      onDoubleClick: fit,
    },
    /** Attach to the element that holds the diagram (natural size, origin 0 0). */
    contentStyle: {
      width: cw || undefined,
      height: ch || undefined,
      transformOrigin: "0 0",
      transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})`,
    },
    /** True when the buttons or a reset moved the view: ease it for ~150ms. */
    animated,
    /** For the cursor: a drag would pan, and one is in progress. */
    pannable,
    panning,
    /** The box height to set inline (the fitted diagram, capped); else undefined. */
    boxHeight,
    scale: view.scale,
    fitScale,
    atFit,
    atMin: view.scale <= min + FIT_EPSILON,
    atMax: view.scale >= max - FIT_EPSILON,
    zoomIn,
    zoomOut,
    fit,
  };
}
