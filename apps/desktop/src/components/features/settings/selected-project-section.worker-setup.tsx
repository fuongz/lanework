import { useEffect, useId, useState } from "react";
import {
  copyEntryError,
  SETUP_COMMAND_MAX,
  SETUP_COPY_MAX,
  SETUP_TIMEOUT_DEFAULT,
  SETUP_TIMEOUT_MAX,
  SETUP_TIMEOUT_MIN,
  type WorktreeSetupState,
} from "#/../shared/worktree-setup";
import { ListSkeleton } from "#/components/shared/loading/skeletons";
import {
  SETTINGS_BUTTON,
  SettingsCard,
} from "#/components/shared/settings/settings-page";
import { Badge } from "#/components/ui/badge";
import { Button } from "#/components/ui/button";
import { Input } from "#/components/ui/input";
import { Textarea } from "#/components/ui/textarea";
import { ipcMessage } from "#/lib/ipc-error";

const HINT =
  "text-muted-foreground text-[length:calc(13px*var(--lw-font-scale,1))] leading-relaxed";

/** The form's fields for what main answered; a suggestion fills the command. */
function fieldsOf(state: WorktreeSetupState) {
  return {
    copy: state.setup?.copy.join("\n") ?? "",
    command: state.setup
      ? (state.setup.command ?? "")
      : (state.suggestion ?? ""),
    minutes: String(state.setup?.timeoutMinutes ?? SETUP_TIMEOUT_DEFAULT),
  };
}

/** What is wrong with each line of the copy list, by line number. */
function lineErrors(text: string): { line: number; error: string }[] {
  return text.split("\n").flatMap((entry, index) => {
    const error = entry.trim() ? copyEntryError(entry.trim()) : null;
    return error ? [{ line: index + 1, error }] : [];
  });
}

/**
 * How the project's run workers' checkouts are prepared (BE-63): the ignored
 * files copied in and the command that installs dependencies.
 *
 * NOTE: Saving is the user's yes to the command (D5). A suggested one is
 * marked until then, and never runs before.
 */
export function WorkerSetupCard({
  slug,
  hasFolder,
}: {
  slug: string;
  hasFolder: boolean;
}) {
  const id = useId();
  const [state, setState] = useState<WorktreeSetupState | null>(null);
  const [fields, setFields] = useState({ copy: "", command: "", minutes: "" });
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const surface = window.desktop?.worktree;
    if (!hasFolder || !surface) return;
    let gone = false;
    surface.worktreeSetup(slug).then(
      (next) => {
        if (gone) return;
        setState(next);
        setFields(fieldsOf(next));
        setError(null);
      },
      (reason) =>
        !gone &&
        setError(ipcMessage(reason, "Could not read the worker setup.")),
    );
    return () => {
      gone = true;
    };
  }, [slug, hasFolder]);

  if (!hasFolder)
    return (
      <SettingsCard className="px-4 py-3.5 opacity-60">
        <p className={HINT}>
          This project has no folder on this Mac, so runs cannot start workers
          here.
        </p>
      </SettingsCard>
    );
  if (!state)
    return (
      <SettingsCard className="px-4 py-3.5">
        {error ? (
          <p role="alert" className="text-destructive text-xs">
            {error}
          </p>
        ) : (
          <ListSkeleton
            label="Reading the worker setup"
            rows={2}
            icon={false}
          />
        )}
      </SettingsCard>
    );

  const entries = fields.copy
    .split("\n")
    .map((entry) => entry.trim())
    .filter(Boolean);
  const wrong = lineErrors(fields.copy);
  const tooMany = entries.length > SETUP_COPY_MAX;
  const minutes = Number(fields.minutes);
  const badMinutes =
    !Number.isInteger(minutes) ||
    minutes < SETUP_TIMEOUT_MIN ||
    minutes > SETUP_TIMEOUT_MAX;
  const suggested =
    !state.setup &&
    state.suggestion !== null &&
    fields.command === state.suggestion;
  const shown = fieldsOf(state);
  const changed =
    fields.copy !== shown.copy ||
    fields.command !== shown.command ||
    fields.minutes !== shown.minutes;

  const save = async () => {
    const surface = window.desktop?.worktree;
    if (!surface) return;
    setSaving(true);
    setError(null);
    try {
      const next = await surface.saveWorktreeSetup(slug, {
        copy: entries,
        command: fields.command.trim() || null,
        timeoutMinutes: minutes,
      });
      setState(next);
      // A cleared setup stays cleared here: the suggestion comes back only
      // when the page is opened again.
      setFields(
        next.setup ? fieldsOf(next) : { ...fieldsOf(next), command: "" },
      );
    } catch (reason) {
      setError(ipcMessage(reason, "Could not save the worker setup."));
    } finally {
      setSaving(false);
    }
  };

  return (
    <SettingsCard>
      <div className="flex flex-col gap-2 px-4 py-3.5">
        <label htmlFor={`${id}-copy`} className="text-sm font-medium">
          Files to copy
        </label>
        <p id={`${id}-copy-hint`} className={HINT}>
          Git-ignored files each run worker needs in its own checkout, one path
          or glob per line.
        </p>
        <Textarea
          id={`${id}-copy`}
          className="font-mono"
          spellCheck={false}
          placeholder={".env\napps/*/.env.local"}
          value={fields.copy}
          disabled={saving}
          aria-invalid={wrong.length > 0 || tooMany}
          aria-describedby={`${id}-copy-hint ${id}-copy-errors`}
          onChange={(event) =>
            setFields({ ...fields, copy: event.target.value })
          }
        />
        <div
          id={`${id}-copy-errors`}
          aria-live="polite"
          className="text-destructive flex flex-col gap-0.5 text-xs empty:hidden"
        >
          {wrong.map(({ line, error: why }) => (
            <span key={line}>
              Line {line}: {why}
            </span>
          ))}
          {tooMany && <span>List at most {SETUP_COPY_MAX} paths.</span>}
        </div>
      </div>

      <div className="flex flex-col gap-2 px-4 py-3.5">
        <div className="flex items-center gap-2">
          <label htmlFor={`${id}-command`} className="text-sm font-medium">
            Setup command
          </label>
          {suggested && <Badge variant="secondary">Suggested</Badge>}
        </div>
        <p id={`${id}-command-hint`} className={HINT}>
          {suggested
            ? "Found from the project’s lockfile. It does not run until you save it."
            : "Runs in each new worker checkout before the worker starts. If it fails, the task stops."}
        </p>
        <Input
          id={`${id}-command`}
          className="h-8 font-mono"
          autoComplete="off"
          spellCheck={false}
          maxLength={SETUP_COMMAND_MAX}
          placeholder="No command"
          value={fields.command}
          disabled={saving}
          aria-describedby={`${id}-command-hint`}
          onChange={(event) =>
            setFields({ ...fields, command: event.target.value })
          }
        />
      </div>

      <div className="flex items-center justify-between gap-6 px-4 py-3.5">
        <div className="flex min-w-0 flex-col gap-1">
          <label htmlFor={`${id}-minutes`} className="text-sm font-medium">
            Time limit
          </label>
          <span
            id={`${id}-minutes-hint`}
            className={badMinutes ? "text-destructive text-xs" : HINT}
          >
            {badMinutes
              ? `Enter ${SETUP_TIMEOUT_MIN} to ${SETUP_TIMEOUT_MAX} minutes.`
              : "Minutes the command may take."}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Input
            id={`${id}-minutes`}
            type="number"
            className="h-8 w-20"
            min={SETUP_TIMEOUT_MIN}
            max={SETUP_TIMEOUT_MAX}
            value={fields.minutes}
            disabled={saving}
            aria-invalid={badMinutes}
            aria-describedby={`${id}-minutes-hint`}
            onChange={(event) =>
              setFields({ ...fields, minutes: event.target.value })
            }
          />
          <Button
            size="lg"
            className={SETTINGS_BUTTON}
            aria-label="Save the worker setup"
            disabled={
              saving ||
              wrong.length > 0 ||
              tooMany ||
              badMinutes ||
              !(changed || suggested)
            }
            onClick={() => void save()}
          >
            {saving ? "Saving…" : "Save"}
          </Button>
        </div>
      </div>
      {error && (
        <p role="alert" className="text-destructive px-4 py-3 text-xs">
          {error}
        </p>
      )}
    </SettingsCard>
  );
}
