import type { HarnessAgent } from "#/../shared/harness";
import type { TerminalKind } from "#/../shared/terminal";
import { TerminalKindIcon } from "#/components/shared/terminal/terminal-kind-icon";
import { Antigravity } from "#/components/ui/svgs/antigravity";
import { cn } from "#/lib/utils";

/**
 * The mark for an agent: Claude's, Codex's, OpenCode's and Antigravity's own,
 * or a terminal glyph. The one mark every harness list, rail and report draws.
 *
 * NOTE: Antigravity is not a terminal kind, so its mark lives here rather than
 * in `TerminalKindIcon`, which stays the tab strip's. Its mark is full color
 * and reads on light and dark alike, as Claude's does.
 */
export function AgentMark({
  kind,
  className,
  muted = false,
}: {
  kind: TerminalKind | HarnessAgent;
  className?: string;
  /** A harness that is off: the mark turns grayscale and fades. */
  muted?: boolean;
}) {
  const classes = cn(className, muted && "opacity-60 grayscale");
  if (kind === "antigravity")
    return <Antigravity aria-hidden="true" className={classes} />;
  return <TerminalKindIcon kind={kind} className={classes} />;
}
