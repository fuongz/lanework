// The composer's unsent text and settings, kept in localStorage by
// conversation — or `new:<slug>` for the new-conversation page — so they
// outlive a switch to another one, or a restart.
import {
  type ComposerSettings,
  EFFORTS,
  type Effort,
  PERMISSIONS,
  type Permission,
} from "../../shared/conversation";
import { readStored, writeStored } from "./stored";

const PREFIX = "lanework.draft.";
const SETTINGS_PREFIX = "lanework.draft.settings.";

/**
 * Drafts of deleted conversations: never written again, though the open
 * composer still flushes its text on the way out.
 */
const forgotten = new Set<string>();

export function readDraft(key: string): string {
  return readStored(PREFIX + key) ?? "";
}

export function writeDraft(key: string, text: string) {
  if (forgotten.has(key)) return;
  writeStored(PREFIX + key, text.trim() ? text : null);
}

/** Read unsent composer setting overrides (model, effort, fast, permission). */
export function readDraftSettings(
  key: string,
): Partial<ComposerSettings> | null {
  const raw = readStored(SETTINGS_PREFIX + key);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object") return null;
    const out: Partial<ComposerSettings> = {};
    if (typeof parsed.model === "string" && parsed.model.length > 0) {
      out.model = parsed.model;
    }
    if (
      typeof parsed.effort === "string" &&
      (EFFORTS as readonly string[]).includes(parsed.effort)
    ) {
      out.effort = parsed.effort as Effort;
    }
    if (typeof parsed.fast === "boolean") {
      out.fast = parsed.fast;
    }
    if (
      typeof parsed.permission === "string" &&
      (PERMISSIONS as readonly string[]).includes(parsed.permission)
    ) {
      out.permission = parsed.permission as Permission;
    }
    return Object.keys(out).length > 0 ? out : null;
  } catch {
    return null;
  }
}

/** Persist unsent composer setting overrides, merging with any existing patch. */
export function writeDraftSettings(
  key: string,
  next: Partial<ComposerSettings> | null,
) {
  if (forgotten.has(key)) return;
  if (!next) {
    writeStored(SETTINGS_PREFIX + key, null);
    return;
  }
  const merged = { ...readDraftSettings(key), ...next };
  writeStored(
    SETTINGS_PREFIX + key,
    Object.keys(merged).length > 0 ? JSON.stringify(merged) : null,
  );
}

/** Clear unsent composer setting overrides (e.g. after a successful send). */
export function clearDraftSettings(key: string) {
  writeStored(SETTINGS_PREFIX + key, null);
}

/** Drops a deleted conversation's draft, and keeps it from coming back. */
export function forgetDraft(key: string) {
  forgotten.add(key);
  writeStored(PREFIX + key, null);
  writeStored(SETTINGS_PREFIX + key, null);
}
