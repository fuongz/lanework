// The project Assistant's calls from the page (FE-206): the Assistant
// itself and its autonomy policy. The attention queue and the activity log
// are `assistant/index.ts`'s.
//
// Registered by `registerAutonomy`, since the policy lives in the autonomy
// store. Registering does no work; `get` provisions the Assistant (one
// entry in `personal.json`) and starts no process.

import {
  type AssistantPolicy,
  assistantChannels,
} from "../../../shared/assistant";
import type { TeamLead } from "../../../shared/orchestration";
import { handle } from "../ipc";
import { arity, slug } from "../ipc-args";
import { projectAssistant } from "../orchestration/leads";
import { autonomyStore } from "./service";

export function registerAssistant(devUrl: string | undefined): void {
  handle(assistantChannels.get, devUrl, (args): Promise<TeamLead> => {
    const [project] = arity(args, 1, "A project is required");
    return projectAssistant(slug(project));
  });
  handle(
    assistantChannels.policyGet,
    devUrl,
    (args): Promise<AssistantPolicy> => {
      const [project] = arity(args, 1, "A project is required");
      return autonomyStore.getPolicy(slug(project));
    },
  );
  handle(
    assistantChannels.policySet,
    devUrl,
    (args): Promise<AssistantPolicy> => {
      const [project, policy] = arity(
        args,
        2,
        "A project and a policy are required",
      );
      return autonomyStore.setPolicy(slug(project), policy);
    },
  );
}
