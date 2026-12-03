// INF-11: what the updater keeps between launches, the `updater` row of the
// app database's settings (BE-10: once <userData>/updater.json).
import { getSetting, setSetting } from "../app-db/settings";

export interface UpdaterSettings {
  /** "Update automatically". On unless switched off. */
  auto: boolean;
  /**
   * The last version whose release notes were shown, or that was running
   * when this setting was first written. Null until then.
   */
  lastSeenVersion: string | null;
}

/** What was saved, checked; defaults for anything missing or wrong. */
function checkUpdaterSettings(raw: unknown): UpdaterSettings {
  const saved = raw as Partial<Record<keyof UpdaterSettings, unknown>> | null;
  return {
    auto: saved?.auto !== false,
    lastSeenVersion:
      typeof saved?.lastSeenVersion === "string" ? saved.lastSeenVersion : null,
  };
}

export async function readSettings(): Promise<UpdaterSettings> {
  return getSetting(
    "updater",
    checkUpdaterSettings,
    checkUpdaterSettings(null),
  );
}

/**
 * Save `change` over what is held. This run follows it even when it cannot
 * be saved.
 */
export async function writeSettings(
  change: Partial<UpdaterSettings>,
): Promise<UpdaterSettings> {
  const next = { ...(await readSettings()), ...change };
  try {
    setSetting("updater", next);
  } catch {
    // Not saved: the next launch reads the old choice.
  }
  return next;
}
