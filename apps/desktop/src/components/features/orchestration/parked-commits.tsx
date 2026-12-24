import {
  Copy01Icon,
  Delete02Icon,
  GitCommitIcon,
  Tick02Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useState } from "react";
import type {
  OrchestrationTask,
  RogueCommitList,
} from "#/../shared/orchestration";
import { ListSkeleton } from "#/components/shared/loading/skeletons";
import { Button } from "#/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "#/components/ui/popover";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "#/components/ui/tooltip";
import { useCopy } from "#/hooks/use-copy";
import { ipcMessage } from "#/lib/ipc-error";

/** The most commits the popover lists; main cuts there too. */
const SHOWN_MAX = 20;

const plural = (count: number, word: string) =>
  `${count} ${word}${count === 1 ? "" : "s"}`;

/**
 * What the "Committed" badge says on hover (FE-233): the worker made commits
 * against the rules, they were undone, and its changes stay for the merge.
 */
export function committedTip(
  mark: NonNullable<OrchestrationTask["committedAgainstRules"]>,
): string {
  const many = mark.commits !== 1;
  const base = `Its worker made ${plural(mark.commits, "commit")} against the rules. ${many ? "They were" : "It was"} undone; the changes stay in its files for the merge.`;
  return mark.discardedAt
    ? `${base} ${many ? "The parked commits were" : "The parked commit was"} discarded.`
    : base;
}

/**
 * The detail row of a task whose worker committed (FE-233): how many, then
 * the list of them, then Discard. No cherry-pick: their changes are already
 * in its files.
 */
export function ParkedCommits({
  task,
  project,
  runId,
  busy,
  onDiscard,
}: {
  task: OrchestrationTask;
  project: string;
  runId: string;
  busy: boolean;
  /** Ask to discard; null when this window may not change the run. */
  onDiscard: (() => void) | null;
}) {
  const mark = task.committedAgainstRules;
  if (!mark) return null;
  const discarded = Boolean(mark.discardedAt);
  return (
    <div className="flex flex-wrap items-center gap-1.5 text-[length:calc(11px*var(--lw-font-scale,1))]">
      <span className="text-muted-foreground">
        {discarded
          ? `${plural(mark.commits, "commit")} against the rules, discarded`
          : `${plural(mark.commits, "commit")} against the rules`}
      </span>
      {!discarded && (
        <CommitsPopover project={project} runId={runId} taskId={task.id} />
      )}
      {!discarded && onDiscard && (
        <Button
          size="sm"
          variant="outline"
          aria-label={`Discard the parked commits of ${task.title}`}
          disabled={busy}
          onClick={onDiscard}
          className="text-destructive hover:text-destructive"
        >
          <HugeiconsIcon
            icon={Delete02Icon}
            strokeWidth={2}
            data-icon="inline-start"
            aria-hidden="true"
          />
          Discard
        </Button>
      )}
    </div>
  );
}

/** "View commits": each parked commit, read when the popover opens. */
function CommitsPopover({
  project,
  runId,
  taskId,
}: {
  project: string;
  runId: string;
  taskId: string;
}) {
  const [list, setList] = useState<RogueCommitList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, copy] = useCopy();
  const surface = window.desktop?.orchestration;
  if (!surface) return null;
  const read = (open: boolean) => {
    if (!open) return;
    setList(null);
    setError(null);
    surface
      .rogueCommits(project, runId, taskId)
      .then(setList, (caught) =>
        setError(ipcMessage(caught, "Could not read the commits.")),
      );
  };
  return (
    <Popover onOpenChange={read}>
      <PopoverTrigger
        render={
          <Button size="sm" variant="outline">
            <HugeiconsIcon
              icon={GitCommitIcon}
              strokeWidth={2}
              data-icon="inline-start"
              aria-hidden="true"
            />
            View commits
          </Button>
        }
      />
      <PopoverContent
        variant="menu"
        align="start"
        className="max-h-[min(380px,var(--available-height))] w-96 max-w-[min(24rem,90vw)] min-w-0 flex-col"
      >
        {error ? (
          <p className="text-destructive p-3 text-[length:calc(12px*var(--lw-font-scale,1))]">
            {error}
          </p>
        ) : !list ? (
          <ListSkeleton label="Reading the commits" rows={3} lines={2} />
        ) : list.gone ? (
          <p className="text-muted-foreground p-3 text-[length:calc(12px*var(--lw-font-scale,1))]">
            The parked commits are gone: the run was cleaned up or they were
            discarded.
          </p>
        ) : (
          <>
            <ul className="divide-border/60 flex min-h-0 flex-col divide-y overflow-y-auto">
              {list.commits.map((commit) => (
                <li
                  key={commit.sha}
                  className="flex min-w-0 flex-col gap-0.5 px-3 py-2"
                >
                  <span className="line-clamp-2 break-words select-text">
                    {commit.subject || "(no message)"}
                  </span>
                  <span className="text-muted-foreground flex items-center gap-2 text-[length:calc(11px*var(--lw-font-scale,1))]">
                    <span className="font-mono select-text">{commit.sha}</span>
                    <span>{plural(commit.files, "file")}</span>
                  </span>
                </li>
              ))}
            </ul>
            <div className="border-border/60 flex flex-col gap-1 border-t px-3 py-2">
              {list.total > SHOWN_MAX && (
                <span className="text-muted-foreground text-[length:calc(11px*var(--lw-font-scale,1))]">
                  {`Showing ${SHOWN_MAX} of ${list.total} commits.`}
                </span>
              )}
              {list.refs.map((ref) => (
                <div key={ref} className="flex items-center gap-2">
                  <span className="text-muted-foreground min-w-0 flex-1 truncate font-mono text-[length:calc(11px*var(--lw-font-scale,1))] select-text">
                    {ref.slice(ref.lastIndexOf("/") + 1)}
                  </span>
                  <Tooltip>
                    <TooltipTrigger
                      render={
                        <Button
                          size="icon-sm"
                          variant="ghost"
                          aria-label={`Copy ${ref}`}
                          onClick={() => copy(ref, ref)}
                        >
                          <HugeiconsIcon
                            icon={copied === ref ? Tick02Icon : Copy01Icon}
                            strokeWidth={2}
                            aria-hidden="true"
                          />
                        </Button>
                      }
                    />
                    <TooltipContent>
                      {copied === ref ? "Copied" : "Copy the ref name"}
                    </TooltipContent>
                  </Tooltip>
                </div>
              ))}
            </div>
          </>
        )}
      </PopoverContent>
    </Popover>
  );
}
