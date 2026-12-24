import type { Attachment } from "#/../shared/conversation";

/** An attachment drawn where the composer's chip for it was. */
export interface Placed {
  name: string;
  path: string | null;
  image: boolean;
  folder: boolean;
  size?: number;
}

/** Where a prompt's attachments are, by the offset of each `[name]`. */
export interface Placement {
  at: Map<number, { length: number; file: Placed }>;
  /** The offsets of the `@path` mentions an inline chip already shows. */
  skip: Set<number>;
  /** The attachments shown inline, by index: not shown above again. */
  used: Set<number>;
}

/**
 * The `/command` that starts a prompt, and each `@path` or `@conductor` in
 * it, drawn as the composer drew them while it was written (FE-92, FE-93):
 * weighted, with the command's mark. The rest is linked text.
 */
const PROMPT_TOKEN = /^\/[^\s/]+(?=\s|$)|(?<=^|\s)@(?:"(?:[^"\\]|\\.)*"|\S+)/g;

/**
 * Where a prompt's code is: its fenced blocks (to the end when a fence never
 * closes) and inline code spans. A `@` or `/` in there is code, not a token.
 */
const PROMPT_CODE =
  /^ {0,3}(`{3,})[^`\n]*\n[\s\S]*?(?:^ {0,3}\1[ \t]*$|(?![\s\S]))|^ {0,3}(~{3,})[^\n]*\n[\s\S]*?(?:^ {0,3}\2[ \t]*$|(?![\s\S]))|`[^`\n]+`/gm;

/** `[name]`, never a markdown link's text. */
const PLACED_NAME = /\[([^\]\n]{1,200})\](?!\()/g;
const IMAGE_NAME = /\.(?:png|jpe?g|gif|webp)$/i;

export const NO_PLACEMENT: Placement = {
  at: new Map(),
  skip: new Set(),
  used: new Set(),
};

/** A path's last part, its file name; the full path stays in the tooltip. */
export function fileName(path: string): string {
  return path.replace(/\/+$/, "").split("/").pop() || path;
}

/**
 * What an `@` mention names: the path as written, without the quotes main
 * puts around one with a space in it (`@"/a b/c.csv"`, as the CLI reads it).
 */
export function mentionOf(token: string): string {
  const rest = token.slice(1);
  return rest.length > 1 && rest.startsWith('"') && rest.endsWith('"')
    ? rest.slice(1, -1).replace(/\\(.)/g, "$1")
    : rest;
}

/** `pattern`'s matches in a prompt, without the ones inside its code. */
export function outsideCode(text: string, pattern: RegExp): RegExpExecArray[] {
  const code = [...text.matchAll(PROMPT_CODE)].map(
    (m) => [m.index ?? 0, (m.index ?? 0) + m[0].length] as const,
  );
  return [...text.matchAll(pattern)].filter((m) => {
    const at = m.index ?? 0;
    return !code.some(([from, to]) => at >= from && at < to);
  });
}

/** The composer's tokens of a prompt, without the ones inside its code. */
export function promptTokens(text: string): RegExpExecArray[] {
  return outsideCode(text, PROMPT_TOKEN);
}

/**
 * Where a prompt names its attachments: the composer sends each one's chip
 * as `[name]`, and its files and images in the order of those chips.
 *
 * - With an `@…/name` mention (main adds one after the text for each file):
 *   that file, and the mention is not drawn again.
 * - With an attachment of that name (a message still being sent): that one.
 * - The name of an image: the next image the message carries.
 *
 * Any other `[…]` stays as written.
 */
export function placeAttachments(
  text: string,
  attachments: readonly Attachment[],
): Placement {
  const names = outsideCode(text, PLACED_NAME);
  if (!names.length) return NO_PLACEMENT;
  const placement: Placement = {
    at: new Map(),
    skip: new Set(),
    used: new Set(),
  };
  const mentions = promptTokens(text)
    .filter((match) => match[0].startsWith("@"))
    .map((match) => ({ at: match.index ?? 0, path: mentionOf(match[0]) }));
  const unused = (test: (file: Attachment) => boolean) =>
    attachments.findIndex(
      (file, index) => !placement.used.has(index) && test(file),
    );
  for (const match of names) {
    const name = match[1] ?? "";
    const at = match.index ?? 0;
    const length = match[0].length;
    const mention = mentions.find(
      (entry) => !placement.skip.has(entry.at) && fileName(entry.path) === name,
    );
    if (mention) {
      placement.skip.add(mention.at);
      const named = unused((file) => file.path === mention.path);
      if (named !== -1) placement.used.add(named);
      placement.at.set(at, {
        length,
        file: {
          name,
          path: mention.path,
          image: IMAGE_NAME.test(name),
          folder: mention.path.endsWith("/"),
          size: attachments[named]?.size,
        },
      });
      continue;
    }
    let index = unused((file) => file.name === name);
    if (index === -1 && IMAGE_NAME.test(name))
      index = unused((file) => file.mediaType.startsWith("image/"));
    const file = attachments[index];
    if (!file) continue;
    placement.used.add(index);
    placement.at.set(at, {
      length,
      file: {
        name,
        path: file.path,
        image: file.mediaType.startsWith("image/"),
        folder: false,
        size: file.size,
      },
    });
  }
  return placement;
}

/**
 * Whether a prompt is written in markdown worth drawing: a fence, a list, a
 * heading, emphasis or inline code. A prompt with the composer's tokens
 * (`@file`, `/command`, a conductor) outside its code keeps its chips and
 * stays plain text, and so does plain prose, whose line breaks are kept as
 * typed.
 */
export function looksLikeMarkdown(text: string): boolean {
  if (promptTokens(text).length) return false;
  return (
    /^\s*(```|~~~)/m.test(text) ||
    /^\s{0,3}([-*+]|\d+[.)])\s+\S/m.test(text) ||
    /^\s{0,3}#{1,6}\s+\S/m.test(text) ||
    /\*\*[^*\n]+\*\*|__[^_\n]+__/.test(text) ||
    /`[^`\n]+`/.test(text)
  );
}

/**
 * Whether a user prompt body should be parsed and rendered as Markdown
 * instead of raw text (shared by UserBubble and conversation find).
 */
export function shouldRenderPromptMarkdown(
  body: string,
  hasInlineAttachment: boolean,
): boolean {
  return Boolean(body) && !hasInlineAttachment && looksLikeMarkdown(body);
}
