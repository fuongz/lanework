import { Clock01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useState } from "react";
import type { MobileAuditRow, MobileDevice } from "#/../shared/mobile-settings";
import { SETTINGS_BUTTON } from "#/components/shared/settings/settings-page";
import { Button } from "#/components/ui/button";
import {
  Empty,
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
import { relativeTime } from "#/lib/relative-time";

type Detail = NonNullable<MobileAuditRow["detail"]>;

const PAGE = 20;

const count = (n: number, one: string, many: string) =>
  `${n} ${n === 1 ? one : many}`;

const word = (value: unknown): string | null =>
  typeof value === "string" && value !== "" ? value : null;

// NOTE: Result words fixed by BE-46 (docs/protocol.md, Audit); a refusal's
// result is a contracts ERROR_CODES value. Anything else shows as it is.
const RESULT_WORDS: Record<string, string> = {
  sent: "delivered",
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
        note: word(d.fault) ?? undefined,
      };
    case "rpc_refused":
      return {
        event: "Request refused",
        note: word(d.code) ?? undefined,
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
 * Shows the first page of rows, with "Show more" for the rest.
 */
export function MobileAudit({
  rows,
  devices,
}: {
  rows: MobileAuditRow[] | null;
  devices: MobileDevice[];
}) {
  const [shown, setShown] = useState(PAGE);
  if (rows === null) return null;
  if (rows.length === 0)
    return (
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
    );
  // NOTE: Rows have no id: the time, kind and device name a row, and a
  // counter tells apart two that share all three.
  const seen = new Map<string, number>();
  const keyed = rows.slice(0, shown).map((row) => {
    const base = `${row.at}-${row.kind}-${row.deviceId ?? ""}`;
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    return { row, key: `${base}-${n}` };
  });
  return (
    <>
      <ul className="border-border divide-border flex flex-col divide-y rounded-xl border">
        {keyed.map(({ row, key }) => {
          const { event, note } = describe(row.kind, row.detail);
          const who = whoOf(row, devices);
          const second = [who, note].filter(Boolean).join(", ");
          return (
            <li
              key={key}
              className="flex items-start justify-between gap-6 px-4 py-3"
            >
              <div className="flex min-w-0 flex-col gap-0.5">
                <span className="text-[13px] font-medium">{event}</span>
                {second && (
                  <span className="text-muted-foreground truncate text-xs">
                    {second}
                  </span>
                )}
              </div>
              <Tooltip>
                <TooltipTrigger
                  render={
                    <span className="text-muted-foreground shrink-0 text-xs tabular-nums" />
                  }
                >
                  {relativeTime(new Date(row.at).toISOString(), Date.now())}
                </TooltipTrigger>
                <TooltipContent>
                  {new Date(row.at).toLocaleString()}
                </TooltipContent>
              </Tooltip>
            </li>
          );
        })}
      </ul>
      {rows.length > shown && (
        <div className="flex justify-center pt-1">
          <Button
            size="lg"
            variant="outline"
            className={SETTINGS_BUTTON}
            onClick={() => setShown(shown + PAGE)}
          >
            Show more
          </Button>
        </div>
      )}
    </>
  );
}
