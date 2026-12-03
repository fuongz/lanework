import type { Project } from "#/../shared/projects";
import { isLocalProject } from "#/stores/session";

// Everything a local board shows that a cloud one does not: the badge, the
// one-click move to the account (FE-52/D7a), and the way back to signing in
// (FE-52/D5).
//
// One file so the switcher, the rail, Settings → Projects and the board
// itself all say "Local" the same way: a quiet outline badge, the app's own,
// never a new colour.

/** A synced local board: read-only, pointing at the cloud board (FE-52/D7a). */
export function isMovedProject(
  project: Pick<Project, "origin" | "movedTo"> | null | undefined,
): boolean {
  return isLocalProject(project) && !!project?.movedTo;
}

/**
 * The projects a picker lists (FE-142): a synced local board is left out once
 * the cloud board it moved to is on the list, so one board never shows twice.
 * Signed out, its cloud board is not listed, and it stays. The active one
 * always stays, so the picker never loses the project on screen.
 */
export function listedProjects(
  projects: Project[],
  activeId: string | null = null,
): Project[] {
  const ids = new Set(projects.map((project) => project.id));
  return projects.filter(
    (project) =>
      !isMovedProject(project) ||
      project.id === activeId ||
      !ids.has(project.movedTo ?? null),
  );
}
