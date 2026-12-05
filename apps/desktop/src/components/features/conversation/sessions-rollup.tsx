import { InformationCircleIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import type { SessionTokens } from "#/../shared/conversation";
import { TokenTotal } from "#/components/shared/conversation/token-total";
import { useSessionFacts } from "#/components/shared/conversation/use-session-facts";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "#/components/ui/tooltip";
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
  return (
    <section
      aria-label="Your sessions"
      data-testid="context-sessions"
      className="border-border mt-1 flex flex-col gap-1 border-t px-1.5 pt-2 pb-1 text-xs"
    >
      <header className="flex items-center gap-2">
        <h3 className="text-muted-foreground font-medium">Sessions</h3>
        <span className="text-muted-foreground tabular-nums">
          {sessions.length}
        </span>
        <TokenTotal
          tokens={tokens}
          note={
            counted < sessions.length
              ? `${counted} of ${sessions.length} sessions could be read`
              : "Across every session this conductor started"
          }
          className="ms-auto text-xs"
        />
      </header>
      <dl className="grid grid-cols-[1fr_auto] gap-y-0.5">
        <dt className="text-muted-foreground flex items-center gap-1">
          At API prices
          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  aria-label={PRICE_NOTE}
                  className="hover:text-foreground focus-visible:ring-ring/30 grid size-4 place-items-center rounded-sm outline-none focus-visible:ring-2"
                />
              }
            >
              <HugeiconsIcon
                icon={InformationCircleIcon}
                className="size-3"
                strokeWidth={1.8}
                aria-hidden="true"
              />
            </TooltipTrigger>
            <TooltipContent>
              {priced < counted
                ? `${PRICE_NOTE} ${counted - priced} session${counted - priced === 1 ? " runs a model" : "s run models"} without a known price, left out.`
                : PRICE_NOTE}
            </TooltipContent>
          </Tooltip>
        </dt>
        <dd className="text-end tabular-nums">
          {priced > 0 ? `≈$${usd.toFixed(2)}` : "Unknown"}
        </dd>
        <dt className="text-muted-foreground">Cache hit rate</dt>
        <dd className="text-end tabular-nums">
          {hit !== null ? percent(hit) : "Unknown"}
        </dd>
      </dl>
    </section>
  );
}
