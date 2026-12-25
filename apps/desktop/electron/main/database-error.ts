// Tell the user when a database file is damaged (BE-62), once per file per
// run: a dialog naming the file and where its newest backup is. The open that
// found it still throws, so no store starts on an empty database in its place.
// Electron is loaded only to show the dialog, so a store's unit tests can
// import this module outside the app.
import { DatabaseDamagedError } from "../local-store/backup";

const shown = new Set<string>();

/**
 * Show `error` when it is a {@link DatabaseDamagedError}; anything else is
 * left to its caller. Never throws.
 */
export function reportDatabaseError(error: unknown): void {
  if (!(error instanceof DatabaseDamagedError)) return;
  console.error(error.message);
  if (shown.has(error.file)) return;
  shown.add(error.file);
  void import("electron")
    .then(async ({ app, dialog }) => {
      await app.whenReady();
      dialog.showErrorBox("Lanework cannot open its data", error.message);
    })
    .catch(() => {});
}
