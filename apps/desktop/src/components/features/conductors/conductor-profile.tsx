import { BubbleChatIcon, Settings02Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { type ReactNode, useMemo } from "react";
import { isAssistantLead } from "#/../shared/assistant";
import {
  DEFAULT_SETTINGS,
  EFFORT_LABELS,
  type Effort,
  effortFor,
  modelName,
  PERMISSION_COPY,
} from "#/../shared/conversation";
import { type TeamLead, withoutComments } from "#/../shared/orchestration";
import { contextUse } from "#/components/shared/agents/conversation-facts.utils";
import { costText, tokenText } from "#/components/shared/agents/facts.utils";
import {
  addTotals,
  useCardRead,
  useCloseRailPreview,
  usePastTotals,
} from "#/components/shared/agents/session-preview-card";
import { ConductorMark } from "#/components/shared/conductors/conductor-mark";
import {
  ModelFace,
  PermissionIcon,
} from "#/components/shared/conversation/composer.menus";
import { useModels } from "#/components/shared/conversation/composer.models";
import { handoffAgent } from "#/components/shared/conversation/composer-limit.utils";
import { Button } from "#/components/ui/button";
import { Skeleton } from "#/components/ui/skeleton";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "#/components/ui/tooltip";
import { useSessionListing } from "#/hooks/use-session-listing";
import { cn } from "#/lib/utils";
import { useAgentSessions } from "#/stores/agent-sessions";

export function ConductorProfile({
  lead,
  project,
  conversation,
  status,
  menu,
  onProfile,
  onChat,
}: {
  lead: TeamLead;
  project: string;
  conversation: string | null;
  status: string;
  menu: ReactNode;
  onProfile: () => void;
  onChat: () => void;
}) {
  useModels();
  const close = useCloseRailPreview();
  const session = useAgentSessions((state) =>
    conversation
      ? (state.byProject[project]?.find((row) => row.id === conversation) ??
        null)
      : null,
  );
  const read = useCardRead(project, session);
  // Its conversation and past chats are the listing's.
  useSessionListing(project, true);
  // Its whole life: the chats it let go of (/clear, Reset, Wrap up) too.
  const all = useAgentSessions((state) => state.byProject[project]);
  const past = useMemo(
    () =>
      (all ?? []).filter(
        (row) => row.formerConductor === lead.id && row.id !== conversation,
      ),
    [all, lead.id, conversation],
  );
  const pastTotals = usePastTotals(project, past);
  const model =
    read?.settings?.model ??
    read?.model ??
    read?.facts?.model ??
    lead.lead.model;
  const effort =
    read?.settings?.effort ??
    read?.facts?.effort ??
    lead.lead.effort ??
    DEFAULT_SETTINGS.effort;
  const permission =
    read?.settings?.permission ??
    lead.permission ??
    DEFAULT_SETTINGS.permission;
  const description = withoutComments(lead.instructions)
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line && !line.startsWith("#"));
  const totals = addTotals(read?.totals ?? null, pastTotals ?? null);
  // How many chats the numbers add up, said when more than one.
  const chats = past.length + (session ? 1 : 0);
  const across = chats > 1 ? ` across ${chats} chats` : "";
  const tokens = totals?.tokens;
  const context = read?.facts?.context;
  const windowSize = read?.facts ? contextUse(read.facts)?.window : null;
  const agent = read?.newest.agent ?? lead.lead.agent;
  const effortLabel =
    effort in EFFORT_LABELS
      ? EFFORT_LABELS[effortFor(model, effort as Effort)]
      : effort;
  const share =
    context && windowSize ? Math.min(1, context.tokens / windowSize) : null;
  const working = /work|think|run/i.test(status);
  // What it runs on and with, one line each: the composer's own faces.
  const details: [string, ReactNode][] = [
    [
      "Model",
      <ModelFace
        key="model"
        kind={handoffAgent(model, agent) ?? agent}
        name={modelName(model) ?? model}
        effort={effortLabel}
      />,
    ],
    [
      "Access",
      <span key="access" className="flex min-w-0 items-center gap-1.5">
        <PermissionIcon permission={permission} className="size-3.5" />
        <span className="truncate">{PERMISSION_COPY[permission].label}</span>
      </span>,
    ],
  ];
  const settingsLabel = isAssistantLead(lead)
    ? "Assistant settings"
    : lead.source === "personal"
      ? "Conductor settings"
      : "Connectors";
  return (
    <div className="flex min-w-0 flex-col gap-3">
      {/* Who: its mark, name and role, what it does now; its menu. */}
      <div className="flex items-start gap-3">
        <div className="bg-foreground/[0.04] grid size-12 shrink-0 place-items-center overflow-hidden rounded-xl">
          <ConductorMark lead={lead} className="size-10" />
        </div>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5 pt-0.5">
          <div className="flex min-w-0 items-center gap-1.5">
            <strong className="min-w-0 truncate text-[length:calc(15px*var(--lw-font-scale,1))] leading-tight font-semibold">
              {lead.name}
            </strong>
            <span className="text-muted-foreground bg-foreground/[0.05] shrink-0 rounded px-1.5 py-px text-[length:calc(10.5px*var(--lw-font-scale,1))] font-medium">
              {isAssistantLead(lead) ? "Assistant" : "Conductor"}
            </span>
          </div>
          <span className="text-muted-foreground flex items-center gap-1.5 text-xs">
            <span
              aria-hidden="true"
              className={cn(
                "size-1.5 shrink-0 rounded-full",
                working ? "bg-tone-blue" : "bg-muted-foreground/40",
              )}
            />
            <span className="truncate">{status}</span>
          </span>
        </div>
        <div className="-me-1 -mt-1 shrink-0">{menu}</div>
      </div>
      {description && (
        <p className="text-muted-foreground line-clamp-2 text-[length:calc(12.5px*var(--lw-font-scale,1))] leading-snug">
          {description}
        </p>
      )}
      {/* What it has used: three numbers side by side, context with its bar. */}
      {(session && !read) || pastTotals === undefined ? (
        <Skeleton className="h-14 w-full rounded-lg" />
      ) : (
        (tokens || totals?.costUSD != null || context) && (
          <div className="bg-foreground/[0.03] grid grid-cols-3 gap-px overflow-hidden rounded-lg">
            <Stat
              label="Tokens"
              title={
                tokens
                  ? `${tokenText(tokens.input)} in, ${tokenText(tokens.output)} out${across}`
                  : undefined
              }
            >
              {tokens ? tokenText(tokens.input + tokens.output) : "--"}
            </Stat>
            <Stat
              label="Est. cost"
              title={
                totals?.costUSD != null && across
                  ? `Est. cost${across}`
                  : undefined
              }
            >
              {totals?.costUSD != null
                ? `${costText(totals.costUSD)}${totals.stale ? "+" : ""}`
                : "--"}
            </Stat>
            <Stat
              label="Context"
              title={
                context && windowSize
                  ? `${tokenText(context.tokens)} of ${tokenText(windowSize)}`
                  : undefined
              }
              bar={share}
            >
              {context ? tokenText(context.tokens) : "--"}
            </Stat>
          </div>
        )
      )}
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 text-[length:calc(13px*var(--lw-font-scale,1))]">
        {details
          .filter(([, value]) => value)
          .map(([label, value]) => (
            <div key={label} className="contents">
              <dt className="text-muted-foreground">{label}</dt>
              <dd className="flex min-w-0 items-center justify-end gap-1.5 text-right">
                {value}
              </dd>
            </div>
          ))}
      </dl>
      <div className="flex gap-2 pt-0.5">
        <Button
          className="flex-1"
          onClick={() => {
            close();
            onChat();
          }}
        >
          <HugeiconsIcon
            icon={BubbleChatIcon}
            data-icon="inline-start"
            strokeWidth={1.8}
          />
          Open chat
        </Button>
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                variant="secondary"
                size="icon"
                aria-label={settingsLabel}
                onClick={() => {
                  close();
                  onProfile();
                }}
              />
            }
          >
            <HugeiconsIcon
              icon={Settings02Icon}
              className="size-4"
              strokeWidth={1.8}
            />
          </TooltipTrigger>
          <TooltipContent>{settingsLabel}</TooltipContent>
        </Tooltip>
      </div>
    </div>
  );
}

/** One number of the usage strip: its value over its label, a bar if any. */
function Stat({
  label,
  title,
  bar,
  children,
}: {
  label: string;
  title?: string;
  /** How full, 0 to 1; a thin bar under the label. */
  bar?: number | null;
  children: ReactNode;
}) {
  const value = (
    <span className="truncate text-[length:calc(13px*var(--lw-font-scale,1))] font-semibold tabular-nums">
      {children}
    </span>
  );
  return (
    <div className="flex min-w-0 flex-col gap-0.5 px-2.5 py-2">
      {title ? (
        <Tooltip>
          <TooltipTrigger render={value} />
          <TooltipContent>{title}</TooltipContent>
        </Tooltip>
      ) : (
        value
      )}
      <span className="text-muted-foreground truncate text-[length:calc(11px*var(--lw-font-scale,1))]">
        {label}
      </span>
      {bar != null && (
        <span
          aria-hidden="true"
          className="bg-foreground/[0.08] mt-1 h-1 overflow-hidden rounded-full"
        >
          <span
            className={cn(
              "block h-full rounded-full",
              bar >= 0.8 ? "bg-tone-amber" : "bg-foreground/40",
            )}
            style={{ width: `${Math.round(bar * 100)}%` }}
          />
        </span>
      )}
    </div>
  );
}
