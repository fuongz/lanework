import { useEffect } from "react";
import type { ReopenTab } from "#/../shared/terminal";
import { TerminalKindIcon } from "#/components/shared/terminal/terminal-kind-icon";
import { TERMINAL_KIND_LABELS } from "#/components/shared/terminal/terminal-kind-icon.constants";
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
import { cn } from "#/lib/utils";
import { notify } from "#/stores/notify";
import { type ReopenOutcome, useReopenTabs } from "#/stores/reopen-tabs";

/** A saved tab's first line: what the rail calls its conversation. */
function titleOf(tab: ReopenTab): string {
  if (tab.title) return tab.title;
  return tab.plan === "new" ? "New conversation" : "Untitled conversation";
}

/** A saved tab's second line: where it opens, or why it will not resume. */
function planOf(tab: ReopenTab): string {
  const agent = TERMINAL_KIND_LABELS[tab.agent];
  switch (tab.plan) {
    case "resume":
      return `${agent} in ${tab.projectName}`;
    case "new":
      return `A new ${agent} in ${tab.projectName}`;
    case "shell":
      return `${tab.reason ?? "Its conversation is gone."} A shell opens in ${tab.projectName} instead.`;
    case "skip":
      return `${tab.reason ?? "It cannot be reopened."} Not reopened.`;
  }
}

/** One sentence per tab that did not come back as itself. */
function noticeOf(outcome: ReopenOutcome): string | null {
  const name = `${TERMINAL_KIND_LABELS[outcome.tab.agent]} "${titleOf(outcome.tab)}"`;
  if (outcome.kind === "shell")
    return `${name}: ${outcome.reason} Opened a shell in ${outcome.tab.projectName} instead.`;
  if (outcome.kind === "skipped")
    return `${name}: ${outcome.reason} Not reopened.`;
  return null;
}

/** Say how the reopen went: quietly when every tab came back. */
function announce(outcomes: ReopenOutcome[]) {
  if (outcomes.length === 0) return;
  const back = outcomes.filter(
    (outcome) => outcome.kind === "resumed" || outcome.kind === "started",
  ).length;
  const notes = outcomes.flatMap((outcome) => noticeOf(outcome) ?? []);
  const tabs = (count: number) =>
    count === 1 ? "1 agent tab" : `${count} agent tabs`;
  if (notes.length === 0) {
    notify("success", `Reopened ${tabs(back)}`);
    return;
  }
  // Stays until dismissed: it names what did not come back.
  notify(
    "warning",
    back === 0
      ? `No agent tab could be resumed`
      : `Reopened ${back} of ${tabs(outcomes.length)}`,
    { description: notes.join(" "), duration: 0 },
  );
}

/**
 * Asks once, at launch, whether to reopen the agent tabs that were open when
 * Lanework quit (FE-183/D1). Each one resumes its own conversation with its
 * CLI's resume; nothing is sent to it.
 */
export function ReopenTabsPrompt() {
  const offer = useReopenTabs((state) => state.offer);
  const busy = useReopenTabs((state) => state.busy);
  const load = useReopenTabs((state) => state.load);
  const dismiss = useReopenTabs((state) => state.dismiss);
  const reopen = useReopenTabs((state) => state.reopen);
  useEffect(() => {
    void load();
  }, [load]);
  const tabs = offer?.tabs ?? [];
  const count = tabs.length;
  return (
    <AlertDialog
      open={count > 0}
      onOpenChange={(next) => {
        if (!next && !busy) void dismiss();
      }}
    >
      <AlertDialogContent className="data-[size=default]:sm:max-w-md">
        <AlertDialogHeader>
          <AlertDialogTitle>
            {count === 1
              ? "Reopen 1 agent tab?"
              : `Reopen ${count} agent tabs?`}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {count === 1 ? "It was" : "They were"} open when Lanework quit. Each
            one continues its own conversation and waits for you; nothing is
            sent to it.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <ul className="-mx-1 grid max-h-64 gap-1 overflow-y-auto px-1">
          {tabs.map((tab, index) => (
            <li
              // A saved list may hold one untitled tab per agent twice.
              // biome-ignore lint/suspicious/noArrayIndexKey: the list never reorders while shown.
              key={`${tab.agent}:${tab.resume ?? "new"}:${index}`}
              className="flex items-start gap-2 rounded-md px-1 py-1"
            >
              <TerminalKindIcon
                kind={tab.agent}
                className="mt-0.5 size-4 shrink-0"
              />
              <div className="grid min-w-0 gap-0.5">
                <p className="truncate text-sm">{titleOf(tab)}</p>
                <p
                  className={cn(
                    "text-xs text-muted-foreground",
                    tab.plan === "resume" || tab.plan === "new"
                      ? "truncate"
                      : "text-pretty text-amber-600 dark:text-amber-400",
                  )}
                >
                  {planOf(tab)}
                </p>
              </div>
            </li>
          ))}
        </ul>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>Not now</AlertDialogCancel>
          <AlertDialogAction
            disabled={busy}
            onClick={() => void reopen().then(announce)}
          >
            {busy ? "Reopening…" : "Reopen"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
