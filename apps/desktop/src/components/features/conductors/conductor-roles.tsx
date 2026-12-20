// The conductor dialog's Specialists and Tool policy pages (FE-179, FE-223). A
// specialist is a worker with a name the conductor starts a session by; workers without one
// are left as they are and never shown here. The tool policy lists what the
// conductor's own process may not use, so it hands that work to a specialist.

import {
  Add01Icon,
  ArrowDown01Icon,
  ArrowRight01Icon,
  Cancel01Icon,
  Delete02Icon,
  UserGroupIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { type ReactNode, useState } from "react";
import { agentOfModel, DEFAULT_SETTINGS } from "#/../shared/conversation";
import {
  LEAD_TOOL_DENY_MAX,
  LEAD_TOOL_RULE_MAX,
  LEAD_WORKERS_MAX,
  type LeadToolPolicy,
  ROLE_CONTEXT_FILES_MAX,
  ROLE_INSTRUCTIONS_MAX,
  ROLE_NAME_MAX,
  type TeamLeadWorker,
  type TierModel,
} from "#/../shared/orchestration";
import { ConductorContext } from "#/components/shared/conductors/conductor-context";
import { ConductorPage } from "#/components/shared/conductors/conductor-page";
import { ModelMenu } from "#/components/shared/conversation/composer.menus";
import { SettingsCard } from "#/components/shared/settings/settings-page";
import { Button } from "#/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "#/components/ui/empty";
import { Input } from "#/components/ui/input";
import { Switch } from "#/components/ui/switch";
import { Textarea } from "#/components/ui/textarea";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "#/components/ui/tooltip";
import { cn } from "#/lib/utils";

/** The first of `New specialist`, `New specialist 2`… no specialist has yet (case-insensitive). */
function freeSpecialistName(workers: readonly TeamLeadWorker[]): string {
  const taken = new Set(
    workers.flatMap((worker) =>
      worker.role !== undefined ? [worker.role.trim().toLowerCase()] : [],
    ),
  );
  for (let n = 1; ; n++) {
    const name = n === 1 ? "New specialist" : `New specialist ${n}`;
    if (!taken.has(name.toLowerCase())) return name;
  }
}

/** The optional fields a specialist sets; absent means unset. */
type SpecialistField =
  | "effort"
  | "instructions"
  | "instructionsFile"
  | "contextFiles"
  | "paid";

/** `worker` with `key` set to `value`, or without it when `value` is undefined. */
function withField<K extends SpecialistField>(
  worker: TeamLeadWorker,
  key: K,
  value: TeamLeadWorker[K] | undefined,
): TeamLeadWorker {
  const { [key]: _old, ...rest } = worker;
  return (
    value === undefined ? rest : { ...rest, [key]: value }
  ) as TeamLeadWorker;
}

/**
 * The Specialists page: one row per worker with a role, its name, model and
 * effort, and whether it spends paid credits; a row opens to its
 * instructions and the files it reads first.
 */
export function ConductorSpecialists({
  project,
  workers,
  lead,
  onChange,
}: {
  project: string;
  /** Every worker of the draft: those without a role pass through untouched. */
  workers: TeamLeadWorker[];
  /** The conductor's own model: a new specialist starts on it. */
  lead: TierModel;
  onChange: (workers: TeamLeadWorker[]) => void;
}) {
  // By index into `workers`: only one row is open at a time.
  const [open, setOpen] = useState<number | null>(null);
  const specialists = workers.flatMap((worker, index) =>
    worker.role !== undefined ? [{ worker, index }] : [],
  );
  const full = workers.length >= LEAD_WORKERS_MAX;

  const set = (index: number, worker: TeamLeadWorker) =>
    onChange(workers.map((entry, at) => (at === index ? worker : entry)));
  const add = () => {
    if (full) return;
    const specialist: TeamLeadWorker = {
      agent: lead.agent,
      model: lead.model,
      tier: null,
      role: freeSpecialistName(workers),
    };
    onChange([...workers, specialist]);
    setOpen(workers.length);
  };
  const remove = (index: number) => {
    onChange(workers.filter((_, at) => at !== index));
    setOpen(null);
  };

  const addButton = (
    <Button size="sm" variant="outline" disabled={full} onClick={add}>
      <HugeiconsIcon icon={Add01Icon} strokeWidth={1.5} aria-hidden />
      Add specialist
    </Button>
  );

  return (
    <ConductorPage
      title="Specialists"
      description="Workers it starts a session with by name."
      actions={specialists.length ? addButton : undefined}
      notice={
        full
          ? `A conductor keeps at most ${LEAD_WORKERS_MAX} workers.`
          : undefined
      }
      sections={[
        {
          title: "Specialists",
          hideTitle: true,
          content: specialists.length ? (
            <SettingsCard>
              <ul
                aria-label="Specialists"
                className="divide-border flex flex-col divide-y"
              >
                {specialists.map(({ worker, index }) => (
                  <SpecialistRow
                    key={index}
                    project={project}
                    worker={worker}
                    open={open === index}
                    onToggle={() => setOpen(open === index ? null : index)}
                    onChange={(next) => set(index, next)}
                    onRemove={() => remove(index)}
                  />
                ))}
              </ul>
            </SettingsCard>
          ) : (
            <SettingsCard>
              <Empty className="py-10">
                <EmptyHeader>
                  <EmptyMedia variant="icon">
                    <HugeiconsIcon
                      icon={UserGroupIcon}
                      strokeWidth={1.8}
                      aria-hidden
                    />
                  </EmptyMedia>
                  <EmptyTitle>No specialists yet</EmptyTitle>
                  <EmptyDescription>
                    A specialist is a named worker, like a producer or a critic,
                    with its own model and instructions. The conductor starts a
                    session with one by its name.
                  </EmptyDescription>
                </EmptyHeader>
                <EmptyContent>{addButton}</EmptyContent>
              </Empty>
            </SettingsCard>
          ),
        },
      ]}
    />
  );
}

function SpecialistRow({
  project,
  worker,
  open,
  onToggle,
  onChange,
  onRemove,
}: {
  project: string;
  worker: TeamLeadWorker;
  open: boolean;
  onToggle: () => void;
  onChange: (worker: TeamLeadWorker) => void;
  onRemove: () => void;
}) {
  const name = worker.role ?? "";
  const label = name.trim() || "this specialist";
  return (
    <li className="flex flex-col">
      <div className="flex items-center gap-2 px-2.5 py-2">
        <Tooltip>
          <TooltipTrigger
            render={
              <button
                type="button"
                aria-expanded={open}
                aria-label={open ? `Close ${label}` : `Open ${label}`}
                onClick={onToggle}
                className="text-muted-foreground hover:text-foreground focus-visible:ring-ring/30 grid size-6 shrink-0 place-items-center rounded-md outline-none focus-visible:ring-2"
              />
            }
          >
            <HugeiconsIcon
              icon={open ? ArrowDown01Icon : ArrowRight01Icon}
              className="size-3.5"
              strokeWidth={1.5}
              aria-hidden="true"
            />
          </TooltipTrigger>
          <TooltipContent>
            {open ? "Close" : "Instructions and files"}
          </TooltipContent>
        </Tooltip>
        <input
          aria-label="Specialist name"
          placeholder="Name it"
          value={name}
          maxLength={ROLE_NAME_MAX}
          onChange={(event) =>
            onChange({ ...worker, role: event.target.value })
          }
          className="hover:bg-foreground/[0.04] focus-visible:bg-foreground/[0.04] placeholder:text-muted-foreground/70 min-w-0 flex-1 rounded-md bg-transparent px-1.5 py-0.5 text-[length:calc(13px*var(--lw-font-scale,1))] font-medium outline-none"
        />
        <ModelMenu
          side="bottom"
          fast={false}
          effortSet={worker.effort != null}
          settings={{
            ...DEFAULT_SETTINGS,
            model: worker.model,
            effort: worker.effort ?? DEFAULT_SETTINGS.effort,
          }}
          onChange={(next) => {
            let changed = worker;
            if (next.model)
              changed = {
                ...changed,
                model: next.model,
                agent: agentOfModel(next.model),
              };
            if (next.effort) changed = { ...changed, effort: next.effort };
            onChange(changed);
          }}
        />
        <span className="text-muted-foreground flex shrink-0 items-center gap-2 pl-1 text-xs">
          <Tooltip>
            <TooltipTrigger render={<span aria-hidden="true" />}>
              Ask before starting
            </TooltipTrigger>
            <TooltipContent>
              This specialist spends paid credits. Lanework asks you before each
              session it starts.
            </TooltipContent>
          </Tooltip>
          <Switch
            size="sm"
            aria-label={`Ask before starting ${label}`}
            checked={worker.paid === true}
            onCheckedChange={(checked) =>
              onChange(withField(worker, "paid", checked ? true : undefined))
            }
          />
        </span>
        <Tooltip>
          <TooltipTrigger
            render={
              <button
                type="button"
                aria-label={`Delete ${label}`}
                onClick={onRemove}
                className="text-muted-foreground hover:text-destructive focus-visible:ring-ring/30 grid size-6 shrink-0 place-items-center rounded-md outline-none focus-visible:ring-2"
              />
            }
          >
            <HugeiconsIcon
              icon={Delete02Icon}
              className="size-3.5"
              strokeWidth={1.5}
              aria-hidden="true"
            />
          </TooltipTrigger>
          <TooltipContent>Delete</TooltipContent>
        </Tooltip>
      </div>
      {open ? (
        <SpecialistDetails
          project={project}
          worker={worker}
          onChange={onChange}
        />
      ) : null}
    </li>
  );
}

/** A specialist's instructions, written here or read from a file, and its files. */
function SpecialistDetails({
  project,
  worker,
  onChange,
}: {
  project: string;
  worker: TeamLeadWorker;
  onChange: (worker: TeamLeadWorker) => void;
}) {
  const [mode, setMode] = useState<"text" | "file">(
    worker.instructionsFile !== undefined ? "file" : "text",
  );
  // What the other mode held, so switching back and forth loses nothing.
  // Only one is kept on the specialist: main refuses both.
  const [stash, setStash] = useState<{ text?: string; file?: string }>({});

  const pick = (next: "text" | "file") => {
    if (next === mode) return;
    let changed = worker;
    if (next === "file") {
      setStash({ ...stash, text: worker.instructions });
      changed = withField(changed, "instructions", undefined);
      changed = withField(changed, "instructionsFile", stash.file || undefined);
    } else {
      setStash({ ...stash, file: worker.instructionsFile });
      changed = withField(changed, "instructionsFile", undefined);
      changed = withField(changed, "instructions", stash.text || undefined);
    }
    setMode(next);
    onChange(changed);
  };

  return (
    <div className="flex flex-col gap-4 border-t px-4 pt-3 pb-4">
      <section className="flex flex-col gap-2">
        <div className="flex items-center gap-2">
          <h3 className="text-[length:calc(13px*var(--lw-font-scale,1))] font-medium">
            Instructions
          </h3>
          <span className="text-muted-foreground min-w-0 flex-1 truncate text-xs">
            Told to it before its task.
          </span>
          <div
            role="radiogroup"
            aria-label="Where its instructions come from"
            className="bg-foreground/[0.04] flex shrink-0 gap-0.5 rounded-md p-0.5"
          >
            <ModeButton active={mode === "text"} onClick={() => pick("text")}>
              Text
            </ModeButton>
            <ModeButton active={mode === "file"} onClick={() => pick("file")}>
              File
            </ModeButton>
          </div>
        </div>
        {mode === "text" ? (
          <Textarea
            aria-label="Specialist instructions"
            placeholder="What it does, and what a good result looks like."
            value={worker.instructions ?? ""}
            maxLength={ROLE_INSTRUCTIONS_MAX}
            onChange={(event) =>
              onChange(
                withField(
                  worker,
                  "instructions",
                  event.target.value || undefined,
                ),
              )
            }
            className="min-h-24 font-mono"
          />
        ) : (
          <Input
            aria-label="Instructions file"
            placeholder=".claude/agents/producer.md"
            value={worker.instructionsFile ?? ""}
            onChange={(event) =>
              onChange(
                withField(
                  worker,
                  "instructionsFile",
                  event.target.value || undefined,
                ),
              )
            }
            className="font-mono"
          />
        )}
        {mode === "file" ? (
          <p className="text-muted-foreground text-xs">
            Relative to the project. Read each time a session starts.
          </p>
        ) : null}
      </section>
      <ConductorContext
        project={project}
        paths={worker.contextFiles ?? []}
        onChange={(paths) =>
          onChange(
            withField(worker, "contextFiles", paths.length ? paths : undefined),
          )
        }
        max={ROLE_CONTEXT_FILES_MAX}
        title="Files it reads first"
        hint="Before its task, at their latest version."
        empty="None yet. Add what this specialist should know, like a style guide."
        owner="A specialist"
      />
    </div>
  );
}

function ModeButton({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    // biome-ignore lint/a11y/useSemanticElements: a two-way segmented switch, not a form field.
    <button
      type="button"
      role="radio"
      aria-checked={active}
      onClick={onClick}
      className={cn(
        "focus-visible:ring-ring/30 h-6 rounded px-2 text-xs outline-none focus-visible:ring-2",
        active
          ? "bg-background font-medium shadow-xs"
          : "text-muted-foreground hover:text-foreground",
      )}
    >
      {children}
    </button>
  );
}

/**
 * The Tool policy page: deny rules for the conductor's own process, in
 * Claude Code's permission syntax. Its sessions and workers keep them.
 */
export function ConductorToolPolicy({
  policy,
  onChange,
}: {
  policy: LeadToolPolicy | undefined;
  /** Undefined when no rule is left. */
  onChange: (policy: LeadToolPolicy | undefined) => void;
}) {
  const deny = policy?.deny ?? [];
  const [rule, setRule] = useState("");
  const full = deny.length >= LEAD_TOOL_DENY_MAX;
  const next = rule.trim();
  const canAdd = !!next && !full && !deny.includes(next);

  const setDeny = (list: string[]) =>
    onChange(list.length ? { deny: list } : undefined);
  const add = () => {
    if (!canAdd) return;
    setDeny([...deny, next]);
    setRule("");
  };

  return (
    <ConductorPage
      title="Tool policy"
      description="Tools the conductor itself may not use."
      notice={
        <div className="flex flex-col gap-1.5">
          <p>
            Each rule is a Claude Code permission rule. For example,{" "}
            <code className="text-foreground font-mono">Read(**/*.png)</code>{" "}
            keeps it from opening images, and{" "}
            <code className="text-foreground font-mono">Bash(ffmpeg:*)</code>{" "}
            from running ffmpeg.
          </p>
          <p>
            Its sessions and workers are not limited. The conductor is told to
            start a session with a specialist for this work instead.
          </p>
        </div>
      }
      sections={[
        {
          title: "Deny rules",
          content: (
            <>
              <SettingsCard>
                {deny.length ? (
                  <ul
                    aria-label="Deny rules"
                    className="divide-border flex flex-col divide-y"
                  >
                    {deny.map((entry, index) => (
                      <li
                        key={entry}
                        className="group flex items-center gap-2.5 px-3.5 py-2"
                      >
                        <span className="min-w-0 flex-1 truncate font-mono text-xs">
                          {entry}
                        </span>
                        <button
                          type="button"
                          aria-label={`Remove ${entry}`}
                          onClick={() =>
                            setDeny(deny.filter((_, at) => at !== index))
                          }
                          className="text-muted-foreground hover:text-foreground focus-visible:ring-ring/30 grid size-6 shrink-0 place-items-center rounded-md opacity-0 transition-opacity outline-none group-hover:opacity-100 focus-visible:opacity-100 focus-visible:ring-2"
                        >
                          <HugeiconsIcon
                            icon={Cancel01Icon}
                            className="size-3.5"
                            strokeWidth={1.5}
                            aria-hidden="true"
                          />
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <Empty className="px-4 py-6">
                    <EmptyHeader>
                      <EmptyTitle>No rules yet</EmptyTitle>
                      <EmptyDescription>
                        The conductor may use every tool its permissions allow.
                      </EmptyDescription>
                    </EmptyHeader>
                  </Empty>
                )}
                {/* The add form is the card's last row, as on Memory. */}
                <form
                  className="flex items-center gap-2 px-3.5 py-2.5"
                  onSubmit={(event) => {
                    event.preventDefault();
                    add();
                  }}
                >
                  <Input
                    aria-label="New deny rule"
                    placeholder="Bash(ffmpeg:*)"
                    value={rule}
                    maxLength={LEAD_TOOL_RULE_MAX}
                    disabled={full}
                    onChange={(event) => setRule(event.target.value)}
                    className="flex-1 font-mono"
                  />
                  <Button variant="outline" type="submit" disabled={!canAdd}>
                    <HugeiconsIcon
                      icon={Add01Icon}
                      strokeWidth={1.5}
                      aria-hidden
                    />
                    Deny
                  </Button>
                </form>
              </SettingsCard>
              {full ? (
                <p className="text-muted-foreground text-xs">
                  A conductor keeps at most {LEAD_TOOL_DENY_MAX} rules.
                </p>
              ) : null}
            </>
          ),
        },
      ]}
    />
  );
}
