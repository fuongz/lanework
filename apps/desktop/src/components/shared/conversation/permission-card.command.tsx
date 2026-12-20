// FE-235: the Bash permission prompt's command, laid out to read. Display
// only: every character of the command is drawn once (a step's text, its
// separator, the commit message block, the heredoc's end marker), nothing
// hidden, reordered or reworded; a label sits beside a step, never in place
// of it.
import { Copy01Icon, Tick02Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { type ReactNode, useMemo } from "react";
import {
  displayCommand,
  layoutSteps,
  type MessageSpan,
  type SpanKind,
} from "#/../shared/command-display";
import {
  FilesBlock,
  FlagLabels,
  type PreviewSource,
  usePermissionPreview,
} from "#/components/shared/conversation/permission-card.files";
import { Badge } from "#/components/ui/badge";
import { Button } from "#/components/ui/button";
import { ScrollArea } from "#/components/ui/scroll-area";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "#/components/ui/tooltip";
import { useBroadcast } from "#/hooks/use-broadcast";
import { useCopy } from "#/hooks/use-copy";
import { cn } from "#/lib/utils";

/** The same muted surface as the raw Input, uncapped. */
const SURFACE_BASE =
  "bg-foreground/[0.04] rounded-lg p-3 font-mono text-[length:calc(11px*var(--lw-font-scale,1))] leading-relaxed";

/** A surface standing alone: it scrolls inside itself past half the window. */
const SURFACE = `${SURFACE_BASE} max-h-[min(26rem,50vh)] overflow-auto`;

const WRAP = "whitespace-pre-wrap break-all";

/** What a label says, on hover. */
function hint(label: string): string {
  if (label.startsWith("push")) return "Sends commits to a remote.";
  const hints: Record<string, string> = {
    "force push": "Overwrites what the remote holds.",
    tag: "Creates, moves or pushes a tag.",
    release: "Publishes a release.",
    "reset --hard": "Throws away uncommitted changes.",
    "clean -f": "Deletes untracked files.",
    "branch delete": "Deletes a branch.",
    "rewrites history": "Changes commits that already exist.",
    "deletes card": "Removes the card from its board.",
    "moves repo link": "Unlinks the repo from the board it is on now.",
    "replaces notes": "The old notes are gone once this runs.",
  };
  return hints[label] ?? label;
}

/** Colour only: the text of every range is drawn as it is. */
const KIND: Record<SpanKind, string> = {
  text: "",
  type: "text-tone-blue font-medium",
  heading: "text-tone-blue font-medium",
  bullet: "text-tone-amber",
  code: "text-tone-teal",
  bold: "text-tone-violet font-medium",
  key: "text-muted-foreground font-medium",
  value: "text-muted-foreground",
};

function Spans({ command, spans }: { command: string; spans: MessageSpan[] }) {
  return spans.map((span) => (
    <span key={span.start} className={KIND[span.kind]}>
      {command.slice(span.start, span.end)}
    </span>
  ));
}

export function CopyButton({
  text,
  label,
  className,
}: {
  text: string;
  label: string;
  className?: string;
}) {
  const [copied, copy] = useCopy();
  const { maskText } = useBroadcast();
  const done = copied === "copy";
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            aria-label={done ? "Copied" : label}
            onClick={() => copy("copy", maskText(text))}
            className={`text-muted-foreground hover:text-foreground hover:bg-foreground/[0.06] flex size-6 shrink-0 items-center justify-center rounded-md transition-colors ${className ?? ""}`}
          />
        }
      >
        <HugeiconsIcon
          icon={done ? Tick02Icon : Copy01Icon}
          className="size-3.5"
          strokeWidth={2}
        />
      </TooltipTrigger>
      <TooltipContent>{done ? "Copied" : label}</TooltipContent>
    </Tooltip>
  );
}

export function Risk({ labels }: { labels: string[] }) {
  if (!labels.length) return null;
  return (
    <span className="flex shrink-0 flex-wrap justify-end gap-1 font-sans">
      {labels.map((label) => (
        <Tooltip key={label}>
          <TooltipTrigger
            render={
              <Badge
                variant="secondary"
                className="bg-tone-amber/15 text-tone-amber"
              />
            }
          >
            {label}
          </TooltipTrigger>
          <TooltipContent>{hint(label)}</TooltipContent>
        </Tooltip>
      ))}
    </span>
  );
}

/**
 * A commit's message as a block of its own: its characters between the
 * quotes (or the heredoc's lines), coloured, none hidden. Its copy button
 * copies exactly those characters.
 */
function MessageBlock({
  command,
  spans,
  flags,
  capped,
}: {
  command: string;
  spans: MessageSpan[];
  /** What the commit does beyond `-m`: amend, no-verify… */
  flags: string[];
  /** Scrolls inside itself: off when the whole command body scrolls. */
  capped: boolean;
}) {
  const text = command.slice(spans[0].start, spans[spans.length - 1].end);
  return (
    <div className="bg-foreground/[0.04] rounded-lg">
      <div className="text-muted-foreground flex items-center gap-2 ps-2.5 pe-1 pt-1 font-sans text-[length:calc(11px*var(--lw-font-scale,1))] font-medium">
        Commit message
        <FlagLabels flags={flags} />
        <span className="ml-auto" />
        <CopyButton text={text} label="Copy message" className="size-5" />
      </div>
      {/* A long message scrolls inside its block, so the card's answer
          buttons stay on screen. */}
      <div
        className={cn(
          "px-2.5 pt-0.5 pb-2 font-sans text-[length:calc(12px*var(--lw-font-scale,1))]",
          WRAP,
          capped && "max-h-[min(16rem,30vh)] overflow-y-auto",
        )}
      >
        <Spans command={command} spans={spans} />
      </div>
    </div>
  );
}

const MUTED = "text-muted-foreground";

/**
 * The prompt header's Copy: the whole command exactly as it will run, never
 * the split or coloured text.
 */
export function CopyCommand({
  command,
  className,
  tip = "Copy the full command",
}: {
  command: string;
  className?: string;
  /** What the hover hint says is copied. */
  tip?: string;
}) {
  const [copied, copy] = useCopy();
  const done = copied === "command";
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            variant="outline"
            size="sm"
            className={className}
            onClick={() => copy("command", command)}
          />
        }
      >
        <HugeiconsIcon
          icon={done ? Tick02Icon : Copy01Icon}
          strokeWidth={2}
          data-icon="inline-start"
          aria-hidden="true"
        />
        {done ? "Copied" : "Copy"}
      </TooltipTrigger>
      <TooltipContent>{tip}</TooltipContent>
    </Tooltip>
  );
}

/** What a separator needs shown: anything but a plain `&&` or the end. */
function oddSep(sep: string, last: boolean): string {
  return last || sep.trim() === "&&" ? "" : sep;
}

function Sep({ text }: { text: string }) {
  if (!text) return null;
  return (
    <div
      className={`${WRAP} ${MUTED} font-mono text-[length:calc(11px*var(--lw-font-scale,1))]`}
    >
      {text}
    </div>
  );
}

/**
 * The command of a Bash request, laid out by `layoutSteps`: an add is a Files
 * tree and a commit a Commit message block (their flags are labels in the
 * header), each add with the commit it leads to as one numbered section when
 * there are several commits. Other steps are lines with their risk label;
 * plain reads (log, status…) are left out when something else is shown. A
 * command it cannot read with confidence is one verbatim block.
 */
export function CommandBlock({
  command,
  source,
}: {
  command: string;
  /** Where main previews a `git add` from; none, no counts. */
  source?: PreviewSource | null;
}) {
  const { maskText } = useBroadcast();
  const maskedCommand = useMemo(() => maskText(command), [maskText, command]);
  const shown = useMemo(() => displayCommand(maskedCommand), [maskedCommand]);
  const items = useMemo(
    () => (shown.ok ? layoutSteps(shown.steps) : []),
    [shown],
  );
  const adds = shown.ok && shown.steps.some((step) => step.add && step.flags);
  const preview = usePermissionPreview(source ?? null, adds);
  if (!shown.ok)
    return (
      <div className={SURFACE}>
        <pre className={WRAP}>
          <code>{maskedCommand}</code>
        </pre>
      </div>
    );
  const steps = shown.steps;
  // Several blocks (commits, adds, lines): the body scrolls as one, so the
  // card never outgrows the window, and the blocks inside it are not capped
  // again (FE-235). A lone block scrolls inside itself.
  const many = items.length > 1;
  const files = (index: number) => {
    const step = steps[index];
    if (!step.add || !step.flags) return null;
    return (
      <FilesBlock
        key={step.start}
        target={step.add}
        preview={preview?.[step.start] ?? null}
        flags={step.flags}
        capped={!many}
      />
    );
  };
  const message = (index: number) => {
    const step = steps[index];
    if (!step.spans || !step.flags) return null;
    return (
      <MessageBlock
        command={maskedCommand}
        spans={step.spans}
        flags={step.flags}
        capped={!many}
      />
    );
  };
  const out: ReactNode[] = [];
  let lines: number[] = [];
  const flush = (key: number) => {
    if (!lines.length) return;
    const own = lines;
    lines = [];
    out.push(
      <div
        key={`lines-${key}`}
        className={cn(many ? SURFACE_BASE : SURFACE, "flex flex-col gap-1.5")}
      >
        {own.map((index) => (
          <div key={steps[index].start} className="flex items-start gap-2">
            <div className={`min-w-0 flex-1 ${WRAP}`}>
              {steps[index].text}
              <span className={MUTED}>{steps[index].sep}</span>
            </div>
            <Risk labels={steps[index].risk} />
          </div>
        ))}
      </div>,
    );
  };
  items.forEach((item, at) => {
    const last = at === items.length - 1;
    if (item.kind === "line") {
      lines.push(item.step);
      return;
    }
    flush(at);
    if (item.kind === "section") {
      const commit = steps[item.commit];
      const risk = [...item.adds, item.commit].flatMap((i) => steps[i].risk);
      out.push(
        <section
          key={`section-${commit.start}`}
          className={cn(
            "flex flex-col gap-2",
            items[at - 1]?.kind === "section" &&
              "border-border/60 border-t pt-3",
          )}
        >
          {item.of > 1 && (
            <h4 className="text-muted-foreground ps-2.5 font-sans text-[length:calc(11px*var(--lw-font-scale,1))] font-medium">
              Commit {item.n} of {item.of}
            </h4>
          )}
          {item.adds.map(files)}
          <div className="flex items-start gap-2">
            <div className="min-w-0 flex-1">{message(item.commit)}</div>
            <Risk labels={risk} />
          </div>
          <Sep text={oddSep(commit.sep, last)} />
        </section>,
      );
      return;
    }
    const step = steps[item.step];
    out.push(
      <div key={`block-${step.start}`} className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          {item.kind === "files" ? files(item.step) : message(item.step)}
          <Sep text={oddSep(step.sep, last)} />
        </div>
        <Risk labels={step.risk} />
      </div>,
    );
  });
  flush(items.length);
  const body = <div className="flex flex-col gap-2">{out}</div>;
  if (!many) return body;
  return (
    <ScrollArea viewportClassName="h-auto max-h-[min(36rem,50vh)]">
      {body}
    </ScrollArea>
  );
}
