import {
  Archive01Icon,
  ArrowRight01Icon,
  ArrowUpRight01Icon,
  Delete02Icon,
  UserIcon,
} from "@hugeicons/core-free-icons";
import { type RefObject, useEffect, useRef, useState } from "react";
import type { BoardCard } from "#/../shared/projects";
import {
  pickAgentChoice,
  useAgentChoices,
  useAssignAgent,
} from "#/components/shared/board/assign-agent";
import { StatusIcon } from "#/components/shared/board/glyphs";
import { DeleteIssueDialog } from "#/components/shared/board/issue-menu";
import { useLaneStatus } from "#/components/shared/board/lane-status";
import { TerminalKindIcon } from "#/components/shared/terminal/terminal-kind-icon";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "#/components/ui/empty";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "#/components/ui/tooltip";
import { useBoard } from "#/stores/board";
import {
  BAR_SURFACE,
  type Command,
  EnterPill,
  PaletteBar,
  PaletteInput,
  PaletteList,
} from "./command-palette.parts";

/** The levels of a card's actions: the list, then what a row of it opens. */
export type ActionsKind = "actions" | "status" | "agents";

/** One level, with the query and highlight it keeps while another is on top. */
export interface ActionsLevel {
  kind: ActionsKind;
  query: string;
  at: number;
}

const PLACEHOLDER: Record<ActionsKind, string> = {
  actions: "Search actions…",
  status: "Search statuses…",
  agents: "Search agents…",
};

/** One unnamed group: an action list has no headings. */
const NO_GROUPS = [""] as const;

/**
 * A card's actions, pushed over the palette in place of its results (after
 * Raycast's pushed view): what the right-click menu of a card offers.
 *
 * - The writes are the right-click menu's: status through the store's `move`
 *   (so a send-back still asks why), assign through `useAssignAgent`, and
 *   Delete through the one {@link DeleteIssueDialog} confirmation.
 * - Archive is the same status path, into the board's `archive`-role lane (the
 *   `dropped` lane). A board with none has no Archive.
 * - This component is keyed by the card, not by the level, so a dialog one of
 *   its rows raised outlives the level it was raised from.
 * - Set status and Assign agent push one more level, drawn by the same list.
 */
export function CardActionsView({
  card,
  top,
  depth,
  onLevel,
  onPush,
  onBack,
  onClose,
  onGone,
  onOpen,
  inputRef,
}: {
  /** The card as the board has it now: a status move shows at once. */
  card: BoardCard;
  /** The level on screen. */
  top: ActionsLevel;
  /** How many levels are pushed: 1 is the card's actions. */
  depth: number;
  onLevel: (patch: Partial<Pick<ActionsLevel, "query" | "at">>) => void;
  onPush: (kind: ActionsKind) => void;
  onBack: () => void;
  onClose: () => void;
  /** The card was deleted from here, and the service said so. */
  onGone: () => void;
  /** Open the card: what Enter does on its row. */
  onOpen: () => void;
  inputRef: RefObject<HTMLInputElement | null>;
}) {
  const stale = useBoard((state) => state.view?.stale ?? false);
  const busy = useBoard((state) => state.busy);
  const status = useLaneStatus(card);
  const assign = useAssignAgent(card);
  const choices = useAgentChoices(assign.agents);
  const [confirming, setConfirming] = useState(false);
  // A delete confirmed here is the store's write on this card: busy while it
  // runs, then free. It counts as done when that ends without an error, which
  // a cancelled dialog (no write) and a refused delete (an error) never do.
  const asked = useRef(false);
  const writing = useRef(false);
  if (confirming) asked.current = true;
  // biome-ignore lint/correctness/useExhaustiveDependencies: only the write starting or ending matters
  useEffect(() => {
    if (busy === card.id && asked.current) writing.current = true;
    else if (busy !== card.id && writing.current) {
      writing.current = false;
      asked.current = false;
      if (!useBoard.getState().error) onGone();
    }
  }, [busy]);
  const archive = status.lanes.find((column) => column.role === "archive");
  const name = card.taskId ?? card.title;

  // The machine's agents are asked for when the level that lists them opens.
  const pushAgents = () => {
    assign.load();
    onPush("agents");
  };

  const all: Command[] =
    top.kind === "actions"
      ? [
          {
            id: "act:open",
            label: "Open",
            group: "",
            icon: ArrowUpRight01Icon,
            run: onOpen,
          },
          {
            id: "act:status",
            label: "Set status",
            group: "",
            icon: ArrowRight01Icon,
            hint: status.current?.name,
            disabled: status.disabled,
            run: () => onPush("status"),
          },
          ...(archive && archive.key !== card.columnKey
            ? [
                {
                  id: "act:archive",
                  label: "Archive",
                  group: "",
                  icon: Archive01Icon,
                  disabled: status.disabled,
                  run: () => {
                    status.move(archive.key);
                    onClose();
                  },
                } satisfies Command,
              ]
            : []),
          ...(assign.closed
            ? []
            : [
                assign.openExisting
                  ? ({
                      id: "act:session",
                      label: "Open session",
                      group: "",
                      icon: UserIcon,
                      run: () => assign.openExisting?.(),
                    } satisfies Command)
                  : ({
                      id: "act:assign",
                      label: "Assign agent",
                      group: "",
                      icon: UserIcon,
                      disabled: assign.disabled,
                      run: pushAgents,
                    } satisfies Command),
              ]),
          {
            id: "act:delete",
            label: "Delete…",
            group: "",
            icon: Delete02Icon,
            destructive: true,
            // Off while the board is a saved copy, as in the right-click menu:
            // a delete that appeared to work offline would be a card gone from
            // this screen and still on everybody else's.
            disabled: stale || busy === card.id,
            run: () => setConfirming(true),
          },
        ]
      : top.kind === "status"
        ? status.lanes.map((column) => ({
            id: `status:${column.key}`,
            label: column.name,
            group: "",
            lane: column.key,
            hint: column.key === card.columnKey ? "Current" : undefined,
            run: () => {
              status.move(column.key);
              onClose();
            },
          }))
        : choices.map((choice) => ({
            id: `agent:${choice.key}`,
            label: choice.name,
            group: "",
            mark: (
              <TerminalKindIcon
                kind={choice.agent}
                className="size-4 shrink-0"
              />
            ),
            disabled: assign.disabled,
            run: () => void pickAgentChoice(choice, assign.assign),
          }));

  const needle = top.query.trim().toLowerCase();
  const rows = needle
    ? all.filter((row) => row.label.toLowerCase().includes(needle))
    : all;
  const cursor = Math.min(top.at, Math.max(0, rows.length - 1));
  const active = rows[cursor];
  const run = (row: Command | undefined) => {
    if (row && !row.disabled) row.run();
  };
  const noAgents = top.kind === "agents" && !needle;

  return (
    <>
      <PaletteInput
        inputRef={inputRef}
        onBack={onBack}
        aria-label={PLACEHOLDER[top.kind]}
        aria-controls="command-palette-list"
        aria-activedescendant={active?.id}
        placeholder={PLACEHOLDER[top.kind]}
        value={top.query}
        onChange={(event) => onLevel({ query: event.target.value, at: 0 })}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown") {
            event.preventDefault();
            onLevel({ at: Math.min(cursor + 1, rows.length - 1) });
          } else if (event.key === "ArrowUp") {
            event.preventDefault();
            onLevel({ at: Math.max(cursor - 1, 0) });
          } else if (event.key === "Enter") {
            event.preventDefault();
            run(active);
          } else if (
            event.key === "ArrowLeft" &&
            !event.shiftKey &&
            !event.altKey &&
            !event.metaKey &&
            !event.ctrlKey &&
            !event.nativeEvent.isComposing &&
            // At the start of the query with nothing selected, which an empty
            // query always is: anywhere else ← is the caret's.
            event.currentTarget.selectionStart === 0 &&
            event.currentTarget.selectionEnd === 0
          ) {
            event.preventDefault();
            onBack();
          }
        }}
      />
      <div className="relative min-w-0">
        <PaletteList
          // A pushed level puts its highlight in place at once.
          key={`${top.kind}:${depth}`}
          rows={rows}
          groups={NO_GROUPS}
          cursor={cursor}
          label={PLACEHOLDER[top.kind]}
          onHover={(at) => onLevel({ at })}
          onPick={run}
          empty={
            <Empty className="py-6">
              <EmptyHeader>
                <EmptyTitle>
                  {noAgents ? "No coding agent" : "No matching action"}
                </EmptyTitle>
                <EmptyDescription>
                  {noAgents
                    ? "There is no coding agent on this machine."
                    : `Nothing matches “${top.query.trim()}”.`}
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          }
        />
        <PaletteBar
          left={
            <Tooltip>
              <TooltipTrigger
                render={
                  <div
                    className={`${BAR_SURFACE} pointer-events-auto flex h-9 max-w-[55%] min-w-0 items-center gap-2 rounded-full px-3 text-[length:calc(13px*var(--lw-font-scale,1))]`}
                  />
                }
              >
                <span className="flex shrink-0 items-center">
                  <StatusIcon column={status.current} />
                </span>
                {card.taskId && (
                  <span className="text-muted-foreground shrink-0 font-mono text-[length:calc(11.5px*var(--lw-font-scale,1))]">
                    {card.taskId}
                  </span>
                )}
                <span className="text-muted-foreground min-w-0 truncate">
                  {card.title}
                </span>
              </TooltipTrigger>
              <TooltipContent side="top">{name}</TooltipContent>
            </Tooltip>
          }
          right={
            active && (
              <EnterPill label={active.label} onClick={() => run(active)} />
            )
          }
        />
      </div>
      <DeleteIssueDialog
        card={card}
        open={confirming}
        onOpenChange={setConfirming}
      />
      {assign.dialog}
    </>
  );
}
