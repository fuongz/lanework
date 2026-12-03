// Putting a label on a card: pick one the board already names, or type a new
// one.
//
// Both, in one menu. The board's vocabulary is a palette rather than a
// whitelist (the service accepts any tag), so a picker that only offered the
// named labels would make every free tag unreachable from this screen, and a
// plain text field would throw away the colours the board does define. The
// list is what a person reaches for; the field keeps the surface honest about
// what the board stores.
import { Add01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useState } from "react";
import { type BoardLabel, normalizeTag } from "#/../shared/projects";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from "#/components/ui/command";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "#/components/ui/popover";
import { cn } from "#/lib/utils";

const TONE_DOT: Record<string, string> = {
  neutral: "bg-tone-neutral",
  violet: "bg-tone-violet",
  amber: "bg-tone-amber",
  blue: "bg-tone-blue",
  sky: "bg-tone-sky",
  emerald: "bg-tone-emerald",
  teal: "bg-tone-teal",
  rose: "bg-tone-rose",
  red: "bg-tone-rose",
};

/**
 * "Add label": the branch switcher's menu shape (a search field, then the
 * list), so every pick-from-a-list in the app reads the same.
 *
 * - Typing filters the labels; a name nobody has yet is offered as
 *   "Create …" at the end. Enter on it adds it.
 * - Several labels are one task: the menu stays open after each pick, and the
 *   ones on the card carry a tick.
 */
export function LabelPicker({
  tags,
  labels,
  disabled = false,
  onChange,
}: {
  tags: string[];
  labels: BoardLabel[];
  disabled?: boolean;
  onChange: (next: string[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const on = new Set(tags);

  const toggle = (tag: string) =>
    onChange(on.has(tag) ? tags.filter((t) => t !== tag) : [...tags, tag]);

  // NOTE: Splits on commas. A pasted "ui, electron" is how a list arrives, and
  // `normalizeTag` turns spaces into hyphens rather than stripping commas, so
  // the whole string would otherwise become the single tag `ui,-electron`.
  const fresh = [
    ...new Set(
      query
        .split(",")
        .map((part) => normalizeTag(part))
        .filter((tag): tag is string => !!tag),
    ),
  ].filter((tag) => !tags.includes(tag) && !labels.some((l) => l.key === tag));
  const create = () => {
    if (!fresh.length) return;
    onChange([...tags, ...fresh]);
    setQuery("");
  };

  // Tags the card wears that the board has not named, shown so they can be
  // taken off from the same menu they would be added in.
  const unnamed = tags.filter((tag) => !labels.some((l) => l.key === tag));
  const all = [...labels.map((l) => l.key), ...unnamed];

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setQuery("");
      }}
    >
      <PopoverTrigger
        disabled={disabled}
        className="text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground focus-visible:ring-accent-brand inline-flex h-[22px] items-center gap-1 rounded-md px-1.5 text-xs transition-colors focus-visible:ring-2 disabled:opacity-50"
      >
        <HugeiconsIcon icon={Add01Icon} className="size-3.5" strokeWidth={2} />
        Add label
      </PopoverTrigger>
      <PopoverContent variant="menu" align="start" sideOffset={6}>
        <Command className="w-60">
          <CommandInput
            value={query}
            onValueChange={setQuery}
            placeholder="Search or create a label…"
            aria-label="Search or create a label"
          />
          <CommandList className="max-h-72">
            <CommandEmpty>
              {all.length ? "No label matches." : "No labels yet."}
            </CommandEmpty>
            {all.length > 0 && (
              <CommandGroup>
                {all.map((tag) => {
                  const label = labels.find((l) => l.key === tag);
                  const name = label?.name ?? tag;
                  return (
                    <CommandItem
                      key={tag}
                      value={`${tag} ${name}`}
                      data-checked={on.has(tag)}
                      onSelect={() => toggle(tag)}
                      className="gap-2.5"
                    >
                      <span
                        aria-hidden="true"
                        className={cn(
                          "size-2 shrink-0 rounded-full",
                          TONE_DOT[label?.tone ?? "neutral"] ??
                            TONE_DOT.neutral,
                        )}
                      />
                      <span className="min-w-0 flex-1 truncate" title={name}>
                        {name}
                      </span>
                    </CommandItem>
                  );
                })}
              </CommandGroup>
            )}
            {fresh.length > 0 && (
              <>
                {all.length > 0 && <CommandSeparator />}
                <CommandGroup forceMount>
                  <CommandItem
                    // Always listed while typing: cmdk would filter it out
                    // against its own query otherwise.
                    forceMount
                    value={`create ${query}`}
                    onSelect={create}
                    className="gap-2.5"
                  >
                    <HugeiconsIcon
                      icon={Add01Icon}
                      className="text-muted-foreground size-3.5"
                      strokeWidth={2}
                      aria-hidden="true"
                    />
                    <span className="min-w-0 flex-1 truncate">
                      Create{" "}
                      <span className="font-medium">{fresh.join(", ")}</span>
                    </span>
                  </CommandItem>
                </CommandGroup>
              </>
            )}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
