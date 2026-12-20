import { useEffect, useRef, useState } from "react";
import type {
  MobileGatewayStatus,
  MobilePairing,
  MobilePairingRequest,
} from "#/../shared/mobile-settings";
import { Button } from "#/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "#/components/ui/dialog";
import { notify } from "#/stores/notify";
import { ProjectChecklist } from "./mobile-section.projects";

export const PAIR_START_TEXT = {
  "gateway-off": "Turn on the gateway first.",
  "device-limit": "Five phones are already paired. Revoke one to pair another.",
} as const;

/** `14:59`: what is left of the code's 15 minutes. */
function clock(ms: number) {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const minutes = Math.floor(total / 60);
  return `${minutes}:${String(total % 60).padStart(2, "0")}`;
}

type Phase =
  | { kind: "starting" }
  | { kind: "failed"; text: string }
  | { kind: "code"; pairing: MobilePairing }
  | { kind: "request"; pairing: MobilePairing; request: MobilePairingRequest }
  | { kind: "expired"; text: string };

const ENDED_TEXT: Record<string, string> = {
  expired: "Code expired. Codes last 15 minutes.",
  timeout: "Nobody answered in time, so the request was refused.",
  aborted: "The phone hung up before you answered.",
  attempts: "Too many wrong tries, so the code was closed.",
  replaced: "A newer code replaced this one.",
  disabled: "The gateway was switched off.",
  cancelled: "The code was cancelled.",
};

/**
 * The pairing dialog (FE-238 D3): the QR and a countdown, then, once a phone
 * has scanned it, the six digits to compare and Allow or Deny.
 *
 * The dialog follows main: it starts a code when it opens and re-reads
 * `pending()` only when the pushed status says `pairing` changed. It closes
 * itself when the code ends by allow or deny.
 */
export function PairDialog({
  open,
  onOpenChange,
  status,
  adopt = false,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  status: MobileGatewayStatus | null;
  /**
   * Open on the code main already holds instead of starting one: a request
   * must always be answerable here, even when this dialog did not start the
   * code (a code opened elsewhere, or the dialog was closed and reopened).
   */
  adopt?: boolean;
}) {
  const [phase, setPhase] = useState<Phase>({ kind: "starting" });
  const [projects, setProjects] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [attempt, setAttempt] = useState(0);

  const codeId = "pairing" in phase ? phase.pairing.codeId : null;

  // Start a code each time the dialog opens, or "New code" is pressed.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` is the retry trigger.
  useEffect(() => {
    if (!open) return;
    let disposed = false;
    setPhase({ kind: "starting" });
    setProjects([]);
    if (adopt) {
      const held = status?.pairing;
      if (held)
        setPhase({
          kind: "code",
          pairing: {
            url: "",
            qr: "",
            codeId: held.codeId,
            expiresAt: held.expiresAt,
            confirmSas: true,
          },
        });
      else onOpenChange(false);
      return;
    }
    void window.desktop?.mobile
      .startPairing()
      .then((result) => {
        if (disposed) return;
        setPhase(
          result.ok
            ? { kind: "code", pairing: result }
            : { kind: "failed", text: PAIR_START_TEXT[result.reason] },
        );
      })
      .catch(() => {
        if (!disposed)
          setPhase({ kind: "failed", text: "Could not open a pairing code." });
      });
    return () => {
      disposed = true;
    };
  }, [open, attempt]);

  // Re-read the held request only when the pushed `pairing` changes.
  const pairing = status?.pairing ?? null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `pairing` is read through its parts below.
  useEffect(() => {
    if (!open || !codeId) return;
    let disposed = false;
    void window.desktop?.mobile
      .pending()
      .then((state) => {
        if (disposed) return;
        setPhase((current) => {
          if (!("pairing" in current)) return current;
          const mine = current.pairing;
          if (state.ended && state.ended.codeId === mine.codeId) {
            if (
              state.ended.reason === "allowed" ||
              state.ended.reason === "denied"
            ) {
              queueMicrotask(() => onOpenChange(false));
              return current;
            }
            return {
              kind: "expired",
              text: ENDED_TEXT[state.ended.reason] ?? "The code ended.",
            };
          }
          if (state.request)
            return { kind: "request", pairing: mine, request: state.request };
          return { kind: "code", pairing: mine };
        });
      })
      .catch(() => {});
    return () => {
      disposed = true;
    };
  }, [open, codeId, pairing?.codeId, pairing?.pending, pairing === null]);

  // The countdown is the only timer, and only while a code is showing.
  const counting = phase.kind === "code";
  useEffect(() => {
    if (!open || !counting) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [open, counting]);

  // A code still open when the page goes away is cancelled, not left to
  // expire with its secret live.
  const live = useRef(false);
  live.current = phase.kind === "code" || phase.kind === "request";
  useEffect(
    () => () => {
      if (live.current)
        void window.desktop?.mobile.cancelPairing().catch(() => {});
    },
    [],
  );

  const close = () => {
    if (phase.kind === "code" || phase.kind === "request")
      void window.desktop?.mobile.cancelPairing().catch(() => {});
    onOpenChange(false);
  };

  const answer = (decision: "allow" | "deny") => {
    setBusy(true);
    void window.desktop?.mobile
      .answerPairing(decision, decision === "allow" ? projects : [])
      .catch(() =>
        notify("error", "Could not answer the pairing request", {
          description: "The request may have already ended.",
        }),
      )
      .finally(() => setBusy(false));
  };

  const left =
    phase.kind === "code" ? phase.pairing.expiresAt - now : Number.NaN;
  const lapsed = phase.kind === "code" && left <= 0;

  return (
    <Dialog open={open} onOpenChange={(next) => (next ? null : close())}>
      {/* Many projects: the dialog stops at the window and only the list
          scrolls, so the title and the buttons stay in view. */}
      <DialogContent className="flex max-h-[85vh] flex-col sm:max-w-sm">
        {phase.kind === "request" ? (
          <>
            <DialogHeader>
              <DialogTitle>Allow this phone?</DialogTitle>
              <DialogDescription>
                Check this matches the code on your phone.
              </DialogDescription>
            </DialogHeader>
            <div className="bg-muted/50 flex flex-col items-center gap-1 rounded-lg py-5">
              <span
                className="font-mono text-3xl font-semibold tracking-widest"
                data-testid="pair-sas"
              >
                {phase.request.sas}
              </span>
              <span className="text-muted-foreground max-w-full truncate px-4 text-[length:calc(13px*var(--lw-font-scale,1))]">
                {phase.request.deviceName}
              </span>
            </div>
            <div className="flex min-h-0 flex-col gap-1">
              <span className="text-[length:calc(13px*var(--lw-font-scale,1))] font-medium">
                Projects this phone may see
              </span>
              <span className="text-muted-foreground text-xs">
                {projects.length === 0
                  ? "None are selected."
                  : `${projects.length} selected.`}{" "}
                You can change this later.
              </span>
              <ProjectChecklist
                value={projects}
                onChange={setProjects}
                className="border-border mt-1 rounded-lg border"
              />
            </div>
            <DialogFooter>
              <Button
                variant="outline"
                size="lg"
                disabled={busy}
                onClick={() => answer("deny")}
              >
                Deny
              </Button>
              <Button size="lg" disabled={busy} onClick={() => answer("allow")}>
                Allow
              </Button>
            </DialogFooter>
          </>
        ) : phase.kind === "expired" || lapsed ? (
          <>
            <DialogHeader>
              <DialogTitle>Code expired</DialogTitle>
              <DialogDescription>
                {phase.kind === "expired" ? phase.text : ENDED_TEXT.expired}
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button variant="outline" size="lg" onClick={close}>
                Close
              </Button>
              <Button size="lg" onClick={() => setAttempt((n) => n + 1)}>
                New code
              </Button>
            </DialogFooter>
          </>
        ) : phase.kind === "failed" ? (
          <>
            <DialogHeader>
              <DialogTitle>Cannot pair yet</DialogTitle>
              <DialogDescription>{phase.text}</DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button variant="outline" size="lg" onClick={close}>
                Close
              </Button>
            </DialogFooter>
          </>
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>Pair a phone</DialogTitle>
              <DialogDescription>
                Scan this code with the Lanework app on your phone.
              </DialogDescription>
            </DialogHeader>
            <div className="flex flex-col items-center gap-2">
              {phase.kind === "code" && phase.pairing.qr ? (
                // An SVG data URL in an <img>: it cannot run script, and the
                // CSP already allows `data:` images.
                <img
                  src={phase.pairing.qr}
                  alt="Pairing QR code"
                  className="size-56 rounded-lg bg-white p-2"
                />
              ) : (
                <div className="bg-muted size-56 animate-pulse rounded-lg" />
              )}
              <span className="text-muted-foreground text-[length:calc(13px*var(--lw-font-scale,1))] tabular-nums">
                {phase.kind === "code"
                  ? `Expires in ${clock(left)}`
                  : "Opening a code"}
              </span>
            </div>
            <DialogFooter>
              <Button variant="outline" size="lg" onClick={close}>
                Cancel
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
