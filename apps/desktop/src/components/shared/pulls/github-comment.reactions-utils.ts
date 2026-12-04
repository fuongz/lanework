import {
  REACTIONS,
  type Reaction,
  type ReactionCount,
} from "../../../../shared/git";

/**
 * `reactions` with the viewer's `content` added or taken back, as GitHub
 * would answer it. Drawn while the write is in flight, so a click shows at
 * once rather than after two round trips.
 */
export function toggledReactions(
  reactions: ReactionCount[],
  content: Reaction,
  on: boolean,
): ReactionCount[] {
  const byContent = new Map(reactions.map((group) => [group.content, group]));
  const was = byContent.get(content);
  const count = Math.max(0, (was?.count ?? 0) + (on ? 1 : -1));
  if (count === 0) byContent.delete(content);
  else byContent.set(content, { content, count, viewerReacted: on });
  return REACTIONS.flatMap((name) => byContent.get(name) ?? []);
}
