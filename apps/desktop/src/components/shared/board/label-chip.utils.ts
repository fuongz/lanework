import type { BoardLabel } from "#/../shared/projects";

export const labelOf = (
  labels: BoardLabel[],
  tag: string,
): BoardLabel | undefined => labels.find((label) => label.key === tag);
