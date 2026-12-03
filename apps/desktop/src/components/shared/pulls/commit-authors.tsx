import { UserAvatar } from "#/components/shared/common/user-avatar";
import { TerminalKindIcon } from "#/components/shared/terminal/terminal-kind-icon";
import { cn } from "#/lib/utils";
import type { CommitAgent } from "../../../../shared/git";

const AGENT_NAMES: Record<CommitAgent, string> = {
  claude: "Claude",
  codex: "Codex",
};

/**
 * Who wrote a commit, as GitHub stacks them: the author's picture, then the
 * logo of each coding agent that co-authored it, overlapping by a little.
 */
export function CommitAuthors({
  login,
  agents,
  className,
}: {
  login: string | null;
  agents: CommitAgent[];
  /** The size of each face, e.g. `size-4`. */
  className?: string;
}) {
  if (!login && agents.length === 0) return null;
  const names = [login, ...agents.map((agent) => AGENT_NAMES[agent])]
    .filter(Boolean)
    .join(" and ");
  return (
    <span className="flex shrink-0 items-center" title={names}>
      {login && <UserAvatar seed={login} className={cn("size-4", className)} />}
      {agents.map((agent, index) => (
        <span
          key={agent}
          className={cn(
            "bg-background ring-background grid size-4 place-items-center rounded-full ring-2",
            (login || index > 0) && "-ml-1",
            className,
          )}
        >
          <TerminalKindIcon kind={agent} className="size-[70%]" />
        </span>
      ))}
      <span className="sr-only">{names}</span>
    </span>
  );
}
