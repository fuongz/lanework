/**
 * What Reply puts in the comment box: the comment quoted, as GitHub's "Quote
 * reply" does, then a mention of who wrote it.
 */
export function replyDraft(login: string | null, body: string): string {
  const quoted = body
    .trim()
    .split("\n")
    .slice(0, 8)
    .map((line) => `> ${line}`)
    .join("\n");
  return `${quoted ? `${quoted}\n\n` : ""}${login ? `@${login} ` : ""}`;
}
