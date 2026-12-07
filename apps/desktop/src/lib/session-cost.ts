// What a conductor's sessions cost at API prices, and how well they hit the
// prompt cache (FE-227/D12), from the tokens FE-226 reads per session.
//
// An estimate, never a bill: on a subscription nothing is billed per token.
// Cache writes are priced at the 5-minute rate (1.25× input), which sessions
// write since FE-227/D3; one that wrote 1-hour cache before cost more.
// OpenAI bills no cache write, and Codex reports none (`cacheWrite` null).
//
// Read by the conductor's sessions popover and by Reports (PD-13), so both
// price a model the same way.

import type { SessionTokens } from "#/../shared/conversation";

/** USD per million tokens. */
interface Price {
  input: number;
  output: number;
  cacheRead: number;
}

/**
 * An OpenAI model id exactly: alone or after a provider prefix
 * (`openai/gpt-5.2`), with an optional date snapshot (`-2025-08-07`). Ids
 * differ in price by a suffix (`-mini`, `-codex`), so none matches another.
 */
function openaiId(id: string): RegExp {
  const escaped = id.replaceAll(".", "\\.");
  return new RegExp(`(^|/)${escaped}(-\\d{4}-\\d{2}-\\d{2})?$`);
}

/**
 * OpenAI's API prices, Standard tier, USD per 1M text tokens: input, cached
 * input, output. Read 2026-12-07 from
 * - https://developers.openai.com/api/docs/pricing
 *   (platform.openai.com/docs/pricing redirects there)
 * - https://developers.openai.com/api/docs/models/<id>, for each id below
 *   that has a page
 *
 * Short context (≤272K input tokens) where the page lists two tiers: Reports
 * sees a day's totals, not each request's length, so a long-context request
 * is priced a little under.
 *
 * NOTE: Not priced, so shown as "—" (never guessed):
 * - `codex-auto-review`: no model page (404) and not on the pricing page.
 * - The `-pro` models: the pricing page gives no cached-input price.
 * - Specialized and trusted-access rows (search, cyber).
 */
function openaiPrices(): [RegExp, Price][] {
  const table: [string, number, number, number][] = [
    // id, input, cached input, output
    ["gpt-6.2-astra", 8, 0.4, 40],
    ["gpt-6.2-sol", 2, 0.1, 10],
    ["gpt-6.1-sol", 2, 0.1, 10],
    ["gpt-6.1-terra", 1, 0.05, 5],
    ["gpt-6-astra", 10, 1, 50],
    ["gpt-6-sol", 2, 0.2, 10],
    ["gpt-6-luna", 0.1, 0.01, 0.5],
    ["gpt-5.6-sol", 5, 0.5, 30],
    ["gpt-5.6-terra", 2, 0.2, 12],
    ["gpt-5.6-luna", 0.2, 0.02, 1.2],
    ["gpt-5.5", 5, 0.5, 30],
    ["gpt-5.4", 2.5, 0.25, 15],
    ["gpt-5.4-mini", 0.75, 0.075, 4.5],
    ["gpt-5.4-nano", 0.2, 0.02, 1.25],
    ["gpt-5.3-codex", 1.75, 0.175, 14],
    ["gpt-5.2-codex", 1.75, 0.175, 14],
    ["gpt-5.2", 1.75, 0.175, 14],
    ["gpt-5.1-codex-max", 1.25, 0.125, 10],
    ["gpt-5.1-codex-mini", 0.25, 0.025, 2],
    ["gpt-5.1-codex", 1.25, 0.125, 10],
    ["gpt-5.1", 1.25, 0.125, 10],
    ["gpt-5-codex", 1.25, 0.125, 10],
    ["gpt-5", 1.25, 0.125, 10],
    ["gpt-5-mini", 0.25, 0.025, 2],
    ["gpt-5-nano", 0.05, 0.005, 0.4],
    ["codex-mini-latest", 1.5, 0.375, 6],
  ];
  return table.map(([id, input, cacheRead, output]) => [
    openaiId(id),
    { input, output, cacheRead },
  ]);
}

/**
 * Anthropic's first-party API prices (cached 2026-11-03), newest first: the
 * first pattern a model id matches prices it. Then OpenAI's, by exact id.
 */
const PRICES: readonly [RegExp, Price][] = [
  [/(fable|mythos)-5-2/, { input: 8, output: 40, cacheRead: 0.2 }],
  [/fable|mythos/, { input: 10, output: 50, cacheRead: 1 }],
  [/opus-5-5/, { input: 4, output: 20, cacheRead: 0.2 }],
  [/opus/, { input: 5, output: 25, cacheRead: 0.5 }],
  [/sonnet-5-5/, { input: 2, output: 10, cacheRead: 0.1 }],
  [/sonnet-5/, { input: 2, output: 10, cacheRead: 0.2 }],
  [/sonnet/, { input: 3, output: 15, cacheRead: 0.3 }],
  [/haiku-5-5/, { input: 0.1, output: 0.5, cacheRead: 0.01 }],
  [/haiku/, { input: 1, output: 5, cacheRead: 0.1 }],
  ...openaiPrices(),
];

/** A 5-minute cache write, as a share of the input price. */
const CACHE_WRITE_RATE = 1.25;

/** The price of model `model`; null for a model it does not know. */
export function priceOf(model: string | null | undefined): Price | null {
  if (!model) return null;
  const id = model.toLowerCase();
  return PRICES.find(([pattern]) => pattern.test(id))?.[1] ?? null;
}

/** What `tokens` cost on `model` at API prices, in USD; null when unpriced. */
export function estimateUSD(
  tokens: SessionTokens,
  model: string | null | undefined,
): number | null {
  const price = priceOf(model);
  if (!price) return null;
  const write = (tokens.cacheWrite ?? 0) * price.input * CACHE_WRITE_RATE;
  return (
    (tokens.input * price.input +
      tokens.output * price.output +
      tokens.cacheRead * price.cacheRead +
      write) /
    1_000_000
  );
}

/**
 * The share of input read from the cache: cache reads over all input
 * (uncached, read and written). Null when there was no input.
 */
export function cacheHitRate(tokens: SessionTokens): number | null {
  const all = tokens.input + tokens.cacheRead + (tokens.cacheWrite ?? 0);
  return all > 0 ? tokens.cacheRead / all : null;
}

/** `a` and `b` added up; null when neither is known. */
export function addTokens(
  a: SessionTokens | null,
  b: SessionTokens | null,
): SessionTokens | null {
  if (!a || !b) return a ?? b;
  return {
    input: a.input + b.input,
    output: a.output + b.output,
    cacheRead: a.cacheRead + b.cacheRead,
    cacheWrite:
      a.cacheWrite === null && b.cacheWrite === null
        ? null
        : (a.cacheWrite ?? 0) + (b.cacheWrite ?? 0),
    subagents: a.subagents || b.subagents,
  };
}
