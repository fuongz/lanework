import {
  CommandLineIcon,
  MagicWand01Icon,
  RefreshIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { type ReactNode, useCallback, useEffect, useState } from "react";
import {
  type ConfigFile,
  parseSkillId,
  type SkillRoot,
} from "#/../shared/agent-config";
import { AgentMark } from "#/components/shared/agents/agent-mark";
import { FilterMenu } from "#/components/shared/common/filter-menu";
import type { MenuField } from "#/components/shared/common/filter-menu.utils";
import {
  LIST_ACTION,
  LIST_ACTION_ICON,
  ListSearch,
} from "#/components/shared/common/list-search";
import { ListSkeleton } from "#/components/shared/loading/skeletons";
import { RAIL_ROW, RailHover } from "#/components/shared/navigation/rail-hover";
import {
  CodeEditor,
  useConfigFile,
} from "#/components/shared/settings/agent-config-editor";
import { SettingsHeader } from "#/components/shared/settings/settings-header";
import { SettingsScope } from "#/components/shared/settings/settings-scope";
import { Button } from "#/components/ui/button";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "#/components/ui/context-menu";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "#/components/ui/empty";
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "#/components/ui/resizable";
import { ScrollArea } from "#/components/ui/scroll-area";
import { ClaudeAiIcon } from "#/components/ui/svgs/claudeAiIcon";
import { CodexDark } from "#/components/ui/svgs/codexDark";
import { CodexLight } from "#/components/ui/svgs/codexLight";
import { Opencode } from "#/components/ui/svgs/opencode";
import { OpencodeDark } from "#/components/ui/svgs/opencodeDark";
import { usePersistedLayout } from "#/hooks/use-persisted-layout";
import { fileSize } from "#/lib/file-size";
import { ipcMessage } from "#/lib/ipc-error";
import { relativeTime } from "#/lib/relative-time";
import { cn } from "#/lib/utils";
import { useSettingsProjectPick } from "#/stores/settings-project";
import { ProjectSkillsPage } from "./project-skills-page";

const ROUTE = "/settings/skills";

/** Where each root's skills live, for the mark's tooltip and the list's order. */
const ROOTS: Record<SkillRoot, { folder: string; order: number }> = {
  claude: { folder: "~/.claude/skills", order: 0 },
  agents: { folder: "~/.agents/skills", order: 1 },
  codex: { folder: "~/.codex/skills", order: 2 },
  opencode: { folder: "~/.config/opencode/skills", order: 3 },
};

/** The list's one filter: which CLIs' skills to show (any number). */
const CLI_FIELD: MenuField = {
  key: "cli",
  label: "Harness",
  icon: CommandLineIcon,
  multiple: true,
  options: [
    { value: "claude", label: "Claude Code" },
    { value: "codex", label: "Codex" },
    { value: "opencode", label: "OpenCode" },
  ],
};

/** Whose skill a file is, for the open file's title. */
const AGENT_NAMES: Record<ConfigFile["agent"], string> = {
  claude: "Claude Code",
  codex: "Codex",
  opencode: "OpenCode",
};

function rootOf(file: ConfigFile): SkillRoot {
  return parseSkillId(file.id)?.root ?? "claude";
}

/**
 * Settings › Skills: one page with a scope row (FE-145). "All projects" (the
 * default) shows the user's own skills, which every project gets; a project
 * shows the ones its folder brings.
 */
export function SkillsPage() {
  const all = useSettingsProjectPick((state) => state.all);
  // A row across the card, under the header, on both views.
  const scope = (
    <SettingsScope
      allowAll
      className="border-border h-12 shrink-0 border-b px-4"
    />
  );
  return all ? (
    <GlobalSkills scope={scope} />
  ) : (
    <ProjectSkillsPage scope={scope} />
  );
}

/**
 * Settings › Skills, All projects (FE-47/D9): the user's skills for every
 * project.
 *
 * One list of every skill on the left, by name, each with the mark of the
 * folder it is in. The open one fills the rest as its text, read-only for
 * now, with the search in the title bar and its path, size and age in a
 * status bar under it.
 *
 * The open skill is in the URL (`?file=<id>`), so Back returns to the
 * previous one.
 */
function GlobalSkills({ scope }: { scope: ReactNode }) {
  const { file: openId } = useSearch({ strict: false });
  const navigate = useNavigate();
  const [files, setFiles] = useState<ConfigFile[] | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  /** The CLIs the filter keeps, comma-separated; empty is every one. */
  const [picked, setPicked] = useState("");
  const { defaultLayout, onLayoutChanged } = usePersistedLayout(
    "lanework:skills",
    ["list", "file"],
  );

  const refresh = useCallback(async () => {
    const surface = window.desktop?.agentConfig;
    if (!surface) return;
    try {
      setFiles(await surface.list());
      setListError(null);
    } catch (failure) {
      setListError(ipcMessage(failure, "Could not read your skills."));
    }
  }, []);

  useEffect(() => {
    void refresh();
    // Agents add skills and rewrite them themselves; look again on coming
    // back to the window.
    const again = () => void refresh();
    window.addEventListener("focus", again);
    return () => window.removeEventListener("focus", again);
  }, [refresh]);

  const skills = (files ?? [])
    .filter((file) => file.kind === "skill")
    .sort(
      (a, b) =>
        a.label.localeCompare(b.label) ||
        ROOTS[rootOf(a)].order - ROOTS[rootOf(b)].order,
    );
  const needle = query.trim().toLowerCase();
  const pickedAgents = picked ? new Set(picked.split(",")) : null;
  const shown = skills.filter(
    (file) =>
      (!pickedAgents || pickedAgents.has(file.agent)) &&
      (!needle ||
        file.label.toLowerCase().includes(needle) ||
        file.description.toLowerCase().includes(needle)),
  );
  const current = skills.find((file) => file.id === openId) ?? null;

  const skill = useConfigFile(current, () => {});
  const { base, text, load } = skill;

  // An agent rewrote the open skill: show what is on disk now.
  const changedAt = current?.modifiedAt;
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-read only when the file changes on disk
  useEffect(() => {
    if (base) void load();
  }, [changedAt]);

  const [revealError, setRevealError] = useState<string | null>(null);
  async function reveal(id: string) {
    setRevealError(null);
    try {
      await window.desktop?.agentConfig.reveal(id as ConfigFile["id"]);
    } catch (failure) {
      setRevealError(
        ipcMessage(failure, "Could not show that skill in Finder."),
      );
    }
  }

  function open(id: string) {
    if (id === openId) return;
    void navigate({ to: ROUTE, search: { file: id } });
  }

  const title = current
    ? `${current.label} — ${AGENT_NAMES[current.agent]} skill`
    : "Skill";

  return (
    // A column: the header on top, the panels in the rest of the card.
    <div className="flex h-full min-h-0 flex-col">
      <SettingsHeader heading />
      {scope}

      <ResizablePanelGroup
        className="h-auto min-h-0 flex-1"
        id="lanework:skills"
        defaultLayout={defaultLayout}
        onLayoutChanged={onLayoutChanged}
      >
        <ResizablePanel
          id="list"
          defaultSize="280px"
          minSize="15%"
          maxSize="45%"
          groupResizeBehavior="preserve-pixel-size"
        >
          <aside
            aria-label="Skill list"
            className="bg-background flex h-full min-h-0 flex-col"
          >
            {/* The search heads the list it narrows. */}
            {/* Search, then the CLIs to show and Refresh, as the issue list
                heads its column. */}
            <ListSearch
              query={query}
              onQuery={setQuery}
              label="Search skills"
              className="shrink-0 px-2 pt-2 pb-2"
              actions={
                <>
                  {/* The issue list's own filter menu, with one field. */}
                  <FilterMenu
                    fields={[CLI_FIELD]}
                    selected={() => picked || undefined}
                    glyph={(_field, option) => (
                      <AgentMark
                        kind={option.value as ConfigFile["agent"]}
                        className="size-3.5 shrink-0"
                      />
                    )}
                    active={picked ? 1 : 0}
                    onPick={(_key, value) => setPicked(value ?? "")}
                  />
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label="Refresh skills"
                    title="Refresh"
                    onClick={() => void refresh()}
                    className={LIST_ACTION}
                  >
                    <HugeiconsIcon
                      icon={RefreshIcon}
                      className={LIST_ACTION_ICON}
                      strokeWidth={1.8}
                      aria-hidden="true"
                    />
                  </Button>
                </>
              }
            />
            {listError ? (
              <p
                role="alert"
                className="text-destructive px-3.5 py-2 text-[length:calc(13px*var(--lw-font-scale,1))]"
              >
                {listError}
              </p>
            ) : files ? (
              <SkillList
                skills={shown}
                active={openId ?? null}
                onOpen={open}
                onReveal={(id) => void reveal(id)}
                empty={
                  skills.length ? `No skills match “${query.trim()}”.` : null
                }
              />
            ) : (
              <ListSkeleton label="Reading skills" rows={10} icon={false} />
            )}
            {revealError && (
              <p
                role="alert"
                className="text-destructive border-border shrink-0 border-t px-3.5 py-2 text-[length:calc(13px*var(--lw-font-scale,1))]"
              >
                {revealError}
              </p>
            )}
          </aside>
        </ResizablePanel>
        <ResizableHandle aria-label="Resize skills list" />
        <ResizablePanel id="file" minSize="40%">
          <section
            aria-label={title}
            className="flex h-full min-h-0 min-w-0 flex-col"
          >
            {current ? (
              <>
                <PathBar file={current} />
                {base ? (
                  <CodeEditor
                    key={current.id}
                    value={text}
                    onChange={() => {}}
                    onSave={() => {}}
                    format={current.format}
                    label={title}
                    gutter={false}
                    readOnly
                    className="min-h-0 flex-1 overflow-hidden"
                  />
                ) : (
                  <div className="flex-1" />
                )}
                {skill.error && (
                  <p
                    role="alert"
                    className="text-destructive border-border shrink-0 border-t px-4 py-2.5 text-[length:calc(13px*var(--lw-font-scale,1))]"
                  >
                    {skill.error}
                  </p>
                )}
                <StatusBar file={current} />
              </>
            ) : (
              <Empty className="flex-1">
                <EmptyHeader>
                  <EmptyMedia variant="icon">
                    <HugeiconsIcon icon={MagicWand01Icon} strokeWidth={1.8} />
                  </EmptyMedia>
                  <EmptyTitle>
                    {openId && files
                      ? "That skill is no longer there"
                      : files && !skills.length
                        ? "No skills yet"
                        : "Pick a skill"}
                  </EmptyTitle>
                  <EmptyDescription>
                    {files && !skills.length
                      ? "Your skills for every project show here."
                      : "Your skills for every project."}
                  </EmptyDescription>
                </EmptyHeader>
              </Empty>
            )}
          </section>
        </ResizablePanel>
      </ResizablePanelGroup>
    </div>
  );
}

/** Every skill by name, one row each, with the mark of its folder. */
function SkillList({
  skills,
  active,
  onOpen,
  onReveal,
  empty,
}: {
  skills: ConfigFile[];
  active: string | null;
  onOpen: (id: string) => void;
  onReveal: (id: string) => void;
  /** Said when the search leaves nothing; null when there are no skills. */
  empty: string | null;
}) {
  if (!skills.length)
    return (
      <Empty className="flex-none py-8">
        <EmptyHeader>
          <EmptyTitle>{empty ? "No matches" : "No skills yet"}</EmptyTitle>
          {empty && <EmptyDescription>{empty}</EmptyDescription>}
        </EmptyHeader>
      </Empty>
    );
  return (
    <ScrollArea className="flex-1">
      <nav aria-label="Skills" className="px-2 py-1.5">
        {/* One hover background sliding from row to row, as on the rail. */}
        <RailHover>
          <ul className="flex flex-col gap-px">
            {skills.map((file) => {
              const current = file.id === active;
              return (
                <li key={file.id}>
                  <ContextMenu>
                    <ContextMenuTrigger
                      render={
                        <button
                          type="button"
                          aria-current={current ? "page" : undefined}
                          title={file.description || file.path}
                          onClick={() => onOpen(file.id)}
                          className={cn(
                            RAIL_ROW,
                            "relative flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-[length:calc(13px*var(--lw-font-scale,1))] outline-none transition-[background-color,scale] duration-150 ease-out active:scale-[0.98]",
                            "focus-visible:ring-ring/30 focus-visible:ring-2",
                            // As the Settings sections mark the open one.
                            current && "bg-foreground/[0.08] font-medium",
                          )}
                        />
                      }
                    >
                      <span className="min-w-0 flex-1 truncate">
                        {file.label}
                      </span>
                      <RootMark root={rootOf(file)} />
                    </ContextMenuTrigger>
                    <ContextMenuContent>
                      <ContextMenuItem onClick={() => onReveal(file.id)}>
                        Reveal in Finder
                      </ContextMenuItem>
                    </ContextMenuContent>
                  </ContextMenu>
                </li>
              );
            })}
          </ul>
        </RailHover>
      </nav>
    </ScrollArea>
  );
}

/**
 * The mark of the folder a skill is in: Claude's, Codex's, OpenCode's own
 * (FE-105/D1), or the shared `~/.agents`, drawn as OpenCode's too, which
 * reads it as Codex does. The tooltip names which folder.
 */
function RootMark({ root }: { root: SkillRoot }) {
  const label = ROOTS[root].folder;
  let mark: ReactNode;
  if (root === "claude")
    mark = <ClaudeAiIcon aria-hidden="true" className="size-3.5" />;
  // `~/.agents/skills` is Codex's too (shared/agent-config.ts): its mark,
  // not OpenCode's, or a Codex skill looked like an OpenCode one.
  else if (root === "codex" || root === "agents")
    mark = (
      <>
        <CodexLight aria-hidden="true" className="size-3.5 dark:hidden" />
        <CodexDark aria-hidden="true" className="hidden size-3.5 dark:block" />
      </>
    );
  else
    mark = (
      <>
        <Opencode
          aria-hidden="true"
          className="size-3.5 rounded-[3px] dark:hidden"
        />
        <OpencodeDark
          aria-hidden="true"
          className="hidden size-3.5 rounded-[3px] dark:block"
        />
      </>
    );
  return (
    <span
      title={label}
      className="text-muted-foreground flex shrink-0 items-center opacity-80"
    >
      {mark}
      <span className="sr-only">{label}</span>
    </span>
  );
}

/** The open skill's header: whose folder it is, and its path. */
function PathBar({ file }: { file: ConfigFile }) {
  return (
    <header className="border-border text-muted-foreground flex h-9 shrink-0 items-center gap-2 border-b px-3 text-[length:calc(12px*var(--lw-font-scale,1))]">
      <RootMark root={rootOf(file)} />
      <span className="text-foreground min-w-0 truncate" title={file.path}>
        {file.path}
      </span>
    </header>
  );
}

/** The open skill's size and age, under its text; its path heads it. */
function StatusBar({ file }: { file: ConfigFile }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  const age = relativeTime(file.modifiedAt, now);
  return (
    <footer className="border-border text-muted-foreground flex h-7 shrink-0 items-center gap-3 border-t px-3 text-[length:calc(11px*var(--lw-font-scale,1))] tabular-nums">
      {file.size !== null && (
        <span className="shrink-0">{fileSize(file.size)}</span>
      )}
      <span className="ml-auto shrink-0">{age && `Changed ${age}`}</span>
    </footer>
  );
}
