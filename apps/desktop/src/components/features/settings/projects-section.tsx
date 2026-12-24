import {
  CloudDownloadIcon,
  CloudUploadIcon,
  DashboardSquare02Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useId, useState } from "react";
import type { Project } from "#/../shared/projects";
import { ImportLocalDialog } from "#/components/features/projects/import-local-dialog";
import {
  useExportToLocal,
  useSyncToCloud,
} from "#/components/shared/auth/local-mode";
import { isMovedProject } from "#/components/shared/auth/local-mode.utils";
import { RenameProjectDialog } from "#/components/shared/projects/rename-project-dialog";
import { SourceFoldersDialog } from "#/components/shared/projects/source-folders-dialog";
import {
  SETTINGS_BUTTON,
  SettingsPage,
} from "#/components/shared/settings/settings-page";
import { Alert, AlertDescription, AlertTitle } from "#/components/ui/alert";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "#/components/ui/alert-dialog";
import { Button, buttonVariants } from "#/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "#/components/ui/empty";
import { Input } from "#/components/ui/input";
import { useBoard } from "#/stores/board";
import { isLocalProject, useSession } from "#/stores/session";
import { useFolderPaths } from "./projects-section.folders";
import { Row, SelectedProjectSection } from "./selected-project-section";

const NONE: Project[] = [];

/**
 * Settings › Projects › <name> (`/settings/projects/$slug`): one project,
 * and what this app can do to it. Its scope row goes to another project's
 * page (FE-145).
 *
 * NOTE: Create, rename and delete all use the machine surface this app holds
 * a credential for: `POST`, `PATCH` and `DELETE /v1/sync/state/workspace`.
 * The human surface (`/v1/workspaces`) is `sessionAuth` and refuses this
 * app's credential by design, so none of the three may be pointed at it.
 *
 * - Rename changes the name only. No route on the service can change a slug,
 *   so the folder link and the saved selection, both keyed by slug, survive
 *   a rename. The rename dialog says so (`rename-project-dialog.tsx`).
 * - Delete here is not the web app's archive. The service removes the row
 *   and every machine's recorded path for it, so the confirmation says that
 *   rather than asking "are you sure?".
 * - The list is the page above (`projects-list.tsx`); the order lives in the
 *   project switcher.
 */
export function ProjectsSection({ slug }: { slug: string }) {
  const navigate = useNavigate();
  const projects = useBoard((state) => state.projects);
  const ready = useBoard((state) => state.ready);
  const hydrate = useBoard((state) => state.hydrate);
  // A project's page can be opened straight from a cold start.
  useEffect(() => {
    if (!ready) void hydrate();
  }, [ready, hydrate]);
  const selected = projects.find((project) => project.slug === slug) ?? null;
  const deleteProject = useBoard((state) => state.deleteProject);

  const [editing, setEditing] = useState<Project | null>(null);
  const [importing, setImporting] = useState<Project | null>(null);
  const [renaming, setRenaming] = useState<(Project & { id: string }) | null>(
    null,
  );
  // NOTE: `id` narrowed to a string, like `renaming`. The delete is addressed
  // by cloud id, so a project without one must not reach this dialog.
  const [confirming, setConfirming] = useState<
    (Project & { id: string }) | null
  >(null);
  // What the person typed to confirm the delete; cleared whenever the dialog
  // opens, so a name typed for one project never arms another's.
  const [typed, setTyped] = useState("");
  const confirmId = useId();
  const [failed, setFailed] = useState<string | null>(null);
  const shown = selected ? [selected] : NONE;
  const { paths, refresh } = useFolderPaths(shown);
  // Local mode keeps every project on this machine. Signing in adds the
  // account's beside them (FE-52/D6a), and a local one can then be moved
  // (FE-52/D7a).
  const signedIn = useSession(
    (state) => state.session?.principal.kind === "machine",
  );
  const { sync, syncing, error: syncError } = useSyncToCloud();
  const { exportBoard, exporting, error: exportError } = useExportToLocal();
  // Keyed by the project it was about, so the line does not follow the
  // selection onto another board.
  const [exported, setExported] = useState<{
    slug: string;
    text: string;
  } | null>(null);
  const exportNote =
    exported && exported.slug === selected?.slug ? exported.text : null;
  const failure = failed ?? syncError ?? exportError;

  // One click moves it to the account. Only once signed in, since before that
  // there is no account to move it to, and never twice.
  const canSync =
    signedIn &&
    !!selected &&
    isLocalProject(selected) &&
    !isMovedProject(selected);
  // A cloud board can be copied down to this machine at any time (FE-110).
  const canExport = signedIn && !!selected?.id && !isLocalProject(selected);

  return (
    <>
      <SettingsPage
        title="General"
        description="Its name, folders, readiness and board."
        sections={[
          // Read, and no project by that slug: deleted, or an old link.
          ...(ready && !selected
            ? [
                {
                  title: "Not found",
                  hideTitle: true,
                  content: (
                    <Empty className="mt-6">
                      <EmptyHeader>
                        <EmptyMedia variant="icon">
                          <HugeiconsIcon
                            icon={DashboardSquare02Icon}
                            strokeWidth={1.8}
                          />
                        </EmptyMedia>
                        <EmptyTitle>That project is not here</EmptyTitle>
                        <EmptyDescription>
                          It may have been deleted, or it belongs to another
                          account.
                        </EmptyDescription>
                      </EmptyHeader>
                      <EmptyContent>
                        <Link
                          to="/settings/projects"
                          className={buttonVariants({
                            variant: "outline",
                            size: "sm",
                          })}
                        >
                          All projects
                        </Link>
                      </EmptyContent>
                    </Empty>
                  ),
                },
              ]
            : []),
          ...(exportNote && !failure
            ? [
                {
                  title: "Copied",
                  hideTitle: true,
                  content: (
                    <Alert>
                      <AlertTitle>Copied to this machine</AlertTitle>
                      <AlertDescription>{exportNote}</AlertDescription>
                    </Alert>
                  ),
                },
              ]
            : []),
          ...(failure
            ? [
                {
                  title: "Problem",
                  hideTitle: true,
                  content: (
                    <Alert variant="destructive">
                      <AlertTitle>That did not work</AlertTitle>
                      <AlertDescription>{failure}</AlertDescription>
                    </Alert>
                  ),
                },
              ]
            : []),
          ...(ready && !selected
            ? []
            : [
                {
                  title: "Project",
                  hideTitle: true,
                  keywords:
                    "project rename folders import danger remove all issues purge delete clear reset ready readiness sync cloud worker setup worktree env dependencies install",
                  content: (
                    <SelectedProjectSection
                      // A fresh section per project, so a "Removed 12 issues" line
                      // never follows the selection onto a different board.
                      key={selected?.slug ?? "none"}
                      project={selected}
                      folders={selected ? (paths[selected.slug] ?? []) : []}
                      onRename={setRenaming}
                      onFolders={setEditing}
                      onFound={() => void refresh()}
                      onImport={setImporting}
                      onDelete={(project) => {
                        setTyped("");
                        setConfirming(project);
                      }}
                      onFailed={setFailed}
                      extraRows={
                        canExport && selected ? (
                          <Row
                            label="Export to local"
                            description="Copy this project's board to this machine. The board on your account stays as it is."
                          >
                            <Button
                              size="lg"
                              className={SETTINGS_BUTTON}
                              variant="outline"
                              aria-label={`Export ${selected.name} to local`}
                              disabled={exporting !== null}
                              onClick={() => {
                                setFailed(null);
                                setExported(null);
                                void exportBoard(selected).then((result) => {
                                  if (!result) return;
                                  setExported({
                                    slug: selected.slug,
                                    text: `${result.cards} ${result.cards === 1 ? "issue" : "issues"} copied to the local project ${result.localSlug}. Syncing it to the cloud later makes a second project there.`,
                                  });
                                });
                              }}
                            >
                              <HugeiconsIcon
                                icon={CloudDownloadIcon}
                                strokeWidth={1.8}
                                data-icon="inline-start"
                                aria-hidden="true"
                              />
                              {exporting === selected.id
                                ? "Copying…"
                                : "Export to local"}
                            </Button>
                          </Row>
                        ) : canSync && selected ? (
                          <Row
                            label="Sync to cloud"
                            description="Move this project and its board to your account."
                          >
                            <Button
                              size="lg"
                              className={SETTINGS_BUTTON}
                              variant="outline"
                              aria-label={`Sync ${selected.name} to cloud`}
                              disabled={syncing !== null}
                              onClick={() => {
                                setFailed(null);
                                void sync(selected);
                              }}
                            >
                              <HugeiconsIcon
                                icon={CloudUploadIcon}
                                strokeWidth={1.8}
                                data-icon="inline-start"
                                aria-hidden="true"
                              />
                              {syncing === selected.id
                                ? "Moving…"
                                : "Sync to cloud"}
                            </Button>
                          </Row>
                        ) : null
                      }
                    />
                  ),
                },
              ]),
        ]}
      />

      {renaming && (
        <RenameProjectDialog
          project={renaming}
          open
          onOpenChange={(next) => !next && setRenaming(null)}
        />
      )}

      {importing && (
        <ImportLocalDialog
          project={importing}
          open
          onOpenChange={(next) => {
            if (next) return;
            setImporting(null);
            // The link may have been made or broken in there, and the row's
            // folder line is read separately from the project list.
            void refresh();
          }}
        />
      )}

      {editing && (
        <SourceFoldersDialog
          project={editing}
          open
          onOpenChange={(next) => !next && setEditing(null)}
          onSaved={() => void refresh()}
        />
      )}

      <AlertDialog
        open={confirming !== null}
        onOpenChange={(open) => !open && setConfirming(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            {isLocalProject(confirming) ? (
              <>
                <AlertDialogTitle>Delete {confirming?.name}?</AlertDialogTitle>
                <AlertDialogDescription>
                  The project and its board are deleted from this machine for
                  good. Your code folder and its files are not touched.
                </AlertDialogDescription>
              </>
            ) : (
              <>
                <AlertDialogTitle>Delete {confirming?.name}?</AlertDialogTitle>
                <AlertDialogDescription>
                  The project and its board are deleted from your Lanework
                  account for good. Your code folder and its files are not
                  touched. If another machine still syncs this project, it can
                  come back.
                </AlertDialogDescription>
              </>
            )}
          </AlertDialogHeader>
          <div className="flex flex-col gap-1.5 text-[length:calc(13px*var(--lw-font-scale,1))]">
            <label htmlFor={confirmId} className="text-muted-foreground">
              Type{" "}
              <span className="font-mono font-semibold text-foreground">
                {confirming?.name}
              </span>{" "}
              to confirm.
            </label>
            <Input
              id={confirmId}
              autoComplete="off"
              spellCheck={false}
              value={typed}
              onChange={(event) => setTyped(event.target.value)}
            />
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              // NOTE: The exact name, case and spaces included, like the
              // "Remove every issue" confirmation does with the slug.
              disabled={!confirming || typed !== confirming.name}
              // The registry button pairs `border border-transparent` with
              // `bg-clip-padding`, so the fill stops short of the edge and the
              // popup shows through as a 1px ring. Every destructive
              // confirmation in this app carries this `border-0`.
              className="border-0"
              onClick={() => {
                const target = confirming;
                if (!target || typed !== target.name) return;
                setConfirming(null);
                setFailed(null);
                void deleteProject(target.id, target.slug).then((result) => {
                  if (result.error) setFailed(result.error);
                  // Its page has nothing left to show: back to the list.
                  else void navigate({ to: "/settings/projects" });
                });
              }}
            >
              Delete project
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
