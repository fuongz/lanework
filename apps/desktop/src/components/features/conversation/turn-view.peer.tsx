import type { TeamLead } from "#/../shared/orchestration";
import {
  MarkdownBlocks,
  splitChatBlocks,
} from "#/components/shared/common/markdown-body";
import { ConductorMark } from "#/components/shared/conductors/conductor-mark";
import { useTeamLeads } from "#/components/shared/conversation/composer";
import {
  initials,
  toneOf,
} from "#/components/shared/conversation/turn-view.peer.utils";
import { useProjectKey } from "#/hooks/use-project-key";
import { clock } from "#/lib/conversation-format";
import { parseMarkdown } from "#/lib/markdown";
import { cn } from "#/lib/utils";
import { useAgentSessions } from "#/stores/agent-sessions";
import { useSidePane } from "#/stores/side-pane";
import { type PeerTurn, splitSummary } from "../../../../shared/conversation";
import { chatLink } from "./turn-view.link-chip";

/**
 * The title the rail gives conversation `conversation` in `slug`'s project:
 * a session a conductor started is called what it was started as.
 */
export function useSessionTitle(
  slug: string,
  conversation: string | null,
): string | null {
  const project = useProjectKey(slug);
  return useAgentSessions((state) =>
    project && conversation
      ? (state.byProject[project]?.find((row) => row.id === conversation)
          ?.title ?? null)
      : null,
  );
}

/**
 * The conductor whose own conversation `conversation` is, in `slug`'s
 * project, or null: a message's sender drawn with its name and mark.
 */
export function useConductorOf(
  slug: string,
  conversation: string | null,
): TeamLead | null {
  const project = useProjectKey(slug);
  const conductorId = useAgentSessions((state) =>
    project && conversation
      ? (state.byProject[project]?.find((row) => row.id === conversation)
          ?.conductor ?? null)
      : null,
  );
  const leads = useTeamLeads(project, conductorId !== null);
  return conductorId === null
    ? null
    : (leads?.leads.find((entry) => entry.id === conductorId) ?? null);
}

/** Who sent a peer message: its name, its conductor, the key of its colour. */
export function usePeerSender(
  turn: PeerTurn,
  slug: string,
): { lead: TeamLead | null; name: string; toneKey: string } {
  const sender = turn.sender?.conversation ?? null;
  // A conductor's own conversation has the name and mark the rail draws,
  // rather than the name it gave itself.
  const lead = useConductorOf(slug, sender);
  const title = useSessionTitle(slug, sender);
  return {
    lead,
    name:
      lead?.name ??
      turn.report?.conductor ??
      turn.sender?.title ??
      title ??
      turn.name ??
      (turn.pid ? `process ${turn.pid}` : "Claude session"),
    toneKey: turn.report?.conductor ?? turn.name ?? turn.from,
  };
}

/** A sender's avatar: its conductor's mark, else two letters in its colour. */
export function PeerAvatar({
  lead,
  name,
  toneKey,
  size = "md",
}: {
  lead: TeamLead | null;
  name: string;
  toneKey: string;
  size?: "sm" | "md";
}) {
  const tone = toneOf(lead?.id ?? toneKey);
  const box = size === "sm" ? "size-5" : "size-7";
  if (lead)
    return (
      <span
        aria-hidden="true"
        className={cn(
          "grid shrink-0 place-items-center overflow-hidden rounded-[28%]",
          box,
          !lead.avatar && tone.avatar,
        )}
      >
        <ConductorMark
          lead={lead}
          className={lead.avatar ? box : size === "sm" ? "size-3" : "size-4"}
          strokeWidth={1.8}
        />
      </span>
    );
  return (
    <span
      aria-hidden="true"
      className={cn(
        "grid shrink-0 place-items-center rounded-full font-semibold",
        box,
        size === "sm"
          ? "text-[length:calc(9px*var(--lw-font-scale,1))]"
          : "text-[length:calc(11px*var(--lw-font-scale,1))]",
        tone.avatar,
      )}
    >
      {initials(name)}
    </span>
  );
}

/**
 * A message another Claude session on this machine sent into this
 * conversation (FE-169), drawn as a group chat's: the sender's avatar and
 * name, and a bubble in its colour on the left, across from the user's own
 * on the right. Never a bubble the user wrote. It opens the sender in the
 * side panel when it is a Lanework conversation (D2), and says when the
 * sender skips permission prompts, since what it asks runs here on this
 * session's own.
 */
export function PeerTurnView({ turn, slug }: { turn: PeerTurn; slug: string }) {
  const sender = turn.sender?.conversation ?? null;
  const openConversation = useSidePane((state) => state.openConversation);
  const { lead, name, toneKey } = usePeerSender(turn, slug);
  const tone = toneOf(lead?.id ?? toneKey);
  const bypass = turn.mode === "bypass" || turn.mode === "bypassPermissions";
  const time = clock(turn.at);
  // BE-06: a titled message reads as its title, the text under it.
  const titled = splitSummary(turn.text);
  return (
    <section
      aria-label={`Message from another Claude session, ${name}`}
      className="flex items-start gap-2.5"
    >
      <span className="mt-0.5 shrink-0">
        <PeerAvatar lead={lead} name={name} toneKey={toneKey} />
      </span>
      <div className="flex max-w-[85%] min-w-0 flex-col gap-1">
        <div className="flex min-w-0 items-center gap-2 text-[length:calc(12px*var(--lw-font-scale,1))]">
          <span
            className={cn("min-w-0 truncate font-medium", tone.name)}
            title={`Another Claude session, ${turn.from}`}
          >
            {name}
          </span>
          {bypass && (
            <span
              className="bg-tone-amber/10 text-tone-amber shrink-0 rounded-md px-1.5 text-[length:calc(11px*var(--lw-font-scale,1))]"
              title="The sending session runs without permission prompts"
            >
              Bypass permissions
            </span>
          )}
          {time && (
            <span className="text-muted-foreground shrink-0 tabular-nums">
              {time}
            </span>
          )}
          {sender && (
            <button
              type="button"
              onClick={() =>
                openConversation({ slug, id: sender, title: name })
              }
              className="text-muted-foreground hover:text-foreground hover:bg-foreground/[0.06] shrink-0 rounded-md px-1.5 py-0.5 transition-colors"
            >
              Open
            </button>
          )}
        </div>
        {(() => {
          const body = titled?.text ?? turn.text;
          const segments = body.trim()
            ? splitChatBlocks(parseMarkdown(body, { links: true }))
            : [];
          const leadingBlocks =
            titled && segments[0]?.kind === "blocks"
              ? segments[0].blocks
              : null;
          const trailingSegments = leadingBlocks ? segments.slice(1) : segments;
          return (
            <>
              {titled && (
                <div
                  className={cn(
                    "w-fit max-w-full min-w-0 rounded-2xl rounded-tl-md px-3.5 py-2.5 [overflow-wrap:anywhere]",
                    tone.bubble,
                  )}
                >
                  <p className="mb-1 text-[length:calc(14px*var(--lw-font-scale,1))] font-semibold [overflow-wrap:anywhere]">
                    {titled.summary}
                  </p>
                  {leadingBlocks && (
                    <MarkdownBlocks
                      blocks={leadingBlocks}
                      link={chatLink}
                      variant="chat"
                    />
                  )}
                </div>
              )}
              {trailingSegments.map((segment, index) =>
                segment.kind === "card" ? (
                  <div
                    // biome-ignore lint/suspicious/noArrayIndexKey: parsed segments are positional and never reorder.
                    key={`card-${index}`}
                    className="w-full min-w-0"
                  >
                    <MarkdownBlocks
                      blocks={[segment.block]}
                      link={chatLink}
                      variant="chat"
                    />
                  </div>
                ) : (
                  <div
                    // biome-ignore lint/suspicious/noArrayIndexKey: parsed segments are positional and never reorder.
                    key={`blocks-${index}`}
                    className={cn(
                      "w-fit max-w-full min-w-0 rounded-2xl rounded-tl-md px-3.5 py-2.5 [overflow-wrap:anywhere]",
                      tone.bubble,
                    )}
                  >
                    <MarkdownBlocks
                      blocks={segment.blocks}
                      link={chatLink}
                      variant="chat"
                    />
                  </div>
                ),
              )}
            </>
          );
        })()}
      </div>
    </section>
  );
}
