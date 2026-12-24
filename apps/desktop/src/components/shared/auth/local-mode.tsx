import {
  Cancel01Icon,
  CloudUploadIcon,
  LaptopIcon,
  Login01Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { Link, useNavigate } from "@tanstack/react-router";
import { type ReactNode, type Ref, useState } from "react";
import type { Project } from "#/../shared/projects";
import { isMovedProject } from "#/components/shared/auth/local-mode.utils";
import localModeArt from "#/components/shared/auth/local-mode-art.jpg";
import { Alert, AlertDescription, AlertTitle } from "#/components/ui/alert";
import { Badge } from "#/components/ui/badge";
import { Button, buttonVariants } from "#/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "#/components/ui/dialog";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "#/components/ui/tooltip";
import { ipcMessage } from "#/lib/ipc-error";
import { cn } from "#/lib/utils";
import { useBoard } from "#/stores/board";
import { MCP_AGENTS, useMcpAuth } from "#/stores/mcp-auth";
import { isLocalProject, useSession } from "#/stores/session";

/**
 * The "Local" badge: saved on this machine only.
 *
 * A filled chip, not an outline: a hairline on the menu's glass and on a lit
 * row left it hard to make out. Translucent, so it stays a step darker than
 * whatever row it sits on.
 */
export function LocalBadge({ className }: { className?: string }) {
  return (
    <Badge
      variant="secondary"
      className={cn(
        "text-foreground/75 shrink-0 bg-foreground/[0.08] dark:bg-foreground/[0.12]",
        className,
      )}
      title="Saved on this machine only"
    >
      <HugeiconsIcon
        icon={LaptopIcon}
        strokeWidth={1.8}
        data-icon="inline-start"
        aria-hidden="true"
      />
      Local
    </Badge>
  );
}

/**
 * Move one local board to the signed-in account (FE-52/D7a).
 *
 * The list is read again afterwards: the local entry has turned read-only and
 * gained `movedTo`, and the cloud board it became is new on the account.
 */
export function useSyncToCloud() {
  const [syncing, setSyncing] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function sync(project: Project) {
    const api = window.desktop?.projects;
    if (!api || !project.id) return null;
    setSyncing(project.id);
    setError(null);
    try {
      const result = await api.syncToCloud(project.id);
      // The snapshot main answered with already holds both entries. Reading
      // the list again keeps the store's own bookkeeping (`listLoaded`, the
      // active project) the one place that decides them.
      await useBoard.getState().hydrate();
      if (useSession.getState().session?.principal.kind === "machine") {
        void useMcpAuth
          .getState()
          .loadStatus()
          .then(() => useMcpAuth.getState().promptInstall(MCP_AGENTS));
      }
      return result;
    } catch (failure) {
      setError(
        ipcMessage(failure, "Could not move this project to the cloud."),
      );
      return null;
    } finally {
      setSyncing(null);
    }
  }

  return { sync, syncing, error, clearError: () => setError(null) };
}

/**
 * Copy one cloud board to a new local board (FE-110).
 *
 * The list is read again afterwards: the copy is a new entry on it. The
 * answer says how many issues landed and under which slug.
 */
export function useExportToLocal() {
  const [exporting, setExporting] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function exportBoard(project: Project) {
    const api = window.desktop?.projects;
    if (!api || !project.id) return null;
    setExporting(project.id);
    setError(null);
    try {
      const result = await api.exportToLocal(project.id);
      await useBoard.getState().hydrate();
      return result;
    } catch (failure) {
      setError(ipcMessage(failure, "Could not copy this project to local."));
      return null;
    } finally {
      setExporting(null);
    }
  }

  return { exportBoard, exporting, error };
}

/** Where a moved board lives now, if this machine can see it. */
function useMovedTarget(
  project: Pick<Project, "movedTo"> | null | undefined,
): Project | null {
  return useBoard(
    (state) =>
      (project?.movedTo &&
        state.projects.find((entry) => entry.id === project.movedTo)) ||
      null,
  );
}

/**
 * The one button that signs a local install in, wherever it is drawn.
 *
 * Signing in from inside the app never passes the gate, so this button shows
 * the wait. The browser opens elsewhere, and it is the only thing on screen
 * that knows.
 */
export function SignInButton({
  label = "Sign in",
  className,
  size = "sm",
  variant = "outline",
}: {
  label?: string;
  className?: string;
  size?: "sm" | "default" | "lg";
  variant?: "default" | "outline";
}) {
  const busy = useSession((state) => state.busy);
  const signIn = useSession((state) => state.signIn);
  const cancelSignIn = useSession((state) => state.cancelSignIn);

  if (busy)
    return (
      <Button
        variant={variant}
        size={size}
        className={className}
        onClick={() => void cancelSignIn()}
        title="Waiting for your browser. Click to cancel."
      >
        <span
          aria-hidden
          className={cn(
            "startup-loading-spinner size-3 rounded-full border-2",
            variant === "default" &&
              "[--spinner-color:var(--primary-foreground)]",
          )}
        />
        Waiting for browser…
      </Button>
    );

  return (
    <Button
      variant={variant}
      size={size}
      className={className}
      onClick={() => void signIn()}
    >
      <HugeiconsIcon
        icon={Login01Icon}
        strokeWidth={1.8}
        data-icon="inline-start"
        aria-hidden="true"
      />
      {label}
    </Button>
  );
}

/**
 * A one-line bar across the top of a local board that moved to the cloud:
 * this copy is read-only, with the way to the cloud board.
 *
 * A local board that has not moved draws nothing here: the rail's sync
 * banner (`SyncBanner`) invites the move, and Settings → Projects offers it
 * when the banner is hidden.
 */
export function LocalBoardBar({ project }: { project: Project }) {
  const target = useMovedTarget(project);
  const navigate = useNavigate();

  if (!isMovedProject(project)) return null;

  return (
    <div
      role="status"
      aria-label="Local project"
      className="bg-foreground/[0.035] border-border flex min-h-9 shrink-0 items-center gap-2.5 border-b px-6 py-1 text-xs"
    >
      <HugeiconsIcon
        icon={CloudUploadIcon}
        className="text-muted-foreground size-3.5 shrink-0"
        strokeWidth={1.8}
        aria-hidden="true"
      />
      <LocalBadge />
      <span className="text-muted-foreground min-w-0 truncate">
        Moved to your account. This copy is read-only.
      </span>
      {target && (
        <Button
          variant="outline"
          size="sm"
          className="ml-auto shrink-0"
          onClick={() =>
            void navigate({
              to: "/w/$slug/issues",
              params: { slug: target.slug },
              search: {},
            })
          }
        >
          Open cloud project
        </Button>
      )}
    </div>
  );
}

function LocalDialogFrame({
  title,
  description,
  primary,
  error,
  onClose,
}: {
  title: string;
  description: string;
  primary: ReactNode;
  error?: string | null;
  onClose: () => void;
}) {
  return (
    <DialogContent
      showCloseButton={false}
      className="w-96 max-w-[calc(100%-2rem)] gap-0 overflow-hidden p-0 sm:max-w-96"
    >
      {/* The art is drawn on white, so its panel stays white in dark mode
          too: a light inset, like a sticker on the card. */}
      <div className="relative bg-white">
        <img
          src={localModeArt}
          alt=""
          aria-hidden="true"
          draggable={false}
          className="block aspect-[16/9] w-full object-cover select-none"
        />
        <DialogClose
          render={
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label="Close"
              className="absolute top-2.5 right-2.5 rounded-full bg-black/35 text-white hover:bg-black/50 hover:text-white"
            />
          }
        >
          <HugeiconsIcon icon={Cancel01Icon} strokeWidth={2} />
        </DialogClose>
      </div>
      <div className="flex flex-col gap-4 p-5">
        <DialogHeader className="gap-1.5">
          <DialogTitle className="text-[length:calc(15px*var(--lw-font-scale,1))] font-semibold">
            {title}
          </DialogTitle>
          <DialogDescription className="text-xs leading-relaxed text-pretty">
            {description}
          </DialogDescription>
        </DialogHeader>
        {error && (
          <Alert variant="destructive">
            <AlertTitle>Could not sign in</AlertTitle>
            <AlertDescription className="break-words">{error}</AlertDescription>
          </Alert>
        )}
        <div className="flex flex-col gap-2">
          {primary}
          <Button
            variant="ghost"
            size="lg"
            className="w-full"
            onClick={onClose}
          >
            Not now
          </Button>
        </div>
      </div>
    </DialogContent>
  );
}

/**
 * The "Local" indicator button in the title bar (macOS vibrancy) or bottom bar
 * (non-vibrancy), shown whenever nobody is signed in or the open project is
 * local (FE-265).
 *
 * Clicking opens a dialog explaining local mode with `SignInButton` (when
 * signed out) or a link to the open local project's settings (when signed in).
 */
export function LocalIndicator({
  buttonRef,
  tooltipSide = "bottom",
  className,
}: {
  buttonRef?: Ref<HTMLButtonElement>;
  tooltipSide?: "top" | "bottom";
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const local = useSession(
    (state) => state.session?.principal.kind === "local",
  );
  const busy = useSession((state) => state.busy);
  const error = useSession((state) => state.error);
  const activeProject = useBoard((state) => state.active);

  const localProject =
    !local && activeProject && isLocalProject(activeProject)
      ? activeProject
      : null;

  if (!local && !localProject) return null;

  const tooltipText = local
    ? busy
      ? "Waiting for browser…"
      : "Local mode — sign in"
    : "Local project";

  return (
    <>
      <Tooltip>
        <TooltipTrigger
          render={
            <button
              ref={buttonRef}
              type="button"
              onClick={() => setOpen(true)}
              className={cn(
                "text-muted-foreground hover:bg-rail-hover hover:text-foreground focus-visible:ring-accent-brand h-6 cursor-pointer items-center gap-1 rounded-md px-1.5 text-[length:calc(11.5px*var(--lw-font-scale,1))] font-medium transition-colors duration-150 outline-none focus-visible:ring-2",
                local && error && "text-destructive hover:text-destructive",
                className,
              )}
            />
          }
        >
          {local && busy ? (
            <span
              aria-hidden
              className="startup-loading-spinner border-foreground/20 border-t-foreground/75 size-3 shrink-0 rounded-full border-[1.5px]"
            />
          ) : (
            <HugeiconsIcon
              icon={LaptopIcon}
              className="size-3.5 shrink-0"
              strokeWidth={1.8}
              aria-hidden="true"
            />
          )}
          <span>Local</span>
        </TooltipTrigger>
        <TooltipContent side={tooltipSide}>{tooltipText}</TooltipContent>
      </Tooltip>
      <Dialog open={open} onOpenChange={setOpen}>
        {local ? (
          <LocalDialogFrame
            title="You're in local mode"
            description="Your projects are saved on this machine only. Sign in to move them to your account and pick them up on any other."
            primary={
              <SignInButton variant="default" size="lg" className="w-full" />
            }
            error={error}
            onClose={() => setOpen(false)}
          />
        ) : (
          localProject && (
            <LocalDialogFrame
              title="This project is local"
              description="It is saved on this machine only. Open its settings to move it to your account."
              primary={
                <Link
                  to="/settings/projects/$slug"
                  params={{ slug: localProject.slug }}
                  onClick={() => setOpen(false)}
                  className={cn(
                    buttonVariants({ variant: "default", size: "lg" }),
                    "w-full",
                  )}
                >
                  Project settings
                </Link>
              }
              onClose={() => setOpen(false)}
            />
          )
        )}
      </Dialog>
    </>
  );
}
