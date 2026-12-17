import { SmartPhone01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { MOBILE_LIMITS } from "@lanework/contracts";
import { useState } from "react";
import type { MobileDevice } from "#/../shared/mobile-settings";
import { SETTINGS_BUTTON } from "#/components/shared/settings/settings-page";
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
import { Button } from "#/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "#/components/ui/empty";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "#/components/ui/popover";
import { Switch } from "#/components/ui/switch";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "#/components/ui/tooltip";
import { relativeTime } from "#/lib/relative-time";
import { notify } from "#/stores/notify";
import { ProjectChecklist } from "./mobile-section.projects";

/**
 * "Pair a phone". Disabled, with a tooltip, until the gateway listens or
 * while every device slot is taken.
 *
 * A disabled button takes no pointer events, so the tooltip hangs on a span
 * around it.
 */
export function PairPhoneButton({
  ready,
  onPair,
  label = "Pair a phone",
  full = false,
}: {
  ready: boolean;
  onPair: () => void;
  label?: string;
  /** Every device slot is taken: pairing is refused until one is revoked. */
  full?: boolean;
}) {
  const hint = full
    ? "Revoke a phone first"
    : ready
      ? null
      : "Turn on the gateway first";
  const button = (
    <Button
      size="lg"
      variant="outline"
      className={SETTINGS_BUTTON}
      disabled={hint !== null}
      onClick={onPair}
    >
      {label}
    </Button>
  );
  if (hint === null) return button;
  return (
    <Tooltip>
      <TooltipTrigger
        render={<span className="inline-flex" />}
        tabIndex={0}
        aria-label={hint}
      >
        {button}
      </TooltipTrigger>
      <TooltipContent>{hint}</TooltipContent>
    </Tooltip>
  );
}

const day = (ms: number) =>
  new Date(ms).toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });

/** The projects a device may see, edited in a popover; saved on each tick. */
function DeviceProjects({
  device,
  onSaved,
}: {
  device: MobileDevice;
  onSaved: (next: MobileDevice) => void;
}) {
  const [busy, setBusy] = useState(false);
  const save = (projects: string[]) => {
    setBusy(true);
    void window.desktop?.mobile
      .setDeviceProjects(device.id, projects)
      .then(onSaved)
      .catch(() =>
        notify("error", "Could not change the projects", {
          description: "That project is not on this Mac any more.",
        }),
      )
      .finally(() => setBusy(false));
  };
  const count = device.projects.length;
  return (
    <Popover>
      <PopoverTrigger
        render={
          <Button
            size="lg"
            variant="outline"
            className={SETTINGS_BUTTON}
            aria-label={`Projects shared with ${device.name}`}
          />
        }
      >
        {count === 0
          ? "No projects"
          : `${count} ${count === 1 ? "project" : "projects"}`}
      </PopoverTrigger>
      <PopoverContent
        side="left"
        align="center"
        sideOffset={8}
        className="max-h-[min(420px,var(--available-height))] w-64"
      >
        {/* Many projects: the popover stops at the window and the checklist scrolls its rows, as in the pairing dialog. */}
        <ProjectChecklist
          value={device.projects}
          onChange={save}
          disabled={busy}
        />
      </PopoverContent>
    </Popover>
  );
}

/** "Sending requires approval on the Mac": a held prompt is answered in `MobileHeldSends` and the in-app card (FE-239). */
function DeviceApproval({
  device,
  onSaved,
}: {
  device: MobileDevice;
  onSaved: (next: MobileDevice) => void;
}) {
  const [busy, setBusy] = useState(false);
  // Shown at once; put back if main refuses.
  const [shown, setShown] = useState<boolean | null>(null);
  const on = shown ?? device.sendNeedsApproval;
  const change = (next: boolean) => {
    setShown(next);
    setBusy(true);
    void window.desktop?.mobile
      .setDeviceSendApproval(device.id, next)
      .then(onSaved)
      .catch((error: unknown) => {
        const gone =
          error instanceof Error && error.message.includes("not paired");
        notify(
          "error",
          gone
            ? "This phone isn't paired anymore."
            : "Couldn't change this setting. Try again.",
        );
      })
      .finally(() => {
        setShown(null);
        setBusy(false);
      });
  };
  return (
    <div className="flex items-start justify-between gap-6 pl-7">
      <div className="flex min-w-0 flex-col gap-0.5">
        <span id={`approval-${device.id}`} className="text-[13px] font-medium">
          Sending requires approval on the Mac
        </span>
        <span className="text-muted-foreground text-xs">
          A prompt from this phone waits here for Allow or Deny.
        </span>
      </div>
      <Switch
        aria-labelledby={`approval-${device.id}`}
        checked={on}
        disabled={busy}
        onCheckedChange={change}
      />
    </div>
  );
}

type Confirm = { kind: "one"; device: MobileDevice } | { kind: "all" } | null;

/** The paired phones, or the empty state, and "Revoke all devices" below. */
export function MobileDevices({
  devices,
  canPair,
  onPair,
  onChange,
}: {
  devices: MobileDevice[] | null;
  canPair: boolean;
  onPair: () => void;
  onChange: (devices: MobileDevice[]) => void;
}) {
  const [confirm, setConfirm] = useState<Confirm>(null);
  const [busy, setBusy] = useState(false);

  const run = (call: () => Promise<MobileDevice[]> | undefined) => {
    setBusy(true);
    void call()
      ?.then((next) => {
        onChange(next);
        setConfirm(null);
      })
      .catch(() => notify("error", "Could not revoke"))
      .finally(() => setBusy(false));
  };

  if (devices === null) return null;
  const full = devices.length >= MOBILE_LIMITS.devices;

  if (devices.length === 0)
    return (
      <Empty className="border border-dashed">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <HugeiconsIcon icon={SmartPhone01Icon} strokeWidth={1.8} />
          </EmptyMedia>
          <EmptyTitle>No phones paired</EmptyTitle>
          <EmptyDescription>
            A phone you pair will show up here, with a button to revoke it.
          </EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <PairPhoneButton ready={canPair} onPair={onPair} />
        </EmptyContent>
      </Empty>
    );

  return (
    <>
      <ul className="border-border divide-border flex flex-col divide-y rounded-xl border">
        {devices.map((device) => (
          <li key={device.id} className="flex flex-col gap-3 px-4 py-3.5">
            <div className="flex items-center justify-between gap-6">
              <div className="flex min-w-0 items-start gap-3">
                <HugeiconsIcon
                  icon={SmartPhone01Icon}
                  className="text-muted-foreground mt-0.5 size-4 shrink-0"
                  strokeWidth={1.5}
                />
                <div className="flex min-w-0 flex-col gap-1">
                  <span className="flex min-w-0 items-center gap-2">
                    <span className="truncate text-sm font-medium">
                      {device.name}
                    </span>
                    {device.connected > 0 && (
                      <span className="text-muted-foreground flex shrink-0 items-center gap-1.5 text-xs">
                        <span
                          aria-hidden="true"
                          className="size-1.5 rounded-full bg-emerald-500"
                        />
                        Connected
                      </span>
                    )}
                  </span>
                  <span className="text-muted-foreground text-[13px]">
                    Paired {day(device.createdAt)}
                    {", "}
                    {device.lastSeenAt === null
                      ? "never seen"
                      : `last seen ${relativeTime(
                          new Date(device.lastSeenAt).toISOString(),
                          Date.now(),
                        )}`}
                  </span>
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <DeviceProjects
                  device={device}
                  onSaved={(next) =>
                    onChange(
                      devices.map((item) =>
                        item.id === next.id ? next : item,
                      ),
                    )
                  }
                />
                <Button
                  size="lg"
                  variant="destructive"
                  className={`${SETTINGS_BUTTON} border-0`}
                  onClick={() => setConfirm({ kind: "one", device })}
                >
                  Revoke
                </Button>
              </div>
            </div>
            <DeviceApproval
              device={device}
              onSaved={(next) =>
                onChange(
                  devices.map((item) => (item.id === next.id ? next : item)),
                )
              }
            />
          </li>
        ))}
      </ul>
      <div className="flex items-center justify-between gap-6 pt-1">
        <span className="text-muted-foreground text-[13px]">
          {full
            ? `${devices.length} phones are paired, the most this Mac allows. Revoke one to pair another.`
            : "Revoking drops the phone at once. It has to pair again to return."}
        </span>
        <span className="flex shrink-0 items-center gap-2">
          <PairPhoneButton
            ready={canPair}
            onPair={onPair}
            label="Pair another phone"
            full={full}
          />
          <Button
            size="lg"
            variant="destructive"
            className={`${SETTINGS_BUTTON} border-0`}
            onClick={() => setConfirm({ kind: "all" })}
          >
            Revoke all devices
          </Button>
        </span>
      </div>

      <AlertDialog
        open={confirm !== null}
        onOpenChange={(open) => (open ? null : setConfirm(null))}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {confirm?.kind === "one"
                ? `Revoke ${confirm.device.name}?`
                : "Revoke all devices?"}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {confirm?.kind === "one"
                ? "This phone is disconnected now and loses access. It has to pair again to come back."
                : "Every phone is disconnected now and loses access. Each one has to pair again."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>Keep</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              className="border-0"
              disabled={busy}
              onClick={(event) => {
                event.preventDefault();
                if (confirm?.kind === "one") {
                  const { id } = confirm.device;
                  run(() => window.desktop?.mobile.revokeDevice(id));
                } else run(() => window.desktop?.mobile.revokeAll());
              }}
            >
              {confirm?.kind === "one" ? "Revoke" : "Revoke all"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
