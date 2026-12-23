import {
  InformationCircleIcon,
  MoreHorizontalIcon,
  PlusSignIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { type ReactNode, useEffect, useState } from "react";
import { accountName } from "#/components/shared/accounts/instance-picker.utils";
import {
  HarnessAccountState,
  HarnessOrgBadge,
} from "#/components/shared/agents/harness-account";
import { TextSkeleton } from "#/components/shared/loading/skeletons";
import { Alert, AlertDescription } from "#/components/ui/alert";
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
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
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
import { Input } from "#/components/ui/input";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "#/components/ui/tooltip";
import {
  clamp,
  resetDuration,
  type UsageView,
  type UsageWindow,
  updatedText,
  usageTone,
} from "#/lib/agent-usage";
import { ipcMessage } from "#/lib/ipc-error";
import { cn } from "#/lib/utils";
import { useAntigravity } from "#/stores/antigravity";
import {
  instancesSurface,
  useHarnessInstances,
  useInstances,
} from "#/stores/instances";
import {
  type AccountHarness,
  type AccountLabels,
  cleanProfileLabel,
  HARNESS_NAMES,
  type HarnessInstance,
  type InstanceQuota,
  PROFILE_LABEL_MAX,
} from "../../../../shared/accounts";
import type { HarnessAgent } from "../../../../shared/harness";
import { AntigravitySignInDialog } from "./harness-section.antigravity-signin";

/**
 * Where docs/user/multiple-accounts.md is published: the repository's copy on
 * its main branch. The app has no docs site of its own; GitHub links open in
 * the browser (`setWindowOpenHandler` in main).
 */
export const MULTIPLE_ACCOUNTS_DOC_URL =
  "https://github.com/lanework-dev/lanework/blob/main/docs/user/multiple-accounts.md";

type Dialogs =
  | { kind: "add" }
  | { kind: "sign-in"; instance: HarnessInstance }
  | { kind: "rename"; instance: HarnessInstance }
  | { kind: "remove"; instance: HarnessInstance };

/** What the harness card draws for a CLI with instances (FE-197). */
export interface HarnessInstancesCard {
  /** How many instances it has, its default included. */
  count: number;
  /** "Add account": the button in the footer tray under the accounts card. */
  action: ReactNode;
  /** One row per instance, then the problem, if any. */
  body: ReactNode;
}

/**
 * Who each instance is signed in as, and each added one's quota, read when
 * the list changes and again when the window refocuses (the user coming back
 * from signing in in Terminal).
 */
export function useInstanceDetails(
  instances: readonly HarnessInstance[],
  /** Whether the default has a live usage view; without one it is read too. */
  hasLive = true,
) {
  const probe = useInstances((state) => state.probe);
  const readQuota = useInstances((state) => state.readQuota);
  const key = instances.map((entry) => entry.id).join(" ");
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` stands for `instances`.
  useEffect(() => {
    if (!key) return;
    const read = () => {
      for (const entry of instances) {
        void probe(entry.id);
        // The default's quota is the live view the terminal bar polls, when
        // its harness has one.
        if (!entry.isDefault || !hasLive) void readQuota(entry.id);
      }
    };
    read();
    window.addEventListener("focus", read);
    return () => window.removeEventListener("focus", read);
  }, [key, probe, readQuota, hasLive]);
}

/**
 * Settings › Harness › Claude Code / Codex: its accounts, drawn inside the
 * CLI's card. Each is a harness instance underneath (FE-197): conversations
 * pick theirs, as "Claude Code - Personal".
 *
 * Returns what the card draws (null when this harness has no instances, or
 * the app has no instances surface) and the dialogs it opens, which the page
 * renders beside its other content.
 *
 * - Each instance: its name and organization, whether it is signed in, its
 *   plan and email, and its own 5-hour and weekly limits. The default's come
 *   from `usage`, the live view the terminal bar shows; the others' are read
 *   for this page with each one's own credential.
 * - There is no active instance: each conversation picks its own (D2a).
 */
export function useHarnessInstancesCard(
  cli: HarnessAgent | undefined,
  usage: UsageView | null,
  now: number,
): { card: HarnessInstancesCard | null; dialogs: ReactNode } {
  const surface = instancesSurface();
  const instances = useHarnessInstances(cli);
  const labels = useInstances((state) => state.labels);
  const quotas = useInstances((state) => state.quotas);
  const signingIn = useInstances((state) => state.signingIn);
  const startLogin = useInstances((state) => state.startLogin);
  const listError = useInstances((state) => state.error);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dialog, setDialog] = useState<Dialogs | null>(null);
  // NOTE: each "Add account" click mounts a fresh dialog, so it opens empty
  // instead of showing the last name and error for a frame.
  const [addRound, setAddRound] = useState(0);
  useInstanceDetails(instances, usage !== null);
  const agyPath = useAntigravity((state) => state.state?.path ?? null);
  const agySignIns = useAntigravity((state) => state.signIns);
  const agySignOut = useAntigravity((state) => state.signOut);

  if (!surface || !cli || instances.length === 0)
    return { card: null, dialogs: null };

  async function act(action: () => Promise<unknown>, fallback: string) {
    setBusy(true);
    setError(null);
    try {
      await action();
      // Main also pushes the change; reading it here covers a missed push.
      await useInstances.getState().load();
      return true;
    } catch (failure) {
      setError(ipcMessage(failure, fallback));
      return false;
    } finally {
      setBusy(false);
    }
  }

  const problem = error ?? listError;
  const body = (
    <>
      {instances.map((instance) => (
        <InstanceRow
          key={instance.id}
          instance={instance}
          who={labels[instance.id]}
          signingIn={signingIn.includes(instance.id)}
          limits={
            instance.isDefault && usage
              ? { kind: "live", view: usage }
              : quotas[instance.id]
                ? { kind: "read", quota: quotas[instance.id] as InstanceQuota }
                : instance.isDefault
                  ? null
                  : "reading"
          }
          agy={
            instance.harness === "antigravity"
              ? {
                  signedIn: !!agySignIns[instance.id]?.signedIn,
                  installed: agyPath !== null,
                  onSignIn: () => setDialog({ kind: "sign-in", instance }),
                  onSignOut: () => void agySignOut(instance.id),
                }
              : undefined
          }
          now={now}
          busy={busy}
          onSignIn={() =>
            void act(
              () => startLogin(instance.id),
              "Could not start signing in.",
            )
          }
          onRename={() => setDialog({ kind: "rename", instance })}
          onRemove={() => setDialog({ kind: "remove", instance })}
        />
      ))}
      {/* A failure sits under the instances, as the page's Problem row does. */}
      {problem && (
        <div className="flex flex-col gap-1 px-4 py-3.5">
          <span className="text-sm font-medium">Problem</span>
          <span
            role="alert"
            className="text-destructive text-[length:calc(13px*var(--lw-font-scale,1))] leading-relaxed"
          >
            {problem}
          </span>
        </div>
      )}
    </>
  );

  const card: HarnessInstancesCard = {
    count: instances.length,
    action: (
      <Button
        variant="outline"
        size="sm"
        // On the tray's muted footer: the page's own surface lifts it off.
        className="bg-background dark:bg-background"
        disabled={busy}
        onClick={() => {
          setAddRound((round) => round + 1);
          setDialog({ kind: "add" });
        }}
      >
        <HugeiconsIcon
          icon={PlusSignIcon}
          className="size-3.5"
          strokeWidth={2}
          aria-hidden="true"
        />
        Add account
      </Button>
    ),
    body,
  };

  const close = () => setDialog(null);
  const renaming = dialog?.kind === "rename" ? dialog.instance : null;
  const removing = dialog?.kind === "remove" ? dialog.instance : null;
  const signingInAgy = dialog?.kind === "sign-in" ? dialog.instance : null;

  const dialogs = (
    <>
      <AddAccountDialog
        key={addRound}
        open={dialog?.kind === "add"}
        harness={cli}
        taken={instances.map((entry) => entry.label.toLocaleLowerCase())}
        onClose={close}
      />

      {signingInAgy && (
        <AntigravitySignInDialog
          key={signingInAgy.id}
          instance={signingInAgy}
          open
          onClose={close}
        />
      )}

      <LabelDialog
        open={renaming !== null}
        title={renaming ? `Rename ${renaming.label}` : ""}
        description="The name is kept in Lanework only."
        action="Save"
        initial={renaming?.label ?? ""}
        harness={cli}
        taken={instances
          .filter((entry) => entry.id !== renaming?.id)
          .map((entry) => entry.label.toLocaleLowerCase())}
        busy={busy}
        onClose={close}
        onSubmit={async (label) => {
          if (!renaming) return;
          const ok = await act(
            () => surface.rename({ id: renaming.id, label }),
            "Could not rename it.",
          );
          if (ok) close();
        }}
      />

      <AlertDialog
        open={removing !== null}
        onOpenChange={(open) => !open && close()}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {removing ? `Remove the ${removing.label} account?` : ""}
            </AlertDialogTitle>
            <AlertDialogDescription>
              This removes only Lanework's copy of its login; your chats and
              settings stay. What runs on it now restarts on the Default account
              and picks up where it was.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              className="border-0"
              disabled={busy}
              onClick={async () => {
                if (!removing) return;
                const ok = await act(async () => {
                  const next = await surface.remove({ id: removing.id });
                  useInstances.setState({ list: next });
                }, "Could not remove it.");
                if (ok) close();
              }}
            >
              Remove
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );

  return { card, dialogs };
}

/**
 * Where an instance's limits come from: the live view for the default, this
 * page's read for the others, `"reading"` while that read runs, or null when
 * there are none.
 */
type Limits =
  | { kind: "live"; view: UsageView }
  | { kind: "read"; quota: InstanceQuota }
  | "reading"
  | null;

/**
 * One instance in the card.
 *
 * Its name and organization over its state on the left, its limits beside
 * them, and its "…" menu on the right. In a narrow card the limits go under
 * it, the menu staying on its first line.
 */
function InstanceRow({
  instance,
  who,
  signingIn,
  limits,
  now,
  busy,
  agy,
  onSignIn,
  onRename,
  onRemove,
}: {
  instance: HarnessInstance;
  /** `undefined` until probed; null when the probe failed. */
  who: AccountLabels | null | undefined;
  signingIn: boolean;
  limits: Limits;
  now: number;
  busy: boolean;
  /** Antigravity signs in in a dialog, from its row (BE-25). */
  agy?: {
    signedIn: boolean;
    /** Whether an agy is there to sign in with. */
    installed: boolean;
    onSignIn: () => void;
    onSignOut: () => void;
  };
  onSignIn: () => void;
  onRename: () => void;
  onRemove: () => void;
}) {
  const kind = instance.harness;
  const signedIn = !!who?.signedIn;
  const hasMenu = !agy || agy.signedIn || !instance.isDefault;
  return (
    <div
      data-testid={`harness-instance-${instance.id}`}
      className="@container px-4 py-3.5"
    >
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-6 gap-y-3 @2xl:grid-cols-[minmax(0,1fr)_minmax(0,1.25fr)_auto]">
        <div className="flex min-w-0 flex-col gap-1">
          <div className="flex min-w-0 items-center gap-2">
            <span className="truncate text-sm font-medium">
              {accountName(instance)}
            </span>
            {who?.signedIn && <HarnessOrgBadge kind={kind} account={who} />}
          </div>
          <InstanceAccountLine kind={kind} who={who} signingIn={signingIn} />
        </div>
        <div className="flex shrink-0 items-center gap-2 self-center @2xl:order-last">
          {agy && !agy.signedIn && (
            <Tooltip>
              <TooltipTrigger
                render={
                  <span>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy || !agy.installed}
                      onClick={agy.onSignIn}
                    >
                      Sign in
                    </Button>
                  </span>
                }
              />
              {!agy.installed && (
                <TooltipContent>Install Antigravity first.</TooltipContent>
              )}
            </Tooltip>
          )}
          {hasMenu && (
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <button
                    type="button"
                    aria-label={`Actions for the ${accountName(instance)} account`}
                    disabled={busy}
                    className="text-muted-foreground hover:text-foreground hover:bg-foreground/[0.06] aria-expanded:bg-foreground/[0.06] grid size-7 shrink-0 place-items-center rounded-md transition-colors"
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
              <DropdownMenuContent align="end" className="w-max min-w-36">
                {agy ? (
                  agy.signedIn && (
                    <DropdownMenuItem onClick={agy.onSignOut}>
                      Sign out
                    </DropdownMenuItem>
                  )
                ) : (
                  <DropdownMenuItem onClick={onSignIn}>
                    Sign in again
                  </DropdownMenuItem>
                )}
                {/* The default is named after its harness and is its own
                  home: neither renamed nor removed. */}
                {!instance.isDefault && (
                  <>
                    {agy?.signedIn && <DropdownMenuSeparator />}
                    <DropdownMenuItem onClick={onRename}>
                      Rename…
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem variant="destructive" onClick={onRemove}>
                      Remove…
                    </DropdownMenuItem>
                  </>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
        {signedIn && (
          <div className="col-span-2 min-w-0 self-center @2xl:col-span-1">
            <InstanceLimits
              limits={limits}
              name={instance.displayName}
              now={now}
            />
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * Who an instance is signed in as: "● Ready  Team  email" (the email
 * blurred), or why it is not.
 */
export function InstanceAccountLine({
  kind,
  who,
  signingIn,
}: {
  kind: HarnessAgent;
  who: AccountLabels | null | undefined;
  signingIn: boolean;
}) {
  if (who === undefined)
    return <TextSkeleton label="Checking the account" className="my-1" />;
  if (who?.signedIn)
    return (
      <HarnessAccountState
        kind={kind}
        account={who}
        className="gap-2.5 text-[length:calc(13px*var(--lw-font-scale,1))]"
      />
    );
  // A dot as Ready's: amber while it waits on Terminal, rose when signed out.
  return (
    <span className="text-muted-foreground flex items-center gap-1.5 text-[length:calc(13px*var(--lw-font-scale,1))]">
      <span
        className={cn(
          "size-1.5 shrink-0 rounded-full",
          signingIn ? "bg-tone-amber" : "bg-tone-rose",
        )}
        aria-hidden="true"
      />
      {signingIn ? "Finish signing in in Terminal." : "Not signed in"}
    </span>
  );
}

/** An instance's 5-hour and weekly bars, or why there are none. */
function InstanceLimits({
  limits,
  name,
  now,
}: {
  limits: Limits;
  name: string;
  now: number;
}) {
  if (limits === "reading")
    return <TextSkeleton label="Reading the usage" className="w-32" />;
  const view = limits?.kind === "live" ? limits.view : null;
  const quota = limits?.kind === "read" ? limits.quota : null;
  const fiveHour = view ? view.fiveHour : (quota?.windows["five-hour"] ?? null);
  const weekly = view ? view.weekly : (quota?.windows.weekly ?? null);
  const updated = view
    ? `${updatedText(view.at, now)}${view.stale ? " (last known)" : ""}`
    : quota
      ? updatedText(new Date(quota.at).toISOString(), now)
      : "";
  const note = view?.planNote ?? null;
  if (!fiveHour && !weekly)
    return (
      <span
        className={cn(
          "text-[length:calc(13px*var(--lw-font-scale,1))]",
          view?.error ? "text-tone-amber" : "text-muted-foreground",
        )}
      >
        {view?.error ?? note ?? "No usage data yet"}
      </span>
    );
  return (
    <div className="flex flex-col gap-1.5">
      <div className="grid grid-cols-2 gap-4">
        <LimitBar
          name={name}
          label="5h"
          region="5-hour limit"
          window={fiveHour}
          updated={updated}
          now={now}
        />
        <LimitBar
          name={name}
          label="Weekly"
          region="Weekly limit"
          window={weekly}
          updated={updated}
          now={now}
        />
      </div>
      {view?.error && (
        <span
          role="alert"
          className="text-tone-amber text-[length:calc(11px*var(--lw-font-scale,1))] leading-4"
        >
          {view.error} Showing the last known usage.
        </span>
      )}
    </div>
  );
}

/**
 * One limit of one instance: how much is left, the bar filled to it, and when
 * it resets. When the numbers were read is in its tooltip.
 */
function LimitBar({
  name,
  label,
  region,
  window,
  updated,
  now,
}: {
  name: string;
  label: string;
  region: string;
  window: UsageWindow | null;
  /** "Updated just now", for the tooltip. */
  updated: string;
  now: number;
}) {
  const used = window ? clamp(window.usedPercent) : null;
  const left = used === null ? null : 100 - used;
  const reset =
    window?.resetsAt == null ? null : resetDuration(window.resetsAt - now);
  const title = [
    window?.resetsAt == null
      ? null
      : `Resets ${new Date(window.resetsAt).toLocaleString()}.`,
    updated ? `${updated}.` : null,
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <section
            aria-label={region}
            className="flex min-w-0 flex-col gap-1"
          />
        }
      >
        <div className="flex items-baseline justify-between gap-2 text-[length:calc(12px*var(--lw-font-scale,1))] tabular-nums">
          <span className="text-foreground/80 shrink-0">{label}</span>
          <span
            className={cn(
              "truncate font-medium",
              used !== null && usageTone(used).text,
            )}
          >
            {left === null ? "—" : `${Math.round(left)}% left`}
          </span>
        </div>
        <div
          className="bg-foreground/10 h-1 overflow-hidden rounded-full"
          role="progressbar"
          aria-label={`${name} ${label.toLowerCase()} usage limit left`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={left === null ? undefined : Math.round(left)}
        >
          {left !== null && used !== null && (
            <span
              className={cn("block h-full rounded-full", usageTone(used).bar)}
              style={{ width: `${left}%` }}
            />
          )}
        </div>
        <span className="text-muted-foreground truncate text-[length:calc(11px*var(--lw-font-scale,1))] leading-4 tabular-nums">
          {used === null
            ? "No usage data yet"
            : reset === null
              ? "Reset time unknown"
              : reset === "now"
                ? "Resets now"
                : `Resets in ${reset}`}
        </span>
      </TooltipTrigger>
      {title && <TooltipContent>{title}</TooltipContent>}
    </Tooltip>
  );
}

/**
 * The note in Add account, as t3code's `MultipleAccountsNote` has it:
 * several accounts of one provider may break its terms.
 */
function MultipleAccountsNote() {
  return (
    <Alert role="note" data-testid="multiple-accounts-note">
      <HugeiconsIcon
        icon={InformationCircleIcon}
        strokeWidth={1.8}
        aria-hidden="true"
      />
      <AlertDescription>
        We do not recommend running several accounts of one provider: it may
        break its terms.{" "}
        <a
          href={MULTIPLE_ACCOUNTS_DOC_URL}
          target="_blank"
          rel="noreferrer"
          aria-label="Learn more about running several accounts"
        >
          Learn more
        </a>
      </AlertDescription>
    </Alert>
  );
}

/**
 * Add account: name another login of this harness, then sign in in Terminal.
 * The new row reads "Finish signing in in Terminal." until it is.
 */
function AddAccountDialog({
  open,
  harness,
  taken,
  onClose,
}: {
  open: boolean;
  harness: AccountHarness;
  /** Its accounts' names, lowercased: two may not share one. */
  taken: string[];
  onClose: () => void;
}) {
  const startLogin = useInstances((state) => state.startLogin);
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const label = cleanProfileLabel(value);
  const duplicate = label !== null && taken.includes(label.toLocaleLowerCase());

  const submit = async () => {
    const surface = instancesSurface();
    if (!surface || !label || duplicate) return;
    setBusy(true);
    setError(null);
    try {
      const created = await surface.add({ harness, label });
      await useInstances.getState().load();
      await startLogin(created.id);
      onClose();
    } catch (failure) {
      setError(ipcMessage(failure, "Could not add the account."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="sm:max-w-md">
        <form
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <DialogHeader>
            <DialogTitle>Add {HARNESS_NAMES[harness]} account</DialogTitle>
            <DialogDescription>
              Name it, then sign in in Terminal. Its chats and settings are
              shared with your other {HARNESS_NAMES[harness]} accounts.
            </DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-1.5">
            <label
              className="text-[length:calc(13px*var(--lw-font-scale,1))] font-medium"
              htmlFor="add-account-label"
            >
              Name
            </label>
            <Input
              id="add-account-label"
              autoFocus
              value={value}
              maxLength={PROFILE_LABEL_MAX}
              placeholder="Personal"
              onChange={(event) => setValue(event.target.value)}
            />
            {duplicate && (
              <p role="alert" className="text-destructive text-xs">
                Another {HARNESS_NAMES[harness]} account already has that name.
              </p>
            )}
          </div>
          <MultipleAccountsNote />
          {error && (
            <p role="alert" className="text-destructive text-xs">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy || !label || duplicate}>
              {busy ? "Working…" : "Add and sign in"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** A one-field dialog for an account's name. */
function LabelDialog({
  open,
  title,
  description,
  action,
  initial,
  harness,
  taken,
  busy,
  onClose,
  onSubmit,
}: {
  open: boolean;
  title: string;
  description: string;
  action: string;
  initial: string;
  harness: HarnessAgent;
  /** Other instances' labels, lowercased: two may not share one. */
  taken: string[];
  busy: boolean;
  onClose: () => void;
  onSubmit: (label: string) => Promise<void>;
}) {
  const [value, setValue] = useState(initial);
  useEffect(() => {
    if (open) setValue(initial);
  }, [open, initial]);

  const label = cleanProfileLabel(value);
  const duplicate = label !== null && taken.includes(label.toLocaleLowerCase());

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="sm:max-w-md">
        <form
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (label && !duplicate) void onSubmit(label);
          }}
        >
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>{description}</DialogDescription>
          </DialogHeader>
          <Input
            autoFocus
            aria-label="Name"
            value={value}
            maxLength={PROFILE_LABEL_MAX}
            placeholder="Personal"
            onChange={(event) => setValue(event.target.value)}
          />
          {duplicate && (
            <p role="alert" className="text-destructive text-xs">
              Another {HARNESS_NAMES[harness]} account already has that name.
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy || !label || duplicate}>
              {busy ? "Working…" : action}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
