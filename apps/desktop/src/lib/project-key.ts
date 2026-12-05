/**
 * A project's key: its cloud id, or its slug when the service has none.
 *
 * The pty host and the session store file every terminal and conversation
 * under it (FE-209).
 *
 * @returns null when no project in `projects` has `slug`.
 */
export function projectKeyOf(
  projects: readonly { id?: string | null; slug: string }[],
  slug: string | undefined,
): string | null {
  const found = slug
    ? projects.find((entry) => entry.slug === slug)
    : undefined;
  return found ? (found.id ?? found.slug) : null;
}
