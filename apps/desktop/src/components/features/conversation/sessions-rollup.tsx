import {
  Coins01Icon,
  MessageMultiple01Icon,
  PercentCircleIcon,
} from "@hugeicons/core-free-icons";
import type { SessionTokens } from "#/../shared/conversation";
import { ContextRow } from "#/components/shared/agents/conversation-facts";
import {
  TOKENS_ICON,
  TokenTooltip,
  tokenTotalText,
} from "#/components/shared/conversation/token-total";
import { useSessionFacts } from "#/components/shared/conversation/use-session-facts";
import { addTokens, cacheHitRate, estimateUSD } from "#/lib/session-cost";
import { useConductorSessions } from "./conductor-sessions.list";

/** What the ≈$ is (FE-177/D3's words): the API's price, not a bill. */
const PRICE_NOTE =
  "Estimated at API prices from each session's tokens and model, cache writes at the 5-minute rate. On a Claude subscription this is not what you are billed.";

/** A share as a whole percent. */
const percent = (share: number) => `${Math.round(share * 100)}%`;

/**
 * Every session conductor `conductor` started, rolled up for its context
 * popover (FE-227/D12): their tokens, what they would cost at API prices and
 * how much of their input the cache served. The tokens are FE-226's, read
 * from each session's transcript. Nothing while it has no session.
 */
export function SessionsRollup({
  project,
  conductor,
}: {
  project: string;
  conductor: string;
}) {
  const { sessions } = useConductorSessions(project, conductor);
  const facts = useSessionFacts(project, sessions);
  if (sessions.length === 0) return null;
  let tokens: SessionTokens | null = null;
  let usd = 0;
  let priced = 0;
  for (const { session } of sessions) {
    const own = facts[session.id];
    if (!own?.tokens) continue;
    tokens = addTokens(tokens, own.tokens);
    const cost = estimateUSD(own.tokens, own.settings?.model);
    if (cost !== null) {
      usd += cost;
      priced += 1;
    }
  }
  const counted = sessions.filter(
    ({ session }) => facts[session.id]?.tokens,
  ).length;
  const hit = tokens ? cacheHitRate(tokens) : null;
  const tokensNote =
    counted < sessions.length
      ? `${counted} of ${sessions.length} sessions could be read`
      : "Across every session this conductor started";
  return (
    <section
      aria-label="Your sessions"
      data-testid="context-sessions"
      className="border-border mt-1 border-t px-1.5 pt-1 text-[length:calc(13px*var(--lw-font-scale,1))]"
    >
      <dl className="flex flex-col">
        <ContextRow
          icon={MessageMultiple01Icon}
          label="Sessions"
          value={sessions.length}
        />
        <ContextRow
          icon={TOKENS_ICON}
          label="Tokens"
          value={
            tokens ? (
              <TokenTooltip tokens={tokens} note={tokensNote}>
                <span>{tokenTotalText(tokens)}</span>
              </TokenTooltip>
            ) : (
              "Unknown"
            )
          }
        />
        <ContextRow
          icon={Coins01Icon}
          label="At API prices"
          value={priced > 0 ? `≈$${usd.toFixed(2)}` : "Unknown"}
          note={
            priced < counted
              ? `${PRICE_NOTE} ${counted - priced} session${counted - priced === 1 ? " runs a model" : "s run models"} without a known price, left out.`
              : PRICE_NOTE
          }
        />
        <ContextRow
          icon={PercentCircleIcon}
          label="Cache hit rate"
          value={hit !== null ? percent(hit) : "Unknown"}
        />
      </dl>
    </section>
  );
}
