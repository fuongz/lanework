import {
  ArrowDown01Icon,
  GitBranchIcon,
  Tick02Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useEffect, useState } from "react";
import { Button } from "#/components/ui/button";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "#/components/ui/command";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "#/components/ui/popover";
import { cn } from "#/lib/utils";
import { useWorktree } from "#/stores/worktree";

/**
 * The project's current branch, beside the REPOSITORY label, and the way to
 * another one.
 *
 * - Read with `for-each-ref` on project change, on window focus and when the
 *   menu opens, never with `git status`. A branch name on every screen is
 *   worth one cheap read; the file list is not, and stays on the Changes
 *   screen.
 * - Hidden, not disabled, when the project has no repository. The Changes
 *   screen explains why there is none; a greyed-out control beside the label
 *   would raise the question in a place with no room to answer it.
 */
export function BranchSwitcher({
  slug,
  variant = "rail",
}: {
  slug: string;
  /**
   * Where the switcher sits.
   *
   * `composer` is the chat composer's top row: a quiet label that opens
   * upward, since the composer sits at the window's bottom.
   */
  variant?: "rail" | "composer";
}) {
  const [open, setOpen] = useState(false);
  const branches = useWorktree((state) =>
    state.branches?.slug === slug ? state.branches.list : undefined,
  );
  const loadBranches = useWorktree((state) => state.loadBranches);
  const switchBranch = useWorktree((state) => state.switchBranch);
  const switching = useWorktree((state) => state.switching);
  const switchError = useWorktree((state) => state.switchError);

  useEffect(() => {
    void loadBranches(slug);
    const onFocus = () => void loadBranches(slug);
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [loadBranches, slug]);

  if (!branches) return null;
  const label = switching ?? branches.current ?? "Detached";
  const remotes = new Set(branches.remote);

  const pick = (name: string) => {
    if (name === branches.current) {
      setOpen(false);
      return;
    }
    void switchBranch(slug, name).then((done) => {
      if (done) setOpen(false);
    });
  };

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) void loadBranches(slug);
      }}
    >
      <PopoverTrigger
        render={
          variant === "composer" ? (
            <button
              type="button"
              aria-label={`Switch branch — currently ${branches.current ?? "detached HEAD"}`}
              className="text-muted-foreground hover:text-foreground hover:bg-foreground/[0.06] aria-expanded:bg-foreground/[0.06] aria-expanded:text-foreground focus-visible:ring-ring/30 -mr-[3px] -ml-[5px] flex h-6 max-w-64 min-w-0 items-center gap-1.5 rounded-md pr-[3px] pl-[5px] text-[length:calc(13px*var(--lw-font-scale,1))] transition-colors outline-none focus-visible:ring-2"
            >
              <HugeiconsIcon
                icon={GitBranchIcon}
                className="size-3.5 shrink-0"
                strokeWidth={1.8}
                aria-hidden="true"
              />
              {/* No room for a name beside the model and access: the icon
                  alone, rather than a name cut to one letter. */}
              <span className="hidden min-w-0 truncate @[28rem]/foot:inline">
                {label}
              </span>
              <HugeiconsIcon
                icon={ArrowDown01Icon}
                className="hidden size-3.5 shrink-0 opacity-60 @[28rem]/foot:block"
                strokeWidth={1.8}
                aria-hidden="true"
              />
            </button>
          ) : (
            <Button
              variant="ghost"
              size="xs"
              aria-label={`Switch branch — currently ${branches.current ?? "detached HEAD"}`}
              // NOTE: `shrink` over the button's own `shrink-0`, so a long
              // branch name is truncated instead of pushing the row wider than
              // the rail and scrolling it sideways.
              // Ghost: plain text on the rail until pointed at, like the
              // rows under it, rather than a chip that sinks into it.
              className="max-w-[9.5rem] min-w-0 shrink gap-1 text-[length:calc(11px*var(--lw-font-scale,1))]"
            >
              <HugeiconsIcon
                icon={GitBranchIcon}
                strokeWidth={1.8}
                aria-hidden="true"
              />
              <span className="min-w-0 truncate">{label}</span>
              <HugeiconsIcon
                icon={ArrowDown01Icon}
                strokeWidth={1.8}
                className="opacity-60"
                aria-hidden="true"
              />
            </Button>
          )
        }
      />
      <PopoverContent
        variant="menu"
        align={variant === "composer" ? "start" : "end"}
        side={variant === "composer" ? "top" : undefined}
      >
        <BranchMenu
          placeholder="Switch branch…"
          current={branches.current}
          disabled={switching !== null}
          error={switchError}
          onPick={pick}
          // One list, locals first; a remote one named without its remote,
          // which is its tag.
          branches={[...branches.local, ...branches.remote].map((name) => {
            const remote = remotes.has(name)
              ? name.slice(0, name.indexOf("/"))
              : null;
            return {
              name,
              label: remote ? name.slice(remote.length + 1) : name,
              tag: remote,
            };
          })}
        />
      </PopoverContent>
    </Popover>
  );
}

/** One row of a {@link BranchMenu}. */
export interface BranchMenuItem {
  /** What a pick reports, and what the search matches. */
  name: string;
  /** What the row shows, when it differs from `name`. */
  label?: string;
  /** A quiet tag at the row's end: a remote's name, or "default". */
  tag?: string | null;
}

/**
 * A searchable list of branches, the current one ticked: the inside of every
 * branch picker in the app (the rail's switcher, a pull request's base), so
 * they read as one control.
 */
export function BranchMenu({
  branches,
  current,
  placeholder,
  disabled = false,
  error,
  loading = false,
  onPick,
}: {
  branches: BranchMenuItem[];
  current: string | null;
  placeholder: string;
  disabled?: boolean;
  error?: string | null;
  /** True while the list is still being read. */
  loading?: boolean;
  onPick: (name: string) => void;
}) {
  return (
    <Command>
      <CommandInput placeholder={placeholder} />
      <CommandList className="max-h-80">
        <CommandEmpty>
          {loading ? "Reading the branches…" : "No branch matches."}
        </CommandEmpty>
        <CommandGroup>
          {branches.map((branch) => {
            const isCurrent = branch.name === current;
            return (
              <CommandItem
                key={branch.name}
                value={branch.name}
                disabled={disabled}
                onSelect={() => onPick(branch.name)}
                className="gap-2.5"
              >
                <HugeiconsIcon
                  icon={isCurrent ? Tick02Icon : GitBranchIcon}
                  className={cn(
                    "size-3.5",
                    !isCurrent && "text-muted-foreground",
                  )}
                  strokeWidth={isCurrent ? 2 : 1.8}
                  aria-hidden="true"
                />
                <span
                  className={cn(
                    // Branch names in mono, as git prints them.
                    "min-w-0 flex-1 truncate font-mono text-[length:calc(12px*var(--lw-font-scale,1))]",
                    isCurrent && "font-medium",
                  )}
                  title={branch.name}
                >
                  {branch.label ?? branch.name}
                </span>
                {branch.tag && (
                  <span className="bg-foreground/[0.06] text-muted-foreground shrink-0 rounded px-1.5 py-px text-[length:calc(11px*var(--lw-font-scale,1))]">
                    {branch.tag}
                  </span>
                )}
              </CommandItem>
            );
          })}
        </CommandGroup>
      </CommandList>
      {error && (
        <p
          role="alert"
          className="text-destructive max-w-80 px-3 py-2 text-xs/relaxed break-words whitespace-pre-wrap"
        >
          {error}
        </p>
      )}
    </Command>
  );
}
