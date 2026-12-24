import { Copy01Icon, Tick02Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import type { SavedWork } from "#/../shared/orchestration";
import { Button } from "#/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "#/components/ui/tooltip";
import { useCopy } from "#/hooks/use-copy";

/** The most file names the row lists. */
const SHOWN_MAX = 8;

/**
 * The detail row of a task whose work was not all merged (BE-60): which
 * files, and where they are kept. Removing them is the run's clean up.
 */
export function SavedWorkRow({ saved }: { saved: SavedWork }) {
  const [copied, copy] = useCopy();
  const shown = saved.files.slice(0, SHOWN_MAX);
  const more = saved.total - shown.length;
  const places: { label: string; value: string }[] = [];
  if (saved.ref) places.push({ label: "Copy the ref name", value: saved.ref });
  if (saved.folder)
    places.push({ label: "Copy the folder path", value: saved.folder });
  return (
    <div className="flex min-w-0 flex-col gap-1 text-[length:calc(11px*var(--lw-font-scale,1))]">
      <span className="text-muted-foreground">
        {saved.removedAt
          ? "Its unmerged work was kept, then removed in the clean up"
          : "Not merged into your checkout, kept here:"}
      </span>
      {!saved.removedAt &&
        places.map((place) => (
          <div key={place.value} className="flex min-w-0 items-center gap-1">
            <span className="min-w-0 truncate font-mono select-text">
              {place.value}
            </span>
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    aria-label={`Copy ${place.value}`}
                    onClick={() => copy(place.value, place.value)}
                  >
                    <HugeiconsIcon
                      icon={copied === place.value ? Tick02Icon : Copy01Icon}
                      strokeWidth={2}
                      aria-hidden="true"
                    />
                  </Button>
                }
              />
              <TooltipContent>
                {copied === place.value ? "Copied" : place.label}
              </TooltipContent>
            </Tooltip>
          </div>
        ))}
      {shown.length > 0 && (
        <ul className="text-muted-foreground flex min-w-0 flex-col gap-0.5 font-mono">
          {shown.map((file) => (
            <li key={file} className="break-all select-text">
              {file}
            </li>
          ))}
          {more > 0 && <li className="font-sans">{`and ${more} more`}</li>}
        </ul>
      )}
    </div>
  );
}
