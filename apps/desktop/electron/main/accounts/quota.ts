// Each instance's quota (FE-196, FE-197/D4a): what Settings and the island
// show beside every instance. Lanework never suggests moving to another
// account (t3code's lesson): the person picks an instance themselves.
//
// NOTE: Read only when a page asks, never on a timer, and kept for
// QUOTA_TTL_MS so a panel that opens and folds does not ask again. Only
// percentages and times leave: the credential is read and used inside
// `instanceUsage`, and nothing here logs.
import type { HarnessInstance, InstanceQuota } from "../../../shared/accounts";
import { instanceUsage } from "../terminal/usage";
import { recordUsage } from "../terminal/usage-history";
import { probeInstance } from "./instances";

/** How long one instance's reading is kept. */
const QUOTA_TTL_MS = 2 * 60_000;

const cache = new Map<
  string,
  { at: number; reading: Promise<InstanceQuota> }
>();

/** `instance`'s quota windows, read with its own credential. */
export function instanceQuota(
  instance: HarnessInstance,
): Promise<InstanceQuota> {
  const hit = cache.get(instance.id);
  if (hit && Date.now() - hit.at < QUOTA_TTL_MS) return hit.reading;
  const reading = (async (): Promise<InstanceQuota> => {
    const who = await probeInstance(instance).catch(() => null);
    if (!who?.signedIn)
      return { id: instance.id, signedIn: false, windows: {}, at: Date.now() };
    const windows = await instanceUsage(instance).catch(() => ({}));
    const at = Date.now();
    // FE-197: another account's readings feed the forecast island too, as
    // the default's do; the default records its own in `usage.ts`.
    if (!instance.isDefault) record(instance, windows, at);
    return { id: instance.id, signedIn: true, windows, at };
  })();
  cache.set(instance.id, { at: Date.now(), reading });
  return reading;
}

/** Minutes in each window, as the history keys them. */
const WINDOW_MINUTES = { "five-hour": 300, weekly: 10080 } as const;

/** Record one account's reading in the usage history, once per reading. */
function record(
  instance: HarnessInstance,
  windows: InstanceQuota["windows"],
  at: number,
): void {
  const readings = (["five-hour", "weekly"] as const).flatMap((window) => {
    const read = windows[window];
    return read
      ? [
          {
            usedPercent: read.usedPercent,
            windowMinutes: WINDOW_MINUTES[window],
            resetsAt: read.resetsAt,
          },
        ]
      : [];
  });
  const agent = instance.harness;
  // Antigravity's history is kept per quota group, which one account
  // reading (the fuller group of each window) does not carry.
  if (readings.length > 0 && agent !== "opencode" && agent !== "antigravity")
    recordUsage(agent, readings, at, instance.id);
}

/**
 * Drop every kept reading: an instance was added, renamed or removed, or its
 * sign-in started, and what it read as may no longer hold.
 */
export function forgetQuotas(): void {
  cache.clear();
}
