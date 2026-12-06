// Who may message whom, and how often (PD-06/D2, D4). Nothing here imports
// Electron: the question to the user and where the allowed pairs are kept
// (the `messaging` row of the app database's settings, BE-10) are main's
// (deps).
import type { SettingSlot } from "../../app-db/settings";
import type { Endpoint } from "./gateway";
import { MessagingError } from "./gateway";

/** The most messages one pair exchanges in an hour, one way (D4). */
export const MESSAGES_PER_HOUR = 20;
const HOUR_MS = 60 * 60_000;

/** The user's answer to the first message of a pair (D2). */
export type Consent = "once" | "always" | "deny";

/** What is kept: the pairs the user always allows. */
export interface AllowedPairs {
  v: 1;
  pairs: string[];
}

/** The kept pairs, checked: anything that is not a pair is dropped. */
export function allowedPairsOf(raw: unknown): AllowedPairs {
  const pairs = (raw as { pairs?: unknown } | null)?.pairs;
  return {
    v: 1,
    pairs: Array.isArray(pairs)
      ? pairs.filter((pair): pair is string => typeof pair === "string")
      : [],
  };
}

export interface MessagingPolicyDeps {
  /** Where the pairs the user always allows are kept. */
  allowed: SettingSlot<AllowedPairs>;
  /** Ask the user about the first message from `from` to `to`. */
  ask: (from: Endpoint, to: Endpoint, preview: string) => Promise<Consent>;
  now?: () => number;
}

/** A pair's key, one way: the heads, which outlive a switch of agent. */
const pairOf = (from: Endpoint, to: Endpoint) =>
  `${from.project}\0${from.head}\0${to.head}`;

/**
 * The key of the project's Assistant messaging a conductor (BE-17/D6): the
 * two conductors' ids, not their conversations' heads, so the user's answer
 * holds for that conductor's next conversation too, and a conductor with no
 * conversation yet can be asked about before anything starts.
 */
export const conductorPairOf = (
  project: string,
  from: string,
  to: string,
): string => `${project}\0conductor:${from}\0conductor:${to}`;

export function createMessagingPolicy(deps: MessagingPolicyDeps) {
  const now = deps.now ?? Date.now;
  let allowed: Set<string> | null = null;
  const sent = new Map<string, number[]>();
  /** One question per pair at a time: a second message waits on it. */
  const asking = new Map<string, Promise<Consent>>();

  function load(): Set<string> {
    allowed ??= new Set(deps.allowed.get().pairs);
    return allowed;
  }

  /** A failed write is dropped: the pair stays allowed for this run. */
  function save(pairs: Set<string>): void {
    try {
      deps.allowed.set({ v: 1, pairs: [...pairs] });
    } catch {
      // Not saved: the next launch asks again.
    }
  }

  return {
    /**
     * Let the message through, or refuse it: over the hourly limit (D4), or
     * the user did not allow the pair (D2, asked on its first message). A
     * `to` with no conversation yet has an empty `head` and `conversation`.
     *
     * @throws {MessagingError} With what the sender is told.
     */
    async admit(
      from: Endpoint,
      to: Endpoint,
      preview: string,
      /** The pair's key instead of the heads' ({@link conductorPairOf}). */
      pair?: string,
    ): Promise<void> {
      const key = pair ?? pairOf(from, to);
      const recent = (sent.get(key) ?? []).filter((at) => now() - at < HOUR_MS);
      if (recent.length >= MESSAGES_PER_HOUR)
        throw new MessagingError(
          `${MESSAGES_PER_HOUR} messages to ${to.name} in the last hour already: wait, or ask the user.`,
        );
      const pairs = load();
      // A pair the user always allowed by its heads, before BE-17, still is.
      const kept =
        pairs.has(key) ||
        (pair !== undefined && to.head !== "" && pairs.has(pairOf(from, to)));
      if (!kept) {
        let answer = asking.get(key);
        if (!answer) {
          answer = deps.ask(from, to, preview);
          asking.set(key, answer);
          void answer.finally(() => asking.delete(key)).catch(() => {});
        }
        const consent = await answer;
        if (consent === "deny")
          throw new MessagingError(
            `The user did not allow ${from.name} to message ${to.name}.`,
          );
        if (consent === "always" && !pairs.has(key)) {
          pairs.add(key);
          save(pairs);
        }
      }
      recent.push(now());
      sent.set(key, recent);
    },
  };
}
