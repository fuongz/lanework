import { Collapsible } from "@base-ui/react/collapsible";
import {
  ArrowDown01Icon,
  ArrowRight01Icon,
  CommandLineIcon,
  File01Icon,
  Globe02Icon,
  Image01Icon,
  PencilEdit02Icon,
  Plug01Icon,
  Robot02Icon,
  Search01Icon,
  SentIcon,
  Wrench01Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react";
import {
  type MouseEvent,
  memo,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import type {
  ConversationAgent,
  ToolCall,
  ToolKind,
  ToolOutput,
} from "#/../shared/conversation";
import { maskToolNames } from "#/../shared/tool-names";
import { AgentMark } from "#/components/shared/agents/agent-mark";
import { ImageThumb } from "#/components/shared/common/markdown-body";
import { ImageViewerContext } from "#/components/shared/common/markdown-body.context";
import { OrbitSpinner } from "#/components/shared/common/orbit-spinner";
import {
  LaneworkBody,
  LaneworkLine,
} from "#/components/shared/conversation/lanework-row";
import { laneworkRow } from "#/components/shared/conversation/lanework-tools";
import {
  SubagentOpenLink,
  SubagentStatusIcon,
} from "#/components/shared/conversation/subagent-row";
import { ToolName } from "#/components/shared/conversation/tool-name";
import { FileTypeIcon } from "#/components/shared/diff/diff-icons";
import { Badge } from "#/components/ui/badge";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "#/components/ui/context-menu";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "#/components/ui/tooltip";
import { useBroadcast } from "#/hooks/use-broadcast";
import { useProjectKey } from "#/hooks/use-project-key";
import { commandProgram, commandText } from "#/lib/command-label";
import {
  baseName,
  formatDuration,
  groupTitle,
  isImagePath,
  mcpName,
} from "#/lib/conversation-format";
import { ipcMessage } from "#/lib/ipc-error";
import { type JsonTokenKind, jsonTokens, prettyJson } from "#/lib/json-tokens";
import { cn } from "#/lib/utils";
import { useSidePane } from "#/stores/side-pane";
import { WorkingText } from "./conversation-view.working-line";

const KIND_ICONS: Record<ToolKind, IconSvgElement> = {
  edit: PencilEdit02Icon,
  command: CommandLineIcon,
  read: File01Icon,
  search: Search01Icon,
  fetch: Globe02Icon,
  agent: Robot02Icon,
  message: SentIcon,
  mcp: Plug01Icon,
  other: Wrench01Icon,
};

/**
 * The timing a fold's open and close share.
 *
 * The panel's height eases between 0 and what Base UI measured (`auto` once
 * open, so a call opening inside a group still grows it), the calls fading
 * with it. Short, with a strong ease-out: height costs layout every frame,
 * and the reader is waiting on the rows.
 */
const EASE = "duration-200 ease-[cubic-bezier(0.23,1,0.32,1)]";
const PANEL = `h-(--collapsible-panel-height) overflow-hidden transition-[height,opacity] ${EASE} data-starting-style:h-0 data-starting-style:opacity-0 data-ending-style:h-0 data-ending-style:opacity-0 motion-reduce:transition-none`;
/**
 * The same panel, opening and closing at once. Used while the turn streams:
 * a height eased then costs layout on every frame of a page that is already
 * re-rendering per token, and the stream's own scroll-to-end follows it.
 */
const PANEL_AT_ONCE = "overflow-hidden";

/**
 * The clock, re-read about once a second while `active`; idle (no timer at
 * all) otherwise. The interval is cleared on unmount or when `active` ends.
 */
function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [active]);
  return now;
}

/** A duration, muted and tabular, that never takes room from the label. */
function Elapsed({ ms, className }: { ms: number; className?: string }) {
  return (
    <span
      className={cn(
        "text-muted-foreground shrink-0 text-xs tabular-nums",
        className,
      )}
    >
      {formatDuration(ms)}
    </span>
  );
}

/**
 * A group's wall time, once done: the earliest start to the latest end, else
 * the sum of the durations known; null when unknown.
 */
function groupElapsed(calls: ToolCall[]): number | null {
  let first = Number.POSITIVE_INFINITY;
  let last = Number.NEGATIVE_INFINITY;
  let sum = 0;
  let known = false;
  for (const call of calls) {
    const start = call.startedAt ? Date.parse(call.startedAt) : Number.NaN;
    if (!Number.isNaN(start)) first = Math.min(first, start);
    // Unanswered, it never ends (an aborted turn): left out.
    if (call.output !== null && call.durationMs !== null) {
      sum += call.durationMs;
      known = true;
      if (!Number.isNaN(start)) last = Math.max(last, start + call.durationMs);
    }
  }
  if (Number.isFinite(first) && Number.isFinite(last) && last >= first)
    return last - first;
  return known ? sum : null;
}

/** Each token kind's colour, light and dark. Punctuation stays muted. */
const JSON_TONE: Record<JsonTokenKind, string | undefined> = {
  key: "text-sky-600 dark:text-sky-300",
  string: "text-emerald-600 dark:text-emerald-300",
  number: "text-amber-600 dark:text-amber-300",
  literal: "text-violet-600 dark:text-violet-300",
  punctuation: "text-muted-foreground",
  plain: undefined,
};

/** JSON, coloured by token; any other text comes through as it is. */
function JsonCode({ text }: { text: string }) {
  const tokens = useMemo(() => jsonTokens(text), [text]);
  return (
    <code>
      {tokens.map((token, index) => (
        <span
          // biome-ignore lint/suspicious/noArrayIndexKey: tokens of one fixed text, never reordered.
          key={index}
          className={JSON_TONE[token.kind]}
        >
          {token.text}
        </span>
      ))}
    </code>
  );
}

/**
 * A call's output: pretty and coloured when it is JSON, as it came
 * otherwise. A failure keeps its plain red text.
 */
/**
 * "Show full output": reads a cut result whole from main
 * (`conversation.toolOutput`).
 */
function FullOutputButton({
  slug,
  conversation,
  call,
  onRead,
}: {
  slug: string;
  conversation: string;
  call: string;
  onRead: (output: ToolOutput) => void;
}) {
  const project = useProjectKey(slug);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const surface = window.desktop?.conversation;
  if (!project || !surface) return null;
  const read = () => {
    setBusy(true);
    setError(null);
    surface
      .toolOutput(project, conversation, call)
      .then(onRead)
      .catch((reason: unknown) =>
        setError(ipcMessage(reason, "Could not read the whole output.")),
      )
      .finally(() => setBusy(false));
  };
  return (
    <div className="flex items-center gap-2 font-sans">
      <button
        type="button"
        onClick={read}
        disabled={busy}
        aria-busy={busy}
        className="text-muted-foreground hover:text-foreground focus-visible:ring-ring/40 rounded-md px-1 text-xs font-medium transition-colors outline-none focus-visible:ring-2 disabled:pointer-events-none disabled:opacity-60"
      >
        {busy ? "Reading full output…" : "Show full output"}
      </button>
      {error && <span className="text-destructive text-xs">{error}</span>}
    </div>
  );
}

function OutputCode({ text, error }: { text: string; error: boolean }) {
  const { maskText } = useBroadcast();
  const masked = maskText(text);
  const pretty = useMemo(
    () => (error || !masked ? null : prettyJson(masked)),
    [masked, error],
  );
  if (pretty) return <JsonCode text={pretty} />;
  return <code>{masked || "(no output)"}</code>;
}

/**
 * The image a call made, else null: Codex's `image_gen` saves one and names
 * it in `filePath`. A read or an edit of an image is not one.
 */
function madeImage(call: ToolCall): string | null {
  return call.kind === "other" && !call.error && isImagePath(call.filePath)
    ? call.filePath
    : null;
}

/**
 * A file the call read or wrote: its icon and its path, mono.
 *
 * An image's chip opens the lightbox on Cmd/Ctrl-click, or from its context
 * menu, instead of folding the row; a plain click still folds it.
 */
function FileChip({ path }: { path: string }) {
  const view = useContext(ImageViewerContext);
  const image = isImagePath(path);
  const chip = (
    <Tooltip>
      <TooltipTrigger
        render={
          <span className="text-foreground/80 inline-flex min-w-0 items-center gap-1.5 font-mono text-[length:calc(12px*var(--lw-font-scale,1))]" />
        }
      >
        <FileTypeIcon path={path} className="size-3.5 shrink-0" />
        <span className="truncate">{path}</span>
      </TooltipTrigger>
      <TooltipContent className="break-all">{path}</TooltipContent>
    </Tooltip>
  );
  if (!image || !view) return chip;
  const onClick = (event: MouseEvent) => {
    if (!event.metaKey && !event.ctrlKey) return;
    event.preventDefault();
    event.stopPropagation();
    view(path);
  };
  return (
    <ContextMenu>
      <ContextMenuTrigger
        render={<span />}
        className="inline-flex min-w-0"
        onClick={onClick}
      >
        {chip}
      </ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem onClick={() => view(path)}>
          <HugeiconsIcon icon={Image01Icon} strokeWidth={1.8} />
          Open image
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}

/**
 * A `SendMessage` call's fields, out of its input (pretty JSON, maybe cut):
 * who it went to, its short title and the message. Null when it cannot be
 * read, and the row and panel show the input as any tool's.
 */
function sentMessage(
  call: ToolCall,
): { to: string; summary: string; message: string } | null {
  if (call.kind !== "message") return null;
  try {
    const input = JSON.parse(call.input) as Record<string, unknown>;
    const text = (value: unknown) => (typeof value === "string" ? value : "");
    return {
      to: text(input.to),
      summary: text(input.summary),
      message:
        typeof input.message === "string"
          ? input.message
          : JSON.stringify(input.message ?? "", null, 2),
    };
  } catch {
    return null;
  }
}

/**
 * A recipient as the row shows it: a sub-agent's id cut to 8 characters,
 * another Claude session (its socket, `uds:…`) by what it is, a name as is.
 */
function recipient(to: string): string {
  if (to.startsWith("uds:")) return "another Claude session";
  return /^a?[0-9a-f]{12,}$/i.test(to) ? to.slice(0, 8) : to;
}

/** What one row says after its icon: a command, `Read <file>`, a pattern. */
function CallLine({
  call,
  lanework,
}: {
  call: ToolCall;
  lanework: ReturnType<typeof laneworkRow>;
}) {
  const { maskText } = useBroadcast();
  if (lanework) return <LaneworkLine row={lanework} />;
  const sent = sentMessage(call);
  if (sent)
    return (
      <span className="flex min-w-0 items-center gap-2">
        <span className="shrink-0">Messaged</span>
        {sent.to && (
          <Tooltip>
            <TooltipTrigger
              render={
                <span
                  className={cn(
                    "text-foreground/80 shrink-0",
                    !sent.to.startsWith("uds:") &&
                      "font-mono text-[length:calc(12px*var(--lw-font-scale,1))]",
                  )}
                />
              }
            >
              {recipient(sent.to)}
            </TooltipTrigger>
            <TooltipContent className="break-all">{sent.to}</TooltipContent>
          </Tooltip>
        )}
        {(sent.summary || call.summary) && (
          <span className="text-muted-foreground min-w-0 truncate">
            {sent.summary || call.summary}
          </span>
        )}
      </span>
    );
  if ((call.kind === "read" || call.kind === "edit") && call.filePath)
    return (
      <span className="flex min-w-0 items-center gap-2">
        <span className="shrink-0">
          {call.kind === "read" ? "Read" : "Edited"}
        </span>
        <FileChip path={call.filePath} />
      </span>
    );
  if (call.kind === "command") {
    // `Ran rg`, as t3code labels it: the program, not the whole line. The
    // line is in the row's tooltip and its panel.
    const program = commandProgram(call.summary || "");
    if (program)
      return (
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="shrink-0">
            {call.output === null ? "Running" : "Ran"}
          </span>
          <span className="text-foreground/80 min-w-0 truncate font-mono text-[length:calc(12px*var(--lw-font-scale,1))]">
            {program}
          </span>
        </span>
      );
    return (
      <span className="min-w-0 truncate font-mono text-[length:calc(12px*var(--lw-font-scale,1))]">
        {call.summary ? maskText(commandText(call.summary)) : call.tool}
      </span>
    );
  }
  if (call.kind === "agent")
    return (
      <span className="min-w-0 truncate">
        {call.summary ? maskText(maskToolNames(call.summary)) : "Sub-agent"}
      </span>
    );
  const name =
    call.kind === "mcp" ? (
      <ToolName tool={call.tool} fallback={mcpName(call.tool)} />
    ) : call.kind === "search" ? (
      "Searched"
    ) : call.kind === "fetch" ? (
      "Fetched"
    ) : (
      call.tool
    );
  return (
    <span className="flex min-w-0 items-center gap-2">
      <span className="shrink-0">{name}</span>
      {call.summary && (
        <span className="text-muted-foreground min-w-0 truncate font-mono text-[length:calc(12px*var(--lw-font-scale,1))]">
          {maskToolNames(call.summary)}
        </span>
      )}
    </span>
  );
}

/**
 * One call: a row that opens its full input and output, mono.
 *
 * A sub-agent's row also links to its transcript.
 */
function CallRow({
  call,
  slug,
  conversation,
  atOnce,
  live,
  agent,
}: {
  call: ToolCall;
  slug: string;
  conversation: string;
  /** Which CLI ran it: Lanework's tool rows read for Claude Code (FE-236). */
  agent: ConversationAgent;
  /** The turn streams: open and close without easing the height. */
  atOnce: boolean;
  /** The group is the one still running: only then may an unanswered call tick. */
  live: boolean;
}) {
  const running = call.output === null;
  const { maskText } = useBroadcast();
  const image = madeImage(call);
  const sent = sentMessage(call);
  const lanework = useMemo(
    () => (agent === "claude" ? laneworkRow(call) : null),
    [agent, call],
  );
  // NOTE: Only a result longer than the read sends (`outputCut`) is read
  // whole, when asked: the chat never holds every long output at once.
  const [full, setFull] = useState<ToolOutput | null>(null);
  const now = useNow(live && running && call.startedAt !== null);
  const elapsed = running
    ? live && call.startedAt
      ? now - Date.parse(call.startedAt)
      : null
    : call.durationMs;
  const isAgent = call.kind === "agent";
  return (
    <Collapsible.Root
      render={<li />}
      className="relative flex min-w-0 flex-col"
    >
      {/* The tree's elbow into this row. */}
      <span
        aria-hidden="true"
        className="border-foreground/15 absolute top-0 -left-3 h-3 w-2.5 rounded-bl-md border-b border-l"
      />
      <div
        className={cn(
          "flex min-w-0 items-center gap-1",
          isAgent && "w-fit max-w-full",
        )}
      >
        <Tooltip>
          <TooltipTrigger
            render={
              <Collapsible.Trigger
                className={cn(
                  "hover:bg-foreground/[0.04] flex h-6 min-w-0 items-center rounded-md px-1.5 text-left text-[length:calc(13px*var(--lw-font-scale,1))] transition-colors",
                  isAgent ? "gap-2.5" : "flex-1 gap-2",
                  call.error ? "text-destructive" : "text-muted-foreground",
                  // Breathes, not shimmers: several calls may run at once.
                  running && "text-breathe",
                )}
              />
            }
          >
            {isAgent ? (
              <SubagentStatusIcon running={running} error={call.error} />
            ) : (
              <HugeiconsIcon
                icon={KIND_ICONS[call.kind]}
                className="size-3.5 shrink-0"
                strokeWidth={1.8}
                aria-hidden="true"
              />
            )}
            <CallLine call={call} lanework={lanework} />
            {call.filePath && call.kind !== "read" && call.kind !== "edit" && (
              <span className="shrink-0 text-xs">
                {baseName(call.filePath)}
              </span>
            )}
            {elapsed !== null && Number.isFinite(elapsed) && (
              <Elapsed
                ms={elapsed}
                className={isAgent ? undefined : "ms-auto"}
              />
            )}
          </TooltipTrigger>
          <TooltipContent className="max-w-md break-all">
            {call.kind === "command" && call.summary
              ? maskText(commandText(call.summary))
              : maskText(call.summary || call.tool)}
          </TooltipContent>
        </Tooltip>
        {isAgent && call.subagent && (
          <SubagentOpenLink
            slug={slug}
            conversation={conversation}
            subagent={call.subagent}
            agent={agent}
            title={call.summary || undefined}
          />
        )}
        {call.kind === "message" && call.subagent && (
          <button
            type="button"
            onClick={() => {
              if (agent === "antigravity") {
                useSidePane.getState().openConversation({
                  slug,
                  id: call.subagent ?? "",
                  title: sent?.summary || undefined,
                });
              } else {
                useSidePane.getState().openSubagent({
                  slug,
                  conversation,
                  sub: call.subagent ?? "",
                  agent,
                  title: sent?.summary || undefined,
                });
              }
            }}
            className="text-muted-foreground hover:text-foreground hover:bg-foreground/[0.06] shrink-0 rounded-md px-1.5 py-0.5 text-xs transition-colors"
          >
            Open
          </button>
        )}
      </div>
      <Collapsible.Panel className={atOnce ? PANEL_AT_ONCE : PANEL}>
        {/* Wide output scrolls inside its own box; the page never scrolls sideways. */}
        <div className="bg-foreground/[0.04] my-1 ms-6 flex max-h-96 flex-col gap-2 overflow-auto rounded-lg p-3 font-mono text-[length:calc(11px*var(--lw-font-scale,1))] leading-relaxed">
          {lanework && (
            <>
              <LaneworkBody row={lanework} />
              <div className="border-border border-t" />
              <p className="text-muted-foreground font-sans text-xs">Input</p>
            </>
          )}
          {sent ? (
            // A message reads as prose: who it went to, its title, its text.
            <div className="flex flex-col gap-1.5 font-sans text-[length:calc(12.5px*var(--lw-font-scale,1))] leading-relaxed">
              <p className="text-muted-foreground">
                To{" "}
                <span className="text-foreground font-mono text-[length:calc(11.5px*var(--lw-font-scale,1))]">
                  {sent.to || "?"}
                </span>
                {sent.summary && (
                  <>
                    {", "}
                    <span className="text-foreground font-medium">
                      {sent.summary}
                    </span>
                  </>
                )}
              </p>
              <p className="text-foreground/90 whitespace-pre-wrap break-words">
                {sent.message}
              </p>
            </div>
          ) : (
            <pre className="whitespace-pre-wrap break-all">
              {call.kind === "command" &&
              call.input &&
              !call.input.startsWith("{") ? (
                <code>{maskText(commandText(call.input))}</code>
              ) : (
                <JsonCode text={maskText(call.input || "{}")} />
              )}
            </pre>
          )}
          {call.output !== null && (
            <>
              <div className="border-border border-t" />
              {lanework && (
                <p className="text-muted-foreground font-sans text-xs">
                  Output
                </p>
              )}
              <pre
                className={cn(
                  "whitespace-pre-wrap break-all",
                  call.error && "text-destructive",
                )}
              >
                <OutputCode
                  text={full?.text ?? call.output}
                  error={call.error}
                />
              </pre>
              {call.outputCut && !full && (
                <FullOutputButton
                  slug={slug}
                  conversation={conversation}
                  call={call.id}
                  onRead={setFull}
                />
              )}
              {full?.cut && (
                <p className="text-muted-foreground font-sans text-xs">
                  Still longer than the chat shows: its end is left out.
                </p>
              )}
            </>
          )}
        </div>
        {/* Below the output's scroll box, so it is never cut by it. */}
        {image && (
          <div className="ms-6 mb-1">
            <ImageThumb
              path={image}
              alt={baseName(image)}
              fallback={null}
              className="max-h-64"
            />
          </div>
        )}
      </Collapsible.Panel>
    </Collapsible.Root>
  );
}

/** A turn's row of work, at it or done: one height, so neither moves the chat. */
const WORK_ROW =
  "group/tools text-muted-foreground hover:text-foreground flex h-7 min-w-0 items-center gap-2 self-start rounded-md text-left text-[length:calc(13px*var(--lw-font-scale,1))] transition-colors";

/**
 * A turn at work after its last words, with no call yet: the row its first
 * call then takes over ({@link ToolGroup}), in the same place.
 */
export function WorkingRow({ since }: { since: string | null }) {
  return (
    <div role="status" className={cn(WORK_ROW, "hover:text-muted-foreground")}>
      <span className="grid size-3.5 shrink-0 place-items-center">
        <OrbitSpinner className="size-[13px]" />
      </span>
      <WorkingText label="Working" since={since} />
    </div>
  );
}

/**
 * Consecutive tool calls folded into one row.
 *
 * The row reads `Edited links.mjs, ran 3 commands, read 3 files`, or just
 * "Working" while the turn is still at it. Closed until the reader opens it.
 *
 * NOTE: It once opened by itself with each call and folded as the call ended,
 * which moved the whole chat up and down once per command. At work it is one
 * line of a fixed height, whatever its calls do.
 */
export const ToolGroup = memo(function ToolGroup({
  calls,
  running,
  since,
  lead,
  kind,
  slug,
  conversation,
}: {
  calls: ToolCall[];
  /** The last thing of a turn at work, between two calls too. */
  running: boolean;
  /** When the turn at work was asked for: its clock counts from here. */
  since: string | null;
  /** The first thing of its turn: the CLI's mark leads it. */
  lead: boolean;
  /** Which CLI's mark: the conversation's own, never always Claude's. */
  kind: ConversationAgent;
  slug: string;
  conversation: string;
}) {
  const [open, setOpen] = useState(false);
  // One failed step is not news while the turn goes on past it.
  const failed = !running && calls.some((call) => call.error);
  const total = running ? null : groupElapsed(calls);
  const agentGroup =
    calls.length > 0 && calls.every((call) => call.kind === "agent");
  // The images the group made stay in sight while it is folded; open, each
  // one sits in its own call's output instead.
  const images = calls.flatMap((call) => {
    const path = madeImage(call);
    return path ? [path] : [];
  });
  return (
    <Collapsible.Root
      open={open}
      onOpenChange={setOpen}
      className="flex min-w-0 flex-col"
    >
      <Collapsible.Trigger className={WORK_ROW}>
        {agentGroup && !running ? (
          lead && <AgentMark kind={kind} className="size-3.5 shrink-0" />
        ) : (
          <span className="relative flex size-3.5 shrink-0 items-center justify-center">
            <HugeiconsIcon
              icon={ArrowRight01Icon}
              className={cn(
                "absolute size-3.5 transition-[transform,opacity] motion-reduce:transition-none",
                EASE,
                open
                  ? "rotate-90 opacity-100"
                  : "opacity-0 group-hover/tools:opacity-100 group-focus-visible/tools:opacity-100",
              )}
              strokeWidth={2}
              aria-hidden="true"
            />
            <span
              aria-hidden="true"
              className={cn(
                "flex transition-opacity",
                open
                  ? "opacity-0"
                  : "group-hover/tools:opacity-0 group-focus-visible/tools:opacity-0",
              )}
            >
              {running ? (
                <OrbitSpinner className="size-[13px]" />
              ) : lead ? (
                <AgentMark kind={kind} className="size-3.5" />
              ) : (
                <HugeiconsIcon
                  icon={KIND_ICONS[calls[0]?.kind ?? "other"]}
                  className="size-3.5"
                  strokeWidth={1.8}
                />
              )}
            </span>
          </span>
        )}
        {running ? (
          <WorkingText label="Working" since={since} />
        ) : (
          <span className="min-w-0 truncate">{groupTitle(calls)}</span>
        )}
        {total !== null && <Elapsed ms={total} />}
        {failed && (
          <Badge
            variant="destructive"
            className="h-[18px] px-1.5 text-[length:calc(11px*var(--lw-font-scale,1))]"
          >
            Failed
          </Badge>
        )}
        {agentGroup && !running && (
          <HugeiconsIcon
            icon={ArrowDown01Icon}
            className={cn(
              "text-muted-foreground size-3.5 shrink-0 transition-transform duration-150 motion-reduce:transition-none",
              open && "rotate-180",
            )}
            strokeWidth={2}
            aria-hidden="true"
          />
        )}
      </Collapsible.Trigger>
      {!open && images.length > 0 && (
        <div className="ms-[22px] mt-1 flex flex-wrap gap-2">
          {images.map((path) => (
            <ImageThumb
              key={path}
              path={path}
              alt={baseName(path)}
              fallback={null}
              className="max-h-48"
            />
          ))}
        </div>
      )}
      <Collapsible.Panel className={running ? PANEL_AT_ONCE : PANEL}>
        <ul className="ms-[7px] flex min-w-0 flex-col ps-3">
          {calls.map((call) => (
            <CallRow
              key={call.id}
              call={call}
              slug={slug}
              conversation={conversation}
              atOnce={running}
              live={running}
              agent={kind}
            />
          ))}
        </ul>
      </Collapsible.Panel>
    </Collapsible.Root>
  );
});
