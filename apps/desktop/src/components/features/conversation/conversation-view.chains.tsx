import {
  Cancel01Icon,
  Clock01Icon,
  SquareUnlock02Icon,
  StopCircleIcon,
  Tick02Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import type {
  ChainInfo,
  ChainStatus,
  ChainStepView,
  PaidSpecialist,
} from "#/../shared/conductor-chains";
import type { PaidStartInfo } from "#/../shared/conductor-sessions";
import { AGENT_LABELS, modelName } from "#/../shared/conversation";
import {
  PERMISSION_CARD,
  PERMISSION_PILL,
} from "#/components/shared/conversation/permission-card";
import { WorkingMark } from "#/components/shared/terminal/working-mark";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "#/components/ui/alert-dialog";
import { Button } from "#/components/ui/button";
import { ipcMessage } from "#/lib/ipc-error";
import { cn } from "#/lib/utils";
import {
  chatKey,
  useConductorChains,
  watchConductorChains,
} from "#/stores/conductor-chains";
import { notify } from "#/stores/notify";

/** How many finished chains stay on screen, and for how long. */
const RECENT_SHOWN = 3;
const RECENT_MS = 60 * 60 * 1000;

const STATUS_LABEL: Record<ChainStatus, string> = {
  running: "Running",
  waiting: "Waiting",
  passed: "Passed",
  failed: "Failed",
  capped: "Out of rounds",
  stopped: "Stopped",
};

/**
 * A chain not over yet: running, waiting, or capped (more rounds still need
 * the user's OK), so it stays listed with its Stop.
 */
function active(chain: ChainInfo): boolean {
  return (
    chain.status === "running" ||
    chain.status === "waiting" ||
    chain.status === "capped"
  );
}

/**
 * A conductor's session chains (FE-180), above its composer: the running
 * and waiting ones, then up to {@link RECENT_SHOWN} that finished within the
 * hour. Above them, its sessions waiting on the user's Allow (FE-223).
 * Nothing at all when it has neither.
 */
export function ConductorChains({
  slug,
  project,
  conversation,
  conductorName,
}: {
  slug: string;
  project: string;
  /** The conductor's own conversation, which the chains belong to. */
  conversation: string;
  conductorName: string;
}) {
  useEffect(
    () => watchConductorChains(project, conversation),
    [project, conversation],
  );
  const chains = useConductorChains(
    (state) => state.byChat[chatKey(project, conversation)],
  );
  const [starts, setStarts] = usePaidStarts(project, conversation);
  // Finished rows age out on their own, without an event.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  const shown = useMemo(() => {
    if (!chains) return [];
    const live = chains.filter(active);
    const recent = chains
      .filter((chain) => !active(chain) && now - chain.updatedAt < RECENT_MS)
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, RECENT_SHOWN);
    return [...live, ...recent];
  }, [chains, now]);
  if (shown.length === 0 && starts.length === 0) return null;
  return (
    <section
      aria-label="Chains"
      className="flex max-h-[40vh] flex-col gap-2 overflow-y-auto"
    >
      {starts.map((start) => (
        <PaidStartApproval
          key={start.approvalId}
          start={start}
          project={project}
          conductorName={conductorName}
          onAnswered={() =>
            setStarts((list) =>
              list.filter((entry) => entry.approvalId !== start.approvalId),
            )
          }
        />
      ))}
      {shown.map((chain) => (
        <ChainRow
          key={chain.chainId}
          chain={chain}
          slug={slug}
          project={project}
          conductorName={conductorName}
        />
      ))}
    </section>
  );
}

function ChainRow({
  chain,
  slug,
  project,
  conductorName,
}: {
  chain: ChainInfo;
  slug: string;
  project: string;
  conductorName: string;
}) {
  const put = useConductorChains((state) => state.put);
  const [confirming, setConfirming] = useState(false);
  const [stopping, setStopping] = useState(false);
  const { maxRounds } = chain;
  const looped = chain.checkCommand !== null;
  const round = looped
    ? maxRounds
      ? `Round ${chain.round} of ${maxRounds}`
      : `Round ${chain.round}`
    : null;

  const stop = () => {
    const api = window.desktop?.conductors.chains;
    if (!api) return;
    setStopping(true);
    void api
      .stop(project, chain.chainId)
      .then(put)
      .catch((error: unknown) =>
        notify("error", ipcMessage(error, "Could not stop the chain")),
      )
      .finally(() => setStopping(false));
  };

  // A check or a paid step waiting on approval says so on its own card.
  const waitingOn =
    chain.waiting?.reason === "check-approval" ||
    chain.waiting?.reason === "paid-step"
      ? null
      : waitLine(chain, conductorName);
  // NOTE: A chain stopped on a repeated failure (BE-36) says how many
  // findings are open and which, as a failed one says why.
  const ended =
    chain.status === "failed" ||
    chain.status === "stopped" ||
    (chain.status === "capped" && chain.waiting?.reason === "repeated-failure")
      ? chain.reason
      : null;

  return (
    <div className="bg-card border-border flex flex-col gap-2 rounded-xl border px-3 py-2.5 shadow-xs">
      <div className="flex min-w-0 items-start gap-2.5">
        <ChainMark status={chain.status} />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <p className="truncate text-[length:calc(13px*var(--lw-font-scale,1))] leading-5 font-medium">
            {chain.title}
          </p>
          <p className="text-muted-foreground flex min-w-0 flex-wrap gap-x-3 text-xs tabular-nums">
            <span>
              {chain.status === "capped" &&
              chain.waiting?.reason === "repeated-failure"
                ? "Not improving"
                : STATUS_LABEL[chain.status]}
            </span>
            {round && <span>{round}</span>}
          </p>
        </div>
        {active(chain) && (
          <Button
            size="sm"
            variant="ghost"
            className="self-center"
            disabled={stopping}
            onClick={() => setConfirming(true)}
          >
            Stop
          </Button>
        )}
      </div>
      <StepTracker steps={chain.steps} slug={slug} />
      {waitingOn && (
        <p className="text-muted-foreground text-xs leading-relaxed">
          {waitingOn}
        </p>
      )}
      {ended && (
        <p className="text-muted-foreground text-xs leading-relaxed [overflow-wrap:anywhere]">
          {ended}
        </p>
      )}
      {chain.waiting?.reason === "check-approval" && chain.checkCommand && (
        <CheckApproval chain={chain} project={project} />
      )}
      {chain.status === "waiting" && chain.waiting?.reason === "paid-step" && (
        <PaidStepApproval chain={chain} project={project} />
      )}
      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Stop “{chain.title}”?</AlertDialogTitle>
            <AlertDialogDescription>
              {chain.status === "capped"
                ? "It runs no more rounds."
                : "The step that is running stops, and no further step starts."}
              {` ${conductorName} hears that it stopped.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              className="border-0"
              onClick={() => {
                setConfirming(false);
                stop();
              }}
            >
              Stop chain
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

/** What a waiting chain waits on, in a line; null when it does not wait. */
function waitLine(chain: ChainInfo, conductorName: string): string | null {
  const waiting = chain.waiting;
  if (chain.status !== "waiting" || !waiting) return null;
  const step =
    waiting.step !== undefined ? chain.steps[waiting.step]?.title : undefined;
  switch (waiting.reason) {
    case "paid-step":
      return step
        ? `Waiting on your OK to start “${step}”, which uses paid credits.`
        : "Waiting on your OK for a step that uses paid credits.";
    case "round-cap":
      return `The check still fails. Waiting on ${conductorName}'s OK for more rounds.`;
    case "repeated-failure":
      return `The check fails as often as before, so it stopped. Waiting on ${conductorName}'s OK for another round.`;
    case "permission":
      return step
        ? `Waiting on a permission in “${step}”.`
        : "Waiting on a permission.";
    case "check-approval":
      return "Waiting on your approval of the check.";
  }
}

/** The chain's state at a glance, left of its title. */
function ChainMark({ status }: { status: ChainStatus }) {
  if (status === "running")
    return (
      <span className="grid h-5 shrink-0 place-items-center">
        <WorkingMark />
      </span>
    );
  const icon =
    status === "passed"
      ? Tick02Icon
      : status === "waiting"
        ? Clock01Icon
        : status === "stopped"
          ? StopCircleIcon
          : Cancel01Icon;
  return (
    <HugeiconsIcon
      icon={icon}
      className={cn(
        "mt-0.5 size-4 shrink-0",
        status === "passed" && "text-tone-emerald",
        status === "waiting" && "text-tone-amber",
        (status === "failed" || status === "capped") && "text-tone-rose",
        status === "stopped" && "text-muted-foreground",
      )}
      strokeWidth={1.8}
      aria-hidden="true"
    />
  );
}

/**
 * Each step's title and state, in order. A step that ran opens its session,
 * read-only as every session a conductor started.
 */
function StepTracker({
  steps,
  slug,
}: {
  steps: ChainStepView[];
  slug: string;
}) {
  const navigate = useNavigate();
  return (
    <ol className="flex min-w-0 flex-wrap gap-x-1 gap-y-0.5 ps-[26px]">
      {steps.map((step) => {
        const body = (
          <>
            <StepMark status={step.status} />
            <span
              className={cn(
                "min-w-0 truncate",
                step.status === "pending" && "text-muted-foreground",
              )}
            >
              {step.title}
            </span>
            <span className="sr-only">, {step.status}</span>
          </>
        );
        const session = step.sessionId;
        return (
          <li key={step.index} className="flex max-w-full min-w-0">
            {session ? (
              <button
                type="button"
                title={step.summary || "Open this step's session"}
                onClick={() =>
                  void navigate({
                    to: "/w/$slug/agents/chat/$conversation",
                    params: { slug, conversation: session },
                  })
                }
                className="hover:bg-foreground/[0.04] flex h-6 min-w-0 items-center gap-1.5 rounded-md px-1.5 text-xs transition-colors"
              >
                {body}
              </button>
            ) : (
              <span className="flex h-6 min-w-0 items-center gap-1.5 px-1.5 text-xs">
                {body}
              </span>
            )}
          </li>
        );
      })}
    </ol>
  );
}

function StepMark({ status }: { status: ChainStepView["status"] }) {
  if (status === "working") return <WorkingMark />;
  if (status === "done")
    return (
      <HugeiconsIcon
        icon={Tick02Icon}
        className="text-tone-emerald size-3 shrink-0"
        strokeWidth={2.2}
        aria-hidden="true"
      />
    );
  if (status === "failed" || status === "stopped")
    return (
      <HugeiconsIcon
        icon={Cancel01Icon}
        className={cn(
          "size-3 shrink-0",
          status === "failed" ? "text-tone-rose" : "text-muted-foreground",
        )}
        strokeWidth={2.2}
        aria-hidden="true"
      />
    );
  return (
    <span
      aria-hidden="true"
      className="border-foreground/25 size-2.5 shrink-0 rounded-full border"
    />
  );
}

/**
 * The check a chain waits to run, for the user to allow or deny: the
 * permission card's shell and answers. Deny stops the chain.
 */
function CheckApproval({
  chain,
  project,
}: {
  chain: ChainInfo;
  project: string;
}) {
  const put = useConductorChains((state) => state.put);
  const [busy, setBusy] = useState(false);
  const answer = (allow: boolean) => {
    const api = window.desktop?.conductors.chains;
    if (!api) return;
    setBusy(true);
    void api
      .approveCheck(project, chain.chainId, allow)
      .then(put)
      .catch((error: unknown) =>
        notify("error", ipcMessage(error, "Could not answer the check")),
      )
      .finally(() => setBusy(false));
  };
  return (
    <section aria-label="Approve the check" className={PERMISSION_CARD}>
      <div className="flex min-w-0 flex-col gap-0.5">
        <h3 className="flex min-w-0 items-start gap-2 text-[length:calc(14px*var(--lw-font-scale,1))] leading-snug font-medium text-pretty">
          <HugeiconsIcon
            icon={SquareUnlock02Icon}
            className="text-tone-amber mt-[0.2em] size-4 shrink-0"
            strokeWidth={1.8}
            aria-hidden="true"
          />
          <span className="min-w-0 flex-1">Run this check?</span>
        </h3>
        <p className="text-muted-foreground ps-6 text-[length:calc(13px*var(--lw-font-scale,1))]">
          Lanework runs it in this checkout after each round.
        </p>
      </div>
      <pre className="bg-foreground/[0.04] max-h-40 overflow-auto rounded-lg p-3 font-mono text-[length:calc(11px*var(--lw-font-scale,1))] leading-relaxed whitespace-pre-wrap break-all">
        <code>{chain.checkCommand}</code>
      </pre>
      <div className="flex flex-wrap items-center justify-end gap-1.5">
        <Button
          size="sm"
          variant="secondary"
          className={PERMISSION_PILL}
          disabled={busy}
          onClick={() => answer(false)}
        >
          Deny
        </Button>
        <Button
          size="sm"
          className={PERMISSION_PILL}
          disabled={busy}
          onClick={() => answer(true)}
        >
          Allow
        </Button>
      </div>
    </section>
  );
}

/**
 * A conductor conversation's `sessions.start` calls waiting on the user's
 * Allow (FE-223): read now, and again on each `paid-start` event about it.
 * Main keeps them in memory, so after a restart there are none.
 */
function usePaidStarts(project: string, conversation: string) {
  const [starts, setStarts] = useState<PaidStartInfo[]>([]);
  useEffect(() => {
    const api = window.desktop?.conductors;
    if (!api) return;
    let live = true;
    // NOTE: Tickets, as the chains' store keeps: an older read answering
    // last must not win.
    let ticket = 0;
    const read = () => {
      const mine = ++ticket;
      void api.paidStarts
        .list(project, conversation)
        .then((list) => {
          if (live && mine === ticket) setStarts(list);
        })
        .catch(() => {});
    };
    read();
    const off = api.chains.onEvent((event) => {
      if (
        event.type === "paid-start" &&
        event.project === project &&
        event.conductorConversation === conversation
      )
        read();
    });
    return () => {
      live = false;
      off();
    };
  }, [project, conversation]);
  return [starts, setStarts] as const;
}

/** A `sessions.start` on a specialist that asks before starting (FE-223). */
function PaidStartApproval({
  start,
  project,
  conductorName,
  onAnswered,
}: {
  start: PaidStartInfo;
  project: string;
  conductorName: string;
  onAnswered: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const answer = (allow: boolean) => {
    const api = window.desktop?.conductors.paidStarts;
    if (!api) return;
    setBusy(true);
    void api
      .answer(project, start.approvalId, allow)
      .then(onAnswered)
      .catch((error: unknown) => {
        notify("error", ipcMessage(error, "Could not answer the start"));
        // It no longer waits either way: main took it out before starting.
        onAnswered();
      })
      .finally(() => setBusy(false));
  };
  return (
    <SpecialistApproval
      title={start.title}
      specialist={start}
      asker={conductorName}
      busy={busy}
      onAnswer={answer}
    />
  );
}

/** A chain's step on a specialist that asks before starting (FE-223). */
function PaidStepApproval({
  chain,
  project,
}: {
  chain: ChainInfo;
  project: string;
}) {
  const put = useConductorChains((state) => state.put);
  const [busy, setBusy] = useState(false);
  const index = chain.waiting?.step;
  const step = index !== undefined ? chain.steps[index] : undefined;
  const answer = (allow: boolean) => {
    const api = window.desktop?.conductors.chains;
    if (!api) return;
    setBusy(true);
    void api
      .approvePaidStep(project, chain.chainId, allow)
      .then(put)
      .catch((error: unknown) =>
        notify("error", ipcMessage(error, "Could not answer the step")),
      )
      .finally(() => setBusy(false));
  };
  return (
    <SpecialistApproval
      title={step?.title ?? chain.title}
      specialist={chain.paidStep}
      asker={null}
      busy={busy}
      onAnswer={answer}
      denyStops
    />
  );
}

/**
 * The card a specialist that asks before starting waits on (FE-223): the
 * permission card's shell and answers, naming the specialist, its model,
 * the session's title and why it asks.
 */
function SpecialistApproval({
  title,
  specialist,
  asker,
  busy,
  onAnswer,
  denyStops = false,
}: {
  title: string;
  /** Null for a chain saved before FE-223, which never kept it. */
  specialist: PaidSpecialist | null;
  /** Who asks, for a session's card; null for a chain's step. */
  asker: string | null;
  busy: boolean;
  onAnswer: (allow: boolean) => void;
  /** Deny stops the chain the step belongs to. */
  denyStops?: boolean;
}) {
  const reason = denyStops
    ? "This step spends paid credits. Deny stops the chain."
    : `${asker ?? "The conductor"} asks to start it, and it spends paid credits.`;
  return (
    <section
      aria-label="Approve the specialist's start"
      className={PERMISSION_CARD}
    >
      <div className="flex min-w-0 flex-col gap-0.5">
        <h3 className="flex min-w-0 items-start gap-2 text-[length:calc(14px*var(--lw-font-scale,1))] leading-snug font-medium text-pretty">
          <HugeiconsIcon
            icon={SquareUnlock02Icon}
            className="text-tone-amber mt-[0.2em] size-4 shrink-0"
            strokeWidth={1.8}
            aria-hidden="true"
          />
          <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
            Start “{title}”?
          </span>
        </h3>
        <p className="text-muted-foreground ps-6 text-[length:calc(13px*var(--lw-font-scale,1))]">
          {reason}
        </p>
      </div>
      {specialist && (
        <dl className="flex min-w-0 flex-wrap gap-x-5 gap-y-1 ps-6 text-[length:calc(13px*var(--lw-font-scale,1))]">
          <div className="flex min-w-0 gap-1.5">
            <dt className="text-muted-foreground">Specialist</dt>
            <dd className="min-w-0 truncate font-medium">
              {specialist.specialist}
            </dd>
          </div>
          <div className="flex min-w-0 gap-1.5">
            <dt className="text-muted-foreground">Model</dt>
            <dd className="min-w-0 truncate">
              {AGENT_LABELS[specialist.agent]}{" "}
              {modelName(specialist.model) ?? specialist.model}
            </dd>
          </div>
        </dl>
      )}
      <div className="flex flex-wrap items-center justify-end gap-1.5">
        <Button
          size="sm"
          variant="secondary"
          className={PERMISSION_PILL}
          disabled={busy}
          onClick={() => onAnswer(false)}
        >
          Deny
        </Button>
        <Button
          size="sm"
          className={PERMISSION_PILL}
          disabled={busy}
          onClick={() => onAnswer(true)}
        >
          Allow
        </Button>
      </div>
    </section>
  );
}
