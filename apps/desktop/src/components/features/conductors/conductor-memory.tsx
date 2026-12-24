// A conductor's memory of one project (FE-128, FE-219), on the Memory ›
// Project page of its dialog, as two lists of items:
//
// - What it remembers: its own notes (`memory.append`), one item a line.
//   Removing one rewrites its notes at once.
// - What you added: texts (`TeamLead.notes`) and files it always reads
//   (`TeamLead.contextFiles`), from a form that takes either. Kept on the
//   conductor, so the dialog's Save keeps them.
//
// The ledger of sessions and the runs it led stay in its memory and its
// prompt; this page no longer lists them.
//
// NOTE: Main sends no change event for memory: it is read when the page
// opens and again after a change.

import {
  Add01Icon,
  AlertCircleIcon,
  Cancel01Icon,
  Folder01Icon,
  NoteIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import {
  type FormEvent,
  type ReactNode,
  useEffect,
  useId,
  useState,
} from "react";
import type { ConductorMemory as Memory } from "#/../shared/conductor-sessions";
import {
  LEAD_CONTEXT_FILES_MAX,
  LEAD_NOTE_MAX,
  LEAD_NOTES_MAX,
  type LeadMemory,
} from "#/../shared/orchestration";
import { useContextKinds } from "#/components/shared/conductors/conductor-context";
import { ConductorPage } from "#/components/shared/conductors/conductor-page";
import { FileTypeIcon } from "#/components/shared/diff/diff-icons";
import { ListSkeleton } from "#/components/shared/loading/skeletons";
import { SettingsCard } from "#/components/shared/settings/settings-page";
import { Button } from "#/components/ui/button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "#/components/ui/empty";
import { Input } from "#/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "#/components/ui/select";
import { Switch } from "#/components/ui/switch";
import { ipcMessage } from "#/lib/ipc-error";
import { cn } from "#/lib/utils";

type Kind = "text" | "file";
const KIND_LABELS: Record<Kind, string> = { text: "Text", file: "File" };

/** Its notes as items: one a line, blank lines dropped. */
function noteItems(notes: string): string[] {
  return notes
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

export function ConductorMemory({
  project,
  conductor,
  about,
  files,
  notes,
  use,
  onFiles,
  onNotes,
  onUse,
}: {
  project: string;
  /** The saved conductor, by id; null for a new or copied one. */
  conductor: string | null;
  /** The Assistant's only: what it remembers about you, first (FE-218). */
  about?: ReactNode;
  /** The draft's context files and texts: Save keeps them. */
  files: string[];
  notes: string[];
  /** The parts it uses (FE-222); undefined: all. Save keeps them. */
  use: LeadMemory | undefined;
  onFiles: (files: string[]) => void;
  onNotes: (notes: string[]) => void;
  onUse: (use: LeadMemory | undefined) => void;
}) {
  const remembers = use?.remembers !== false;
  const added = use?.added !== false;
  // One part on or off; only an off part is kept.
  const turn = (part: keyof LeadMemory, on: boolean) => {
    const next: LeadMemory = { ...use };
    if (on) delete next[part];
    else next[part] = false;
    onUse(Object.keys(next).length ? next : undefined);
  };

  // Undefined while it is read; null when it could not be.
  const [memory, setMemory] = useState<Memory | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!conductor) return;
    const surface = window.desktop?.leads;
    if (!surface) {
      setMemory(null);
      setError("This window is not connected to the desktop app.");
      return;
    }
    let gone = false;
    surface
      .memory(project, conductor)
      .then((next) => {
        if (!gone) setMemory(next);
      })
      .catch((failure: unknown) => {
        if (gone) return;
        setMemory(null);
        setError(ipcMessage(failure, "Could not read the memory."));
      });
    return () => {
      gone = true;
    };
  }, [project, conductor]);

  // Forget one thing it remembers: its notes without that line.
  const forget = async (index: number) => {
    const surface = window.desktop?.leads;
    if (!surface || !conductor || !memory) return;
    const kept = noteItems(memory.notes).filter((_, at) => at !== index);
    setBusy(true);
    setError(null);
    try {
      // The version this page loaded: refused when a conductor changed the
      // notes since, rather than overwriting them (BE-62).
      await surface.saveMemoryNotes(project, conductor, kept.join("\n"), {
        expectedNotesUpdatedAt: memory.notesUpdatedAt,
      });
      setMemory(await surface.memory(project, conductor));
    } catch (failure) {
      setError(ipcMessage(failure, "Could not change its memory."));
      // Show what is there now, so the next try starts from it.
      await surface
        .memory(project, conductor)
        .then(setMemory)
        .catch(() => {});
    } finally {
      setBusy(false);
    }
  };

  // The memory file cannot be read: it is copied aside, and a fresh one starts.
  const startOver = async () => {
    const surface = window.desktop?.leads;
    if (!surface || !conductor) return;
    setBusy(true);
    setError(null);
    try {
      await surface.saveMemoryNotes(project, conductor, "", {
        startOver: true,
      });
      setMemory(await surface.memory(project, conductor));
    } catch (failure) {
      setError(ipcMessage(failure, "Could not start its memory over."));
    } finally {
      setBusy(false);
    }
  };

  const remembered = memory ? noteItems(memory.notes) : [];

  // The page is Settings' own (FE-219): its title, its sections, its cards.
  return (
    <ConductorPage
      title="Memory"
      description="What it remembers between conversations."
      sections={[
        ...(about ? [{ title: "About you", content: about }] : []),
        {
          title: "It remembers",
          content: (
            <>
              <UseRow
                label="Use its notes"
                hint={
                  remembers
                    ? "Its own notes on this project, in every conversation."
                    : "Off: it neither reads nor keeps notes on this project."
                }
                on={remembers}
                onChange={(on) => turn("remembers", on)}
              />
              <div
                className={cn(!remembers && "opacity-60 transition-opacity")}
              >
                {!conductor ? (
                  <None
                    title="Not saved yet"
                    description="What it learns shows here once it is saved and at work in this project."
                  />
                ) : memory === undefined ? (
                  <ListSkeleton
                    label="Reading its memory"
                    rows={3}
                    className="px-0"
                  />
                ) : memory === null ? (
                  <Button
                    variant="outline"
                    size="sm"
                    className="self-start"
                    disabled={busy}
                    onClick={() => void startOver()}
                  >
                    Start over with empty notes
                  </Button>
                ) : remembered.length === 0 ? (
                  <None
                    title="Nothing yet"
                    description="It keeps decisions, conventions and open threads here as it works."
                  />
                ) : (
                  <SettingsCard>
                    <ul
                      aria-label="What it remembers"
                      className="divide-border flex flex-col divide-y"
                    >
                      {remembered.map((item, index) => (
                        <Item
                          // biome-ignore lint/suspicious/noArrayIndexKey: lines of one text, in order; equal lines may repeat.
                          key={`${index}-${item}`}
                          label={item}
                          removeLabel="Forget"
                          disabled={busy}
                          onRemove={() => void forget(index)}
                        />
                      ))}
                    </ul>
                  </SettingsCard>
                )}
              </div>
              {error && (
                <p role="alert" className="text-destructive text-xs">
                  {error}
                </p>
              )}
            </>
          ),
        },
        {
          title: "You added",
          content: (
            <>
              <UseRow
                label="Use these"
                hint={
                  added
                    ? "Your texts and files, in every conversation."
                    : "Off: they stay here, but it is not told them."
                }
                on={added}
                onChange={(on) => turn("added", on)}
              />
              <div
                className={cn(
                  "flex flex-col gap-2",
                  !added && "opacity-60 transition-opacity",
                )}
              >
                <UserItems
                  project={project}
                  files={files}
                  notes={notes}
                  onFiles={onFiles}
                  onNotes={onNotes}
                />
              </div>
            </>
          ),
        },
      ]}
    />
  );
}

/** A part's line over its card: what it does, and its switch (FE-222). */
function UseRow({
  label,
  hint,
  on,
  onChange,
}: {
  label: string;
  hint: string;
  on: boolean;
  onChange: (on: boolean) => void;
}) {
  const id = useId();
  return (
    <div className="flex min-h-6 items-center gap-3">
      <span className="text-muted-foreground min-w-0 flex-1 truncate text-xs">
        {hint}
      </span>
      <label htmlFor={id} className="text-muted-foreground text-xs">
        {label}
      </label>
      <Switch id={id} size="sm" checked={on} onCheckedChange={onChange} />
    </div>
  );
}

/** What the user added, and the form that adds a text or files. */
function UserItems({
  project,
  files,
  notes,
  onFiles,
  onNotes,
}: {
  project: string;
  files: string[];
  notes: string[];
  onFiles: (files: string[]) => void;
  onNotes: (notes: string[]) => void;
}) {
  const kinds = useContextKinds(project, files);
  const [kind, setKind] = useState<Kind>("text");
  const [text, setText] = useState("");
  const [picking, setPicking] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const addText = (event: FormEvent) => {
    event.preventDefault();
    const value = text.trim();
    if (!value) return;
    if (notes.length >= LEAD_NOTES_MAX) {
      setNotice(`It keeps at most ${LEAD_NOTES_MAX} texts.`);
      return;
    }
    if (!notes.includes(value)) onNotes([...notes, value]);
    setText("");
    setNotice(null);
  };

  const addFiles = async () => {
    const surface = window.desktop?.leads;
    if (!surface) return;
    setPicking(true);
    try {
      const { paths: picked, outside } = await surface.pickContext(project);
      const fresh = picked.filter((path) => !files.includes(path));
      const room = LEAD_CONTEXT_FILES_MAX - files.length;
      if (fresh.length) onFiles([...files, ...fresh.slice(0, room)]);
      const left = fresh.length - room;
      setNotice(
        outside
          ? `${outside === 1 ? "One pick was" : `${outside} picks were`} outside this project, so ${outside === 1 ? "it was" : "they were"} not added.`
          : left > 0
            ? `It keeps at most ${LEAD_CONTEXT_FILES_MAX} files; ${left} not added.`
            : null,
      );
    } catch (failure) {
      setNotice(ipcMessage(failure, "Could not open the file chooser."));
    } finally {
      setPicking(false);
    }
  };

  return (
    <>
      <SettingsCard>
        {notes.length + files.length > 0 && (
          <ul
            aria-label="What you added"
            className="divide-border flex flex-col divide-y"
          >
            {notes.map((note) => (
              <Item
                key={`text:${note}`}
                label={note}
                icon={
                  <HugeiconsIcon
                    icon={NoteIcon}
                    className="text-muted-foreground size-3.5 shrink-0"
                    strokeWidth={1.5}
                    aria-hidden="true"
                  />
                }
                removeLabel="Remove"
                onRemove={() =>
                  onNotes(notes.filter((entry) => entry !== note))
                }
              />
            ))}
            {files.map((path) => {
              const found = kinds.get(path);
              return (
                <Item
                  key={`file:${path}`}
                  label={`${path}${found === "folder" ? "/" : ""}`}
                  mono
                  muted={found === "missing"}
                  icon={
                    found === "missing" || found === "folder" ? (
                      <HugeiconsIcon
                        icon={
                          found === "missing" ? AlertCircleIcon : Folder01Icon
                        }
                        className={cn(
                          "size-3.5 shrink-0",
                          found === "missing"
                            ? "text-destructive"
                            : "text-muted-foreground",
                        )}
                        strokeWidth={1.5}
                        aria-hidden="true"
                      />
                    ) : (
                      <FileTypeIcon path={path} className="size-3.5 shrink-0" />
                    )
                  }
                  trailing={
                    found === "missing" ? (
                      <span className="text-destructive shrink-0 text-xs">
                        Not found
                      </span>
                    ) : null
                  }
                  removeLabel="Remove"
                  onRemove={() =>
                    onFiles(files.filter((entry) => entry !== path))
                  }
                />
              );
            })}
          </ul>
        )}
        {/* The add form is the card's last row, as a settings row. */}
        <form
          onSubmit={addText}
          className="flex items-center gap-2 px-3.5 py-2.5"
        >
          <Select
            value={kind}
            onValueChange={(next) => {
              if (next === "text" || next === "file") setKind(next);
            }}
          >
            <SelectTrigger aria-label="Type" className="w-24 shrink-0">
              <SelectValue>{(picked: Kind) => KIND_LABELS[picked]}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="text">Text</SelectItem>
              <SelectItem value="file">File</SelectItem>
            </SelectContent>
          </Select>
          {kind === "text" ? (
            <>
              <Input
                value={text}
                maxLength={LEAD_NOTE_MAX}
                onChange={(event) => setText(event.target.value)}
                placeholder="A rule in a sentence, e.g. Answer in Vietnamese"
                aria-label="Text to remember"
                className="flex-1"
              />
              <Button type="submit" disabled={!text.trim()}>
                <HugeiconsIcon icon={Add01Icon} strokeWidth={1.5} aria-hidden />
                Add
              </Button>
            </>
          ) : (
            <Button
              type="button"
              variant="outline"
              disabled={picking || files.length >= LEAD_CONTEXT_FILES_MAX}
              onClick={() => void addFiles()}
              className="flex-1"
            >
              <HugeiconsIcon icon={Add01Icon} strokeWidth={1.5} aria-hidden />
              Choose files…
            </Button>
          )}
        </form>
      </SettingsCard>
      {notice && (
        <p role="status" className="text-muted-foreground text-xs">
          {notice}
        </p>
      )}
    </>
  );
}

/** One item: its icon, its words, and a way to take it out. */
function Item({
  label,
  icon,
  trailing,
  mono = false,
  muted = false,
  removeLabel,
  disabled = false,
  onRemove,
}: {
  label: string;
  icon?: React.ReactNode;
  trailing?: React.ReactNode;
  mono?: boolean;
  muted?: boolean;
  removeLabel: string;
  disabled?: boolean;
  onRemove: () => void;
}) {
  return (
    <li className="group flex items-start gap-2.5 px-3.5 py-2.5">
      {icon && <span className="mt-[2px] flex shrink-0">{icon}</span>}
      <span
        className={cn(
          "min-w-0 flex-1 text-[length:calc(13px*var(--lw-font-scale,1))] leading-snug [overflow-wrap:anywhere]",
          mono && "font-mono text-xs leading-5",
          muted && "text-muted-foreground",
        )}
      >
        {label}
      </span>
      {trailing}
      <button
        type="button"
        aria-label={`${removeLabel}: ${label}`}
        disabled={disabled}
        onClick={onRemove}
        className="text-muted-foreground hover:text-foreground focus-visible:ring-ring/30 grid size-5 shrink-0 place-items-center self-center rounded-md opacity-0 transition-opacity outline-none group-hover:opacity-100 focus-visible:opacity-100 focus-visible:ring-2 disabled:opacity-40"
      >
        <HugeiconsIcon
          icon={Cancel01Icon}
          className="size-3.5"
          strokeWidth={1.5}
          aria-hidden="true"
        />
      </button>
    </li>
  );
}

/** An empty list, as ui/empty draws it, in the card's place. */
function None({ title, description }: { title: string; description: string }) {
  return (
    <SettingsCard>
      <Empty className="px-4 py-6">
        <EmptyHeader>
          <EmptyTitle>{title}</EmptyTitle>
          <EmptyDescription>{description}</EmptyDescription>
        </EmptyHeader>
      </Empty>
    </SettingsCard>
  );
}
