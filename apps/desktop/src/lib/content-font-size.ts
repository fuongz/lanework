export const CONTENT_FONT_SIZES = [12, 14, 16] as const;
export type ContentFontSize = (typeof CONTENT_FONT_SIZES)[number];

export const DEFAULT_CONTENT_FONT_SIZE: ContentFontSize = 14;

const LEGACY_CONTENT_FONT_SIZE: Record<string, ContentFontSize> = {
  small: 12,
  default: 14,
  large: 16,
};

export function isContentFontSize(value: unknown): value is ContentFontSize {
  return (
    typeof value === "number" &&
    (CONTENT_FONT_SIZES as readonly number[]).includes(value)
  );
}

export function readContentFontSize(value: unknown): ContentFontSize {
  if (isContentFontSize(value)) return value;
  if (typeof value === "string" && value in LEGACY_CONTENT_FONT_SIZE) {
    return LEGACY_CONTENT_FONT_SIZE[value] as ContentFontSize;
  }
  return DEFAULT_CONTENT_FONT_SIZE;
}

/**
 * Returns the unitless font scale factor for a `ContentFontSize` preset
 * (`12px` → `12/14`, `14px` → `1`, `16px` → `16/14`).
 */
export function fontScaleFactor(size: ContentFontSize): number {
  return size / DEFAULT_CONTENT_FONT_SIZE;
}

/**
 * Applies `--lw-font-scale` on `<html>` so all UI, content, code, diff, and
 * terminal text scales proportionally while leaving `html { font-size }`,
 * icons, borders, and spacing untouched. `14px` removes the property so the
 * stylesheet defaults (`1`) apply.
 */
export function applyContentFontSize(
  size: ContentFontSize,
  root: HTMLElement | undefined = typeof document !== "undefined"
    ? document.documentElement
    : undefined,
): void {
  if (!root) return;
  if (size === DEFAULT_CONTENT_FONT_SIZE) {
    root.style.removeProperty("--lw-font-scale");
    return;
  }
  root.style.setProperty("--lw-font-scale", String(fontScaleFactor(size)));
}
