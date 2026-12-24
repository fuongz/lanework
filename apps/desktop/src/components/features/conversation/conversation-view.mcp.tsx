import {
  ArrowRight01Icon,
  Plug01Icon,
  Wrench01Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useEffect, useState } from "react";
import type {
  ConversationAgent,
  McpServerInfo,
  McpServerState,
  McpServersResult,
} from "#/../shared/conversation";
import { ListSkeleton } from "#/components/shared/loading/skeletons";
import { Badge } from "#/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "#/components/ui/dialog";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "#/components/ui/empty";
import { ipcMessage } from "#/lib/ipc-error";
import { cn } from "#/lib/utils";

type Read =
  | { status: "loading" }
  | { status: "ready"; result: McpServersResult }
  | { status: "error"; message: string };

const STATE_LABELS: Record<McpServerState, string> = {
  connected: "Connected",
  failed: "Failed",
  "needs-auth": "Needs sign-in",
  pending: "Connecting",
  disabled: "Off",
  unknown: "Unknown",
};

const STATE_CLASSES: Record<McpServerState, string> = {
  connected:
    "border-transparent bg-emerald-500/10 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300",
  failed: "border-transparent bg-destructive/10 text-destructive",
  "needs-auth":
    "border-transparent bg-amber-500/10 text-amber-700 dark:bg-amber-500/20 dark:text-amber-300",
  pending: "text-muted-foreground",
  disabled: "text-muted-foreground",
  unknown: "text-muted-foreground",
};

/** `1 tool`, `12 tools`, or nothing when the count is not known. */
function toolCount(server: McpServerInfo): string {
  if (server.tools === null) return "Tools not listed";
  return `${server.tools} ${server.tools === 1 ? "tool" : "tools"}`;
}

/** One server: its name, state and tool count, and its Instructions on open. */
function ServerRow({ server }: { server: McpServerInfo }) {
  const [open, setOpen] = useState(false);
  const detail =
    server.transport === "unknown"
      ? null
      : [server.transport === "http" ? "HTTP" : "stdio", server.where]
          .filter(Boolean)
          .join(" ");
  return (
    <li className="rounded-lg border border-border">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((was) => !was)}
        className="flex w-full items-start gap-2.5 rounded-lg px-3 py-2.5 text-left outline-none hover:bg-muted/50 focus-visible:ring-[3px] focus-visible:ring-ring/50"
      >
        <HugeiconsIcon
          icon={ArrowRight01Icon}
          strokeWidth={2}
          aria-hidden="true"
          className={cn(
            "mt-0.5 size-3.5 shrink-0 text-muted-foreground transition-transform",
            open && "rotate-90",
          )}
        />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="truncate font-medium">{server.name}</span>
          {detail && (
            <span className="truncate text-muted-foreground">{detail}</span>
          )}
        </span>
        <span className="shrink-0 self-center text-muted-foreground">
          {toolCount(server)}
        </span>
        <Badge
          variant="outline"
          className={cn("shrink-0 self-center", STATE_CLASSES[server.state])}
        >
          {STATE_LABELS[server.state]}
        </Badge>
      </button>
      {open && (
        <div className="flex flex-col gap-3 border-t border-border px-3 py-3">
          {server.error && <p className="text-destructive">{server.error}</p>}
          <section className="flex flex-col gap-1.5">
            <h3 className="font-medium">Instructions</h3>
            {server.instructions ? (
              <pre className="max-h-64 overflow-auto rounded-md bg-muted px-2.5 py-2 font-mono text-[length:calc(0.6875rem*var(--lw-font-scale,1))]/relaxed break-words whitespace-pre-wrap select-text">
                {server.instructions}
              </pre>
            ) : (
              <p className="text-muted-foreground">
                {server.error
                  ? "Not read."
                  : "This server sent no instructions."}
              </p>
            )}
          </section>
          {server.toolNames.length > 0 && (
            <section className="flex flex-col gap-1.5">
              <h3 className="font-medium">Tools</h3>
              <ul className="flex max-h-32 flex-wrap gap-1 overflow-auto">
                {server.toolNames.map((name) => (
                  <li
                    key={name}
                    className="flex items-center gap-1 rounded-md bg-muted px-1.5 py-0.5 font-mono text-[length:calc(0.6875rem*var(--lw-font-scale,1))] select-text"
                  >
                    <HugeiconsIcon
                      icon={Wrench01Icon}
                      strokeWidth={2}
                      aria-hidden="true"
                      className="size-3 shrink-0 text-muted-foreground"
                    />
                    {name}
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      )}
    </li>
  );
}

function Body({ read }: { read: Read }) {
  if (read.status === "loading")
    return <ListSkeleton label="Reading the MCP servers" rows={3} lines={2} />;
  if (read.status === "error")
    return (
      <Empty>
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <HugeiconsIcon icon={Plug01Icon} strokeWidth={1.8} />
          </EmptyMedia>
          <EmptyTitle>Could not read the MCP servers</EmptyTitle>
          <EmptyDescription>{read.message}</EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  const { started, servers } = read.result;
  if (!servers.length)
    return (
      <Empty>
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <HugeiconsIcon icon={Plug01Icon} strokeWidth={1.8} />
          </EmptyMedia>
          <EmptyTitle>
            {started ? "No MCP servers" : "No session running yet"}
          </EmptyTitle>
          <EmptyDescription>
            {started
              ? "This session loaded no MCP servers."
              : "A session lists its MCP servers once it has started. Send a message, then try /mcp again."}
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  return (
    <ul className="flex min-h-0 flex-col gap-2 overflow-y-auto">
      {servers.map((server) => (
        <ServerRow key={server.name} server={server} />
      ))}
    </ul>
  );
}

/**
 * The composer's `/mcp` (FE-245): a read-only list of the MCP servers this
 * Claude session got, with their state, tool count and Instructions. Asked
 * again every time it opens; nothing here toggles or reconnects a server.
 *
 * @returns `onMcp` for the composer, and the dialog to draw.
 */
export function useMcpPanel({
  project,
  agent,
  id,
}: {
  project: string | null;
  agent: ConversationAgent | null;
  id: string;
}) {
  const [open, setOpen] = useState(false);
  const [read, setRead] = useState<Read>({ status: "loading" });

  useEffect(() => {
    if (!open || !project || !agent) return;
    let current = true;
    setRead({ status: "loading" });
    window.desktop?.conversation
      .mcpServers(project, agent, id)
      .then((result) => current && setRead({ status: "ready", result }))
      .catch(
        (failure) =>
          current &&
          setRead({
            status: "error",
            message: ipcMessage(failure, "Try again in a moment."),
          }),
      );
    return () => {
      current = false;
    };
  }, [open, project, agent, id]);

  const dialog = (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="flex max-h-[85vh] flex-col sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>MCP servers</DialogTitle>
          <DialogDescription>
            What this session loaded. Read-only: nothing is switched on, off or
            reconnected here.
          </DialogDescription>
        </DialogHeader>
        <Body read={read} />
      </DialogContent>
    </Dialog>
  );

  return {
    onMcp: agent === "claude" ? () => setOpen(true) : undefined,
    dialog,
  };
}
