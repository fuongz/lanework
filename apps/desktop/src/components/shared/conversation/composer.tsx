import {
  ArrowUp02Icon,
  CommandLineIcon,
  CubeIcon,
  DashboardSpeed02Icon,
  EraserIcon,
  Folder01Icon,
  NoteEditIcon,
  Plug01Icon,
  SlashIcon,
  UserGroupIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import {
  forwardRef,
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  AGENT_LABELS,
  agentOfModel,
  type CommandSource,
  type ComposerSettings,
  type ConversationAgent,
  type OutgoingAttachment,
  PASTE_MAX,
  type Suggestion,
  type SuggestionKind,
} from "#/../shared/conversation";
import { insertDictation } from "#/../shared/dictation";
import type { HarnessAgent } from "#/../shared/harness";
import type { LeadsList, TeamLead } from "#/../shared/orchestration";
import { useInstanceChoice } from "#/components/shared/accounts/instance-picker";
import { StatusPing } from "#/components/shared/agents/status-ping";
import { StopGlyph } from "#/components/shared/common/stop-glyph";
import { ConductorMark } from "#/components/shared/conductors/conductor-mark";
import { FileTypeIcon } from "#/components/shared/diff/diff-icons";
import { ListSkeleton } from "#/components/shared/loading/skeletons";
import { BranchSwitcher } from "#/components/shared/repo/branch-switcher";
import { Kbd } from "#/components/ui/kbd";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "#/components/ui/tooltip";
import { rememberSent } from "#/lib/attachment-previews";
import { fileSize } from "#/lib/file-size";
import {
  LEAD_SOURCE_LABELS,
  readEnvelope,
  splitLead,
  visibleText,
} from "#/lib/orchestration-prompt";
import { type Quote, quoteBlock, quoteOf } from "#/lib/quote";
import { cn } from "#/lib/utils";
import {
  type PendingAttachment as Pending,
  useComposerDraft,
} from "#/stores/conversation-sends";
import { useEnabledHarnesses } from "#/stores/harness-enabled";
import { AttachmentTile } from "./composer.attachments";
import {
  DictationBar,
  DictationButton,
  useDictation,
} from "./composer.dictation";
import {
  ATTACHMENT_MARK,
  ChipEditor,
  type ChipEditorHandle,
  type ChipSpec,
} from "./composer.editor";
import { HarnessOffEar, HarnessOffNote } from "./composer.harness-off";
import {
  cardOf,
  IssueIcon,
  type IssueItem,
  issueChip,
  issueItems,
  issueTrigger,
  useIssueBoard,
  withIssues,
} from "./composer.issues";
import { known, looked, remember } from "./composer.known";
import { LimitTab, useUsageLimit } from "./composer.limit";
import { AttachMenu, ModelMenu, PermissionMenu } from "./composer.menus";
import { MicrophoneEar, useMicrophoneEar } from "./composer.microphone-ear";
import { QuotesTab } from "./composer.quotes";
import { handoffAgent } from "./composer-limit.utils";

/**
 * Send and Stop: glassy, the brand colour lit from above. A gradient from a
 * lighter to the full primary, a darker hairline border, a white inner
 * highlight on the top edge and a soft drop shadow.
 */
const GLASS =
  "text-primary-foreground flex size-8 items-center justify-center rounded-xl border border-[color-mix(in_oklch,var(--primary),black_18%)] bg-[linear-gradient(180deg,color-mix(in_oklch,var(--primary),white_24%),var(--primary)_70%)] shadow-[inset_0_1px_0_rgb(255_255_255/0.38),inset_0_-1px_0_rgb(0_0_0/0.08),0_1px_2px_rgb(0_0_0/0.14),0_4px_10px_-4px_color-mix(in_oklch,var(--primary),transparent_45%)] transition-[filter] duration-150 hover:brightness-[1.06] active:brightness-95";

/** The same glass in red: Stop ends the turn, in every theme. */
const GLASS_STOP =
  "text-destructive-foreground flex size-8 items-center justify-center rounded-xl border border-[color-mix(in_oklch,var(--destructive),black_18%)] bg-[linear-gradient(180deg,color-mix(in_oklch,var(--destructive),white_24%),var(--destructive)_70%)] shadow-[inset_0_1px_0_rgb(255_255_255/0.38),inset_0_-1px_0_rgb(0_0_0/0.08),0_1px_2px_rgb(0_0_0/0.14),0_4px_10px_-4px_color-mix(in_oklch,var(--destructive),transparent_45%)] transition-[filter] duration-150 hover:brightness-[1.06] active:brightness-95";

export interface ComposerHandle {
  /** Put `text` in the composer and focus it. */
  insert: (text: string) => void;
  /**
   * Quote `text` in the next message: a whole message replied to (one at a
   * time) or a passage mentioned (as many as wanted). Shown in a tab above
   * the composer, sent as `> ` quotes ahead of what is typed.
   */
  quote: (text: string, kind: Quote["kind"]) => void;
  /** Put a queued message back in the composer to be edited. */
  restore: (taken: Unqueued) => void;
}

/** A queued message, taken back to be edited. */
export interface Unqueued {
  text: string;
  attachments: { name: string; image: boolean; out: OutgoingAttachment }[];
}

/**
 * What a suggestion list offers: the CLI's, the app's team leads, or the
 * board's issues (FE-217).
 */
type Kind = SuggestionKind | "lead" | "issue";

/**
 * Where a conductor named with `@` stands (FE-228/D18), as its dot in the
 * list shows it.
 */
export type MentionDot = "running" | "waiting" | "idle" | "unopened";

/**
 * The conductors `@` offers ahead of the files (FE-228): the Assistant's
 * composer only, never itself.
 */
export interface Mentionable {
  leads: readonly TeamLead[];
  dots: Readonly<Record<string, MentionDot>>;
}

/** Which letters of a conductor's name and id a query matched. */
interface MentionHits {
  name: readonly number[];
  id: readonly number[];
}

/**
 * One row of the list; a team lead's carries the lead, an issue's the
 * issue. A conductor named with `@` also carries the letters it matched.
 */
type Item = Suggestion & {
  lead?: TeamLead;
  issue?: IssueItem;
  mention?: MentionHits;
};

/**
 * A `/` at a line's start, or an `@` after a space: what the caret is in.
 *
 * With `leads`, an `@` as `/orchestrate`'s first word asks for a team lead
 * (FE-88), not a file.
 */
function trigger(
  text: string,
  caret: number,
  leads: boolean,
): { kind: Kind; query: string; start: number } | null {
  const before = text.slice(0, caret);
  const lead = leads ? /^\s*\/orchestrate[ \t]+@([^\s@]*)$/.exec(before) : null;
  if (lead)
    return {
      kind: "lead",
      query: lead[1] ?? "",
      start: caret - (lead[1]?.length ?? 0) - 1,
    };
  const command = /(^|\n)\/([^\s/]*)$/.exec(before);
  if (command)
    return {
      kind: "command",
      query: command[2] ?? "",
      start: caret - (command[2]?.length ?? 0) - 1,
    };
  const issue = issueTrigger(before, caret);
  if (issue) return { kind: "issue", ...issue };
  const file = /(^|\s)@([^\s@]*)$/.exec(before);
  if (file)
    return {
      kind: "file",
      query: file[2] ?? "",
      start: caret - (file[2]?.length ?? 0) - 1,
    };
  return null;
}

let keys = 0;

/** An attachment's place in the text (see {@link ATTACHMENT_MARK}). */
const markOf = (key: string) => `${ATTACHMENT_MARK}${key}${ATTACHMENT_MARK}`;
/** Every attachment mark in a text, its key in group 1. */
const MARKS = /\uFFFC([^\uFFFC\s]+)\uFFFC/g;

/**
 * `text` as it is sent: each attachment's mark becomes its name in brackets,
 * `[image.png]`, beside the files and images that go with the message. A
 * mark whose attachment is gone goes with its space.
 */
function withoutMarks(text: string, files: readonly Pending[]): string {
  const names = new Map(files.map((file) => [file.key, `[${file.name}]`]));
  return replaceMarks(text, (key) => names.get(key) ?? false);
}

/**
 * Each attachment mark in `text` as `put` says: kept (`true`), written as a
 * string, or gone with the space after it (`false`).
 */
function replaceMarks(
  text: string,
  put: (key: string) => string | boolean,
): string {
  return text.replace(new RegExp(`${MARKS.source}( ?)`, "g"), (whole, key) => {
    const to = put(key);
    if (to === true) return whole;
    if (to === false) return "";
    return `${to}${whole.slice(markOf(key).length)}`;
  });
}

/** `files` with the ones placed in `text` first, in the order they are. */
function inTextOrder(text: string, files: readonly Pending[]): Pending[] {
  const order = [...text.matchAll(MARKS)].map((match) => match[1]);
  const rank = (file: Pending) => {
    const at = order.indexOf(file.key);
    return at === -1 ? order.length : at;
  };
  return [...files].sort((a, b) => rank(a) - rank(b));
}

/**
 * An attachment placed in the text as a chip: the image's own thumbnail or
 * its type's icon, its name, and its size when known.
 */
function attachmentChip(file: Pending, preview: string | undefined): ChipSpec {
  const path = file.out.kind === "path" ? file.out.path : file.name;
  return {
    value: markOf(file.key),
    label: file.name,
    detail: file.size === undefined ? undefined : fileSize(file.size),
    title: path,
    icon: preview ? (
      <img
        src={preview}
        alt=""
        draggable={false}
        className="ring-border size-full rounded-[3px] object-cover ring-1"
      />
    ) : file.folder ? (
      <HugeiconsIcon
        icon={Folder01Icon}
        className="size-3.5 shrink-0"
        strokeWidth={1.8}
        aria-hidden="true"
      />
    ) : (
      <FileTypeIcon path={file.name} className="size-3.5 shrink-0" />
    ),
    tone: "primary",
  };
}

/** `/orchestrate`, offered among the `/` commands when the page takes it. */
const ORCHESTRATE: Suggestion = {
  value: "/orchestrate",
  detail: "Plan workers for a request; nothing runs until you approve",
  label: "Orchestrate",
  kind: "command",
  source: "builtin",
};

/**
 * `/clear`, offered among the `/` commands when the page takes it: the page
 * asks first, then starts the conversation over. Caught here, never sent,
 * so a CLI's own `/clear` never runs behind the app's back.
 */
const CLEAR: Suggestion = {
  value: "/clear",
  detail: "Start this conversation over, after you confirm",
  label: "Clear",
  kind: "command",
  source: "builtin",
};

/**
 * `/wrap`, offered next to `/clear` in a conductor's conversation (FE-178):
 * the page asks the conductor for a handoff, then starts it fresh from it.
 * Caught here, never sent.
 */
const WRAP: Suggestion = {
  value: "/wrap",
  detail: "Wrap up and start fresh from a short handoff",
  label: "Wrap up",
  kind: "command",
  source: "builtin",
};

/**
 * `/mcp`, offered on a Claude conversation (FE-245): the page shows the
 * servers the session got, read-only. Caught here, never sent: in `-p` mode
 * Claude Code's own `/mcp` does not run.
 */
const MCP: Suggestion = {
  value: "/mcp",
  detail: "Show this session's MCP servers and their instructions",
  label: "MCP",
  kind: "command",
  source: "builtin",
};

/**
 * `/context`, offered when context facts are available: opens the context
 * usage breakdown dialog. Caught here, never sent to the agent.
 */
const CONTEXT: Suggestion = {
  value: "/context",
  detail: "Show this session's context usage breakdown",
  label: "Context",
  kind: "command",
  source: "builtin",
};

const SOURCE_LABELS: Record<CommandSource, string> = {
  project: "Project",
  personal: "Personal",
  builtin: "Built-in",
};

/** A `/` suggestion's icon: the team-lead one for `/orchestrate`. */
function commandIcon(item: Suggestion) {
  if (item.value === ORCHESTRATE.value) return UserGroupIcon;
  if (item.value === CLEAR.value) return EraserIcon;
  if (item.value === WRAP.value) return NoteEditIcon;
  if (item.value === MCP.value) return Plug01Icon;
  if (item.value === CONTEXT.value) return DashboardSpeed02Icon;
  if (item.kind === "skill") return CubeIcon;
  if (item.kind === "builtin") return CommandLineIcon;
  return SlashIcon;
}

/** A suggestion's icon in the list: the file's type, a folder, a command's. */
function SuggestionIcon({
  item,
  tinted,
}: {
  item: Suggestion;
  tinted: boolean;
}) {
  if (item.kind === "file")
    return (
      <FileTypeIcon
        path={item.value.slice(1)}
        inherit={!tinted}
        className="size-3.5 shrink-0"
      />
    );
  return (
    <HugeiconsIcon
      icon={item.kind === "folder" ? Folder01Icon : commandIcon(item)}
      className={cn("size-3.5 shrink-0", tinted && "text-muted-foreground")}
      strokeWidth={1.8}
      aria-hidden="true"
    />
  );
}

/** How `item` shows as a chip in the message (FE-93/D3). */
function chipSpec(item: Suggestion): ChipSpec {
  const path = item.kind === "file" || item.kind === "folder";
  return {
    value: item.value,
    label: item.label ?? item.value,
    title: path
      ? item.value.slice(1)
      : item.detail
        ? `${item.value}\n${item.detail}`
        : item.value,
    icon: <SuggestionIcon item={item} tinted={false} />,
    tone:
      item.value === ORCHESTRATE.value
        ? "violet"
        : path || item.kind === "skill"
          ? "primary"
          : "muted",
  };
}

/** A team lead named with `@` as a chip: its icon and name. */
function leadChip(lead: TeamLead): ChipSpec {
  return {
    value: `@${lead.id}`,
    label: lead.name,
    title: `@${lead.id}\n${lead.name}`,
    icon: (
      <ConductorMark
        lead={lead}
        className="size-3.5 shrink-0"
        strokeWidth={1.8}
      />
    ),
    tone: "teal",
  };
}

/**
 * `label` with the part `query` matches in weight, as the list shows it;
 * given `hits`, those letters instead.
 */
function Matched({
  label,
  query,
  hits,
}: {
  label: string;
  query: string;
  hits?: readonly number[];
}) {
  if (hits) {
    if (!hits.length) return <>{label}</>;
    const bold = new Set(hits);
    const runs: { text: string; bold: boolean }[] = [];
    for (const [index, letter] of [...label].entries()) {
      const last = runs[runs.length - 1];
      if (last && last.bold === bold.has(index)) last.text += letter;
      else runs.push({ text: letter, bold: bold.has(index) });
    }
    return (
      <>
        {runs.map((run, index) =>
          run.bold ? (
            // biome-ignore lint/suspicious/noArrayIndexKey: runs never reorder.
            <span key={index} className="font-semibold">
              {run.text}
            </span>
          ) : (
            run.text
          ),
        )}
      </>
    );
  }
  const needle = query
    .replace(/[-_:]+/g, " ")
    .trim()
    .toLowerCase();
  const at = needle ? label.toLowerCase().indexOf(needle) : -1;
  if (at < 0) return <>{label}</>;
  return (
    <>
      {label.slice(0, at)}
      <span className="font-semibold">
        {label.slice(at, at + needle.length)}
      </span>
      {label.slice(at + needle.length)}
    </>
  );
}

/**
 * `/orchestrate <request>`: the request, or "" when none was written. Null
 * for any other message.
 */
function orchestrateRequest(text: string): string | null {
  const match = /^\/orchestrate(?:\s+([\s\S]*))?$/.exec(text.trim());
  return match ? (match[1] ?? "").trim() : null;
}

const NO_LEADS: LeadsList = { leads: [], defaultId: null, errors: [] };

/**
 * The team leads `project` sees (FE-88), kept current; null until read.
 *
 * No leads surface, or a read that fails, is an empty list: `/orchestrate`
 * then runs without one, as in FE-87.
 */
export function useTeamLeads(
  project: string | null,
  enabled = true,
): LeadsList | null {
  const [list, setList] = useState<LeadsList | null>(null);
  useEffect(() => {
    setList(null);
    if (!enabled) return;
    const surface = window.desktop?.leads;
    if (!surface) {
      setList(NO_LEADS);
      return;
    }
    let gone = false;
    const read = () =>
      surface
        .list(project)
        .then((next) => {
          if (!gone) setList(next);
        })
        .catch(() => {
          if (!gone) setList((current) => current ?? NO_LEADS);
        });
    void read();
    const off = surface.onChange((event) => {
      if (event.project === null || event.project === project) void read();
    });
    return () => {
      gone = true;
      off();
    };
  }, [project, enabled]);
  return list;
}

/** The rows `query` finds among the leads: by id first, then by name. */
function leadItems(leads: TeamLead[], query: string): Item[] {
  const q = query.toLowerCase();
  const byId = leads.filter((lead) => lead.id.startsWith(q));
  const first = new Set(byId);
  const byName = leads.filter(
    (lead) => !first.has(lead) && lead.name.toLowerCase().includes(q),
  );
  return [...byId, ...byName]
    .slice(0, 12)
    .map((lead) => ({ value: `@${lead.id}`, detail: lead.name, lead }));
}

/** `query`'s letters in order in `text`, where each was found, or null. */
function subsequence(text: string, query: string): number[] | null {
  const hits: number[] = [];
  let from = 0;
  for (const letter of query) {
    const at = text.indexOf(letter, from);
    if (at < 0) return null;
    hits.push(at);
    from = at + 1;
  }
  return hits;
}

/**
 * How well `query` names `lead` (FE-228/D24), best first: an id prefix, a
 * word's start in the name, the letters in order in the name, then in the
 * id. Null when it does not.
 */
function matchLead(
  lead: TeamLead,
  query: string,
): { rank: number; hits: MentionHits } | null {
  const q = query.toLowerCase();
  const range = (from: number) =>
    Array.from({ length: q.length }, (_, at) => from + at);
  if (!q) return { rank: 0, hits: { name: [], id: [] } };
  if (lead.id.startsWith(q))
    return { rank: 0, hits: { name: [], id: range(0) } };
  const name = lead.name.toLowerCase();
  for (let at = name.indexOf(q); at >= 0; at = name.indexOf(q, at + 1))
    if (at === 0 || !/[a-z0-9]/.test(name[at - 1] ?? ""))
      return { rank: 1, hits: { name: range(at), id: [] } };
  const inName = subsequence(name, q);
  if (inName) return { rank: 2, hits: { name: inName, id: [] } };
  const inId = subsequence(lead.id, q);
  if (inId) return { rank: 3, hits: { name: [], id: inId } };
  return null;
}

/** The conductors `query` finds after `@`, best match first (FE-228). */
function mentionItems(leads: readonly TeamLead[], query: string): Item[] {
  return leads
    .map((lead, order) => ({ lead, order, match: matchLead(lead, query) }))
    .filter((entry) => entry.match !== null)
    .sort(
      (a, b) =>
        (a.match?.rank ?? 0) - (b.match?.rank ?? 0) || a.order - b.order,
    )
    .slice(0, 8)
    .map(({ lead, match }) => ({
      value: `@${lead.id}`,
      detail: lead.name,
      lead,
      mention: match?.hits ?? { name: [], id: [] },
    }));
}

/** Each conductor ever offered after `@`, by `project\nid` (FE-228/D13). */
const mentionedBefore = new Set<string>();

/** What a conductor's dot says, for its row. */
const DOT_LABELS: Record<MentionDot, string> = {
  running: "Running",
  waiting: "Waiting on you",
  idle: "Idle",
  unopened: "Not started",
};

/**
 * A conductor's dot in the `@` list (FE-228/D18): the rail's own while it
 * runs or waits on the person; a quiet one at rest, a hollow one before it
 * has a conversation.
 */
function MentionStatus({ dot }: { dot: MentionDot }) {
  return (
    <span className="text-muted-foreground ml-auto flex shrink-0 items-center gap-1.5 ps-2 text-[length:calc(11px*var(--lw-font-scale,1))]">
      {dot === "running" || dot === "waiting" ? (
        <StatusPing
          tone={dot === "running" ? "running" : "awaiting"}
          inline
          className="ring-0"
        />
      ) : (
        <span
          aria-hidden="true"
          className={cn(
            "size-1.5 shrink-0 rounded-full",
            dot === "idle"
              ? "bg-muted-foreground/50"
              : "ring-muted-foreground/60 ring-1 ring-inset",
          )}
        />
      )}
      {DOT_LABELS[dot]}
    </span>
  );
}

function readBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result ?? "");
      resolve(result.slice(result.indexOf(",") + 1));
    };
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

/**
 * The composer, where the next turn is written and sent.
 *
 * A turn sent while one runs steers it (or queues behind it with ⌘↩). The
 * composer carries attachments, `/` and `@` suggestions, and the settings it is
 * sent with.
 */
export const Composer = forwardRef<
  ComposerHandle,
  {
    /** The project, for its branch switcher. */
    slug: string;
    /**
     * Where the unsent text is kept in `./draft`.
     *
     * The conversation's id, or `new:<slug>` on the new-conversation page.
     */
    draftKey?: string;
    /** Whether to take the caret, asked once on mount. */
    autoFocus?: () => boolean;
    /** The top row's right corner: the conversation's context ring. */
    corner?: ReactNode;
    project: string;
    /**
     * The CLI the conversation is on, whose models alone are offered.
     *
     * Null on a new conversation, where the model picked picks the CLI.
     */
    agent?: ConversationAgent | null;
    /**
     * The conversation's id, for its usage-limit tab and auto-continue.
     * Absent on the new-conversation page: no tab.
     */
    conversation?: string;
    settings: ComposerSettings;
    onSettings: (next: Partial<ComposerSettings>) => void;
    working: boolean;
    /**
     * Hidden behind a card that asks first (a permission, a question): its
     * menus close, or one left open would float at the window's corner with
     * nothing to anchor to.
     */
    suspended?: boolean;
    /** How many messages wait above: ↑ in an empty composer takes the last. */
    queued: number;
    onSend: (
      text: string,
      attachments: OutgoingAttachment[],
      names: { name: string; image: boolean; size?: number }[],
    ) => Promise<boolean>;
    /** Queue after the running turn instead of steering it (FE-262). */
    onQueue?: (
      text: string,
      attachments: OutgoingAttachment[],
      names: { name: string; image: boolean; size?: number }[],
    ) => Promise<boolean>;
    onStop: () => void;
    /** ↑ in an empty composer: the last queued message, back to edit. */
    onEditLastQueued?: () => void;
    /**
     * `/orchestrate [@lead] <request>` (FE-87, FE-88): sent here instead of
     * `onSend`, which the lead's planning turn then goes through. `teamLead`
     * is the `@` one, else the default one, else null. Absent: `/orchestrate`
     * is neither offered nor caught, and goes as written.
     */
    onOrchestrate?: (
      request: string,
      attachments: OutgoingAttachment[],
      names: { name: string; image: boolean; size?: number }[],
      teamLead: TeamLead | null,
    ) => Promise<boolean>;
    /**
     * `/clear`, sent alone: called instead of `onSend`, and the page asks
     * before it starts over. Absent: `/clear` is neither offered nor caught,
     * and goes as written.
     */
    onClear?: () => void;
    /**
     * `/wrap`, sent alone (FE-178): called instead of `onSend`. Absent:
     * `/wrap` is neither offered nor caught, and goes as written.
     */
    onWrap?: () => void;
    /**
     * `/mcp`, sent alone (FE-245): called instead of `onSend`. Absent
     * (any agent but Claude): `/mcp` is neither offered nor caught.
     */
    onMcp?: () => void;
    /**
     * `/context`, sent alone: called instead of `onSend`. Absent: `/context`
     * is neither offered nor caught.
     */
    onContext?: () => void;
    /**
     * Hand the thread to another CLI in place: the model menu offers every
     * CLI's models, and once one of another CLI than `agent` is picked
     * (`settings.model`), the next message goes here instead of `onSend`.
     * Absent, or with no `agent`: the menu keeps to `agent`'s models.
     */
    onHandoff?: (handoff: {
      text: string;
      attachments: OutgoingAttachment[];
      names: { name: string; image: boolean; size?: number }[];
    }) => Promise<boolean>;
    /**
     * A new conversation's account held by the page (a conductor's own,
     * FE-197): its id, null for the default. Absent with `onInstance`: the
     * harness's last picked, shared app-wide.
     */
    instance?: string | null;
    onInstance?: (id: string | null) => void;
    /**
     * The conductors `@` offers ahead of the files, each drawn as a chip
     * (FE-228). Absent: `@` offers files only.
     */
    mentions?: Mentionable | null;
    /** A tab already sits right above this composer: ears join it. */
    earAbove?: boolean;
    /**
     * The page draws the microphone ear itself, in its own stack of
     * notices: this composer leaves it out.
     */
    microphoneEarAbove?: boolean;
  }
>(function Composer(
  {
    slug,
    draftKey,
    autoFocus,
    corner,
    project,
    agent = null,
    conversation,
    settings,
    onSettings,
    working,
    suspended = false,
    queued,
    onSend,
    onQueue,
    onStop,
    onEditLastQueued,
    onOrchestrate,
    onClear,
    onWrap,
    onMcp,
    onContext,
    onHandoff,
    instance,
    onInstance,
    mentions = null,
    earAbove = false,
    microphoneEarAbove = false,
  },
  ref,
) {
  const {
    text,
    setText,
    attachments,
    setAttachments,
    error,
    setError,
    sending,
    setSending,
    isSending,
  } = useComposerDraft(project, draftKey);
  const [dragging, setDragging] = useState(false);
  /**
   * The harness a send was refused for, drawn as the red ear. It is not the
   * 6 s `error` line: it stays while the refusal holds, and goes by itself
   * once the model picked runs elsewhere or the harness is turned on.
   */
  const [offAgent, setOffAgent] = useState<HarnessAgent | null>(null);
  /** What the next message quotes, in order. */
  const [quotes, setQuotes] = useState<Quote[]>([]);
  // FE-202: a harness turned off starts nothing new. Its conversations stay
  // readable, with a note in place of this field.
  const enabledHarnesses = useEnabledHarnesses();
  const canHandoff = Boolean(onHandoff && agent);
  /**
   * The CLI the next message hands the thread to: the picked model's, when
   * it is not the conversation's own.
   *
   * NOTE: Derived from the model, not kept apart: one Model menu picks both
   * a model of this CLI and another's, and picking this CLI's again stays.
   */
  const handingTo = canHandoff ? handoffAgent(settings.model, agent) : null;
  const [modelMenu, setModelMenu] = useState(false);
  // NOTE: The limit of the CLI the next message goes to: a model of another
  // one picked to hand off is not stopped by this one's limit.
  const sendsOn = handingTo ?? agent;
  // Which account of its harness runs it (FE-197), offered in the model
  // menu: an open conversation's moves after a confirm; a new one's is the
  // harness's last picked.
  const accountChoice = useInstanceChoice({
    harness: agent ?? agentOfModel(settings.model),
    conversation:
      conversation && agent
        ? { kind: "chat", project, conversation, harness: agent }
        : null,
    ...(onInstance && !conversation
      ? { value: instance ?? null, onValue: onInstance }
      : {}),
  });
  const usage = useUsageLimit(
    project,
    conversation ?? null,
    sendsOn,
    settings.model,
  );
  const [suggest, setSuggest] = useState<{
    kind: Kind;
    start: number;
    query: string;
    items: Item[];
    index: number;
  } | null>(null);
  // Team leads, read only where `/orchestrate` is handled.
  const leads = useTeamLeads(project, Boolean(onOrchestrate));
  const leadsRef = useRef(leads);
  useLayoutEffect(() => {
    leadsRef.current = leads;
  });
  // The conductors `@` offers (FE-228), for the lookup.
  const mentionsRef = useRef(mentions);
  useLayoutEffect(() => {
    mentionsRef.current = mentions;
  });
  useEffect(() => {
    for (const lead of mentions?.leads ?? [])
      mentionedBefore.add(`${project}\n${lead.id}`);
  }, [mentions, project]);
  // The board's issues, offered after `#` (FE-217).
  const issues = useIssueBoard(project);
  const issuesRef = useRef(issues);
  useLayoutEffect(() => {
    issuesRef.current = issues;
  });
  const field = useRef<ChipEditorHandle>(null);
  const root = useRef<HTMLDivElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const asked = useRef(0);
  /**
   * Where the caret goes once the next value is drawn.
   *
   * Placed in a layout effect, never a frame later: keys typed in between
   * would land before it.
   */
  const caret = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (caret.current === null || !field.current) return;
    field.current.select(caret.current);
    caret.current = null;
  });

  // biome-ignore lint/correctness/useExhaustiveDependencies: on mount only.
  useEffect(() => {
    // A restored draft: the caret at its end, where typing left off.
    if (autoFocus?.()) field.current?.select(latest.current.length);
  }, []);

  /** The text as last committed, for handlers and listeners. */
  const latest = useRef(text);
  useLayoutEffect(() => {
    latest.current = text;
  });

  /**
   * The images attached in this sitting, by attachment key, to draw them as
   * thumbnails and open them large. An image restored with a draft has
   * none, and shows as a chip.
   */
  const [previews, setPreviews] = useState<Record<string, string>>({});
  // The `/command` that starts the message, each `@path` in it and each
  // attachment placed in it, drawn as chips (FE-92, FE-93). The text kept
  // stays the whole message; what is sent names the attachments.
  const [chipsVersion, learned] = useState(0);
  /**
   * The lead an `@` names as `/orchestrate`'s first word (FE-88), if any.
   *
   * NOTE: Reads this render's `text` and `leads`, never the refs: it runs in
   * render and in ChipEditor's layout effect, both before the refs are set.
   */
  const leadFor = (token: string): TeamLead | null => {
    if (!token.startsWith("@")) return null;
    // FE-228: anywhere in the Assistant's text, a conductor it offers.
    const mentioned = mentions?.leads.find((lead) => `@${lead.id}` === token);
    if (mentioned) return mentioned;
    if (!onOrchestrate) return null;
    const named = /^\s*\/orchestrate[ \t]+(@\S+)/.exec(text)?.[1];
    if (named !== token) return null;
    return leads?.leads.find((lead) => `@${lead.id}` === token) ?? null;
  };
  const chipFor = (token: string): ChipSpec | null => {
    if (token.startsWith(ATTACHMENT_MARK)) {
      const file = attachments.find((entry) => markOf(entry.key) === token);
      return file ? attachmentChip(file, previews[file.key]) : null;
    }
    const lead = leadFor(token);
    if (lead) return leadChip(lead);
    const card = cardOf(issues, token);
    if (card) return issueChip(card);
    const item =
      token === ORCHESTRATE.value
        ? onOrchestrate
          ? ORCHESTRATE
          : null
        : token === CLEAR.value && onClear
          ? CLEAR
          : token === WRAP.value && onWrap
            ? WRAP
            : token === MCP.value && onMcp
              ? MCP
              : token === CONTEXT.value && onContext
                ? CONTEXT
                : (known.get(token) ?? null);
    return item ? chipSpec(item) : null;
  };
  // Leads read after the text was drawn: drawn again, so `@lead` is a chip.
  useEffect(() => {
    if (leads) learned((n) => n + 1);
  }, [leads]);
  // The conductors read after the text was drawn (FE-228): drawn again, so
  // each `@id` is a chip.
  const mentionLeads = mentions?.leads;
  useEffect(() => {
    if (mentionLeads) learned((n) => n + 1);
  }, [mentionLeads]);
  // The board read or changed: drawn again, so `#FE-215` is a chip.
  useEffect(() => {
    if (issues) learned((n) => n + 1);
  }, [issues]);
  // The `/` list read ahead, so the first `/` opens it at once (FE-92).
  useEffect(() => {
    void window.desktop?.conversation
      ?.suggest(project, "command", "", agent)
      .then(remember)
      .catch(() => {});
  }, [project, agent]);
  // A restored draft's commands and paths nobody has listed yet: each asked
  // for once.
  const unknown = [
    // OpenCode names a command in a folder `/git/commit` (FE-105/D3).
    ...(/^\/[^\s]+(?=\s|$)/.exec(text) ?? []),
    ...(text.match(/(?<=^|\s)@\S+/g) ?? []),
  ].filter(
    (token) =>
      token !== ORCHESTRATE.value &&
      !(onClear && token === CLEAR.value) &&
      !(onWrap && token === WRAP.value) &&
      !(onMcp && token === MCP.value) &&
      !(onContext && token === CONTEXT.value) &&
      !leadFor(token) &&
      !known.has(token) &&
      !looked.has(token),
  );
  const unknownKey = unknown.join("\n");
  // biome-ignore lint/correctness/useExhaustiveDependencies: asked again only when the unknown tokens change.
  useEffect(() => {
    const surface = window.desktop?.conversation;
    if (!unknown.length || !surface) return;
    for (const token of unknown.slice(0, 20)) {
      looked.add(token);
      const path = token.startsWith("@");
      void surface
        .suggest(project, path ? "file" : "command", token.slice(1), agent)
        .then((listed) => {
          remember(listed.filter((item) => item.value === token));
          // Each answer redraws: the others may still be on their way.
          if (known.has(token)) learned((n) => n + 1);
        })
        .catch(() => {});
    }
  }, [unknownKey, project]);

  // Dictation: the words heard go in where the caret was when the microphone
  // opened, replacing what was selected — shown live, kept on ✓.
  const anchor = useRef({ start: 0, end: 0 });
  const dictation = useDictation({
    onDone: (words) => {
      const next = insertDictation(latest.current, words, anchor.current);
      caret.current = next.cursor;
      setText(next.text);
    },
    onError: setError,
  });
  const microphoneDenied = useMicrophoneEar();
  const dictating = dictation.status !== "idle";
  const dictatingRef = useRef(dictating);
  useLayoutEffect(() => {
    dictatingRef.current = dictating;
  });
  const startDictation = () => {
    anchor.current = field.current?.selection() ?? {
      start: text.length,
      end: text.length,
    };
    setSuggest(null);
    setError(null);
    field.current?.focus();
    void dictation.start();
  };
  // The latest toggle, for the ⌘⇧M listener below.
  const toggleDictation = useRef(() => {});
  useLayoutEffect(() => {
    toggleDictation.current = () => {
      if (!dictation.available) return;
      if (dictation.status === "listening") dictation.finish();
      else if (!dictating) startDictation();
    };
  });
  // ⌘⇧M: from the field, or from nowhere in particular — never while another
  // field has the caret.
  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (
        event.key.toLowerCase() !== "m" ||
        !event.metaKey ||
        !event.shiftKey ||
        event.altKey ||
        event.ctrlKey
      )
        return;
      const focused = document.activeElement;
      if (
        focused &&
        focused !== document.body &&
        !root.current?.contains(focused)
      )
        return;
      event.preventDefault();
      toggleDictation.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  const shown = dictating
    ? insertDictation(text, dictation.heard, anchor.current).text
    : text;

  // One line, or none: +, the words, then voice and send on one row. Two
  // lines or more: the words take the full width and the controls move to a
  // row under them. A wrapped line stacks it too; it unstacks once the text
  // is shorter than where it wrapped (or loses its line break), so the
  // widening it causes cannot flip it back and forth.
  const multiline = shown.includes("\n");
  /** The length the words wrapped at, measured while on one row. */
  const [wrappedAt, setWrappedAt] = useState<number | null>(null);
  // NOTE: a line break, or text shorter than the wrap, forgets the wrap in
  // this render, so the row is never drawn stale first.
  if (wrappedAt !== null && (multiline || shown.length < wrappedAt))
    setWrappedAt(null);
  const stacked =
    multiline || (wrappedAt !== null && shown.length >= wrappedAt);
  // Measured before paint: only the DOM knows whether one row still fits.
  useLayoutEffect(() => {
    if (stacked) return;
    const box = root.current?.querySelector<HTMLElement>('[role="textbox"]');
    // One line of 14px text at leading-relaxed, with its padding, is 36px.
    if (box && box.scrollHeight > 48) setWrappedAt(shown.length);
  }, [shown, stacked]);

  useImperativeHandle(ref, () => ({
    quote: (value, kind) => {
      const next = quoteOf(value, kind);
      if (!next) return;
      setQuotes((previous) => [
        ...previous.filter(
          (entry) => kind !== "reply" || entry.kind !== "reply",
        ),
        next,
      ]);
      caret.current = latest.current.length;
      field.current?.focus();
    },
    insert: (value) => {
      const next = text.trim()
        ? `${text.replace(/\s*$/, "")}\n\n${value}`
        : value;
      caret.current = next.length;
      setText(next);
    },
    restore: (taken) => {
      // A queued `/orchestrate` comes back as it was typed, never as the
      // planning prompt it became (FE-91/U1); sending it again plans anew. A
      // repair has nothing typed to give back.
      const queued =
        readEnvelope(taken.text)?.kind === "repair"
          ? ""
          : visibleText(taken.text);
      // Typed meanwhile: kept, after what was queued before it.
      const current = latest.current;
      const next = current.trim() ? `${queued}\n\n${current}`.trim() : queued;
      caret.current = next.length;
      setText(next);
      setAttachments((previous) => [
        ...previous,
        ...taken.attachments.map((file) => ({ key: `a${++keys}`, ...file })),
      ]);
    },
  }));

  // What `/` or `@` offers, asked again as the query changes.
  const lookup = (value: string, caret: number) => {
    const found = trigger(value, caret, Boolean(onOrchestrate));
    if (!found) {
      setSuggest(null);
      return;
    }
    const mine = ++asked.current;
    const kind = found.kind;
    if (kind === "issue") {
      const view = issuesRef.current;
      const items: Item[] = view
        ? issueItems(view, found.query).map((issue) => ({
            value: issue.value,
            detail: issue.title,
            issue,
          }))
        : [];
      setSuggest(items.length ? { ...found, items, index: 0 } : null);
      return;
    }
    if (kind === "lead") {
      // Still being read: the list draws a skeleton until they are.
      const listed = leadsRef.current;
      const items = listed ? leadItems(listed.leads, found.query) : [];
      setSuggest(
        items.length || !listed ? { ...found, items, index: 0 } : null,
      );
      return;
    }
    // FE-228: the conductors first, at once; the files follow when main
    // answers.
    const conductors =
      kind === "file" && mentionsRef.current
        ? mentionItems(mentionsRef.current.leads, found.query)
        : [];
    if (conductors.length)
      setSuggest({ ...found, items: conductors, index: 0 });
    const surface = window.desktop?.conversation;
    if (!surface) return;
    // The app's own command, ahead of the CLI's: only where it is handled.
    const query = found.query.toLowerCase();
    const own = [
      ...(onOrchestrate &&
      kind === "command" &&
      ORCHESTRATE.value.slice(1).startsWith(query)
        ? [ORCHESTRATE]
        : []),
      ...(onClear &&
      kind === "command" &&
      CLEAR.value.slice(1).startsWith(query)
        ? [CLEAR]
        : []),
      ...(onWrap && kind === "command" && WRAP.value.slice(1).startsWith(query)
        ? [WRAP]
        : []),
      ...(onMcp && kind === "command" && MCP.value.slice(1).startsWith(query)
        ? [MCP]
        : []),
      ...(onContext &&
      kind === "command" &&
      CONTEXT.value.slice(1).startsWith(query)
        ? [CONTEXT]
        : []),
    ];
    void surface
      .suggest(project, kind, found.query, agent, { supersede: true })
      .catch(() => [] as Suggestion[])
      .then((listed) => {
        remember(listed);
        if (mine !== asked.current) return;
        const items = [
          ...own,
          ...conductors,
          // The app's own commands once, ahead of a CLI's of the same name.
          ...listed.filter(
            (item) =>
              item.value !== ORCHESTRATE.value &&
              !(onClear && item.value === CLEAR.value) &&
              !(onWrap && item.value === WRAP.value) &&
              !(onMcp && item.value === MCP.value) &&
              !(onContext && item.value === CONTEXT.value),
          ),
        ];
        setSuggest((current) =>
          items.length
            ? {
                ...found,
                items: items.slice(0, conductors.length + 12),
                // Moved through the conductors meanwhile: kept there.
                index:
                  current && current.start === found.start
                    ? Math.min(current.index, conductors.length)
                    : 0,
              }
            : null,
        );
      })
      .catch(() => {
        if (mine !== asked.current) return;
        setSuggest(
          conductors.length ? { ...found, items: conductors, index: 0 } : null,
        );
      });
  };

  // The row ↑↓ moved to stays in view.
  const list = useRef<HTMLDivElement>(null);
  const active = suggest ? suggest.index : -1;
  const listId = useId();
  const optionId = (index: number) => `${listId}-option-${index}`;
  const activeId = suggest?.items[suggest.index]
    ? optionId(suggest.index)
    : null;
  // The field and its list, tied for a screen reader (FE-91/U6): it hears
  // that the list is open and the row ↑↓ moved to, while the caret stays put.
  // NOTE: Set on the field's node: ChipEditor draws it and takes no ARIA
  // props.
  useLayoutEffect(() => {
    const node = root.current?.querySelector<HTMLElement>('[role="textbox"]');
    if (!node) return;
    const open = Boolean(suggest);
    node.setAttribute("aria-autocomplete", "list");
    node.setAttribute("aria-expanded", String(open));
    if (open) node.setAttribute("aria-controls", listId);
    else node.removeAttribute("aria-controls");
    if (activeId) node.setAttribute("aria-activedescendant", activeId);
    else node.removeAttribute("aria-activedescendant");
  }, [suggest, listId, activeId]);
  useLayoutEffect(() => {
    if (active < 0) return;
    list.current
      ?.querySelectorAll('[role="option"]')
      [active]?.scrollIntoView({ block: "nearest" });
  }, [active]);

  // The leads arrived, or changed, while their list is open: drawn again.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only when the leads change.
  useEffect(() => {
    if (suggest?.kind !== "lead" || !leads) return;
    const items = leadItems(leads.leads, suggest.query);
    setSuggest(items.length ? { ...suggest, items, index: 0 } : null);
  }, [leads]);

  const choose = (item: Item) => {
    if (!suggest) return;
    // A conductor or an issue is no command or path: never remembered as one.
    if (!item.lead && !item.issue) remember([item]);
    const end = field.current?.selection()?.start ?? text.length;
    const next = `${text.slice(0, suggest.start)}${item.value} ${text.slice(end)}`;
    caret.current = suggest.start + item.value.length + 1;
    setText(next);
    setSuggest(null);
    asked.current++;
  };

  /** Where the caret was when the field last had it. */
  const lastCaret = useRef<number | null>(null);
  /**
   * The attachments `added` placed in the text as chips, where the caret is
   * or was last, a space either side.
   */
  const placeInline = (added: readonly string[]) => {
    const current = latest.current;
    const at = Math.min(
      field.current?.selection()?.start ?? lastCaret.current ?? current.length,
      current.length,
    );
    const before = current.slice(0, at);
    const after = current.slice(at);
    const lead = before && !/\s$/.test(before) ? " " : "";
    const marks = added.map(markOf).join(" ");
    const next = `${before}${lead}${marks}${after.startsWith(" ") ? "" : " "}${after}`;
    caret.current = before.length + lead.length + marks.length + 1;
    setText(next);
  };

  // The text and the attachments kept in step: a chip deleted from the text
  // takes its attachment with it, and an attachment removed by its × (or
  // lost with a reload, its mark kept in the draft) takes its chip.
  // biome-ignore lint/correctness/useExhaustiveDependencies: run when either side changes.
  useEffect(() => {
    if (dictating) return;
    const placed = new Set([...text.matchAll(MARKS)].map((match) => match[1]));
    if (attachments.some((file) => file.inline && !placed.has(file.key)))
      setAttachments((previous) =>
        previous.filter((file) => !file.inline || placed.has(file.key)),
      );
    const held = new Set(attachments.map((file) => file.key));
    if ([...placed].some((key) => !held.has(key)))
      setText((current) => replaceMarks(current, (key) => held.has(key)));
  }, [text, attachments]);

  const addFiles = async (
    files: File[],
    pasted: boolean,
    folders: ReadonlySet<File> = new Set(),
  ) => {
    const surface = window.desktop?.conversation;
    if (!surface) return;
    const added: Pending[] = [];
    const seen: Record<string, string> = {};
    for (const file of files) {
      const image = file.type.startsWith("image/");
      let path = "";
      try {
        path = surface.pathForFile(file);
      } catch {
        path = "";
      }
      if (path) {
        const key = `a${++keys}`;
        if (image) seen[key] = URL.createObjectURL(file);
        const folder = folders.has(file);
        added.push({
          key,
          name: file.name,
          image,
          folder,
          ...(folder ? {} : { size: file.size }),
          inline: true,
          out: { kind: "path", path },
        });
        continue;
      }
      // A pasted screenshot has no path: its bytes go, if small enough.
      if (pasted && image) {
        if (file.size > PASTE_MAX) {
          setError(
            `${file.name || "This image"} is larger than ${PASTE_MAX / 1024 / 1024} MB.`,
          );
          continue;
        }
        const data = await readBase64(file);
        const key = `a${++keys}`;
        seen[key] = `data:${file.type};base64,${data}`;
        added.push({
          key,
          name: file.name || "image.png",
          image,
          size: file.size,
          inline: true,
          out: {
            kind: "data",
            name: file.name || "image.png",
            mediaType: file.type,
            data,
          },
        });
        continue;
      }
      setError(`Could not attach ${file.name}.`);
    }
    if (Object.keys(seen).length)
      setPreviews((previous) => ({ ...previous, ...seen }));
    if (!added.length) return;
    // While dictating the words heard go where the caret was: the chips
    // would move them. The attachments show above the field only.
    const placed = dictatingRef.current
      ? added.map((file) => ({ ...file, inline: false }))
      : added;
    setAttachments((previous) => [...previous, ...placed]);
    if (!dictatingRef.current) placeInline(added.map((file) => file.key));
  };

  const empty = !text.trim() && attachments.length === 0;

  /**
   * The team lead `/orchestrate` runs under: the one named with `@`, else the
   * default one, else none.
   *
   * @returns null when an `@` names no lead: the error is said, nothing goes.
   */
  const resolveLead = async (
    named: string | null,
  ): Promise<{ lead: TeamLead | null } | null> => {
    let list = leadsRef.current;
    if (!list) {
      const surface = window.desktop?.leads;
      list = surface
        ? await surface.list(project).catch(() => NO_LEADS)
        : NO_LEADS;
    }
    if (named) {
      const found = list.leads.find((lead) => lead.id === named);
      if (!found) {
        setError(
          `No conductor is called @${named}. Type @ after /orchestrate to pick one.`,
        );
        return null;
      }
      return { lead: found };
    }
    return {
      lead: list.leads.find((lead) => lead.id === list.defaultId) ?? null,
    };
  };

  /**
   * The conductors `text` names with `@` that were offered once and are
   * gone now (FE-228/D13). Only where conductors are offered, and only ids
   * seen as one: any other `@word` is a path or plain words.
   */
  const goneMentions = (value: string): string[] => {
    if (!mentions) return [];
    const live = new Set(mentions.leads.map((lead) => lead.id));
    const named = [...value.matchAll(/(?<=^|\s)@([^\s@]+)/g)].map(
      (match) => match[1] ?? "",
    );
    return [...new Set(named)].filter(
      (id) => !live.has(id) && mentionedBefore.has(`${project}\n${id}`),
    );
  };

  const send = async (delivery: "steer" | "queue" = "steer") => {
    if (empty || isSending()) return;
    // `/clear` alone is the page's, and asks first: the words go, nothing is
    // sent. With attachments it is a message, and goes as written.
    if (onClear && text.trim() === CLEAR.value && attachments.length === 0) {
      setText("");
      setSuggest(null);
      setError(null);
      onClear();
      return;
    }
    if (onWrap && text.trim() === WRAP.value && attachments.length === 0) {
      setText("");
      setSuggest(null);
      setError(null);
      onWrap();
      return;
    }
    if (onMcp && text.trim() === MCP.value && attachments.length === 0) {
      setText("");
      setSuggest(null);
      setError(null);
      onMcp();
      return;
    }
    if (
      onContext &&
      text.trim() === CONTEXT.value &&
      attachments.length === 0
    ) {
      setText("");
      setSuggest(null);
      setError(null);
      onContext();
      return;
    }
    // A model whose harness is turned off (a saved one, FE-202) runs nowhere:
    // say so and keep the words.
    const runsOn = handingTo ?? agent ?? agentOfModel(settings.model);
    if (!enabledHarnesses[runsOn]) {
      setOffAgent(runsOn);
      return;
    }
    // A send that goes through clears the ear; one refused again redraws it.
    setOffAgent(null);
    // What is sent names each attachment where its chip is; the draft kept
    // to restore on a failure keeps the chips.
    const plain = withIssues(withoutMarks(text, attachments), issues);
    // A handoff's message goes as typed: `/orchestrate` plans here, on this
    // chat's CLI, never in the session the handoff starts.
    const handing = handingTo !== null;
    // NOTE: Main refuses a handoff while the thread's newest session runs a
    // turn (`switchAgent`): said where the message is, which stays typed.
    if (handing && working && agent) {
      setError(
        `${AGENT_LABELS[agent]} is still working. Stop it or wait for its turn to end, then send to hand off to ${AGENT_LABELS[handingTo]}.`,
      );
      return;
    }
    // FE-228/D13: a conductor named with `@` that is gone since is said,
    // and the words stay to fix.
    const gone = goneMentions(text);
    if (gone.length) {
      const names = gone.map((id) => `@${id}`);
      setError(
        names.length === 1
          ? `${names[0]} is no longer a conductor. Remove it, or type @ to pick another.`
          : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]} are no longer conductors. Remove them, or type @ to pick others.`,
      );
      return;
    }
    const raw = onOrchestrate && !handing ? orchestrateRequest(plain) : null;
    const split = raw === null ? null : splitLead(raw);
    if (split && !split.request) {
      setError(
        split.lead
          ? `Write what to orchestrate after /orchestrate @${split.lead}.`
          : "Write what to orchestrate after /orchestrate.",
      );
      return;
    }
    // Marked as sending before the first await: an Enter repeated while the
    // team leads are read finds it so, and does not plan twice (FE-91/U14).
    setSending(true);
    setError(null);
    let teamLead: TeamLead | null = null;
    if (split) {
      const resolved = await resolveLead(split.lead).catch(() => null);
      if (!resolved) {
        setSending(false);
        return;
      }
      teamLead = resolved.lead;
    }
    const request = split?.request ?? null;
    const sent = text;
    // The reply goes with a plain message, ahead of it as a quote; an
    // `/orchestrate` plans what was typed, and the reply waits for the next.
    const quoted = request === null ? quoteBlock(quotes) : "";
    // In the order their chips are in the text, then the rest: the chat
    // matches the n-th image named in the text to the n-th image sent.
    const files = inTextOrder(text, attachments);
    rememberSent(
      files.map((file) => ({
        name: file.name,
        size: file.size,
        preview: previews[file.key],
      })),
    );
    setText("");
    setAttachments([]);
    setSuggest(null);
    let ok = false;
    try {
      const outgoing = files.map((file) => file.out);
      const names = files.map((file) => ({
        name: file.name,
        image: file.image,
        ...(file.size === undefined ? {} : { size: file.size }),
      }));
      ok =
        handing && onHandoff
          ? await onHandoff({
              text: `${quoted}${plain.trim()}`,
              attachments: outgoing,
              names,
            })
          : request !== null && onOrchestrate
            ? await onOrchestrate(request, outgoing, names, teamLead)
            : delivery === "queue" && onQueue
              ? await onQueue(`${quoted}${plain.trim()}`, outgoing, names)
              : await onSend(`${quoted}${plain.trim()}`, outgoing, names);
    } catch {
      setError("Could not send. Your message has been restored.");
    }
    setSending(false);
    if (ok && quoted) setQuotes([]);
    if (!ok) {
      // Nothing was sent: the words come back, not lost.
      setError("Could not send. Your message has been restored.");
      setText((current) => (current ? `${sent}\n\n${current}` : sent));
      setAttachments((current) => [...files, ...current]);
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    // While dictating the field is read-only: Esc is ✕ and Enter is ✓. Enter
    // never sends a message nobody has read yet.
    if (dictating) {
      if (event.key === "Escape") {
        event.preventDefault();
        dictation.cancel();
      } else if (event.key === "Enter" && !event.nativeEvent.isComposing) {
        event.preventDefault();
        if (dictation.status === "listening") dictation.finish();
      }
      return;
    }
    // ⌘U, a terminal's ^U: what is before the caret on its line goes — at a
    // line's start, the line break, so pressing again keeps going.
    if (
      event.key.toLowerCase() === "u" &&
      (event.metaKey || event.ctrlKey) &&
      !event.altKey &&
      !event.shiftKey &&
      !event.nativeEvent.isComposing
    ) {
      event.preventDefault();
      const picked = field.current?.selection();
      if (!picked) return;
      const { start, end } = picked;
      if (start === end) {
        if (start === 0) return;
        const line = text.lastIndexOf("\n", start - 1) + 1;
        field.current?.select(line < start ? line : start - 1, start);
      }
      // NOTE: execCommand, not setText: the cut lands on the field's undo
      // stack, so ⌘Z brings it back, and it fires the input onChange reads.
      document.execCommand("delete");
      return;
    }
    if (suggest) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const step = event.key === "ArrowDown" ? 1 : -1;
        setSuggest({
          ...suggest,
          index:
            (suggest.index + step + suggest.items.length) %
            suggest.items.length,
        });
        return;
      }
      if (
        (event.key === "Enter" || event.key === "Tab") &&
        !event.shiftKey &&
        !event.nativeEvent.isComposing
      ) {
        const item = suggest.items[suggest.index];
        if (item) {
          event.preventDefault();
          choose(item);
          return;
        }
      }
      if (event.key === "Escape") {
        event.preventDefault();
        setSuggest(null);
        return;
      }
    }
    // ↑ in an empty composer: the last queued message comes back to be
    // edited, as a terminal's history would.
    if (
      event.key === "ArrowUp" &&
      empty &&
      queued > 0 &&
      onEditLastQueued &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey &&
      !event.shiftKey &&
      !event.nativeEvent.isComposing
    ) {
      event.preventDefault();
      onEditLastQueued();
      return;
    }
    if (
      event.key === "Enter" &&
      !event.shiftKey &&
      !event.altKey &&
      !event.nativeEvent.isComposing
    ) {
      const mod = event.metaKey || event.ctrlKey;
      event.preventDefault();
      // A held Enter sends once, not once per repeat.
      if (!event.repeat) void send(mod && working ? "queue" : "steer");
    }
  };

  useEffect(() => {
    if (!error) return;
    const timer = setTimeout(() => setError(null), 6000);
    return () => clearTimeout(timer);
  }, [error, setError]);

  const stopping = working && empty;
  /** Which control has the field's right-hand place. */
  const slot = dictating
    ? "dictating"
    : stopping
      ? "stop"
      : !empty
        ? "send"
        : "mic";
  const reduceMotion = useReducedMotion() ?? false;
  // The menu goes with the row it hangs from: closed, not reopened later.
  // NOTE: closed in this render, so it is never drawn over a hidden row.
  if (modelMenu && (suspended || dictating)) setModelMenu(false);

  /** One row of the `/`, `@` or `#` list. */
  const row = (item: Item, index: number) => {
    if (!suggest) return null;
    return item.issue ? (
      <button
        key={item.value}
        type="button"
        id={optionId(index)}
        role="option"
        aria-selected={index === suggest.index}
        onPointerDown={(event) => event.preventDefault()}
        onClick={() => choose(item)}
        onPointerEnter={() => setSuggest({ ...suggest, index })}
        className="aria-selected:bg-foreground/[0.08] flex w-full min-w-0 items-center gap-2 rounded-lg px-2.5 py-1.5 text-left"
      >
        <IssueIcon className="text-muted-foreground size-3.5 shrink-0" />
        <span className="text-muted-foreground shrink-0 font-mono text-[length:calc(12px*var(--lw-font-scale,1))]">
          <Matched label={item.issue.taskId} query={suggest.query} />
        </span>
        <span className="min-w-0 truncate text-[length:calc(13px*var(--lw-font-scale,1))]">
          <Matched label={item.issue.title} query={suggest.query} />
        </span>
        <span className="text-muted-foreground ml-auto flex shrink-0 items-center gap-2 ps-2 text-[length:calc(11px*var(--lw-font-scale,1))]">
          {item.issue.priority && (
            <span className="capitalize">{item.issue.priority}</span>
          )}
          <span>{item.issue.lane}</span>
        </span>
      </button>
    ) : item.mention && item.lead ? (
      <button
        key={item.value}
        type="button"
        id={optionId(index)}
        role="option"
        aria-selected={index === suggest.index}
        aria-label={`${item.lead.name}, @${item.lead.id}, ${DOT_LABELS[mentions?.dots[item.lead.id] ?? "unopened"].toLowerCase()}`}
        onPointerDown={(event) => event.preventDefault()}
        onClick={() => choose(item)}
        onPointerEnter={() => setSuggest({ ...suggest, index })}
        className="aria-selected:bg-foreground/[0.08] flex w-full min-w-0 items-center gap-2 rounded-lg px-2.5 py-1.5 text-left"
      >
        <ConductorMark
          lead={item.lead}
          className="text-muted-foreground size-3.5 shrink-0"
          strokeWidth={1.8}
        />
        <span className="min-w-0 truncate text-[length:calc(13px*var(--lw-font-scale,1))]">
          <Matched
            label={item.lead.name}
            query={suggest.query}
            hits={item.mention.name}
          />
        </span>
        <span className="text-muted-foreground shrink-0 font-mono text-[length:calc(11px*var(--lw-font-scale,1))]">
          @
          <Matched
            label={item.lead.id}
            query={suggest.query}
            hits={item.mention.id}
          />
        </span>
        <MentionStatus dot={mentions?.dots[item.lead.id] ?? "unopened"} />
      </button>
    ) : item.lead ? (
      <button
        key={item.value}
        type="button"
        id={optionId(index)}
        role="option"
        aria-selected={index === suggest.index}
        onPointerDown={(event) => event.preventDefault()}
        onClick={() => choose(item)}
        onPointerEnter={() => setSuggest({ ...suggest, index })}
        className="aria-selected:bg-foreground/[0.08] flex w-full min-w-0 items-center gap-2 rounded-lg px-2.5 py-1.5 text-left"
      >
        <ConductorMark
          lead={item.lead}
          className="text-muted-foreground size-3.5 shrink-0"
          strokeWidth={1.8}
        />
        <span className="min-w-0 truncate text-[length:calc(13px*var(--lw-font-scale,1))]">
          {item.lead.name}
        </span>
        <span className="text-muted-foreground shrink-0 font-mono text-[length:calc(11px*var(--lw-font-scale,1))]">
          {item.value}
        </span>
        <span className="text-muted-foreground ml-auto shrink-0 text-[length:calc(11px*var(--lw-font-scale,1))]">
          {leads?.defaultId === item.lead.id
            ? `Default, ${LEAD_SOURCE_LABELS[item.lead.source].toLowerCase()}`
            : LEAD_SOURCE_LABELS[item.lead.source]}
        </span>
      </button>
    ) : item.kind ? (
      <button
        key={item.value}
        type="button"
        id={optionId(index)}
        role="option"
        aria-selected={index === suggest.index}
        title={item.value}
        onPointerDown={(event) => event.preventDefault()}
        onClick={() => choose(item)}
        onPointerEnter={() => setSuggest({ ...suggest, index })}
        className="aria-selected:bg-foreground/[0.08] flex w-full min-w-0 items-center gap-2 rounded-lg px-2.5 py-1 text-left"
      >
        <SuggestionIcon item={item} tinted />
        <span className="shrink-0 text-[length:calc(13px*var(--lw-font-scale,1))]">
          <Matched label={item.label ?? item.value} query={suggest.query} />
        </span>
        {item.detail && (
          <span className="text-muted-foreground min-w-0 truncate text-[length:calc(13px*var(--lw-font-scale,1))]">
            {item.detail}
          </span>
        )}
        {item.source && (
          <span className="text-muted-foreground ml-auto shrink-0 ps-2 text-[length:calc(11px*var(--lw-font-scale,1))]">
            {SOURCE_LABELS[item.source]}
          </span>
        )}
      </button>
    ) : (
      <button
        key={item.value}
        type="button"
        id={optionId(index)}
        role="option"
        aria-selected={index === suggest.index}
        onPointerDown={(event) => event.preventDefault()}
        onClick={() => choose(item)}
        onPointerEnter={() => setSuggest({ ...suggest, index })}
        className="aria-selected:bg-foreground/[0.08] flex w-full min-w-0 items-baseline gap-2 rounded-lg px-2.5 py-1.5 text-left"
      >
        <span className="shrink-0 font-mono text-[length:calc(12px*var(--lw-font-scale,1))]">
          {item.value}
        </span>
        {item.detail && (
          <span className="text-muted-foreground min-w-0 truncate text-xs">
            {item.detail}
          </span>
        )}
      </button>
    );
  };

  if (agent && !enabledHarnesses[agent])
    return <HarnessOffNote agent={agent} />;

  // The red ear shows while the refusal holds: it goes when that harness is
  // turned on, when the model picked runs elsewhere, or when a send passes.
  const ear =
    offAgent &&
    offAgent === (handingTo ?? agent ?? agentOfModel(settings.model)) &&
    !enabledHarnesses[offAgent]
      ? offAgent
      : null;

  const microphoneEar = microphoneDenied && !microphoneEarAbove;
  const hasEar = ear !== null || microphoneEar;

  return (
    <>
      {ear && <HarnessOffEar agent={ear} joined={earAbove} />}
      {microphoneEar && <MicrophoneEar joined={earAbove || ear !== null} />}
      {sendsOn && (
        <LimitTab
          agent={sendsOn}
          limit={usage.limit}
          reset={usage.reset}
          autoContinue={usage.autoContinue}
          canResume={usage.canResume}
          canSnooze={usage.canSnooze}
          onAutoContinue={(on) => void usage.setAutoContinue(on)}
          onSnooze={() => {
            void usage.snooze().then((snoozed) => {
              if (snoozed) field.current?.focus();
            });
          }}
          stacked={quotes.length > 0 || hasEar}
          className={hasEar ? "rounded-t-none" : undefined}
          // NOTE: Hand off is the Model menu: another harness's model picked
          // there sends the next message in place.
          onHandOff={canHandoff ? () => setModelMenu(true) : undefined}
        />
      )}
      <QuotesTab
        // Under the limit tab: one stack, rounded on top only.
        className={
          ear || (sendsOn && usage.limit) ? "rounded-t-none" : undefined
        }
        quotes={quotes}
        onRemove={(key) => {
          setQuotes((previous) =>
            previous.filter((entry) => entry.key !== key),
          );
          field.current?.focus();
        }}
      />
      {/* biome-ignore lint/a11y/noStaticElementInteractions: a drop target for files; the + menu's Upload file is the keyboard's way to attach. */}
      <div
        ref={root}
        data-composer=""
        data-composer-empty={empty ? "true" : "false"}
        onDragOver={(event) => {
          if (!event.dataTransfer.types.includes("Files")) return;
          event.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(event) => {
          if (!event.dataTransfer.files.length) return;
          event.preventDefault();
          setDragging(false);
          // Only the drop's entries tell a folder from a file: a File does not.
          const files: File[] = [];
          const folders = new Set<File>();
          for (const item of event.dataTransfer.items) {
            const file = item.kind === "file" ? item.getAsFile() : null;
            if (!file) continue;
            files.push(file);
            if (item.webkitGetAsEntry()?.isDirectory) folders.add(file);
          }
          void addFiles(files, false, folders);
        }}
        className="flex min-w-0 flex-col gap-1.5"
      >
        {/* The field: attach, what is typed, send and voice, in one line
            while it is short. Where it runs, the model, the access and the
            context sit under it, out of the way of the words. */}
        <div
          className={cn(
            "bg-card border-border relative flex flex-col gap-1 rounded-2xl border px-2 py-1.5 shadow-[0_1px_2px_rgb(0_0_0/0.03),0_4px_12px_-4px_rgb(0_0_0/0.06)] transition-[color,background-color,border-color,box-shadow] focus-within:shadow-[0_1px_2px_rgb(0_0_0/0.04),0_6px_16px_-6px_rgb(0_0_0/0.09)]",
            dragging && "border-ring",
          )}
        >
          {suggest && (
            <div
              ref={list}
              id={listId}
              role="listbox"
              aria-label={
                suggest.kind === "command"
                  ? "Commands"
                  : suggest.kind === "lead"
                    ? "Conductors"
                    : suggest.kind === "issue"
                      ? "Issues"
                      : suggest.items.some((item) => item.mention)
                        ? "Conductors and files"
                        : "Files"
              }
              className="bg-popover text-popover-foreground ring-foreground/10 absolute right-0 bottom-full left-0 z-20 mb-1.5 max-h-56 overflow-y-auto rounded-xl p-1 shadow-lg ring-1"
            >
              {suggest.kind === "lead" && !leads && (
                <ListSkeleton label="Reading the conductors" rows={2} />
              )}
              {suggest.items.some((item) => item.mention) ? (
                // FE-228: the conductors, then the files, each under its
                // heading; ↑↓ runs through both as one list.
                <>
                  {/* biome-ignore lint/a11y/useSemanticElements: a listbox's groups are role="group"; a fieldset is a form's. */}
                  <div role="group" aria-labelledby={`${listId}-conductors`}>
                    <div
                      id={`${listId}-conductors`}
                      className="text-muted-foreground px-2.5 pt-1 pb-0.5 text-[length:calc(11px*var(--lw-font-scale,1))] font-medium"
                    >
                      Conductors
                    </div>
                    {suggest.items.map((item, index) =>
                      item.mention ? row(item, index) : null,
                    )}
                  </div>
                  {suggest.items.some((item) => !item.mention) && (
                    // biome-ignore lint/a11y/useSemanticElements: a listbox's groups are role="group"; a fieldset is a form's.
                    <div role="group" aria-labelledby={`${listId}-files`}>
                      <div
                        id={`${listId}-files`}
                        className="text-muted-foreground px-2.5 pt-2 pb-0.5 text-[length:calc(11px*var(--lw-font-scale,1))] font-medium"
                      >
                        Files
                      </div>
                      {suggest.items.map((item, index) =>
                        item.mention ? null : row(item, index),
                      )}
                    </div>
                  )}
                </>
              ) : (
                suggest.items.map(row)
              )}
            </div>
          )}

          <div className="text-muted-foreground flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1.5 px-1.5 pt-1 text-[length:calc(13px*var(--lw-font-scale,1))] empty:hidden">
            {attachments.length > 0 && (
              <div className="flex min-w-0 flex-wrap items-end gap-2 pt-1.5 pr-1.5">
                {attachments.map((file) => (
                  <AttachmentTile
                    key={file.key}
                    file={file}
                    preview={previews[file.key]}
                    onRemove={() =>
                      setAttachments((previous) =>
                        previous.filter((entry) => entry.key !== file.key),
                      )
                    }
                  />
                ))}
              </div>
            )}
          </div>

          <div
            className={cn(
              "grid min-w-0 grid-cols-[auto_minmax(0,1fr)_auto] items-end gap-x-1",
              stacked
                ? "[grid-template-areas:'field_field_field'_'plus_gap_actions']"
                : "[grid-template-areas:'plus_field_actions']",
            )}
          >
            <input
              ref={picker}
              type="file"
              multiple
              hidden
              onChange={(event) => {
                const files = [...(event.target.files ?? [])];
                event.target.value = "";
                void addFiles(files, false);
              }}
            />
            {!suspended && (
              <span className="flex h-9 shrink-0 items-center [grid-area:plus]">
                <AttachMenu
                  onUpload={() => picker.current?.click()}
                  onSlash={() => {
                    // Typed as if by hand, at the caret: the field's own
                    // input handling opens the command list.
                    window.setTimeout(() => {
                      field.current?.focus();
                      document.execCommand("insertText", false, "/");
                    });
                  }}
                />
              </span>
            )}
            <ChipEditor
              ref={field}
              value={shown}
              chipFor={chipFor}
              chipsVersion={chipsVersion}
              readOnly={dictating}
              label={`Message ${AGENT_LABELS[handingTo ?? agent ?? agentOfModel(settings.model)]}`}
              placeholder={
                dictation.status === "preparing"
                  ? "Downloading the speech model…"
                  : dictating
                    ? "Listening…"
                    : "Ask, build, / for commands, @ for references…"
              }
              onChange={(next, at) => {
                lastCaret.current = at;
                setText(next);
                lookup(next, at);
              }}
              onKeyDown={onKeyDown}
              onBlur={() => {
                lastCaret.current =
                  field.current?.selection()?.start ?? lastCaret.current;
                setSuggest(null);
              }}
              onPaste={(event) => {
                const files = [...event.clipboardData.files];
                if (!files.length) return;
                event.preventDefault();
                void addFiles(files, true);
              }}
              className={cn(
                "font-content max-h-60 min-h-9 min-w-0 overflow-y-auto py-1.5 text-[length:calc(14px*var(--lw-font-scale,1))] leading-relaxed [grid-area:field]",
                stacked ? "px-1.5 pt-2" : "px-1",
                dictating && "text-muted-foreground italic",
              )}
            />
            <span className="flex h-9 shrink-0 items-center gap-1 [grid-area:actions]">
              {/* Mic, Send and Stop share one place: the one leaving shrinks
                  and fades as the next grows in, quick, so typing the first
                  letter turns the mic into Send without a jump. */}
              <AnimatePresence initial={false} mode="popLayout">
                <motion.span
                  key={slot}
                  className="flex items-center"
                  initial={
                    reduceMotion
                      ? { opacity: 0 }
                      : { opacity: 0, scale: 0.6, filter: "blur(2px)" }
                  }
                  animate={{ opacity: 1, scale: 1, filter: "blur(0px)" }}
                  exit={
                    reduceMotion
                      ? { opacity: 0 }
                      : { opacity: 0, scale: 0.6, filter: "blur(2px)" }
                  }
                  transition={{ duration: 0.16, ease: [0.23, 1, 0.32, 1] }}
                >
                  {dictating ? (
                    <DictationBar
                      status={dictation.status}
                      levels={dictation.levels}
                      onCancel={dictation.cancel}
                      onDone={dictation.finish}
                    />
                  ) : stopping ? (
                    <button
                      type="button"
                      aria-label="Stop"
                      onClick={onStop}
                      className={GLASS_STOP}
                    >
                      <StopGlyph className="size-3.5" />
                    </button>
                  ) : !empty ? (
                    // Something typed: the mic's place sends it (Return).
                    <Tooltip>
                      <TooltipTrigger
                        render={
                          <button
                            type="button"
                            aria-label={
                              handingTo
                                ? `Send in ${AGENT_LABELS[handingTo]}`
                                : working
                                  ? "Steer"
                                  : "Send"
                            }
                            disabled={sending}
                            onClick={() => void send()}
                            className={cn(GLASS, "disabled:opacity-50")}
                          />
                        }
                      >
                        <HugeiconsIcon
                          icon={ArrowUp02Icon}
                          className="size-4"
                          strokeWidth={2}
                        />
                      </TooltipTrigger>
                      <TooltipContent className="gap-3">
                        {handingTo ? (
                          <>
                            {`Send in ${AGENT_LABELS[handingTo]}`}
                            <Kbd>↵</Kbd>
                          </>
                        ) : working ? (
                          <>
                            <span>Steer</span>
                            <Kbd>↵</Kbd>
                            <span className="text-muted-foreground">Queue</span>
                            <Kbd>⌘↩</Kbd>
                          </>
                        ) : (
                          <>
                            Send
                            <Kbd>↵</Kbd>
                          </>
                        )}
                      </TooltipContent>
                    </Tooltip>
                  ) : (
                    dictation.available && (
                      <DictationButton onStart={startDictation} />
                    )
                  )}
                </motion.span>
              </AnimatePresence>
            </span>
          </div>

          {error && (
            <p role="alert" className="text-destructive text-xs">
              {error}
            </p>
          )}
        </div>

        {/* Under the field: where it runs on the left; the model, the
            access and the context ring on the right. A turn at work is told by
            the header's mark, the tab's and Stop; no spinner here. */}
        {!suspended && (
          <div className="text-muted-foreground @container/foot flex min-h-7 min-w-0 items-center gap-1.5 px-1.5 text-[length:calc(13px*var(--lw-font-scale,1))]">
            <BranchSwitcher slug={slug} variant="composer" />
            <span className="ml-auto" />
            {!dictating && (
              <>
                <ModelMenu
                  settings={settings}
                  agent={agent}
                  onChange={onSettings}
                  open={modelMenu}
                  onOpenChange={setModelMenu}
                  switchable={canHandoff}
                  account={handingTo ? null : accountChoice.choice}
                />
                {accountChoice.dialog}
                <PermissionMenu
                  permission={settings.permission}
                  onChange={(permission) => onSettings({ permission })}
                />
              </>
            )}
            {!dictating && corner}
          </div>
        )}
      </div>
    </>
  );
});
