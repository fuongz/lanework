// Settings → Power saver (FE-126): whether, and after how long, an idle
// chat's engine ends, and how `lwk` runs for searches (FE-158). Kept as the
// `power` row of the app database's settings (BE-10: once `power.json`). The
// engines' idle sweep reads it on every pass, so a change applies within a
// minute; the lwk mode is handed to `../lwk-serve.ts` when it is saved.
import {
  type CompactWindow,
  checkPowerSettings,
  type LwkMode,
  type PowerSettings,
} from "../../../shared/conversation";
import { getSetting, setSetting } from "../app-db/settings";

/** The saved settings, read once and then held. */
function powerSettings(): PowerSettings {
  return getSetting("power", checkPowerSettings, checkPowerSettings(null));
}

/** The saved settings, read once and then held. */
export async function readPowerSettings(): Promise<PowerSettings> {
  return powerSettings();
}

/** The idle limit in milliseconds, or null when power saver is off. */
export function idleLimitMs(): number | null {
  const settings = powerSettings();
  return settings.enabled ? settings.minutes * 60_000 : null;
}

/** How many idle agents stay warm at once (Settings → Power saver). */
export function warmCap(): number {
  return powerSettings().warmCap;
}

/** How the app runs `lwk` (FE-158), as saved; for the main process's start. */
export async function savedLwkMode(): Promise<LwkMode> {
  return powerSettings().lwkMode;
}

/**
 * Where a conductor compacts by the app's setting (FE-258), read when its
 * process starts.
 */
export function appCompactWindow(): CompactWindow {
  return powerSettings().compactWindow;
}

/** Save `value`, checked, and answer what is now held. */
export async function writePowerSettings(
  value: unknown,
): Promise<PowerSettings> {
  const next = checkPowerSettings(value);
  try {
    setSetting("power", next);
  } catch (error) {
    // Not saved: the copy held still answers this run.
    console.error("Unable to save the power settings:", error);
  }
  return next;
}
