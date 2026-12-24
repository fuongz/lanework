import {
  Alert02Icon,
  ArrowDown01Icon,
  ArrowRight01Icon,
  File01Icon,
  FolderOpenIcon,
  Loading03Icon,
  MagicWand01Icon,
  McpServerIcon,
  MoreHorizontalIcon,
  PuzzleIcon,
  Refresh01Icon,
  Settings01Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  type McpServerAction,
  mcpActionRefusal,
  type SetupAgent,
  type SetupDoc,
  type SetupFile,
  type SetupHook,
  type SetupMcpServer,
  type SetupPlugin,
  type SetupScope,
} from "#/../shared/agent-setup";
import type {
  Connector,
  ConnectorInventory,
  ConnectorSource,
} from "#/../shared/connectors";
import type { Project } from "#/../shared/projects";
import { AgentMark } from "#/components/shared/agents/agent-mark";
import { MarkdownBody } from "#/components/shared/common/markdown-body";
import { ListSkeleton } from "#/components/shared/loading/skeletons";
import { EmptyActionLink } from "#/components/shared/navigation/empty-action-link";
import {
  SettingsCard,
  SettingsPage,
  type SettingsSectionSpec,
} from "#/components/shared/settings/settings-page";
import { SettingsScope } from "#/components/shared/settings/settings-scope";
import {
  SETUP_CHANGED,
  useAgentSetup,
} from "#/components/shared/settings/use-agent-setup";
import { Alert, AlertDescription, AlertTitle } from "#/components/ui/alert";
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
import { Badge } from "#/components/ui/badge";
import { Button } from "#/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "#/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "#/components/ui/dropdown-menu";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "#/components/ui/empty";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "#/components/ui/tooltip";
import { ipcMessage } from "#/lib/ipc-error";
import { matches } from "#/lib/settings-catalog";
import { cn } from "#/lib/utils";
import { notify } from "#/stores/notify";
import { useSettingsProject } from "#/stores/settings-project";
import { useSettingsSearch } from "#/stores/settings-search";

const AGENTS: SetupAgent[] = ["claude", "codex", "opencode", "antigravity"];

const AGENT_NAMES: Record<SetupAgent, string> = {
  claude: "Claude Code",
  codex: "Codex",
  opencode: "OpenCode",
  antigravity: "Antigravity",
};

const SCOPE_LABELS: Record<SetupScope | ConnectorSource, string> = {
  user: "User",
  project: "Project",
  local: "Local",
  plugin: "Plugin",
  system: "System",
  "claude-ai": "claude.ai account",
};

const DESCRIPTION =
  "MCP servers, connectors, skills, and plugins this project loads across Claude Code, Codex, OpenCode, and Antigravity.";

const SCOPE = <SettingsScope />;

const switchedOff = (server: SetupMcpServer) =>
  server.disabled !== null &&
  (server.disabled.startsWith("Off:") ||
    server.disabled.startsWith("Turned off for this folder"));

function StatusBadge({
  kind,
}: {
  kind: "on" | "off" | "needs-auth" | "failed" | "unknown";
}) {
  if (kind === "on")
    return (
      <Badge
        variant="outline"
        className="border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400"
      >
        On
      </Badge>
    );
  if (kind === "needs-auth")
    return (
      <Badge
        variant="outline"
        className="border-amber-500/35 bg-amber-500/10 text-amber-700 dark:text-amber-400"
      >
        Needs sign-in
      </Badge>
    );
  if (kind === "failed") return <Badge variant="destructive">Error</Badge>;
  if (kind === "unknown") return <Badge variant="outline">Not scanned</Badge>;
  return <Badge variant="secondary">Off</Badge>;
}

function SourcePath({ source }: { source: string }) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span className="text-muted-foreground min-w-0 truncate font-mono text-[length:calc(11px*var(--lw-font-scale,1))]" />
        }
      >
        {source}
      </TooltipTrigger>
      <TooltipContent className="font-mono text-[length:calc(11px*var(--lw-font-scale,1))]">
        {source}
      </TooltipContent>
    </Tooltip>
  );
}

function FlagBadge({
  label,
  detail,
  tone = "warning",
}: {
  label: string;
  detail: string;
  tone?: "warning" | "muted";
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Badge
            variant="outline"
            className={cn(
              "cursor-default",
              tone === "warning"
                ? "border-amber-500/35 bg-amber-500/10 text-amber-700 dark:text-amber-400"
                : "text-muted-foreground",
            )}
          />
        }
      >
        {label}
      </TooltipTrigger>
      <TooltipContent>{detail}</TooltipContent>
    </Tooltip>
  );
}

function McpClashFlags({
  server,
  byId,
}: {
  server: SetupMcpServer;
  byId: ReadonlyMap<string, SetupMcpServer>;
}) {
  const { clash } = server;
  if (!clash) return null;

  const describeIds = (ids: string[], withName: boolean) =>
    ids
      .map((id) => byId.get(id))
      .filter((row): row is SetupMcpServer => row !== undefined)
      .map((row) =>
        withName
          ? `${row.name} in ${AGENT_NAMES[row.agent]} (${SCOPE_LABELS[row.scope]})`
          : `${AGENT_NAMES[row.agent]} (${SCOPE_LABELS[row.scope]})`,
      )
      .join(", ");

  const hiddenByRow = clash.hiddenBy ? byId.get(clash.hiddenBy) : undefined;

  return (
    <>
      {clash.sameName.length > 0 && (
        <FlagBadge
          label="Duplicate"
          detail={`Also configured in ${describeIds(clash.sameName, false) || "another scope or agent"}`}
        />
      )}
      {clash.sameTarget.length > 0 && (
        <FlagBadge
          label="Same target"
          detail={`Reaches the same target as ${describeIds(clash.sameTarget, true) || "another server"}`}
        />
      )}
      {clash.hides.length > 0 && (
        <FlagBadge
          label="Shadows"
          tone="muted"
          detail={`Overrides ${describeIds(clash.hides, false) || "a wider scope"}`}
        />
      )}
      {clash.hiddenBy && (
        <FlagBadge
          label="Shadowed"
          tone="muted"
          detail={
            hiddenByRow
              ? `Overridden by ${AGENT_NAMES[hiddenByRow.agent]} (${SCOPE_LABELS[hiddenByRow.scope]})`
              : "Overridden by a narrower scope"
          }
        />
      )}
    </>
  );
}

function ConnectorClashFlags({ connector }: { connector: Connector }) {
  return (
    <>
      {connector.alsoIn && connector.alsoIn.length > 0 && (
        <FlagBadge
          label="Duplicate"
          detail={`Also configured in ${connector.alsoIn
            .map((p) => `${AGENT_NAMES[p.agent]} (${SCOPE_LABELS[p.source]})`)
            .join(", ")}`}
        />
      )}
      {connector.sameTarget && connector.sameTarget.length > 0 && (
        <FlagBadge
          label="Same target"
          detail={`Reaches the same target as ${connector.sameTarget
            .map(
              (p) =>
                `${p.name} in ${AGENT_NAMES[p.agent]} (${SCOPE_LABELS[p.source]})`,
            )
            .join(", ")}`}
        />
      )}
      {connector.hides && connector.hides.length > 0 && (
        <FlagBadge
          label="Shadows"
          tone="muted"
          detail={`Overrides ${connector.hides.map((s) => SCOPE_LABELS[s]).join(", ")}`}
        />
      )}
    </>
  );
}

function KeyNames({
  envKeys,
  headerKeys,
}: {
  envKeys: string[];
  headerKeys: string[];
}) {
  if (envKeys.length === 0 && headerKeys.length === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
      {envKeys.map((key) => (
        <Badge
          key={`env:${key}`}
          variant="outline"
          className="text-muted-foreground font-mono text-[length:calc(10px*var(--lw-font-scale,1))]"
        >
          env: {key}
        </Badge>
      ))}
      {headerKeys.map((key) => (
        <Badge
          key={`hdr:${key}`}
          variant="outline"
          className="text-muted-foreground font-mono text-[length:calc(10px*var(--lw-font-scale,1))]"
        >
          header: {key}
        </Badge>
      ))}
    </div>
  );
}

function McpActions({
  server,
  slug,
}: {
  server: SetupMcpServer;
  slug: string;
}) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const off = switchedOff(server);
  const switchAction: McpServerAction = off ? "enable" : "disable";
  const switchRefusal = mcpActionRefusal(server, switchAction);
  const removeRefusal = mcpActionRefusal(server, "remove");

  if (server.name === "lanework" || server.name === "lanework-kit") return null;

  const run = async (action: McpServerAction) => {
    const surface = window.desktop?.agentSetup;
    if (!surface) return;
    setBusy(true);
    try {
      await surface.editMcp(slug, server.id, action);
      window.dispatchEvent(new Event(SETUP_CHANGED));
      notify(
        "success",
        action === "remove"
          ? `Removed ${server.name}`
          : `${action === "disable" ? "Turned off" : "Turned on"} ${server.name}`,
      );
    } catch (failure) {
      notify("error", `Could not change ${server.name}`, {
        description: ipcMessage(failure, "Its config file was left as it is."),
      });
    } finally {
      setBusy(false);
      setConfirming(false);
    }
  };

  if (switchRefusal && removeRefusal) {
    return (
      <Tooltip>
        <TooltipTrigger
          render={
            <span className="inline-flex">
              <button
                type="button"
                disabled
                aria-label={`Actions for ${server.name}`}
                className="text-muted-foreground -my-1 grid size-7 shrink-0 cursor-not-allowed place-items-center rounded-md opacity-45"
              >
                <HugeiconsIcon
                  icon={MoreHorizontalIcon}
                  className="size-4"
                  strokeWidth={1.8}
                  aria-hidden="true"
                />
              </button>
            </span>
          }
        />
        <TooltipContent>{removeRefusal}</TooltipContent>
      </Tooltip>
    );
  }

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <button
              type="button"
              aria-label={`Actions for ${server.name}`}
              disabled={busy}
              className="text-muted-foreground hover:text-foreground hover:bg-foreground/[0.06] aria-expanded:bg-foreground/[0.06] -my-1 grid size-7 shrink-0 place-items-center rounded-md transition-colors"
            >
              <HugeiconsIcon
                icon={MoreHorizontalIcon}
                className="size-4"
                strokeWidth={1.8}
                aria-hidden="true"
              />
            </button>
          }
        />
        <DropdownMenuContent align="end" className="w-max min-w-36 max-w-72">
          <DropdownMenuItem
            disabled={switchRefusal !== null}
            onClick={() => void run(switchAction)}
            className="flex-col items-start gap-0.5"
          >
            {off ? "Enable" : "Disable"}
            {switchRefusal && (
              <span className="text-muted-foreground text-xs leading-snug">
                {switchRefusal}
              </span>
            )}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            variant="destructive"
            disabled={removeRefusal !== null}
            onClick={() => setConfirming(true)}
            className="flex-col items-start gap-0.5"
          >
            Remove…
            {removeRefusal && (
              <span className="text-muted-foreground text-xs leading-snug">
                {removeRefusal}
              </span>
            )}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove {server.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              It is taken out of {server.source}; the rest of the file stays as
              it is. This cannot be undone here.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              className="border-0"
              disabled={busy}
              onClick={() => void run("remove")}
            >
              {busy ? "Removing…" : "Remove"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

function ConnectorRow({ connector }: { connector: Connector }) {
  const auth = connector.auth ?? "unknown";
  const status = auth === "ok" ? "on" : auth;
  return (
    <div className="flex w-full items-start gap-3 px-4 py-3 text-left">
      <AgentMark kind={connector.agent} className="mt-0.5 size-4 shrink-0" />
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="truncate text-sm font-medium">{connector.name}</span>
          <span className="text-muted-foreground text-xs">
            {AGENT_NAMES[connector.agent]}
          </span>
          <Badge variant="outline">{SCOPE_LABELS[connector.source]}</Badge>
          <StatusBadge kind={status} />
          <ConnectorClashFlags connector={connector} />
        </div>
        {connector.transport && (
          <span className="text-muted-foreground font-mono text-[length:calc(11px*var(--lw-font-scale,1))]">
            {connector.transport}
          </span>
        )}
        {status === "failed" && connector.error && (
          <p className="text-destructive text-xs leading-relaxed">
            {connector.error}
          </p>
        )}
        {status === "needs-auth" && (
          <p className="text-muted-foreground text-xs leading-relaxed">
            Needs sign-in. Connect it in Claude Code (/mcp), then Refresh.
          </p>
        )}
      </div>
    </div>
  );
}

function McpRow({
  server,
  slug,
  byId,
}: {
  server: SetupMcpServer;
  slug: string;
  byId: ReadonlyMap<string, SetupMcpServer>;
}) {
  return (
    <div className="flex w-full items-start gap-3 px-4 py-3 text-left">
      <AgentMark
        kind={server.agent}
        muted={server.disabled !== null}
        className="mt-0.5 size-4 shrink-0"
      />
      <div
        className={cn(
          "flex min-w-0 flex-1 flex-col gap-1",
          server.disabled && "opacity-65",
        )}
      >
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="truncate text-sm font-medium">{server.name}</span>
          <span className="text-muted-foreground text-xs">
            {AGENT_NAMES[server.agent]}
          </span>
          <Badge variant="outline">{SCOPE_LABELS[server.scope]}</Badge>
          <StatusBadge kind={server.disabled ? "off" : "on"} />
          <McpClashFlags server={server} byId={byId} />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <SourcePath source={server.source} />
          <span className="text-muted-foreground font-mono text-[length:calc(11px*var(--lw-font-scale,1))]">
            {[server.transport, server.target].filter(Boolean).join(", ")}
          </span>
        </div>
        <KeyNames envKeys={server.envKeys} headerKeys={server.headerKeys} />
        {server.disabled && (
          <p className="text-muted-foreground text-xs leading-relaxed">
            {server.disabled}
          </p>
        )}
      </div>
      <McpActions server={server} slug={slug} />
    </div>
  );
}

function SkillRow({
  skill,
  slug,
  onOpen,
  onReveal,
}: {
  skill: SetupDoc;
  slug: string;
  onOpen: (skill: SetupDoc) => void;
  onReveal: (slug: string, id: string) => void;
}) {
  return (
    <div className="flex w-full items-start gap-3 px-4 py-3 text-left">
      <AgentMark
        kind={skill.agent}
        muted={skill.disabled !== null}
        className="mt-0.5 size-4 shrink-0"
      />
      <div
        className={cn(
          "flex min-w-0 flex-1 flex-col gap-1",
          skill.disabled && "opacity-65",
        )}
      >
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="truncate text-sm font-medium">{skill.name}</span>
          <span className="text-muted-foreground text-xs">
            {AGENT_NAMES[skill.agent]}
          </span>
          <Badge variant="outline">{SCOPE_LABELS[skill.scope]}</Badge>
          <StatusBadge kind={skill.disabled ? "off" : "on"} />
        </div>
        {skill.description && (
          <p className="text-muted-foreground text-xs leading-relaxed">
            {skill.description}
          </p>
        )}
        <SourcePath source={skill.source} />
        {skill.disabled && (
          <p className="text-muted-foreground text-xs leading-relaxed">
            {skill.disabled}
          </p>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-1">
        <Button
          size="sm"
          variant="ghost"
          className="h-7 gap-1 px-2 text-xs"
          onClick={() => onOpen(skill)}
        >
          <HugeiconsIcon
            icon={File01Icon}
            className="size-3.5"
            strokeWidth={1.8}
            aria-hidden="true"
          />
          Open file
        </Button>
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label={`Reveal ${skill.name} in Finder`}
                onClick={() => onReveal(slug, skill.id)}
              >
                <HugeiconsIcon
                  icon={FolderOpenIcon}
                  className="size-3.5"
                  strokeWidth={1.8}
                  aria-hidden="true"
                />
              </Button>
            }
          />
          <TooltipContent>Reveal in Finder</TooltipContent>
        </Tooltip>
      </div>
    </div>
  );
}

function HookRow({ hook }: { hook: SetupHook }) {
  return (
    <div className="flex items-start gap-2.5 py-1.5 text-xs">
      <Badge
        variant="outline"
        className="font-mono text-[length:calc(10px*var(--lw-font-scale,1))]"
      >
        {hook.event}
      </Badge>
      {hook.matcher && (
        <span className="text-muted-foreground font-mono text-[length:calc(11px*var(--lw-font-scale,1))]">
          {hook.matcher}
        </span>
      )}
      <span className="text-muted-foreground">{hook.type}</span>
      {hook.detail && (
        <span className="text-muted-foreground min-w-0 flex-1 truncate font-mono text-[length:calc(11px*var(--lw-font-scale,1))]">
          {hook.detail}
        </span>
      )}
    </div>
  );
}

function PluginRow({
  plugin,
  mcps,
  skills,
  hooks,
  slug,
  byId,
  onOpenSkill,
  onRevealSkill,
}: {
  plugin: SetupPlugin;
  mcps: SetupMcpServer[];
  skills: SetupDoc[];
  hooks: SetupHook[];
  slug: string;
  byId: ReadonlyMap<string, SetupMcpServer>;
  onOpenSkill: (skill: SetupDoc) => void;
  onRevealSkill: (slug: string, id: string) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const title = plugin.displayName ?? plugin.name;
  const total = mcps.length + skills.length + hooks.length;

  return (
    <div className="flex flex-col">
      <div className="flex w-full items-start gap-3 px-4 py-3 text-left">
        <button
          type="button"
          aria-expanded={expanded}
          aria-label={`${expanded ? "Collapse" : "Expand"} ${title}`}
          onClick={() => setExpanded((prev) => !prev)}
          className="text-muted-foreground hover:text-foreground hover:bg-foreground/[0.06] mt-0.5 grid size-5 shrink-0 place-items-center rounded transition-colors"
        >
          <HugeiconsIcon
            icon={expanded ? ArrowDown01Icon : ArrowRight01Icon}
            className="size-3.5"
            strokeWidth={1.8}
            aria-hidden="true"
          />
        </button>
        <AgentMark
          kind={plugin.agent}
          muted={plugin.disabled !== null}
          className="mt-0.5 size-4 shrink-0"
        />
        <div
          className={cn(
            "flex min-w-0 flex-1 flex-col gap-1",
            plugin.disabled && "opacity-65",
          )}
        >
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => setExpanded((prev) => !prev)}
              className="truncate text-left text-sm font-medium hover:underline"
            >
              {title}
            </button>
            {plugin.displayName && plugin.displayName !== plugin.name && (
              <span className="text-muted-foreground font-mono text-[length:calc(11px*var(--lw-font-scale,1))]">
                {plugin.name}
              </span>
            )}
            <span className="text-muted-foreground text-xs">
              {AGENT_NAMES[plugin.agent]}
            </span>
            <Badge variant="outline">{SCOPE_LABELS[plugin.scope]}</Badge>
            <StatusBadge kind={plugin.disabled ? "off" : "on"} />
            {plugin.version && (
              <Badge
                variant="outline"
                className="text-muted-foreground font-mono text-[length:calc(10px*var(--lw-font-scale,1))]"
              >
                v{plugin.version}
              </Badge>
            )}
          </div>
          {plugin.description && (
            <p className="text-muted-foreground text-xs leading-relaxed">
              {plugin.description}
            </p>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <SourcePath source={plugin.source} />
            {total > 0 && (
              <div className="text-muted-foreground flex items-center gap-2 text-[length:calc(11px*var(--lw-font-scale,1))]">
                {mcps.length > 0 && (
                  <span>
                    {mcps.length} {mcps.length === 1 ? "MCP" : "MCPs"}
                  </span>
                )}
                {skills.length > 0 && (
                  <span>
                    {skills.length} {skills.length === 1 ? "skill" : "skills"}
                  </span>
                )}
                {hooks.length > 0 && (
                  <span>
                    {hooks.length} {hooks.length === 1 ? "hook" : "hooks"}
                  </span>
                )}
              </div>
            )}
          </div>
          {plugin.disabled && (
            <p className="text-muted-foreground text-xs leading-relaxed">
              {plugin.disabled}
            </p>
          )}
        </div>
      </div>

      {expanded && (
        <div className="border-border bg-foreground/[0.02] border-t px-4 py-3 pl-12">
          {total === 0 ? (
            <Empty className="py-3">
              <EmptyHeader>
                <EmptyDescription>
                  No bundled MCP servers, skills, or hooks.
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : (
            <div className="flex flex-col gap-3">
              {mcps.length > 0 && (
                <div className="flex flex-col gap-1">
                  <span className="text-muted-foreground text-[length:calc(11px*var(--lw-font-scale,1))] font-medium uppercase tracking-wider">
                    MCP servers
                  </span>
                  <div className="border-border bg-background divide-border divide-y rounded-lg border">
                    {mcps.map((server) => (
                      <McpRow
                        key={server.id}
                        server={server}
                        slug={slug}
                        byId={byId}
                      />
                    ))}
                  </div>
                </div>
              )}
              {skills.length > 0 && (
                <div className="flex flex-col gap-1">
                  <span className="text-muted-foreground text-[length:calc(11px*var(--lw-font-scale,1))] font-medium uppercase tracking-wider">
                    Skills
                  </span>
                  <div className="border-border bg-background divide-border divide-y rounded-lg border">
                    {skills.map((skill) => (
                      <SkillRow
                        key={skill.id}
                        skill={skill}
                        slug={slug}
                        onOpen={onOpenSkill}
                        onReveal={onRevealSkill}
                      />
                    ))}
                  </div>
                </div>
              )}
              {hooks.length > 0 && (
                <div className="flex flex-col gap-1">
                  <span className="text-muted-foreground text-[length:calc(11px*var(--lw-font-scale,1))] font-medium uppercase tracking-wider">
                    Hooks
                  </span>
                  <div className="border-border bg-background divide-border divide-y rounded-lg border px-3 py-1">
                    {hooks.map((hook) => (
                      <HookRow key={hook.id} hook={hook} />
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function SkillFileDialog({
  slug,
  skill,
  onClose,
  onReveal,
}: {
  slug: string;
  skill: SetupDoc | null;
  onClose: () => void;
  onReveal: (slug: string, id: string) => void;
}) {
  const [file, setFile] = useState<SetupFile | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!skill) {
      setFile(null);
      setError(null);
      return;
    }
    const surface = window.desktop?.agentSetup;
    if (!surface) return;
    let gone = false;
    setFile(null);
    setError(null);
    surface.open(slug, skill.id).then(
      (next) => !gone && setFile(next),
      (failure: unknown) =>
        !gone && setError(ipcMessage(failure, "Could not open that file.")),
    );
    return () => {
      gone = true;
    };
  }, [slug, skill]);

  return (
    <Dialog open={skill !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="flex max-h-[80vh] max-w-2xl flex-col overflow-hidden">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            {skill && <AgentMark kind={skill.agent} className="size-4" />}
            <span>{skill?.name}</span>
          </DialogTitle>
          <DialogDescription className="font-mono text-xs">
            {skill?.source}
          </DialogDescription>
        </DialogHeader>
        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto pr-1">
          {file?.truncated && (
            <Alert>
              <HugeiconsIcon icon={Alert02Icon} strokeWidth={1.8} />
              <AlertDescription>
                This file is longer than one read takes; what is shown is its
                start.
              </AlertDescription>
            </Alert>
          )}
          {file?.frontmatter && (
            <pre className="bg-foreground/[0.04] text-muted-foreground overflow-x-auto rounded-lg p-3 font-mono text-xs leading-relaxed whitespace-pre">
              {file.frontmatter}
            </pre>
          )}
          {file && <MarkdownBody source={file.body} />}
          {error && (
            <p
              role="alert"
              className="text-destructive text-[length:calc(13px*var(--lw-font-scale,1))]"
            >
              {error}
            </p>
          )}
          {!file && !error && (
            <ListSkeleton label="Reading file" rows={4} className="px-0" />
          )}
        </div>
        {skill && (
          <div className="flex justify-end border-t pt-3">
            <Button
              size="sm"
              variant="outline"
              onClick={() => onReveal(slug, skill.id)}
            >
              <HugeiconsIcon
                icon={FolderOpenIcon}
                className="size-3.5"
                strokeWidth={1.8}
                aria-hidden="true"
              />
              Reveal in Finder
            </Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function AttachedView({ project }: { project: Project }) {
  const { setup, error } = useAgentSetup(project.slug, [project.path ?? ""]);
  const [inventory, setInventory] = useState<ConnectorInventory | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [agentFilter, setAgentFilter] = useState<SetupAgent | "all">("all");
  const [openSkill, setOpenSkill] = useState<SetupDoc | null>(null);
  const query = useSettingsSearch((state) => state.query);

  useEffect(() => {
    const surface = window.desktop?.connectors;
    if (!surface) return;
    let gone = false;
    surface.inventory(project.slug, "claude").then(
      (next) => !gone && setInventory(next),
      () => {},
    );
    return () => {
      gone = true;
    };
  }, [project.slug]);

  const refresh = useCallback(async () => {
    setRefreshing(true);
    window.dispatchEvent(new Event(SETUP_CHANGED));
    try {
      const surface = window.desktop?.connectors;
      if (surface) {
        setInventory(await surface.refresh(project.slug, "claude"));
      }
    } catch (failure) {
      notify("error", "Could not refresh connectors", {
        description: ipcMessage(failure, "Try again."),
      });
    } finally {
      setRefreshing(false);
    }
  }, [project.slug]);

  const revealSkill = useCallback(async (slug: string, id: string) => {
    try {
      await window.desktop?.agentSetup.reveal(slug, id);
    } catch (failure) {
      notify("error", "Could not reveal file", {
        description: ipcMessage(failure, "That file could not be shown."),
      });
    }
  }, []);

  const pluginKeys = useMemo(
    () =>
      new Set((setup?.plugins ?? []).map((p) => `${p.agent}\u0000${p.name}`)),
    [setup?.plugins],
  );

  const mcpById = useMemo(
    () => new Map((setup?.mcp ?? []).map((server) => [server.id, server])),
    [setup?.mcp],
  );

  const claudeAiConnectors = useMemo(
    () => (inventory?.connectors ?? []).filter((c) => c.source === "claude-ai"),
    [inventory?.connectors],
  );

  const standaloneMcps = useMemo(
    () =>
      (setup?.mcp ?? []).filter(
        (m) => !m.plugin || !pluginKeys.has(`${m.agent}\u0000${m.plugin}`),
      ),
    [setup?.mcp, pluginKeys],
  );

  const standaloneSkills = useMemo(
    () =>
      (setup?.skills ?? []).filter(
        (s) => !s.plugin || !pluginKeys.has(`${s.agent}\u0000${s.plugin}`),
      ),
    [setup?.skills, pluginKeys],
  );

  const plugins = setup?.plugins ?? [];

  const matchesAgent = (agent: SetupAgent) =>
    agentFilter === "all" || agentFilter === agent;

  const visibleConnectors = claudeAiConnectors.filter(
    (c) =>
      matchesAgent(c.agent) &&
      matches(query, c.name, c.error, AGENT_NAMES[c.agent], "claude.ai"),
  );

  const visibleMcps = standaloneMcps.filter(
    (m) =>
      matchesAgent(m.agent) &&
      matches(
        query,
        m.name,
        m.target ?? undefined,
        m.source,
        AGENT_NAMES[m.agent],
        SCOPE_LABELS[m.scope],
      ),
  );

  const visibleSkills = standaloneSkills.filter(
    (s) =>
      matchesAgent(s.agent) &&
      matches(
        query,
        s.name,
        s.description ?? undefined,
        s.source,
        AGENT_NAMES[s.agent],
        SCOPE_LABELS[s.scope],
      ),
  );

  const visiblePlugins = plugins.filter((p) => {
    if (!matchesAgent(p.agent)) return false;
    const bundledMcps = (setup?.mcp ?? []).filter(
      (m) => m.plugin === p.name && m.agent === p.agent,
    );
    const bundledSkills = (setup?.skills ?? []).filter(
      (s) => s.plugin === p.name && s.agent === p.agent,
    );
    const bundledHooks = (setup?.hooks ?? []).filter(
      (h) => h.plugin === p.name && h.agent === p.agent,
    );
    return matches(
      query,
      p.name,
      p.displayName,
      p.description ?? undefined,
      p.source,
      AGENT_NAMES[p.agent],
      ...bundledMcps.map((m) => m.name),
      ...bundledSkills.map((s) => s.name),
      ...bundledHooks.map((h) => h.event),
    );
  });

  const sections: SettingsSectionSpec[] = [];

  if (error) {
    sections.push({
      title: "Error",
      hideTitle: true,
      content: (
        <p
          role="alert"
          className="text-destructive text-[length:calc(13px*var(--lw-font-scale,1))]"
        >
          {error}
        </p>
      ),
    });
  }

  if (setup && setup.unreadable.length > 0) {
    sections.push({
      title: "Unreadable files",
      hideTitle: true,
      content: (
        <Alert>
          <HugeiconsIcon icon={Alert02Icon} strokeWidth={1.8} />
          <AlertTitle>Some config files could not be read</AlertTitle>
          <AlertDescription className="font-mono">
            {setup.unreadable.join(", ")}
          </AlertDescription>
        </Alert>
      ),
    });
  }

  if (!setup && !error) {
    sections.push({
      title: "Reading",
      hideTitle: true,
      content: (
        <ListSkeleton
          label={`Reading ${project.name}’s attached tools`}
          rows={4}
          className="px-0"
        />
      ),
    });
  }

  if (setup && !setup.folder) {
    sections.push({
      title: "No folder",
      hideTitle: true,
      content: (
        <SettingsCard>
          <Empty className="py-8">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <HugeiconsIcon icon={FolderOpenIcon} strokeWidth={1.8} />
              </EmptyMedia>
              <EmptyTitle>
                This project has no folder on this machine
              </EmptyTitle>
              <EmptyDescription>
                Link a folder to inspect project-scoped MCP servers, skills, and
                plugins alongside user config.
              </EmptyDescription>
            </EmptyHeader>
            <EmptyContent>
              <EmptyActionLink
                to="/settings/projects/$slug"
                params={{ slug: project.slug }}
                icon={Settings01Icon}
              >
                Open project settings
              </EmptyActionLink>
            </EmptyContent>
          </Empty>
        </SettingsCard>
      ),
    });
  }

  if (setup) {
    sections.push({
      title: "Agents",
      hideTitle: true,
      keywords: AGENTS.map((a) => AGENT_NAMES[a]).join(" "),
      content: (
        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            size="sm"
            variant={agentFilter === "all" ? "secondary" : "ghost"}
            className="h-7 rounded-lg px-2.5 text-xs"
            onClick={() => setAgentFilter("all")}
          >
            All agents
          </Button>
          {AGENTS.map((agent) => (
            <Button
              key={agent}
              size="sm"
              variant={agentFilter === agent ? "secondary" : "ghost"}
              className="h-7 gap-1.5 rounded-lg px-2.5 text-xs"
              onClick={() => setAgentFilter(agent)}
            >
              <AgentMark kind={agent} className="size-3.5 shrink-0" />
              {AGENT_NAMES[agent]}
            </Button>
          ))}
        </div>
      ),
    });

    const mcpCount = visibleConnectors.length + visibleMcps.length;
    sections.push({
      title: "Connectors & MCPs",
      icon: <HugeiconsIcon icon={McpServerIcon} className="size-4 shrink-0" />,
      keywords:
        "mcp connector server claude codex opencode antigravity claude.ai",
      content: (
        <SettingsCard className="overflow-hidden">
          {mcpCount === 0 ? (
            <Empty className="py-6">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <HugeiconsIcon icon={McpServerIcon} strokeWidth={1.8} />
                </EmptyMedia>
                <EmptyTitle>No connectors or MCP servers</EmptyTitle>
                <EmptyDescription>
                  No MCP servers or account connectors match this view.
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : (
            <div className="divide-border divide-y">
              {visibleConnectors.map((connector) => (
                <ConnectorRow
                  key={`claude-ai:${connector.name}`}
                  connector={connector}
                />
              ))}
              {visibleMcps.map((server) => (
                <McpRow
                  key={server.id}
                  server={server}
                  slug={project.slug}
                  byId={mcpById}
                />
              ))}
            </div>
          )}
        </SettingsCard>
      ),
    });

    sections.push({
      title: "Skills",
      icon: (
        <HugeiconsIcon icon={MagicWand01Icon} className="size-4 shrink-0" />
      ),
      keywords: "skill skills SKILL.md",
      content: (
        <SettingsCard className="overflow-hidden">
          {visibleSkills.length === 0 ? (
            <Empty className="py-6">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <HugeiconsIcon icon={MagicWand01Icon} strokeWidth={1.8} />
                </EmptyMedia>
                <EmptyTitle>No skills</EmptyTitle>
                <EmptyDescription>No skills match this view.</EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : (
            <div className="divide-border divide-y">
              {visibleSkills.map((skill) => (
                <SkillRow
                  key={skill.id}
                  skill={skill}
                  slug={project.slug}
                  onOpen={setOpenSkill}
                  onReveal={(slug, id) => void revealSkill(slug, id)}
                />
              ))}
            </div>
          )}
        </SettingsCard>
      ),
    });

    sections.push({
      title: "Plugins",
      icon: <HugeiconsIcon icon={PuzzleIcon} className="size-4 shrink-0" />,
      keywords: "plugin plugins bundle hook system antigravity",
      content: (
        <SettingsCard className="overflow-hidden">
          {visiblePlugins.length === 0 ? (
            <Empty className="py-6">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <HugeiconsIcon icon={PuzzleIcon} strokeWidth={1.8} />
                </EmptyMedia>
                <EmptyTitle>No plugins</EmptyTitle>
                <EmptyDescription>No plugins match this view.</EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : (
            <div className="divide-border divide-y">
              {visiblePlugins.map((plugin) => (
                <PluginRow
                  key={plugin.id}
                  plugin={plugin}
                  mcps={(setup.mcp ?? []).filter(
                    (m) => m.plugin === plugin.name && m.agent === plugin.agent,
                  )}
                  skills={(setup.skills ?? []).filter(
                    (s) => s.plugin === plugin.name && s.agent === plugin.agent,
                  )}
                  hooks={(setup.hooks ?? []).filter(
                    (h) => h.plugin === plugin.name && h.agent === plugin.agent,
                  )}
                  slug={project.slug}
                  byId={mcpById}
                  onOpenSkill={setOpenSkill}
                  onRevealSkill={(slug, id) => void revealSkill(slug, id)}
                />
              ))}
            </div>
          )}
        </SettingsCard>
      ),
    });
  }

  return (
    <>
      <SettingsPage
        scope={SCOPE}
        title="Attached"
        description={DESCRIPTION}
        actions={
          <Button
            size="sm"
            variant="outline"
            disabled={refreshing}
            onClick={() => void refresh()}
            className="h-8 gap-1.5 rounded-lg px-3 text-xs"
          >
            <HugeiconsIcon
              icon={refreshing ? Loading03Icon : Refresh01Icon}
              className={cn(
                "size-3.5",
                refreshing && "animate-spin motion-reduce:animate-none",
              )}
              strokeWidth={1.8}
              aria-hidden="true"
            />
            {refreshing ? "Refreshing" : "Refresh"}
          </Button>
        }
        sections={sections}
      />
      <SkillFileDialog
        slug={project.slug}
        skill={openSkill}
        onClose={() => setOpenSkill(null)}
        onReveal={(slug, id) => void revealSkill(slug, id)}
      />
    </>
  );
}

/**
 * Settings › Attached (FE-249): every MCP server, account connector, skill,
 * and plugin a project loads across Claude Code, Codex, OpenCode, and
 * Antigravity.
 */
export function ProjectAttachedPage() {
  const project = useSettingsProject();
  if (!project)
    return (
      <SettingsPage
        scope={SCOPE}
        title="Attached"
        description={DESCRIPTION}
        sections={[
          {
            title: "No project",
            hideTitle: true,
            content: (
              <SettingsCard>
                <Empty className="py-8">
                  <EmptyHeader>
                    <EmptyMedia variant="icon">
                      <HugeiconsIcon icon={PuzzleIcon} strokeWidth={1.8} />
                    </EmptyMedia>
                    <EmptyTitle>No projects yet</EmptyTitle>
                    <EmptyDescription>
                      Add a project to see its attached tools.
                    </EmptyDescription>
                  </EmptyHeader>
                </Empty>
              </SettingsCard>
            ),
          },
        ]}
      />
    );
  return <AttachedView key={project.slug} project={project} />;
}
