import {
  CloudUploadIcon,
  LaptopIcon,
  Login01Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import type { Project } from "#/../shared/projects";
import { isMovedProject } from "#/components/shared/auth/local-mode.utils";
import { Badge } from "#/components/ui/badge";
import { Button } from "#/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from "#/components/ui/popover";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "#/components/ui/tooltip";
import { ipcMessage } from "#/lib/ipc-error";
import { cn } from "#/lib/utils";
import { useBoard } from "#/stores/board";
import { MCP_AGENTS, useMcpAuth } from "#/stores/mcp-auth";
import { useSession } from "#/stores/session";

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
}: {
  label?: string;
  className?: string;
  size?: "sm" | "default" | "lg";
}) {
  const busy = useSession((state) => state.busy);
  const signIn = useSession((state) => state.signIn);
  const cancelSignIn = useSession((state) => state.cancelSignIn);

  if (busy)
    return (
      <Button
        variant="outline"
        size={size}
        className={className}
        onClick={() => void cancelSignIn()}
        title="Waiting for your browser. Click to cancel."
      >
        <span
          aria-hidden
          className="startup-loading-spinner border-foreground/20 border-t-foreground/75 size-3 rounded-full border-2"
        />
        Waiting for browser…
      </Button>
    );

  return (
    <Button
      variant="outline"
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

/**
 * The bottom bar's local-mode badge, at the far right (FE-52/D5).
 *
 * Nobody is signed in, and this is the way to change that without hunting
 * through Settings: one click opens what local mode means and the Sign in
 * button. Draws nothing once signed in: a local board then says "Local" in
 * the rail's sync banner and in the project list.
 */
export function LocalModeRail() {
  const local = useSession(
    (state) => state.session?.principal.kind === "local",
  );
  const busy = useSession((state) => state.busy);
  const error = useSession((state) => state.error);
  if (!local) return null;
  return (
    <Popover>
      <Tooltip>
        <TooltipTrigger
          render={
            <PopoverTrigger
              render={
                <Badge
                  variant={error ? "destructive" : "outline"}
                  render={<button type="button" />}
                  aria-label="Local mode"
                  className="hover:bg-muted cursor-pointer"
                />
              }
            />
          }
        >
          {busy ? (
            <span
              aria-hidden
              className="startup-loading-spinner border-foreground/20 border-t-foreground/75 size-2.5 rounded-full border-[1.5px]"
            />
          ) : (
            <HugeiconsIcon
              icon={LaptopIcon}
              strokeWidth={1.8}
              data-icon="inline-start"
              aria-hidden="true"
            />
          )}
          Local
        </TooltipTrigger>
        <TooltipContent side="top">Saved on this machine only</TooltipContent>
      </Tooltip>
      <PopoverContent side="top" align="end" className="w-64">
        <section aria-label="Local mode" className="flex flex-col gap-2.5">
          <PopoverHeader>
            <PopoverTitle className="flex items-center gap-2 text-[length:calc(13px*var(--lw-font-scale,1))]">
              <HugeiconsIcon
                icon={LaptopIcon}
                className="text-muted-foreground size-4 shrink-0"
                strokeWidth={1.5}
                aria-hidden="true"
              />
              Local mode
            </PopoverTitle>
            <PopoverDescription className="leading-relaxed">
              Projects are saved on this machine only. Sign in to move them to
              your account.
            </PopoverDescription>
          </PopoverHeader>
          <SignInButton className="w-full" />
          {error && (
            <p role="alert" className="text-destructive text-xs break-words">
              {error}
            </p>
          )}
        </section>
      </PopoverContent>
    </Popover>
  );
}
