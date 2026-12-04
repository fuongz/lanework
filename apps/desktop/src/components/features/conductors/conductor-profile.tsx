import { BubbleChatIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import type { ReactNode } from "react";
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
  useCardRead,
  useCloseRailPreview,
} from "#/components/shared/agents/session-preview-card";
import { ConductorMark } from "#/components/shared/conductors/conductor-mark";
import { handoffAgent } from "#/components/shared/conversation/composer.limit.utils";
import {
  ModelFace,
  PermissionIcon,
} from "#/components/shared/conversation/composer.menus";
import { useModels } from "#/components/shared/conversation/composer.models";
import { BranchChip } from "#/components/shared/git/branch-chip";
import { Button } from "#/components/ui/button";
import { Skeleton } from "#/components/ui/skeleton";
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
  const totals = read?.totals;
  const tokens = totals?.tokens;
  const context = read?.facts?.context;
  const windowSize = read?.facts ? contextUse(read.facts)?.window : null;
  const agent = read?.newest.agent ?? lead.lead.agent;
  const details: [string, ReactNode][] = [
    [
      "Model",
      <ModelFace
        key="model"
        kind={handoffAgent(model, agent) ?? agent}
        name={modelName(model) ?? model}
        effort={null}
      />,
    ],
    [
      "Effort",
      effort in EFFORT_LABELS
        ? EFFORT_LABELS[effortFor(model, effort as Effort)]
        : effort,
    ],
    [
      "Branch",
      read?.branch && (
        <BranchChip
          name={read.branch}
          className="max-w-full bg-emerald-600/10 text-emerald-700 dark:text-emerald-400"
        />
      ),
    ],
    [
      "Context",
      context &&
        (windowSize
          ? `${tokenText(context.tokens)} / ${tokenText(windowSize)}`
          : tokenText(context.tokens)),
    ],
  ];
  return (
    <div className="flex min-w-0 flex-col gap-3.5">
      <div className="flex items-start justify-between">
        <div className="grid size-14 place-items-center text-4xl">
          <ConductorMark lead={lead} className="size-14" />
        </div>
        {menu}
      </div>
      <div>
        <div className="flex items-center gap-2">
          <strong
            className="min-w-0 truncate text-lg leading-tight"
            title={lead.name}
          >
            {lead.name}
          </strong>
          <span className="shrink-0 rounded-md bg-sky-500/10 px-1.5 py-0.5 text-[11px] font-medium text-sky-700 dark:text-sky-300">
            {isAssistantLead(lead) ? "Assistant" : "Conductor"}
          </span>
        </div>
        <p className="mt-1 line-clamp-2 text-[13px] leading-snug text-muted-foreground">
          {description ?? status}
        </p>
      </div>
      <div className="flex flex-wrap gap-1.5">
        <span className="rounded-md border px-2 py-1">
          {lead.contextFiles.length} context{" "}
          {lead.contextFiles.length === 1 ? "entry" : "entries"}
        </span>
        <span className="inline-flex items-center gap-1.5 rounded-md border px-2 py-1">
          <PermissionIcon permission={permission} className="size-3.5" />
          {PERMISSION_COPY[permission].label}
        </span>
      </div>
      {session && !read ? (
        <Skeleton className="h-4 w-36" />
      ) : (
        (tokens || totals?.costUSD != null) && (
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-muted-foreground">
            {tokens && (
              <span
                title={`${tokenText(tokens.input)} in · ${tokenText(tokens.output)} out`}
              >
                <strong className="text-sm text-foreground">
                  {tokenText(tokens.input + tokens.output)}
                </strong>{" "}
                Tokens
              </span>
            )}
            {totals?.costUSD != null && (
              <span>
                <strong className="text-sm text-foreground">
                  {costText(totals.costUSD)}
                  {totals.stale ? "+" : ""}
                </strong>{" "}
                Est. cost
              </span>
            )}
          </div>
        )
      )}
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-5 gap-y-1.5 text-[13px]">
        {details
          .filter(([, value]) => value)
          .map(([label, value]) => (
            <div key={label} className="contents">
              <dt className="text-muted-foreground">{label}</dt>
              <dd className="flex min-w-0 items-center gap-1.5">{value}</dd>
            </div>
          ))}
      </dl>
      <div className="flex gap-2">
        <Button
          variant="secondary"
          className="flex-1"
          onClick={() => {
            close();
            onProfile();
          }}
        >
          {isAssistantLead(lead)
            ? "Assistant settings"
            : lead.source === "personal"
              ? "Conductor settings"
              : "Connectors"}
        </Button>
        <Button
          variant="secondary"
          size="icon"
          aria-label={`Chat with ${lead.name}`}
          onClick={() => {
            close();
            onChat();
          }}
        >
          <HugeiconsIcon icon={BubbleChatIcon} className="size-4" />
        </Button>
      </div>
    </div>
  );
}
