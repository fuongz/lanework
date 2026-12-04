// The autonomy dial (PD-08): the settings page's and the board's calls,
// and the project Assistant's (FE-206), whose policy shares the dial's file.
//
// Registering does no work: a project's file is read on its first get.

import {
  type AutonomySettings,
  autonomyChannels,
} from "../../../shared/autonomy";
import { handle } from "../ipc";
import { arity, slug } from "../ipc-args";
import { registerAssistant } from "./assistant";
import { autonomyStore } from "./service";

export { projectAutonomy } from "./service";

export function registerAutonomy(devUrl: string | undefined): void {
  handle(
    autonomyChannels.get,
    devUrl,
    (args): Promise<AutonomySettings | null> => {
      const [project] = arity(args, 1, "A project is required");
      return autonomyStore.get(slug(project));
    },
  );
  handle(
    autonomyChannels.set,
    devUrl,
    (args): Promise<AutonomySettings | null> => {
      const [project, settings] = arity(
        args,
        2,
        "A project and a level are required",
      );
      return autonomyStore.set(slug(project), settings);
    },
  );
  // FE-206: `assistant:*`, `policy:*`, `attention:*` and `activity:*`.
  registerAssistant(devUrl);
}
