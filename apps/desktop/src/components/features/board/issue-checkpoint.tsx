import {
  ArrowDown01Icon,
  ArrowRight02Icon,
  Copy01Icon,
  RoboticIcon,
  Tick02Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  type BoardCard,
  type CardCheckpoint,
  staleSentence,
} from "#/../shared/projects";
import type { TerminalAgent } from "#/../shared/terminal";
import { IssueSection } from "#/components/shared/board/issue-section";
import { useStaleVerify } from "#/components/shared/board/use-stale-verify";
import { TerminalKindIcon } from "#/components/shared/terminal/terminal-kind-icon";
import { Button } from "#/components/ui/button";
import { useCopy } from "#/hooks/use-copy";
import { relativeTime } from "#/lib/relative-time";
import { cn } from "#/lib/utils";
import { useBoard } from "#/stores/board";

/** How often an open card re-asks where its agent stopped. */
const REFRESH_MS = 30_000;

/**
 * An agent's display name from its OAuth client slug, which varies:
 * `claude-code-lanework` → Claude Code.
 */
function agentName(slug: string): string {
  if (slug.startsWith("claude")) return "Claude Code";
  if (slug.startsWith("codex")) return "Codex";
  if (slug.startsWith("opencode")) return "OpenCode";
  return slug;
}

/** The agent's own logo from the same slug, or null for one Lanework doesn't know. */
function agentKind(slug: string): TerminalAgent | null {
  if (slug.startsWith("claude")) return "claude";
  if (slug.startsWith("codex")) return "codex";
  if (slug.startsWith("opencode")) return "opencode";
  return null;
}

const RESUMERS = [
  {
    key: "codex",
    label: "Codex",
    command: (id: string) => `codex "resume ${id}"`,
  },
  {
    key: "claude",
    label: "Claude Code",
    command: (id: string) => `claude "resume ${id}"`,
  },
  {
    // OpenCode's TUI takes its first prompt as a flag, not an argument.
    key: "opencode",
    label: "OpenCode",
    command: (id: string) => `opencode --prompt "resume ${id}"`,
  },
] as const;

/**
 * Where the last agent on this card stopped, and how to hand it to the next
 * one: the checkpoint `get_review` gives an agent, shown to a person.
 *
 * - Compact by default: one header line, the next step as one emphasised
 *   line, the summary clamped to two. "Show more" opens both; "Details"
 *   folds the rest (files, branch, host, the resume commands). Nothing the
 *   checkpoint carries is dropped, only folded.
 * - A card in the issue's Checkpoint section: who stopped and when beside
 *   the agent's ring, the next step in the accent under it, Details at the
 *   foot.
 * - Nothing at all when there is no checkpoint. A card nobody handed over is
 *   the normal case, and an empty "no agent stopped here" box on every card
 *   would be noise about the absence of something rare.
 * - NOTE: Polled while the card is open, not driven by the change feed. A
 *   checkpoint never bumps the card's revision (BE-17), so the feed never
 *   says one arrived.
 */
export function IssueCheckpoint({ card }: { card: BoardCard }) {
  const projectId = useBoard((state) => state.active?.id ?? null);
  const [checkpoint, setCheckpoint] = useState<CardCheckpoint | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [details, setDetails] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [copied, copy] = useCopy();
  const changed = useStaleVerify(card.id, card.revision);
  // "Show more" only when the clamp actually cuts something off; a toggle
  // that expands nothing is a click that teaches people to ignore it.
  const summaryRef = useRef<HTMLParagraphElement>(null);
  const nextRef = useRef<HTMLParagraphElement>(null);
  const [clipped, setClipped] = useState(false);
  const summary = checkpoint?.summary;
  const nextStep = checkpoint?.nextStep;
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-measured when the text changes
  useLayoutEffect(() => {
    if (expanded) return;
    const cut = (el: HTMLElement | null) =>
      !!el &&
      (el.scrollHeight > el.clientHeight + 1 ||
        el.scrollWidth > el.clientWidth + 1);
    setClipped(cut(summaryRef.current) || cut(nextRef.current));
  }, [summary, nextStep, expanded]);

  useEffect(() => {
    const surface = window.desktop?.projects;
    if (!surface || !projectId) return;
    let cancelled = false;
    const load = () =>
      surface.board
        .checkpoint(projectId, card.id)
        // A hint beside the card: a failed read shows nothing, not an error.
        .catch(() => null)
        .then((next) => {
          if (cancelled) return;
          setCheckpoint(next);
          setNow(Date.now());
        });
    void load();
    const timer = setInterval(() => void load(), REFRESH_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [projectId, card.id]);

  if (!checkpoint) return null;
  const id = card.taskId ?? card.id;
  const who = agentName(checkpoint.agent);
  const kind = agentKind(checkpoint.agent);
  const repo = checkpoint.git;
  const shortHead = repo?.head?.slice(0, 7);
  const staleKeys = [...changed.keys()];

  return (
    <IssueSection title="Checkpoint">
      <section
        aria-label="Where the last agent stopped"
        className="overflow-hidden rounded-xl border"
      >
        <div className="flex items-start gap-3 px-4 py-3">
          {/* The agent in a ring, as an event on the Activity rail is. */}
          <span className="bg-muted/60 grid size-7 shrink-0 place-items-center rounded-full border">
            {kind ? (
              <TerminalKindIcon kind={kind} className="size-3.5" />
            ) : (
              <HugeiconsIcon
                icon={RoboticIcon}
                className="text-muted-foreground size-3.5"
                strokeWidth={1.8}
                aria-hidden="true"
              />
            )}
          </span>
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <div className="flex min-h-7 min-w-0 flex-wrap items-center gap-x-2">
              <span className="min-w-0 text-[length:calc(13px*var(--lw-font-scale,1))] font-semibold">
                {who} stopped here
              </span>
              <time
                dateTime={checkpoint.createdAt}
                title={new Date(checkpoint.createdAt).toString()}
                className="text-muted-foreground shrink-0 text-xs"
              >
                {relativeTime(checkpoint.createdAt, now)}
              </time>
            </div>
            <p
              ref={summaryRef}
              className={cn(
                "text-muted-foreground text-[length:calc(13px*var(--lw-font-scale,1))] leading-relaxed whitespace-pre-wrap",
                !expanded && "line-clamp-2",
              )}
            >
              {checkpoint.summary}
            </p>
            {(clipped || expanded) && (
              <button
                type="button"
                className="text-muted-foreground hover:text-foreground self-start text-xs font-medium transition-colors"
                onClick={() => setExpanded((open) => !open)}
              >
                {expanded ? "Show less" : "Show more"}
              </button>
            )}
          </div>
        </div>

        {/* BE-33: what to re-run before moving on, the amber of the row marks. */}
        {staleKeys.length > 0 && (
          <p className="border-t px-4 py-2.5 text-[length:calc(13px*var(--lw-font-scale,1))] leading-relaxed text-amber-600 dark:text-amber-400">
            {staleSentence(staleKeys)}
          </p>
        )}

        {/* The one line the next agent acts on, set apart in the accent so
            it is what the eye lands on. */}
        {nextStep && (
          <div className="bg-accent-brand/[0.05] flex items-start gap-3 border-t px-4 py-2.5">
            <span className="grid h-[22px] w-7 shrink-0 place-items-center">
              <HugeiconsIcon
                icon={ArrowRight02Icon}
                className="text-accent-brand size-4"
                strokeWidth={2}
                aria-hidden="true"
              />
            </span>
            <div className="flex min-w-0 flex-1 flex-col">
              <span className="text-accent-brand text-[length:calc(11px*var(--lw-font-scale,1))] font-medium">
                Next step
              </span>
              <p
                ref={nextRef}
                title={expanded ? undefined : nextStep}
                className={cn(
                  "text-[length:calc(13px*var(--lw-font-scale,1))] leading-relaxed font-medium",
                  expanded ? "whitespace-pre-wrap" : "line-clamp-2",
                )}
              >
                {nextStep}
              </p>
            </div>
          </div>
        )}

        <div className="border-t">
          <button
            type="button"
            aria-expanded={details}
            onClick={() => setDetails((open) => !open)}
            className="text-muted-foreground hover:text-foreground hover:bg-foreground/[0.03] focus-visible:outline-ring flex h-9 w-full items-center gap-1.5 px-4 text-xs font-medium outline-none transition-colors focus-visible:-outline-offset-2 focus-visible:outline-2"
          >
            {/* The app's one disclosure arrow, as the sections have it. */}
            <HugeiconsIcon
              icon={ArrowDown01Icon}
              className={cn(
                "size-3.5 transition-transform duration-150 motion-reduce:transition-none",
                !details && "-rotate-90",
              )}
              strokeWidth={2}
              aria-hidden="true"
            />
            Details
          </button>
          {details && (
            <dl className="text-muted-foreground grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-4 gap-y-1.5 px-4 pt-0.5 pb-3.5 text-xs">
              {checkpoint.nextStepFrom && (
                <Detail term="Next step from">
                  {agentName(checkpoint.nextStepFrom.agent)},{" "}
                  {relativeTime(checkpoint.nextStepFrom.createdAt, now)}
                </Detail>
              )}
              {checkpoint.request && (
                <Detail term="Asked">
                  <span className="whitespace-pre-wrap">
                    {checkpoint.request}
                  </span>
                </Detail>
              )}
              {checkpoint.host && (
                <Detail term="Host">{checkpoint.host}</Detail>
              )}
              {(repo?.branch || shortHead) && (
                <Detail term={repo?.branch ? "Branch" : "Commit"}>
                  {repo?.branch && (
                    <code className="mr-2 font-mono text-[length:calc(11px*var(--lw-font-scale,1))]">
                      {repo.branch}
                    </code>
                  )}
                  {shortHead && (
                    <code
                      className="font-mono text-[length:calc(11px*var(--lw-font-scale,1))]"
                      title={repo?.head ?? undefined}
                    >
                      {shortHead}
                    </code>
                  )}
                </Detail>
              )}
              {repo?.wipRef && (
                <Detail term="Unfinished code">
                  <code className="font-mono text-[length:calc(11px*var(--lw-font-scale,1))]">
                    {repo.wipRef}
                  </code>
                </Detail>
              )}
              {checkpoint.files.length > 0 && (
                <Detail term="Files">
                  <ul className="flex flex-col">
                    {checkpoint.files.map((file) => (
                      <li
                        key={file}
                        className="truncate font-mono text-[length:calc(11px*var(--lw-font-scale,1))]"
                        title={file}
                      >
                        {file}
                      </li>
                    ))}
                  </ul>
                </Detail>
              )}
              <Detail term="Resume">
                <ul className="flex flex-col">
                  {RESUMERS.map((resumer) => {
                    const command = resumer.command(id);
                    const done = copied === resumer.key;
                    return (
                      <li
                        key={resumer.key}
                        className="flex min-w-0 items-center"
                      >
                        <code
                          className="truncate font-mono text-[length:calc(11px*var(--lw-font-scale,1))]"
                          title={command}
                        >
                          {command}
                        </code>
                        <Button
                          variant="ghost"
                          size="icon-xs"
                          className="text-muted-foreground ml-1 shrink-0"
                          aria-label={
                            done ? "Copied" : `Copy resume for ${resumer.label}`
                          }
                          title={done ? "Copied" : `Copy for ${resumer.label}`}
                          onClick={() => copy(resumer.key, command)}
                        >
                          <HugeiconsIcon
                            icon={done ? Tick02Icon : Copy01Icon}
                            className={cn(done && "text-tone-emerald")}
                            strokeWidth={1.8}
                            aria-hidden="true"
                          />
                        </Button>
                      </li>
                    );
                  })}
                </ul>
              </Detail>
            </dl>
          )}
        </div>
      </section>
    </IssueSection>
  );
}

/** One row of the folded details: a muted term, then its value. */
function Detail({
  term,
  children,
}: {
  term: string;
  children: React.ReactNode;
}) {
  return (
    <>
      <dt className="whitespace-nowrap">{term}</dt>
      <dd className="text-foreground/80 min-w-0">{children}</dd>
    </>
  );
}
