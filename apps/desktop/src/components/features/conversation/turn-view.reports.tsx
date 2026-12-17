import { ArrowRight01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useState } from "react";
import type { TeamLead } from "#/../shared/orchestration";
import { toneOf } from "#/components/shared/conversation/turn-view.peer.utils";
import { clock } from "#/lib/conversation-format";
import { cn } from "#/lib/utils";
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

const ROW =
  "hover:bg-foreground/[0.04] focus-visible:ring-accent-brand flex min-h-8 w-full min-w-0 items-start gap-2 px-3 py-1.5 text-left text-[13px] leading-5 outline-none focus-visible:ring-2 focus-visible:ring-inset";

function Chevron({ open }: { open: boolean }) {
  return (
    <HugeiconsIcon
      icon={ArrowRight01Icon}
      className={cn(
        "text-muted-foreground/80 size-4 shrink-0 self-center transition-transform motion-reduce:transition-none",
        open && "rotate-90",
      )}
      strokeWidth={1.8}
      aria-hidden="true"
    />
  );
}

/** One report: its line, and its full message when opened. */
function ReportLine({
  turn,
  slug,
  lead,
  named,
}: {
  turn: ReportTurn;
  slug: string;
  lead: TeamLead | null;
  /** Show the conductor's mark and name: a line of its own, not under a header. */
  named: boolean;
}) {
  const [open, setOpen] = useState(false);
  const tone = toneOf(lead?.id ?? turn.report.conductor);
  const time = clock(turn.at);
  return (
    <li>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className={cn(ROW, !named && "pl-10")}
      >
        {named && (
          <span className="shrink-0">
            <PeerAvatar
              lead={lead}
              name={turn.report.conductor}
              toneKey={turn.report.conductor}
              size="sm"
            />
          </span>
        )}
        <span className="min-w-0 flex-1 truncate">
          {named && (
            <span className={cn("mr-2 font-medium", tone.name)}>
              {turn.report.conductor}
            </span>
          )}
          <span className="text-muted-foreground">{turn.report.summary}</span>
        </span>
        {turn.report.card && (
          <span className="bg-foreground/[0.06] text-muted-foreground shrink-0 rounded-md px-1.5 text-[11px]">
            {turn.report.card}
          </span>
        )}
        {time && (
          <span className="text-muted-foreground/80 shrink-0 text-xs tabular-nums">
            {time}
          </span>
        )}
        <Chevron open={open} />
      </button>
      {open && (
        <div className="px-3 pt-1 pb-3 pl-10">
          <PeerTurnView turn={turn} slug={slug} />
        </div>
      )}
    </li>
  );
}

/** One conductor's reports: a line, or a header over its lines. */
function ConductorLines({ group, slug }: { group: Conductor; slug: string }) {
  const [open, setOpen] = useState(false);
  const first = group.turns[0];
  const lead = useConductorOf(slug, first?.sender?.conversation ?? null);
  if (!first) return null;
  if (group.turns.length === 1)
    return <ReportLine turn={first} slug={slug} lead={lead} named />;
  const tone = toneOf(lead?.id ?? group.name);
  const last = group.turns[group.turns.length - 1] ?? first;
  return (
    <li>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className={ROW}
      >
        <span className="shrink-0">
          <PeerAvatar
            lead={lead}
            name={group.name}
            toneKey={group.name}
            size="sm"
          />
        </span>
        <span className="min-w-0 flex-1 truncate">
          <span className={cn("mr-2 font-medium", tone.name)}>
            {group.name}, {group.turns.length} reports
          </span>
          <span className="text-muted-foreground">{last.report.summary}</span>
        </span>
        <Chevron open={open} />
      </button>
      {open && (
        <ul className="flex flex-col">
          {group.turns.map((turn) => (
            <ReportLine
              key={turn.id}
              turn={turn}
              slug={slug}
              lead={lead}
              named={false}
            />
          ))}
        </ul>
      )}
    </li>
  );
}

/**
 * Conductor reports that arrived back to back (FE-244/D6), folded: one line
 * per conductor, each opening to the full message. The block keeps the
 * place of its first report, so a later report joins it without moving it.
 */
export function ReportBlock({
  turns,
  slug,
}: {
  turns: ReportTurn[];
  slug: string;
}) {
  const first = turns[0];
  if (!first) return null;
  const groups = byConductor(turns);
  return (
    <section
      data-turn={first.id}
      aria-label={
        turns.length === 1
          ? "Report from a conductor"
          : `${turns.length} reports from conductors`
      }
      className="border-border/60 bg-foreground/[0.02] overflow-hidden rounded-xl border"
    >
      <ul className="divide-border/60 flex flex-col divide-y">
        {groups.map((group) => (
          <ConductorLines key={group.name} group={group} slug={slug} />
        ))}
      </ul>
    </section>
  );
}
