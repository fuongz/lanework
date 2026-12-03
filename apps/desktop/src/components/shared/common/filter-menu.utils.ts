import type { IconSvgElement } from "@hugeicons/react";

/** One value a field can be filtered to. */
export interface MenuOption {
  value: string;
  label: string;
}

/** One thing a list can be filtered on, and the values it offers. */
export interface MenuField {
  key: string;
  label: string;
  icon: IconSvgElement;
  options: MenuOption[];
  /**
   * Several values at once, each with a checkbox. The field's selection is
   * then a comma-separated list, and picking a value toggles it without
   * closing the menu.
   */
  multiple?: boolean;
}

/** A multiple field's selection as a set. */
export const pickedOf = (selected: string | undefined) =>
  new Set((selected ?? "").split(",").filter(Boolean));

/** A multiple field's selection with `value` toggled, in the field's order. */
export function toggled(
  field: MenuField,
  selected: string | undefined,
  value: string,
): string {
  const picked = pickedOf(selected);
  if (picked.has(value)) picked.delete(value);
  else picked.add(value);
  return field.options
    .filter((option) => picked.has(option.value))
    .map((option) => option.value)
    .join(",");
}
