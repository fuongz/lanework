import { type ReactNode, useEffect, useState } from "react";
import { accountName } from "#/components/shared/accounts/instance-picker.utils";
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
import {
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from "#/components/ui/dropdown-menu";
import { ipcMessage } from "#/lib/ipc-error";
import {
  instancesSurface,
  lastPickedOf,
  useHarnessInstances,
  useInstances,
} from "#/stores/instances";
import type {
  AccountHarness,
  HarnessInstance,
  InstanceTarget,
} from "../../../../shared/accounts";

/** Which account of a harness runs something, and how to change it. */
export interface InstanceChoice {
  instances: HarnessInstance[];
  /** Ids of the accounts that are signed in: only these can be picked. */
  ready: ReadonlySet<string>;
  selected: HarnessInstance;
  pick: (id: string) => void;
}

/**
 * Which account (harness instance, FE-197) of a harness runs something, for
 * the model menu's Account › (see {@link AccountSubmenu}). Null while the
 * harness has one account or none: the menu offers nothing then.
 *
 * - With `conversation`, an open conversation's: picking another asks first,
 *   then moves it (main restarts it there and resumes it, D3). `dialog` is
 *   that question: render it outside the menu, which closes on the pick.
 * - With `onValue`, a controlled pick (a run proposal's task): its instance
 *   id, null for the default.
 * - Otherwise new conversations': the harness's last picked, which every new
 *   conversation of it starts on.
 */
export function useInstanceChoice({
  harness,
  conversation = null,
  value,
  onValue,
}: {
  harness: string | null | undefined;
  conversation?: InstanceTarget | null;
  value?: string | null;
  onValue?: (id: string | null) => void;
}): { choice: InstanceChoice | null; dialog: ReactNode } {
  const instances = useHarnessInstances(harness);
  const list = useInstances((state) => state.list);
  const labels = useInstances((state) => state.labels);
  useProbed(instances.length > 1 ? instances : []);
  const current = useConversationInstance(
    instances.length > 1 ? conversation : null,
  );
  const [asking, setAsking] = useState<HarnessInstance | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const move = async () => {
    const surface = instancesSurface();
    if (!asking || !conversation || !surface) return;
    setBusy(true);
    setError(null);
    try {
      await surface.setConversationInstance({
        target: conversation,
        instanceId: asking.id,
      });
      setAsking(null);
    } catch (failure) {
      setError(
        ipcMessage(
          failure,
          `Could not move it to the ${accountName(asking)} account.`,
        ),
      );
    } finally {
      setBusy(false);
    }
  };

  const dialog = (
    <AlertDialog
      open={asking !== null}
      onOpenChange={(open) => !open && !busy && setAsking(null)}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {asking ? `Run it on the ${accountName(asking)} account?` : ""}
          </AlertDialogTitle>
          <AlertDialogDescription>
            Lanework restarts this conversation with that login and resumes it
            there. Its messages stay; a turn at work is stopped.
          </AlertDialogDescription>
        </AlertDialogHeader>
        {error && (
          <p
            role="alert"
            className="text-destructive text-[length:calc(13px*var(--lw-font-scale,1))]"
          >
            {error}
          </p>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
          <AlertDialogAction
            disabled={busy}
            onClick={(event) => {
              event.preventDefault();
              void move();
            }}
          >
            {busy ? "Switching…" : "Switch"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );

  if (instances.length < 2 || !harness) return { choice: null, dialog };
  const selectedId = onValue
    ? (value ?? harness)
    : conversation
      ? (current ?? harness)
      : lastPickedOf(list, harness as AccountHarness);
  const selected =
    instances.find((entry) => entry.id === selectedId) ?? instances[0];
  if (!selected) return { choice: null, dialog };

  const ready = new Set(
    instances
      .filter((entry) => labels[entry.id]?.signedIn)
      .map((entry) => entry.id),
  );
  const pick = (id: string) => {
    if (id === selected.id) return;
    const next = instances.find((entry) => entry.id === id);
    if (!next || !ready.has(next.id)) return;
    if (onValue) {
      onValue(next.isDefault ? null : next.id);
      return;
    }
    if (conversation) {
      setError(null);
      setAsking(next);
      return;
    }
    void instancesSurface()
      ?.setLastPicked({ id })
      .then((updated) => useInstances.setState({ list: updated }))
      .catch(() => undefined);
  };

  return { choice: { instances, ready, selected, pick }, dialog };
}

/** The model menu's Account ›: the harness's accounts, the one in use ticked. */
export function AccountSubmenu({ choice }: { choice: InstanceChoice }) {
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger className="h-9 rounded-lg px-2.5 text-[length:calc(13px*var(--lw-font-scale,1))]">
        <span className="shrink-0">Account</span>
        <span className="text-muted-foreground ml-auto min-w-0 truncate">
          {accountName(choice.selected)}
        </span>
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent sideOffset={6} className="w-max min-w-44 p-1.5">
        <DropdownMenuRadioGroup
          value={choice.selected.id}
          onValueChange={choice.pick}
        >
          {choice.instances.map((entry) => (
            <DropdownMenuRadioItem
              key={entry.id}
              value={entry.id}
              // An account must be signed in to run anything (Ready); the
              // one in use stays shown as picked either way.
              disabled={
                !choice.ready.has(entry.id) && entry.id !== choice.selected.id
              }
              className="h-9 gap-3 rounded-lg pr-8 pl-2.5 text-[length:calc(13px*var(--lw-font-scale,1))]"
            >
              <span className="flex-1">{accountName(entry)}</span>
              {!choice.ready.has(entry.id) && (
                <span className="text-muted-foreground flex items-center gap-1.5 text-[length:calc(12px*var(--lw-font-scale,1))]">
                  <span
                    className="bg-tone-rose size-1.5 rounded-full"
                    aria-hidden="true"
                  />
                  Not signed in
                </span>
              )}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}

/**
 * Whether each account is signed in, read once per account a session, so
 * the menu can offer only Ready ones. Settings reads them again on focus.
 */
function useProbed(instances: readonly HarnessInstance[]) {
  const probe = useInstances((state) => state.probe);
  const key = instances.map((entry) => entry.id).join(" ");
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` stands for `instances`.
  useEffect(() => {
    const known = useInstances.getState().labels;
    for (const entry of instances)
      if (!(entry.id in known)) void probe(entry.id);
  }, [key, probe]);
}

/**
 * The account an open conversation runs on: read on mount, and again when
 * main says the instances changed (a move lands as one).
 *
 * @returns Its id; null until read, or when it has none.
 */
function useConversationInstance(target: InstanceTarget | null): string | null {
  const [id, setId] = useState<string | null>(null);
  const list = useInstances((state) => state.list);
  const key = target ? JSON.stringify(target) : null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` stands for `target`; `list` re-reads after a move.
  useEffect(() => {
    const surface = instancesSurface();
    if (!target || !surface) {
      setId(null);
      return;
    }
    let live = true;
    surface
      .conversationInstance({ target })
      .then((found) => live && setId(found?.id ?? null))
      .catch(() => live && setId(null));
    return () => {
      live = false;
    };
  }, [key, list]);
  return id;
}
