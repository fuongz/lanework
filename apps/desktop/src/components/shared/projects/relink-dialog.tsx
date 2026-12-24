import { Folder01Icon, Search01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useEffect, useState } from "react";
import type { RelinkResult, RelinkRow, RelinkScan } from "#/../shared/projects";
import { ListSkeleton } from "#/components/shared/loading/skeletons";
import { Button } from "#/components/ui/button";
import { Checkbox } from "#/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "#/components/ui/dialog";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "#/components/ui/empty";
import { notifyProjectRootsChanged } from "#/hooks/use-project-folders";
import { ipcMessage } from "#/lib/ipc-error";
import { projectKeyOf } from "#/lib/project-key";
import { useBoard } from "#/stores/board";

const TH =
  "border-border text-muted-foreground h-8 border-b px-3 text-left text-[length:calc(11px*var(--lw-font-scale,1))] font-medium whitespace-nowrap first:pl-4 last:pr-4";
const TD =
  "border-border border-b px-3 py-2 align-top first:pl-4 last:pr-4 [tr:last-child>&]:border-b-0";

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/**
 * "Find on this Mac" for one project, "Relink all" for every project with no
 * folder (FE-109): one search when the dialog opens, then a table of project
 * and proposed folder.
 *
 * - The search runs because the person opened this, never by itself.
 * - Nothing is ticked. A project with several clones lists them all, and
 *   ticking one clears its others.
 * - Nothing is written until Link. A row with no match keeps Choose folder.
 */
export function RelinkDialog({
  slug,
  open,
  onOpenChange,
  onApplied,
}: {
  /** One project's slug, or absent for every project with no folder. */
  slug?: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Folders were linked: the screen behind reads them again. */
  onApplied: () => void;
}) {
  const [scan, setScan] = useState<RelinkScan | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  /** project slug → the candidate id ticked for it. */
  const [ticked, setTicked] = useState<Record<string, string>>({});
  const [applying, setApplying] = useState(false);
  const [result, setResult] = useState<RelinkResult | null>(null);
  /** Rows linked here by Choose folder, by slug. */
  const [chosen, setChosen] = useState<Record<string, string>>({});

  useEffect(() => {
    if (!open) return;
    let alive = true;
    setScan(null);
    setFailed(null);
    setTicked({});
    setResult(null);
    setChosen({});
    void window.desktop?.projects.folder
      .relinkFind(slug)
      .then((found) => alive && setScan(found))
      .catch(
        (cause) =>
          alive && setFailed(ipcMessage(cause, "The search did not finish.")),
      );
    return () => {
      alive = false;
    };
  }, [open, slug]);

  const count = Object.keys(ticked).length;

  function apply() {
    const api = window.desktop?.projects.folder;
    if (!api || !scan) return;
    setApplying(true);
    setFailed(null);
    void api
      .relinkApply(
        scan.id,
        Object.entries(ticked).map(([project, folder]) => ({
          slug: project,
          folder,
        })),
      )
      .then((done) => {
        const projects = useBoard.getState().projects;
        for (const projectSlug of Object.keys(ticked)) {
          notifyProjectRootsChanged(
            projectKeyOf(projects, projectSlug) ?? projectSlug,
          );
        }
        setResult(done);
        onApplied();
      })
      .catch((cause) =>
        setFailed(ipcMessage(cause, "Those folders could not be linked.")),
      )
      .finally(() => setApplying(false));
  }

  function choose(row: RelinkRow) {
    const api = window.desktop?.projects.folder;
    if (!api) return;
    setFailed(null);
    void api
      .pick(row.slug)
      .then((state) => {
        if (state.kind === "linked" || state.kind === "missing") {
          const projects = useBoard.getState().projects;
          notifyProjectRootsChanged(
            projectKeyOf(projects, row.slug) ?? row.slug,
          );
          setChosen((now) => ({
            ...now,
            [row.slug]: state.kind === "linked" ? "linked" : "missing",
          }));
          onApplied();
        }
      })
      .catch((cause) =>
        setFailed(ipcMessage(cause, "Could not link that folder.")),
      );
  }

  const rows = scan?.rows ?? [];
  const single = slug !== undefined;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            {single ? "Find on this Mac" : "Relink projects"}
          </DialogTitle>
          <DialogDescription>
            Looks in the folders you linked before and in your home folder, two
            levels down. Only each repo's host, owner and name goes to your
            account: no path or folder name leaves this Mac. Nothing is linked
            until you choose Link.
          </DialogDescription>
        </DialogHeader>

        {failed && (
          <p role="alert" className="text-destructive text-xs">
            {failed}
          </p>
        )}

        {!scan && !failed && (
          <ListSkeleton
            label="Searching this Mac"
            rows={4}
            lines={2}
            className="px-0"
          />
        )}

        {scan && rows.length === 0 && (
          <Empty className="py-8">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <HugeiconsIcon icon={Folder01Icon} strokeWidth={1.8} />
              </EmptyMedia>
              <EmptyTitle>Every project has a folder</EmptyTitle>
              <EmptyDescription>
                There is nothing to relink on this Mac.
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        )}

        {scan && rows.length > 0 && (
          <div className="flex min-w-0 flex-col gap-2">
            <p className="text-muted-foreground text-xs">
              {`Searched ${plural(scan.visited, "folder")} and found ${plural(scan.repos, "repo")}.`}
              {scan.truncated &&
                " The search stopped at its limit, so some clones may be missing."}
            </p>
            <div className="border-border max-h-[50vh] overflow-auto rounded-lg border">
              <table className="w-full border-separate border-spacing-0 text-left">
                <thead className="bg-popover sticky top-0 z-10">
                  <tr>
                    <th scope="col" className={`${TH} w-10`}>
                      <span className="sr-only">Link</span>
                    </th>
                    <th scope="col" className={TH}>
                      Project
                    </th>
                    <th scope="col" className={TH}>
                      Folder
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {rows.flatMap((row) =>
                    row.status === "candidates" ? (
                      row.candidates.map((candidate, index) => (
                        <tr key={`${row.slug}:${candidate.id}`}>
                          <td className={TD}>
                            <Checkbox
                              aria-label={`Link ${row.name} to ${candidate.path}`}
                              checked={ticked[row.slug] === candidate.id}
                              disabled={applying || result !== null}
                              onCheckedChange={(on) =>
                                setTicked((now) => {
                                  const next = { ...now };
                                  if (on) next[row.slug] = candidate.id;
                                  else delete next[row.slug];
                                  return next;
                                })
                              }
                            />
                          </td>
                          <td
                            className={`${TD} text-[length:calc(13px*var(--lw-font-scale,1))] font-medium`}
                          >
                            {index === 0 ? row.name : ""}
                          </td>
                          <td
                            className={`${TD} text-muted-foreground font-mono text-xs break-all`}
                          >
                            {candidate.path}
                          </td>
                        </tr>
                      ))
                    ) : (
                      <tr key={row.slug}>
                        <td className={TD} />
                        <td
                          className={`${TD} text-[length:calc(13px*var(--lw-font-scale,1))] font-medium`}
                        >
                          {row.name}
                        </td>
                        <td className={TD}>
                          <div className="flex flex-wrap items-center gap-2">
                            <span
                              className={
                                row.status === "error"
                                  ? "text-destructive text-xs"
                                  : "text-muted-foreground text-xs"
                              }
                            >
                              {row.status === "error"
                                ? row.message
                                : "No match"}
                            </span>
                            {chosen[row.slug] ? (
                              <span className="text-xs">
                                {chosen[row.slug] === "linked"
                                  ? "Folder linked"
                                  : "Folder linked, but it is not there"}
                              </span>
                            ) : (
                              <Button
                                size="sm"
                                variant="outline"
                                aria-label={`Choose a folder for ${row.name}`}
                                disabled={applying}
                                onClick={() => choose(row)}
                              >
                                Choose folder
                              </Button>
                            )}
                          </div>
                        </td>
                      </tr>
                    ),
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {result && (
          <p role="status" className="text-xs">
            {plural(result.linked.length, "folder")} linked.
            {result.skipped.length > 0 &&
              ` ${plural(result.skipped.length, "row")} skipped: ${result.skipped
                .map((skip) => `${skip.slug} (${skip.reason})`)
                .join(", ")}`}
          </p>
        )}

        <DialogFooter>
          <Button
            variant="ghost"
            size="lg"
            disabled={applying}
            onClick={() => onOpenChange(false)}
          >
            {result ? "Close" : "Cancel"}
          </Button>
          {!result && (
            <Button
              size="lg"
              disabled={!scan || count === 0 || applying}
              onClick={apply}
            >
              {applying
                ? "Linking…"
                : count > 0
                  ? `Link ${plural(count, "folder")}`
                  : "Link"}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** The button that opens {@link RelinkDialog}; it carries its own dialog. */
export function FindOnThisMacButton({
  slug,
  label,
  onApplied,
  size = "sm",
  className,
}: {
  slug?: string;
  label: string;
  onApplied: () => void;
  size?: "sm" | "lg";
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        size={size}
        variant="outline"
        className={className}
        onClick={() => setOpen(true)}
      >
        <HugeiconsIcon
          icon={Search01Icon}
          strokeWidth={1.5}
          data-icon="inline-start"
          aria-hidden="true"
        />
        {label}
      </Button>
      {open && (
        <RelinkDialog
          slug={slug}
          open
          onOpenChange={setOpen}
          onApplied={onApplied}
        />
      )}
    </>
  );
}
