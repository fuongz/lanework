// "Files it always reads", on top of the conductor dialog's Memory page
// (FE-96): files and folders in the project the conductor reads before it
// answers or plans. Only their paths are sent; main's chooser picks them and
// says which still exist. Once a page of its own; Memory holds it since the
// two answer one question, what it knows of this project.

import {
  Add01Icon,
  AlertCircleIcon,
  Cancel01Icon,
  Folder01Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useEffect, useId, useState } from "react";
import {
  type ContextEntry,
  LEAD_CONTEXT_FILES_MAX,
} from "#/../shared/orchestration";
import { FileTypeIcon } from "#/components/shared/diff/diff-icons";
import { TextSkeleton } from "#/components/shared/loading/skeletons";
import { SettingsCard } from "#/components/shared/settings/settings-page";
import { Button } from "#/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader } from "#/components/ui/empty";
import { ipcMessage } from "#/lib/ipc-error";
import { cn } from "#/lib/utils";

const KIND_ICONS = {
  folder: Folder01Icon,
  missing: AlertCircleIcon,
} as const;

/** What each path is in the checkout now, by path; absent while it is read. */
export function useContextKinds(
  project: string,
  paths: readonly string[],
): Map<string, ContextEntry["kind"]> {
  const [kinds, setKinds] = useState(
    () => new Map<string, ContextEntry["kind"]>(),
  );
  const key = paths.join("\n");
  useEffect(() => {
    const surface = window.desktop?.leads;
    const wanted = key ? key.split("\n") : [];
    if (!surface || !wanted.length) return;
    let gone = false;
    void surface
      .inspectContext(project, wanted)
      .then((entries) => {
        if (!gone)
          setKinds(new Map(entries.map((entry) => [entry.path, entry.kind])));
      })
      .catch(() => {});
    return () => {
      gone = true;
    };
  }, [project, key]);
  return kinds;
}

export function ConductorContext({
  project,
  paths,
  onChange,
  max = LEAD_CONTEXT_FILES_MAX,
  title = "Files it always reads",
  hint = "Before it answers or plans, at their latest version.",
  empty = "None yet. Add what it should know about this project, like AGENTS.md or an architecture note. Only the paths are sent; it reads the latest version each time.",
  owner = "A conductor",
}: {
  project: string;
  paths: string[];
  onChange: (paths: string[]) => void;
  /** At most this many paths: a conductor's, or a role's (FE-179). */
  max?: number;
  title?: string;
  hint?: string;
  /** What the dashed box says while there are none. */
  empty?: string;
  /** Who keeps them, for the notice when a pick goes past `max`. */
  owner?: string;
}) {
  const kinds = useContextKinds(project, paths);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const headingId = useId();
  const full = paths.length >= max;

  const add = async () => {
    const surface = window.desktop?.leads;
    if (!surface) return;
    setBusy(true);
    try {
      const { paths: picked, outside } = await surface.pickContext(project);
      const fresh = picked.filter((path) => !paths.includes(path));
      const room = max - paths.length;
      if (fresh.length) onChange([...paths, ...fresh.slice(0, room)]);
      const left = fresh.length - room;
      setNotice(
        outside
          ? `${outside === 1 ? "One pick was" : `${outside} picks were`} outside this project, so ${outside === 1 ? "it was" : "they were"} not added.`
          : left > 0
            ? `${owner} keeps at most ${max} context files; ${left} not added.`
            : null,
      );
    } catch (failure) {
      setNotice(ipcMessage(failure, "Could not open the file chooser."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-2">
      <div className="flex items-center gap-2">
        <h3
          id={headingId}
          className="text-[length:calc(13px*var(--lw-font-scale,1))] font-medium"
        >
          {title}
        </h3>
        <span className="text-muted-foreground min-w-0 flex-1 truncate text-xs">
          {hint}
        </span>
        <Button
          size="sm"
          variant="outline"
          disabled={busy || full}
          onClick={() => void add()}
        >
          <HugeiconsIcon icon={Add01Icon} strokeWidth={1.5} aria-hidden />
          Add files…
        </Button>
      </div>
      {paths.length ? (
        <SettingsCard>
          <ul
            aria-label={title}
            className="divide-border flex flex-col divide-y"
          >
            {paths.map((path) => {
              const kind = kinds.get(path);
              return (
                <li
                  key={path}
                  className="group flex min-h-9 items-center gap-2.5 px-3 py-1.5"
                >
                  {kind ? (
                    kind === "file" ? (
                      <FileTypeIcon path={path} className="size-3.5 shrink-0" />
                    ) : (
                      <HugeiconsIcon
                        icon={KIND_ICONS[kind]}
                        className={cn(
                          "size-3.5 shrink-0",
                          kind === "missing"
                            ? "text-destructive"
                            : "text-muted-foreground",
                        )}
                        strokeWidth={1.5}
                        aria-hidden="true"
                      />
                    )
                  ) : (
                    <TextSkeleton
                      label={`Checking ${path}`}
                      className="size-3.5 shrink-0 rounded"
                    />
                  )}
                  <span
                    className={cn(
                      "min-w-0 flex-1 font-mono text-xs [overflow-wrap:anywhere]",
                      kind === "missing" && "text-muted-foreground",
                    )}
                  >
                    {path}
                    {kind === "folder" ? "/" : ""}
                  </span>
                  {kind === "missing" ? (
                    <span className="text-destructive shrink-0 text-xs">
                      Not found
                    </span>
                  ) : null}
                  <button
                    type="button"
                    aria-label={`Remove ${path}`}
                    onClick={() =>
                      onChange(paths.filter((entry) => entry !== path))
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
              );
            })}
          </ul>
        </SettingsCard>
      ) : (
        <SettingsCard>
          <Empty className="px-4 py-5">
            <EmptyHeader>
              <EmptyDescription>{empty}</EmptyDescription>
            </EmptyHeader>
          </Empty>
        </SettingsCard>
      )}
      {notice ? (
        <p role="alert" className="text-destructive text-xs">
          {notice}
        </p>
      ) : null}
    </section>
  );
}
