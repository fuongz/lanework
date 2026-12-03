import { ArrowDown01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useEffect, useMemo, useState } from "react";
import { BranchMenu } from "#/components/shared/repo/branch-switcher";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "#/components/ui/popover";
import { ipcMessage } from "#/lib/ipc-error";
import { cn } from "#/lib/utils";
import { desktopSurface } from "#/server/desktop";
import { usePulls } from "#/stores/pulls";

/**
 * The "Switch base branch" popover behind a base chip's chevron: the same
 * {@link BranchMenu} as the rail's branch switcher, over the repo's branches
 * on GitHub, the current base ticked, the default one tagged.
 *
 * The branches are read when it opens, not with the pull request: most opens
 * never change a base, and the list is one more `gh` call.
 */
export function BaseBranchPicker({
  slug,
  number,
  base,
  head,
  className,
}: {
  slug: string;
  number: number;
  base: string;
  /** The pull request's own branch, never offered as its base. */
  head: string;
  className?: string;
}) {
  const changeBase = usePulls((state) => state.changeBase);
  const [open, setOpen] = useState(false);
  const [list, setList] = useState<{
    branches: string[];
    defaultBranch: string | null;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    let gone = false;
    desktopSurface("git")
      .branches(slug)
      .then((next) => {
        if (!gone) setList(next);
      })
      .catch((reason) => {
        if (!gone) setError(ipcMessage(reason, "Could not read the branches."));
      });
    return () => {
      gone = true;
    };
  }, [open, slug]);

  const shown = useMemo(() => {
    const names = new Set(list?.branches ?? []);
    names.add(base);
    return [...names]
      .filter((name) => name !== head)
      .sort((a, b) => {
        // The default branch first, the rest by name.
        if (a === list?.defaultBranch) return -1;
        if (b === list?.defaultBranch) return 1;
        return a.localeCompare(b);
      });
  }, [list, base, head]);

  const pick = (name: string) => {
    if (busy) return;
    if (name === base) {
      setOpen(false);
      return;
    }
    setBusy(name);
    setError(null);
    void changeBase(number, name).then((result) => {
      setBusy(null);
      if (result.error) setError(result.error);
      else setOpen(false);
    });
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <button
            type="button"
            aria-label={`Change the base branch, now ${base}`}
            title="Change the base branch"
            className={cn(
              "hover:bg-accent-brand/15 aria-expanded:bg-accent-brand/15 focus-visible:outline-ring grid h-full w-6 shrink-0 place-items-center rounded-r-md outline-none transition-colors focus-visible:outline-2",
              className,
            )}
          >
            <HugeiconsIcon
              icon={ArrowDown01Icon}
              className="size-3.5"
              strokeWidth={2}
              aria-hidden="true"
            />
          </button>
        }
      />
      <PopoverContent variant="menu" align="start" sideOffset={6}>
        <BranchMenu
          placeholder="Switch base branch…"
          current={base}
          loading={!list && !error}
          disabled={busy !== null}
          error={error}
          onPick={pick}
          branches={shown.map((name) => ({
            name,
            tag:
              busy === name
                ? "Changing…"
                : name === list?.defaultBranch
                  ? "default"
                  : null,
          }))}
        />
      </PopoverContent>
    </Popover>
  );
}
