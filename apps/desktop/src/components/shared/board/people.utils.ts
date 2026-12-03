import type { BoardMember } from "#/../shared/projects";

export const memberOf = (
  members: BoardMember[],
  userId: string | null | undefined,
): BoardMember | undefined =>
  userId ? members.find((member) => member.userId === userId) : undefined;

/**
 * What to call whoever did something.
 *
 * Falls back to the raw ref rather than to "Unknown". A machine id or an agent
 * slug is not in the directory and never will be (an agent is not an
 * account), and the slug is the true answer to "who did this".
 */
export function personName(
  members: BoardMember[],
  userId: string | null | undefined,
  fallback?: string | null,
): string {
  return memberOf(members, userId)?.name ?? fallback ?? userId ?? "Someone";
}
