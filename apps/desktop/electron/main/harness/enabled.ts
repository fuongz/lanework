// Each harness's Enabled switch (FE-202), kept in the `harnesses` row of the
// app database's settings, and what main asks before offering or starting
// anything with a harness.
//
// NOTE: Imports nothing of `harness/index.ts`: the usage, setup and
// conversation code reading the switch would otherwise pull in the update
// checker. The probe there tells this file what is installed instead
// ({@link noteInstalled}).
import type { HarnessAgent } from "../../../shared/harness";
import {
  checkHarnessesSetting,
  effectiveHarnesses,
  HARNESSES_SETTING_KEY,
  type HarnessesSetting,
  harnessDisabledMessage,
  harnessEnabledChannels,
  LAST_HARNESS_MESSAGE,
} from "../../../shared/harness-enabled";
import { TERMINAL_AGENTS } from "../../../shared/terminal";
import { getSetting, setSetting } from "../app-db/settings";
import { broadcast, handle } from "../ipc";
import { arity, oneOf } from "../ipc-args";

/** Whether each CLI is installed, as the last answered probe found it. */
const installed: Partial<Record<HarnessAgent, boolean>> = {};

/** Told whenever an effective switch changed. */
const listeners = new Set<(enabled: Record<HarnessAgent, boolean>) => void>();

function setting(): HarnessesSetting {
  return getSetting(HARNESSES_SETTING_KEY, checkHarnessesSetting, {});
}

/** Each harness's effective switch, defaults applied (D3). */
export function enabledHarnessMap(): Record<HarnessAgent, boolean> {
  return effectiveHarnesses(setting(), installed);
}

/** Whether `agent` is enabled: chosen on, or never chosen and installed. */
export function isHarnessEnabled(agent: HarnessAgent): boolean {
  return enabledHarnessMap()[agent];
}

/**
 * Whether the user turned `agent` off themselves.
 *
 * NOTE: What the version probe skips. A harness off only by default (not
 * installed) is still probed, or installing it later would never be seen.
 */
export function isHarnessTurnedOff(agent: HarnessAgent): boolean {
  return setting().enabled?.[agent] === false;
}

/** The enabled harnesses, in the app's order. */
export function enabledHarnesses(): HarnessAgent[] {
  const map = enabledHarnessMap();
  return TERMINAL_AGENTS.filter((agent) => map[agent]);
}

/**
 * Refuse starting something new with a disabled harness.
 *
 * @throws When `agent` is disabled, with a message the user can act on.
 */
export function assertHarnessEnabled(agent: HarnessAgent): void {
  if (!isHarnessEnabled(agent)) throw new Error(harnessDisabledMessage(agent));
}

/**
 * Hear every change of an effective switch: a choice, or a probe that
 * found a CLI installed or gone.
 *
 * @returns Stops hearing.
 */
export function onHarnessesChanged(
  listener: (enabled: Record<HarnessAgent, boolean>) => void,
): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function tell(before: Record<HarnessAgent, boolean>): void {
  const after = enabledHarnessMap();
  if (TERMINAL_AGENTS.every((agent) => before[agent] === after[agent])) return;
  broadcast(harnessEnabledChannels.changed, after);
  for (const listener of listeners) {
    try {
      listener(after);
    } catch (error) {
      console.error("Unable to tell of a harness switch", error);
    }
  }
}

/** Waiting on {@link whenHarnessesKnown}. */
const waiting = new Set<() => void>();

/** Whether every harness's switch is settled: chosen, or probed. */
function allKnown(): boolean {
  const chosen = setting().enabled ?? {};
  return TERMINAL_AGENTS.every(
    (agent) => chosen[agent] !== undefined || installed[agent] !== undefined,
  );
}

/**
 * Wait until every switch is settled: chosen by the user, or its CLI
 * probed. For the launch's config writes (D4), which must not write into a
 * CLI that turns out not to be installed.
 *
 * NOTE: Gives up after `timeoutMs`; a harness still unknown then reads as
 * enabled, as it does everywhere before its probe answers.
 */
export function whenHarnessesKnown(timeoutMs = 30_000): Promise<void> {
  if (allKnown()) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      waiting.delete(done);
      resolve();
    };
    const timer = setTimeout(done, timeoutMs);
    timer.unref();
    waiting.add(done);
  });
}

/** What the harness probe found: called only when the shell answered. */
export function noteInstalled(agent: HarnessAgent, there: boolean): void {
  if (installed[agent] === there) return;
  const before = enabledHarnessMap();
  installed[agent] = there;
  tell(before);
  if (allKnown()) for (const done of [...waiting]) done();
}

/**
 * Turn `agent` on or off, and keep the choice.
 *
 * @throws When it would leave no harness enabled, or the setting cannot be
 *   saved (this run follows the choice all the same).
 */
export function setHarnessEnabled(
  agent: HarnessAgent,
  on: boolean,
): Record<HarnessAgent, boolean> {
  const before = enabledHarnessMap();
  if (!on && before[agent] && enabledHarnesses().length <= 1)
    throw new Error(LAST_HARNESS_MESSAGE);
  const current = setting();
  const next: HarnessesSetting = {
    enabled: { ...current.enabled, [agent]: on },
  };
  try {
    setSetting(HARNESSES_SETTING_KEY, next);
  } finally {
    tell(before);
    if (allKnown()) for (const done of [...waiting]) done();
  }
  return enabledHarnessMap();
}

export function registerHarnessEnabled(devUrl?: string): void {
  handle(harnessEnabledChannels.get, devUrl, async (args) => {
    arity(args, 0, "get takes no arguments");
    return enabledHarnessMap();
  });
  handle(harnessEnabledChannels.set, devUrl, async (args) => {
    const [agent, on] = arity(args, 2, "set takes an agent and true or false");
    if (typeof on !== "boolean") throw new Error("set takes true or false");
    return setHarnessEnabled(
      oneOf(agent, TERMINAL_AGENTS, "Unknown agent"),
      on,
    );
  });
}
