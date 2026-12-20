import {
  SelectContent,
  SelectItem,
} from "#/components/shared/navigation/select";
import { Select, SelectTrigger, SelectValue } from "#/components/ui/select";
import {
  CONTENT_FONT_SIZES,
  DEFAULT_CONTENT_FONT_SIZE,
  isContentFontSize,
} from "#/lib/content-font-size";
import { usePreferences } from "#/stores/preferences";

/**
 * Fixed font size presets (`12px`, `14px`, `16px`) that scale text across
 * the app (`--lw-font-scale`).
 */
export function ContentFontSizeSelect() {
  const contentFontSize = usePreferences((state) => state.contentFontSize);
  const setContentFontSize = usePreferences(
    (state) => state.setContentFontSize,
  );

  const handleChange = (value: string | null) => {
    const parsed = Number(value);
    if (isContentFontSize(parsed)) {
      setContentFontSize(parsed);
    }
  };

  return (
    <Select value={String(contentFontSize)} onValueChange={handleChange}>
      <SelectTrigger aria-label="Font size" className="w-28 tabular-nums">
        <SelectValue>
          {(value: string) => {
            const parsed = Number(value);
            return `${isContentFontSize(parsed) ? parsed : DEFAULT_CONTENT_FONT_SIZE}px`;
          }}
        </SelectValue>
      </SelectTrigger>
      <SelectContent alignItemWithTrigger={false}>
        {CONTENT_FONT_SIZES.map((size) => (
          <SelectItem key={size} value={String(size)} className="tabular-nums">
            {size}px
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
