// A conductor's routines in its details panel (FE-211): the routines that
// run in its chat, and for the Assistant its morning brief and evening wrap
// too. Added, edited, turned on or off, run and deleted here; they are on
// the Routines page as well.
import {
  Add01Icon,
  Delete02Icon,
  MoreHorizontalIcon,
  PencilEdit02Icon,
  PlayIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useEffect, useMemo, useState } from "react";
import { assistantRoutineKind } from "#/../shared/assistant";
import type { Routine } from "#/../shared/routines";
import { RoutineForm } from "#/components/shared/routines/routine-form";
import { describeSchedule } from "#/components/shared/routines/routine-format";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "#/components/ui/dropdown-menu";
import { Switch } from "#/components/ui/switch";
import { cn } from "#/lib/utils";
import { useRoutines } from "#/stores/routines";

/** Which dialog is open: a new routine, or one being edited. */
type Editing = { kind: "new" } | { kind: "edit"; routine: Routine } | null;

export function ConductorRoutines({
  slug,
  conductor,
}: {
  slug: string;
  conductor: { id: string; name: string; assistant: boolean };
}) {
  const open = useRoutines((state) => state.open);
  const watch = useRoutines((state) => state.watch);
  const storeSlug = useRoutines((state) => state.slug);
  const all = useRoutines((state) => state.routines);
  const setEnabled = useRoutines((state) => state.setEnabled);
  const runNow = useRoutines((state) => state.runNow);
  const remove = useRoutines((state) => state.remove);
  const [editing, setEditing] = useState<Editing>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (storeSlug !== slug) void open(slug);
  }, [open, slug, storeSlug]);
  useEffect(() => watch(), [watch]);

  const routines = useMemo(
    () =>
      storeSlug === slug
        ? (all ?? []).filter(
            (routine) =>
              routine.conductor === conductor.id ||
              (conductor.assistant && assistantRoutineKind(routine.id)),
          )
        : [],
    [all, storeSlug, slug, conductor.id, conductor.assistant],
  );

  const act = async (work: Promise<{ error?: string } | undefined>) => {
    const result = await work.catch((failure: unknown) => ({
      error: failure instanceof Error ? failure.message : String(failure),
    }));
    setError(result?.error ?? null);
  };

  return (
    <>
      <ul className="flex flex-col">
        {routines.map((routine) => {
          const builtIn = assistantRoutineKind(routine.id) !== null;
          return (
            <li
              key={routine.id}
              className="hover:bg-foreground/[0.03] group/routine flex min-w-0 items-center gap-2 pe-2 text-[length:calc(13px*var(--lw-font-scale,1))]"
            >
              <button
                type="button"
                onClick={() => setEditing({ kind: "edit", routine })}
                className="focus-visible:ring-accent-brand flex min-w-0 flex-1 flex-col items-start py-1.5 ps-3 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset"
              >
                <span
                  className={cn(
                    "max-w-full truncate font-medium",
                    !routine.enabled && "text-muted-foreground",
                  )}
                >
                  {routine.name}
                </span>
                <span className="text-muted-foreground max-w-full truncate text-xs">
                  {describeSchedule(routine.schedule, routine.timezone)}
                </span>
              </button>
              <Switch
                size="sm"
                checked={routine.enabled}
                aria-label={`${routine.name}: ${routine.enabled ? "on" : "off"}`}
                onCheckedChange={(next) =>
                  void act(setEnabled(routine.id, next))
                }
              />
              <DropdownMenu>
                <DropdownMenuTrigger
                  aria-label={`${routine.name}: actions`}
                  className="text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground aria-expanded:bg-foreground/[0.06] grid size-6 shrink-0 place-items-center rounded-md transition-colors"
                >
                  <HugeiconsIcon
                    icon={MoreHorizontalIcon}
                    className="size-3.5"
                    strokeWidth={1.8}
                    aria-hidden="true"
                  />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="min-w-40">
                  <DropdownMenuItem
                    onClick={() => void act(runNow(routine.id))}
                  >
                    <HugeiconsIcon icon={PlayIcon} className="size-3.5" />
                    Run now
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onClick={() => setEditing({ kind: "edit", routine })}
                  >
                    <HugeiconsIcon
                      icon={PencilEdit02Icon}
                      className="size-3.5"
                    />
                    Edit…
                  </DropdownMenuItem>
                  {/* The Assistant's own two are turned off, never deleted. */}
                  {!builtIn && (
                    <>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem
                        variant="destructive"
                        onClick={() =>
                          void act(remove(routine.id).then(() => undefined))
                        }
                      >
                        <HugeiconsIcon
                          icon={Delete02Icon}
                          className="size-3.5"
                        />
                        Delete
                      </DropdownMenuItem>
                    </>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            </li>
          );
        })}
      </ul>
      <button
        type="button"
        onClick={() => setEditing({ kind: "new" })}
        className="text-muted-foreground hover:text-foreground hover:bg-foreground/[0.03] focus-visible:ring-accent-brand flex h-8 w-full min-w-0 items-center gap-2.5 px-3 text-left text-[length:calc(13px*var(--lw-font-scale,1))] outline-none focus-visible:ring-2 focus-visible:ring-inset"
      >
        <HugeiconsIcon
          icon={Add01Icon}
          className="size-4 shrink-0"
          strokeWidth={1.8}
          aria-hidden="true"
        />
        New routine
      </button>
      {error && (
        <p role="alert" className="text-destructive px-3 py-1 text-xs">
          {error}
        </p>
      )}
      {editing && (
        <RoutineForm
          key={editing.kind === "edit" ? editing.routine.id : "new"}
          routine={editing.kind === "edit" ? editing.routine : undefined}
          conductor={
            // The Assistant's brief and wrap are no conductor's routines.
            editing.kind === "edit" && assistantRoutineKind(editing.routine.id)
              ? undefined
              : { id: conductor.id, name: conductor.name }
          }
          onClose={() => setEditing(null)}
          onSaved={() => setEditing(null)}
        />
      )}
    </>
  );
}
