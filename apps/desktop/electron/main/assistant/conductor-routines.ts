// A conductor's own routines (FE-211): a routine that names a conductor runs
// as a hidden turn in that conductor's chat, the one the rail binds to it,
// as the Assistant's brief and wrap do (`rhythm.ts`). The conductor's own
// agent and settings run it; the routine's agent and workspace are not read.
//
// - With no chat yet (never opened, or just cleared) a run fails and says so.
// - They are the user's: deleted like any routine (`permanent: false`).
import { SESSIONS_TAG } from "../../../shared/conductor-sessions";
import type { Routine } from "../../../shared/routines";
import { assistantBridge } from "../conversation";
import { terminalFolder } from "../projects";
import type { BuiltinRoutines } from "../routines";
import { conductorConversationsIn } from "../terminal";
import { namesOf } from "./project";

function noteOf(routine: Routine): string {
  return `<${SESSIONS_TAG}>
Lanework adds this note: the user did not write it. It is your scheduled routine "${routine.name}", which the user set for you. Do it now:
${routine.prompt.trim()}
</${SESSIONS_TAG}>`;
}

export const conductorRoutines: BuiltinRoutines = {
  owns: (routine) => typeof routine.conductor === "string",
  permanent: false,

  async start(routine, _runId, attach) {
    const conductor = routine.conductor;
    if (!conductor) throw new Error("That routine is no conductor's.");
    const names = await namesOf(routine.project);
    const own = conductorConversationsIn(names.key).find(
      (entry) => entry.conductor === conductor,
    );
    if (!own)
      throw new Error(
        "This conductor has no chat yet. Open it once; its routines run there.",
      );
    const folder = await terminalFolder(names.key);
    if (!folder) throw new Error("This project has no folder here.");
    attach(names.key, own.id, folder);
    return assistantBridge().sendHidden(names.key, own.id, noteOf(routine));
  },

  ended() {},
};
