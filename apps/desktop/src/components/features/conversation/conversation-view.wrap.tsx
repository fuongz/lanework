import {
  Cancel01Icon,
  InformationCircleIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type {
  ComposerSettings,
  OutgoingAttachment,
  Turn,
} from "#/../shared/conversation";
import type { TeamLead } from "#/../shared/orchestration";
import type { AgentSession } from "#/../shared/terminal";
import { tokenText } from "#/components/shared/agents/facts.utils";
import {
  conductorFirstTurn,
  startConversation,
} from "#/components/shared/conversation/start-conversation";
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
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "#/components/ui/dialog";
import { Textarea } from "#/components/ui/textarea";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "#/components/ui/tooltip";
import { readProjectRoots } from "#/hooks/use-project-folders";
import { ipcMessage } from "#/lib/ipc-error";
import {
  HANDOFF_MAX,
  parseHandoff,
  readConductorEnvelope,
  wrapUpPrompt,
} from "#/lib/orchestration-prompt";
import { useAgentSessions } from "#/stores/agent-sessions";
import { useChatEngines } from "#/stores/chat-engines";
import { withLiveContext } from "#/stores/conductor-context";
import { useContextCost } from "#/stores/context-cost";

/** The first message of the conversation a handoff starts. */
const CONTINUE_REQUEST = "Continue from the handoff.";

type WrapPhase =
  | { kind: "idle" }
  /** The wrap-up turn went out: its envelope id, to find its reply by. */
  | { kind: "waiting"; envelope: string }
  /** The reply's handoff, in the dialog to be edited. */
  | { kind: "review"; handoff: string }
  | { kind: "starting"; handoff: string };

/** The text of the assistant turns after the user turn at `at`, joined. */
function replyAfter(
  turns: readonly Turn[],
  at: number,
): { text: string; open: boolean } | null {
  const parts: string[] = [];
  let open = false;
  let any = false;
  for (const turn of turns.slice(at + 1)) {
    if (turn.role === "user") break;
    if (turn.role !== "assistant") continue;
    any = true;
    if (turn.open) open = true;
    for (const block of turn.blocks)
      if (block.type === "text") parts.push(block.text);
  }
  return any ? { text: parts.join("\n"), open } : null;
}

/** How long a sent wrap-up may take to show as a turn before it counts as failed. */
const WRAP_START_MS = 20_000;

/**
 * Wrap up and start fresh (FE-178): the conductor is asked for a handoff
 * ({@link wrapUpPrompt}); once its reply is in, the handoff opens in a
 * dialog to edit; Start fresh moves this conversation under Sessions, as
 * Reset conversation does, and starts the conductor's next one from it.
 *
 * A reply with no handoff says so and keeps the conversation.
 *
 * @returns `start` for the notice, `/wrap` and the rail's ask, whether a
 * wrap-up is under way, and the dialog to draw.
 */
export function useWrapUp({
  slug,
  project,
  id,
  conductor,
  session,
  settings,
  turns,
  working,
  send,
  onError,
}: {
  slug: string;
  project: string | null;
  id: string;
  conductor: TeamLead | null;
  /** This conversation as the rail lists it, once listed. */
  session: AgentSession | undefined;
  /** What the next conversation starts on: this one's settings. */
  settings: ComposerSettings | null;
  turns: readonly Turn[];
  working: boolean;
  /** The page's send: a conductor envelope goes as it is. */
  send: (
    text: string,
    attachments: OutgoingAttachment[],
    names: { name: string; image: boolean }[],
  ) => Promise<boolean>;
  onError: (message: string | null) => void;
}) {
  const navigate = useNavigate();
  const releaseConductor = useAgentSessions((state) => state.releaseConductor);
  const refreshChats = useChatEngines((state) => state.refresh);
  const [phase, setPhase] = useState<WrapPhase>({ kind: "idle" });
  const [error, setError] = useState<string | null>(null);

  const start = async () => {
    if (!project || !conductor || phase.kind !== "idle") return;
    onError(null);
    if (working) {
      onError(
        `${conductor.name} is still answering. Wrap up once its turn ends.`,
      );
      return;
    }
    const [live, roots] = await Promise.all([
      withLiveContext(project, conductor),
      readProjectRoots(project),
    ]);
    const prompt = wrapUpPrompt(live, roots.primary, roots.others);
    const envelope = readConductorEnvelope(prompt)?.id ?? null;
    if (!envelope) return;
    setPhase({ kind: "waiting", envelope });
    if (!(await send(prompt, [], []))) setPhase({ kind: "idle" });
  };

  // The reply, once its turn is over: its handoff, or why there is none.
  useEffect(() => {
    if (phase.kind !== "waiting" || working) return;
    const at = turns.findIndex(
      (turn) =>
        turn.role === "user" &&
        readConductorEnvelope(turn.text)?.id === phase.envelope,
    );
    if (at === -1) {
      // NOTE: A send the engine took but then failed (a sign-in error, a
      // dead process) never shows the turn, and nothing else ends the wait.
      const timer = setTimeout(() => {
        setPhase({ kind: "idle" });
        onError(
          `The wrap-up did not start. ${conductor?.name ?? "The conductor"} may need attention; try again.`,
        );
      }, WRAP_START_MS);
      return () => clearTimeout(timer);
    }
    const reply = replyAfter(turns, at);
    if (!reply || reply.open) return;
    const handoff = parseHandoff(reply.text);
    if (handoff) {
      setError(null);
      setPhase({ kind: "review", handoff });
    } else {
      setPhase({ kind: "idle" });
      onError(
        `${conductor?.name ?? "The conductor"} replied without a handoff. This conversation is kept; try again or use /clear.`,
      );
    }
  }, [phase, working, turns, conductor, onError]);

  // Asked from the conductor rail's menu: taken once this page can.
  const takeWrap = useContextCost((state) => state.takeWrap);
  const asked = useContextCost((state) => Boolean(state.wrapAsked[id]));
  const startRef = useRef(start);
  useLayoutEffect(() => {
    startRef.current = start;
  });
  const ready = Boolean(project && conductor && settings);
  useEffect(() => {
    if (asked && ready && takeWrap(id)) void startRef.current();
  }, [asked, ready, takeWrap, id]);

  const startFresh = async (handoff: string) => {
    if (!project || !conductor || !settings) return;
    setPhase({ kind: "starting", handoff });
    setError(null);
    try {
      if (!session) throw new Error("This conversation is not listed yet.");
      const text = await conductorFirstTurn(
        project,
        conductor,
        CONTINUE_REQUEST,
        settings,
        handoff,
      );
      // As Reset conversation: this one stops and moves under Sessions.
      await window.desktop?.conversation
        .close(project, id)
        .catch(() => {})
        .finally(() => void refreshChats(project));
      await releaseConductor(project, session);
      const conversation = await startConversation({
        slug,
        project,
        text,
        settings,
        conductor,
      });
      setPhase({ kind: "idle" });
      void navigate({
        to: "/w/$slug/agents/chat/$conversation",
        params: { slug, conversation },
        replace: true,
      });
    } catch (failure) {
      setPhase({ kind: "review", handoff });
      setError(ipcMessage(failure, "Could not start a fresh conversation."));
    }
  };

  const reviewing = phase.kind === "review" || phase.kind === "starting";
  const dialog = (
    <HandoffDialog
      key={reviewing ? "open" : "shut"}
      open={reviewing}
      name={conductor?.name ?? "The conductor"}
      handoff={reviewing ? phase.handoff : ""}
      busy={phase.kind === "starting"}
      error={error}
      onCancel={() => {
        setError(null);
        setPhase({ kind: "idle" });
      }}
      onStart={(handoff) => void startFresh(handoff)}
    />
  );

  return {
    start: () => void start(),
    /** A wrap-up was asked for and its handoff is not settled yet. */
    busy: phase.kind !== "idle",
    dialog,
  };
}

/** The handoff, editable, before the fresh conversation starts from it. */
function HandoffDialog({
  open,
  name,
  handoff,
  busy,
  error,
  onCancel,
  onStart,
}: {
  open: boolean;
  name: string;
  handoff: string;
  busy: boolean;
  error: string | null;
  onCancel: () => void;
  onStart: (handoff: string) => void;
}) {
  const [value, setValue] = useState(handoff);
  return (
    <Dialog open={open} onOpenChange={(next) => !next && !busy && onCancel()}>
      <DialogContent className="sm:max-w-lg">
        <form
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (value.trim()) onStart(value.trim());
          }}
        >
          <DialogHeader>
            <DialogTitle>Start fresh from this handoff?</DialogTitle>
            <DialogDescription>
              {`This conversation moves under Sessions. ${name} starts a new one from the handoff below. Edit it if you like.`}
            </DialogDescription>
          </DialogHeader>
          <Textarea
            autoFocus
            aria-label="Handoff"
            value={value}
            maxLength={HANDOFF_MAX}
            rows={10}
            className="max-h-[50vh] text-[length:calc(13px*var(--lw-font-scale,1))]"
            onChange={(event) => setValue(event.target.value)}
          />
          {error && (
            <p role="alert" className="text-destructive text-xs">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={onCancel}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={busy || !value.trim()}>
              {busy ? "Starting…" : "Start fresh"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Short ear summary for {@link ContextCostNotice} (FE-232/D7). */
function contextCostShort(tokens: number, fresh: number): string {
  const ratio = fresh > 0 ? Math.round(tokens / fresh) : 0;
  return ratio >= 2
    ? `Context ~${tokenText(tokens)} tokens, a fresh start ~${ratio}× cheaper`
    : `Context ~${tokenText(tokens)} tokens, a fresh start ~${tokenText(fresh)}`;
}

/**
 * The context cost notice (FE-178, FE-232/D4): one row in the composer's ear
 * on a conductor's long conversation, with Wrap up and start fresh, dismissed
 * for this conversation until it grows another step.
 */
export function ContextCostNotice({
  tokens,
  fresh,
  note,
  busy,
  onWrap,
  onDismiss,
}: {
  tokens: number;
  fresh: number;
  note: string;
  busy: boolean;
  onWrap: () => void;
  onDismiss: () => void;
}) {
  const [confirmOpen, setConfirmOpen] = useState(false);
  const short = contextCostShort(tokens, fresh);
  return (
    <div role="status" className="flex h-6 min-w-0 items-center gap-1">
      <Tooltip>
        <TooltipTrigger
          render={
            <button
              type="button"
              disabled={busy}
              onClick={() => setConfirmOpen(true)}
              className="hover:text-foreground focus-visible:outline-ring flex h-6 min-w-0 flex-1 items-center gap-2 rounded-sm text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 disabled:pointer-events-none disabled:opacity-50"
            />
          }
        >
          <HugeiconsIcon
            icon={InformationCircleIcon}
            className="text-tone-blue size-3.5 shrink-0"
            strokeWidth={1.8}
            aria-hidden="true"
          />
          <span className="min-w-0 flex-1 truncate">{short}</span>
          {busy && <span className="shrink-0">Wrapping up…</span>}
        </TooltipTrigger>
        <TooltipContent className="text-pretty">{note}</TooltipContent>
      </Tooltip>
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label="Dismiss"
              onClick={onDismiss}
              className="text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground dark:hover:bg-foreground/[0.08] -me-0.5 shrink-0"
            />
          }
        >
          <HugeiconsIcon
            icon={Cancel01Icon}
            className="size-3"
            strokeWidth={1.8}
            aria-hidden="true"
          />
        </TooltipTrigger>
        <TooltipContent>Dismiss</TooltipContent>
      </Tooltip>
      <Dialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>Wrap up and start fresh?</DialogTitle>
            <DialogDescription>{note}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              type="button"
              variant="ghost"
              onClick={() => setConfirmOpen(false)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              disabled={busy}
              onClick={() => {
                setConfirmOpen(false);
                onWrap();
              }}
            >
              Wrap up
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/**
 * Asks before switching a long conductor conversation's model (FE-178): the
 * new model reads none of the cache, so its first reply writes all of it.
 */
export function ModelSwitchDialog({
  tokens,
  onCancel,
  onSwitch,
}: {
  /** The context's size while asking; null keeps the dialog shut. */
  tokens: number | null;
  onCancel: () => void;
  onSwitch: () => void;
}) {
  return (
    <AlertDialog
      open={tokens !== null}
      onOpenChange={(next) => !next && onCancel()}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Switch model?</AlertDialogTitle>
          <AlertDialogDescription>
            {`Switching model rewrites the whole cache of about ${tokenText(tokens ?? 0)} tokens. Cheaper: start a session on that model for this work.`}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction onClick={onSwitch}>
            Switch anyway
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
