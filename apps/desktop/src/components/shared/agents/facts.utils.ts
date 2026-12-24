/**
 * A Claude model's context window, guessed.
 *
 * Claude Code writes none down (FE-38/D2). Haiku's was 200k before Haiku 5;
 * any other model's is taken to be 1M, and a context already past 200k can
 * only be in a 1M window.
 *
 * @returns null for a model that is not Claude's.
 */
export function claudeWindow(
  model: string | null,
  tokens: number,
): number | null {
  if (!model?.startsWith("claude-")) return null;
  if (tokens > 200_000) return 1_000_000;
  return /^claude-haiku-[1-4]\b/.test(model) ? 200_000 : 1_000_000;
}

/** `claude-haiku-4-5-20251001` → `Haiku 4.5`; any other model as named. */
export function modelLabel(model: string): string {
  const claude = /^claude-([a-z]+)-(\d+)-(\d+)(?:-\d{8})?$/.exec(model);
  if (!claude?.[1]) return model;
  return `${claude[1][0]?.toUpperCase()}${claude[1].slice(1)} ${claude[2]}.${claude[3]}`;
}

/** A length of time as a person reads it: `68s`, `4m 12s`, `1h 3m`. */
export function durationText(ms: number): string | null {
  if (!Number.isFinite(ms) || ms < 0) return null;
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

/** A token count, short: `980`, `14.2k`, `142k`, `1.4M`. */
export function tokenText(count: number): string {
  const short = (value: number) => value.toFixed(1).replace(/\.0$/, "");
  if (count < 1000) return `${Math.round(count)}`;
  if (count < 99_950) return `${short(count / 1000)}k`;
  if (count < 999_500) return `${Math.round(count / 1000)}k`;
  return `${short(count / 1_000_000)}M`;
}

/**
 * An estimate in dollars, marked as one: `≈ $0.73`.
 *
 * Under a cent is said so, rather than `≈ $0.00`.
 */
export function costText(usd: number): string {
  if (usd < 0.01) return "< $0.01";
  return `≈ $${usd.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}
