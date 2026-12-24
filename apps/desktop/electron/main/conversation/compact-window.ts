// Where a conductor's process compacts (FE-258), set once as it starts: a
// Claude conductor through CLAUDE_CODE_AUTO_COMPACT_WINDOW, an Antigravity
// one through AGY_CLI_AUTO_COMPACT_OVERRIDE. Sessions, workers and routines
// never get either: only a process `compactsEarly` says is a conductor's.
//
// 200k, the default, is PD-12's: every call re-reads the whole history, so a
// smaller window caps what each costs. Left at the CLI's window the Assistant
// compacted at about 367k and cost about $56/day at list rates; conductors at
// 200k cut mean context by 44% (.agents/research/2026-12-08-cache-efficiency.md).
// Claude compacts about 33k below its window.

import {
  COMPACT_ENV,
  type CompactAgent,
  type CompactEnv,
  type CompactWindow,
  resolveCompactWindow,
} from "../../../shared/conversation";
import type { EngineTarget } from "../orchestration/engine-tap";
import { shellEnv } from "../terminal/shell-env";

/**
 * The conductor's own limit, else the app's (FE-258/D2): main's lookup, read
 * at each start so a change applies from the next process on (D8).
 */
export type CompactWindowOf = (
  target: EngineTarget,
  agent: CompactAgent,
) => Promise<CompactWindow>;

/**
 * How far below its window Claude compacts, in tokens: at 200k, conductors
 * compacted at about 167k (the cache study above).
 */
const CLAUDE_COMPACT_MARGIN = 33_000;

/**
 * Set `agent`'s compact variable on `env` for a conductor's process.
 *
 * The environment's own value, even empty, wins and is left as it is; else
 * the conductor's limit, else the app's, else 200k (PD-12). The CLI's own
 * limit sets nothing. A lookup that fails counts as 200k, the limit every
 * conductor had before.
 *
 * @param early Whether the process compacts early at all (`compactsEarly`):
 *   false for a session, a worker or a routine, which keep the CLI's own.
 * @returns About where it compacts, in tokens, for the context meter (for
 *   Claude, its margin below the window); undefined when it is not a
 *   conductor's, or the CLI decides.
 */
export async function applyCompactWindow(
  env: Record<string, string | undefined>,
  agent: CompactAgent,
  early: boolean,
  target: EngineTarget,
  windowOf?: CompactWindowOf,
): Promise<number | undefined> {
  if (!early) return undefined;
  const name = COMPACT_ENV[agent];
  const own = Object.hasOwn(env, name) ? (env[name] ?? "") : undefined;
  const choice =
    own === undefined && windowOf
      ? await windowOf(target, agent).catch(() => undefined)
      : undefined;
  const resolved = resolveCompactWindow(agent, own, choice, undefined);
  if (resolved.value !== null) env[name] = resolved.value;
  if (resolved.tokens === null) return undefined;
  const at =
    agent === "claude"
      ? resolved.tokens - CLAUDE_COMPACT_MARGIN
      : resolved.tokens;
  return at > 0 ? at : undefined;
}

/**
 * What the environment the CLIs start with sets for each one's compact
 * variable (FE-258/D6): set, even empty, it wins over both settings.
 */
export function compactEnv(
  env: Record<string, string | undefined> = shellEnv(process.env),
): CompactEnv {
  return {
    claude: Object.hasOwn(env, COMPACT_ENV.claude)
      ? (env[COMPACT_ENV.claude] ?? null)
      : null,
    antigravity: Object.hasOwn(env, COMPACT_ENV.antigravity)
      ? (env[COMPACT_ENV.antigravity] ?? null)
      : null,
  };
}
