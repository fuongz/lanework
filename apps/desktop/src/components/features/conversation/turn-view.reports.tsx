import { ArrowRight01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useContext } from "react";
import { MessengerContext } from "#/components/features/conversation/turn-view.context";
import { FileOpenerProvider } from "#/components/shared/conversation/file-opener";
import { toneOf } from "#/components/shared/conversation/turn-view.peer.utils";
import { ScrollArea } from "#/components/ui/scroll-area";
import { useProjectKey } from "#/hooks/use-project-key";
import { clock } from "#/lib/conversation-format";
import { cn } from "#/lib/utils";
import { useSidePane } from "#/stores/side-pane";
import type {
  PeerReport,
  PeerTurn,
  Turn,
} from "../../../../shared/conversation";
import { PeerAvatar, PeerTurnView, useConductorOf } from "./turn-view.peer";

/** A peer turn main marked as a conductor's report (FE-244). */
export type ReportTurn = PeerTurn & { report: PeerReport };

/** Whether `turn` folds: main set its `report`; the text is never read. */
export function isReport(turn: Turn): turn is ReportTurn {
  return turn.role === "peer" && turn.report !== undefined;
}

/** What the chat draws in a turn's place: itself, or a fold of reports. */
export type TurnRow =
  | { kind: "turn"; turn: Turn; index: number }
  | { kind: "reports"; turns: ReportTurn[]; index: number };

/**
 * The turns as rows: each run of consecutive reports becomes one row.
 *
 * Any other turn ends the run: a user turn, an Assistant reply (a question
 * it asked among them), so a fold never sits between a question and its
 * answer. `index` is the place of the row's first turn in `turns`.
 */
export function foldReports(turns: readonly Turn[]): TurnRow[] {
  const rows: TurnRow[] = [];
  turns.forEach((turn, index) => {
    const previous = rows[rows.length - 1];
    if (!isReport(turn)) {
      rows.push({ kind: "turn", turn, index });
      return;
    }
    if (previous?.kind === "reports") previous.turns.push(turn);
    else rows.push({ kind: "reports", turns: [turn], index });
  });
  return rows;
}

/** A conductor's reports in a row, oldest first. */
interface Conductor {
  name: string;
  turns: ReportTurn[];
}

function byConductor(turns: ReportTurn[]): Conductor[] {
  const groups: Conductor[] = [];
  for (const turn of turns) {
    const name = turn.report.conductor;
    const group = groups.find((entry) => entry.name === name);
    if (group) group.turns.push(turn);
    else groups.push({ name, turns: [turn] });
  }
  return groups;
}

/**
 * One conductor's reports as a single folded line: its mark, name and the
 * latest summary, the time and a chevron, all on the line's middle. A click
 * shows them in the side panel ({@link ReportsView}), the chat still on screen.
 */
function ConductorLine({ group, slug }: { group: Conductor; slug: string }) {
  const openReports = useSidePane((state) => state.openReports);
  const first = group.turns[0];
  const lead = useConductorOf(slug, first?.sender?.conversation ?? null);
  if (!first) return null;
  const last = group.turns[group.turns.length - 1] ?? first;
  const tone = toneOf(lead?.id ?? group.name);
  const many = group.turns.length > 1;
  const time = clock(last.at);
  return (
    <button
      type="button"
      onClick={() => openReports(slug, group.name, group.turns)}
      className="group/peer-line focus-visible:ring-accent-brand flex w-full min-w-0 cursor-pointer items-center gap-2 text-left text-[length:calc(13px*var(--lw-font-scale,1))] leading-5 outline-none focus-visible:rounded-sm focus-visible:ring-2"
    >
      <PeerAvatar
        lead={lead}
        name={group.name}
        toneKey={group.name}
        size="sm"
      />
      <span className="min-w-0 flex-1 truncate">
        <span className={cn("mr-2 font-medium", tone.name)}>
          {many ? `${group.name}, ${group.turns.length} reports` : group.name}
        </span>
        <span className="text-muted-foreground decoration-foreground/30 underline-offset-2 group-hover/peer-line:text-foreground group-hover/peer-line:underline group-focus-visible/peer-line:text-foreground group-focus-visible/peer-line:underline">
          {last.report.summary}
        </span>
      </span>
      {!many && last.report.card && (
        <span className="bg-foreground/[0.06] text-muted-foreground shrink-0 rounded-md px-1.5 text-[length:calc(11px*var(--lw-font-scale,1))]">
          {last.report.card}
        </span>
      )}
      {time && (
        <span className="text-muted-foreground/80 group-hover/peer-line:text-foreground group-focus-visible/peer-line:text-foreground shrink-0 text-xs tabular-nums">
          {time}
        </span>
      )}
      <HugeiconsIcon
        icon={ArrowRight01Icon}
        className="text-muted-foreground/80 group-hover/peer-line:text-foreground group-focus-visible/peer-line:text-foreground size-4 shrink-0"
        strokeWidth={1.8}
        aria-hidden="true"
      />
    </button>
  );
}

/** A conductor's reports in the side panel, as the bubbles a peer's are. */
export function ReportsView({
  slug,
  turns,
}: {
  slug: string;
  turns: PeerTurn[];
}) {
  const project = useProjectKey(slug);
  return (
    // Its file badges open as the chat's do, from the sender's own folder.
    <FileOpenerProvider
      slug={slug}
      project={project}
      conversation={turns[0]?.sender?.conversation ?? ""}
    >
      <ScrollArea className="min-h-0 flex-1">
        <div className="flex min-w-0 flex-col gap-4 p-4">
          {turns.map((turn) => (
            <PeerTurnView key={turn.id} turn={turn} slug={slug} />
          ))}
        </div>
      </ScrollArea>
    </FileOpenerProvider>
  );
}

/**
 * Conductor reports that arrived back to back (FE-244/D6), folded: one line
 * per conductor, each opening its full messages in the side panel. The block
 * keeps the place of its first report, so a later report joins it without
 * moving it. In the Assistant's messenger the line is as wide as a bubble
 * and starts where one does, after the mark's column.
 */
export function ReportBlock({
  turns,
  slug,
}: {
  turns: ReportTurn[];
  slug: string;
}) {
  const messenger = useContext(MessengerContext) !== null;
  const first = turns[0];
  if (!first) return null;
  const groups = byConductor(turns);
  const lines = (
    <ul
      className={cn(
        "flex min-w-0 flex-col gap-1.5",
        messenger && "w-full max-w-[78%]",
      )}
    >
      {groups.map((group) => (
        <li key={group.name} className="min-w-0">
          <ConductorLine group={group} slug={slug} />
        </li>
      ))}
    </ul>
  );
  return (
    <section
      data-turn={first.id}
      aria-label={
        turns.length === 1
          ? "Report from a conductor"
          : `${turns.length} reports from conductors`
      }
      className={messenger ? "flex min-w-0 items-start gap-2" : undefined}
    >
      {messenger && <span aria-hidden="true" className="size-7 shrink-0" />}
      {lines}
    </section>
  );
}
