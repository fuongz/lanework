import type { PullRef } from "#/../shared/git";
import { PullCard } from "#/components/shared/pulls/pull-card";
import { useIsProjectRepo } from "#/stores/project-pulls";

/**
 * A pull request a command printed, as a card under the commands, when it
 * is one of this project's; nothing for another repository's.
 */
export function ToolPullCard({ slug, pull }: { slug: string; pull: PullRef }) {
  const ours = useIsProjectRepo(slug, pull);
  return ours ? <PullCard slug={slug} number={pull.number} /> : null;
}
