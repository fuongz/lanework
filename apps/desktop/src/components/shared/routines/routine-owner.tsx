// Who runs a routine (FE-211): a conductor, in its own chat, or nobody's,
// a new chat on every run. The Assistant's brief and wrap are its own.
import { assistantRoutineKind } from "#/../shared/assistant";
import type { TeamLead } from "#/../shared/orchestration";
import type { Routine } from "#/../shared/routines";
import { ConductorMark } from "#/components/shared/conductors/conductor-mark";
import { useTeamLeads } from "#/components/shared/conversation/composer";
import { useProjectKey } from "#/hooks/use-project-key";
import { cn } from "#/lib/utils";

/** The conductors of `slug`'s project, once read; [] before. */
export function useRoutineLeads(slug: string | null): TeamLead[] {
  const project = useProjectKey(slug ?? undefined);
  return useTeamLeads(project)?.leads ?? [];
}

/**
 * The conductor that runs `routine`, from `leads`: the one it names, or
 * the Assistant for its brief and wrap. Null for a project's routine, or a
 * conductor no longer there.
 */
export function routineOwner(
  routine: Pick<Routine, "id" | "conductor">,
  leads: readonly TeamLead[],
): TeamLead | null {
  if (routine.conductor)
    return leads.find((lead) => lead.id === routine.conductor) ?? null;
  if (assistantRoutineKind(routine.id))
    return leads.find((lead) => lead.assistant) ?? null;
  return null;
}

/** Whether `routine` runs in a conductor's chat rather than a new one. */
export function runsInConductor(
  routine: Pick<Routine, "id" | "conductor">,
): boolean {
  return (
    Boolean(routine.conductor) || assistantRoutineKind(routine.id) !== null
  );
}

/** A conductor's mark and name, as a routine's owner. */
export function RoutineOwner({
  lead,
  className,
}: {
  lead: TeamLead;
  className?: string;
}) {
  return (
    <span className={cn("flex min-w-0 items-center gap-1", className)}>
      <ConductorMark lead={lead} className="size-3.5 shrink-0" />
      <span className="min-w-0 truncate">{lead.name}</span>
    </span>
  );
}
