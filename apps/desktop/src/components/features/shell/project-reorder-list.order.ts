// The arithmetic of a drag along a list: the project switcher's reorder list
// (`project-reorder-list.tsx`) and the side panel's tabs (`side-pane.tsx`).

/** `slugs` with `slug` moved to where `over` is. */
export function moveSlug(
  slugs: string[],
  slug: string,
  over: string,
): string[] {
  const from = slugs.indexOf(slug);
  const to = slugs.indexOf(over);
  if (from < 0 || to < 0 || from === to) return slugs;
  const next = [...slugs];
  next.splice(from, 1);
  next.splice(to, 0, slug);
  return next;
}

/**
 * How far item `index` steps aside while the dragged one hovers.
 *
 * The lifted one's size, toward the gap it leaves.
 *
 * @param drag The dragged item's index, the index it hovers over, and its
 *   size along the list in pixels; null when nothing is dragged.
 */
export function shiftFor(
  index: number,
  drag: { from: number; to: number; size: number } | null,
): number {
  if (!drag || index === drag.from) return 0;
  if (drag.from < drag.to && index > drag.from && index <= drag.to)
    return -drag.size;
  if (drag.to < drag.from && index >= drag.to && index < drag.from)
    return drag.size;
  return 0;
}
