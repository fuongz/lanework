// Who a project's Assistant is, and where it talks (FE-206).
//
// - A project has two names here: its key (its id, else its slug), which
//   the engines, the rail, the leads and this feature's rows use, and its
//   slug, which the routines, the Inbox and the pull request counts use.
// - The Assistant is the conductor flagged `assistant` on the project's
//   own set; its conversation is the one the rail binds to it. Reading the
//   lead provisions it (as listing the conductors does); nothing here
//   starts a process.
import type { TeamLead } from "../../../shared/orchestration";
import { projectAssistant } from "../orchestration/leads";
import { knownProject } from "../projects";
import { conductorConversationsIn } from "../terminal";

export interface ProjectNames {
  key: string;
  slug: string;
}

/** How long a project's names and its Assistant are kept between reads. */
const KEEP_MS = 60_000;

const names = new Map<string, { at: number; value: ProjectNames }>();
const leads = new Map<string, { at: number; value: Promise<TeamLead> }>();

/**
 * `project`'s key and slug, from either one.
 *
 * @throws When the project is not on this machine or account.
 */
export async function namesOf(project: string): Promise<ProjectNames> {
  const kept = names.get(project);
  if (kept && Date.now() - kept.at < KEEP_MS) return kept.value;
  const { project: found } = await knownProject(project);
  const value = { key: found.id ?? found.slug, slug: found.slug };
  const at = Date.now();
  names.set(project, { at, value });
  names.set(value.key, { at, value });
  names.set(value.slug, { at, value });
  return value;
}

/** The project's Assistant, provisioned on the first ask. */
export function assistantLeadOf(key: string): Promise<TeamLead> {
  const kept = leads.get(key);
  if (kept && Date.now() - kept.at < KEEP_MS) return kept.value;
  const value = projectAssistant(key);
  leads.set(key, { at: Date.now(), value });
  value.catch(() => leads.delete(key));
  return value;
}

/** Forget what was kept of `project`'s conductors: they changed. */
export function forgetLeads(project: string | null): void {
  if (project === null) leads.clear();
  else leads.delete(project);
}

/**
 * The Assistant's conversation in `key` (its thread's head), or null while
 * it has none: the user never opened it.
 */
export async function assistantConversationOf(
  key: string,
): Promise<string | null> {
  const lead = await assistantLeadOf(key).catch(() => null);
  if (!lead) return null;
  return (
    conductorConversationsIn(key).find((entry) => entry.conductor === lead.id)
      ?.id ?? null
  );
}

/** The conductor conversation `head` is in `key`, or null for none. */
export function conductorConversation(
  key: string,
  head: string,
): { conductor: string; title: string } | null {
  const entry = conductorConversationsIn(key).find((row) => row.id === head);
  return entry ? { conductor: entry.conductor, title: entry.title } : null;
}

/** Whether `head` is the Assistant's own conversation in `key`. */
export async function isAssistantConversation(
  key: string,
  head: string,
): Promise<boolean> {
  const own = conductorConversation(key, head);
  if (!own) return false;
  const lead = await assistantLeadOf(key).catch(() => null);
  return lead?.id === own.conductor;
}
