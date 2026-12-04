// The Assistant's About you page (FE-218), as ChatGPT's memory summary: what
// it remembers of the user in every project, kept up to date by the
// Assistant, read and edited here. An "Ask or update" field hands a request
// to the Assistant's composer.
import {
  ArrowUp02Icon,
  Brain02Icon,
  MoreHorizontalIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useNavigate } from "@tanstack/react-router";
import { type FormEvent, useEffect, useId, useState } from "react";
import {
  type AssistantProfile,
  PROFILE_MAX,
} from "#/../shared/assistant-profile";
import { MarkdownBody } from "#/components/shared/common/markdown-body";
import { CodeEditor } from "#/components/shared/settings/agent-config-editor";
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
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "#/components/ui/dropdown-menu";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "#/components/ui/empty";
import { Switch } from "#/components/ui/switch";
import { relativeTime } from "#/lib/relative-time";
import {
  ASSISTANT_HANDOFF,
  useComposerHandoff,
} from "#/stores/composer-handoff";

/**
 * The page. `slug` opens the Assistant for "Ask or update"; `onClose` closes
 * the dialog on the way there.
 */
export function AssistantProfilePage({
  slug,
  onClose,
}: {
  slug: string;
  onClose: () => void;
}) {
  const [profile, setProfile] = useState<AssistantProfile | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** The text being edited; null while reading. */
  const [draft, setDraft] = useState<string | null>(null);
  const [clearing, setClearing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [ask, setAsk] = useState("");
  const navigate = useNavigate();
  const switchId = useId();

  useEffect(() => {
    let gone = false;
    const surface = window.desktop?.leads;
    if (!surface) {
      setError("Memory needs the desktop app.");
      return;
    }
    surface
      .profile()
      .then((read) => {
        if (!gone) setProfile(read);
      })
      .catch((reason: unknown) => {
        if (!gone)
          setError(reason instanceof Error ? reason.message : String(reason));
      });
    return () => {
      gone = true;
    };
  }, []);

  const save = async (text: string) => {
    const surface = window.desktop?.leads;
    if (!surface || !profile) return;
    setBusy(true);
    setError(null);
    try {
      const written = await surface.saveProfile(text);
      setProfile({
        ...profile,
        text: text.trim(),
        updatedAt: written.updatedAt,
      });
      setDraft(null);
      setClearing(false);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  };

  const toggle = async (enabled: boolean) => {
    const surface = window.desktop?.leads;
    if (!surface || !profile) return;
    setProfile({ ...profile, enabled });
    try {
      setProfile(await surface.setProfileEnabled(enabled));
    } catch (reason) {
      setProfile({ ...profile, enabled: !enabled });
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  };

  // The request goes to the Assistant's composer, to be sent from there.
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const request = ask.trim();
    if (!request) return;
    useComposerHandoff
      .getState()
      .hand(ASSISTANT_HANDOFF, `About what you remember of me: ${request}`);
    setAsk("");
    onClose();
    void navigate({ to: "/w/$slug/assistant", params: { slug } });
  };

  const text = profile?.text.trim() ?? "";
  const updated = profile?.updatedAt
    ? relativeTime(new Date(profile.updatedAt).toISOString(), Date.now())
    : null;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-2 border-b py-3 pr-12 pl-5">
        <h2 className="text-sm font-medium">About you</h2>
        {updated && (
          <span className="text-muted-foreground truncate text-xs">
            Updated {updated}
          </span>
        )}
        <div className="ml-auto flex shrink-0 items-center gap-3">
          <div className="flex items-center gap-2">
            <label htmlFor={switchId} className="text-muted-foreground text-xs">
              Use memory
            </label>
            <Switch
              id={switchId}
              size="sm"
              checked={profile?.enabled ?? true}
              disabled={!profile}
              onCheckedChange={(next) => void toggle(next)}
            />
          </div>
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <button
                  type="button"
                  aria-label="More for memory"
                  disabled={!profile || draft !== null}
                  className="hover:bg-foreground/[0.06] text-muted-foreground hover:text-foreground flex size-6 items-center justify-center rounded-md transition-colors disabled:opacity-50"
                />
              }
            >
              <HugeiconsIcon
                icon={MoreHorizontalIcon}
                className="size-4"
                strokeWidth={2}
                aria-hidden="true"
              />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onClick={() => setDraft(profile?.text ?? "")}>
                Edit
              </DropdownMenuItem>
              <DropdownMenuItem
                variant="destructive"
                disabled={!text}
                onClick={() => setClearing(true)}
              >
                Clear memory
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      {draft !== null ? (
        <>
          <CodeEditor
            value={draft}
            onChange={setDraft}
            onSave={() => {
              if (!busy && draft.length <= PROFILE_MAX) void save(draft);
            }}
            format="markdown"
            wrap
            placeholder={"## Overview\nWho you are, and how you like to work."}
            label="What the Assistant remembers about you"
            className="min-h-0 flex-1"
          />
          <div className="flex items-center gap-2 border-t px-5 py-3">
            <span
              className={
                draft.length > PROFILE_MAX
                  ? "text-destructive text-xs"
                  : "text-muted-foreground text-xs"
              }
            >
              {draft.length} of {PROFILE_MAX} characters
            </span>
            {error && (
              <span className="text-destructive min-w-0 truncate text-xs">
                {error}
              </span>
            )}
            <div className="ml-auto flex gap-2">
              <Button
                variant="ghost"
                size="sm"
                disabled={busy}
                onClick={() => setDraft(null)}
              >
                Cancel
              </Button>
              <Button
                size="sm"
                disabled={busy || draft.length > PROFILE_MAX}
                onClick={() => void save(draft)}
              >
                Save
              </Button>
            </div>
          </div>
        </>
      ) : (
        <>
          <div className="min-h-0 flex-1 overflow-y-auto px-6 pt-5 pb-6">
            <p className="text-muted-foreground mb-5 max-w-prose text-[13px] leading-relaxed">
              The Assistant remembers what matters about you, in every project,
              and keeps it up to date. This is a short summary, not everything
              it was told. It stays on this Mac.
            </p>
            {error && (
              <p className="text-destructive mb-4 text-[13px]">{error}</p>
            )}
            {!profile ? null : text ? (
              <div
                className={
                  profile.enabled ? undefined : "opacity-60 transition-opacity"
                }
              >
                <MarkdownBody source={text} />
              </div>
            ) : (
              <Empty className="border-0">
                <EmptyHeader>
                  <EmptyMedia variant="icon">
                    <HugeiconsIcon
                      icon={Brain02Icon}
                      strokeWidth={1.8}
                      aria-hidden="true"
                    />
                  </EmptyMedia>
                  <EmptyTitle>Nothing remembered yet</EmptyTitle>
                  <EmptyDescription>
                    {profile.enabled
                      ? "As you talk, the Assistant keeps what it learns about you here."
                      : "Turn on Use memory and the Assistant keeps what it learns about you here."}
                  </EmptyDescription>
                </EmptyHeader>
              </Empty>
            )}
          </div>
          <form onSubmit={submit} className="px-5 pt-1 pb-4">
            <div className="bg-card focus-within:border-ring flex items-center gap-2 rounded-full border py-1.5 pr-1.5 pl-4">
              <input
                value={ask}
                onChange={(event) => setAsk(event.target.value)}
                placeholder="Ask or update"
                aria-label="Ask the Assistant about or update what it remembers"
                className="placeholder:text-muted-foreground min-w-0 flex-1 bg-transparent text-[13px] outline-none"
              />
              <button
                type="submit"
                aria-label="Send to the Assistant"
                disabled={!ask.trim()}
                className="bg-primary text-primary-foreground grid size-7 shrink-0 place-items-center rounded-full transition-opacity disabled:opacity-40"
              >
                <HugeiconsIcon
                  icon={ArrowUp02Icon}
                  className="size-4"
                  strokeWidth={2}
                  aria-hidden="true"
                />
              </button>
            </div>
          </form>
        </>
      )}

      <AlertDialog
        open={clearing}
        onOpenChange={(next) => {
          if (!next && !busy) setClearing(false);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Clear what the Assistant remembers?
            </AlertDialogTitle>
            <AlertDialogDescription>
              It forgets everything it kept about you, in every project. Its
              notes on each project stay.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              className="border-0"
              disabled={busy}
              onClick={() => void save("")}
            >
              Clear memory
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
