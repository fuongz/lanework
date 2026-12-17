import { Search01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Project } from "#/../shared/projects";
import { Button } from "#/components/ui/button";
import { Checkbox } from "#/components/ui/checkbox";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "#/components/ui/input-group";
import { ScrollArea } from "#/components/ui/scroll-area";
import { useBoard } from "#/stores/board";

/** The key the gateway stores a project under: its cloud id, else its slug. */
export const projectKey = (project: Project) => project.id ?? project.slug;

/** Below this many projects the list is short enough to scan, so no filter row. */
const FILTER_FROM = 8;

/**
 * The app's projects as a column of checkboxes, for choosing which ones a
 * phone may see. Used by the pairing dialog and by a device's row.
 *
 * It scrolls on its own, so a parent that caps its height (a dialog, a
 * popover) keeps the filter row in view and only the rows move.
 */
export function ProjectChecklist({
  value,
  onChange,
  disabled,
}: {
  value: string[];
  onChange: (next: string[]) => void;
  disabled?: boolean;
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
  // Applies to the rows in view only, so a filter narrows what it touches.
  const toggleShown = () =>
    onChange(
      allShownOn
        ? value.filter((key) => !shownKeys.includes(key))
        : [...value, ...shownKeys.filter((key) => !value.includes(key))],
    );
  return (
    <div className="flex min-h-0 flex-col gap-1.5">
      {projects.length >= FILTER_FROM && (
        <div className="flex shrink-0 items-center gap-1.5">
          <InputGroup className="flex-1">
            <InputGroupAddon>
              <HugeiconsIcon
                icon={Search01Icon}
                className="size-3.5"
                strokeWidth={1.8}
                aria-hidden="true"
              />
            </InputGroupAddon>
            <InputGroupInput
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
              placeholder="Filter"
              aria-label="Filter projects"
              className="text-xs"
            />
          </InputGroup>
          <Button
            variant="ghost"
            size="default"
            disabled={disabled || shownKeys.length === 0}
            onClick={toggleShown}
          >
            {allShownOn ? "Clear" : "Select all"}
          </Button>
        </div>
      )}
      <div
        ref={rows}
        className="flex min-h-0 flex-col"
        style={height === null ? undefined : { height }}
      >
        {shown.length === 0 ? (
          <p className="text-muted-foreground px-1.5 py-1.5 text-xs">
            No project matches.
          </p>
        ) : (
          <ScrollArea
            className="flex flex-col"
            viewportClassName="h-auto min-h-0 flex-1"
          >
            <div className="flex shrink-0 flex-col">
              {shown.map((project) => {
                const key = projectKey(project);
                const checked = value.includes(key);
                return (
                  <label
                    key={key}
                    htmlFor={`mobile-project-${key}`}
                    className="hover:bg-muted/50 flex cursor-pointer items-center gap-2.5 rounded-md px-1.5 py-1.5 text-[13px]"
                  >
                    <Checkbox
                      id={`mobile-project-${key}`}
                      checked={checked}
                      disabled={disabled}
                      onCheckedChange={(on) =>
                        onChange(
                          on
                            ? [...value, key]
                            : value.filter((item) => item !== key),
                        )
                      }
                    />
                    <span className="min-w-0 truncate">{project.name}</span>
                  </label>
                );
              })}
            </div>
          </ScrollArea>
        )}
      </div>
    </div>
  );
}
