import { inlines } from "#/lib/markdown";

/** Which column a table is ordered by, and which way. */
export interface TableSort {
  column: number;
  direction: "ascending" | "descending";
}

/** A row and its place in the table as written: its identity when sorted. */
export interface TableRow {
  cells: string[];
  index: number;
}

/** A cell as it reads, without its inline markup. */
export function cellText(cell = ""): string {
  return inlines(cell, { links: true })
    .map((span) => ("text" in span ? span.text : ""))
    .join("")
    .trim();
}

/** Text a cell with nothing to say holds; it sorts last either way. */
const BLANK = /^(?:[-–—]|n\/a)?$/i;

/** `1,234`, `-3.5%`, `$20`, `1.2k`, `350 ms`: sign, digits, unit. */
const NUMBER =
  /^[~≈]?([+\-−]?)([$€£₫]?)((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?|\.\d+)\s*(%|[a-zµ]{0,3})$/i;
const SCALE: Record<string, number> = { k: 1e3, M: 1e6, B: 1e9 };

function numberOf(text: string): { value: number; unit: string } | null {
  const match = NUMBER.exec(text);
  if (!match) return null;
  const [, sign = "", money = "", digits = "", suffix = ""] = match;
  const scale = SCALE[suffix === "K" ? "k" : suffix];
  const value = Number(digits.replaceAll(",", "")) * (scale ?? 1);
  return {
    value: sign === "-" || sign === "−" ? -value : value,
    unit: money + (scale ? "" : suffix),
  };
}

const collator = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: "base",
});

/**
 * `rows` in the order `sort` asks for; as written when it is null.
 *
 * A column whose every cell is a number of one unit goes by value; any other
 * goes by its text (`v2` before `v10`), since `900 ms` and `2 s` do not
 * compare. Blank cells stay last both ways, and equal rows keep their order.
 */
export function sortRows(rows: string[][], sort: TableSort | null): TableRow[] {
  const listed = rows.map((cells, index) => ({ cells, index }));
  if (!sort) return listed;
  const keyed = listed.map((row) => {
    const text = cellText(row.cells[sort.column]);
    return { row, text, blank: BLANK.test(text), number: numberOf(text) };
  });
  const filled = keyed.filter((entry) => !entry.blank);
  const unit = filled[0]?.number?.unit;
  const numeric = filled.every(
    (entry) => entry.number !== null && entry.number.unit === unit,
  );
  const way = sort.direction === "ascending" ? 1 : -1;
  filled.sort(
    (a, b) =>
      way *
      (numeric
        ? (a.number?.value ?? 0) - (b.number?.value ?? 0)
        : collator.compare(a.text, b.text)),
  );
  return [...filled, ...keyed.filter((entry) => entry.blank)].map(
    (entry) => entry.row,
  );
}

/** What a click on `column`'s header does: up, down, then as written. */
export function nextSort(
  sort: TableSort | null,
  column: number,
): TableSort | null {
  if (sort?.column !== column) return { column, direction: "ascending" };
  return sort.direction === "ascending"
    ? { column, direction: "descending" }
    : null;
}

/** A table back as the Markdown it was written in, its rows as given. */
export function tableMarkdown(header: string[], rows: TableRow[]): string {
  const line = (cells: string[]) => `| ${cells.join(" | ")} |`;
  return [
    line(header),
    line(header.map(() => "---")),
    ...rows.map((row) => line(row.cells)),
  ].join("\n");
}
