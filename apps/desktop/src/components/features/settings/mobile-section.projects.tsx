import { useEffect } from "react";
import type { Project } from "#/../shared/projects";
import { Checkbox } from "#/components/ui/checkbox";
import { useBoard } from "#/stores/board";

/** The key the gateway stores a project under: its cloud id, else its slug. */
export const projectKey = (project: Project) => project.id ?? project.slug;

/**
 * The app's projects as a column of checkboxes, for choosing which ones a
 * phone may see. Used by the pairing dialog and by a device's row.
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
  // Settings sits outside the app shell, so the list may not be read yet.
  useEffect(() => {
    if (!loaded) void hydrate();
  }, [loaded, hydrate]);
  if (!loaded) return null;
  if (projects.length === 0)
    return (
      <p className="text-muted-foreground text-xs">
        This Mac has no projects to share yet.
      </p>
    );
  return (
    <div className={`flex shrink-0 flex-col `}>
      {projects.map((project) => {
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
                  on ? [...value, key] : value.filter((item) => item !== key),
                )
              }
            />
            <span className="min-w-0 truncate">{project.name}</span>
          </label>
        );
      })}
    </div>
  );
}
