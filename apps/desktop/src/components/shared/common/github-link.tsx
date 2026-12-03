import type { LinkRenderer } from "#/components/shared/common/markdown-body";

/** A GitHub login after an "@", as GitHub accepts one. */
const MENTION =
  /(^|[^\w`/[@.-])@([A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38})(?![\w-])/g;
const PROFILE = /^https:\/\/github\.com\/[A-Za-z0-9-]+$/;

/**
 * `source` with each `@login` written as a link to the profile, so
 * {@link githubLink} draws it as a mention.
 *
 * Outside code only: a fenced block or an inline span keeps its "@" as typed
 * (a decorator, an npm scope). Applied before parsing, not in the parser:
 * mentions are GitHub's, and no other markdown in the app has them.
 */
export function linkMentions(source: string): string {
  return source
    .split(/(```[\s\S]*?(?:```|$)|`[^`\n]*`)/)
    .map((part, index) =>
      index % 2 === 1
        ? part
        : part.replace(
            MENTION,
            (_, lead: string, login: string) =>
              `${lead}[@${login}](https://github.com/${login})`,
          ),
    )
    .join("");
}

/**
 * The link renderer for text that comes from GitHub: a pull request's or an
 * issue's description, and its comments and reviews.
 *
 * - A plain link that opens in the OS browser, like every other GitHub link
 *   in this app; not the chat's preview chip, which asks main to fetch each
 *   page and would do so for every link in a long description.
 * - A mention ({@link linkMentions}) is a tinted pill in the accent the user
 *   picked in Appearance, the shape the chat gives a file.
 * - Only `http(s)`: this is text other people wrote, and a `javascript:` or
 *   `file:` href must stay the text it was written as.
 * - A `[[name]]` means nothing on GitHub, so it stays as written too.
 */
export const githubLink: LinkRenderer = (span) => {
  if (span.wiki || !/^https?:\/\//i.test(span.href)) return span.raw;
  if (span.text.startsWith("@") && PROFILE.test(span.href))
    return (
      <a
        href={span.href}
        target="_blank"
        rel="noreferrer"
        title={span.href}
        className="bg-accent-brand/10 text-accent-brand hover:bg-accent-brand/15 rounded-md px-1 py-px font-medium no-underline transition-colors"
      >
        {span.text}
      </a>
    );
  return (
    <a
      href={span.href}
      target="_blank"
      rel="noreferrer"
      title={span.href}
      className="text-accent-brand decoration-accent-brand/40 hover:decoration-accent-brand underline underline-offset-2 transition-colors"
    >
      {span.text}
    </a>
  );
};
