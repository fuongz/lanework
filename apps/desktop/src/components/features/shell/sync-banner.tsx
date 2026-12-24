import { Cancel01Icon, CloudUploadIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import art from "#/components/features/shell/sync-banner-art.jpg";
import { SignInButton } from "#/components/shared/auth/local-mode";
import { isMovedProject } from "#/components/shared/auth/local-mode.utils";
import { Alert, AlertDescription, AlertTitle } from "#/components/ui/alert";
import { Button } from "#/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "#/components/ui/dialog";
import { RadioGroup, RadioGroupItem } from "#/components/ui/radio-group";
import { ipcMessage } from "#/lib/ipc-error";
import { findDesktopSurface } from "#/server/desktop";
import { useBoard } from "#/stores/board";
import { MCP_AGENTS, useMcpAuth } from "#/stores/mcp-auth";
import { isLocalProject, useSession } from "#/stores/session";
import { useSyncBanner } from "#/stores/sync-banner";
import type { Project, RepoChoice } from "../../../../shared/projects";

/** "1 agent", "3 agents". */
const agents = (count: number) => `${count} agent${count === 1 ? "" : "s"}`;

/**
 * The rail's invitation to move a local board to the cloud (FE-122, FE-121/D10).
 *
 * - A card at the foot of the rail, above Settings, on every local project
 *   that has not moved yet. It invites; being local loses nothing, so it
 *   never reads as a warning.
 * - Signed in, its button runs the move Settings → Projects runs
 *   (`syncToCloud`). Its folders' repo goes with it: one is linked, several
 *   are asked about in a small dialog, none moves unlinked.
 * - While chat turns run in the project the move waits, and says so, with a
 *   Cancel. It never stops a turn. Then the board is locked while its cards
 *   go up ("Syncing…").
 * - A move that stopped part way offers Resume, into the same cloud board.
 * - Signed out, it signs in first. The close button puts it off for THIS
 *   project on THIS machine (`useSyncBanner`). Settings still offers the move.
 */
export function SyncBanner({ slug }: { slug: string | undefined }) {
  const project = useBoard(
    (state) =>
      (slug && state.projects.find((entry) => entry.slug === slug)) || null,
  );
  const signedIn = useSession(
    (state) => state.session?.principal.kind === "machine",
  );
  const hidden = useSyncBanner((state) =>
    project?.id ? state.hidden.includes(project.id) : false,
  );
  const hide = useSyncBanner((state) => state.hide);
  const follow = useSyncBanner((state) => state.follow);
  const status = useSyncBanner((state) =>
    project?.id ? (state.statuses[project.id] ?? null) : null,
  );
  const navigate = useNavigate();
  /** Reading the folders' repos, before the move starts. */
  const [checking, setChecking] = useState(false);
  /** This window's own move call, from click to answer. */
  const [running, setRunning] = useState(false);
  const [choosing, setChoosing] = useState<RepoChoice[] | null>(null);
  const [picked, setPicked] = useState<string>("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  /** Set by Cancel: the rejection that follows is no error to show. */
  const cancelled = useRef(false);

  useEffect(() => follow(), [follow]);

  if (
    !project?.id ||
    !isLocalProject(project) ||
    isMovedProject(project) ||
    hidden
  )
    return null;
  const id = project.id;
  const waiting = status?.phase === "waiting" ? status.waitingFor : 0;
  const uploading = status?.phase === "uploading" || !!project.moving;
  const busy = checking || running || waiting > 0 || uploading;

  async function move(target: Project, repo: string | null) {
    const api = findDesktopSurface("projects");
    if (!api || !target.id) return;
    setRunning(true);
    setError(null);
    setNotice(null);
    cancelled.current = false;
    try {
      const result = await api.syncToCloud(target.id, repo ?? undefined);
      await useBoard.getState().hydrate();
      if (useSession.getState().session?.principal.kind === "machine") {
        void useMcpAuth
          .getState()
          .loadStatus()
          .then(() => useMcpAuth.getState().promptInstall(MCP_AGENTS));
      }
      const cloud = result.snapshot.projects.find(
        (entry) => entry.id === result.cloudId,
      );
      if (cloud)
        void navigate({
          to: "/w/$slug/issues",
          params: { slug: cloud.slug },
          search: {},
        });
      if (result.link?.error)
        setNotice(
          `Moved, but ${result.link.repo} could not be linked (${result.link.error}). Link it from the project's Setup.`,
        );
    } catch (failure) {
      if (!cancelled.current)
        setError(
          ipcMessage(failure, "Could not move this project to the cloud."),
        );
      // A move that stopped part way now reads as one to resume.
      await useBoard
        .getState()
        .hydrate()
        .catch(() => undefined);
    } finally {
      setRunning(false);
    }
  }

  async function start(target: Project) {
    const api = findDesktopSurface("projects");
    if (!api || !target.id) return;
    setChecking(true);
    setError(null);
    let repos: RepoChoice[];
    try {
      repos = (await api.syncRepos(target.id)).repos;
    } catch (failure) {
      setError(ipcMessage(failure, "Could not read this project's repos."));
      return;
    } finally {
      setChecking(false);
    }
    if (repos.length > 1) {
      setPicked(repos[0]?.repo ?? "");
      setChoosing(repos);
      return;
    }
    await move(target, repos[0]?.repo ?? null);
  }

  async function cancel() {
    cancelled.current = true;
    const answered = await findDesktopSurface("projects")
      ?.syncCancel(id)
      .catch(() => false);
    // Already uploading: the move goes on and its outcome is shown.
    if (!answered) cancelled.current = false;
  }

  const resume = !!project.moveStopped;
  const label = checking
    ? "Checking repo…"
    : uploading || running
      ? "Syncing…"
      : resume
        ? "Resume sync"
        : "Sync to cloud";

  return (
    <section
      aria-label="Sync this project to the cloud"
      className="bg-background border-border relative mx-1 mb-1 shrink-0 overflow-hidden rounded-xl border shadow-xs"
    >
      {/* The art is drawn on white, so its panel stays white in dark mode
          too: a light inset, like a sticker on the card. */}
      <div className="relative bg-white">
        <img
          src={art}
          alt=""
          aria-hidden="true"
          draggable={false}
          className="block aspect-[3/1] w-full object-cover select-none"
        />
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label="Hide for this project"
          title="Hide for this project"
          onClick={() => hide(id)}
          className="absolute top-1.5 right-1.5 rounded-full bg-black/35 text-white hover:bg-black/50 hover:text-white"
        >
          <HugeiconsIcon icon={Cancel01Icon} strokeWidth={2} />
        </Button>
      </div>
      <div className="flex flex-col gap-2 p-3">
        <div className="flex flex-col gap-0.5">
          <h2 className="text-[length:calc(13px*var(--lw-font-scale,1))] font-medium">
            {resume ? "Finish moving" : "Continue anywhere"}
          </h2>
          <p className="text-muted-foreground text-xs leading-relaxed text-pretty">
            {waiting > 0
              ? "Agents in this project are still working on its board. The move starts when they finish."
              : uploading
                ? "This board is moving to the cloud. Changes to it wait until the move ends."
                : resume
                  ? "The last sync stopped part way. Resume it to finish moving into the same cloud board."
                  : "This board lives on this machine. Sync it to pick up your work on any other."}
          </p>
        </div>
        {error && (
          <Alert variant="destructive">
            <AlertTitle>Could not sync</AlertTitle>
            <AlertDescription className="break-words">{error}</AlertDescription>
          </Alert>
        )}
        {waiting > 0 ? (
          <div className="flex flex-col gap-2">
            <p role="status" className="text-xs font-medium">
              Waiting for {agents(waiting)} to finish
            </p>
            <Button
              variant="outline"
              size="sm"
              className="w-full"
              onClick={() => void cancel()}
            >
              Cancel
            </Button>
          </div>
        ) : signedIn ? (
          <Button
            variant="outline"
            size="sm"
            className="w-full"
            disabled={busy}
            onClick={() => void start(project)}
          >
            <HugeiconsIcon
              icon={CloudUploadIcon}
              strokeWidth={1.8}
              data-icon="inline-start"
              aria-hidden="true"
            />
            {label}
          </Button>
        ) : (
          <SignInButton label="Sign in to sync" className="w-full" />
        )}
        {notice && (
          <p role="status" className="text-muted-foreground text-xs">
            {notice}
          </p>
        )}
      </div>
      <Dialog
        open={choosing !== null}
        onOpenChange={(open) => {
          if (!open) setChoosing(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Link which repo?</DialogTitle>
            <DialogDescription>
              This project's folders are clones of several repos. Its cloud
              board is linked to one, so agents in that repo find it.
            </DialogDescription>
          </DialogHeader>
          <RadioGroup
            aria-label="Repo"
            value={picked}
            onValueChange={(next) => setPicked(String(next))}
            className="gap-2"
          >
            {(choosing ?? []).map((entry) => {
              const rowId = `sync-repo-${entry.repo}`;
              const names = (entry.boards ?? []).map((board) => board.name);
              const taken = names.length
                ? `Linked to ${names.join(", ")} already`
                : null;
              return (
                <div key={entry.repo} className="flex items-start gap-2.5">
                  <RadioGroupItem
                    id={rowId}
                    value={entry.repo}
                    className="mt-0.5"
                  />
                  <label htmlFor={rowId} className="flex min-w-0 flex-col">
                    <span className="truncate text-xs font-medium">
                      {entry.repo}
                    </span>
                    {taken && (
                      <span className="text-muted-foreground text-xs">
                        {taken}
                      </span>
                    )}
                  </label>
                </div>
              );
            })}
          </RadioGroup>
          <DialogFooter>
            <Button
              variant="outline"
              size="sm"
              onClick={() => setChoosing(null)}
            >
              Cancel
            </Button>
            <Button
              size="sm"
              disabled={!picked}
              onClick={() => {
                const repo = picked;
                setChoosing(null);
                void move(project, repo);
              }}
            >
              Sync to cloud
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
