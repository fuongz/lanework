// The autonomy store (PD-08) as main's other features reach it: the dial,
// and the project Assistant's policy kept in the same file (FE-206).
//
// Creating the store does no work: a project's file is read on its first get.

import { join } from "node:path";
import {
  type AssistantEvent,
  type AssistantPolicy,
  assistantChannels,
} from "../../../shared/assistant";
import {
  type AutonomyEvent,
  type AutonomySettings,
  autonomyChannels,
} from "../../../shared/autonomy";
import { broadcast } from "../ipc";
import { knownProject } from "../projects/session";
import { accountDir, isSlug } from "../projects/store";
import { AutonomyStore } from "./store";

/**
 * The project's own folder under `<home>/projects`.
 *
 * NOTE: Resolved as the permission rules resolve theirs, so the dial sits
 * beside `permissions.json` and a project the session does not know is
 * refused rather than given a folder.
 */
async function projectFolder(project: string): Promise<string> {
  const { record, project: found } = await knownProject(project);
  if (!isSlug(found.slug)) throw new Error("That project key is not valid.");
  return join(accountDir(record), found.slug);
}

export const autonomyStore = new AutonomyStore({
  folderOf: projectFolder,
  changed: (project) =>
    broadcast(autonomyChannels.changed, {
      project,
    } satisfies AutonomyEvent),
  policyChanged: (project) =>
    broadcast(assistantChannels.changed, {
      project,
      what: "policy",
    } satisfies AssistantEvent),
});

/** `project`'s dial for main's own use, or null when it is not set. */
export function projectAutonomy(
  project: string,
): Promise<AutonomySettings | null> {
  return autonomyStore.get(project);
}

/**
 * `project`'s Assistant policy (FE-206), the defaults when none is stored
 * or the project's folder cannot be found: never looser than the defaults.
 */
export function assistantPolicyOf(project: string): Promise<AssistantPolicy> {
  return autonomyStore.getPolicy(project);
}
