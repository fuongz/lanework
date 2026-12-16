import {
  Brain02Icon,
  DashboardSpeed02Icon,
  McpServerIcon,
  NoteEditIcon,
  Settings01Icon,
  SquareLock02Icon,
  UserGroupIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useCallback, useMemo, useState } from "react";
import type { ConductorAvatar } from "#/../shared/conductor-avatar";
import { allModels } from "#/../shared/conversation";
import type {
  LeadIcon,
  LeadsList,
  TeamLead,
  TeamLeadInput,
} from "#/../shared/orchestration";
import {
  ConductorPage,
  ConductorPageHead,
} from "#/components/shared/conductors/conductor-page";
import { RailHover } from "#/components/shared/navigation/rail-hover";
import { AvatarEditor } from "#/components/shared/projects/avatar-dialog";
import { AvatarFace } from "#/components/shared/projects/project-avatar";
import { CodeEditor } from "#/components/shared/settings/agent-config-editor";
import {
  SETTINGS_NAV_ACTIVE,
  SETTINGS_NAV_GROUP,
  SETTINGS_NAV_ICON,
  SETTINGS_NAV_ROW,
} from "#/components/shared/settings/settings-nav.constants";
import { Button } from "#/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "#/components/ui/dialog";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "#/components/ui/popover";
import { Switch } from "#/components/ui/switch";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "#/components/ui/tooltip";
import { ipcMessage } from "#/lib/ipc-error";
import { cn } from "#/lib/utils";
import { AboutYou } from "./assistant-profile-page";
import {
  AssistantAutonomy,
  appearanceSections,
  personalitySections,
} from "./conductor-assistant";
import { ConductorConnectors } from "./conductor-connectors";
import {
  blankDraft,
  conductorEditor,
  type Draft,
  draftFrom,
  freeId,
  ICONS,
  slugify,
} from "./conductor-editor";
import { ConductorMemory } from "./conductor-memory";
import { ConductorSpecialists, ConductorToolPolicy } from "./conductor-roles";

/** The pages only the project's Assistant has. */
const ASSISTANT_PAGES = new Set(["autonomy"]);

/**
 * What the dialog opens on: a new conductor, or one to edit or copy; or, for
 * a conductor that is its repo's file (FE-166), only its Connectors page.
 */
export type ConductorDialogMode =
  | { kind: "new" }
  | { kind: "edit"; lead: TeamLead }
  | { kind: "duplicate"; lead: TeamLead }
  | { kind: "connectors"; lead: TeamLead };

/**
 * The dialog's pages, and the editor sections each one shows, in sidebar
 * groups: who it is, what it may reach, how it works.
 */
const PAGES = [
  {
    key: "general",
    group: "Profile",
    label: "General",
    icon: Settings01Icon,
    description: "Who it is, and what it runs on.",
    // Personality and Appearance: the Assistant's only (FE-212, FE-216).
    // Reporting: every conductor's but the Assistant's own (BE-38).
    sections: ["Identity", "Model", "Reporting", "Personality", "Appearance"],
  },
  {
    key: "instructions",
    group: "Profile",
    label: "Instructions",
    icon: NoteEditIcon,
    description: "What it is told before every request.",
    sections: [],
  },
  {
    // FE-128, FE-219: what it keeps of this project, and what you added; for
    // the Assistant, first what it remembers about you (FE-218).
    key: "memory",
    group: "Profile",
    label: "Memory",
    icon: Brain02Icon,
    description: "What it remembers between conversations.",
    sections: [],
  },
  {
    // FE-206: once Settings › Assistant.
    key: "autonomy",
    group: "Access",
    label: "Autonomy",
    icon: DashboardSpeed02Icon,
    description: "What it may do on its own.",
    sections: [],
  },
  {
    // FE-179: what its own process may not use.
    key: "tools",
    group: "Access",
    label: "Tool policy",
    icon: SquareLock02Icon,
    description: "Tools the conductor itself may not use.",
    sections: [],
  },
  {
    // FE-166: what its agent may reach from this project.
    key: "connectors",
    group: "Access",
    label: "Connectors",
    icon: McpServerIcon,
    description: "The MCP servers it may use.",
    sections: [],
  },
  {
    // FE-179: named workers it starts sessions with.
    key: "roles",
    group: "Work",
    label: "Specialists",
    icon: UserGroupIcon,
    description: "Workers it starts a session with by name.",
    sections: [],
  },
] as const;
type PageKey = (typeof PAGES)[number]["key"];
type Page = (typeof PAGES)[number];

/** `pages` by their group, in order, each group once. */
function groupsOf(pages: readonly Page[]): [string, Page[]][] {
  const out = new Map<string, Page[]>();
  for (const page of pages)
    out.set(page.group, [...(out.get(page.group) ?? []), page]);
  return [...out];
}

/** The draft a mode starts from. */
function startDraft(mode: ConductorDialogMode, taken: Set<string>): Draft {
  const models = allModels();
  if (mode.kind === "new") return blankDraft(models);
  if (mode.kind === "edit") return draftFrom(mode.lead, mode.lead.id);
  if (mode.kind === "connectors") return draftFrom(mode.lead, mode.lead.id);
  const name = `${mode.lead.name} copy`.slice(0, 60);
  return draftFrom(mode.lead, null, {
    name,
    id: freeId(slugify(name), taken),
  });
}

/**
 * New, Edit and Duplicate from the rail (FE-95): a settings dialog with its
 * own sidebar, as shadcn's, General first. It saves a personal conductor.
 *
 * Mount it with a `key` per opening, so each one starts from its own draft.
 */
export function ConductorDialog({
  mode,
  project,
  slug,
  list,
  onClose,
  onSaved,
}: {
  mode: ConductorDialogMode;
  /** The project it belongs to (FE-95). */
  project: string;
  /** The project's slug: the Assistant's policy is kept by it. */
  slug: string;
  list: LeadsList | null;
  onClose: () => void;
  /** Saved: the conductor as it was saved. */
  onSaved: (input: TeamLeadInput) => void;
}) {
  const taken = useMemo(
    () => new Set((list?.leads ?? []).map((lead) => lead.id)),
    [list],
  );
  const [draft, setDraft] = useState(() => startDraft(mode, taken));
  const connectorsOnly = mode.kind === "connectors";
  const [page, setPage] = useState<PageKey>(
    connectorsOnly ? "connectors" : "general",
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const editor = conductorEditor({
    draft,
    setDraft,
    takenIds: taken,
    source: mode.kind === "connectors" ? mode.lead.source : "personal",
  });
  const { problem, parsed } = editor;
  // Who it is, on top of General: the icon to pick and the name to type, as
  // Monocode's Mono settings have. The id follows the name until it is saved.
  const identity = (
    <Identity
      icon={draft.input.icon}
      avatar={draft.input.avatar ?? null}
      name={draft.input.name}
      onAvatar={(avatar) => {
        const { avatar: _, ...rest } = draft.input;
        setDraft({ ...draft, input: avatar ? { ...rest, avatar } : rest });
      }}
      onName={(next) =>
        setDraft({
          ...draft,
          input: {
            ...draft.input,
            name: next,
            id:
              draft.editing !== null
                ? draft.input.id
                : freeId(slugify(next), taken),
          },
        })
      }
    />
  );
  // Personality, Appearance and Autonomy are the saved Assistant's own.
  const assistant = mode.kind === "edit" && mode.lead.assistant === true;
  const sections = [
    { title: "Identity", hideTitle: true, content: identity },
    ...editor.sections,
    // BE-38: whether it tells the Assistant when a turn ends. Not shown on
    // the Assistant, which it would tell about itself. Unset reads as on.
    ...(draft.input.assistant
      ? []
      : [
          {
            title: "Reporting",
            rows: [
              {
                label: "Report to the Assistant",
                description:
                  "Tells the Assistant when it finishes a turn. Off: it stays quiet unless it waits on you.",
                keywords: "assistant report notify quiet",
                control: (
                  <Switch
                    aria-label="Report to the Assistant"
                    checked={draft.input.reportsToAssistant !== false}
                    onCheckedChange={(on) =>
                      setDraft({
                        ...draft,
                        input: { ...draft.input, reportsToAssistant: on },
                      })
                    }
                  />
                ),
              },
            ],
          },
        ]),
    ...(assistant
      ? [
          ...personalitySections(draft.input.voice, (voice) =>
            setDraft({ ...draft, input: { ...draft.input, voice } }),
          ),
          ...appearanceSections(draft.input.appearance, (appearance) =>
            setDraft({ ...draft, input: { ...draft.input, appearance } }),
          ),
        ]
      : []),
  ];
  // Memory is per conductor and project (FE-128): a new or copied conductor
  // has none yet, and neither has one outside a project. Its page still
  // shows, for the files it always reads.
  const editing = mode.kind === "edit" && project ? mode.lead : null;
  const pages = PAGES.filter((entry) =>
    connectorsOnly
      ? entry.key === "connectors"
      : assistant || !ASSISTANT_PAGES.has(entry.key),
  );
  const current = pages.find((entry) => entry.key === page) ?? PAGES[0];
  const name = draft.input.name.trim();
  const title =
    mode.kind === "edit"
      ? `Edit ${mode.lead.name}`
      : mode.kind === "connectors"
        ? `Connectors for ${mode.lead.name}`
        : name || "New conductor";

  // Stable: the page's rows are memoized and redraw only when a switch moves.
  const updateConnectors = useCallback(
    (connectors: TeamLeadInput["connectors"]) =>
      setDraft((current) => {
        const { connectors: _old, ...rest } = current.input;
        return {
          ...current,
          input: connectors ? { ...rest, connectors } : rest,
        };
      }),
    [],
  );

  const save = async (parsedInput: TeamLeadInput) => {
    const surface = window.desktop?.leads;
    if (!surface) return;
    // FE-206: only an edit of the Assistant saves the flag; New and
    // Duplicate always make a plain conductor.
    const { assistant: _assistant, ...plain } = parsedInput;
    const input = mode.kind === "edit" ? parsedInput : plain;
    // A project's conductor saves only its connectors, as the user's overlay:
    // main refuses any other field on it (`parseRepoOverlay`).
    const sent =
      mode.kind === "connectors" && mode.lead.source === "repo"
        ? ({
            id: input.id,
            ...(input.connectors ? { connectors: input.connectors } : {}),
          } as TeamLeadInput)
        : input;
    setBusy(true);
    try {
      await surface.savePersonal(project, sent);
      setError(null);
      onSaved(input);
    } catch (failure) {
      setError(ipcMessage(failure, "Could not save the conductor."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="flex h-[min(760px,88vh)] gap-0 overflow-hidden p-0 sm:max-w-4xl">
        <DialogTitle className="sr-only">{title}</DialogTitle>
        <RailHover className="bg-sidebar w-48 shrink-0 border-r px-2.5 pb-2.5">
          <nav aria-label="Conductor settings" className="flex flex-col">
            {groupsOf(pages).map(([group, entries]) => (
              <div key={group} className="flex flex-col gap-0.5">
                <h3 className={SETTINGS_NAV_GROUP}>{group}</h3>
                {entries.map((entry) => (
                  <button
                    key={entry.key}
                    type="button"
                    aria-current={entry.key === page ? "page" : undefined}
                    onClick={() => setPage(entry.key)}
                    className={cn(
                      SETTINGS_NAV_ROW,
                      "text-left",
                      entry.key === page && SETTINGS_NAV_ACTIVE,
                    )}
                  >
                    <HugeiconsIcon
                      icon={entry.icon}
                      className={SETTINGS_NAV_ICON}
                      strokeWidth={1.5}
                      aria-hidden="true"
                    />
                    {entry.label}
                  </button>
                ))}
              </div>
            ))}
          </nav>
        </RailHover>
        <div className="flex min-w-0 flex-1 flex-col">
          {page === "autonomy" ? (
            <AssistantAutonomy slug={slug} />
          ) : page === "instructions" ? (
            // A file to write, as Monocode's Soul: the whole pane, markdown,
            // in the code font. ⌘S saves the conductor.
            <div className="flex min-h-0 flex-1 flex-col">
              <ConductorPageHead
                title="Instructions"
                description="Markdown, told to it before every request."
              />
              <CodeEditor
                value={draft.input.instructions}
                onChange={(instructions) =>
                  setDraft({
                    ...draft,
                    input: { ...draft.input, instructions },
                  })
                }
                onSave={() => {
                  if (parsed && !problem && !busy) void save(parsed);
                }}
                format="markdown"
                wrap
                placeholder="How it should work: what to care about, what to avoid, how to report back."
                label="Conductor instructions"
                className="min-h-0 flex-1"
              />
            </div>
          ) : page === "memory" ? (
            <ConductorMemory
              project={project}
              conductor={editing?.id ?? null}
              about={assistant ? <AboutYou /> : null}
              files={draft.input.contextFiles}
              notes={draft.input.notes ?? []}
              onFiles={(contextFiles) =>
                setDraft({ ...draft, input: { ...draft.input, contextFiles } })
              }
              onNotes={(notes) =>
                setDraft({ ...draft, input: { ...draft.input, notes } })
              }
              use={draft.input.memory}
              onUse={(memory) => {
                const { memory: _old, ...rest } = draft.input;
                setDraft({
                  ...draft,
                  input: memory ? { ...rest, memory } : rest,
                });
              }}
            />
          ) : page === "roles" ? (
            <ConductorSpecialists
              project={project}
              workers={draft.input.workers}
              lead={draft.input.lead}
              onChange={(workers) =>
                setDraft({ ...draft, input: { ...draft.input, workers } })
              }
            />
          ) : page === "tools" ? (
            <ConductorToolPolicy
              policy={draft.input.toolPolicy}
              onChange={(toolPolicy) => {
                const { toolPolicy: _old, ...rest } = draft.input;
                setDraft({
                  ...draft,
                  input: toolPolicy ? { ...rest, toolPolicy } : rest,
                });
              }}
            />
          ) : page === "connectors" ? (
            // Antigravity has no connectors (and cannot lead a team yet).
            draft.input.lead.agent === "antigravity" ? null : (
              <ConductorConnectors
                project={project}
                agent={draft.input.lead.agent}
                connectors={draft.input.connectors}
                onChange={updateConnectors}
              />
            )
          ) : (
            <ConductorPage
              title={current.label}
              description={current.description}
              sections={sections.filter((section) =>
                (current.sections as readonly string[]).includes(section.title),
              )}
            />
          )}
          <footer className="flex items-center justify-end gap-2 border-t px-5 py-2.5">
            <p
              role={error ? "alert" : undefined}
              className={cn(
                "mr-auto min-w-0 text-xs leading-snug",
                error ? "text-destructive" : "text-muted-foreground",
              )}
            >
              {error ??
                (name
                  ? (problem ??
                    (connectorsOnly
                      ? "Only the connectors change; its file stays as it is."
                      : null))
                  : "Name it to save.")}
            </p>
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={onClose}
            >
              Cancel
            </Button>
            <Button
              size="sm"
              disabled={busy || !parsed || !!problem}
              onClick={() => parsed && void save(parsed)}
            >
              {busy ? "Saving…" : "Save"}
            </Button>
          </footer>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Its avatar, picked as a project's is (icon, emoji or letter on a colour),
 * and the name under it, edited in place. With no avatar it wears its line
 * icon. Only the draft changes: Save keeps it.
 */
function Identity({
  icon,
  avatar,
  name,
  onAvatar,
  onName,
}: {
  icon: LeadIcon;
  avatar: ConductorAvatar | null;
  name: string;
  onAvatar: (avatar: ConductorAvatar | null) => void;
  onName: (name: string) => void;
}) {
  const [open, setOpen] = useState(false);
  // Opened afresh each time, so it starts from the draft's avatar.
  const [opened, setOpened] = useState(0);
  return (
    <div className="flex flex-col items-center gap-2">
      {/* A popover under the avatar, not a dialog over this dialog: two
          modals stacked read as one washed-out layer. */}
      <Popover
        open={open}
        onOpenChange={(next) => {
          if (next) setOpened((count) => count + 1);
          setOpen(next);
        }}
      >
        <Tooltip>
          <TooltipTrigger
            render={
              <PopoverTrigger
                render={
                  <button
                    type="button"
                    aria-label="Change avatar"
                    className="focus-visible:ring-ring/30 rounded-xl transition-opacity outline-none hover:opacity-90 focus-visible:ring-2"
                  />
                }
              />
            }
          >
            {avatar ? (
              <AvatarFace
                avatar={avatar}
                className="size-14 rounded-xl text-xl"
              />
            ) : (
              <span className="bg-foreground/[0.04] border-border grid size-14 place-items-center rounded-xl border">
                <HugeiconsIcon
                  icon={ICONS[icon]}
                  className="size-6"
                  strokeWidth={1.5}
                  aria-hidden="true"
                />
              </span>
            )}
          </TooltipTrigger>
          <TooltipContent>Change avatar</TooltipContent>
        </Tooltip>
        <PopoverContent className="flex w-[26rem] flex-col gap-4 p-4">
          <AvatarEditor
            key={opened}
            pixels
            name={name}
            start={avatar}
            saveLabel="Done"
            onClose={() => setOpen(false)}
            onSave={(next) => {
              onAvatar(next);
              return null;
            }}
          />
        </PopoverContent>
      </Popover>
      <input
        aria-label="Conductor name"
        placeholder="Name it"
        value={name}
        maxLength={60}
        onChange={(event) => onName(event.target.value)}
        className="hover:bg-foreground/[0.04] focus-visible:bg-foreground/[0.04] placeholder:text-muted-foreground/70 w-64 rounded-md bg-transparent px-2 py-0.5 text-center text-sm font-medium outline-none"
      />
    </div>
  );
}
