/**
 * Each sender's colour: an avatar, its name and a tinted bubble. Whole class
 * strings, so Tailwind sees them.
 */
const TONES = [
  {
    avatar: "bg-tone-violet/15 text-tone-violet",
    name: "text-tone-violet",
    bubble: "bg-tone-violet/[0.08] dark:bg-tone-violet/[0.12]",
  },
  {
    avatar: "bg-tone-sky/15 text-tone-sky",
    name: "text-tone-sky",
    bubble: "bg-tone-sky/[0.08] dark:bg-tone-sky/[0.12]",
  },
  {
    avatar: "bg-tone-emerald/15 text-tone-emerald",
    name: "text-tone-emerald",
    bubble: "bg-tone-emerald/[0.08] dark:bg-tone-emerald/[0.12]",
  },
  {
    avatar: "bg-tone-rose/15 text-tone-rose",
    name: "text-tone-rose",
    bubble: "bg-tone-rose/[0.08] dark:bg-tone-rose/[0.12]",
  },
  {
    avatar: "bg-tone-teal/15 text-tone-teal",
    name: "text-tone-teal",
    bubble: "bg-tone-teal/[0.08] dark:bg-tone-teal/[0.12]",
  },
  {
    avatar: "bg-tone-blue/15 text-tone-blue",
    name: "text-tone-blue",
    bubble: "bg-tone-blue/[0.08] dark:bg-tone-blue/[0.12]",
  },
] as const;

/** A sender's colour, the same for the same name every time. */
export function toneOf(key: string): (typeof TONES)[number] {
  let hash = 0;
  for (const char of key) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return TONES[hash % TONES.length] as (typeof TONES)[number];
}

/**
 * Two letters for an avatar: `send-b2` reads `B2`, `content-d6` `D6`,
 * `Web lead` `WL`.
 */
export function initials(name: string): string {
  const words = name.split(/[\s_-]+/).filter(Boolean);
  const last = words.at(-1) ?? name;
  if (words.length > 1 && /\d/.test(last))
    return last.slice(0, 2).toUpperCase();
  if (words.length > 1)
    return `${words[0]?.[0] ?? ""}${last[0] ?? ""}`.toUpperCase();
  return name.slice(0, 2).toUpperCase();
}
