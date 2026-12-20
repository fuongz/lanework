// FE-237: the body of a Lanework tool's permission prompt. Display only: the
// summary comes from `laneworkPrompt`, long text is folded (never dropped),
// and the raw input stays in the card's Input row.
import { Badge } from "#/components/ui/badge";
import { cn } from "#/lib/utils";
import type {
  LanePrompt,
  PromptChecklist,
  PromptItem,
} from "./lanework-prompt";
import { Clamp, LaneworkBody, LaneworkLine } from "./lanework-row";
import { CopyButton, Risk } from "./permission-card.command";

function Item({ item }: { item: PromptItem }) {
  return (
    <li className="flex min-w-0 items-start gap-2">
      <span
        aria-hidden="true"
        className={cn(
          "mt-[0.4em] size-3 shrink-0 rounded-[4px] border",
          item.checked ? "border-primary bg-primary" : "border-foreground/25",
        )}
      />
      <span className="min-w-0 flex-1 break-words">
        {item.text}
        {item.stream && (
          <span className="text-muted-foreground ms-1.5 font-mono text-[length:calc(11px*var(--lw-font-scale,1))]">
            {item.stream}
          </span>
        )}
      </span>
      {item.recommended && (
        <Badge variant="secondary" className="shrink-0">
          Recommended
        </Badge>
      )}
    </li>
  );
}

/** One section's items; a pick-ONE group's options sit under its name. */
function Section({ label, items }: { label: string; items: PromptItem[] }) {
  if (items.length === 0) return null;
  const groups: { name: string | null; items: PromptItem[] }[] = [];
  for (const item of items) {
    const last = groups[groups.length - 1];
    if (item.group && last?.name === item.group) last.items.push(item);
    else groups.push({ name: item.group, items: [item] });
  }
  return (
    <div className="flex flex-col gap-1.5">
      <h4 className="text-muted-foreground flex items-baseline gap-1.5 text-[length:calc(11px*var(--lw-font-scale,1))] font-medium">
        {label}
        <span className="tabular-nums">{items.length}</span>
      </h4>
      <ul className="flex flex-col gap-1.5 text-[length:calc(12.5px*var(--lw-font-scale,1))] leading-snug">
        {groups.map((group, at) =>
          group.name ? (
            <li
              // biome-ignore lint/suspicious/noArrayIndexKey: groups of one fixed call, never reordered.
              key={at}
              className="flex flex-col gap-1"
            >
              <span className="text-muted-foreground text-[length:calc(11px*var(--lw-font-scale,1))]">
                Pick one: {group.name}
              </span>
              <ul className="border-border/60 flex flex-col gap-1.5 border-s ps-2.5">
                {group.items.map((item) => (
                  <Item key={item.text} item={item} />
                ))}
              </ul>
            </li>
          ) : (
            group.items.map((item) => <Item key={item.text} item={item} />)
          ),
        )}
      </ul>
    </div>
  );
}

function Checklist({ checklist }: { checklist: PromptChecklist }) {
  return (
    <div className="flex flex-col gap-3">
      <Section label="Decisions" items={checklist.decisions} />
      <Section label="Verify" items={checklist.verify} />
    </div>
  );
}

/** A message in a muted block, with its own small copy. */
function MessageBlock({ to, text }: { to: string; text: string }) {
  return (
    <div className="bg-foreground/[0.04] rounded-lg">
      <div className="text-muted-foreground flex items-center gap-2 ps-2.5 pe-1 pt-1 font-sans text-[length:calc(11px*var(--lw-font-scale,1))] font-medium">
        <span className="min-w-0 truncate">To {to}</span>
        <span className="ml-auto" />
        <CopyButton text={text} label="Copy message" className="size-5" />
      </div>
      <div className="text-foreground/90 px-2.5 pt-0.5 pb-2 font-sans text-[length:calc(12.5px*var(--lw-font-scale,1))] leading-relaxed">
        <Clamp text={text} />
      </div>
    </div>
  );
}

export function LanePromptBody({ prompt }: { prompt: LanePrompt }) {
  const lead = prompt.lead.length > 0 || prompt.warning;
  return (
    <div className="flex min-w-0 flex-col gap-3 ps-6">
      {lead && (
        <div className="flex min-w-0 items-center gap-2 text-[length:calc(13px*var(--lw-font-scale,1))]">
          <div className="min-w-0 flex-1">
            <LaneworkLine row={{ line: prompt.lead, fields: [] }} />
          </div>
          {prompt.warning && <Risk labels={[prompt.warning]} />}
        </div>
      )}
      {prompt.headline && (
        <p className="text-[length:calc(13px*var(--lw-font-scale,1))] leading-snug font-medium [overflow-wrap:anywhere]">
          {prompt.headline}
        </p>
      )}
      {prompt.chips.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {prompt.chips.map((chip) => (
            <Badge key={chip} variant="secondary">
              {chip}
            </Badge>
          ))}
        </div>
      )}
      {prompt.prose && (
        <div className="text-muted-foreground text-[length:calc(12.5px*var(--lw-font-scale,1))] leading-relaxed">
          <Clamp text={prompt.prose} />
        </div>
      )}
      {prompt.checklist && <Checklist checklist={prompt.checklist} />}
      {prompt.message && <MessageBlock {...prompt.message} />}
      <LaneworkBody row={prompt} clamp />
    </div>
  );
}
