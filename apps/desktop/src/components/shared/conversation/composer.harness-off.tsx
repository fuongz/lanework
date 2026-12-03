import { Link } from "@tanstack/react-router";
import { AGENT_LABELS, type ConversationAgent } from "#/../shared/conversation";
import { TerminalKindIcon } from "#/components/shared/terminal/terminal-kind-icon";

/**
 * In place of the composer, on a conversation whose harness is turned off
 * (FE-202): it stays readable, and says where to turn the harness back on
 * to continue it.
 */
export function HarnessOffNote({ agent }: { agent: ConversationAgent }) {
  const name = AGENT_LABELS[agent];
  return (
    <section
      role="status"
      aria-label={`${name} is turned off`}
      data-testid="composer-harness-off"
      className="bg-card border-border flex items-start gap-3 rounded-2xl border px-3.5 py-3"
    >
      <TerminalKindIcon kind={agent} className="mt-0.5 size-4 shrink-0" />
      <div className="flex min-w-0 flex-col gap-0.5 text-[13px]">
        <span className="font-medium">{name} is turned off</span>
        <span className="text-muted-foreground leading-relaxed">
          This conversation stays readable. To continue it, turn {name} on in{" "}
          <Link
            to="/settings/harness/$cli"
            params={{ cli: agent }}
            className="text-foreground underline underline-offset-2"
          >
            Settings › Harness
          </Link>
          .
        </span>
      </div>
    </section>
  );
}
