import type { SessionStore } from "../../session-store/store";
import { STALE_MS } from "../transcripts/activity";
import { type IngestRow, ingestClaude } from "./ingest";
import { applyBatch } from "./pull";

/**
 * Judge again the Claude rows still counting a background task though their
 * transcript has been still for {@link STALE_MS}.
 *
 * NOTE: Nothing writes such a transcript again, so no settled write would
 * ever re-ingest the row. It is read from its first byte (the stored parse
 * is past any line a newer reader understands) and written back in one
 * transaction per project; a transcript that cannot be read has its tasks
 * counted lost.
 *
 * @returns The projects whose rows changed.
 */
export async function healStuckBackground(
  store: SessionStore,
  now = Date.now(),
): Promise<string[]> {
  const stuck = store.stuckBackground(now - STALE_MS);
  const rows = new Map<string, IngestRow[]>();
  const lost: string[] = [];
  for (const entry of stuck) {
    const row = await read(entry.file, entry.folder, now);
    if (!row) {
      lost.push(entry.key);
      continue;
    }
    const list = rows.get(entry.project) ?? [];
    list.push(row);
    rows.set(entry.project, list);
  }
  const touched = new Set<string>();
  for (const [project, list] of rows) {
    if (applyBatch(store, project, { rows: list, subagents: [] }).rows > 0)
      touched.add(project);
  }
  if (store.clearBackground(lost) > 0)
    for (const entry of stuck)
      if (lost.includes(entry.key)) touched.add(entry.project);
  return [...touched];
}

async function read(
  file: string,
  folder: string,
  now: number,
): Promise<IngestRow | null> {
  try {
    const outcome = await ingestClaude(file, folder, null, now);
    return outcome.kind === "row" ? outcome.row : null;
  } catch {
    return null;
  }
}
