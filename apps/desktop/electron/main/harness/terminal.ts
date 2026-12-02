// Running a command main chose in Terminal, where the person can read its
// output and type into it: an update (FE-61), a sign-in (FE-139), an account
// profile's sign-in (FE-195).
//
// NOTE: A `.command` file that Terminal opens. Not the app's own terminal
// tabs: those belong to a project, and the app never types a command into
// one. Not AppleScript either, which would ask for Automation permission.
// The file holds only the command main chose, and only this user can read or
// run it.
import { chmod, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { app, shell } from "electron";
import { defaultShell } from "../terminal/shell-env";
import { isTestRun } from "../test-seams";
import { terminalScript } from "./rules";

/**
 * Write `<name>.command` and have Terminal open it.
 *
 * In a test run the file is written and Terminal is never opened.
 *
 * @throws When Terminal does not open.
 */
export async function runInTerminal(
  name: string,
  command: string,
  what: "update" | "sign-in",
): Promise<void> {
  const dir = join(app.getPath("userData"), "harness");
  const file = join(dir, `${name}.command`);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await writeFile(file, terminalScript(defaultShell().file, command, what), {
    mode: 0o700,
  });
  // NOTE: `mode` applies only when the file is created. An older file keeps
  // whatever mode it had.
  await chmod(file, 0o700);
  if (isTestRun()) return;
  const error = await shell.openPath(file);
  if (error) throw new Error(`Could not open Terminal: ${error}`);
}
