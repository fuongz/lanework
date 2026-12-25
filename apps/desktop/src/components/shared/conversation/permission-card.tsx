import {
  ArrowDown01Icon,
  ArrowRight01Icon,
  ArrowUp01Icon,
  Cancel01Icon,
  GitCommitIcon,
  SquareUnlock02Icon,
  Tick02Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { displayCommand, gitTitle } from "#/../shared/command-display";
import {
  ANSWER_MAX,
  type AskQuestion,
  PERMISSION_COPY,
  type PermissionAnswer,
  type PermissionRequest,
} from "#/../shared/conversation";
import { maskToolNames } from "#/../shared/tool-names";
import { PermissionAlwaysAllow } from "#/components/features/conversation/permission-always-allow";
import logo from "#/components/shared/common/lanework-logo.png";
import { laneworkPrompt } from "#/components/shared/conversation/lanework-prompt";
import {
  CommandBlock,
  CopyCommand,
} from "#/components/shared/conversation/permission-card.command";
import { JsonCode } from "#/components/shared/conversation/permission-card.json-code";
import { LanePromptBody } from "#/components/shared/conversation/permission-card.lanework";
import { Button } from "#/components/ui/button";
import { useBroadcast } from "#/hooks/use-broadcast";
import { readProjectRoots } from "#/hooks/use-project-folders";
import { canBeRule, seededAskFor, seededReason } from "#/lib/permission-rules";
import { cn } from "#/lib/utils";
import { ToolName } from "./tool-name";

/** Both cards' shell: a white card lifted by a soft, wide shadow. */
export const PERMISSION_CARD =
  "bg-card border-border/70 flex flex-col gap-3 rounded-2xl border px-4 pt-3.5 pb-3 shadow-[0_1px_2px_rgb(0_0_0/0.04),0_8px_24px_-6px_rgb(0_0_0/0.10)]";

/** Both cards' answers: round pills. */
export const PERMISSION_PILL =
  "h-8 min-w-20 rounded-full px-5 text-[length:calc(13px*var(--lw-font-scale,1))]";

/**
 * What the stack says beside the title (its first line): how many wait, and
 * its Show all. Nothing for a lone request.
 */
function Pending({ children }: { children: ReactNode }) {
  if (!children) return null;
  return (
    <span className="text-muted-foreground flex shrink-0 items-center gap-2 text-xs leading-[19.25px] font-normal whitespace-nowrap tabular-nums">
      {children}
    </span>
  );
}

/**
 * The CLI asked to use a tool and is waiting for an answer.
 *
 * Shows what it would do, its input on demand, and the answers: Allow, Allow
 * and switch the session's mode when the CLI offers it, or Deny.
 */
export function PermissionCard({
  request,
  agent = "Claude",
  onAnswer,
  inputOpen = true,
  pending,
  project = null,
  conductor = null,
  conversation = null,
}: {
  request: PermissionRequest;
  /** Who asks, by name: Claude, Codex or OpenCode. */
  agent?: string;
  onAnswer: (id: string, answer: PermissionAnswer) => Promise<void>;
  /** Whether a tool's Input shows until the user opens or closes it. */
  inputOpen?: boolean;
  /** The stack's count and Show all, by the title; none for one request. */
  pending?: ReactNode;
  /** The project's key: "Always allow…" saves its rule there (FE-165). */
  project?: string | null;
  /** The conductor whose conversation this is, for "Only for this conductor". */
  conductor?: string | null;
  /** The conversation this card belongs to: where a `git add` is previewed. */
  conversation?: string | null;
}) {
  if (request.questions)
    return (
      <QuestionCard
        id={request.id}
        agent={agent}
        questions={request.questions}
        onAnswer={onAnswer}
        pending={pending}
      />
    );
  return (
    <ToolPermissionCard
      request={request}
      agent={agent}
      onAnswer={onAnswer}
      inputOpen={inputOpen}
      pending={pending}
      project={project}
      conductor={conductor}
      conversation={conversation}
    />
  );
}

/** A Bash request's `command`, or null when the input holds none. */
function bashCommand(input: string): string | null {
  try {
    const parsed: unknown = JSON.parse(input);
    const command =
      parsed && typeof parsed === "object"
        ? (parsed as { command?: unknown }).command
        : null;
    return typeof command === "string" && command !== "" ? command : null;
  } catch {
    return null;
  }
}

function ToolPermissionCard({
  request,
  agent,
  onAnswer,
  inputOpen,
  pending,
  project,
  conductor,
  conversation,
}: {
  request: PermissionRequest;
  agent: string;
  onAnswer: (id: string, answer: PermissionAnswer) => Promise<void>;
  inputOpen: boolean;
  pending: ReactNode;
  project: string | null;
  conductor: string | null;
  conversation: string | null;
}) {
  // The Input follows `inputOpen` (open alone, closed in a stack) until the
  // user opens or closes it; then it stays as they left it. A Bash command
  // shown readably (FE-235) keeps its raw JSON closed: one click away.
  const [chosen, setChosen] = useState<boolean | null>(null);
  const { maskText } = useBroadcast();
  // FE-176: an agent may call a tool before loading its schema (a deferred
  // MCP tool, same turn as its ToolSearch), so the CLI asks with an empty
  // input. Said in words, not as a bare `{}`.
  const bare = /^\s*(\{\s*\})?\s*$/.test(request.input);
  const [busy, setBusy] = useState(false);
  const answer = (value: PermissionAnswer) => {
    setBusy(true);
    void onAnswer(request.id, value).finally(() => setBusy(false));
  };

  // "Always allow…" (FE-165): offered for the tools a rule can name, and
  // refused, with its reason, when a built-in Ask rule covers this request.
  const [always, setAlways] = useState(false);
  const ruleable = project !== null && canBeRule(request.tool);
  // Only the rule about paths outside the checkout needs the checkout: read
  // once, for Edit and Write, never on a timer.
  const [checkout, setCheckout] = useState<string | null>(null);
  const needsCheckout =
    ruleable && (request.tool === "Edit" || request.tool === "Write");
  useEffect(() => {
    if (!needsCheckout) return;
    let gone = false;
    void readProjectRoots(project).then((roots) => {
      if (!gone) setCheckout(roots.primary);
    });
    return () => {
      gone = true;
    };
  }, [needsCheckout, project]);
  const blocked = useMemo(
    () =>
      ruleable ? seededAskFor(request.tool, request.input, checkout) : null,
    [ruleable, request.tool, request.input, checkout],
  );
  // A line cut from the JSON (an MCP tool's first argument) says nothing the
  // Input does not: only a readable summary shows under the title.
  const summary = /^\s*["{[]/.test(request.summary ?? "")
    ? null
    : request.summary;
  // FE-235: Claude Code's Bash command, readable. Display only: the raw
  // Input below stays as it was.
  const command = useMemo(
    () =>
      agent === "Claude" && request.tool === "Bash"
        ? bashCommand(request.input)
        : null,
    [agent, request.tool, request.input],
  );
  // A git command reads as what it does ("Add, commit and push"), under a git
  // icon; the full command is in the block below, so no subtitle repeats it.
  const git = useMemo(() => {
    if (command === null) return null;
    const shown = displayCommand(command);
    return shown.ok ? gitTitle(shown.steps) : null;
  }, [command]);
  // FE-237: one of Lanework's own tools, readable; same rules as the command.
  const lane = useMemo(
    () =>
      agent === "Claude" ? laneworkPrompt(request.tool, request.input) : null,
    [agent, request.tool, request.input],
  );
  const open = chosen ?? (command !== null || lane ? false : inputOpen);
  const card = (
    <section
      aria-label={`Permission for ${request.tool}`}
      className={PERMISSION_CARD}
    >
      {/* The question card's shell (AskUserQuestion): a title, its detail,
          then the answers at the bottom right. */}
      <div className="flex min-w-0 flex-col gap-0.5">
        <h3 className="flex min-w-0 items-start gap-2 text-[length:calc(14px*var(--lw-font-scale,1))] leading-snug font-medium text-pretty">
          {lane ? (
            <img
              src={logo}
              alt=""
              className="mt-[0.2em] size-4 shrink-0 rounded-[4px]"
            />
          ) : (
            <HugeiconsIcon
              icon={git ? GitCommitIcon : SquareUnlock02Icon}
              className="text-tone-amber mt-[0.2em] size-4 shrink-0"
              strokeWidth={1.8}
              aria-hidden="true"
            />
          )}
          <span className="min-w-0 flex-1">
            {lane?.title ?? git ?? (
              <>
                {agent} wants to use <ToolName tool={request.tool} />
              </>
            )}
          </span>
          {command !== null && (
            <CopyCommand
              command={command}
              className="-my-1 shrink-0 self-center"
            />
          )}
          {lane && (
            <CopyCommand
              command={request.input}
              tip="Copy the raw input"
              className="-my-1 shrink-0 self-center"
            />
          )}
          <Pending>{pending}</Pending>
        </h3>
        {(bare || summary) && !git && !lane && (
          <p className="text-muted-foreground ps-6 text-[length:calc(13px*var(--lw-font-scale,1))] [overflow-wrap:anywhere]">
            {bare ? "Called with no arguments." : maskText(summary ?? "")}
          </p>
        )}
      </div>
      {command !== null && (
        <CommandBlock
          command={command}
          source={
            project && conversation
              ? { project, conversation, requestId: request.id }
              : null
          }
        />
      )}
      {lane && <LanePromptBody prompt={lane} />}
      {open && (
        <pre className="bg-foreground/[0.04] max-h-64 overflow-auto rounded-lg p-3 font-mono text-[length:calc(11px*var(--lw-font-scale,1))] leading-relaxed whitespace-pre-wrap break-all">
          <code>
            {bare ? (
              "No arguments."
            ) : (
              <JsonCode text={maskText(request.input)} />
            )}
          </code>
        </pre>
      )}
      {always && project && (
        <PermissionAlwaysAllow
          project={project}
          tool={request.tool}
          input={request.input}
          conductor={conductor}
          onAllow={() => onAnswer(request.id, { behavior: "allow" })}
          onCancel={() => setAlways(false)}
        />
      )}
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setChosen(!open)}
          className="text-muted-foreground hover:text-foreground flex items-center gap-1 text-xs transition-colors"
        >
          <HugeiconsIcon
            icon={ArrowRight01Icon}
            className={cn(
              "size-3 transition-transform motion-reduce:transition-none",
              open && "rotate-90",
            )}
            strokeWidth={2}
            aria-hidden="true"
          />
          Input
        </button>
        <div className="ml-auto flex flex-wrap items-center justify-end gap-1.5">
          {/* Not to be pressed here: hidden, the tray below says why. */}
          {ruleable && blocked === null && (
            <Button
              size="sm"
              variant="ghost"
              className={PERMISSION_PILL}
              aria-expanded={always}
              disabled={busy}
              onClick={() => setAlways(!always)}
            >
              Always allow…
            </Button>
          )}
          {request.suggestMode && (
            <Button
              size="sm"
              variant="outline"
              className={PERMISSION_PILL}
              disabled={busy}
              onClick={() =>
                answer({
                  behavior: "allow",
                  mode: request.suggestMode ?? undefined,
                })
              }
            >
              Allow and switch to {PERMISSION_COPY[request.suggestMode].label}
            </Button>
          )}
          <span className="flex shrink-0 items-center gap-1.5">
            <Button
              size="sm"
              // Muted: the quiet answer beside Allow.
              variant="secondary"
              className={PERMISSION_PILL}
              disabled={busy}
              onClick={() => answer({ behavior: "deny" })}
            >
              Deny
            </Button>
            <Button
              size="sm"
              className={PERMISSION_PILL}
              disabled={busy}
              onClick={() => answer({ behavior: "allow" })}
            >
              Allow
            </Button>
          </span>
        </div>
      </div>
    </section>
  );
  if (!blocked) return card;
  // Why Always allow is off: on a tray under the card, not inside it.
  return (
    <div className="bg-muted/70 flex flex-col rounded-2xl dark:bg-foreground/[0.05]">
      {card}
      <p
        id={`${request.id}-always`}
        className="text-muted-foreground px-4 pt-2 pb-2.5 text-xs leading-relaxed"
      >
        Always allow is unavailable here. {maskToolNames(seededReason(blocked))}
      </p>
    </div>
  );
}

interface Picked {
  options: string[];
  other: string;
}

const NOTHING: Picked = { options: [], other: "" };

/** What a question's pick says back to Claude, or "" for none. */
function said(picked: Picked): string {
  const other = picked.other.trim();
  return [...picked.options, ...(other ? [other] : [])].join(", ");
}

/**
 * `AskUserQuestion`: Claude asks before acting.
 *
 * One question at a time: its options, "Something else…", and Skip or
 * Continue. The last Continue sends every answer at once; × (or skipping them
 * all) says no.
 */
function QuestionCard({
  id,
  agent,
  questions,
  onAnswer,
  pending,
}: {
  id: string;
  agent: string;
  questions: AskQuestion[];
  onAnswer: (id: string, answer: PermissionAnswer) => Promise<void>;
  pending: ReactNode;
}) {
  const [index, setIndex] = useState(0);
  const [picks, setPicks] = useState<Picked[]>(() =>
    questions.map(() => NOTHING),
  );
  const [busy, setBusy] = useState(false);
  const question = questions[index] ?? questions[0];
  const picked = picks[index] ?? NOTHING;
  const last = index === questions.length - 1;

  const set = (next: Picked) =>
    setPicks((previous) =>
      previous.map((entry, at) => (at === index ? next : entry)),
    );
  const toggle = (label: string) => {
    if (!question.multiSelect) {
      set({ options: [label], other: "" });
      return;
    }
    set({
      ...picked,
      options: picked.options.includes(label)
        ? picked.options.filter((entry) => entry !== label)
        : [...picked.options, label],
    });
  };

  const submit = (final: Picked[]) => {
    const answers: Record<string, string> = {};
    questions.forEach((entry, at) => {
      const text = said(final[at] ?? NOTHING);
      if (text) answers[entry.question] = text;
    });
    setBusy(true);
    void onAnswer(
      id,
      Object.keys(answers).length
        ? { behavior: "allow", answers }
        : { behavior: "deny", message: "The user skipped the questions." },
    ).finally(() => setBusy(false));
  };
  const next = (final: Picked[]) => {
    if (last) submit(final);
    else setIndex(index + 1);
  };

  return (
    <section
      aria-label={`${agent} asks: ${question.question}`}
      className={PERMISSION_CARD}
    >
      <div className="flex min-w-0 items-start gap-3">
        <h3 className="min-w-0 flex-1 text-[length:calc(14px*var(--lw-font-scale,1))] leading-snug font-medium text-pretty">
          {question.question}
        </h3>
        <Pending>{pending}</Pending>
        <button
          type="button"
          aria-label="Dismiss the questions"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            void onAnswer(id, {
              behavior: "deny",
              message: "The user dismissed the questions.",
            }).finally(() => setBusy(false));
          }}
          className="text-muted-foreground hover:text-foreground hover:bg-foreground/[0.06] -mt-0.5 -mr-1 flex size-6 shrink-0 items-center justify-center rounded-md transition-colors"
        >
          <HugeiconsIcon
            icon={Cancel01Icon}
            className="size-3.5"
            strokeWidth={2}
          />
        </button>
      </div>

      {/* Toggle buttons in a fieldset: a pick is one press, and a question
          that takes several takes several presses. */}
      <fieldset
        aria-label={question.header || question.question}
        className="-mx-1.5 flex min-w-0 flex-col gap-0.5"
      >
        {question.options.map((option) => {
          const on = picked.options.includes(option.label);
          return (
            <button
              key={option.label}
              type="button"
              aria-pressed={on}
              disabled={busy}
              onClick={() => toggle(option.label)}
              className="hover:bg-foreground/[0.05] flex min-w-0 items-start gap-2.5 rounded-lg px-1.5 py-1.5 text-left transition-colors"
            >
              <span
                aria-hidden="true"
                className={cn(
                  "mt-0.5 flex size-4 shrink-0 items-center justify-center border transition-colors",
                  question.multiSelect ? "rounded-[5px]" : "rounded-full",
                  // `primary`, like the app's own radio and checkbox fill
                  // (components/ui): a board tone reads as a second accent
                  // beside the neutral Continue.
                  on
                    ? "border-primary bg-primary text-primary-foreground"
                    : "border-foreground/25",
                )}
              >
                {on &&
                  (question.multiSelect ? (
                    <HugeiconsIcon
                      icon={Tick02Icon}
                      className="size-3"
                      strokeWidth={2.5}
                    />
                  ) : (
                    <span className="bg-primary-foreground size-1.5 rounded-full" />
                  ))}
              </span>
              <span className="flex min-w-0 flex-col gap-0.5">
                <span className="text-[length:calc(13px*var(--lw-font-scale,1))]">
                  {option.label}
                </span>
                {option.description && (
                  <span className="text-muted-foreground text-xs leading-snug">
                    {option.description}
                  </span>
                )}
              </span>
            </button>
          );
        })}
      </fieldset>

      <input
        value={picked.other}
        disabled={busy}
        onChange={(event) =>
          set({
            options: question.multiSelect ? picked.options : [],
            other: event.target.value,
          })
        }
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.nativeEvent.isComposing) {
            event.preventDefault();
            if (said(picked)) next(picks);
          }
        }}
        maxLength={ANSWER_MAX}
        placeholder="Something else…"
        aria-label="Something else"
        className="placeholder:text-muted-foreground bg-transparent px-0 text-[length:calc(13px*var(--lw-font-scale,1))] outline-none"
      />

      <div className="flex items-center gap-1.5">
        {questions.length > 1 && (
          <div className="text-muted-foreground flex items-center gap-0.5 text-xs tabular-nums">
            <button
              type="button"
              aria-label="Previous question"
              disabled={index === 0}
              onClick={() => setIndex(index - 1)}
              className="hover:text-foreground flex size-5 items-center justify-center rounded transition-colors disabled:opacity-40"
            >
              <HugeiconsIcon
                icon={ArrowUp01Icon}
                className="size-3.5"
                strokeWidth={2}
              />
            </button>
            <span>
              {index + 1}/{questions.length}
            </span>
            <button
              type="button"
              aria-label="Next question"
              disabled={last}
              onClick={() => setIndex(index + 1)}
              className="hover:text-foreground flex size-5 items-center justify-center rounded transition-colors disabled:opacity-40"
            >
              <HugeiconsIcon
                icon={ArrowDown01Icon}
                className="size-3.5"
                strokeWidth={2}
              />
            </button>
          </div>
        )}
        <span className="ml-auto" />
        <Button
          size="sm"
          variant="secondary"
          className={PERMISSION_PILL}
          disabled={busy}
          onClick={() => {
            const final = picks.map((entry, at) =>
              at === index ? NOTHING : entry,
            );
            setPicks(final);
            next(final);
          }}
        >
          Skip
        </Button>
        <Button
          size="sm"
          className={PERMISSION_PILL}
          disabled={busy || !said(picked)}
          onClick={() => next(picks)}
        >
          Continue
        </Button>
      </div>
    </section>
  );
}
