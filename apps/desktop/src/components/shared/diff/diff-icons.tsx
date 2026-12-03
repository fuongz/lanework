import { getBuiltInSpriteSheet } from "@pierre/trees";
import {
  ICON_SET,
  resolver,
  TOKEN_HUE,
} from "#/components/shared/diff/diff-icons.constants";

/**
 * The sprite, installed into the document once.
 *
 * NOTE: Into the LIGHT DOM, because `<use href="#id">` only resolves within
 * its own root and these icons are rendered beside app markup. The tree
 * injects its own copy into its shadow root; the two do not share, and must
 * not: a `<use>` cannot reach across the boundary in either direction.
 *
 * NOTE: The sheet's one non-namespaced id is renamed on the way in. The
 * `nextjs` glyph carries `<linearGradient id="a">`, harmless inside a shadow
 * root and a collision waiting to happen in a document.
 */
const SPRITE_ID = "pierre-file-icon-sprite";

function installSprite(): void {
  // The server build evaluates this module while prerendering; there is no
  // document to install into, and the client installs it before first paint.
  if (typeof document === "undefined") return;
  if (document.getElementById(SPRITE_ID) !== null) return;
  const host = document.createElement("div");
  host.id = SPRITE_ID;
  host.hidden = true;
  host.innerHTML = getBuiltInSpriteSheet(ICON_SET)
    .replace('id="a"', 'id="pierre-file-icon-gradient-a"')
    .replace("url(#a)", "url(#pierre-file-icon-gradient-a)");
  (document.body ?? document.documentElement).append(host);
}

installSprite();

/**
 * The icon for one path.
 *
 * `aria-hidden`, always. It says the same thing as the filename beside it,
 * which is never optional, and an icon that announced "JSON file" would make
 * every row of a file list read twice.
 */
export function FileTypeIcon({
  path,
  className,
  inherit,
}: {
  path: string;
  className?: string;
  /** Drawn in the text's colour, not the file type's: a composer chip. */
  inherit?: boolean;
}) {
  const icon = resolver.resolveIcon("file-tree-icon-file", path);
  const hue = icon.token === undefined ? undefined : TOKEN_HUE[icon.token];
  return (
    <svg
      viewBox={icon.viewBox ?? "0 0 16 16"}
      className={className}
      style={{
        color: inherit
          ? "currentColor"
          : hue === undefined
            ? "var(--color-muted-foreground)"
            : `var(--file-icon-${hue})`,
      }}
      aria-hidden="true"
    >
      <use href={`#${icon.name}`} />
    </svg>
  );
}
