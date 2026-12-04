import { type BoardChecklistItem, countChecklist } from "#/../shared/projects";

export const SECTION_NAME: Record<string, string> = {
  decisions: "Decisions",
  verify: "Verify",
};

/**
 * The checklist split into its sections, in the order they were written, each
 * carrying how far through it is.
 *
 * One function for the list and the rail's counters. A rail reading `3/7`
 * beside a section headed `4/7` is the kind of disagreement nobody thinks to
 * test for.
 */
export function sections(items: BoardChecklistItem[]) {
  return [...new Set(items.map((item) => item.section))].map((section) => {
    const rows = items.filter((item) => item.section === section);
    // A "pick ONE" group is one decision, made once any option is picked.
    const { done, total } = countChecklist(rows);
    return { section, rows, done, total };
  });
}
