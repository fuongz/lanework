// What the Assistant remembers about you (FE-218), as ChatGPT's memory
// summary: kept up to date by the Assistant in every project, read and
// edited here, as the first section of its Memory page (FE-221).
import { Brain02Icon, MoreHorizontalIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useEffect, useId, useState } from "react";
import {
  type AssistantProfile,
  PROFILE_MAX,
} from "#/../shared/assistant-profile";
import { MarkdownBody } from "#/components/shared/common/markdown-body";
import { ListSkeleton } from "#/components/shared/loading/skeletons";
import { CodeEditor } from "#/components/shared/settings/agent-config-editor";
import { SettingsCard } from "#/components/shared/settings/settings-page";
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

/** The section's content: what it remembers, the switch, and the editor. */
export function AboutYou() {
  const [profile, setProfile] = useState<AssistantProfile | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** The text being edited; null while reading. */
  const [draft, setDraft] = useState<string | null>(null);
  const [clearing, setClearing] = useState(false);
  const [busy, setBusy] = useState(false);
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

  const text = profile?.text.trim() ?? "";
  const updated = profile?.updatedAt
    ? relativeTime(new Date(profile.updatedAt).toISOString(), Date.now())
    : null;

  return (
    <>
      {/* When it was kept, whether it is used, and what else to do with it. */}
      <div className="flex min-h-6 items-center gap-3">
        <span className="text-muted-foreground min-w-0 flex-1 truncate text-xs">
          {updated
            ? `Updated ${updated}. It stays on this Mac.`
            : "It stays on this Mac."}
        </span>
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

      {error && <p className="text-destructive text-xs">{error}</p>}

      {draft !== null ? (
        <SettingsCard className="flex flex-col overflow-hidden">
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
            className="h-72"
          />
          <div className="flex items-center gap-2 px-3.5 py-2.5">
            <span
              className={
                draft.length > PROFILE_MAX
                  ? "text-destructive text-xs"
                  : "text-muted-foreground text-xs"
              }
            >
              {draft.length} of {PROFILE_MAX} characters
            </span>
            <div className="ml-auto flex gap-2">
              <Button
                variant="ghost"
                disabled={busy}
                onClick={() => setDraft(null)}
              >
                Cancel
              </Button>
              <Button
                disabled={busy || draft.length > PROFILE_MAX}
                onClick={() => void save(draft)}
              >
                Save
              </Button>
            </div>
          </div>
        </SettingsCard>
      ) : !profile ? (
        <ListSkeleton
          label="Reading what it remembers"
          rows={3}
          className="px-0"
        />
      ) : (
        <SettingsCard>
          {text ? (
            <div
              className={
                profile.enabled
                  ? "px-4 py-3"
                  : "px-4 py-3 opacity-60 transition-opacity"
              }
            >
              <MarkdownBody source={text} />
            </div>
          ) : (
            <Empty className="border-solid py-8">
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
        </SettingsCard>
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
    </>
  );
}
