/** What a link in a Markdown file points at, read from its `href` alone. */
export type RepoLink =
  /** A web page: handed to the browser. */
  | { kind: "web"; url: string }
  /** A file in the repository, by its path from the repository root. */
  | { kind: "file"; path: string; line?: number }
  /** Nothing to follow: another scheme, or a path that leaves the repository. */
  | { kind: "plain" };

const SCHEME = /^[a-z][a-z0-9+.-]*:/i;
const LINE = /^L(\d+)(?:-L?\d+)?$/i;

function decode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/**
 * Read a link written in the Markdown file at `from` (a path from the
 * repository root).
 *
 * A relative `href` resolves against the file's folder, a `/`-led one against
 * the repository root. A path that climbs out of the root is `plain`, so a
 * link can never name a file outside the repository. `#L12` and `#L12-20`
 * carry the line; any other fragment is dropped (the file opens at its top).
 */
export function resolveRepoLink(href: string, from: string): RepoLink {
  const target = href.trim();
  if (target.startsWith("//")) return { kind: "plain" };
  if (SCHEME.test(target)) {
    return /^https?:/i.test(target)
      ? { kind: "web", url: target }
      : { kind: "plain" };
  }

  const hashAt = target.indexOf("#");
  const fragment = hashAt < 0 ? "" : target.slice(hashAt + 1);
  const beforeHash = hashAt < 0 ? target : target.slice(0, hashAt);
  const queryAt = beforeHash.indexOf("?");
  const rawPath = decode(
    queryAt < 0 ? beforeHash : beforeHash.slice(0, queryAt),
  );

  const match = LINE.exec(fragment);
  const line = match ? Number(match[1]) : undefined;
  const withLine = (path: string): RepoLink =>
    line && line > 0 ? { kind: "file", path, line } : { kind: "file", path };

  // `#section` alone: the file we are in.
  if (rawPath === "") return fragment ? withLine(from) : { kind: "plain" };
  if (rawPath.endsWith("/")) return { kind: "plain" };

  const folder = from.split("/").slice(0, -1);
  const segments = rawPath.startsWith("/") ? [] : folder;
  const out = [...segments];
  for (const part of rawPath.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (out.length === 0) return { kind: "plain" };
      out.pop();
    } else out.push(part);
  }
  if (out.length === 0) return { kind: "plain" };
  return withLine(out.join("/"));
}
