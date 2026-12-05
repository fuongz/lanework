// What a conductor's sessions cost at API prices, and how well they hit the
// prompt cache (FE-227/D12), from the tokens FE-226 reads per session.
//
// An estimate, never a bill: on a subscription nothing is billed per token.
// Cache writes are priced at the 5-minute rate (1.25× input), which sessions
// write since FE-227/D3; one that wrote 1-hour cache before cost more.

import type { SessionTokens } from "#/../shared/conversation";

/** USD per million tokens. */
interface Price {
  input: number;
  output: number;
  cacheRead: number;
}

/**
 * Anthropic's first-party API prices (cached 2026-11-03), newest first: the
 * first pattern a model id matches prices it.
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
];

/** A 5-minute cache write, as a share of the input price. */
const CACHE_WRITE_RATE = 1.25;

/** The price of Claude model `model`; null for a model it does not know. */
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
