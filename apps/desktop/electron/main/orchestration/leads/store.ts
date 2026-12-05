// Conductors (team leads) in main (FE-88, FE-95): the two sources, merged.
// None ships with the app any more (FE-95): the user makes their own.
//
// - `personal`: the user's own, in `<dir>/personal.json`, one set per
//   project with its default (FE-95): a conductor follows its project, and
//   another project starts without it. A version-1 file (one set for every
//   project) is handed to ONE project, the first one listed after the
//   upgrade, and is gone from then on: never shown in two.
// - `repo`: `.lanework/leads/<id>.md` in the project's folder, frontmatter
//   then the instructions as markdown. Its context files (FE-96) are the
//   `context:` list in the frontmatter.
//
// FE-206: each project's own set holds exactly one Assistant (`assistant:
// true`), provisioned the first time the project's conductors are listed,
// inside the serial write queue, so two loads at once never make two. The
// user may edit it but never create, duplicate or delete one: every write
// here refuses that, whatever the page sent.
//
// FE-220: `connectors` is an allowlist. A lead (or a repo conductor's
// overlay, or a repo file with no overlay) still holding the pre-FE-220
// denylist is migrated once, the first time the project's conductors are
// listed with a readable inventory: inventory minus the denylist, written
// back inside the serial write queue. With no inventory it is left as it was
// and keeps working as a denylist, so a missing inventory never turns every
// connector off and never turns a disabled one on.
//
// A lead with no `connectors` at all had every connector on before FE-220.
// Until a project's set carries `connectorsAllowlist` (the one-time marker),
// such a lead (the Assistant among them) and a repo file with no list and no
// overlay are listed as an empty denylist: every connector on, nothing
// denied. The same migration then moves each to the whole inventory, and the
// marker is set in that write, only once none is left. A lead made here gets
// an explicit `connectors: { enabled: [] }`, so one made before the marker is
// never taken for an old one; a Duplicate keeps its source's list instead,
// a not-yet-moved denylist included, and moves along with it.
//
// A repo lead is `repo:<id>` (FE-89/D3), so a file a project checks in never stands in for
// a lead the user trusts, and it may not carry `jev` (D1). A repo file that
// fails to read or parse is left out and reported with its repo-relative
// path; the others still load.
//
// NOTE: A project is resolved to its folder here, through `folderOf`, never
// from a path the page sent. Repo files are read only when they are plain
// files directly in `.lanework/leads/`: a symlink could point anywhere.
//
// Nothing here imports Electron: `index.ts` hands in the folder, the
// resolver and the broadcast.

import { randomUUID } from "node:crypto";
import {
  chmod,
  lstat,
  mkdir,
  readdir,
  readFile,
  realpath,
  rename,
  stat,
  writeFile,
} from "node:fs/promises";
import { join, relative, sep } from "node:path";
import {
  ASSISTANT_DEFAULT_ID,
  ASSISTANT_DEFAULT_NAME,
} from "../../../../shared/assistant";
import {
  type ContextEntry,
  type ContextPick,
  ControlInputError,
  contextPath,
  freeLeadId,
  isLegacyConnectors,
  LEAD_CONNECTOR_NAME_MAX,
  LEAD_CONNECTORS_MAX,
  LEAD_CONTEXT_FILES_MAX,
  type LeadConnectors,
  type LeadsEvent,
  type LeadsList,
  type LeadsMainHandlers,
  type LegacyLeadConnectors,
  leadId,
  leadRef,
  leadSlug,
  migrateLeadConnectors,
  parseTeamLead,
  REPO_LEAD_PREFIX,
  type TeamLead,
  type TeamLeadInput,
} from "../../../../shared/orchestration";
import { inPool } from "../../in-pool";
import { splitFrontmatter } from "./frontmatter";

/** Where a project keeps its leads, relative to its folder. */
export const REPO_LEADS_DIR = ".lanework/leads";
/** The most repo files read per project; the rest are reported. */
export const REPO_LEADS_MAX = 50;
/** The largest repo file read. */
export const REPO_LEAD_BYTES = 64 * 1024;
/** The most personal leads kept. */
export const PERSONAL_LEADS_MAX = 50;

export interface LeadStoreDeps {
  /** Where `personal.json` lives; created on the first write. */
  dir: string;
  /** The folder main wrote down for a project; null when it has none here. */
  folderOf: (project: string) => Promise<string | null>;
  broadcast: (event: LeadsEvent) => void;
  /**
   * Every non-Lanework connector name the project's agents know, for the
   * FE-220 migration; null when it cannot be read yet (the migration then
   * waits). `instance` is the conductor's Claude account, null for the
   * default. Must never start a process. Absent: nothing migrates.
   */
  connectorNames?: (
    project: string,
    instance: string | null,
  ) => Promise<string[] | null>;
}

/** Every handler but the chooser, which needs Electron (`index.ts`). */
export interface LeadStore extends Omit<LeadsMainHandlers, "pickContext"> {
  /**
   * The lead a run starts under, as `list(project)` would show it.
   *
   * @throws {Error} When no source holds `id`, or its repo file is broken.
   */
  resolve: (project: string, id: string) => Promise<TeamLead>;
  /**
   * Save a new personal conductor under the first free id its name gives
   * (BE-01): unlike `savePersonal`, never one that
   * replaces a conductor already kept. The id is picked inside the write,
   * so two creates at once never take the same one.
   *
   * @throws {ControlInputError} When the lead does not parse.
   * @throws {Error} When the project keeps {@link PERSONAL_LEADS_MAX}.
   */
  createPersonal: (
    project: string,
    input: Omit<TeamLeadInput, "id">,
  ) => Promise<TeamLead>;
  /**
   * Hand project `from`'s own conductors to project `to` (FE-142): a local
   * board synced to the cloud keeps them under the cloud board's id.
   *
   * `to`'s own set wins: a conductor it has under the same id stays, and so
   * does its default when it has one. Past {@link PERSONAL_LEADS_MAX}, the
   * rest stay under `from`.
   *
   * @returns How many conductors moved.
   */
  moveProject: (from: string, to: string) => Promise<number>;
}

/** One project's own conductors, and its default. */
interface Bucket {
  leads: TeamLead[];
  defaultId: string | null;
  /**
   * The connectors a user allows on a repo conductor (FE-166, FE-220), by
   * its `repo:<id>`. The repo file is never written: this is the user's own
   * overlay on it, merged when the leads are listed. A pre-FE-220 overlay
   * may still be a denylist until it is migrated.
   */
  overlays: Record<string, LeadConnectors | LegacyLeadConnectors>;
  /**
   * FE-220's one-time marker: every lead here that had no `connectors` has
   * moved over, so from now on a lead or repo file with none allows none.
   * Until it is set, one with none keeps every connector on.
   */
  connectorsAllowlist: boolean;
}

/**
 * One FE-220 migration: a personal lead's own list, a repo conductor's
 * overlay, or a repo file's list moved into a new overlay.
 */
interface MigrationStep {
  kind: "lead" | "overlay" | "file";
  id: string;
  from: LegacyLeadConnectors;
  to: LeadConnectors;
}

/** The most repo conductors one project may overlay. */
const OVERLAYS_MAX = REPO_LEADS_MAX;

/** Connector names as `connectors.<field>` keeps them: checked, unique. */
function connectorNameList(value: unknown, field: string): string[] {
  if (!Array.isArray(value) || value.length > LEAD_CONNECTORS_MAX)
    throw new ControlInputError(
      `connectors.${field} must list at most ${LEAD_CONNECTORS_MAX} names`,
    );
  return [
    ...new Set(
      value.map((entry, index) => {
        if (
          typeof entry !== "string" ||
          !entry.trim() ||
          entry.length > LEAD_CONNECTOR_NAME_MAX ||
          /[\r\n]/.test(entry)
        )
          throw new ControlInputError(
            `Connector name ${index + 1} must be one line of at most ${LEAD_CONNECTOR_NAME_MAX} characters`,
          );
        return entry;
      }),
    ),
  ];
}

/**
 * One overlay's connectors: the allowlist, or a pre-FE-220 denylist kept for
 * the migration (an empty one allowed everything, so it is no overlay).
 *
 * @throws {ControlInputError} On another field, or a bad value.
 */
function overlayConnectors(
  value: unknown,
): LeadConnectors | LegacyLeadConnectors | null {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new ControlInputError("connectors must be an object");
  const input = value as Record<string, unknown>;
  for (const key of Object.keys(input))
    if (key !== "enabled" && key !== "disabled")
      throw new ControlInputError(`connectors.${key} is not a field`);
  if (input.enabled != null && input.disabled != null)
    throw new ControlInputError(
      "connectors takes enabled or disabled, not both",
    );
  if (input.disabled != null) {
    const disabled = connectorNameList(input.disabled, "disabled");
    return disabled.length ? { disabled } : null;
  }
  return { enabled: connectorNameList(input.enabled ?? [], "enabled") };
}

/**
 * A repo conductor's save from the page (FE-166): only its id and its
 * `connectors`. Any other field is refused, so a save can never carry
 * instructions, permission or Jev points into the user's overlay.
 * `connectors` null: the overlay goes, and the repo file's own list counts.
 *
 * @throws {ControlInputError} On another field, or a bad value.
 */
export function parseRepoOverlay(value: unknown): {
  id: string;
  connectors: LeadConnectors | LegacyLeadConnectors | null;
} {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new ControlInputError("The conductor must be an object");
  const input = value as Record<string, unknown>;
  for (const key of Object.keys(input))
    if (key !== "id" && key !== "connectors")
      throw new ControlInputError(
        `${key} cannot be saved on a project's conductor: only connectors can`,
      );
  const id = leadRef(input.id);
  if (!id.startsWith(REPO_LEAD_PREFIX))
    throw new ControlInputError("Not a project's conductor");
  const connectors =
    input.connectors == null ? null : overlayConnectors(input.connectors);
  return { id, connectors };
}

/** Whether a save from the page names a project's conductor. */
export function isRepoOverlayInput(value: unknown): boolean {
  const id = (value as { id?: unknown } | null)?.id;
  return typeof id === "string" && id.startsWith(REPO_LEAD_PREFIX);
}

interface PersonalFile {
  version: 2;
  /** By project key. */
  projects: Record<string, Bucket>;
  /**
   * Version 1's set, until the first project listed takes it. Ignored once
   * any project has a set of its own.
   */
  legacy: Bucket | null;
}

const emptyBucket = (): Bucket => ({
  leads: [],
  defaultId: null,
  overlays: {},
  connectorsAllowlist: false,
});

/** Every connector on: an old lead with no list, before it moves over. */
const ALL_ON = (): LegacyLeadConnectors => ({ disabled: [] });

/**
 * `lead` as a new one is kept (FE-220): off by default, so a lead with no
 * list, or with an old denylist, allows none. For a conductor made from
 * nothing (the control CLI); a save from the page goes through
 * {@link asSavedLead}.
 */
function asNewLead(lead: TeamLead): TeamLead {
  if (lead.connectors && !isLegacyConnectors(lead.connectors)) return lead;
  return { ...lead, connectors: { enabled: [] } };
}

/**
 * A lead the page saves under a new id (FE-220). With no list it is a new
 * conductor, off by default. With one it is a Duplicate, and it keeps the
 * list its source was listed with, as it is: an allowlist copied exactly,
 * or the source's not-yet-moved denylist (`{ disabled: [] }` for every
 * connector, `{ disabled: [X] }` for an old one). That denylist is an
 * explicit list, so the migration moves the copy with its source and the
 * marker never takes it for an old lead with no list, nor waits on it.
 */
function asSavedLead(lead: TeamLead): TeamLead {
  return lead.connectors ? lead : { ...lead, connectors: { enabled: [] } };
}

/** The stored overlays, each key and name checked; a bad entry is dropped. */
function parseOverlays(value: unknown): Bucket["overlays"] {
  const out: Bucket["overlays"] = {};
  if (!value || typeof value !== "object" || Array.isArray(value)) return out;
  for (const [id, entry] of Object.entries(value)) {
    try {
      if (!leadRef(id).startsWith(REPO_LEAD_PREFIX)) continue;
      const connectors = overlayConnectors(entry);
      if (connectors && Object.keys(out).length < OVERLAYS_MAX)
        out[id] = connectors;
    } catch {
      // One unreadable overlay does not cost the others.
    }
  }
  return out;
}

/**
 * The Assistant a project gains when it has none (FE-206). No process
 * starts: its conversation starts when the user opens it.
 */
export function assistantLead(taken: ReadonlySet<string>): TeamLead {
  return parseTeamLead(
    {
      id: freeLeadId(ASSISTANT_DEFAULT_ID, taken),
      name: ASSISTANT_DEFAULT_NAME,
      icon: "SparklesIcon",
      lead: { agent: "claude", model: "claude-opus-5-5", effort: null },
      instructions: "",
      contextFiles: [],
      workers: [],
      maxWorkers: 3,
      checks: [],
      jev: null,
      permission: null,
      // FE-220: a new Assistant starts with every connector off.
      connectors: { enabled: [] },
      assistant: true,
    },
    "personal",
  );
}

/** The project's Assistant in `bucket`, or undefined. */
const assistantOf = (bucket: Bucket) =>
  bucket.leads.find((lead) => lead.assistant === true);

/** One stored set, every entry checked; an unreadable one is left out. */
function parseBucket(value: unknown): Bucket {
  const raw = (value ?? {}) as {
    leads?: unknown;
    defaultId?: unknown;
    overlays?: unknown;
    connectorsAllowlist?: unknown;
  };
  const leads: TeamLead[] = [];
  for (const entry of Array.isArray(raw.leads) ? raw.leads : []) {
    try {
      const lead = parseTeamLead(entry, "personal");
      if (leads.some((other) => other.id === lead.id)) continue;
      // FE-206: never two Assistants; a second one is a plain conductor.
      if (lead.assistant && leads.some((other) => other.assistant))
        delete lead.assistant;
      leads.push(lead);
    } catch {
      // One unreadable entry does not cost the others.
    }
  }
  let defaultId: string | null = null;
  try {
    defaultId = raw.defaultId == null ? null : leadRef(raw.defaultId);
  } catch {
    defaultId = null;
  }
  return {
    leads,
    defaultId,
    overlays: parseOverlays(raw.overlays),
    connectorsAllowlist: raw.connectorsAllowlist === true,
  };
}

/** `project`'s own set, or none. */
function bucketOf(file: PersonalFile, project: string | null): Bucket {
  if (!project) return emptyBucket();
  return file.projects[project] ?? emptyBucket();
}

const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

/** Read one repo file; throws with a message meant for the person who wrote it. */
async function readRepoLead(path: string, stem: string): Promise<TeamLead> {
  const info = await lstat(path);
  if (!info.isFile())
    throw new Error("Not a plain file (symlinks are not read)");
  if (info.size > REPO_LEAD_BYTES)
    throw new Error(`Larger than ${REPO_LEAD_BYTES / 1024} KB`);
  try {
    leadId(stem);
  } catch {
    throw new Error(
      "The file name must be the lead's id: 1-48 lowercase letters, digits or -, then .md",
    );
  }
  const { frontmatter, body } = splitFrontmatter(await readFile(path, "utf8"));
  if ("instructions" in frontmatter)
    throw new Error(
      "instructions go in the markdown below the frontmatter, not in it",
    );
  if ("source" in frontmatter)
    throw new Error("source is not a frontmatter key");
  if ("contextFiles" in frontmatter)
    throw new Error("context files go in a context: list, not contextFiles");
  const { context, ...rest } = frontmatter;
  if (
    frontmatter.id != null &&
    frontmatter.id !== stem &&
    frontmatter.id !== `${REPO_LEAD_PREFIX}${stem}`
  )
    throw new Error(
      `id "${String(frontmatter.id)}" does not match the file name "${stem}.md"`,
    );
  return parseTeamLead(
    {
      ...rest,
      id: stem,
      contextFiles: context ?? [],
      checks: frontmatter.checks ?? [],
      jev: frontmatter.jev ?? null,
      permission: frontmatter.permission ?? null,
      instructions: body,
    },
    "repo",
  );
}

/** Whether `path` is `root` or under it; both already real paths. */
function inside(root: string, path: string): boolean {
  return (
    path === root || path.startsWith(root.endsWith(sep) ? root : root + sep)
  );
}

/**
 * Each path as it stands under `folder` now. A path that resolves outside
 * it (a symlink out of the project) reads as missing: never followed.
 */
export async function inspectContextIn(
  folder: string | null,
  paths: readonly string[],
): Promise<ContextEntry[]> {
  const root = folder ? await realpath(folder).catch(() => null) : null;
  return Promise.all(
    paths.slice(0, LEAD_CONTEXT_FILES_MAX).map(async (path) => {
      const missing: ContextEntry = { path, kind: "missing" };
      if (!root) return missing;
      try {
        const real = await realpath(join(root, contextPath(path)));
        if (!inside(root, real) || real === root) return missing;
        const info = await stat(real);
        if (info.isDirectory()) return { path, kind: "folder" as const };
        return info.isFile() ? { path, kind: "file" as const } : missing;
      } catch {
        return missing;
      }
    }),
  );
}

/**
 * Absolute paths the user chose, as context files of `folder`: relative,
 * `/`-separated, the project's own folder and anything outside it left out.
 */
export async function contextPickIn(
  folder: string,
  chosen: readonly string[],
): Promise<ContextPick> {
  const root = await realpath(folder);
  const paths: string[] = [];
  let outside = 0;
  const reals = await inPool(chosen, 8, (path) =>
    realpath(path).catch(() => null),
  );
  for (const real of reals) {
    if (!real || !inside(root, real) || real === root) {
      outside++;
      continue;
    }
    paths.push(contextPath(relative(root, real).split(sep).join("/")));
  }
  return { paths: [...new Set(paths)], outside };
}

export function createLeadStore(deps: LeadStoreDeps): LeadStore {
  const personalPath = join(deps.dir, "personal.json");
  /** Ids each project's repo held when last listed, for `setDefault`. */
  const repoIds = new Map<string, Set<string>>();
  let writes: Promise<unknown> = Promise.resolve();

  /** Run `job` after every earlier write, so two saves never interleave. */
  function serial<T>(job: () => Promise<T>): Promise<T> {
    const next = writes.then(job, job);
    writes = next.catch(() => {});
    return next;
  }

  async function readPersonal(): Promise<PersonalFile> {
    const raw = await readFile(personalPath, "utf8").catch(() => null);
    const empty: PersonalFile = { version: 2, projects: {}, legacy: null };
    if (raw === null) return empty;
    try {
      const parsed = JSON.parse(raw) as {
        version?: unknown;
        projects?: unknown;
        /** `projects` as a file written before FE-107 names it. */
        workspaces?: unknown;
        legacy?: unknown;
      };
      if (parsed.version !== 2) {
        // Version 1: one set for every project, kept as the legacy one.
        const legacy = parseBucket(parsed);
        return {
          version: 2,
          projects: {},
          legacy: legacy.leads.length ? legacy : null,
        };
      }
      const projects: Record<string, Bucket> = {};
      // NOTE: Read under either name, written back as `projects`: personal
      // leads must not vanish over the rename.
      const stored = parsed.projects ?? parsed.workspaces;
      if (stored && typeof stored === "object")
        for (const [key, value] of Object.entries(stored))
          projects[key] = parseBucket(value);
      return {
        version: 2,
        projects,
        legacy: parsed.legacy ? parseBucket(parsed.legacy) : null,
      };
    } catch {
      return empty;
    }
  }

  async function writePersonal(file: PersonalFile): Promise<void> {
    await mkdir(deps.dir, { recursive: true, mode: 0o700 });
    const temp = `${personalPath}.${randomUUID()}.tmp`;
    await writeFile(temp, `${JSON.stringify(file, null, 2)}\n`, {
      mode: 0o600,
    });
    await chmod(temp, 0o600).catch(() => {});
    await rename(temp, personalPath);
  }

  async function readRepo(
    project: string | null,
  ): Promise<{ leads: TeamLead[]; errors: LeadsList["errors"] }> {
    if (!project) return { leads: [], errors: [] };
    const folder = await deps.folderOf(project).catch(() => null);
    if (!folder) {
      repoIds.delete(project);
      return { leads: [], errors: [] };
    }
    const dir = join(folder, REPO_LEADS_DIR);
    const names = (await readdir(dir).catch(() => [] as string[]))
      .filter((name) => name.endsWith(".md"))
      .sort();
    const leads: TeamLead[] = [];
    const errors: LeadsList["errors"] = [];
    for (const [index, name] of names.entries()) {
      const file = `${REPO_LEADS_DIR}/${name}`;
      if (index >= REPO_LEADS_MAX) {
        errors.push({
          file,
          error: `Not read: a project may keep at most ${REPO_LEADS_MAX} leads`,
        });
        continue;
      }
      try {
        leads.push(await readRepoLead(join(dir, name), name.slice(0, -3)));
      } catch (error) {
        errors.push({ file, error: messageOf(error) });
      }
    }
    repoIds.set(project, new Set(leads.map((lead) => lead.id)));
    return { leads, errors };
  }

  async function list(
    project: string | null,
    provisioned = false,
    migrated = false,
  ): Promise<LeadsList> {
    const [file, repo] = await Promise.all([readPersonal(), readRepo(project)]);
    // Version 1's set goes to the first project listed, and to no other.
    if (project && file.legacy) {
      if (!Object.keys(file.projects).length)
        await serial(() => adoptLegacy(project));
      else await serial(dropLegacy);
      return list(project, provisioned, migrated);
    }
    const personal = bucketOf(file, project);
    // FE-206: the project's Assistant, made once. Checked again inside the
    // write, so a second load that saw none before the first wrote adds
    // nothing. `provisioned` stops a failed write from looping.
    if (project && !provisioned && !assistantOf(personal)) {
      await serial(() => provisionAssistant(project));
      return list(project, true, migrated);
    }
    // FE-220: a pre-FE-220 denylist becomes an allowlist once, when the
    // inventory can be read. `migrated` stops a failed write from looping;
    // what could not be migrated keeps working as a denylist meanwhile.
    // FE-220: before the marker, a lead with no list keeps every connector.
    const view = connectorView(personal, repo.leads);
    if (project && !migrated) {
      const { steps, mark } = await migrationSteps(
        project,
        personal,
        view.personal,
        view.repo,
      );
      if (steps.length || mark) {
        await serial(() => migrateConnectors(project, steps, mark)).catch(
          (error: unknown) =>
            console.error(
              "Could not migrate the conductors' connectors",
              error,
            ),
        );
        return list(project, provisioned, true);
      }
    }
    // A Map keeps the first place an id took, and the last value set there.
    const merged = new Map<string, TeamLead>();
    for (const lead of view.personal) merged.set(lead.id, lead);
    for (const lead of view.repo) {
      // FE-166: the user's own overlay on a project's conductor: only its
      // connectors, and it wins over what the file says.
      const overlay = personal.overlays[lead.id];
      merged.set(lead.id, overlay ? { ...lead, connectors: overlay } : lead);
    }
    const defaultId =
      personal.defaultId && merged.has(personal.defaultId)
        ? personal.defaultId
        : null;
    return {
      leads: [...merged.values()].map((lead) => structuredClone(lead)),
      defaultId,
      errors: repo.errors,
    };
  }

  const changed = (project: string) => deps.broadcast({ project });

  /**
   * The leads as their connectors read now (FE-220): before the marker, a
   * personal lead with no list, and a repo file with no list and no overlay,
   * read as {@link ALL_ON}. After it, as they are.
   */
  function connectorView(
    personal: Bucket,
    repoLeads: readonly TeamLead[],
  ): { personal: TeamLead[]; repo: TeamLead[] } {
    if (personal.connectorsAllowlist)
      return { personal: personal.leads, repo: [...repoLeads] };
    return {
      personal: personal.leads.map((lead) =>
        lead.connectors ? lead : { ...lead, connectors: ALL_ON() },
      ),
      repo: repoLeads.map((lead) =>
        lead.connectors || personal.overlays[lead.id]
          ? lead
          : { ...lead, connectors: ALL_ON() },
      ),
    };
  }

  /**
   * The FE-220 migrations `project` is waiting for: each personal lead, repo
   * overlay, and repo file without an overlay that still holds a denylist,
   * with the allowlist it becomes (before the marker, one with no list reads
   * as the empty denylist and so moves to the whole inventory). One whose
   * inventory cannot be read yet is left out, and so stays a denylist until
   * a later list. `mark`: the write may set the one-time marker, as the
   * inventory is readable and non-empty and nothing was left out.
   */
  async function migrationSteps(
    project: string,
    bucket: Bucket,
    personalLeads: readonly TeamLead[],
    repoLeads: readonly TeamLead[],
  ): Promise<{ steps: MigrationStep[]; mark: boolean }> {
    const pending: {
      kind: MigrationStep["kind"];
      id: string;
      from: LegacyLeadConnectors;
      instance: string | null;
    }[] = [];
    for (const lead of personalLeads)
      if (isLegacyConnectors(lead.connectors))
        pending.push({
          kind: "lead",
          id: lead.id,
          from: lead.connectors,
          instance: lead.instance ?? null,
        });
    for (const lead of repoLeads) {
      const overlay = bucket.overlays[lead.id];
      const from = overlay ?? lead.connectors;
      if (isLegacyConnectors(from))
        pending.push({
          kind: overlay ? "overlay" : "file",
          id: lead.id,
          from,
          instance: null,
        });
    }
    const unmarked = !bucket.connectorsAllowlist;
    if ((!pending.length && !unmarked) || !deps.connectorNames)
      return { steps: [], mark: false };
    const names = new Map<string | null, Promise<string[] | null>>();
    const namesFor = (instance: string | null) => {
      let found = names.get(instance);
      if (!found) {
        found = (
          deps.connectorNames?.(project, instance) ?? Promise.resolve(null)
        ).catch(() => null);
        names.set(instance, found);
      }
      return found;
    };
    const steps: MigrationStep[] = [];
    let skipped = false;
    for (const entry of pending) {
      const inventory = await namesFor(entry.instance);
      // NOTE: An empty inventory is read as unknown, not as "nothing to
      // keep": a lead that turned some off had connectors, and moving it
      // over now would switch every one it had on off.
      if (!inventory?.length) {
        skipped = true;
        continue;
      }
      steps.push({
        kind: entry.kind,
        id: entry.id,
        from: entry.from,
        to: migrateLeadConnectors(entry.from, inventory),
      });
    }
    // The marker waits for a readable, non-empty inventory and for every
    // lead it would have moved: none may be left reading as all-off.
    const mark =
      unmarked && !skipped && Boolean((await namesFor(null))?.length);
    return { steps, mark };
  }

  /**
   * Write `steps` back, each only if what it was planned from is still
   * there: a save in between wins, and a second run finds nothing to do.
   */
  async function migrateConnectors(
    project: string,
    steps: readonly MigrationStep[],
    mark: boolean,
  ): Promise<void> {
    const file = await readPersonal();
    const bucket = file.projects[project];
    if (!bucket) return;
    // Before the marker, no list at all is the empty denylist it reads as.
    const same = (
      value: LeadConnectors | LegacyLeadConnectors | undefined,
      from: LegacyLeadConnectors,
    ) =>
      value === undefined
        ? !bucket.connectorsAllowlist && !from.disabled.length
        : isLegacyConnectors(value) &&
          value.disabled.join("\u0000") === from.disabled.join("\u0000");
    let changes = 0;
    let left = false;
    for (const step of steps) {
      if (step.kind === "lead") {
        const lead = bucket.leads.find((entry) => entry.id === step.id);
        if (!lead || !same(lead.connectors, step.from)) continue;
        lead.connectors = step.to;
      } else if (step.kind === "overlay") {
        if (!same(bucket.overlays[step.id], step.from)) continue;
        bucket.overlays[step.id] = step.to;
      } else {
        // The repo file is never written: its list moves into an overlay.
        if (bucket.overlays[step.id]) continue;
        if (Object.keys(bucket.overlays).length >= OVERLAYS_MAX) {
          left = true;
          continue;
        }
        bucket.overlays[step.id] = step.to;
      }
      changes += 1;
    }
    // FE-220: set only in the write that leaves no lead without a list, so
    // it never lands before the leads it protects have moved.
    if (
      mark &&
      !bucket.connectorsAllowlist &&
      !left &&
      bucket.leads.every((lead) => lead.connectors)
    ) {
      bucket.connectorsAllowlist = true;
      changes += 1;
    }
    if (!changes) return;
    await writePersonal(file);
    changed(project);
  }

  /** Give `project` its Assistant, unless its set already holds one. */
  async function provisionAssistant(project: string): Promise<void> {
    // A file that does not parse is left for the user to see, never
    // replaced by a list holding only the Assistant.
    const raw = await readFile(personalPath, "utf8").catch(() => null);
    if (raw !== null) {
      try {
        JSON.parse(raw);
      } catch {
        return;
      }
    }
    const file = await readPersonal();
    const bucket = bucketOf(file, project);
    if (assistantOf(bucket)) return;
    const lead = assistantLead(new Set(bucket.leads.map((entry) => entry.id)));
    // NOTE: Past the cap it still joins: the Assistant is not one of the
    // user's own to count, and a project never goes without it.
    bucket.leads.unshift(lead);
    file.projects[project] = bucket;
    file.legacy = null;
    await writePersonal(file);
    changed(project);
  }

  /** Give version 1's set to `project`, unless a project has one. */
  async function adoptLegacy(project: string): Promise<void> {
    const file = await readPersonal();
    if (!file.legacy) return;
    if (!Object.keys(file.projects).length)
      file.projects[project] = file.legacy;
    file.legacy = null;
    await writePersonal(file);
  }

  async function dropLegacy(): Promise<void> {
    const file = await readPersonal();
    if (!file.legacy) return;
    file.legacy = null;
    await writePersonal(file);
  }

  /** Change `project`'s own set, written as its own from then on. */
  async function updateBucket(
    project: string,
    change: (bucket: Bucket) => void,
  ): Promise<void> {
    const file = await readPersonal();
    const bucket = bucketOf(file, project);
    change(bucket);
    file.projects[project] = bucket;
    // A project has a set of its own now: version 1's is no one else's.
    file.legacy = null;
    await writePersonal(file);
    changed(project);
  }

  return {
    list,

    inspectContext: async (project, paths) =>
      inspectContextIn(await deps.folderOf(project).catch(() => null), paths),

    async resolve(project, id) {
      const { leads, errors } = await list(project);
      const broken = id.startsWith(REPO_LEAD_PREFIX)
        ? errors.find(
            (entry) =>
              entry.file ===
              `${REPO_LEADS_DIR}/${id.slice(REPO_LEAD_PREFIX.length)}.md`,
          )
        : undefined;
      if (broken)
        throw new Error(
          `Team lead "${id}" in ${broken.file} does not parse: ${broken.error}`,
        );
      const lead = leads.find((entry) => entry.id === id);
      if (!lead)
        throw new Error(
          `Team lead "${id}" is not in this project any more. Pick another one, or none.`,
        );
      return lead;
    },

    savePersonal: (project, input) =>
      serial(() =>
        updateBucket(project, (bucket) => {
          // FE-166: a project's conductor takes only its connectors, as the
          // user's overlay; the repo file is never written.
          if (isRepoOverlayInput(input)) {
            const { id, connectors } = parseRepoOverlay(input);
            if (
              connectors &&
              !bucket.overlays[id] &&
              Object.keys(bucket.overlays).length >= OVERLAYS_MAX
            )
              throw new Error(
                `A project keeps connector settings for at most ${OVERLAYS_MAX} of its conductors.`,
              );
            if (connectors) bucket.overlays[id] = connectors;
            else delete bucket.overlays[id];
            return;
          }
          const lead = parseTeamLead(input, "personal");
          const at = bucket.leads.findIndex((entry) => entry.id === lead.id);
          // FE-206: the Assistant keeps its flag through any edit, and no
          // other conductor gains it: a save cannot create or duplicate one.
          const assistant = assistantOf(bucket);
          if (assistant && assistant.id === lead.id) lead.assistant = true;
          else if (lead.assistant)
            throw new Error(
              "A project has exactly one Assistant: it cannot be created or duplicated.",
            );
          if (at === -1 && bucket.leads.length >= PERSONAL_LEADS_MAX)
            throw new Error(
              `A project keeps at most ${PERSONAL_LEADS_MAX} conductors of your own. Remove one first.`,
            );
          // FE-220: a new lead is off by default and a Duplicate keeps its
          // source's list; neither is ever one the marker would take for an
          // old lead with no list.
          if (at === -1) bucket.leads.push(asSavedLead(lead));
          else bucket.leads[at] = lead;
        }),
      ).then(() => list(project)),

    createPersonal: async (project, input) => {
      let created: TeamLead | null = null;
      await serial(() =>
        updateBucket(project, (bucket) => {
          if (bucket.leads.length >= PERSONAL_LEADS_MAX)
            throw new Error(
              `A project keeps at most ${PERSONAL_LEADS_MAX} conductors of your own. Remove one first.`,
            );
          if ((input as { assistant?: unknown }).assistant === true)
            throw new Error(
              "A project has exactly one Assistant: it cannot be created or duplicated.",
            );
          const taken = new Set(bucket.leads.map((entry) => entry.id));
          const id = freeLeadId(leadSlug(input.name), taken);
          const lead = asNewLead(parseTeamLead({ ...input, id }, "personal"));
          bucket.leads.push(lead);
          created = lead;
        }),
      );
      if (!created) throw new Error("The conductor was not saved.");
      return created;
    },

    removePersonal: (project, id) =>
      serial(() =>
        updateBucket(project, (bucket) => {
          leadId(id);
          if (!bucket.leads.some((entry) => entry.id === id))
            throw new Error(`"${id}" is not one of this project's conductors.`);
          if (assistantOf(bucket)?.id === id)
            throw new Error("The project's Assistant cannot be deleted.");
          bucket.leads = bucket.leads.filter((entry) => entry.id !== id);
          const stillKnown = repoIds.get(project)?.has(id) ?? false;
          if (bucket.defaultId === id && !stillKnown) bucket.defaultId = null;
        }),
      ).then(() => list(project)),

    setDefault: (project, id) =>
      serial(() =>
        updateBucket(project, (bucket) => {
          if (id !== null) {
            leadRef(id);
            const known =
              bucket.leads.some((entry) => entry.id === id) ||
              (repoIds.get(project)?.has(id) ?? false);
            if (!known) throw new Error(`No conductor "${id}" to start on.`);
          }
          bucket.defaultId = id;
        }),
      ).then(() => list(project)),

    moveProject: (from, to) =>
      serial(async () => {
        if (!from || !to || from === to) return 0;
        const file = await readPersonal();
        const source = file.projects[from];
        if (!source) return 0;
        const fresh = !file.projects[to];
        const target = file.projects[to] ?? emptyBucket();
        // FE-220: a new set takes `from`'s marker. A marked set taking an
        // unmarked one's leads keeps its marker; a lead with no list still
        // had every connector, so it moves as the empty denylist.
        if (fresh) target.connectorsAllowlist = source.connectorsAllowlist;
        const stamp = (lead: TeamLead): TeamLead =>
          target.connectorsAllowlist &&
          !source.connectorsAllowlist &&
          !lead.connectors
            ? { ...lead, connectors: ALL_ON() }
            : lead;
        const taken = new Set(target.leads.map((entry) => entry.id));
        const kept: TeamLead[] = [];
        let moved = 0;
        // FE-206: `to` keeps its own Assistant; `from`'s stays behind then.
        const hasAssistant = target.leads.some((entry) => entry.assistant);
        for (const lead of source.leads) {
          if (taken.has(lead.id)) continue;
          if (lead.assistant && hasAssistant) {
            kept.push(lead);
            continue;
          }
          if (target.leads.length >= PERSONAL_LEADS_MAX) {
            kept.push(lead);
            continue;
          }
          target.leads.push(stamp(lead));
          taken.add(lead.id);
          moved += 1;
        }
        target.defaultId ??= source.defaultId;
        // The overlays on `from`'s repo conductors go with it; `to`'s win.
        target.overlays = { ...source.overlays, ...target.overlays };
        file.projects[to] = target;
        if (kept.length)
          file.projects[from] = {
            leads: kept,
            defaultId: null,
            overlays: {},
            connectorsAllowlist: source.connectorsAllowlist,
          };
        else delete file.projects[from];
        await writePersonal(file);
        changed(from);
        changed(to);
        return moved;
      }),
  };
}
