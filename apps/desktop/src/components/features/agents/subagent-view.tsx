import {
  Alert02Icon,
  ArrowLeft01Icon,
  CheckmarkCircle02Icon,
  StopCircleIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useNavigate, useParams, useSearch } from "@tanstack/react-router";
import type { ConversationAgent } from "#/../shared/conversation";
import { isTerminalAgent, type TerminalAgent } from "#/../shared/terminal";
import { type Fact, Facts } from "#/components/shared/agents/facts";
import {
  durationText,
  modelLabel,
} from "#/components/shared/agents/facts.utils";
import { FileOpenerProvider } from "#/components/shared/conversation/file-opener";
import {
  FloatingFoot,
  FOOT_BAR_PANE,
} from "#/components/shared/conversation/floating-foot";
import { ReadOnlyBar } from "#/components/shared/conversation/read-only-bar";
import {
  WINDOW_TITLE,
  WindowTitlebar,
} from "#/components/shared/navigation/window-titlebar";
import { TerminalKindIcon } from "#/components/shared/terminal/terminal-kind-icon";
import { TERMINAL_KIND_LABELS } from "#/components/shared/terminal/terminal-kind-icon.constants";
import { WorkingMark } from "#/components/shared/terminal/working-mark";
import { Alert, AlertDescription } from "#/components/ui/alert";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "#/components/ui/empty";
import { useProjectKey } from "#/hooks/use-project-key";
import { useSessionListing } from "#/hooks/use-session-listing";
import { useAgentSessions } from "#/stores/agent-sessions";
import { useAgentTerminals } from "#/stores/agent-terminals";
import { SubagentTurns } from "./subagent-view.turns";
import { useSubagentTranscript } from "./use-subagent-transcript";

const ROUTE = "/_app/w/$slug/agents/sub/$conversation/$sub" as const;

/** How long it ran, as a person reads it: `68s`, `4m 12s`, `1h 3m`. */
function elapsed(from: string | null, to: string | null): string | null {
  if (!from || !to) return null;
  return durationText(Date.parse(to) - Date.parse(from));
}

/**
 * A sub-agent's transcript, read-only, drawn as a session's chat is: what it
 * was asked, its words and its tool calls, and what it reported back. What
 * it ran as stands where a session's composer would.
 *
 * Nothing here resumes or stops it: a sub-agent has nothing of its own to
 * resume. The way back to the agent is its conversation, which the header's
 * link opens as the rail's row does (FE-35/D9): the tab running it, or else
 * its chat.
 */
export interface SubagentEmbeddedProps {
  slug: string;
  conversation: string;
  sub: string;
  agent?: ConversationAgent;
  run?: string | null;
}

export function SubagentView({
  embedded,
}: {
  embedded?: SubagentEmbeddedProps;
}) {
  if (embedded) {
    const agent = isTerminalAgent(embedded.agent) ? embedded.agent : "claude";
    const run = embedded.run ?? null;
    return (
      <SubagentPage
        key={`${agent}:${embedded.conversation}/${run ?? ""}/${embedded.sub}`}
        slug={embedded.slug}
        agent={agent}
        conversation={embedded.conversation}
        sub={embedded.sub}
        run={run}
        embedded
      />
    );
  }
  return <SubagentRouteView />;
}

function SubagentRouteView() {
  const { slug, conversation, sub } = useParams({ from: ROUTE });
  const { agent, run } = useSearch({ from: ROUTE });
  // NOTE: Keyed by which sub-agent: the route stays mounted from one to the
  // next, and the last one's folds (its prompt opened, its calls shown) are
  // not this one's.
  return (
    <SubagentPage
      key={`${agent}:${conversation}/${run ?? ""}/${sub}`}
      slug={slug}
      agent={agent}
      conversation={conversation}
      sub={sub}
      run={run ?? null}
    />
  );
}

function SubagentPage({
  slug,
  agent,
  conversation,
  sub,
  run,
  embedded = false,
}: {
  slug: string;
  agent: TerminalAgent;
  conversation: string;
  sub: string;
  /** The workflow run it is an agent of (FE-01), or null. */
  run: string | null;
  embedded?: boolean;
}) {
  const project = useProjectKey(slug);
  const navigate = useNavigate();
  const { transcript, error } = useSubagentTranscript(
    project,
    agent,
    conversation,
    sub,
    run,
  );
  const parent = useAgentSessions((state) =>
    project
      ? state.byProject[project]?.find(
          (entry) => entry.agent === agent && entry.id === conversation,
        )
      : undefined,
  );
  const liveTab = useAgentTerminals((state) => state.liveTab);
  // Its parent conversation, and the sub-agent's title, are the listing's.
  useSessionListing(project, true);

  const listed = parent?.subagents.find((entry) => entry.id === sub);
  const title = transcript?.title ?? listed?.title ?? "Sub-agent";
  const working = transcript?.working ?? false;
  const label = TERMINAL_KIND_LABELS[agent];

  const openParent = () => {
    if (!project || !parent) return;
    void liveTab(project, parent).then((tab) => {
      if (tab)
        void navigate({
          to: "/w/$slug/agents/$terminalId",
          params: { slug, terminalId: tab.id },
        });
      else
        void navigate({
          to: "/w/$slug/agents/chat/$conversation",
          params: { slug, conversation: parent.id },
        });
    });
  };

  // How it went, then what ran it, as far as they are known.
  const outcome: Fact[] = [];
  const ranAs: Fact[] = [];
  if (transcript) {
    const { type, model, startedAt, endedAt, turns, truncated, report } =
      transcript;
    const calls = turns
      .flatMap((turn) => (turn.role === "assistant" ? turn.blocks : []))
      .reduce(
        (sum, block) => sum + (block.type === "tools" ? block.calls.length : 0),
        0,
      );
    outcome.push(
      working
        ? {
            key: "status",
            label: "Status",
            // The rail's dot for one still going: the spinner is the header's.
            mark: (
              <span
                aria-hidden="true"
                className="bg-tone-emerald mx-1 size-1.5 shrink-0 rounded-full"
              />
            ),
            text: "Working",
            className: "text-foreground font-medium",
          }
        : report
          ? {
              key: "status",
              label: "Status",
              icon: CheckmarkCircle02Icon,
              text: "Done",
              className: "text-tone-emerald font-medium",
            }
          : {
              key: "status",
              label: "Status",
              icon: StopCircleIcon,
              text: "Ended",
              className: "text-foreground font-medium",
            },
    );
    const took = elapsed(startedAt, endedAt);
    if (took)
      outcome.push({
        key: "took",
        label: working ? "Running for" : "Ran for",
        text: took,
        className: "shrink-0 tabular-nums",
      });
    // None is nothing to say: the chat above shows it.
    if (calls > 0)
      outcome.push({
        key: "tools",
        label: "Tool calls",
        text: `${calls}${truncated ? "+" : ""} tool${calls === 1 ? "" : "s"}`,
        className: "shrink-0 tabular-nums",
      });
    if (type)
      ranAs.push({
        key: "type",
        label: "Agent type",
        text: type,
      });
    if (model)
      ranAs.push({
        key: "model",
        label: "Model",
        // As the composer names its model: by its harness's mark.
        mark: <TerminalKindIcon kind={agent} className="size-3.5 shrink-0" />,
        text: modelLabel(model),
        title: `Model: ${model}`,
        className: "text-foreground shrink-0",
      });
  }

  return (
    // Its file badges open and reveal as the chat's do.
    <FileOpenerProvider
      slug={slug}
      project={project}
      conversation={conversation}
    >
      <section
        aria-label={`Sub-agent — ${title}`}
        className="flex h-full min-h-0 min-w-0 flex-1 flex-col"
      >
        {/* In the window's title bar, as the agent's own view is: the bar
            drags the window and clears its controls. */}
        {!embedded && (
          <WindowTitlebar>
            {parent && (
              <>
                {/* Back, its conversation's title only in the tooltip, as a
                    worker's (the sub-agent's own name has the bar). */}
                <button
                  type="button"
                  onClick={openParent}
                  aria-label={`Back to its conversation, “${parent.title}”, in ${label}`}
                  title={`Back to “${parent.title}”`}
                  className="text-muted-foreground hover:text-foreground flex shrink-0 items-center gap-1 text-[length:calc(13px*var(--lw-font-scale,1))] transition-colors"
                >
                  <HugeiconsIcon
                    icon={ArrowLeft01Icon}
                    className="size-3.5 shrink-0"
                    strokeWidth={2}
                    aria-hidden="true"
                  />
                  Back
                </button>
                <span
                  aria-hidden="true"
                  className="bg-border h-3.5 w-px shrink-0"
                />
              </>
            )}
            {working ? (
              <span role="img" aria-label="Working" className="flex shrink-0">
                <WorkingMark />
              </span>
            ) : (
              <TerminalKindIcon kind={agent} className="size-[13px] shrink-0" />
            )}
            <h1
              className={`${WINDOW_TITLE} ${working ? "text-shimmer" : ""}`}
              title={title}
            >
              {title}
            </h1>
          </WindowTitlebar>
        )}
        {!transcript ? (
          <div className="min-h-0 flex-1 overflow-y-auto">
            {error && (
              <Empty className="py-16">
                <EmptyHeader>
                  <EmptyMedia variant="icon">
                    <HugeiconsIcon icon={Alert02Icon} strokeWidth={1.8} />
                  </EmptyMedia>
                  <EmptyTitle>Could not open this sub-agent</EmptyTitle>
                  <EmptyDescription>{error}</EmptyDescription>
                </EmptyHeader>
              </Empty>
            )}
          </div>
        ) : (
          <div className="relative flex min-h-0 flex-1 flex-col">
            <SubagentTurns
              turns={transcript.turns}
              working={working}
              agent={agent}
              slug={slug}
              conversation={conversation}
              embedded={embedded}
              before={
                <>
                  {transcript.truncated && (
                    <Alert>
                      <HugeiconsIcon icon={Alert02Icon} strokeWidth={1.8} />
                      <AlertDescription>
                        Transcript cut: it is longer than one read takes, so the
                        middle of it is missing.
                      </AlertDescription>
                    </Alert>
                  )}
                  {!transcript.prompt && (
                    <p className="text-muted-foreground self-end text-xs">
                      {agent === "codex"
                        ? "Codex keeps the task it gave this thread encrypted."
                        : "Its prompt is not in its transcript."}
                    </p>
                  )}
                </>
              }
              after={
                !working &&
                !transcript.report && (
                  <p className="text-muted-foreground text-xs">
                    It ended without a report.
                  </p>
                )
              }
            />
            <FloatingFoot
              cover={FOOT_BAR_PANE.cover}
              className={embedded ? FOOT_BAR_PANE.className : "px-8 pb-3"}
            >
              <ReadOnlyBar
                data-testid="subagent-meta"
                end={<Facts facts={ranAs} inline />}
              >
                <Facts facts={outcome} inline className="shrink-0" />
              </ReadOnlyBar>
            </FloatingFoot>
          </div>
        )}
      </section>
    </FileOpenerProvider>
  );
}
