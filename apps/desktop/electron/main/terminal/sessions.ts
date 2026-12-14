// The terminals themselves: real shells on real ptys, each with a headless
// mirror of its screen.
//
// NOTE: Transport-agnostic. `host.ts` wires this to Electron's message ports
// inside the utility process, and `tests/terminal-sessions.spec.ts` drives it
// directly under plain Node, which is why nothing here imports Electron.
import { randomBytes, randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { basename } from "node:path";
import { type IPty, spawn as spawnPty } from "@lydell/node-pty";
import * as serializeModule from "@xterm/addon-serialize";
import * as headlessModule from "@xterm/headless";
import { isInstanceId } from "../../../shared/accounts";
import {
  type CardAutonomy,
  type CardBriefMode,
  cardPrompt,
  clampGeometry,
  isAgentSessionIdOf,
  isBoardId,
  isCardBrief,
  isTerminalKind,
  TERMINAL_LIMITS,
  type TerminalAgent,
  type TerminalHostMessage,
  type TerminalSession,
} from "../../../shared/terminal";
import { claudeStatuslineArgs } from "./claude-statusline";
import {
  accountEnvOf,
  defaultShell,
  exportWords,
  type ShellChoice,
  shellEnv,
} from "./shell-env";

// Transitional re-exports (FE-80): import these from `./shell-env`.
export { defaultShell, type ShellChoice, shellEnv } from "./shell-env";

/**
 * A CommonJS package's exports, however it was imported.
 *
 * NOTE: Bundled by esbuild these are plain named exports. Imported as ESM
 * under Node (the tests), the xterm packages' UMD builds expose only
 * `default`, and a named import of `Terminal` is `undefined`.
 */
function exportsOf<T>(module: T): T {
  return ((module as { default?: T }).default ?? module) as T;
}

const { Terminal: Mirror } = exportsOf(headlessModule);
const { SerializeAddon } = exportsOf(serializeModule);

/** How long a shell's output has to rest before it counts as at its prompt. */
const PROMPT_QUIET_MS = 150;
/** An agent tab types its CLI by then, prompt or not. */
const LAUNCH_DEADLINE_MS = 5_000;

/**
 * What an agent's launch line prints just before its CLI starts (FE-26).
 *
 * An OSC nobody answers, which xterm ignores even if one ever got through.
 *
 * NOTE: The TYPED line is echoed as text (`\033]7771…` as backslashes and
 * digits), so only the real bytes `printf` emits can match. The echo cannot
 * end the curtain early.
 */
const LAUNCH_MARK = "\x1b]7771;lanework-launched\x07";
/**
 * The most output held back while waiting for the mark.
 *
 * A shell that prints this much before its prompt is saying something worth
 * seeing.
 */
const CURTAIN_MAX = 64 * 1024;
/** If the mark never comes, the held output is shown after this long. */
const CURTAIN_DEADLINE_MS = LAUNCH_DEADLINE_MS + 10_000;

type MirrorTerminal = InstanceType<typeof Mirror>;
type Serializer = InstanceType<typeof SerializeAddon>;

/** Whoever is watching a session: one port in the app, a collector in a test. */
export interface Subscriber {
  send(message: TerminalHostMessage): void;
}

interface Viewer {
  sub: Subscriber;
  /** Output held back until this viewer's snapshot has gone; null once live. */
  pending: string[] | null;
}

/** The mouse encodings xterm speaks besides its default one. */
const MOUSE_ENCODINGS = [1006, 1016];

/**
 * Follow which mouse ENCODING the program in `mirror` asked for, and answer
 * the sequence that asks for it again.
 *
 * NOTE: The serialize addon restores mouse TRACKING (`?1000h`, `?1002h`) but
 * not the encoding (`?1006h`, SGR). A view drawn from a snapshot then reports
 * the wheel in the default encoding, which Claude's full-screen UI does not
 * read: typing still works, scrolling is dead. So it is followed here and
 * appended to every snapshot.
 *
 * @returns a reader of the sequence to append; empty for the default.
 */
function watchMouseEncoding(mirror: MirrorTerminal): () => string {
  let encoding = 0;
  const follow = (on: boolean) => (params: (number | number[])[]) => {
    for (const param of params) {
      const mode = typeof param === "number" ? param : param[0];
      if (!MOUSE_ENCODINGS.includes(mode)) continue;
      if (on) encoding = mode;
      else if (encoding === mode) encoding = 0;
    }
    // Not handled: xterm's own handler still applies the mode.
    return false;
  };
  mirror.parser.registerCsiHandler({ prefix: "?", final: "h" }, follow(true));
  mirror.parser.registerCsiHandler({ prefix: "?", final: "l" }, follow(false));
  // A full reset (RIS) drops it too.
  mirror.parser.registerEscHandler({ final: "c" }, () => {
    encoding = 0;
    return false;
  });
  return () => (encoding ? `\x1b[?${encoding}h` : "");
}

interface Session {
  info: TerminalSession;
  /** Order of creation, for a stable tab order within one millisecond. */
  seq: number;
  pty: IPty | null;
  mirror: MirrorTerminal;
  serializer: Serializer;
  /** The mouse encoding a snapshot must set again: {@link watchMouseEncoding}. */
  mouseEncoding: () => string;
  viewers: Map<Subscriber, Viewer>;
  /** Output read since the last flush, not yet sent to anybody. */
  outbox: string;
  flushScheduled: boolean;
  cols: number;
  rows: number;
  /** An agent tab's command line, until its first view is attached. */
  launch: string | null;
  /** Waiting for the shell's prompt before typing `launch`. */
  launchTimer: NodeJS.Timeout | null;
  /** When the pty last printed anything; 0 before its first output. */
  lastOutput: number;
  /**
   * An agent tab's output before its CLI starts, held back rather than shown.
   *
   * The profile's noise, the prompt, the typed line (FE-26). Null once the
   * CLI is running, or for a plain shell, which hides nothing.
   */
  curtain: string | null;
}

interface SessionsOptions {
  /** Pin the shell (tests); otherwise `defaultShell()`. */
  shell?: ShellChoice;
  env?: NodeJS.ProcessEnv;
  limit?: number;
  scrollback?: number;
  /** What an agent tab types (tests); otherwise the CLI's own name. */
  agentCommand?: (agent: TerminalAgent) => string;
  /** Pin the bridge settings builder in process-launch tests. */
  claudeStatusline?: (cwd: string) => string;
}

export interface SpawnRequest {
  project: string;
  /** The folder to start in, or null for the home folder. */
  cwd: string | null;
  cols: number;
  rows: number;
  /** A `TerminalKind`; anything else opens a plain shell. */
  kind?: unknown;
  /** An agent conversation to continue; ignored unless a UUID. */
  resume?: unknown;
  /**
   * The card a NEW agent tab is for: `{ boardId, card, mode, autonomy? }`.
   *
   * The board is resolved by main. Ignored unless every part is shaped right,
   * and for a shell or a resume.
   */
  card?: unknown;
  /**
   * The harness instance's variables for an agent tab's CLI (FE-195,
   * FE-197), chosen by main; none for a default instance. Ignored for a
   * shell, and kept to the variables `accountEnvOf` allows.
   */
  env?: unknown;
  /**
   * The id of that instance, kept on the tab so main can tell which one it
   * runs on (FE-197). Ignored for a shell and unless shaped like an id.
   */
  instance?: unknown;
}

// NOTE: The card prompt lives in `shared/terminal.ts` now, so a chat started
// for a card (FE-173) words it exactly as a terminal tab does.
export { cardPrompt };

/**
 * The CLI flag that starts a NEW conversation in the dial's permission mode
 * (PD-08), with its leading space; empty when the CLI keeps its own.
 *
 * NOTE: FIXED words picked by a value {@link isCardBrief} already checked
 * against the four modes, never text from the page. Codex has no flag named
 * after a mode: its sandbox and approval flags are mapped the way
 * `codexPolicy` in `conversation/codex-engine.ts` maps the composer's modes.
 * `--full-auto` is gone from codex-cli (0.170 refuses it), so acceptEdits is
 * spelled out as the two flags it stood for, and auto adds Codex's automatic
 * review of approvals (`approvalsReviewer: auto_review` there). Manual adds
 * nothing: a Codex or Claude without a flag already asks. OpenCode takes no
 * permission flag at launch.
 */
function permissionArgs(
  kind: TerminalAgent,
  autonomy: CardAutonomy | undefined,
): string {
  if (!autonomy) return "";
  const mode = autonomy.permission;
  if (kind === "claude") return ` --permission-mode ${mode}`;
  if (kind !== "codex") return "";
  switch (mode) {
    case "manual":
      return "";
    case "acceptEdits":
      return " --sandbox workspace-write --ask-for-approval on-request";
    case "auto":
      return " --approve-for-me";
    case "bypassPermissions":
      return " --dangerously-bypass-approvals-and-sandbox";
  }
}

/** One shell word, whatever it holds: single-quoted, `'` written as `'\''`. */
function shellQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

/**
 * The card brief a spawn carries, or null when it is not shaped right.
 *
 * Checked HERE as well as in main: it becomes words on a command line.
 */
function cardOf(value: unknown): {
  boardId: string;
  card: string;
  mode: CardBriefMode;
  autonomy?: CardAutonomy;
  stale: string[];
} | null {
  if (!isCardBrief(value)) return null;
  const { boardId } = value as { boardId?: unknown };
  if (!isBoardId(boardId)) return null;
  // NOTE: Main's own read (BE-33), kept to checklist-key shapes: they are
  // worded into a line typed into a shell.
  const { stale } = value as { stale?: unknown };
  const keys = Array.isArray(stale)
    ? stale.filter(
        (key): key is string =>
          typeof key === "string" && /^[A-Za-z0-9_-]{1,32}$/.test(key),
      )
    : [];
  const card = { boardId, card: value.card, mode: value.mode, stale: keys };
  // NOTE: Copied field by field, so nothing but the three knobs that
  // isCardBrief checked can reach the command line.
  return value.autonomy
    ? {
        ...card,
        autonomy: {
          permission: value.autonomy.permission,
          commit: value.autonomy.commit,
          toReview: value.autonomy.toReview,
        },
      }
    : card;
}

/** What follows the CLI's name to continue a conversation. */
const RESUME_ARGS: Record<TerminalAgent, (id: string) => string> = {
  claude: (id) => `--resume ${id}`,
  codex: (id) => `resume ${id}`,
  opencode: (id) => `-s ${id}`,
};

/**
 * What follows the CLI's name to start a NEW conversation under an id chosen
 * here, for the CLIs that take one.
 *
 * NOTE: Without it a new tab's `resume` stays null, so nothing ties it to
 * the transcript the CLI writes once somebody types, and the rail shows the
 * tab AND that transcript as two rows for one agent. Codex has no such flag.
 * OpenCode's `-s` continues a session or, when there is none, starts one
 * under that id with the first message (FE-103/D4).
 */
const NEW_ARGS: Partial<Record<TerminalAgent, (id: string) => string>> = {
  claude: (id) => `--session-id ${id}`,
  opencode: (id) => `-s ${id}`,
};

const BASE62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

/**
 * A new conversation id for `agent`, shaped as that CLI makes its own.
 *
 * OpenCode's is `ses_`, 12 hex digits of the inverted time (its ids sort
 * newest first) and 14 random letters or digits.
 */
function newSessionId(agent: TerminalAgent): string {
  if (agent !== "opencode") return randomUUID();
  const time = ~(BigInt(Date.now()) * 0x1000n) & 0xffffffffffffn;
  const random = [...randomBytes(14)].map((byte) => BASE62[byte % 62]).join("");
  return `ses_${time.toString(16).padStart(12, "0")}${random}`;
}

/**
 * The pty host's terminals: spawn, stream, resize, reorder and stop them.
 *
 * Every session lives here, so every window lists from one place.
 */
export function createSessions(options: SessionsOptions = {}) {
  const sessions = new Map<string, Session>();
  const listeners = new Set<(project: string) => void>();
  const limit = options.limit ?? TERMINAL_LIMITS.perProject;
  const scrollback = options.scrollback ?? TERMINAL_LIMITS.scrollback;
  let seq = 0;

  const changed = (project: string) => {
    for (const listener of listeners) listener(project);
  };

  /**
   * Hand everything read since the last flush to whoever is watching.
   *
   * Batched per event-loop turn rather than per pty read. A flood (a build
   * log, `cat` of a big file) arrives as thousands of small reads, and one
   * port message each is what makes a renderer fall behind a shell.
   */
  function flush(session: Session) {
    session.flushScheduled = false;
    const data = session.outbox;
    if (!data) return;
    session.outbox = "";
    for (const viewer of session.viewers.values()) {
      if (viewer.pending) viewer.pending.push(data);
      else viewer.sub.send({ t: "data", id: session.info.id, data });
    }
  }

  /**
   * Show what an agent tab held back, and stop holding.
   *
   * The mark came, the shell exited first, or the mark never came at all. In
   * the last two cases the held text IS the explanation: "command not found",
   * a profile error.
   */
  function lift(session: Session, shown: string) {
    session.curtain = null;
    if (shown) record(session, shown);
  }

  /** Take in pty output: hold it behind the curtain, or mirror and queue it. */
  function record(session: Session, data: string) {
    session.lastOutput = Date.now();
    if (session.curtain !== null) {
      const held = session.curtain + data;
      const at = held.indexOf(LAUNCH_MARK);
      if (at !== -1) {
        // Everything before the mark is dropped for good: it is the shell
        // getting ready, not the agent. The view starts at the CLI.
        lift(session, held.slice(at + LAUNCH_MARK.length));
        return;
      }
      if (held.length > CURTAIN_MAX) lift(session, held);
      else session.curtain = held;
      return;
    }
    // NOTE: The mirror sees everything, watched or not: it is what a view
    // that comes back later is drawn from. xterm refuses writes past its
    // pending limit, and losing the mirror is better than losing the shell.
    try {
      session.mirror.write(data);
    } catch {
      // A mirror past its write limit; the live stream still carries it.
    }
    session.outbox += data;
    if (!session.flushScheduled) {
      session.flushScheduled = true;
      setImmediate(() => flush(session));
    }
  }

  function copy(session: Session): TerminalSession {
    return {
      ...session.info,
      exit: session.info.exit ? { ...session.info.exit } : null,
    };
  }

  function spawn(request: SpawnRequest): TerminalSession {
    // Counted per SIDE (FE-26): shells for the panel, agents for the main
    // view. They are separate lists on screen, so a project full of agents
    // must not be why its panel cannot open a shell.
    const agent = isTerminalKind(request.kind) && request.kind !== "shell";
    const count = [...sessions.values()].filter(
      (session) =>
        session.info.project === request.project &&
        (session.info.kind !== "shell") === agent,
    ).length;
    if (count >= limit)
      throw new Error(
        agent
          ? `A project can have at most ${limit} agents running. Stop one first.`
          : `A project can have at most ${limit} terminals. Close one first.`,
      );
    const cols = clampGeometry(request.cols, 80);
    const rows = clampGeometry(request.rows, 24);
    const shell = options.shell ?? defaultShell(options.env ?? process.env);
    // FE-197: an agent tab runs as its harness instance. Empty for a
    // default instance and for a shell, so their environment is what it
    // always was.
    const account =
      isTerminalKind(request.kind) && request.kind !== "shell"
        ? accountEnvOf(request.env)
        : {};
    const pty = spawnPty(shell.file, shell.args, {
      name: "xterm-256color",
      cols,
      rows,
      cwd: request.cwd ?? homedir(),
      env: { ...shellEnv(options.env ?? process.env), ...account },
    });
    const mirror = new Mirror({
      cols,
      rows,
      scrollback,
      allowProposedApi: true,
    });
    const serializer = new SerializeAddon();
    mirror.loadAddon(serializer);
    // NOTE: A kind it does not know is a plain shell, not a refusal, and
    // never a command: the only lines an agent tab can type are the ones
    // below.
    const kind = isTerminalKind(request.kind) ? request.kind : "shell";
    // NOTE: Checked again here, not only in main: this line is typed into a
    // shell, and a UUID is hex and dashes, nothing a shell reads as syntax.
    const resumed =
      kind !== "shell" && isAgentSessionIdOf(kind, request.resume)
        ? request.resume
        : null;
    const named = kind !== "shell" && !resumed ? NEW_ARGS[kind] : undefined;
    const resume =
      resumed ?? (named && kind !== "shell" ? newSessionId(kind) : null);
    // A card is for a NEW conversation only: a resumed one has its own
    // history, and a prompt typed over it would be a second request.
    const card = kind !== "shell" && !resumed ? cardOf(request.card) : null;
    // OpenCode reads a bare word as the folder to start in; its first prompt
    // goes by flag.
    // PD-08: the dial's permission flag goes before the prompt, which some
    // CLIs read as their last word.
    const prompt = card
      ? `${permissionArgs(kind as TerminalAgent, card.autonomy)} ${kind === "opencode" ? "--prompt " : ""}${shellQuote(cardPrompt(card.mode, card.boardId, card.card, card.autonomy, card.stale))}`
      : "";
    const bridgeArgs =
      kind === "claude"
        ? (options.claudeStatusline ?? claudeStatuslineArgs)(
            request.cwd ?? homedir(),
          )
        : "";
    const args =
      bridgeArgs +
      (resumed
        ? ` ${RESUME_ARGS[kind as TerminalAgent](resumed)}`
        : named && resume
          ? ` ${named(resume)}${prompt}`
          : prompt);
    const session: Session = {
      info: {
        id: randomUUID(),
        project: request.project,
        kind,
        shell: basename(shell.file),
        cwd: request.cwd,
        pid: pty.pid,
        createdAt: Date.now(),
        exit: null,
        resume,
        card: card?.card ?? null,
        instance:
          kind !== "shell" && isInstanceId(request.instance)
            ? request.instance
            : null,
      },
      seq: seq++,
      pty,
      mirror,
      serializer,
      mouseEncoding: watchMouseEncoding(mirror),
      viewers: new Map(),
      outbox: "",
      flushScheduled: false,
      cols,
      rows,
      // NOTE:
      // - `printf` of the mark FIRST, then the CLI: the output is held back
      //   until the mark, so the prompt and this very line never show.
      // - `exec`, so the CLI REPLACES the shell (FE-26): `/exit` or ⌃C⌃C
      //   ends the session, rather than dropping somebody at a prompt they
      //   never asked for. An agent here is not a terminal.
      // - `|| exit 127` because an INTERACTIVE shell survives a failed
      //   `exec`: a CLI that cannot start must still end the session, with
      //   its error on screen.
      // - `export K=v` for a harness instance (FE-197), after the profile
      //   ran: a `.zshrc` exporting the same variable does not win. Not
      //   `env K=v claude`, which would miss a `claude` that is an alias.
      launch:
        kind === "shell"
          ? null
          : `printf '\\033]7771;lanework-launched\\007'; ${exportWords(account)}exec ${(options.agentCommand ?? String)(kind)}${args} || exit 127\r`,
      launchTimer: null,
      lastOutput: 0,
      curtain: kind === "shell" ? null : "",
    };
    sessions.set(session.info.id, session);
    pty.onData((data) => record(session, data));
    if (session.curtain !== null) {
      // The mark never came (a shell that cannot run `printf`, a profile
      // that hangs): show what there is rather than a spinner forever.
      setTimeout(() => {
        if (session.curtain !== null) lift(session, session.curtain);
      }, CURTAIN_DEADLINE_MS).unref?.();
    }
    pty.onExit(({ exitCode, signal: raw }) => {
      // Closed from the panel: the session is already gone, and nobody is
      // waiting to be told how it ended.
      if (sessions.get(session.info.id) !== session) return;
      // node-pty reports `0` for "no signal"; the contract says null.
      const signal = raw ? raw : null;
      session.pty = null;
      session.info.exit = { code: exitCode, signal };
      // Exited before its CLI ever started: what it printed says why.
      if (session.curtain !== null) lift(session, session.curtain);
      // Written into the MIRROR, not only sent: a view that attaches after
      // the exit is drawn from the snapshot, and should say so too.
      record(
        session,
        `\r\n\x1b[2m[Process exited${exitCode ? ` with code ${exitCode}` : ""}]\x1b[0m\r\n`,
      );
      setImmediate(() => {
        flush(session);
        for (const viewer of session.viewers.values())
          if (!viewer.pending)
            viewer.sub.send({
              t: "exit",
              id: session.info.id,
              code: exitCode,
              signal,
            });
      });
      changed(session.info.project);
    });
    changed(session.info.project);
    return copy(session);
  }

  function resize(id: string, cols: unknown, rows: unknown) {
    const session = sessions.get(id);
    if (!session) return;
    const c = clampGeometry(cols, session.cols);
    const r = clampGeometry(rows, session.rows);
    if (c === session.cols && r === session.rows) return;
    session.cols = c;
    session.rows = r;
    try {
      session.pty?.resize(c, r);
    } catch {
      // A pty that exited between the check and the call.
    }
    session.mirror.resize(c, r);
  }

  /**
   * Start streaming a session to `sub`: its screen as it stands, then live.
   *
   * NOTE: The ORDER is the whole design:
   * 1. Flush: output already read goes to those already watching; for this
   *    viewer it is in the mirror, and so in the snapshot.
   * 2. Resize to the viewer's geometry BEFORE the snapshot. Serialized at
   *    another width, the replay wraps wrong and a TUI draws garbage.
   * 3. Mark the mirror's queue with an empty write. Everything written before
   *    the mark is in the snapshot; everything read after it is held for this
   *    viewer and sent right behind the snapshot. Nothing is lost, and
   *    nothing arrives twice.
   *
   * A snapshot rather than a byte ring buffer. Replaying bytes breaks every
   * TUI that repaints only the cells that changed (Claude, vim, htop), while
   * the mirror has already applied them all.
   */
  function attach(sub: Subscriber, id: string, cols: unknown, rows: unknown) {
    const session = sessions.get(id);
    if (!session) return;
    flush(session);
    resize(id, cols, rows);
    const viewer: Viewer = { sub, pending: [] };
    session.viewers.set(sub, viewer);
    session.mirror.write("", () => {
      // Detached, or attached again, before the mark was reached.
      if (session.viewers.get(sub) !== viewer) return;
      let data = "";
      try {
        data =
          session.serializer.serialize({ scrollback }) +
          session.mouseEncoding();
      } catch {
        data = "";
      }
      sub.send({ t: "snapshot", id, data });
      const backlog = viewer.pending?.join("") ?? "";
      viewer.pending = null;
      if (backlog) sub.send({ t: "data", id, data: backlog });
      if (session.info.exit) sub.send({ t: "exit", id, ...session.info.exit });
      // NOTE: An agent's CLI is typed only NOW, with a view attached, and not
      // at spawn. Claude and Codex ask the terminal for its colours (OSC
      // 10/11) as they start, and only a mounted xterm can answer. Unanswered,
      // Codex waits out the question and falls back to its light theme on a
      // dark panel.
      // NOTE: TYPED into the shell (then `exec`ed), not spawned directly: the
      // user's login shell is what knows their PATH and aliases, so the CLI
      // is found wherever their own terminal would find it.
      launchAtPrompt(session);
    });
  }

  /**
   * Type an agent tab's CLI once its shell is sitting at a prompt.
   *
   * NOTE: Not straight away. A login shell is still reading its profile when
   * the view attaches, and a line typed then is echoed by the terminal BEFORE
   * the prompt and drawn again after it: every Claude tab would open on
   * `claude` twice. A shell at its prompt has printed and gone quiet, so the
   * line waits for output that has rested for {@link PROMPT_QUIET_MS}, or for
   * {@link LAUNCH_DEADLINE_MS} after the spawn if a prompt never settles.
   */
  function launchAtPrompt(session: Session) {
    if (!session.launch || session.launchTimer) return;
    const tick = () => {
      session.launchTimer = null;
      if (!session.launch || !session.pty) return;
      if (sessions.get(session.info.id) !== session) return;
      const now = Date.now();
      const quiet =
        session.lastOutput > 0 && now - session.lastOutput >= PROMPT_QUIET_MS;
      if (quiet || now - session.info.createdAt >= LAUNCH_DEADLINE_MS) {
        const launch = session.launch;
        session.launch = null;
        session.pty.write(launch);
        return;
      }
      session.launchTimer = setTimeout(tick, 40);
    };
    tick();
  }

  function detach(sub: Subscriber, id: string) {
    sessions.get(id)?.viewers.delete(sub);
  }

  function detachAll(sub: Subscriber) {
    for (const session of sessions.values()) session.viewers.delete(sub);
  }

  function input(id: string, data: unknown) {
    if (typeof data !== "string" || data.length > TERMINAL_LIMITS.maxInput)
      return;
    sessions.get(id)?.pty?.write(data);
  }

  /**
   * Put one project's tabs in the order given by a tab drag.
   *
   * Kept HERE rather than in a window's memory: the host is what every view
   * lists from, so an order stored anywhere else would be lost to a reload
   * and disagree between two windows. Unknown ids are ignored. A session the
   * caller did not name (spawned while the drag was in flight) goes last
   * rather than vanishing from the order.
   *
   * @returns false when `ids` is not an array.
   */
  function reorder(project: string, ids: unknown): boolean {
    if (!Array.isArray(ids)) return false;
    const mine = [...sessions.values()]
      .filter((session) => session.info.project === project)
      .sort((a, b) => a.seq - b.seq);
    const byId = new Map(mine.map((session) => [session.info.id, session]));
    // In the renderer's order, each once, then any it left out.
    const ordered = new Set<Session>();
    for (const id of ids) {
      const session = typeof id === "string" ? byId.get(id) : undefined;
      if (session) ordered.add(session);
    }
    for (const session of mine) ordered.add(session);
    for (const session of ordered) session.seq = seq++;
    changed(project);
    return true;
  }

  /** Stop a shell and forget it. True when there was one to stop. */
  function kill(id: string): boolean {
    const session = sessions.get(id);
    if (!session) return false;
    sessions.delete(id);
    if (session.launchTimer) clearTimeout(session.launchTimer);
    try {
      session.pty?.kill();
    } catch {
      // Already gone.
    }
    session.pty = null;
    session.viewers.clear();
    session.mirror.dispose();
    changed(session.info.project);
    return true;
  }

  function killAll() {
    for (const id of [...sessions.keys()]) kill(id);
  }

  function list(project?: string): TerminalSession[] {
    return [...sessions.values()]
      .filter((session) => !project || session.info.project === project)
      .sort((a, b) => a.seq - b.seq)
      .map(copy);
  }

  /**
   * Move agent tabs onto the conversation they are really on.
   *
   * Main works that out from the CLIs' own files.
   *
   * NOTE: Checked here as well: only a live agent tab of `project`, and
   * only an id shaped like one. It is what a later resume is matched against.
   *
   * @returns whether any tab moved.
   */
  function bind(project: string, bindings: unknown): boolean {
    if (!Array.isArray(bindings)) return false;
    let moved = false;
    for (const binding of bindings as { id?: unknown; resume?: unknown }[]) {
      const session =
        typeof binding?.id === "string" ? sessions.get(binding.id) : undefined;
      if (
        !session ||
        session.info.project !== project ||
        session.info.kind === "shell" ||
        session.info.exit ||
        !isAgentSessionIdOf(session.info.kind, binding.resume) ||
        session.info.resume === binding.resume
      )
        continue;
      session.info.resume = binding.resume;
      moved = true;
    }
    if (moved) changed(project);
    return moved;
  }

  /** Tell `project`'s watchers to list again, though nothing moved here. */
  function touch(project: string): true {
    changed(project);
    return true;
  }

  /** Shells still running — what quitting the app would stop. */
  function liveCount(): number {
    return [...sessions.values()].filter((session) => !session.info.exit)
      .length;
  }

  function onChanged(listener: (project: string) => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  return {
    spawn,
    list,
    attach,
    detach,
    detachAll,
    input,
    resize,
    reorder,
    bind,
    touch,
    kill,
    killAll,
    liveCount,
    onChanged,
  };
}
