// JSON with its parts coloured: keys, strings, numbers, true/false/null and
// punctuation. Any text reads; what is not JSON stays plain.
import { Fragment } from "react";

/** One token: a key, a string, a number, a literal, punctuation, or text. */
const TOKEN =
  /("(?:[^"\\]|\\.)*")(\s*:)?|(-?\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b)|\b(true|false|null)\b|([{}[\],:])/g;

const TONE = {
  key: "text-sky-700 dark:text-sky-300",
  string: "text-emerald-700 dark:text-emerald-400",
  number: "text-amber-700 dark:text-amber-300",
  literal: "text-violet-700 dark:text-violet-300",
  punctuation: "text-muted-foreground",
} as const;

export function JsonCode({ text }: { text: string }) {
  const out: React.ReactNode[] = [];
  let last = 0;
  for (const match of text.matchAll(TOKEN)) {
    const at = match.index ?? 0;
    if (at > last) out.push(text.slice(last, at));
    const [whole, string, colon, number, literal, punctuation] = match;
    const tone = string
      ? colon
        ? TONE.key
        : TONE.string
      : number
        ? TONE.number
        : literal
          ? TONE.literal
          : punctuation
            ? TONE.punctuation
            : null;
    if (string && colon) {
      out.push(
        <span key={at} className={TONE.key}>
          {string}
        </span>,
        <span key={`${at}:`} className={TONE.punctuation}>
          {colon}
        </span>,
      );
    } else
      out.push(
        tone ? (
          <span key={at} className={tone}>
            {whole}
          </span>
        ) : (
          whole
        ),
      );
    last = at + whole.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return <Fragment>{out}</Fragment>;
}
