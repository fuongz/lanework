import { splitHandoffText, type Turn } from "#/../shared/conversation";
import { turnText } from "#/lib/conversation-format";
import { splitQuotes } from "#/lib/quote";

// Where a quote was taken from. A sent quote is only its text (`quoteBlock`),
// so the message it quotes is the nearest one before it that says the same.

/** Marks one message bubble, or a table or code standing beside them. */
const BUBBLE = "[data-bubble]";
/** What a turn quotes is not what it says. */
const QUOTES = "[data-quotes]";
/** A block of text, where there are no bubbles. */
const TEXT_BLOCK = "table,pre,li,p,h1,h2,h3,h4,h5,h6,blockquote";
/** Fewer letters than this, one line of a quote could be from anywhere. */
const LINE_MIN = 8;

/**
 * `text` down to its letters and digits: a selection has none of the
 * markdown, list numbers and table pipes its source is written with.
 */
function squash(text: string): string {
  return text
    .replace(/^\s*(?:```|~~~).*$/gm, "")
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/gm, "")
    .replace(/\]\([^)\n]*\)/g, "]")
    .normalize("NFC")
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, "");
}

/** What a turn says, squashed; "" for one nobody quotes. */
function said(turn: Turn): string {
  if (turn.role === "assistant") return squash(turnText(turn));
  if (turn.role !== "user") return "";
  const text = splitHandoffText(turn.text)?.message ?? turn.text;
  return squash(splitQuotes(text).rest);
}

/** The text drawn in `node`, squashed, without what it quotes. */
function drawn(node: Element): string {
  if (node.matches(QUOTES)) return "";
  if (!node.querySelector(QUOTES)) return squash(node.textContent ?? "");
  return [...node.children].map(drawn).join("");
}

/** The smallest element of `root` that holds all of `text`. */
function smallest(root: Element, text: string): Element | null {
  if (!text || !drawn(root).includes(text)) return null;
  let at = root;
  for (;;) {
    const next = [...at.children].find((child) => drawn(child).includes(text));
    if (!next) return at;
    at = next;
  }
}

/** What to look for: the whole quote, then its longest line alone. */
function needles(lines: string[]): string[] {
  const whole = squash(lines.join("\n"));
  const longest = lines
    .map(squash)
    .reduce((best, line) => (line.length > best.length ? line : best), "");
  return [whole, longest.length >= LINE_MIN ? longest : ""].filter(
    (text, index, all) => text && all.indexOf(text) === index,
  );
}

/**
 * The turn `lines` were quoted from: the nearest before the turn `before`
 * (the last, for a message not in the transcript yet), or null.
 */
export function quotedTurn(
  turns: readonly Turn[],
  before: string | null,
  lines: string[],
): string | null {
  const at = turns.findIndex((turn) => turn.id === before);
  const earlier = (at < 0 ? turns : turns.slice(0, at)).toReversed();
  for (const text of needles(lines)) {
    const found = earlier.find((turn) => said(turn).includes(text));
    if (found) return found.id;
  }
  return null;
}

/** The bubble (or block of text) of the turn `root` that `lines` are in. */
export function quotedElement(root: HTMLElement, lines: string[]): HTMLElement {
  // A reply quotes a message's opening, which may run over several bubbles:
  // then the one its first line is in.
  const [whole = "", ...rest] = needles(lines);
  for (const text of [whole, squash(lines[0] ?? ""), ...rest]) {
    const node = smallest(root, text);
    const block =
      node?.closest<HTMLElement>(BUBBLE) ??
      node?.closest<HTMLElement>(TEXT_BLOCK);
    if (block && root.contains(block)) return block;
  }
  return root.querySelector<HTMLElement>(BUBBLE) ?? root;
}

/** Lights `node` up for a moment: this is the one. */
export function flash(node: HTMLElement): void {
  const brand = "var(--accent-brand)";
  // NOTE: A bubble's ring is drawn inside it: a turn off screen contains its
  // paint (`content-visibility`), which would cut one drawn around it.
  const [on, off] = node.matches(BUBBLE)
    ? [
        { outline: `2px solid ${brand}`, outlineOffset: "-2px" },
        { outline: "2px solid transparent", outlineOffset: "-2px" },
      ]
    : [
        {
          backgroundColor: `color-mix(in oklab, ${brand} 18%, transparent)`,
          borderRadius: "6px",
        },
        { backgroundColor: "transparent", borderRadius: "6px" },
      ];
  node.animate([on, { ...on, offset: 0.45 }, off], {
    duration: 1400,
    easing: "ease-out",
  });
}
