import { useEffect } from "react";
import { applyContentFontSize } from "#/lib/content-font-size";
import { usePreferences } from "#/stores/preferences";

/** Follow the app-wide font size picked in Settings → Appearance. */
export function useContentFontSize(): void {
  const contentFontSize = usePreferences((state) => state.contentFontSize);
  useEffect(() => applyContentFontSize(contentFontSize), [contentFontSize]);
}
