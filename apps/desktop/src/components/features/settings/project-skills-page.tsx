import {
  Alert02Icon,
  FolderOpenIcon,
  MagicWand01Icon,
  Settings01Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { type ReactNode, useEffect, useState } from "react";
import type { SetupDoc, SetupFile } from "#/../shared/agent-setup";
import type { Project } from "#/../shared/projects";
import { MarkdownBody } from "#/components/shared/common/markdown-body";
import { EditorTabs } from "#/components/shared/editor/editor-tabs";
import { ListSkeleton } from "#/components/shared/loading/skeletons";
import { EmptyActionLink } from "#/components/shared/navigation/empty-action-link";
import {
  FileBrowserLayout,
  FileBrowserPath,
  FileBrowserTree,
} from "#/components/shared/settings/file-browser";
import { treePath } from "#/components/shared/settings/file-browser.utils";
import { SettingsHeader } from "#/components/shared/settings/settings-header";
import { useAgentSetup } from "#/components/shared/settings/use-agent-setup";
import { Alert, AlertDescription } from "#/components/ui/alert";
import { Button } from "#/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "#/components/ui/empty";
import { ipcMessage } from "#/lib/ipc-error";
import { useSettingsProject } from "#/stores/settings-project";

/**
 * One open skill, read-only.
 *
 * Its frontmatter as written, then its body as markdown: what the agent
 * setup's file dialog shows, in a pane.
 */
function SkillPane({ slug, skill }: { slug: string; skill: SetupDoc }) {
  const [file, setFile] = useState<SetupFile | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const surface = window.desktop?.agentSetup;
    if (!surface) return;
    let live = true;
    surface.open(slug, skill.id).then(
      (next) => live && setFile(next),
      (failure: unknown) =>
        live && setError(ipcMessage(failure, "Could not open that skill.")),
    );
    return () => {
      live = false;
    };
  }, [slug, skill.id]);

  async function reveal() {
    try {
      await window.desktop?.agentSetup.reveal(slug, skill.id);
    } catch (failure) {
      setError(ipcMessage(failure, "Could not show that file in Finder."));
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <FileBrowserPath path={treePath(skill.source)}>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Reveal in Finder"
          title="Reveal in Finder"
          disabled={!file}
          onClick={() => void reveal()}
        >
          <HugeiconsIcon
            icon={FolderOpenIcon}
            strokeWidth={1.8}
            aria-hidden="true"
          />
        </Button>
      </FileBrowserPath>
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-5 py-4">
        {skill.disabled && (
          <Alert>
            <HugeiconsIcon icon={Alert02Icon} strokeWidth={1.8} />
            <AlertDescription>{skill.disabled}</AlertDescription>
          </Alert>
        )}
        {file?.truncated && (
          <Alert>
            <HugeiconsIcon icon={Alert02Icon} strokeWidth={1.8} />
            <AlertDescription>
              This file is longer than one read takes; what is shown is its
              start.
            </AlertDescription>
          </Alert>
        )}
        {file?.frontmatter && (
          // Wide lines scroll inside the box; the pane never scrolls sideways.
          <pre
            data-testid="agent-setup-frontmatter"
            className="bg-foreground/[0.04] text-muted-foreground overflow-x-auto rounded-lg p-3 font-mono text-xs leading-relaxed whitespace-pre"
          >
            {file.frontmatter}
          </pre>
        )}
        {file && <MarkdownBody source={file.body} />}
        {error && (
          <p
            role="alert"
            className="text-destructive text-[length:calc(13px*var(--lw-font-scale,1))]"
          >
            {error}
          </p>
        )}
        {!file && !error && (
          <p className="text-muted-foreground text-[length:calc(13px*var(--lw-font-scale,1))]">
            Opening…
          </p>
        )}
      </div>
    </div>
  );
}

function Placeholder({
  title,
  description,
  icon = MagicWand01Icon,
  children,
}: {
  title: string;
  description: string;
  icon?: typeof MagicWand01Icon;
  /** The way out, when there is one. */
  children?: ReactNode;
}) {
  return (
    <Empty className="flex-1">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <HugeiconsIcon icon={icon} strokeWidth={1.8} />
        </EmptyMedia>
        <EmptyTitle>{title}</EmptyTitle>
        <EmptyDescription>{description}</EmptyDescription>
      </EmptyHeader>
      {children && <EmptyContent>{children}</EmptyContent>}
    </Empty>
  );
}

const NO_SKILLS =
  "Skills in the project's .claude, .agents or .codex folder show here.";

function Skills({ project, scope }: { project: Project; scope: ReactNode }) {
  // Read again when the project's folder changes, like Projects › General.
  const { setup, error } = useAgentSetup(project.slug, [project.path ?? ""]);
  // NOTE: Open tabs by id. An id is stable across reads, so a tab survives
  // the re-read on window focus, and says so when its skill is gone.
  const [tabs, setTabs] = useState<string[]>([]);
  const [active, setActive] = useState<string | null>(null);

  // Antigravity reads the same `.agents/skills` Codex does (FE-249): its rows
  // would list each of those skills twice here.
  const skills = (setup?.skills ?? []).filter(
    (skill) => skill.scope === "project" && skill.agent !== "antigravity",
  );
  const byId = new Map(skills.map((skill) => [skill.id, skill]));
  const current = active ? (byId.get(active) ?? null) : null;

  function open(id: string) {
    setTabs((previous) =>
      previous.includes(id) ? previous : [...previous, id],
    );
    setActive(id);
  }

  function close(id: string) {
    const index = tabs.indexOf(id);
    const next = tabs.filter((tab) => tab !== id);
    setTabs(next);
    // Closing the open one moves to its neighbour, the one on the left first.
    if (active === id) setActive(next[Math.max(0, index - 1)] ?? null);
  }

  let pane: ReactNode;
  if (setup && !setup.folder)
    pane = (
      <Placeholder
        icon={FolderOpenIcon}
        title="This project has no folder on this machine"
        description="Link a folder to see its skills."
      >
        <EmptyActionLink
          to="/settings/projects/$slug"
          params={{ slug: project.slug }}
          icon={Settings01Icon}
        >
          Open project settings
        </EmptyActionLink>
      </Placeholder>
    );
  else if (setup && skills.length === 0)
    pane = (
      <Placeholder title="No skills in this project" description={NO_SKILLS} />
    );
  else if (current)
    pane = <SkillPane key={current.id} slug={project.slug} skill={current} />;
  else if (active)
    pane = (
      <Placeholder
        title="That skill is no longer there"
        description="Pick it again from the list."
      />
    );
  else
    pane = setup ? (
      <Placeholder title="Pick a skill" description={NO_SKILLS} />
    ) : null;

  return (
    <FileBrowserLayout
      id="lanework:project-skills"
      title="Skills"
      toolbar={scope}
      sidebar={
        error ? (
          <p
            role="alert"
            className="text-destructive px-3.5 py-2 text-[length:calc(13px*var(--lw-font-scale,1))]"
          >
            {error}
          </p>
        ) : setup ? (
          skills.length > 0 ? (
            <FileBrowserTree
              entries={skills.map((skill) => ({
                id: skill.id,
                path: treePath(skill.source),
              }))}
              active={active}
              onOpen={open}
              noun="skill"
            />
          ) : (
            <Empty className="flex-none py-8">
              <EmptyHeader>
                <EmptyTitle>No skills yet</EmptyTitle>
              </EmptyHeader>
            </Empty>
          )
        ) : (
          <ListSkeleton label="Reading skills" rows={6} />
        )
      }
    >
      {setup?.folder && skills.length > 0 && (
        <EditorTabs
          label="Open skills"
          tabs={tabs.map((id) => {
            const skill = byId.get(id);
            return {
              id,
              label: skill?.name ?? "Removed skill",
              path: skill ? treePath(skill.source) : "SKILL.md",
            };
          })}
          active={active}
          onActivate={setActive}
          onClose={close}
        />
      )}
      {pane}
    </FileBrowserLayout>
  );
}

/**
 * Settings › Skills with a project picked in its scope row (FE-145): the
 * skills that project's folder brings.
 *
 * `.claude/skills` for Claude Code, `.agents/skills` and `.codex/skills` for
 * Codex, as a tree by folder beside the open ones in tabs. Read-only: the
 * user's own skills are under "All projects", and are edited there.
 */
export function ProjectSkillsPage({ scope }: { scope: ReactNode }) {
  const project = useSettingsProject();
  if (!project)
    return (
      <div className="flex h-full flex-col">
        <SettingsHeader heading />
        {scope}
        <Placeholder
          title="No projects yet"
          description="Add a project to see its skills."
        />
      </div>
    );
  // Keyed by slug: another project's tabs never carry over.
  return <Skills key={project.slug} project={project} scope={scope} />;
}
