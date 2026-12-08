import type { Transition } from "motion/react";
import type { HarnessAgent } from "../../../../shared/harness";

export const HARNESS_NAMES: Record<HarnessAgent, string> = {
  claude: "Claude Code",
  codex: "Codex",
  opencode: "OpenCode",
  antigravity: "Antigravity",
};

/**
 * The pill-to-panel morph: low bounce, about half a second.
 *
 * A spring on a layout animation, so it re-targets from wherever it is when
 * the pointer changes its mind halfway.
 */
export const ISLAND_MORPH: Transition = {
  type: "spring",
  bounce: 0.18,
  duration: 0.45,
};

/** The content swap, faster than the container moves so it never squeezes. */
export const ISLAND_SWAP: Transition = {
  duration: 0.16,
  // A strong ease-out: the new words are there at once, not eased in.
  ease: [0.23, 1, 0.32, 1],
};
