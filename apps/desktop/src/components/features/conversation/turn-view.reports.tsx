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
import {
  type PeerTurn,
  peerSummary,
  readCrossSession,
  type Turn,
} from "../../../../shared/conversation";
import { PeerAvatar, PeerTurnView, usePeerSender } from "./turn-view.peer";

/**
 * A user turn that is a message from another conversation (PD-06), read as
 * the peer turn Claude's transcript gives one; null for anything else.
 */
function peerOfUserTurn(turn: Turn): PeerTurn | null {
  if (turn.role !== "user" || !turn.text.includes("<cross-session-message"))
    return null;
  const read = readCrossSession(turn.text);
  if (!read) return null;
  return {
    role: "peer",
    id: turn.id,
    from: read.from,
    name: read.name,
    mode: read.mode,
    pid: null,
    sender: read.from.startsWith("lanework:")
      ? { conversation: read.from.slice(9), title: null }
      : null,
    text: read.text,
    at: turn.at,
  };
}

/** What the chat draws in a turn's place: itself, or a fold of messages. */
export type TurnRow =
  | { kind: "turn"; turn: Turn; index: number }
  | { kind: "peers"; turns: PeerTurn[]; index: number };

/**
 * The turns as rows: each run of consecutive messages from other
 * conversations (a conductor's report, a brief) becomes one row.
 *
 * Any other turn ends the run: a user turn, an Assistant reply (a question
 * it asked among them), so a fold never sits between a question and its
 * answer. `index` is the place of the row's first turn in `turns`.
 */
export function foldPeers(turns: readonly Turn[]): TurnRow[] {
  const rows: TurnRow[] = [];
  turns.forEach((turn, index) => {
    const previous = rows[rows.length - 1];
    const peer = turn.role === "peer" ? turn : peerOfUserTurn(turn);
    if (!peer) rows.push({ kind: "turn", turn, index });
    else if (previous?.kind === "peers") previous.turns.push(peer);
    else rows.push({ kind: "peers", turns: [peer], index });
  });
  return rows;
}

/** One sender's messages in a row, oldest first. */
interface Sender {
  key: string;
  turns: PeerTurn[];
  /** The newest of `turns`: the line reads as it. */
  last: PeerTurn;
}

function bySender(turns: PeerTurn[]): Sender[] {
  const groups: Sender[] = [];
  for (const turn of turns) {
    const key =
      turn.report?.conductor ??
      turn.sender?.conversation ??
      turn.name ??
      turn.from;
    const group = groups.find((entry) => entry.key === key);
    if (group) {
      group.turns.push(turn);
      group.last = turn;
    } else groups.push({ key, turns: [turn], last: turn });
  }
  return groups;
}

/**
 * One sender's messages as a single folded line: its mark, name and the
 * latest summary, the time and a chevron, all on the line's middle. A click
 * opens the sender's whole conversation in the side panel, the chat still on
 * screen; a sender Lanework cannot place (a Claude session it does not run,
 * or ran before a restart) has only its messages to show ({@link ReportsView}).
 */
function SenderLine({ group, slug }: { group: Sender; slug: string }) {
  const { turns, last } = group;
  const openReports = useSidePane((state) => state.openReports);
  const openConversation = useSidePane((state) => state.openConversation);
  const sender = last.sender?.conversation ?? null;
  const { lead, name, toneKey } = usePeerSender(last, slug);
  const tone = toneOf(lead?.id ?? toneKey);
  const many = turns.length > 1;
  const noun = last.report ? "reports" : "messages";
  const time = clock(last.at);
  return (
    <button
      type="button"
      onClick={() =>
        sender
          ? openConversation({ slug, id: sender, title: name })
          : openReports(slug, name, turns)
      }
      className="group/peer-line focus-visible:ring-accent-brand flex w-full min-w-0 cursor-pointer items-center gap-2 text-left text-[length:calc(13px*var(--lw-font-scale,1))] leading-5 outline-none focus-visible:rounded-sm focus-visible:ring-2"
    >
      <PeerAvatar lead={lead} name={name} toneKey={toneKey} size="sm" />
      <span className="min-w-0 flex-1 truncate">
        <span className={cn("mr-2 font-medium", tone.name)}>
          {many ? `${name}, ${turns.length} ${noun}` : name}
        </span>
        <span className="text-muted-foreground decoration-foreground/30 underline-offset-2 group-hover/peer-line:text-foreground group-hover/peer-line:underline group-focus-visible/peer-line:text-foreground group-focus-visible/peer-line:underline">
          {last.report?.summary ?? peerSummary(last.text)}
        </span>
      </span>
      {!many && last.report?.card && (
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

/** The messages of a sender with no conversation to open, in full. */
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
 * Messages from other conversations that arrived back to back (FE-244/D6),
 * folded: one line per sender, each opening the sender in the side panel. The
 * block keeps the place of its first message, so a later one joins it without
 * moving it. In the Assistant's messenger the line is as wide as a bubble and
 * starts where one does, after the mark's column.
 */
export function PeerBlock({
  turns,
  slug,
  compacted,
}: {
  turns: PeerTurn[];
  slug: string;
  /** Before the latest compaction: dimmed, as the turns around it. */
  compacted: boolean;
}) {
  const messenger = useContext(MessengerContext) !== null;
  const first = turns[0];
  if (!first) return null;
  const groups = bySender(turns);
  const lines = (
    <ul
      className={cn(
        "flex min-w-0 flex-col gap-1.5",
        messenger && "w-full max-w-[78%]",
      )}
    >
      {groups.map((group) => (
        <li key={group.key} className="min-w-0">
          <SenderLine group={group} slug={slug} />
        </li>
      ))}
    </ul>
  );
  return (
    <section
      data-turn={first.id}
      aria-label={
        turns.length === 1
          ? "Message from another conversation"
          : `${turns.length} messages from other conversations`
      }
      className={cn(
        messenger && "flex min-w-0 items-start gap-2",
        compacted &&
          "opacity-60 transition-opacity focus-within:opacity-100 hover:opacity-100 motion-reduce:transition-none",
      )}
    >
      {messenger && <span aria-hidden="true" className="size-7 shrink-0" />}
      {lines}
    </section>
  );
}
