import {
  Add01Icon,
  CheckListIcon,
  Folder01Icon,
  RefreshIcon,
  Settings01Icon,
  UserGroupIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { LocalBadge } from "#/components/shared/auth/local-mode";
import { ProjectListSkeleton } from "#/components/shared/board/skeletons";
import { ErrorState } from "#/components/shared/common/error-state";
import logo from "#/components/shared/common/lanework-logo.png";
import { CreateProjectDialog } from "#/components/shared/projects/create-project-dialog";
import { Button } from "#/components/ui/button";
import { useBoard } from "#/stores/board";
import { useLastConversation } from "#/stores/last-conversation";
import { isLocalProject, useSession } from "#/stores/session";

/**
 * The app's front door, which nobody should ever see for long.
 *
 * It redirects to the remembered project rather than asking which one. Main
 * wrote the choice down, so a picker here would ask a question the app can
 * answer, on every launch.
 */
export function ProjectLanding() {
  const session = useSession((state) => state.session);
  const principal = session?.principal;
  // A new identity gets a fresh board, even if the auth gate never unmounted.
  const identity =
    principal?.kind === "machine"
      ? `${session?.apiUrl}:${principal.userId}:${principal.machineId}`
      : (principal?.kind ?? "anonymous");
  return <Landing key={identity} />;
}

/** What a project gives, in the order a new user meets it. */
const FIRST_STEPS = [
  {
    icon: Folder01Icon,
    title: "Point it at a folder",
    text: "Any repository on this Mac. Lanework works in it where it is.",
  },
  {
    icon: UserGroupIcon,
    title: "Run agents side by side",
    text: "Claude Code, Codex and OpenCode, each in its own session.",
  },
  {
    icon: CheckListIcon,
    title: "Review what they did",
    text: "Approve the plan on a card first, check the proof after.",
  },
] as const;

/** The first-run screen's small links under the steps. */
const QUIET_ACTION =
  "text-muted-foreground hover:text-foreground focus-visible:ring-accent-brand flex h-7 items-center gap-1.5 rounded-md px-1.5 text-xs outline-none transition-colors focus-visible:ring-2";

/**
 * A new install's first screen: the only thing to do is make a project.
 *
 * The shell hides its rail, search and switcher here (`AppShell`'s
 * `firstRun`), so this continues the welcome flow's look: the logo, one
 * headline, one action. The steps under it say what a project is for, in
 * place of a description nobody can act on.
 */
function FirstProject({
  onCreate,
  onRetry,
}: {
  onCreate: () => void;
  /** Asks again: a synced account may get its projects from another machine. */
  onRetry: () => void;
}) {
  return (
    <div className="animate-in fade-in-0 slide-in-from-bottom-2 flex flex-col items-center gap-8 text-center duration-300 ease-out motion-reduce:animate-none">
      <img
        src={logo}
        alt=""
        className="size-14 select-none"
        draggable={false}
      />
      <div className="flex flex-col items-center gap-2">
        <h1 className="text-[length:calc(22px*var(--lw-font-scale,1))] leading-tight font-semibold tracking-tight">
          No projects yet
        </h1>
        <p className="text-muted-foreground max-w-xs text-[length:calc(13px*var(--lw-font-scale,1))] leading-relaxed text-balance">
          A project is a folder on this Mac and the board its agents work from.
        </p>
      </div>
      {/* The create control itself, not a pointer at the switcher: on an
          empty install making a project is the only thing to do. */}
      <Button size="lg" className="h-9 w-full" onClick={onCreate}>
        <HugeiconsIcon icon={Add01Icon} strokeWidth={2} aria-hidden="true" />
        Create your first project
      </Button>
      <ol
        aria-label="What a project gives you"
        className="border-border/70 flex w-full flex-col gap-4 rounded-xl border p-4 text-left"
      >
        {FIRST_STEPS.map((step) => (
          <li key={step.title} className="flex items-start gap-3">
            <span className="bg-foreground/[0.05] text-muted-foreground grid size-7 shrink-0 place-items-center rounded-md">
              <HugeiconsIcon
                icon={step.icon}
                className="size-4"
                strokeWidth={1.6}
                aria-hidden="true"
              />
            </span>
            <span className="flex min-w-0 flex-col gap-0.5">
              <span className="text-[length:calc(13px*var(--lw-font-scale,1))] leading-5 font-medium">
                {step.title}
              </span>
              <span className="text-muted-foreground text-xs leading-relaxed">
                {step.text}
              </span>
            </span>
          </li>
        ))}
      </ol>
      <div className="flex items-center gap-4">
        <Link to="/settings" className={QUIET_ACTION}>
          <HugeiconsIcon
            icon={Settings01Icon}
            className="size-3.5"
            strokeWidth={1.6}
            aria-hidden="true"
          />
          Settings
        </Link>
        <button type="button" onClick={onRetry} className={QUIET_ACTION}>
          <HugeiconsIcon
            icon={RefreshIcon}
            className="size-3.5"
            strokeWidth={1.6}
            aria-hidden="true"
          />
          Try again
        </button>
      </div>
    </div>
  );
}

function Landing() {
  const [creating, setCreating] = useState(false);
  const ready = useBoard((state) => state.ready);
  const projects = useBoard((state) => state.projects);
  const active = useBoard((state) => state.active);
  const error = useBoard((state) => state.error);
  const hydrate = useBoard((state) => state.hydrate);
  const navigate = useNavigate();

  useEffect(() => {
    void hydrate();
  }, [hydrate]);

  // NOTE: ONLY the remembered project, never `projects[0]`. Main clears the
  // saved selection when that project stops existing, and falling back to
  // whichever is first would drop somebody into a different project's board
  // with nothing on screen saying so. No selection is a question, not a
  // default.
  const target = active?.slug;
  useEffect(() => {
    if (!ready || !target) return;
    const conversation = useLastConversation.getState().bySlug[target];
    if (conversation) {
      void navigate({
        to: "/w/$slug/agents/chat/$conversation",
        params: { slug: target, conversation },
        replace: true,
      });
      return;
    }
    void navigate({
      to: "/w/$slug/issues",
      params: { slug: target },
      search: {},
      replace: true,
    });
  }, [navigate, ready, target]);

  return (
    <div className="grid flex-1 place-items-center p-10">
      <div className="w-full max-w-md">
        {!ready ? (
          <ProjectListSkeleton />
        ) : error ? (
          <ErrorState
            title="Could not load your projects"
            message={error}
            onRetry={() => void hydrate()}
          />
        ) : target ? (
          <p
            role="status"
            className="text-muted-foreground text-center text-sm"
          >
            Opening your project…
          </p>
        ) : projects.length > 0 ? (
          <div className="flex flex-col gap-3">
            <h1 className="text-[length:calc(15px*var(--lw-font-scale,1))] font-semibold tracking-tight">
              Choose a project
            </h1>
            <ul aria-label="Projects" className="flex flex-col">
              {projects.map((project) => (
                <li key={project.slug}>
                  <Link
                    to="/w/$slug/issues"
                    params={{ slug: project.slug }}
                    search={{}}
                    className="hover:bg-foreground/[0.04] focus-visible:ring-accent-brand flex h-9 items-center gap-2.5 rounded-md px-2 text-[length:calc(13px*var(--lw-font-scale,1))] outline-none focus-visible:ring-2"
                  >
                    <span className="truncate">{project.name}</span>
                    {isLocalProject(project) && <LocalBadge />}
                    <span className="text-muted-foreground ml-auto font-mono text-xs">
                      {project.slug}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
            <Button
              variant="ghost"
              className="self-start"
              onClick={() => void hydrate()}
            >
              Refresh list
            </Button>
          </div>
        ) : (
          <FirstProject
            onCreate={() => setCreating(true)}
            onRetry={() => void hydrate()}
          />
        )}
      </div>
      <CreateProjectDialog
        open={creating}
        onOpenChange={setCreating}
        onCreated={(slug) =>
          void navigate({
            to: "/w/$slug/issues",
            params: { slug },
            search: {},
            replace: true,
          })
        }
      />
    </div>
  );
}
