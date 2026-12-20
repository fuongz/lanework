import { Copy01Icon, Tick02Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useCallback, useEffect, useState } from "react";
import type {
  MobileDevice,
  MobileGatewayReason,
  MobileGatewayStatus,
} from "#/../shared/mobile-settings";
import {
  SETTINGS_BUTTON,
  SettingsPage,
} from "#/components/shared/settings/settings-page";
import { Button } from "#/components/ui/button";
import { Switch } from "#/components/ui/switch";
import { useCopy } from "#/hooks/use-copy";
import { useHeldSends } from "#/hooks/use-held-sends";
import { notify } from "#/stores/notify";
import { MobileAudit } from "./mobile-section.audit";
import { MobileDevices, MobileDevicesActions } from "./mobile-section.devices";
import { MobileHeldSends } from "./mobile-section.held";
import { NetworkPicker } from "./mobile-section.network";
import { PairDialog } from "./mobile-section.pair-dialog";

/** One sentence per reason code: the contract carries no text of its own. */
const REASON_TEXT: Record<MobileGatewayReason, string> = {
  "secure-storage-unavailable":
    "This Mac cannot encrypt the gateway's key, so it will not start. Unlock your keychain and try again.",
  "no-lan":
    "No LAN address found. Connect to Wi-Fi or Ethernet, or pick another network.",
  "no-tailscale":
    "No Tailscale address found. Start Tailscale or pick a network.",
  "interface-missing":
    "The chosen network has no usable address right now. Reconnect it or pick another.",
  "port-unavailable":
    "Every port the gateway tries is taken. Close what is using them and try again.",
  "bind-failed": "The system refused the address. Pick another network.",
  "identity-failed":
    "The gateway's certificate could not be made or read. Turn it off and on again.",
};

function statusText(status: MobileGatewayStatus): string {
  switch (status.state) {
    case "off":
      return "Off. No phone can reach this Mac.";
    case "listening":
      return `Listening on ${status.address ?? "?"}:${status.port}`;
    case "no-interface":
    case "error":
      return status.reason
        ? REASON_TEXT[status.reason]
        : "The gateway is not listening.";
  }
}

const STATE_LABEL = {
  off: "Off",
  listening: "Listening",
  "no-interface": "Waiting",
  error: "Error",
} as const;

/** Truncated monospace value with a copy button. */
function CopyValue({
  id,
  value,
  what,
}: {
  id: string;
  value: string;
  what: string;
}) {
  const [copied, copy] = useCopy();
  return (
    <div className="flex items-center gap-1">
      <code className="text-muted-foreground max-w-[18rem] truncate text-[length:calc(13px*var(--lw-font-scale,1))] select-all">
        {value}
      </code>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={`Copy ${what}`}
        onClick={() => copy(id, value)}
      >
        <HugeiconsIcon
          icon={copied === id ? Tick02Icon : Copy01Icon}
          strokeWidth={1.8}
          aria-hidden="true"
        />
      </Button>
    </div>
  );
}

/**
 * Settings → Mobile (FE-238, BE-39 and BE-40).
 *
 * Main pushes every status change, so the page reads `status()` once and then
 * follows `onStatus`. The device list is re-read when the number of connected
 * phones changes or a pairing code opens or ends.
 */
export function MobileSection() {
  const [status, setStatus] = useState<MobileGatewayStatus | null>(null);
  const [devices, setDevices] = useState<MobileDevice[] | null>(null);
  const [pairOpen, setPairOpen] = useState(false);
  const [adopt, setAdopt] = useState(false);
  const [busy, setBusy] = useState(false);
  const heldSends = useHeldSends();

  const refresh = useCallback(() => {
    void window.desktop?.mobile
      .status()
      .then(setStatus)
      .catch(() => {});
  }, []);

  useEffect(() => {
    refresh();
    return window.desktop?.mobile.onStatus(setStatus);
  }, [refresh]);

  const connected = status?.connectedDevices;
  const pairingId = status?.pairing?.codeId ?? null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: these are the triggers, not inputs.
  useEffect(() => {
    if (status === null) return;
    void window.desktop?.mobile
      .listDevices()
      .then(setDevices)
      .catch(() => {});
  }, [status === null, connected, pairingId, status?.enabled]);

  const act = (
    call: () => Promise<MobileGatewayStatus> | undefined,
    failure?: string,
  ) => {
    setBusy(true);
    void call()
      ?.then(setStatus)
      .catch(() => {
        if (failure) notify("error", failure);
        refresh();
      })
      .finally(() => setBusy(false));
  };

  const mobile = window.desktop?.mobile;
  const enabled = status?.enabled ?? false;
  const ready = status !== null && !busy;
  const listening = status?.state === "listening";
  const openPair = () => {
    setAdopt(false);
    setPairOpen(true);
  };

  // A held request must always be answerable here, whoever opened the code.
  // It is refused after 120 s, so a request with no dialog opens one.
  const held = status?.pairing?.pending === true;
  useEffect(() => {
    if (held && !pairOpen) {
      setAdopt(true);
      setPairOpen(true);
    }
  }, [held, pairOpen]);

  return (
    <>
      <SettingsPage
        title="Mobile"
        description="Follow and answer your sessions from a paired phone."
        sections={[
          {
            title: "Gateway",
            rows: [
              {
                label: "Mobile gateway",
                description:
                  "Let a paired phone follow and answer your sessions over Tailscale or your local network.",
                keywords: "mobile phone gateway enable remote tailscale lan",
                control: (
                  <Switch
                    aria-label="Mobile gateway"
                    checked={enabled}
                    disabled={!ready}
                    onCheckedChange={(next) =>
                      act(() => mobile?.setEnabled(next))
                    }
                  />
                ),
              },
              {
                label: "Network",
                description:
                  "LAN works only on the same network. Tailscale reaches this Mac from anywhere.",
                keywords: "interface network tailscale lan address wifi",
                control: (
                  <NetworkPicker
                    status={status}
                    disabled={!ready}
                    onChange={(next) =>
                      act(
                        () => mobile?.setInterface(next),
                        "That network cannot be used. Pick another.",
                      )
                    }
                  />
                ),
              },
              {
                label: "Keep this Mac awake while a phone is connected",
                description:
                  "Stops this Mac from sleeping while a phone is connected, so the phone keeps its link. It sleeps as usual once the last phone leaves.",
                byline: status?.awake ? (
                  <span className="flex items-center gap-1.5">
                    <span
                      aria-hidden="true"
                      className="size-1.5 rounded-full bg-emerald-500"
                    />
                    Keeping this Mac awake now.
                  </span>
                ) : undefined,
                keywords: "keep awake sleep caffeinate phone connected",
                control: (
                  <Switch
                    aria-label="Keep this Mac awake while a phone is connected"
                    checked={status?.keepAwake ?? false}
                    disabled={!ready}
                    onCheckedChange={(next) =>
                      act(
                        () => mobile?.setKeepAwake(next),
                        "Couldn't change this setting. Try again.",
                      )
                    }
                  />
                ),
              },
              {
                label: "Status",
                description: status ? statusText(status) : undefined,
                // The errno, quietly, after the reason text.
                byline: status?.detail ? (
                  <code className="font-mono">{status.detail}</code>
                ) : undefined,
                keywords: "status listening address port error connected",
                control: status ? (
                  <span
                    className={
                      status.state === "error"
                        ? "text-destructive text-[length:calc(13px*var(--lw-font-scale,1))] font-medium"
                        : "text-muted-foreground text-[length:calc(13px*var(--lw-font-scale,1))] font-medium"
                    }
                  >
                    {STATE_LABEL[status.state]}
                    {status.state === "listening"
                      ? `, ${status.connectedDevices} connected`
                      : ""}
                  </span>
                ) : undefined,
              },
              ...(status?.pin
                ? [
                    {
                      label: "Certificate pin",
                      description:
                        "A phone checks this when it pairs, so it knows it reached this Mac.",
                      keywords: "certificate pin fingerprint sha256 tls",
                      control: (
                        <CopyValue
                          id="pin"
                          value={status.pin}
                          what="certificate pin"
                        />
                      ),
                    },
                  ]
                : []),
              ...(status?.desktopId
                ? [
                    {
                      label: "This Mac's id",
                      keywords: "desktop id identifier mac",
                      control: (
                        <CopyValue
                          id="desktop-id"
                          value={status.desktopId}
                          what="this Mac's id"
                        />
                      ),
                    },
                  ]
                : []),
              ...(enabled
                ? [
                    {
                      label: "Kill switch",
                      description:
                        "Drop every connected phone and turn the gateway off. Paired phones stay paired.",
                      keywords: "kill switch disconnect revoke off stop",
                      control: (
                        <Button
                          size="lg"
                          variant="destructive"
                          className={`${SETTINGS_BUTTON} border-0`}
                          disabled={!ready}
                          onClick={() => act(() => mobile?.killSwitch())}
                        >
                          Disconnect all and turn off
                        </Button>
                      ),
                    },
                  ]
                : []),
            ],
          },
          ...(heldSends.held.length > 0
            ? [
                {
                  title: "Waiting for approval",
                  keywords: "held prompt approval allow deny phone send",
                  content: (
                    <MobileHeldSends
                      held={heldSends.held}
                      answering={heldSends.answering}
                      onAnswer={heldSends.answer}
                    />
                  ),
                },
              ]
            : []),
          {
            title: "Devices",
            keywords: "devices phones paired pair revoke",
            actions: (
              <MobileDevicesActions
                devices={devices}
                canPair={listening}
                onPair={openPair}
                onChange={setDevices}
              />
            ),
            content: (
              <MobileDevices
                devices={devices}
                canPair={listening}
                onPair={openPair}
                onChange={setDevices}
              />
            ),
          },
          {
            title: "Activity",
            rows: [
              {
                label: "Activity log",
                description:
                  "Pairing, connections and requests from your phones.",
                keywords: "activity audit log history events",
                control: <MobileAudit devices={devices ?? []} />,
              },
            ],
          },
        ]}
      />
      <PairDialog
        open={pairOpen}
        onOpenChange={setPairOpen}
        status={status}
        adopt={adopt}
      />
    </>
  );
}
