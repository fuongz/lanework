import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Project } from "#/../shared/projects";
import { Button } from "#/components/ui/button";
import { Checkbox } from "#/components/ui/checkbox";
import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList,
} from "#/components/ui/command";
import { cn } from "#/lib/utils";
import { useBoard } from "#/stores/board";

/** The key the gateway stores a project under: its cloud id, else its slug. */
export const projectKey = (project: Project) => project.id ?? project.slug;

/**
 * The app's projects as a searchable multi-select, for choosing which ones a
 * phone may see. Used by the pairing dialog and by a device's popover.
 *
 * A `Command` (cmdk) as the time zone picker is, filtered here rather than by
 * cmdk: the search matches a project's name in any case. Each row is a
 * checkbox, and Select all / Clear in the search row act on the rows in view.
 * A project the search hides keeps its tick.
 *
 * The list scrolls on its own, so a parent that caps its height (a dialog, a
 * popover) keeps the search row in view and only the rows move.
 */
export function ProjectChecklist({
  value,
  onChange,
  disabled,
  className,
  autoFocus,
}: {
  value: string[];
  onChange: (next: string[]) => void;
  disabled?: boolean;
  /** The frame around it: a border in a dialog, none in a popover. */
  className?: string;
  /** Puts the caret in the search box on mount: a popover, not the pairing dialog. */
  autoFocus?: boolean;
}) {
  const projects = useBoard((state) => state.projects);
  const loaded = useBoard((state) => state.listLoaded);
  const hydrate = useBoard((state) => state.hydrate);
  const [filter, setFilter] = useState("");
  // FE-248/D3: the rows' height as first drawn (already capped by the
  // dialog or popover around it), kept while filtering, so a shorter list
  // does not shrink the dialog and move its buttons under the pointer.
  const rows = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState<number | null>(null);
  useLayoutEffect(() => {
    if (height === null && loaded && rows.current)
      setHeight(rows.current.offsetHeight);
  }, [height, loaded]);
  // NOTE: Read again each time the picker opens, not only when nothing was
  // read yet. Nothing tells the renderer that a project was added (by the
  // API, the MCP server or another window), so a list read once at launch
  // would hide it until a reload. One read per open; `hydrate` shares a read
  // already in flight.
  useEffect(() => {
    void hydrate();
  }, [hydrate]);
  if (!loaded) return null;
  if (projects.length === 0)
    return (
      <p className="text-muted-foreground text-xs">
        This Mac has no projects to share yet.
      </p>
    );
  const query = filter.trim().toLowerCase();
  const shown = query
    ? projects.filter((project) => project.name.toLowerCase().includes(query))
    : projects;
  const shownKeys = shown.map(projectKey);
  const allShownOn =
    shownKeys.length > 0 && shownKeys.every((key) => value.includes(key));
  // Applies to the rows in view only, so a search narrows what it touches.
  const toggleShown = () =>
    onChange(
      allShownOn
        ? value.filter((key) => !shownKeys.includes(key))
        : [...value, ...shownKeys.filter((key) => !value.includes(key))],
    );
  const toggle = (key: string) =>
    onChange(
      value.includes(key)
        ? value.filter((item) => item !== key)
        : [...value, key],
    );
  return (
    <Command shouldFilter={false} className={cn("min-h-0 flex-1", className)}>
      <CommandInput
        value={filter}
        onValueChange={setFilter}
        autoFocus={autoFocus}
        placeholder="Search projects…"
        aria-label="Search projects"
        trailing={
          <Button
            variant="ghost"
            size="sm"
            disabled={disabled || shownKeys.length === 0}
            onClick={toggleShown}
          >
            {allShownOn ? "Clear" : "Select all"}
          </Button>
        }
      />
      <div
        ref={rows}
        className="flex min-h-0 flex-col"
        style={height === null ? undefined : { height }}
      >
        <CommandList className="min-h-0 flex-1">
          <CommandEmpty>No project found.</CommandEmpty>
          {shown.map((project) => {
            const key = projectKey(project);
            return (
              <CommandItem
                key={key}
                value={key}
                disabled={disabled}
                onSelect={() => toggle(key)}
              >
                {/* Drawn only: the row takes the click and the keyboard. */}
                <Checkbox
                  checked={value.includes(key)}
                  tabIndex={-1}
                  className="bg-background pointer-events-none"
                />
                <span className="min-w-0 truncate">{project.name}</span>
              </CommandItem>
            );
          })}
        </CommandList>
      </div>
    </Command>
  );
}
