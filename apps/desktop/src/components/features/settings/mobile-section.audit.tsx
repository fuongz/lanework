import {
  ArrowLeft01Icon,
  ArrowRight01Icon,
  Clock01Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useEffect, useRef, useState } from "react";
import type { MobileAuditRow, MobileDevice } from "#/../shared/mobile-settings";
import { ListSkeleton } from "#/components/shared/loading/skeletons";
import { SETTINGS_BUTTON } from "#/components/shared/settings/settings-page";
import { Button } from "#/components/ui/button";
import {
  Dialog,
  DialogContent,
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
import { ScrollArea } from "#/components/ui/scroll-area";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "#/components/ui/tooltip";
import { relativeTime } from "#/lib/relative-time";

type Detail = NonNullable<MobileAuditRow["detail"]>;

const TH =
  "border-border text-muted-foreground h-8 border-b px-3 text-left text-[length:calc(11px*var(--lw-font-scale,1))] font-medium whitespace-nowrap first:pl-4 last:pr-4";
const TD =
  "border-border border-b px-3 py-2 align-top first:pl-4 last:pr-4 [tr:last-child>&]:border-b-0";

// NOTE: Main answers at most AUDIT_LIST_MAX (200) rows, newest first, so the
// pages are cut here from the one list (2026-12-17).
const PAGE_SIZE = 25;

const count = (n: number, one: string, many: string) =>
  `${n} ${n === 1 ? one : many}`;

const word = (value: unknown): string | null =>
  typeof value === "string" && value !== "" ? value : null;

// NOTE: Result words fixed by BE-46 (docs/protocol.md, Audit); a refusal's
// result is a contracts ERROR_CODES value. Anything else shows as it is.
const RESULT_WORDS: Record<string, string> = {
  sent: "delivered",
  created: "made a new conversation",
  existing: "opened the one there",
  cleared: "started over",
  wrapped: "handed off to a new conversation",
  running: "still wrapping up",
  held: "waiting for approval on this Mac",
  stopped: "stopped",
  allowed: "allowed",
  denied: "denied",
  expired: "expired before an answer",
  dropped: "dropped",
  failed: "failed",
  unauthorized: "refused, not signed in",
  forbidden_scope: "refused, project not shared",
  rate_limited: "refused, too many requests",
  gone: "refused, the session is gone",
  managed: "refused, the session is run by Lanework",
  worker: "refused, the session belongs to a worker",
  terminal: "refused, the session runs in a terminal",
  not_ready: "refused, the session was not ready",
  invalid: "refused, invalid request",
  unsupported_capability: "refused, not supported",
  unsupported_method: "refused, not supported",
  revoked: "refused, the phone was revoked",
  too_large: "refused, too large",
  internal: "failed on this Mac",
  busy: "refused, the assistant was busy",
};

const result = (value: unknown): string | undefined => {
  const w = word(value);
  return w === null ? undefined : (RESULT_WORDS[w] ?? w);
};

/**
 * One audit row in plain words: the event, and a short detail if it has one.
 *
 * The contract sends a kind as a string, so a kind this build does not know
 * is shown as it is.
 */
function describe(
  kind: string,
  detail: Detail | null,
): { event: string; note?: string } {
  const d = detail ?? {};
  switch (kind) {
    case "gateway_enabled":
      return { event: "Gateway turned on" };
    case "gateway_disabled":
      return { event: "Gateway turned off" };
    case "kill_switch":
      return { event: "Kill switch used" };
    case "listener_bound":
      return {
        event: "Started listening",
        note:
          word(d.interface) && typeof d.port === "number"
            ? `${d.interface}, port ${d.port}`
            : undefined,
      };
    case "listener_failed":
      return {
        event: "Could not start listening",
        note: word(d.reason) ?? undefined,
      };
    case "interface_changed":
      return {
        event: "Network changed",
        note: word(d.interface) ?? undefined,
      };
    case "pairing_opened":
      return { event: "Pairing code opened" };
    case "pairing_closed":
      return {
        event: "Pairing code closed",
        note: word(d.reason) ?? undefined,
      };
    case "pair_requested":
      return { event: "A phone asked to pair" };
    case "pair_allowed":
      return {
        event: "Phone paired",
        note:
          typeof d.projects === "number"
            ? count(d.projects, "project", "projects")
            : undefined,
      };
    case "pair_denied":
      return {
        event: d.reason === "timeout" ? "Pairing timed out" : "Pairing denied",
      };
    case "pair_refused":
      return {
        event: "Pairing attempt refused",
        note: word(d.reason) ?? undefined,
      };
    case "ticket_refused":
      return {
        event: "Connection attempt refused",
        note: word(d.reason) ?? undefined,
      };
    case "device_revoked":
      return {
        event: d.by === "phone" ? "Phone removed itself" : "Phone revoked",
      };
    case "device_expired":
      return {
        event: "Phone expired",
        note:
          typeof d.idleDays === "number"
            ? `idle for ${count(d.idleDays, "day", "days")}`
            : undefined,
      };
    case "device_send_approval":
      return {
        event: d.on
          ? "Sending now needs approval on this Mac"
          : "Sending no longer needs approval",
      };
    case "keep_awake":
      return {
        event: d.on ? "Keep awake turned on" : "Keep awake turned off",
      };
    case "socket_opened":
      return { event: "Phone connected" };
    case "socket_closed":
      return {
        event: "Phone disconnected",
        note: typeof d.code === "number" ? `code ${d.code}` : undefined,
      };
    case "session_subscribed":
      return { event: "Phone opened a conversation" };
    case "session_send":
      return {
        event: "Phone sent a prompt",
        note: result(d.result),
      };
    case "session_stop":
      return {
        event: "Phone asked to stop a session",
        note: result(d.result),
      };
    case "permission_answer":
      return {
        event: "Phone answered a permission request",
        note: word(d.decision) ?? undefined,
      };
    case "assistant_open":
      return { event: "Phone opened the assistant" };
    case "assistant_start":
      return {
        event: "Phone started the assistant",
        note: result(d.result),
      };
    case "assistant_clear":
      return {
        event: "Phone cleared the assistant",
        note: result(d.result),
      };
    case "assistant_wrapup":
      return {
        event: "Phone wrapped up the assistant",
        note: result(d.result),
      };
    case "board_view":
      return { event: "Phone viewed the board" };
    case "board_card":
      return { event: "Phone opened a card" };
    case "held_send_outcome":
      return {
        event: "Held prompt ended",
        note: result(d.result),
      };
    case "proof_refused":
      return {
        event: "Request refused, bad proof",
        note: result(d.fault)?.replaceAll("_", " "),
      };
    case "rpc_refused":
      return {
        event: "Request refused",
        note: result(d.code)?.replaceAll("_", " "),
      };
    default:
      return { event: kind };
  }
}

/**
 * Who: the name saved with the row (BE-46), else the paired device's current
 * name, else a removed phone; nobody for gateway events.
 */
function whoOf(row: MobileAuditRow, devices: MobileDevice[]): string | null {
  if (row.deviceId === null) return null;
  return (
    word(row.detail?.device) ??
    devices.find((device) => device.id === row.deviceId)?.name ??
    "A removed phone"
  );
}

/**
 * "Activity": what the gateway did, newest first (BE-43). Metadata only.
 * Opens in a dialog and reads the list only when opened.
 */
export function MobileAudit({ devices }: { devices: MobileDevice[] }) {
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<MobileAuditRow[] | null>(null);
  const [page, setPage] = useState(0);
  const body = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setRows(null);
    setPage(0);
    const mobile = window.desktop?.mobile;
    if (!mobile) {
      setRows([]);
      return;
    }
    void mobile
      .auditList()
      .then((next) => {
        if (!cancelled) setRows(next);
      })
      .catch(() => {
        if (!cancelled) setRows([]);
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

  // NOTE: Rows have no id: the time, kind and device name a row, and a
  // counter tells apart two that share all three.
  const seen = new Map<string, number>();
  const keyed = (rows ?? []).map((row) => {
    const base = `${row.at}-${row.kind}-${row.deviceId ?? ""}`;
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    return { row, key: `${base}-${n}` };
  });

  const pages = Math.max(1, Math.ceil(keyed.length / PAGE_SIZE));
  const current = Math.min(page, pages - 1);
  const first = current * PAGE_SIZE;
  const shown = keyed.slice(first, first + PAGE_SIZE);
  const turn = (next: number) => {
    setPage(next);
    body.current?.scrollTo({ top: 0 });
  };

  return (
    <>
      <Button
        size="lg"
        variant="outline"
        className={SETTINGS_BUTTON}
        onClick={() => setOpen(true)}
      >
        <HugeiconsIcon
          icon={Clock01Icon}
          strokeWidth={1.8}
          aria-hidden="true"
        />
        Open activity
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="flex max-h-[min(640px,85vh)] flex-col gap-0 overflow-hidden p-0 sm:max-w-2xl">
          <DialogHeader className="border-border shrink-0 border-b px-4 py-3">
            <DialogTitle>Activity</DialogTitle>
          </DialogHeader>
          {rows === null ? (
            <ListSkeleton
              label="Reading activity"
              rows={6}
              lines={1}
              icon={false}
              className="px-4 py-3"
            />
          ) : rows.length === 0 ? (
            <div className="p-4">
              <Empty className="border border-dashed">
                <EmptyHeader>
                  <EmptyMedia variant="icon">
                    <HugeiconsIcon icon={Clock01Icon} strokeWidth={1.8} />
                  </EmptyMedia>
                  <EmptyTitle>No activity yet</EmptyTitle>
                  <EmptyDescription>
                    Pairing, connections and revokes show up here.
                  </EmptyDescription>
                </EmptyHeader>
              </Empty>
            </div>
          ) : (
            <>
              <ScrollArea
                className="flex min-h-0 flex-1 flex-col"
                viewportClassName="h-auto min-h-0 flex-1"
                viewportRef={body}
              >
                <table className="w-full border-separate border-spacing-0 text-left">
                  <thead className="bg-popover sticky top-0 z-10">
                    <tr>
                      <th scope="col" className={TH}>
                        Event
                      </th>
                      <th scope="col" className={TH}>
                        Detail
                      </th>
                      <th scope="col" className={`${TH} text-right`}>
                        Time
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {shown.map(({ row, key }) => {
                      const { event, note } = describe(row.kind, row.detail);
                      const who = whoOf(row, devices);
                      const detail = [who, note].filter(Boolean).join(", ");
                      return (
                        <tr key={key}>
                          <td
                            className={`${TD} text-[length:calc(13px*var(--lw-font-scale,1))] font-medium whitespace-nowrap`}
                          >
                            {event}
                          </td>
                          <td
                            className={`${TD} text-muted-foreground text-xs leading-relaxed`}
                          >
                            {detail}
                          </td>
                          <td
                            className={`${TD} text-muted-foreground text-right text-xs tabular-nums whitespace-nowrap`}
                          >
                            <Tooltip>
                              <TooltipTrigger
                                render={<span className="cursor-default" />}
                              >
                                {relativeTime(
                                  new Date(row.at).toISOString(),
                                  Date.now(),
                                )}
                              </TooltipTrigger>
                              <TooltipContent>
                                {new Date(row.at).toLocaleString()}
                              </TooltipContent>
                            </Tooltip>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </ScrollArea>
              {pages > 1 && (
                <div className="border-border flex shrink-0 items-center justify-between gap-3 border-t px-4 py-2">
                  <span className="text-muted-foreground text-xs tabular-nums">
                    {first + 1}-{first + shown.length} of {keyed.length}
                  </span>
                  <div className="flex items-center gap-1">
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={current === 0}
                      onClick={() => turn(current - 1)}
                    >
                      <HugeiconsIcon
                        icon={ArrowLeft01Icon}
                        strokeWidth={1.8}
                        data-icon="inline-start"
                      />
                      Newer
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={current === pages - 1}
                      onClick={() => turn(current + 1)}
                    >
                      Older
                      <HugeiconsIcon
                        icon={ArrowRight01Icon}
                        strokeWidth={1.8}
                        data-icon="inline-end"
                      />
                    </Button>
                  </div>
                </div>
              )}
            </>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
