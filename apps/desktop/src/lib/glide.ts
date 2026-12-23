/** How far from its target a glide may start, in views: past it, it skips ahead. */
const MAX_VIEWS = 1.5;

/**
 * Scrolls `box` to `target`, easing out, and calls `onDone` once there.
 *
 * NOTE: Not `behavior: "smooth"`. Its target is fixed when it starts, and a
 * chat's moves meanwhile: turns take their height as they come on screen
 * (`content-visibility`), and text streams in. `target` is read each frame.
 *
 * Returns what stops it where it is, `onDone` not called.
 */
export function glideTo(
  box: HTMLElement,
  target: () => number,
  onDone: () => void,
): () => void {
  const view = box.clientHeight;
  const far = view * MAX_VIEWS;
  const from = Math.max(-far, Math.min(far, target() - box.scrollTop));
  const duration = 320 + 180 * Math.min(1, Math.abs(from) / Math.max(1, view));
  let start: number | null = null;
  let raf = 0;
  const step = (now: number) => {
    start ??= now;
    const t = Math.min(1, (now - start) / duration);
    box.scrollTop = target() - from * (1 - t) ** 4;
    if (t < 1) raf = requestAnimationFrame(step);
    else onDone();
  };
  raf = requestAnimationFrame(step);
  return () => cancelAnimationFrame(raf);
}

/** {@link glideTo} the end of `box`, wherever it is by then. */
export function glideToEnd(box: HTMLElement, onDone: () => void): () => void {
  return glideTo(box, () => box.scrollHeight - box.clientHeight, onDone);
}
