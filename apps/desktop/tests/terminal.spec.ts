import { execFileSync } from "node:child_process";
// The terminal panel end to end, with real shells in the real pty host
// (FE-19 V2). What these pin is the reason the host exists: a shell outlives
// every view of it — a hidden panel, another project, a reloaded window.
import {
  appendFile,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  stat,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import {
  type ElectronApplication,
  expect,
  type Locator,
  type Page,
  test,
} from "@playwright/test";
import type { MenuItem } from "electron";
import type { MachineRecord } from "../electron/main/auth/store";
import { writeFolders } from "../electron/main/projects/store";
import { claudeProjectDir } from "../electron/main/terminal/agent-sessions";
import type { Project } from "../shared/projects";
import type { DesktopTerminalApi } from "../shared/terminal";
import {
  CLAUDE_BG_ID,
  CLAUDE_ID,
  CODEX_ID,
  claudeRowName,
  resumeClaudeInTerminal,
  seedAgentFacts,
  seedAgentHome,
  seedBackgroundTasks,
  seedSubagents,
  showSessions,
} from "./agent-fixtures";
import {
  launchEnv,
  removeProfile,
  type StubCard,
  seedCredential,
  startStubPlane,
} from "./auth-fixtures";
import { electron } from "./electron";

/**
 * The page's header (FE-58): an agent's name, facts, Model, Tasks, Stop. Once
 * portalled into the window's title bar, it heads the page's own card since
 * FE-144, and the title bar holds the session tabs.
 */
const titlebar = (page: Page) => page.locator('[data-slot="page-header"]');

/** A card's row in the Issues list (FE-75), found by its title. */
const issueRow = (page: Page, title: string) =>
  page.getByRole("listitem").filter({ hasText: title });

/**
 * A conversation's rail row, either agent's: Codex's resumes it, Claude's
 * opens its chat (FE-62/D3). Not "Open new … session", a nameless agent's.
 */
const CONVERSATION_ROW = /^(Resume|Open) “/;

/**
 * A Sessions row's dot under its icon: a pty or the chat's engine runs its
 * conversation, or a turn is open in it. The row's native tooltip that said
 * "running" or "working" is a hover card of its model and usage now, so
 * the dot is what says it.
 */
const liveDot = (row: Locator) => row.locator(".ring-sidebar");

/**
 * Close the turn `seedBackgroundTasks` leaves open on `CLAUDE_BG_ID`, as
 * Claude does once it has started its background shells: they run on after
 * the turn. ⚠️ A conversation mid-turn cannot go from its chat to a terminal
 * (FE-62/D3), and its row now opens that chat.
 */
async function endBackgroundTurn(agentHome: string, repo: string) {
  await appendFile(
    join(
      agentHome,
      ".claude",
      "projects",
      claudeProjectDir(repo),
      `${CLAUDE_BG_ID}.jsonl`,
    ),
    `${JSON.stringify({ type: "system", subtype: "turn_duration" })}\n`,
  );
}

/**
 * A stand-in for an agent's CLI: it prints what it was asked in a form the
 * typed line does not contain, then stays running — as a real CLI does —
 * until it is told `/exit`.
 */
async function standIn(dir: string, name: string, format: string) {
  const file = join(dir, `${name}-stand-in.sh`);
  await writeFile(
    file,
    `#!/bin/sh\nprintf '${format}\\n' ${name} "$@"\nwhile IFS= read -r line; do [ "$line" = "/exit" ] && exit 0; done\n`,
    { mode: 0o755 },
  );
  return file;
}

test.skip(process.platform === "win32", "These drive a POSIX shell.");

const projects: Project[] = [
  {
    id: "ws-alpha",
    slug: "alpha",
    name: "Alpha",
    path: null,
    baseBranch: null,
  },
  { id: "ws-beta", slug: "beta", name: "Beta", path: null, baseBranch: null },
];

const board = {
  columns: [{ key: "todo", name: "To-Do", role: "start" }],
  cards: [],
};

/** A profile whose Alpha project is linked to a real folder on disk. */
async function seedProfile(origin: string) {
  const profile = await mkdtemp(join(tmpdir(), "lanew-terminal-"));
  const home = join(profile, "home");
  const repo = await realpath(await mkdtemp(join(tmpdir(), "lanew-repo-")));
  await mkdir(home, { recursive: true });
  await seedCredential(home, origin);
  const previous = process.env.LANEWORK_HOME;
  process.env.LANEWORK_HOME = home;
  await writeFolders(
    {
      machineId: "test-machine",
      userId: "test-user",
      apiUrl: origin,
      name: "test-machine",
      secret: "lw_mch_test-secret",
      owner: null,
    } satisfies MachineRecord,
    "alpha",
    [repo],
  );
  if (previous === undefined) delete process.env.LANEWORK_HOME;
  else process.env.LANEWORK_HOME = previous;
  return { profile, home, repo };
}

function boot(
  profile: string,
  home: string,
  origin: string,
  extra: Record<string, string> = {},
) {
  return electron.launch({
    args: [process.cwd()],
    env: {
      ...launchEnv({ profile, home, apiUrl: origin }),
      // A plain login `sh`: nothing of the developer's own shell setup.
      LANEWORK_TERMINAL_SHELL: "/bin/sh",
      // No agent CLIs "installed", whatever this machine has: + offers a
      // plain terminal only, unless a test says otherwise.
      LANEWORK_TERMINAL_AGENTS: "",
      ...extra,
    },
  });
}

async function switchTo(page: Page, name: string) {
  await page.getByRole("button", { name: /^Switch project/ }).click();
  await page.getByRole("option", { name }).first().click();
  await expect(
    page.getByRole("button", { name: `Switch project — currently ${name}` }),
  ).toBeVisible();
}

/** + in the panel's header, then one of the kinds it offers. */
async function newTab(page: Page, kind: "Terminal" | "Claude" | "Codex") {
  await panel(page).getByRole("button", { name: "New terminal" }).click();
  await page.getByRole("menuitem", { name: kind }).click();
}

/**
 * Start a new agent in a terminal, with no conversation yet, and open it.
 *
 * ⚠️ The rail's "New agent" menu is gone (FE-98): its + is "New conversation"
 * now, which opens a chat page and starts nothing until a send. A blank agent
 * in a pty is still what a card or Settings › Agents starts, through the
 * terminal surface, and opened at its own URL — so that is how it is started
 * here, and the rest is the real path: its view, its row, its title bar.
 */
async function newAgent(
  page: Page,
  agent: "claude" | "codex",
  project = "ws-alpha",
  slug = "alpha",
) {
  const id = await page.evaluate(
    ([project, agent]) =>
      (
        window as unknown as { desktop: { terminal: DesktopTerminalApi } }
      ).desktop.terminal
        .spawn(project, 120, 36, agent)
        .then((session) => session.id),
    [project, agent] as const,
  );
  await page.goto(`app://lanework/w/${slug}/agents/${id}`);
}

/** The rail's group of conversations (FE-98: "Agents" and "Running" before). */
const sessions = (page: Page) =>
  page.getByRole("navigation", { name: "Sessions" });

/**
 * Open the Sessions group, which starts folded (f3b756e2), once it has a row:
 * an empty one is open and cannot fold, and folds when its first row lands.
 */
async function openSessions(page: Page) {
  await expect(
    sessions(page).getByRole("button", { name: /^(Show|Hide) sessions/ }),
  ).toBeEnabled();
  await showSessions(page);
}

/**
 * Pull the fake agent home's conversations into the rail (FE-112), through
 * the Sessions group's … menu, as a person does.
 *
 * Sessions lists only Lanework's own record (`lw.db`): a transcript seeded
 * before launch shows once a Pull reads it in, never by itself. Resolves once
 * the menu is back, which is when the Pull ended; the caller waits for the
 * rows it expects.
 */
async function pullSessions(page: Page, item = "Pull all") {
  // ⚠️ An empty group's own button is named "Pull sessions" too: the menu's
  // trigger is the one with a popup.
  const trigger = sessions(page)
    .getByRole("button", { name: "Pull sessions", exact: true })
    .and(page.locator('[aria-haspopup="menu"]'));
  await trigger.click();
  await page.getByRole("menuitem", { name: item, exact: true }).click();
  // Its place is the Pull's progress and Cancel until it ends.
  await expect(trigger).toBeVisible({ timeout: 15_000 });
}

/** A Pull that finds conversations, and the group opened on their rows. */
async function pullAndOpenSessions(page: Page) {
  await pullSessions(page);
  await openSessions(page);
}

/** Click a View-menu item the way the ⌘` accelerator does. */
async function menu(app: ElectronApplication, id: string) {
  await app.evaluate(({ Menu }, itemId) => {
    Menu.getApplicationMenu()?.getMenuItemById(itemId)?.click();
  }, id);
}

const panel = (page: Page) => page.getByRole("region", { name: "Terminal" });
const bottomPanel = (page: Page) => page.getByTestId("bottom-terminal-panel");
const screen = (page: Page) => panel(page).locator(".xterm-rows");
const tabs = (page: Page) =>
  panel(page).getByRole("list", { name: "Terminals" }).getByRole("listitem");
// By role: the test id is also on the column it slides in, which stays.
const sidePane = (page: Page) =>
  page.getByRole("complementary", { name: /^Side panel/ });

/** The ids of the shells the host runs for a project. */
const shells = (page: Page, project = "ws-alpha") =>
  page.evaluate(
    async (project) =>
      (
        await (
          window as unknown as { desktop: { terminal: DesktopTerminalApi } }
        ).desktop.terminal.list(project)
      )
        .filter((session) => session.kind === "shell")
        .map((session) => session.id),
    project,
  );

/**
 * Bring the bottom panel up, with a tab for each terminal, when the project
 * already has a bottom-panel shell (FE-266).
 */
async function reopenTerminalPanel(app: ElectronApplication, page: Page) {
  await menu(app, "terminal-toggle");
  await expect(tabs(page).first()).toBeVisible();
}

/** Type a command at the prompt and press Enter. */
async function run(page: Page, command: string) {
  await expect(screen(page)).toContainText("$");
  await panel(page).locator(".xterm").click();
  await page.keyboard.type(command);
  await page.keyboard.press("Enter");
}

/** The shell's own pid, as it reports it. */
async function shellPid(page: Page, tag: string): Promise<string> {
  await run(page, `echo ${tag}-$$`);
  await expect(screen(page)).toContainText(new RegExp(`${tag}-\\d+`));
  const text = await screen(page).innerText();
  return text.match(new RegExp(`${tag}-(\\d+)`))?.[1] ?? "";
}

test("⌘` opens a terminal in the project's folder, and closing or hiding it keeps the shell", async () => {
  const plane = await startStubPlane({ projects });
  plane.setBoard("ws-alpha", board);
  plane.setBoard("ws-beta", board);
  const { profile, home, repo } = await seedProfile(plane.origin);
  const app = await boot(profile, home, plane.origin);
  try {
    const page = await app.firstWindow();
    // The View menu toggles on ⌘` (with ⌃`, the key FE-19/D6 first picked,
    // kept as a hidden second one) and starts one on ⌃⇧` only: ⌘T is the
    // page's, a new session tab (FE-144).
    const accelerators = await app.evaluate(({ Menu }) => {
      const item = (id: string) =>
        Menu.getApplicationMenu()?.getMenuItemById(id);
      return {
        toggle: item("terminal-toggle")?.accelerator,
        ctrl: item("terminal-toggle-ctrl")?.accelerator,
        ctrlHidden: item("terminal-toggle-ctrl")?.visible === false,
        add: item("terminal-new")?.accelerator,
        addCtrl: item("terminal-new-ctrl")?.accelerator,
        addCtrlHidden: item("terminal-new-ctrl")?.visible === false,
      };
    });
    expect(accelerators).toEqual({
      toggle: "CommandOrControl+`",
      ctrl: "Ctrl+`",
      ctrlHidden: true,
      add: "Ctrl+Shift+`",
      addCtrl: undefined,
      addCtrlHidden: false,
    });
    // ⌘W is bound to nothing: in a one-window app, Close Window on it took
    // the whole app off the screen. The item stays in File, without a key.
    const closers = await app.evaluate(({ Menu }) => {
      const found: string[] = [];
      const walk = (items: MenuItem[]) => {
        for (const item of items) {
          if (
            item.role?.toLowerCase() === "close" ||
            /\+w$/i.test(item.accelerator ?? "")
          )
            found.push(item.label || String(item.role));
          if (item.submenu) walk(item.submenu.items);
        }
      };
      walk(Menu.getApplicationMenu()?.items ?? []);
      const close = Menu.getApplicationMenu()?.getMenuItemById("close-window");
      return { found, close: close?.label, key: close?.accelerator ?? null };
    });
    expect(closers).toEqual({ found: [], close: "Close Window", key: null });

    await switchTo(page, "Alpha");
    await expect(panel(page)).toHaveCount(0);
    expect(await shells(page)).toEqual([]);
    // With no terminal yet, ⌘` starts one, as a tab of the side panel
    // (69b6ea4d).
    await menu(app, "terminal-toggle");
    await expect(sidePane(page).getByRole("tab")).toHaveText("sh");
    await run(page, "pwd; echo ok-$((6*7))");
    await expect(screen(page)).toContainText("ok-42");
    await expect(screen(page)).toContainText(repo);
    const pid = await shellPid(page, "before");

    // The side panel closed: off the screen, the shell still running, no
    // bottom panel.
    await sidePane(page).getByRole("button", { name: "Close panel" }).click();
    await expect(sidePane(page)).toHaveCount(0);
    await expect(bottomPanel(page)).toHaveCount(0);
    expect(await shells(page)).toHaveLength(1);

    // ⌘` again brings the same shell back in the side pane, one shell only,
    // no bottom panel.
    await menu(app, "terminal-toggle");
    await expect(sidePane(page).getByRole("tab")).toHaveText("sh");
    await expect(bottomPanel(page)).toHaveCount(0);
    await expect(screen(page)).toContainText("ok-42");
    expect(await shellPid(page, "after")).toBe(pid);
    expect(await shells(page)).toHaveLength(1);

    // A shell started with ⌃⇧` lives in the bottom panel: hiding it keeps the
    // shell, and ⌘` brings the bottom panel back with the same pid.
    await sidePane(page).getByRole("button", { name: "Close panel" }).click();
    await expect(sidePane(page)).toHaveCount(0);
    await menu(app, "terminal-new");
    await expect(tabs(page)).toHaveCount(1);
    // The shell, then where it runs — a folder mark, no "·" (read out as
    // "in" to a screen reader).
    await expect(
      tabs(page).first().getByRole("button").first(),
    ).toHaveAccessibleName(`sh in ${basename(repo)}`);
    const panelPid = await shellPid(page, "panel");
    await bottomPanel(page)
      .getByRole("button", { name: "Hide terminal" })
      .click();
    await expect(bottomPanel(page)).toHaveCount(0);
    await reopenTerminalPanel(app, page);
    await expect(tabs(page)).toHaveCount(1);
    expect(await shellPid(page, "hidden")).toBe(panelPid);
  } finally {
    await app.close();
    await plane.close();
    await removeProfile(profile);
  }
});

test("switching projects keeps a running shell running, and coming back shows it as it was", async () => {
  const plane = await startStubPlane({ projects });
  plane.setBoard("ws-alpha", board);
  plane.setBoard("ws-beta", board);
  const { profile, home } = await seedProfile(plane.origin);
  const app = await boot(profile, home, plane.origin);
  try {
    const page = await app.firstWindow();
    await switchTo(page, "Alpha");
    await menu(app, "terminal-new");
    await expect(tabs(page)).toHaveCount(1);
    const pid = await shellPid(page, "alpha");
    // Still running when the project is switched away from.
    await run(page, "sleep 2; echo late-$((40+2))");

    await switchTo(page, "Beta");
    // Beta has its own tabs — none — and switching starts nothing: there is
    // no empty panel.
    await expect(panel(page)).toHaveCount(0);
    expect(await shells(page, "ws-beta")).toEqual([]);
    await page.waitForTimeout(2_500);

    await switchTo(page, "Alpha");
    await expect(tabs(page)).toHaveCount(1);
    // Printed while nobody was watching, and drawn from the snapshot.
    await expect(screen(page)).toContainText("late-42");
    expect(await shellPid(page, "again")).toBe(pid);
  } finally {
    await app.close();
    await plane.close();
    await removeProfile(profile);
  }
});

test("FE-266: a side-pane terminal stays in the side pane across a project switch, pane close, and tab switch", async () => {
  const plane = await startStubPlane({ projects });
  plane.setBoard("ws-alpha", board);
  plane.setBoard("ws-beta", board);
  const { profile, home } = await seedProfile(plane.origin);
  const app = await boot(profile, home, plane.origin);
  try {
    const page = await app.firstWindow();
    await switchTo(page, "Alpha");
    await menu(app, "terminal-toggle");
    await expect(sidePane(page).getByRole("tab")).toHaveText("sh");
    await expect(bottomPanel(page)).toHaveCount(0);

    const paneScreen = sidePane(page).locator(".xterm-rows");
    await expect(paneScreen).toContainText("$");
    await sidePane(page).locator(".xterm").click();
    await page.keyboard.type("echo pane-alpha-$((6*7))");
    await page.keyboard.press("Enter");
    await expect(paneScreen).toContainText("pane-alpha-42");

    // Switching to Beta hides Alpha's side pane and never drops its shell to
    // the bottom panel.
    await switchTo(page, "Beta");
    await expect(sidePane(page)).toHaveCount(0);
    await expect(bottomPanel(page)).toHaveCount(0);

    // Coming back to Alpha restores the side pane on its terminal tab, with
    // the bottom panel still closed.
    await switchTo(page, "Alpha");
    await expect(sidePane(page).getByRole("tab")).toHaveText("sh");
    await expect(paneScreen).toContainText("pane-alpha-42");
    await expect(bottomPanel(page)).toHaveCount(0);

    // Picking another tab or closing the side pane keeps the bottom panel closed.
    await sidePane(page).getByRole("button", { name: "New tab" }).click();
    await expect(bottomPanel(page)).toHaveCount(0);
    await sidePane(page).getByRole("button", { name: "Close panel" }).click();
    await expect(sidePane(page)).toHaveCount(0);
    await expect(bottomPanel(page)).toHaveCount(0);
  } finally {
    await app.close();
    await plane.close();
    await removeProfile(profile);
  }
});

test("FE-266: ⌘` restores and focuses whichever terminal exists (side pane or bottom panel)", async () => {
  const plane = await startStubPlane({ projects });
  plane.setBoard("ws-alpha", board);
  plane.setBoard("ws-beta", board);
  const { profile, home } = await seedProfile(plane.origin);
  const app = await boot(profile, home, plane.origin);
  try {
    const page = await app.firstWindow();
    await switchTo(page, "Alpha");

    // Side-pane shell: closing the pane and pressing ⌘` restores its tab and
    // focuses it without spawning a second shell.
    await menu(app, "terminal-toggle");
    await expect(sidePane(page).getByRole("tab")).toHaveText("sh");
    expect(await shells(page)).toHaveLength(1);
    await sidePane(page).getByRole("button", { name: "Close panel" }).click();
    await expect(sidePane(page)).toHaveCount(0);

    await menu(app, "terminal-toggle");
    await expect(sidePane(page).getByRole("tab")).toHaveText("sh");
    await expect(
      sidePane(page).locator(".xterm-helper-textarea"),
    ).toBeFocused();
    expect(await shells(page)).toHaveLength(1);
    await expect(bottomPanel(page)).toHaveCount(0);

    // Two shells in the side pane, second in front: ⌘` stays on the second
    // and spawns no third shell.
    await sidePane(page).getByRole("button", { name: "New tab" }).click();
    await sidePane(page)
      .getByRole("button", { name: /Terminal/ })
      .click();
    await expect(sidePane(page).getByRole("tab")).toHaveCount(2);
    await expect(sidePane(page).getByRole("tab").nth(1)).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(await shells(page)).toHaveLength(2);
    await page
      .getByRole("button", { name: "Switch project — currently Alpha" })
      .focus();
    await menu(app, "terminal-toggle");
    await expect(sidePane(page).getByRole("tab").nth(1)).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(
      sidePane(page).locator(".xterm-helper-textarea"),
    ).toBeFocused();
    expect(await shells(page)).toHaveLength(2);

    // Bottom-panel shell: hiding it and pressing ⌘` shows and focuses the
    // bottom panel; pressing ⌘` while already showing focuses it again.
    await menu(app, "terminal-new");
    await expect(bottomPanel(page)).toBeVisible();
    await bottomPanel(page)
      .getByRole("button", { name: "Hide terminal" })
      .click();
    await expect(bottomPanel(page)).toHaveCount(0);

    await menu(app, "terminal-toggle");
    await expect(bottomPanel(page)).toBeVisible();
    await expect(
      bottomPanel(page).locator(".xterm-helper-textarea"),
    ).toBeFocused();

    await page
      .getByRole("button", { name: "Switch project — currently Alpha" })
      .focus();
    await expect(
      bottomPanel(page).locator(".xterm-helper-textarea"),
    ).not.toBeFocused();
    await menu(app, "terminal-toggle");
    await expect(
      bottomPanel(page).locator(".xterm-helper-textarea"),
    ).toBeFocused();
  } finally {
    await app.close();
    await plane.close();
    await removeProfile(profile);
  }
});

test("a reloaded window finds its terminals again", async () => {
  const plane = await startStubPlane({ projects });
  plane.setBoard("ws-alpha", board);
  plane.setBoard("ws-beta", board);
  const { profile, home } = await seedProfile(plane.origin);
  const app = await boot(profile, home, plane.origin);
  try {
    const page = await app.firstWindow();
    await switchTo(page, "Alpha");
    await menu(app, "terminal-new");
    const pid = await shellPid(page, "before");
    await run(page, "echo written-before-reload");

    await page.reload();
    await expect(
      page.getByRole("button", { name: "Switch project — currently Alpha" }),
    ).toBeVisible();
    await reopenTerminalPanel(app, page);
    // The one it had, not a new one.
    await expect(tabs(page)).toHaveCount(1);
    await expect(screen(page)).toContainText("written-before-reload");
    expect(await shellPid(page, "after")).toBe(pid);
  } finally {
    await app.close();
    await plane.close();
    await removeProfile(profile);
  }
});

test("a closed tab stops its shell, and + starts another", async () => {
  const plane = await startStubPlane({ projects });
  plane.setBoard("ws-alpha", board);
  plane.setBoard("ws-beta", board);
  const { profile, home } = await seedProfile(plane.origin);
  const app = await boot(profile, home, plane.origin);
  try {
    const page = await app.firstWindow();
    await switchTo(page, "Alpha");
    await menu(app, "terminal-new");
    await expect(tabs(page)).toHaveCount(1);
    const first = await shellPid(page, "first");

    await newTab(page, "Terminal");
    await expect(tabs(page)).toHaveCount(2);
    const second = await shellPid(page, "second");
    expect(second).not.toBe(first);

    await panel(page).getByRole("button", { name: "Close terminal 2" }).click();
    await expect(tabs(page)).toHaveCount(1);
    await expect(panel(page)).toBeVisible();
    // The shell is gone, not merely hidden.
    await expect
      .poll(() => {
        try {
          process.kill(Number(second), 0);
          return "alive";
        } catch {
          return "gone";
        }
      })
      .toBe("gone");
    // And the first one is shown again, still the same shell.
    expect(await shellPid(page, "still")).toBe(first);

    // Closing the last one folds the panel away: no empty panel, no shell.
    await panel(page).getByRole("button", { name: "Close terminal 1" }).click();
    await expect(panel(page)).toHaveCount(0);
    await expect.poll(() => shells(page)).toEqual([]);
    // And New Terminal (⌃⇧`) starts a fresh one.
    await menu(app, "terminal-new");
    await expect(tabs(page)).toHaveCount(1);
    expect(await shellPid(page, "fresh")).not.toBe(first);
  } finally {
    await app.close();
    await plane.close();
    await removeProfile(profile);
  }
});

/** Drag one tab by its label and let go over another's far half. */
test("⇧↩ sends a new line without submitting, and a dropped file is typed as its quoted path", async () => {
  const plane = await startStubPlane({ projects });
  plane.setBoard("ws-alpha", board);
  plane.setBoard("ws-beta", board);
  const { profile, home } = await seedProfile(plane.origin);
  const dropped = join(
    await realpath(await mkdtemp(join(tmpdir(), "lanework-drop-"))),
    "export (3).csv",
  );
  await writeFile(dropped, "a,b\n");
  const app = await boot(profile, home, plane.origin);
  try {
    const page = await app.firstWindow();
    await switchTo(page, "Alpha");
    await menu(app, "terminal-new");
    await expect(tabs(page)).toHaveCount(1);

    // Raw mode, so the bytes arrive as sent: ESC + CR for ⇧↩, and ONE CR —
    // xterm's own Enter must not follow it.
    await run(
      page,
      "stty raw -echo; echo raw-$((40+2)); head -c 4 | od -An -tx1; stty sane",
    );
    await expect(screen(page)).toContainText("raw-42");
    await page.keyboard.type("a");
    await page.keyboard.press("Shift+Enter");
    await page.keyboard.type("b");
    await expect(screen(page)).toContainText("61 1b 0d 62");

    // A real file-backed File, the way Finder hands one over.
    await run(page, "clear");
    await panel(page).locator(".xterm").click();
    await page.keyboard.type("echo ");
    await page.evaluate(() => {
      const input = document.createElement("input");
      input.type = "file";
      input.id = "drop-source";
      input.hidden = true;
      document.body.append(input);
    });
    await page.setInputFiles("#drop-source", dropped);
    await page.evaluate(() => {
      const input = document.querySelector<HTMLInputElement>("#drop-source");
      const target = document.querySelector(".xterm")?.parentElement;
      const data = new DataTransfer();
      for (const file of Array.from(input?.files ?? [])) data.items.add(file);
      target?.dispatchEvent(
        new DragEvent("dragover", {
          dataTransfer: data,
          bubbles: true,
          cancelable: true,
        }),
      );
      target?.dispatchEvent(
        new DragEvent("drop", {
          dataTransfer: data,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    // Typed quoted, and the shell reads it back as one argument.
    await expect(screen(page)).toContainText("export (3).csv'");
    await page.keyboard.press("Enter");
    // The echoed line, then echo's output — the path again, unquoted.
    const path = dropped.replace(/[()./]/g, "\\$&");
    await expect(screen(page)).toContainText(
      new RegExp(`'${path}'\\s*${path}(?!')`),
    );
  } finally {
    await app.close();
    await plane.close();
    await removeProfile(profile);
  }
});

async function dragTab(page: Page, from: number, to: number) {
  const start = await tabs(page)
    .nth(from)
    .getByRole("button")
    .first()
    .boundingBox();
  const target = await tabs(page).nth(to).boundingBox();
  if (!start || !target) throw new Error("no tab to drag");
  const y = start.y + start.height / 2;
  await page.mouse.move(start.x + start.width / 2, y);
  await page.mouse.down();
  // Past the 6px that tell a drag from a click, then the rest of the way.
  await page.mouse.move(start.x + start.width / 2 + 12, y, { steps: 3 });
  await page.mouse.move(target.x + target.width * 0.8, y, { steps: 10 });
  await page.mouse.up();
}

test("dragging a tab moves it, leaves the shown one alone, and outlives a reload", async () => {
  const plane = await startStubPlane({ projects });
  plane.setBoard("ws-alpha", board);
  plane.setBoard("ws-beta", board);
  const { profile, home } = await seedProfile(plane.origin);
  const app = await boot(profile, home, plane.origin);
  try {
    const page = await app.firstWindow();
    await switchTo(page, "Alpha");
    await menu(app, "terminal-new");
    await expect(tabs(page)).toHaveCount(1);
    const first = await shellPid(page, "first");
    await newTab(page, "Terminal");
    await expect(tabs(page)).toHaveCount(2);
    const second = await shellPid(page, "second");
    const current = (index: number) =>
      tabs(page).nth(index).getByRole("button").first();

    // The first tab — not the one shown — dragged past the second.
    await dragTab(page, 0, 1);
    // The shown shell is still the second one, and now it is the first tab:
    // the drop was not also a click on the tab that was dragged.
    await expect(current(0)).toHaveAttribute("aria-current", "true");
    await expect(current(1)).not.toHaveAttribute("aria-current", "true");
    expect(await shellPid(page, "shown")).toBe(second);
    await current(1).click();
    expect(await shellPid(page, "moved")).toBe(first);

    // The HOST keeps the order, so a reloaded window lists it the same way.
    await page.reload();
    await expect(
      page.getByRole("button", { name: "Switch project — currently Alpha" }),
    ).toBeVisible();
    await reopenTerminalPanel(app, page);
    await expect(tabs(page)).toHaveCount(2);
    await current(0).click();
    expect(await shellPid(page, "reloaded-0")).toBe(second);
    await current(1).click();
    expect(await shellPid(page, "reloaded-1")).toBe(first);

    // The keyboard path for the same move: ⌥⌘→ on a focused tab, which keeps
    // the focus as it goes.
    await current(0).focus();
    await page.keyboard.press("Alt+Meta+ArrowRight");
    await expect(current(1)).toBeFocused();
    await current(0).click();
    expect(await shellPid(page, "keyed")).toBe(first);
  } finally {
    await app.close();
    await plane.close();
    await removeProfile(profile);
  }
});

test("the Sessions + opens a new conversation, and a new agent opens in the main view — never as a panel tab", async () => {
  const plane = await startStubPlane({ projects });
  plane.setBoard("ws-alpha", board);
  plane.setBoard("ws-beta", board);
  const { profile, home } = await seedProfile(plane.origin);
  // Claude "installed", Codex not; and what it types is a marker, not the
  // real CLI (the printed line is not the typed one).
  const app = await boot(profile, home, plane.origin, {
    LANEWORK_TERMINAL_AGENTS: "claude",
    LANEWORK_CLAUDE_BIN: await standIn(profile, "claude", "%s-started"),
  });
  try {
    const page = await app.firstWindow();
    await switchTo(page, "Alpha");

    // The panel's + is shells only now (FE-26/D3).
    await menu(app, "terminal-new");
    await expect(tabs(page)).toHaveCount(1);
    await panel(page).getByRole("button", { name: "New terminal" }).click();
    await expect(page.getByRole("menuitem")).toHaveText([/^Terminal\s*⌃⇧`$/]);
    await page.keyboard.press("Escape");

    // The Sessions group has a folder to run in, so it shows — with its +,
    // which opens a new conversation's page (FE-98), not a panel tab.
    await sessions(page)
      .getByRole("button", { name: "New conversation" })
      .click();
    await expect(page).toHaveURL(/\/w\/alpha\/agents\/chat\/new/);
    await expect(tabs(page)).toHaveCount(1);

    await newAgent(page, "claude");
    const view = page.getByRole("region", {
      name: "Claude — New Claude session",
    });
    await expect(view).toBeVisible();
    await expect(view.locator(".xterm-rows")).toContainText("claude-started");
    // The title bar names the agent; the folder it runs in is no longer
    // drawn there.
    await expect(titlebar(page)).toContainText("New Claude session");
    await openSessions(page);
    // Its own row, in Sessions, marked as the one on screen — and no tab
    // in the terminal panel, which still has the one shell (it is hidden by
    // the page load `newAgent` makes).
    await expect(
      sessions(page).getByRole("button", { name: "Open new Claude session" }),
    ).toHaveAttribute("aria-current", "page");
    await reopenTerminalPanel(app, page);
    await expect(tabs(page)).toHaveCount(1);
  } finally {
    await app.close();
    await plane.close();
    await removeProfile(profile);
  }
});

/**
 * A stand-in Codex that behaves as the real one does about its rollout
 * (FE-31): stamped with the moment it started, but written only once
 * somebody types, its turn opened before its prompt is — and, like Codex,
 * taking no conversation id from us.
 */
async function codexStandIn(dir: string, agentHome: string, id: string) {
  const day = join(agentHome, ".codex", "sessions", "2026", "09", "28");
  const file = join(dir, "codex-rollout-stand-in.sh");
  await writeFile(
    file,
    `#!/bin/sh
started=$(date -u +%Y-%m-%dT%H:%M:%S.000Z)
echo codex-started
rollout='${day}/rollout-2026-09-28T09-46-37-${id}.jsonl'
while IFS= read -r line; do
  [ "$line" = "/exit" ] && exit 0
  if [ ! -f "$rollout" ]; then
    mkdir -p '${day}'
    # Held OPEN and appended to, as Codex does — which a recursive watch on
    # macOS reports only when the file is made, not as it is written.
    exec 3>>"$rollout"
    printf '{"type":"session_meta","payload":{"id":"${id}","cwd":"%s","timestamp":"%s"}}\n{"type":"event_msg","payload":{"type":"task_started"}}\n' "$PWD" "$started" >&3
    # The prompt that titles it lands a moment later, in the same turn —
    # no news to anything watching the turn's state.
    sleep 1
  fi
  printf '{"type":"event_msg","payload":{"type":"user_message","message":"%s"}}\n' "$line" >&3
  echo "codex-heard-$line"
done
`,
    { mode: 0o755 },
  );
  return file;
}

/**
 * A stand-in Claude that keeps `~/.claude/sessions/<pid>.json` as the real
 * one does (FE-31): `/clear` moves it to a new, empty conversation, and
 * `/resume` takes it back to the first — writing nothing to its transcript.
 */
async function claudeStandIn(
  dir: string,
  agentHome: string,
  repo: string,
  cleared: string,
) {
  const projects = join(
    agentHome,
    ".claude",
    "projects",
    claudeProjectDir(repo),
  );
  const sessions = join(agentHome, ".claude", "sessions");
  const file = join(dir, "claude-pid-stand-in.sh");
  await writeFile(
    file,
    `#!/bin/sh
first="$2"
current="$first"
startedAt=$(($(date +%s) * 1000))
mkdir -p '${projects}' '${sessions}'
at() {
  printf '{"pid":%s,"sessionId":"%s","startedAt":%s}' $$ "$current" "$startedAt" > '${sessions}/'$$.json
}
at
echo claude-started
while IFS= read -r line; do
  case "$line" in
    /exit) exit 0 ;;
    /clear) current='${cleared}'; printf '{"type":"mode"}\n' >> '${projects}/'"$current".jsonl; at ;;
    /resume) current="$first"; at ;;
    *)
      printf '{"type":"user","cwd":"%s","message":{"role":"user","content":"%s"}}\n{"type":"system","subtype":"turn_duration"}\n' "$PWD" "$line" >> '${projects}/'"$current".jsonl ;;
  esac
  echo "claude-heard-$line"
done
`,
    { mode: 0o755 },
  );
  return file;
}

test("a running agent keeps ONE row as its CLI moves between conversations (FE-31)", async () => {
  const plane = await startStubPlane({ projects });
  plane.setBoard("ws-alpha", board);
  plane.setBoard("ws-beta", board);
  const { profile, home, repo } = await seedProfile(plane.origin);
  const agentHome = join(profile, "agent-home");
  // As on a machine that has run both here before: their folders exist,
  // today's Codex day does not yet.
  await mkdir(join(agentHome, ".codex", "sessions", "2026", "09", "27"), {
    recursive: true,
  });
  await mkdir(join(agentHome, ".claude", "sessions"), { recursive: true });
  await mkdir(join(agentHome, ".claude", "projects", claudeProjectDir(repo)), {
    recursive: true,
  });
  const codexId = "01a0e5e8-3b95-7df3-a823-000000000abc";
  const cleared = "77777777-2222-4333-8444-555555555555";
  const app = await boot(profile, home, plane.origin, {
    LANEWORK_TEST_AGENT_HOME: agentHome,
    LANEWORK_TERMINAL_AGENTS: "claude,codex",
    LANEWORK_CODEX_BIN: await codexStandIn(profile, agentHome, codexId),
    LANEWORK_CLAUDE_BIN: await claudeStandIn(profile, agentHome, repo, cleared),
  });
  try {
    const page = await app.firstWindow();
    await switchTo(page, "Alpha");
    // One Sessions group now (FE-98): what was Running is told by a row's
    // dot, there while a pty has its conversation.
    const group = sessions(page);
    const type = async (region: string, line: string) => {
      await page
        .getByRole("region", { name: region })
        .locator(".xterm")
        .click();
      await page.keyboard.type(line);
      await page.keyboard.press("Enter");
    };

    // A new Codex: no id until its first prompt writes a rollout — then
    // its row IS that conversation, running, and there is no other.
    await newAgent(page, "codex");
    await expect(
      page
        .getByRole("region", { name: "Codex — New Codex session" })
        .locator(".xterm-rows"),
    ).toContainText("codex-started");
    await type("Codex — New Codex session", "Respond to hello");
    await expect(
      page
        .getByRole("region", { name: "Codex — New Codex session" })
        .locator(".xterm-rows"),
    ).toContainText("codex-heard-Respond to hello");
    await openSessions(page);
    const hello = group.getByRole("button", {
      name: "Open “Respond to hello”",
    });
    await expect(hello).toHaveCount(1);
    await expect(liveDot(hello)).toHaveCount(1);
    await expect(
      group.getByRole("button", { name: "Open new Codex session" }),
    ).toHaveCount(0);

    // A new Claude, asked something: one row, running.
    await newAgent(page, "claude");
    await expect(
      page
        .getByRole("region", { name: "Claude — New Claude session" })
        .locator(".xterm-rows"),
    ).toContainText("claude-started");
    await type("Claude — New Claude session", "Read readme");
    await expect(
      page
        .getByRole("region", { name: "Claude — New Claude session" })
        .locator(".xterm-rows"),
    ).toContainText("claude-heard-Read readme");
    const readme = group.getByRole("button", {
      name: claudeRowName("Read readme"),
    });
    await expect(readme).toHaveCount(1);
    await expect(liveDot(readme)).toHaveCount(1);

    // `/clear`: the agent is on an empty conversation now, and the one it
    // left is a transcript — no longer running.
    await type("Claude — Read readme", "/clear");
    await expect(
      group.getByRole("button", { name: "Open new Claude session" }),
    ).toBeVisible();
    await expect(readme).toHaveCount(1);
    await expect(liveDot(readme)).toHaveCount(0);

    // `/resume` back to it: ONE row again, running — though nothing was
    // written to its transcript.
    await type("Claude — New Claude session", "/resume");
    await expect(liveDot(readme)).toHaveCount(1);
    await expect(
      group.getByRole("button", { name: "Open new Claude session" }),
    ).toHaveCount(0);
    await expect(readme).toHaveCount(1);
  } finally {
    await app.close();
    await plane.close();
    await removeProfile(profile);
  }
});

test("an agent whose CLI cannot start stays on screen to say why — only a clean exit closes it", async () => {
  const plane = await startStubPlane({ projects });
  plane.setBoard("ws-alpha", board);
  plane.setBoard("ws-beta", board);
  const { profile, home } = await seedProfile(plane.origin);
  const app = await boot(profile, home, plane.origin, {
    LANEWORK_TERMINAL_AGENTS: "claude",
    LANEWORK_CLAUDE_BIN: join(profile, "no-such-claude"),
  });
  try {
    const page = await app.firstWindow();
    await switchTo(page, "Alpha");
    await newAgent(page, "claude");
    const view = page.getByRole("region", {
      name: "Claude — New Claude session",
    });
    // The shell's own words, shown rather than held back, and a way on.
    await expect(view.locator(".xterm-rows")).toContainText("no-such-claude");
    await expect(
      titlebar(page).getByText("exited", { exact: true }),
    ).toBeVisible();
    await expect(
      titlebar(page).getByRole("button", { name: "Start again" }),
    ).toBeVisible();
  } finally {
    await app.close();
    await plane.close();
    await removeProfile(profile);
  }
});

test("an Agents row resumes its conversation in the main view, which outlives leaving it — and Stop ends it", async () => {
  const plane = await startStubPlane({ projects });
  plane.setBoard("ws-alpha", board);
  plane.setBoard("ws-beta", board);
  const { profile, home, repo } = await seedProfile(plane.origin);
  const agentHome = join(profile, "agent-home");
  await seedAgentHome(agentHome, repo);
  const app = await boot(profile, home, plane.origin, {
    LANEWORK_TEST_AGENT_HOME: agentHome,
    LANEWORK_TERMINAL_AGENTS: "claude,codex",
    LANEWORK_CLAUDE_BIN: await standIn(profile, "claude", "ran-%s-%s-%s"),
    LANEWORK_CODEX_BIN: await standIn(profile, "codex", "ran-%s-%s-%s"),
  });
  try {
    const page = await app.firstWindow();
    await switchTo(page, "Alpha");
    // The seeded conversations are on the rail once pulled (FE-112).
    await pullAndOpenSessions(page);
    // One Sessions group (FE-98): a row whose conversation a pty runs has a
    // dot under its icon, where it used to move to a Running group. Both
    // CLIs' rows open the chat; a terminal is the row's context menu's
    // (FE-62).
    const group = sessions(page);
    const claudeRow = group.getByRole("button", {
      name: claudeRowName("Flaky login test"),
    });
    const codexRow = group.getByRole("button", {
      name: claudeRowName("Settings page cleanup"),
    });
    await expect(
      group.getByRole("button", { name: CONVERSATION_ROW }),
    ).toHaveCount(2);
    await expect(liveDot(claudeRow)).toHaveCount(0);
    await expect(liveDot(codexRow)).toHaveCount(0);

    await resumeClaudeInTerminal(page, "Flaky login test");
    const claude = page.getByRole("region", {
      name: "Claude — Flaky login test",
    });
    await expect(claude.locator(".xterm-rows")).toContainText(
      `ran-claude---resume-${CLAUDE_ID}`,
    );
    await expect(claudeRow).toHaveAttribute("aria-current", "page");
    // Running now, and only it.
    await expect(liveDot(claudeRow)).toHaveCount(1);
    await expect(liveDot(codexRow)).toHaveCount(0);
    const first = page.url();

    // The terminal panel is its own: no agent tab in it, and a shell opened
    // there leaves the agent where it was (FE-26).
    await menu(app, "terminal-new");
    await expect(tabs(page)).toHaveCount(1);
    await expect(
      tabs(page).first().getByRole("button").first(),
    ).toHaveAccessibleName(/^(sh|zsh|bash) in /);
    await expect(claude).toBeVisible();

    await codexRow.click({ button: "right" });
    await page.getByRole("menuitem", { name: "Open in terminal" }).click();
    const codex = page.getByRole("region", {
      name: "Codex — Settings page cleanup",
    });
    await expect(codex.locator(".xterm-rows")).toContainText(
      `ran-codex-resume-${CODEX_ID}`,
    );

    // Back to Claude: the SAME agent, not a second resume (FE-23/D6), with
    // its screen as it was. Its row goes straight to the tab that runs it
    // (FE-62/D3).
    await claudeRow.click();
    await expect(page).toHaveURL(first);
    await expect(claude.locator(".xterm-rows")).toContainText(
      `ran-claude---resume-${CLAUDE_ID}`,
    );

    // A running row has Stop in its context menu.
    await expect(liveDot(codexRow)).toHaveCount(1);
    await codexRow.click({ button: "right" });
    await expect(page.getByRole("menuitem", { name: "Stop" })).toBeVisible();
    // FE-57/D4: a running conversation cannot be deleted — off in the menu,
    // and refused by main whatever the page sends. Nor removed from Lanework
    // (FE-112): the writes of the tab running it would be read into nothing.
    await expect(
      page.getByRole("menuitem", { name: "Delete transcript…" }),
    ).toHaveAttribute("aria-disabled", "true");
    await expect(
      page.getByRole("menuitem", { name: "Remove from Lanework" }),
    ).toHaveAttribute("aria-disabled", "true");
    await page.keyboard.press("Escape");
    expect(
      await page.evaluate(
        (id) =>
          (
            window as unknown as { desktop: { terminal: DesktopTerminalApi } }
          ).desktop.terminal
            .deleteAgentSession("ws-alpha", "codex", id)
            .then(
              () => "deleted",
              (error: Error) => error.message,
            ),
        CODEX_ID,
      ),
    ).toContain("Stop this conversation before deleting it.");
    expect(
      await page.evaluate(
        (id) =>
          (
            window as unknown as { desktop: { terminal: DesktopTerminalApi } }
          ).desktop.terminal
            .forgetAgentSession("ws-alpha", "codex", id)
            .then(
              () => "removed",
              (error: Error) => error.message,
            ),
        CODEX_ID,
      ),
    ).toContain("Stop this conversation before removing it.");
    // An idle agent's Stop ends it without asking, and its row goes back to
    // a transcript — whose menu has no Stop.
    await codexRow.click({ button: "right" });
    await page.getByRole("menuitem", { name: "Stop" }).click();
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    await expect(liveDot(codexRow)).toHaveCount(0);
    await expect(liveDot(claudeRow)).toHaveCount(1);
    await codexRow.click({ button: "right" });
    await expect(page.getByRole("menuitem", { name: "Pin" })).toBeVisible();
    await expect(page.getByRole("menuitem", { name: "Stop" })).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(claude).toBeVisible();

    // Stop while its transcript is being written: asked first (FE-26/D5).
    await appendFile(
      join(
        agentHome,
        ".claude",
        "projects",
        claudeProjectDir(repo),
        `${CLAUDE_ID}.jsonl`,
      ),
      `${JSON.stringify({ type: "assistant" })}\n`,
    );
    await expect(titlebar(page).getByLabel("Working")).toBeVisible();
    await titlebar(page).getByRole("button", { name: "Stop" }).click();
    const confirm = page.getByRole("alertdialog");
    await expect(confirm).toContainText("while it is working");
    await confirm.getByRole("button", { name: "Stop" }).click();
    // Gone, back to the board; the row (through its chat) resumes it again.
    await expect(claude).toHaveCount(0);
    // ⚠️ Once its turn is closed: the transcript still reads mid-turn after
    // the line above, and a conversation mid-turn cannot go to a terminal
    // (FE-62/D3).
    await appendFile(
      join(
        agentHome,
        ".claude",
        "projects",
        claudeProjectDir(repo),
        `${CLAUDE_ID}.jsonl`,
      ),
      `${JSON.stringify({ type: "system", subtype: "turn_duration" })}\n`,
    );
    await resumeClaudeInTerminal(page, "Flaky login test");
    await expect(page).not.toHaveURL(first);
    await expect(
      page
        .getByRole("region", { name: "Claude — Flaky login test" })
        .locator(".xterm-rows"),
    ).toContainText(`ran-claude---resume-${CLAUDE_ID}`);

    // `/exit` ends the agent, and the SESSION with it (FE-26): no shell
    // prompt left behind, the view closes, and the rail lets go of the row.
    const again = page.getByRole("region", {
      name: "Claude — Flaky login test",
    });
    await again.locator(".xterm").click();
    await page.keyboard.type("/exit");
    await page.keyboard.press("Enter");
    await expect(again).toHaveCount(0);
    await expect(page).toHaveURL(/\/issues/);
    await expect(claudeRow).not.toHaveAttribute("aria-current", "page");
    await expect(liveDot(claudeRow)).toHaveCount(0);

    // Another project has no conversations and no folder: no group at all.
    await switchTo(page, "Beta");
    await expect(group).toHaveCount(0);
  } finally {
    await app.close();
    await plane.close();
    await removeProfile(profile);
  }
});

test("an Agents row is renamed and pinned from its context menu, and spins while its transcript is written", async () => {
  const plane = await startStubPlane({ projects });
  plane.setBoard("ws-alpha", board);
  plane.setBoard("ws-beta", board);
  const { profile, home, repo } = await seedProfile(plane.origin);
  const agentHome = join(profile, "agent-home");
  await seedAgentHome(agentHome, repo);
  const transcript = join(
    agentHome,
    ".claude",
    "projects",
    claudeProjectDir(repo),
    `${CLAUDE_ID}.jsonl`,
  );
  // An hour old: nothing is working when the rail first lists them.
  const old = new Date(Date.now() - 3_600_000);
  await utimes(transcript, old, old);
  const env = {
    LANEWORK_TEST_AGENT_HOME: agentHome,
    LANEWORK_TERMINAL_AGENTS: "claude,codex",
  };
  let app = await boot(profile, home, plane.origin, env);
  try {
    let page = await app.firstWindow();
    await switchTo(page, "Alpha");
    await pullAndOpenSessions(page);
    // One Sessions group (FE-98): a pinned row leads it, with a pin mark,
    // rather than moving to a Pinned group. Claude's row is the one that is
    // not Codex's "Settings page cleanup": its own name changes below.
    const rows = () =>
      sessions(page).getByRole("button", { name: CONVERSATION_ROW });
    const claude = () => rows().filter({ hasNotText: "Settings page cleanup" });
    const pinMark = () => claude().getByLabel("Pinned");
    await expect(claude()).toHaveAccessibleName(
      claudeRowName("Flaky login test"),
    );
    await expect(claude()).not.toHaveAttribute("aria-busy", "true");

    // Rename: Lanework's name, shown on the row.
    await claude().click({ button: "right" });
    await page.getByRole("menuitem", { name: "Rename" }).click();
    const field = page.getByRole("textbox", { name: "Session name" });
    await expect(field).toHaveAttribute("placeholder", "Flaky login test");
    await field.fill("Login fix");
    await page.getByRole("button", { name: "Save" }).click();
    await expect(claude()).toHaveAccessibleName(claudeRowName("Login fix"));

    // Pin: to the top, marked, and kept across a relaunch. (Codex's, newer,
    // leads until then.)
    await expect(pinMark()).toHaveCount(0);
    await expect(rows().first()).not.toHaveAccessibleName(
      claudeRowName("Login fix"),
    );
    await claude().click({ button: "right" });
    await page.getByRole("menuitem", { name: "Pin" }).click();
    await expect(pinMark()).toHaveCount(1);
    await expect(rows().first()).toHaveAccessibleName(
      claudeRowName("Login fix"),
    );
    await expect(rows()).toHaveCount(2);

    await app.close();
    app = await boot(profile, home, plane.origin, env);
    page = await app.firstWindow();
    await switchTo(page, "Alpha");
    // No Pull this time: `lw.db` kept both rows, the name and the pin
    // (FE-112).
    await expect(claude()).toHaveAccessibleName(claudeRowName("Login fix"));
    await expect(pinMark()).toHaveCount(1);
    await expect(rows()).toHaveCount(2);

    // Bookkeeping — what opening a conversation writes — is not work.
    await appendFile(transcript, `${JSON.stringify({ type: "cost-state" })}\n`);
    await page.waitForTimeout(1_000);
    await expect(claude()).not.toHaveAttribute("aria-busy", "true");
    // A prompt opens a turn: it spins, until the turn's closing line.
    await appendFile(
      transcript,
      `${JSON.stringify({ type: "user", message: { content: "Go on" } })}\n`,
    );
    await expect(claude()).toHaveAttribute("aria-busy", "true");
    await appendFile(
      transcript,
      `${JSON.stringify({ type: "system", subtype: "turn_duration" })}\n`,
    );
    await expect(claude()).not.toHaveAttribute("aria-busy", "true");

    // Emptied, the name goes back to the CLI's; Unpin gives up the top.
    await claude().click({ button: "right" });
    await page.getByRole("menuitem", { name: "Rename" }).click();
    await page.getByRole("textbox", { name: "Session name" }).fill("");
    await page.getByRole("button", { name: "Save" }).click();
    // The turn that ended just now is still unseen, so the row says so.
    await expect(claude()).toHaveAccessibleName(
      `${claudeRowName("Flaky login test")}, unread`,
    );
    // Unpin, from the same menu: there are no hover quick actions any more.
    await claude().click({ button: "right" });
    await page.getByRole("menuitem", { name: "Unpin" }).click();
    await expect(pinMark()).toHaveCount(0);
    await expect(rows()).toHaveCount(2);
  } finally {
    await app.close();
    await plane.close();
    await removeProfile(profile);
  }
});

test("FE-57: an Agents row's transcript is deleted for good from its context menu", async () => {
  const plane = await startStubPlane({ projects });
  plane.setBoard("ws-alpha", board);
  plane.setBoard("ws-beta", board);
  const { profile, home, repo } = await seedProfile(plane.origin);
  const agentHome = join(profile, "agent-home");
  await seedAgentHome(agentHome, repo);
  const claudeDir = join(
    agentHome,
    ".claude",
    "projects",
    claudeProjectDir(repo),
  );
  // Its sub-agents and tool results live in a folder named after it.
  await mkdir(join(claudeDir, CLAUDE_ID, "subagents"), { recursive: true });
  await writeFile(join(claudeDir, CLAUDE_ID, "subagents", "x.jsonl"), "{}\n");
  const codexDay = join(agentHome, ".codex", "sessions", "2026", "09", "26");
  const gone = (path: string) =>
    stat(path).then(
      () => false,
      () => true,
    );
  const app = await boot(profile, home, plane.origin, {
    LANEWORK_TEST_AGENT_HOME: agentHome,
    LANEWORK_TERMINAL_AGENTS: "claude,codex",
  });
  try {
    const page = await app.firstWindow();
    await switchTo(page, "Alpha");
    await pullAndOpenSessions(page);
    // Both CLIs' rows read "Open “…”" now (FE-98): each is found by its
    // conversation's title.
    const rows = sessions(page).getByRole("button", { name: CONVERSATION_ROW });
    const claude = rows.filter({ hasText: "Flaky login test" });
    const codex = rows.filter({ hasText: "Settings page cleanup" });
    await expect(claude).toHaveAccessibleName(
      claudeRowName("Flaky login test"),
    );

    // An id this project does not list is refused by main (FE-57).
    expect(
      await page.evaluate(() =>
        (
          window as unknown as { desktop: { terminal: DesktopTerminalApi } }
        ).desktop.terminal
          .deleteAgentSession(
            "ws-alpha",
            "claude",
            "33333333-2222-4333-8444-555555555555",
          )
          .then(
            () => "deleted",
            (error: Error) => error.message,
          ),
      ),
    ).toContain("not one of this project's");
    expect(
      await gone(join(claudeDir, "33333333-2222-4333-8444-555555555555.jsonl")),
    ).toBe(false);

    // Pinned first, so the mark has to go with it.
    await claude.click({ button: "right" });
    await page.getByRole("menuitem", { name: "Pin" }).click();
    await expect(claude.getByLabel("Pinned")).toBeVisible();

    // Cancel keeps everything. The menu says what goes since FE-112, beside
    // Remove from Lanework, which leaves the transcript.
    await claude.click({ button: "right" });
    await page.getByRole("menuitem", { name: "Delete transcript…" }).click();
    const dialog = page.getByRole("alertdialog");
    await expect(dialog).toContainText(
      "Delete the transcript of “Flaky login test”?",
    );
    await expect(dialog).toContainText("claude --resume");
    await dialog.getByRole("button", { name: "Cancel" }).click();
    expect(await gone(join(claudeDir, `${CLAUDE_ID}.jsonl`))).toBe(false);

    await claude.click({ button: "right" });
    await page.getByRole("menuitem", { name: "Delete transcript…" }).click();
    await dialog
      .getByRole("button", { name: "Delete transcript", exact: true })
      .click();
    await expect(dialog).toBeHidden();
    await expect(claude).toHaveCount(0);
    await expect(sessions(page).getByLabel("Pinned")).toHaveCount(0);
    expect(await gone(join(claudeDir, `${CLAUDE_ID}.jsonl`))).toBe(true);
    expect(await gone(join(claudeDir, CLAUDE_ID))).toBe(true);
    // Its neighbours are not touched.
    expect(
      await gone(join(claudeDir, "33333333-2222-4333-8444-555555555555.jsonl")),
    ).toBe(false);
    // Its row left Lanework's store, the pin with it (FE-112): main lists it
    // no more, and no `agent-sessions.json` holds marks any longer.
    expect(
      (
        await page.evaluate(() =>
          (
            window as unknown as { desktop: { terminal: DesktopTerminalApi } }
          ).desktop.terminal.agentSessions("ws-alpha"),
        )
      ).map((session) => session.id),
    ).not.toContain(CLAUDE_ID);
    expect(await gone(join(home, "agent-sessions.json"))).toBe(true);

    // Codex: its rollout, and its lines in Codex's own index (FE-57/D3).
    await codex.click({ button: "right" });
    await page.getByRole("menuitem", { name: "Delete transcript…" }).click();
    await expect(dialog).toContainText("codex resume");
    await dialog
      .getByRole("button", { name: "Delete transcript", exact: true })
      .click();
    await expect(dialog).toBeHidden();
    await expect(codex).toHaveCount(0);
    const left = await readdir(codexDay);
    expect(left.some((name) => name.includes(CODEX_ID))).toBe(false);
    expect(left).toContain("rollout-2026-09-26T08-00-00-elsewhere.jsonl");
    expect(
      await readFile(join(agentHome, ".codex", "session_index.jsonl"), "utf8"),
    ).not.toContain(CODEX_ID);

    // Gone for good: a Pull finds neither again (FE-112).
    await pullSessions(page);
    await expect(rows).toHaveCount(0);
    await expect(sessions(page)).toContainText("No sessions yet");
  } finally {
    await app.close();
    await plane.close();
    await removeProfile(profile);
  }
});

test("a conversation's sub-agents sit under its row — folded until one works (FE-33)", async () => {
  const plane = await startStubPlane({ projects });
  plane.setBoard("ws-alpha", board);
  plane.setBoard("ws-beta", board);
  const { profile, home, repo } = await seedProfile(plane.origin);
  const agentHome = join(profile, "agent-home");
  await seedAgentHome(agentHome, repo);
  await seedSubagents(agentHome, repo);
  const claudeDir = join(
    agentHome,
    ".claude",
    "projects",
    claudeProjectDir(repo),
  );
  const subagents = join(claudeDir, CLAUDE_ID, "subagents");
  // An hour old, all of Claude's: nothing of it is going at first.
  const old = Date.now() / 1000 - 3_600;
  await utimes(join(claudeDir, `${CLAUDE_ID}.jsonl`), old, old);
  for (const [name, age] of [
    ["done", 180],
    ["handback", 120],
    ["going", 60],
  ] as const)
    await utimes(join(subagents, `agent-${name}.jsonl`), old - age, old - age);
  const app = await boot(profile, home, plane.origin, {
    LANEWORK_TEST_AGENT_HOME: agentHome,
    LANEWORK_TERMINAL_AGENTS: "claude,codex",
    LANEWORK_CLAUDE_BIN: await standIn(profile, "claude", "ran-%s-%s-%s"),
    LANEWORK_CODEX_BIN: await standIn(profile, "codex", "ran-%s-%s-%s"),
  });
  const line = (value: unknown) => `${JSON.stringify(value)}\n`;
  try {
    const page = await app.firstWindow();
    await switchTo(page, "Alpha");
    await pullAndOpenSessions(page);
    const group = sessions(page);
    const claudeRow = page.getByRole("button", {
      name: claudeRowName("Flaky login test"),
    });
    const subRows = (parent: string) =>
      page.getByRole("button", { name: `a sub-agent of “${parent}”` });
    // Codex's guardian is a row nowhere, and its spawned thread no row of
    // its own (FE-33/D1).
    await expect(
      group.getByRole("button", { name: CONVERSATION_ROW }),
    ).toHaveCount(2);
    // The spawned thread is going: its conversation shows it unasked (D2).
    const gibbs = subRows("Settings page cleanup");
    await expect(gibbs).toHaveAccessibleName(/^Gibbs: social card,/);
    await expect(gibbs).toHaveAttribute("aria-busy", "true");

    // Claude's are all done: folded, and counted — by the chevron that
    // unfolds them, in its tooltip (the count beside the age is gone).
    const fold = page.getByRole("button", {
      name: /^(Show|Hide) 3 sub-agents$/,
    });
    await expect(subRows("Flaky login test")).toHaveCount(0);
    await expect(fold).toHaveAttribute("title", "3 sub-agents");
    await claudeRow.hover();
    await page.getByRole("button", { name: "Show 3 sub-agents" }).click();
    await expect(
      page.getByRole("button", { name: "Hide 3 sub-agents" }),
    ).toHaveAttribute("aria-expanded", "true");
    // Newest first, each by what it was asked to do (D3, D4).
    await expect(subRows("Flaky login test")).toHaveText([
      /Count the tests/,
      /Find specs/,
      /Map the rail code/,
    ]);

    // One goes again: it spins, and comes to the top.
    const mapped = subRows("Flaky login test").filter({
      hasText: "Map the rail code",
    });
    // ⚠️ Written AGAIN until it is seen: the watcher takes a moment to start.
    await expect(async () => {
      await appendFile(
        join(subagents, "agent-done.jsonl"),
        line({ type: "user", isSidechain: true, message: { content: "More" } }),
      );
      await expect(mapped).toHaveAttribute("aria-busy", "true", {
        timeout: 1_500,
      });
    }).toPass({ timeout: 15_000 });
    await expect(subRows("Flaky login test").first()).toContainText(
      "Map the rail code",
    );
    await expect(fold).toHaveAttribute("title", "3 sub-agents, 1 working");
    await appendFile(
      join(subagents, "agent-done.jsonl"),
      line({
        type: "assistant",
        isSidechain: true,
        message: { stop_reason: "end_turn", content: [] },
      }),
    );
    await expect(mapped).not.toHaveAttribute("aria-busy", "true");
    await expect(fold).toHaveAttribute("title", "3 sub-agents");

    // One just spawned: listed once it writes, going — and a fourth folds
    // the oldest away (D4). Its conversation calls it first, as Claude does:
    // since FE-112 the row is read from the store, which takes in a
    // conversation's sub-agents when its own transcript moves or works.
    await appendFile(
      join(claudeDir, `${CLAUDE_ID}.jsonl`),
      line({ type: "user", message: { content: "Probe it" } }) +
        line({
          type: "assistant",
          message: {
            stop_reason: "tool_use",
            content: [
              {
                type: "tool_use",
                id: "toolu_fresh",
                name: "Agent",
                input: { description: "Fresh probe", subagent_type: "Explore" },
              },
            ],
          },
        }),
    );
    await writeFile(
      join(subagents, "agent-fresh.meta.json"),
      JSON.stringify({ agentType: "Explore", description: "Fresh probe" }),
    );
    await appendFile(
      join(subagents, "agent-fresh.jsonl"),
      line({ type: "user", isSidechain: true, message: { content: "Look" } }),
    );
    await expect(subRows("Flaky login test").first()).toContainText(
      "Fresh probe",
    );
    await expect(subRows("Flaky login test").first()).toHaveAttribute(
      "aria-busy",
      "true",
    );
    await expect(subRows("Flaky login test")).toHaveCount(3);
    await page.getByRole("button", { name: "Show 1 more" }).click();
    await expect(subRows("Flaky login test")).toHaveCount(4);
    // A click opens its transcript now, not its conversation (FE-35/D9):
    // see the FE-35 case below.
  } finally {
    await app.close();
    await plane.close();
    await removeProfile(profile);
  }
});

test("FE-35: a sub-agent's row opens its transcript read-only, drawn as a chat — prompt, tool calls, report — starts no agent, follows it live, and links back to its conversation", async () => {
  const plane = await startStubPlane({ projects });
  plane.setBoard("ws-alpha", board);
  plane.setBoard("ws-beta", board);
  const { profile, home, repo } = await seedProfile(plane.origin);
  const agentHome = join(profile, "agent-home");
  await seedAgentHome(agentHome, repo);
  await seedSubagents(agentHome, repo);
  const going = join(
    agentHome,
    ".claude",
    "projects",
    claudeProjectDir(repo),
    CLAUDE_ID,
    "subagents",
    "agent-going.jsonl",
  );
  const app = await boot(profile, home, plane.origin, {
    LANEWORK_TEST_AGENT_HOME: agentHome,
    LANEWORK_TERMINAL_AGENTS: "claude,codex",
    LANEWORK_CLAUDE_BIN: await standIn(profile, "claude", "ran-%s-%s-%s"),
    LANEWORK_CODEX_BIN: await standIn(profile, "codex", "ran-%s-%s-%s"),
  });
  const line = (value: unknown) => `${JSON.stringify(value)}\n`;
  try {
    const page = await app.firstWindow();
    await switchTo(page, "Alpha");
    await pullAndOpenSessions(page);
    const subRows = page.getByRole("button", {
      name: "a sub-agent of “Flaky login test”",
    });
    // `going` is going, so Claude's sub-agents show unasked (FE-33/D2).
    const mapped = subRows.filter({ hasText: "Map the rail code" });
    await expect(mapped).toHaveAccessibleName(/Open its transcript$/);
    await mapped.click();

    const viewer = page.getByRole("region", {
      name: "Sub-agent — Map the rail code",
    });
    await expect(
      titlebar(page).getByRole("heading", { name: "Map the rail code" }),
    ).toBeVisible();
    // The foot: how it went, then what ran it, each read with what it is.
    const facts = viewer.getByTestId("subagent-meta");
    await expect(facts.getByRole("term")).toHaveText([
      "Status",
      "Ran for",
      "Tool calls",
      "Agent type",
      "Model",
    ]);
    await expect(facts.getByRole("definition")).toHaveText([
      "Done",
      "1m 8s",
      "2 tools",
      "Explore",
      "Haiku 4.5",
    ]);
    // A chat's own turns: what it was asked as the bubble, its calls folded
    // into one row, its report as its words.
    await expect(viewer.locator('[data-turn="prompt"]')).toContainText(
      "Map the rail",
    );
    await expect(viewer).toContainText("The rail is mapped.");
    const calls = viewer.getByRole("listitem");
    await expect(calls).toHaveCount(0);
    await viewer.getByRole("button", { name: /read nav\.tsx/i }).click();
    await expect(calls).toHaveCount(2);
    await expect(calls.nth(0)).toContainText('"subagents" src');
    await expect(calls.nth(1)).toContainText("src/nav.tsx");
    // Opened, a call shows its input and what it answered, as in any chat.
    await calls.nth(1).getByRole("button").first().click();
    await expect(calls.nth(1).locator("pre").first()).toContainText(
      '"offset": 410',
    );
    await expect(calls.nth(1)).toContainText("File does not exist");

    // The row it opened from is marked; nothing was started (FE-35/V4).
    await expect(mapped).toHaveAttribute("aria-current", "page");
    expect(
      await page.evaluate(() =>
        (
          window as unknown as { desktop: { terminal: DesktopTerminalApi } }
        ).desktop.terminal.list("ws-alpha"),
      ),
    ).toEqual([]);

    // One still going: working, and read again as it writes — no polling,
    // its own writes (FE-35/D11).
    const counting = subRows.filter({ hasText: "Count the tests" });
    await counting.click();
    const live = page.getByRole("region", {
      name: "Sub-agent — Count the tests",
    });
    await expect(
      titlebar(page).getByRole("img", { name: "Working" }),
    ).toBeVisible();
    await expect(counting).toHaveAttribute("aria-current", "page");
    await expect(mapped).not.toHaveAttribute("aria-current", "page");
    // At work its calls are one line, closed until the reader opens it.
    const liveCalls = live.getByRole("listitem");
    await expect(liveCalls).toHaveCount(0);
    await live.getByRole("button", { name: /^Working/ }).click();
    await expect(liveCalls).toHaveCount(1);
    // ⚠️ Written AGAIN until it is seen: the watcher takes a moment to start.
    await expect(async () => {
      await appendFile(
        going,
        line({
          type: "assistant",
          isSidechain: true,
          message: {
            stop_reason: "tool_use",
            content: [
              {
                type: "tool_use",
                id: "toolu_count",
                name: "Bash",
                input: { command: "bun test --list | wc -l" },
              },
            ],
          },
        }),
      );
      await expect(liveCalls.nth(1)).toContainText(/Running\s*bun/, {
        timeout: 1_500,
      });
    }).toPass({ timeout: 15_000 });
    await appendFile(
      going,
      line({
        type: "user",
        isSidechain: true,
        message: {
          content: [{ type: "tool_result", tool_use_id: "toolu_count" }],
        },
      }),
    );
    await appendFile(
      going,
      line({
        type: "assistant",
        isSidechain: true,
        message: {
          stop_reason: "end_turn",
          content: [{ type: "text", text: "There are 42 tests." }],
        },
      }),
    );
    await expect(live).toContainText("There are 42 tests.");
    await expect(
      titlebar(page).getByRole("img", { name: "Working" }),
    ).toHaveCount(0);

    // Back is the router's: the transcript before it.
    await page.goBack();
    await expect(viewer).toBeVisible();

    // Its conversation is a link away (D9): its chat, as its row opens it,
    // since no terminal runs it (FE-62) — and still nothing is started.
    await titlebar(page)
      .getByRole("button", {
        name: "Back to its conversation, “Flaky login test”, in Claude",
      })
      .click();
    await expect(page).toHaveURL(new RegExp(`/agents/chat/${CLAUDE_ID}$`));
    expect(
      await page.evaluate(() =>
        (
          window as unknown as { desktop: { terminal: DesktopTerminalApi } }
        ).desktop.terminal.list("ws-alpha"),
      ),
    ).toEqual([]);
    await expect(
      page.getByRole("button", { name: claudeRowName("Flaky login test") }),
    ).toHaveAttribute("aria-current", "page");
  } finally {
    await app.close();
    await plane.close();
    await removeProfile(profile);
  }
});

test("FE-38: an agent's view shows its conversation's numbers and Claude's recap, and follows its writes — a row's tooltip reads them too", async () => {
  const plane = await startStubPlane({ projects });
  plane.setBoard("ws-alpha", board);
  plane.setBoard("ws-beta", board);
  const { profile, home, repo } = await seedProfile(plane.origin);
  const agentHome = join(profile, "agent-home");
  await seedAgentHome(agentHome, repo);
  await seedAgentFacts(agentHome, repo);
  const transcript = join(
    agentHome,
    ".claude",
    "projects",
    claudeProjectDir(repo),
    `${CLAUDE_ID}.jsonl`,
  );
  const app = await boot(profile, home, plane.origin, {
    LANEWORK_TEST_AGENT_HOME: agentHome,
    LANEWORK_TERMINAL_AGENTS: "claude,codex",
    LANEWORK_CLAUDE_BIN: await standIn(profile, "claude", "ran-%s-%s-%s"),
    LANEWORK_CODEX_BIN: await standIn(profile, "codex", "ran-%s-%s-%s"),
  });
  const line = (value: unknown) => `${JSON.stringify(value)}\n`;
  try {
    const page = await app.firstWindow();
    await switchTo(page, "Alpha");
    await pullAndOpenSessions(page);

    // A row's hover card has its context once it is hovered — read then, and
    // not before (FE-38/D5). It took the place of the row's tooltip.
    const codexRow = page.getByRole("button", {
      name: claudeRowName("Settings page cleanup"),
    });
    const card = page.locator('[data-slot="preview-card-content"]');
    await expect(card).toHaveCount(0);
    // ⚠️ Hovered again until it opens: the rail lists again after the Pull,
    // and a hover that lands on a row being redrawn is not seen.
    await expect(async () => {
      await page.mouse.move(0, 0);
      await codexRow.hover();
      await expect(card).toContainText("Settings page cleanup", {
        timeout: 2_000,
      });
    }).toPass({ timeout: 15_000 });
    await expect(card).toContainText(/34%\s*88k \//);
    // Off the row again, so the card does not cover what comes next.
    await page.mouse.move(0, 0);

    await resumeClaudeInTerminal(page, "Flaky login test");
    const claude = page.getByRole("region", {
      name: "Claude — Flaky login test",
    });
    // In the header's row: how long it ran, by its icon (D1).
    const facts = titlebar(page).getByTestId("agent-facts");
    await expect(facts.getByRole("term")).toHaveText(["Run time"]);
    await expect(facts.getByRole("definition")).toHaveText(["4m 12s"]);
    // Claude's own count of its lines is inside Changes.
    await titlebar(page).getByTestId("agent-changes").click();
    await expect(page.locator('[data-slot="popover-content"]')).toContainText(
      "+120 −8",
    );
    await page.keyboard.press("Escape");
    // The model names it, its ring how full the context is: Claude's window
    // taken from the model, 1M (D2).
    const model = titlebar(page).getByTestId("agent-model");
    await expect(model).toHaveText("Opus 5.5");
    await expect(model).toHaveAccessibleName(
      "Opus 5.5, context 14% full. Show its usage",
    );
    await model.click();
    const claudeUsage = page.getByTestId("model-facts");
    await expect(claudeUsage.getByRole("term")).toHaveText([
      "Model",
      "Cost",
      "Tokens in and out",
      "Context",
    ]);
    const values = claudeUsage.getByRole("definition");
    await expect(values).toHaveText([
      "Opus 5.5",
      "≈ $0.73",
      "141k in, 4k out",
      "142k (14%)",
    ]);
    // The cost says what it is: an estimate, sub-agents in it (V5).
    // The value is above; the note is the row's tooltip.
    await claudeUsage.getByRole("term").filter({ hasText: "Cost" }).hover();
    await expect(
      page.locator('[data-slot="tooltip-content"]').filter({
        hasText: /^An estimate at API prices.*sub-agents\./,
      }),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    // Claude's newer recap, one line until opened (D4).
    const recap = claude.getByRole("region", { name: "Recap" });
    await expect(recap).toContainText(
      "Fixed the flaky login test; the retry is next.",
    );
    const opener = recap.getByRole("button", { name: "Recap" });
    await expect(opener).toHaveAttribute("aria-expanded", "false");
    await opener.click();
    await expect(opener).toHaveAttribute("aria-expanded", "true");

    // A turn written after Claude last saved: the context and tokens follow
    // it, no polling; the saved cost is marked as lagging.
    await model.click();
    await appendFile(
      transcript,
      line({ type: "user", message: { content: "And the retry?" } }),
    );
    const turn = line({
      type: "assistant",
      message: {
        id: "msg_fourth",
        model: "claude-opus-5-5",
        stop_reason: "end_turn",
        usage: {
          input_tokens: 1,
          cache_read_input_tokens: 152_000,
          cache_creation_input_tokens: 0,
          output_tokens: 300,
        },
        content: [{ type: "text", text: "On it." }],
      },
    });
    // ⚠️ Written AGAIN until it is seen: the watcher takes a moment to
    // start. One answer however often: its id is counted once.
    await expect(async () => {
      await appendFile(transcript, turn);
      await expect(values.nth(3)).toHaveText("152k (15%)", {
        timeout: 1_500,
      });
    }).toPass({ timeout: 15_000 });
    await expect(values.nth(1)).toHaveText("≈ $0.73+");
    await expect(values.nth(2)).toHaveText("293k in, 4.3k out");
    // Saved again: the new totals, current.
    await appendFile(
      transcript,
      line({ type: "system", subtype: "turn_duration" }) +
        line({
          type: "cost-state",
          totalCostUSD: 0.91,
          totalLinesAdded: 130,
          totalLinesRemoved: 9,
          totalDuration: 300_000,
          modelUsage: {
            "claude-opus-5-5": {
              inputTokens: 200,
              outputTokens: 5000,
              cacheReadInputTokens: 150_000,
              cacheCreationInputTokens: 2000,
            },
          },
        }),
    );
    await expect(values).toHaveText([
      "Opus 5.5",
      "≈ $0.91",
      "152k in, 5k out",
      "152k (15%)",
    ]);
    await expect(facts.getByRole("definition")).toHaveText(["5m 0s"]);
    await page.keyboard.press("Escape");

    // Codex: no cost, lines, run time or recap — its context a share of the
    // window it records (D2). In a terminal, from its row's menu: the row
    // itself opens the chat (FE-98).
    await codexRow.click({ button: "right" });
    await page.getByRole("menuitem", { name: "Open in terminal" }).click();
    const codex = page.getByRole("region", {
      name: "Codex — Settings page cleanup",
    });
    await expect(titlebar(page).getByTestId("agent-facts")).toHaveCount(0);
    await titlebar(page).getByTestId("agent-model").click();
    const codexFacts = page.getByTestId("model-facts");
    await expect(codexFacts.getByRole("term")).toHaveText([
      "Model",
      "Tokens in and out",
      "Context",
    ]);
    await expect(codexFacts.getByRole("definition")).toHaveText([
      "gpt-6.1-sol (low)",
      "1.8M in, 17.3k out",
      "88k (34%)",
    ]);
    await page.keyboard.press("Escape");
    await expect(codex.getByRole("region", { name: "Recap" })).toHaveCount(0);

    // (Settings → Projects no longer totals the folder's conversations,
    // FE-38/D6: the panel went when Settings was regrouped, f636f38.)
  } finally {
    await app.close();
    await plane.close();
    await removeProfile(profile);
  }
});

test("FE-42: an agent's header counts its background tasks; a shell opens its command and output, an agent its transcript — and the rail lists the shells still running", async () => {
  const plane = await startStubPlane({ projects });
  plane.setBoard("ws-alpha", board);
  plane.setBoard("ws-beta", board);
  const { profile, home, repo } = await seedProfile(plane.origin);
  const agentHome = join(profile, "agent-home");
  await seedAgentHome(agentHome, repo);
  // ⚠️ Under the real temp dir, in a `claude-*` folder: main reads a task's
  // output only at `<temp>/claude-*/…/tasks/` (FE-42/D5).
  const tmp = await realpath(await mkdtemp(join(tmpdir(), "claude-lanew-")));
  await seedBackgroundTasks(agentHome, repo, tmp);
  await endBackgroundTurn(agentHome, repo);
  const app = await boot(profile, home, plane.origin, {
    LANEWORK_TEST_AGENT_HOME: agentHome,
    LANEWORK_TERMINAL_AGENTS: "claude,codex",
    LANEWORK_CLAUDE_BIN: await standIn(profile, "claude", "ran-%s-%s-%s"),
    LANEWORK_CODEX_BIN: await standIn(profile, "codex", "ran-%s-%s-%s"),
  });
  try {
    const page = await app.firstWindow();
    await switchTo(page, "Alpha");
    await pullAndOpenSessions(page);

    // The rail: its running shell and monitor under it, unasked — never the
    // failed shell, and never the agent, which is a sub-agent row (D1).
    const shellRow = page.getByRole("button", {
      name: "Run the gate, a background shell of “Run the gate”. Open its output",
    });
    await expect(shellRow).toBeVisible();
    await expect(
      page.getByRole("button", {
        name: "Watch the log, a background monitor of “Run the gate”. Open its output",
      }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: /^Run the tests, a background/ }),
    ).toHaveCount(0);

    await resumeClaudeInTerminal(page, "Run the gate");
    await expect(
      page.getByRole("region", { name: "Claude — Run the gate" }),
    ).toBeVisible();
    // The header's chip counts the running ones, by kind (D1).
    const chip = titlebar(page).getByTestId("background-tasks");
    await expect(chip).toHaveText("1 shell, 1 monitor");

    // Running first; the finished folded, with how they ended (D2).
    await chip.click();
    await expect(
      page.getByRole("button", { name: "Run the gate, shell, running" }),
    ).toBeVisible();
    const finished = page.getByRole("button", { name: "Finished (2)" });
    await expect(finished).toHaveAttribute("aria-expanded", "false");
    await expect(
      page.getByRole("button", { name: /^Run the tests, shell, / }),
    ).toHaveCount(0);
    await finished.click();
    await expect(
      page.getByRole("button", { name: /^Run the tests, shell, / }),
    ).toContainText("failed, exit 1");

    // A shell opens its own page: the command, then its output (D3).
    await page
      .getByRole("button", { name: "Run the gate, shell, running" })
      .click();
    const task = page.getByRole("region", {
      name: "Background task — Run the gate",
    });
    await expect(
      titlebar(page).getByRole("heading", { name: "Run the gate" }),
    ).toBeVisible();
    await expect(task.getByRole("region", { name: "Command" })).toContainText(
      "bun run gate",
    );
    const output = task.getByTestId("task-output");
    await expect(output).toContainText("running e2e…");
    // Escape codes stripped: the text, not the colours.
    await expect(output).not.toContainText("[32m");
    await expect(task.getByTestId("task-meta")).toContainText("running");
    await expect(shellRow).toHaveAttribute("aria-current", "page");

    // An agent opens its transcript in the sub-agent viewer.
    await page.goBack();
    await expect(chip).toBeVisible();
    await chip.click();
    await page.getByRole("button", { name: "Finished (2)" }).click();
    await page
      .getByRole("button", { name: "Explore the views, agent, completed" })
      .click();
    await expect(
      page.getByRole("region", { name: "Sub-agent — Explore the views" }),
    ).toBeVisible();
  } finally {
    await app.close();
    await plane.close();
    await removeProfile(profile);
    await rm(tmp, { recursive: true, force: true });
  }
});

test("FE-43: shell Stop confirms all entry points, cancels safely, reports races and errors, and re-reads killed state", async () => {
  const plane = await startStubPlane({ projects });
  plane.setBoard("ws-alpha", board);
  plane.setBoard("ws-beta", board);
  const { profile, home, repo } = await seedProfile(plane.origin);
  const agentHome = join(profile, "agent-home");
  await seedAgentHome(agentHome, repo);
  const tmp = await realpath(await mkdtemp(join(tmpdir(), "claude-lanew-")));
  await seedBackgroundTasks(agentHome, repo, tmp);
  await endBackgroundTurn(agentHome, repo);
  const app = await boot(profile, home, plane.origin, {
    LANEWORK_TEST_AGENT_HOME: agentHome,
    LANEWORK_TERMINAL_AGENTS: "claude,codex",
    LANEWORK_CLAUDE_BIN: await standIn(profile, "claude", "ran-%s-%s-%s"),
  });
  try {
    const page = await app.firstWindow();
    await switchTo(page, "Alpha");
    await pullAndOpenSessions(page);
    const seeded = await page.evaluate(
      async (conversation) =>
        (
          window as unknown as { desktop: { terminal: DesktopTerminalApi } }
        ).desktop.terminal.agentBackgroundTasks("alpha", conversation),
      CLAUDE_BG_ID,
    );
    await app.evaluate(({ ipcMain }, tasks) => {
      const state = { calls: [] as string[][], mode: "zero", tasks };
      (
        globalThis as typeof globalThis & { stopFixture: typeof state }
      ).stopFixture = state;
      ipcMain.removeHandler("terminal:agent-background-tasks");
      ipcMain.handle("terminal:agent-background-tasks", () => state.tasks);
      ipcMain.removeHandler("terminal:agent-stop-task");
      ipcMain.handle("terminal:agent-stop-task", (_event, ...ids: string[]) => {
        state.calls.push(ids);
        if (state.mode === "error")
          throw new Error("Process inspection failed");
        if (state.mode === "zero") return { stopped: 0 };
        state.tasks = state.tasks.map((task) =>
          task.id === ids[2]
            ? { ...task, status: "killed", endedAt: new Date().toISOString() }
            : task,
        );
        return { stopped: 1 };
      });
    }, seeded);
    const calls = () =>
      app.evaluate(
        () =>
          (
            globalThis as typeof globalThis & {
              stopFixture: { calls: string[][] };
            }
          ).stopFixture.calls,
      );
    const setMode = (mode: string) =>
      app.evaluate((_electron, mode) => {
        (
          globalThis as typeof globalThis & { stopFixture: { mode: string } }
        ).stopFixture.mode = mode;
      }, mode);
    const shellRow = page.getByRole("button", {
      name: "Run the gate, a background shell of “Run the gate”. Open its output",
    });
    await shellRow.click({ button: "right" });
    await page.getByRole("menuitem", { name: "Stop", exact: true }).click();
    const dialog = page.getByRole("alertdialog");
    await expect(dialog).toContainText("bun run gate");
    await dialog.getByRole("button", { name: "Keep it running" }).click();
    expect(await calls()).toEqual([]);

    await resumeClaudeInTerminal(page, "Run the gate");
    const chip = page.getByTestId("background-tasks");
    await chip.click();
    await expect(
      page.getByRole("button", { name: "Stop Watch the log", exact: true }),
    ).toHaveCount(0);
    await page
      .getByRole("button", { name: "Stop Run the gate", exact: true })
      .click();
    await dialog.getByRole("button", { name: "Stop", exact: true }).click();
    await expect(
      page.getByText("That task was no longer running", { exact: true }),
    ).toBeVisible();
    expect(await calls()).toEqual([["ws-alpha", CLAUDE_BG_ID, "bgrun01"]]);
    await page.getByRole("button", { name: "Dismiss notification" }).click();

    await shellRow.click();
    const task = page.getByRole("region", {
      name: "Background task — Run the gate",
    });
    await setMode("error");
    await titlebar(page)
      .getByRole("button", { name: "Stop", exact: true })
      .click();
    await dialog.getByRole("button", { name: "Stop", exact: true }).click();
    await expect(page.getByText(/Process inspection failed/)).toBeVisible();
    await page.getByRole("button", { name: "Dismiss notification" }).click();
    await setMode("success");
    await titlebar(page)
      .getByRole("button", { name: "Stop", exact: true })
      .click();
    await dialog.getByRole("button", { name: "Stop", exact: true }).click();
    await expect(task.getByTestId("task-meta")).toContainText("killed");
    await expect(
      titlebar(page).getByRole("button", { name: "Stop", exact: true }),
    ).toHaveCount(0);
    expect(await calls()).toEqual(
      Array.from({ length: 3 }, () => ["ws-alpha", CLAUDE_BG_ID, "bgrun01"]),
    );
  } finally {
    await app.close();
    await plane.close();
    await removeProfile(profile);
    await rm(tmp, { recursive: true, force: true });
  }
});

test("FE-56: running shells and monitors show their pid, and a found monitor can be stopped", async () => {
  const plane = await startStubPlane({ projects });
  plane.setBoard("ws-alpha", board);
  plane.setBoard("ws-beta", board);
  const { profile, home, repo } = await seedProfile(plane.origin);
  const agentHome = join(profile, "agent-home");
  await seedAgentHome(agentHome, repo);
  const tmp = await realpath(await mkdtemp(join(tmpdir(), "claude-lanew-")));
  await seedBackgroundTasks(agentHome, repo, tmp);
  await endBackgroundTurn(agentHome, repo);
  const app = await boot(profile, home, plane.origin, {
    LANEWORK_TEST_AGENT_HOME: agentHome,
    LANEWORK_TERMINAL_AGENTS: "claude,codex",
    LANEWORK_CLAUDE_BIN: await standIn(profile, "claude", "ran-%s-%s-%s"),
  });
  try {
    const page = await app.firstWindow();
    await switchTo(page, "Alpha");
    await pullAndOpenSessions(page);
    const seeded = await page.evaluate(
      async (conversation) =>
        (
          window as unknown as { desktop: { terminal: DesktopTerminalApi } }
        ).desktop.terminal.agentBackgroundTasks("alpha", conversation),
      CLAUDE_BG_ID,
    );
    // The shell and monitor run as groups 4242 and 4343; the agent is
    // running too, inside its CLI — no pid of its own (FE-56/D2).
    const tasks = seeded.map((task) =>
      task.id === "bgrun01"
        ? { ...task, pid: 4242 }
        : task.id === "bgmon01"
          ? { ...task, pid: 4343 }
          : task.id === "agbg01"
            ? { ...task, status: "running", endedAt: null }
            : task,
    );
    await app.evaluate(({ ipcMain }, tasks) => {
      const state = { calls: [] as string[][], tasks };
      (
        globalThis as typeof globalThis & { stopFixture: typeof state }
      ).stopFixture = state;
      ipcMain.removeHandler("terminal:agent-background-tasks");
      ipcMain.handle("terminal:agent-background-tasks", () => state.tasks);
      ipcMain.removeHandler("terminal:agent-stop-task");
      ipcMain.handle("terminal:agent-stop-task", (_event, ...ids: string[]) => {
        state.calls.push(ids);
        state.tasks = state.tasks.map((task) =>
          task.id === ids[2]
            ? {
                ...task,
                status: "killed",
                pid: null,
                endedAt: new Date().toISOString(),
              }
            : task,
        );
        return { stopped: 2 };
      });
    }, tasks);

    await resumeClaudeInTerminal(page, "Run the gate");
    await page.getByTestId("background-tasks").click();
    const row = (name: string) =>
      page.getByRole("button", { name, exact: true });
    await expect(row("Run the gate, shell, running")).toContainText("pid 4242");
    await expect(row("Watch the log, monitor, running")).toContainText(
      "pid 4343",
    );
    await expect(row("Explore the views, agent, running")).not.toContainText(
      "pid",
    );

    await page
      .getByRole("button", { name: "Stop Watch the log", exact: true })
      .click();
    const dialog = page.getByRole("alertdialog");
    await expect(dialog).toContainText("tail -f log");
    await expect(dialog).toContainText("process group 4343");
    await dialog.getByRole("button", { name: "Stop", exact: true }).click();
    await expect
      .poll(() =>
        app.evaluate(
          () =>
            (
              globalThis as typeof globalThis & {
                stopFixture: { calls: string[][] };
              }
            ).stopFixture.calls,
        ),
      )
      .toEqual([["ws-alpha", CLAUDE_BG_ID, "bgmon01"]]);

    // The shell's page: its pid in the header, ready to copy.
    await page
      .getByRole("button", {
        name: "Run the gate, a background shell of “Run the gate”. Open its output",
      })
      .click();
    await expect(
      page.getByRole("region", {
        name: "Background task — Run the gate",
      }),
    ).toBeVisible();
    await expect(
      titlebar(page).getByRole("button", {
        name: "Copy pid 4242",
        exact: true,
      }),
    ).toBeVisible();
  } finally {
    await app.close();
    await plane.close();
    await removeProfile(profile);
    await rm(tmp, { recursive: true, force: true });
  }
});

/** Drag the terminal's handle by `dy` pixels (up is negative). */
async function dragHandle(page: Page, dy: number) {
  const box = await page
    .getByRole("separator", { name: "Resize terminal" })
    .boundingBox();
  if (!box) throw new Error("no terminal handle");
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y + dy, { steps: 8 });
  await page.mouse.up();
}

const height = async (page: Page) =>
  (await panel(page).boundingBox())?.height ?? 0;

test("the panel opens tall, and at the height it was dragged to — after a hide and a relaunch too", async () => {
  const plane = await startStubPlane({ projects });
  plane.setBoard("ws-alpha", board);
  plane.setBoard("ws-beta", board);
  const { profile, home } = await seedProfile(plane.origin);
  let app = await boot(profile, home, plane.origin);
  try {
    let page = await app.firstWindow();
    await switchTo(page, "Alpha");
    await menu(app, "terminal-new");
    await expect(tabs(page)).toHaveCount(1);
    // The first time: 40% of the column, not the 96px minimum. The column is
    // the page's card, the page and the panel in it: not the window's whole
    // height.
    const column =
      (await page.locator('[id="lanework:terminal"]').boundingBox())?.height ??
      0;
    const opened = await height(page);
    expect(opened / column).toBeGreaterThan(0.36);
    expect(opened / column).toBeLessThan(0.44);

    await dragHandle(page, -120);
    await expect.poll(() => height(page)).toBeGreaterThan(opened + 80);
    const dragged = await height(page);
    const near = async () => {
      await expect.poll(() => height(page)).toBeGreaterThan(dragged - 8);
      expect(await height(page)).toBeLessThan(dragged + 8);
    };

    // Hidden, then shown again: the dragged height.
    await panel(page).getByRole("button", { name: "Hide terminal" }).click();
    await expect(panel(page)).toHaveCount(0);
    await reopenTerminalPanel(app, page);
    await near();

    // ⚠️ Hidden BEFORE the relaunch. A panel that starts collapsed has no size
    // of its own to go back to, and this is where it used to open at 96px.
    await panel(page).getByRole("button", { name: "Hide terminal" }).click();
    await expect(panel(page)).toHaveCount(0);
    await app.close();

    app = await boot(profile, home, plane.origin);
    page = await app.firstWindow();
    await expect(
      page.getByRole("button", { name: "Switch project — currently Alpha" }),
    ).toBeVisible();
    await menu(app, "terminal-new");
    await expect(tabs(page)).toHaveCount(1);
    await near();

    // Dragged shut past its minimum: a hide, not a close — and the height it
    // had is still the one it opens at.
    await dragHandle(page, dragged + 80);
    await expect(panel(page)).toHaveCount(0);
    expect(await shells(page)).toHaveLength(1);
    await reopenTerminalPanel(app, page);
    await near();
  } finally {
    await app.close();
    await plane.close();
    await removeProfile(profile);
  }
});

test("a card an agent is working on carries its spinner, on the board and in the issue, until the turn closes (FE-27)", async () => {
  const plane = await startStubPlane({ projects });
  plane.setBoard("ws-alpha", {
    columns: [{ key: "todo", name: "To-Do", role: "start" }],
    cards: [
      {
        id: "card-1",
        revision: 1,
        title: "Show who is working",
        body: "",
        columnKey: "todo",
        categoryKey: "frontend",
        taskId: "FE-01",
        priority: "medium",
        tags: [],
        rank: "V",
        createdAt: null,
        updatedAt: null,
        checklist: [],
      },
      {
        id: "card-2",
        revision: 1,
        title: "Nobody on this one",
        body: "",
        columnKey: "todo",
        categoryKey: "frontend",
        taskId: "FE-02",
        priority: "medium",
        tags: [],
        rank: "W",
        createdAt: null,
        updatedAt: null,
        checklist: [],
      },
    ],
  });
  plane.setBoard("ws-beta", board);
  const { profile, home, repo } = await seedProfile(plane.origin);
  const agentHome = join(profile, "agent-home");
  await seedAgentHome(agentHome, repo);
  const transcript = join(
    agentHome,
    ".claude",
    "projects",
    claudeProjectDir(repo),
    `${CLAUDE_ID}.jsonl`,
  );
  const old = new Date(Date.now() - 3_600_000);
  await utimes(transcript, old, old);
  const line = (value: unknown) => `${JSON.stringify(value)}\n`;
  const app = await boot(profile, home, plane.origin, {
    LANEWORK_TEST_AGENT_HOME: agentHome,
    LANEWORK_TERMINAL_AGENTS: "claude,codex",
  });
  try {
    const page = await app.firstWindow();
    await switchTo(page, "Alpha");
    await pullAndOpenSessions(page);
    // A project opens on its Assistant since FE-206 (17d131f).
    await toBoard(page);
    const working = issueRow(page, "Show who is working");
    await expect(working).toHaveCount(1);
    await expect(issueRow(page, "Nobody on this one")).toHaveCount(1);
    const marks = page.locator("[data-card-agents]");
    await expect(marks).toHaveCount(0);

    // A turn that named FE-01 — on THIS board — marks that card, and only it.
    await appendFile(
      transcript,
      line({ type: "user", message: { content: "Pick up FE-01" } }) +
        line({
          type: "assistant",
          message: {
            stop_reason: "tool_use",
            content: [
              {
                type: "tool_use",
                name: "mcp__lanework__set_status",
                input: {
                  board_id: "ws-alpha",
                  card: "FE-01",
                  status: "processing",
                },
              },
            ],
          },
        }),
    );
    await expect(working.locator("[data-card-agents]")).toHaveCount(1);
    await expect(marks).toHaveCount(1);
    // In the status icon's place, and said in the row link's name.
    await expect(working.getByRole("link")).toHaveAccessibleName(
      /Claude working: Flaky login test/,
    );

    // The issue says who, and a click opens that agent.
    await working.getByRole("link").click();
    await expect(
      page.getByRole("button", {
        name: "Open Claude working: Flaky login test",
      }),
    ).toBeVisible();

    // The turn closes: the line goes with it.
    await appendFile(
      transcript,
      line({ type: "system", subtype: "turn_duration" }),
    );
    await expect(
      page.getByRole("button", { name: /^Open Claude working/ }),
    ).toHaveCount(0);
  } finally {
    await app.close();
    await plane.close();
    await removeProfile(profile);
  }
});

test("an agent on another machine marks its card too, and this machine's own is not shown twice (BE-16)", async () => {
  const plane = await startStubPlane({ projects });
  const card = (
    id: string,
    taskId: string,
    title: string,
    rank: string,
  ): StubCard => ({
    id,
    revision: 1,
    title,
    body: "",
    columnKey: "todo",
    categoryKey: "frontend",
    taskId,
    priority: "medium",
    tags: [],
    rank,
    createdAt: null,
    updatedAt: null,
    checklist: [],
  });
  plane.setBoard("ws-alpha", {
    columns: [{ key: "todo", name: "To-Do", role: "start" }],
    members: [
      { userId: "test-user", name: "Viewer", role: "owner" },
      { userId: "u-decio", name: "Decio", role: "member" },
    ],
    cards: [
      card("card-1", "FE-01", "Show who is working", "V"),
      card("card-2", "FE-02", "Decio is on this one", "W"),
    ],
  });
  plane.setBoard("ws-beta", board);
  const now = new Date().toISOString();
  plane.setPresence("ws-alpha", [
    // Somebody else's agent, on another machine.
    {
      workItemId: "card-2",
      userId: "u-decio",
      agent: "claude-code",
      lastSeenAt: now,
    },
    // The signed-in user's own Claude, over OAuth — the service's copy of the
    // local session the transcript below puts on FE-01.
    {
      workItemId: "card-1",
      userId: "test-user",
      agent: "claude-code",
      lastSeenAt: now,
    },
  ]);
  const { profile, home, repo } = await seedProfile(plane.origin);
  const agentHome = join(profile, "agent-home");
  await seedAgentHome(agentHome, repo);
  const transcript = join(
    agentHome,
    ".claude",
    "projects",
    claudeProjectDir(repo),
    `${CLAUDE_ID}.jsonl`,
  );
  const line = (value: unknown) => `${JSON.stringify(value)}\n`;
  await appendFile(
    transcript,
    line({ type: "user", message: { content: "Pick up FE-01" } }) +
      line({
        type: "assistant",
        message: {
          stop_reason: "tool_use",
          content: [
            {
              type: "tool_use",
              name: "mcp__lanework__get_review",
              input: { board_id: "ws-alpha", card: "FE-01" },
            },
          ],
        },
      }),
  );
  const app = await boot(profile, home, plane.origin, {
    LANEWORK_TEST_AGENT_HOME: agentHome,
    LANEWORK_TERMINAL_AGENTS: "claude,codex",
  });
  try {
    const page = await app.firstWindow();
    await switchTo(page, "Alpha");
    await pullAndOpenSessions(page);
    // A project opens on its Assistant since FE-206 (17d131f).
    await toBoard(page);
    const decio = issueRow(page, "Decio is on this one");
    const mine = issueRow(page, "Show who is working");

    // Decio's agent: the same spinner, and the name says whose.
    await expect(decio.locator('[data-card-agents="1"]')).toHaveCount(1);
    await expect(decio.getByRole("link")).toHaveAccessibleName(
      /Claude on Decio, (just now|now)/,
    );

    // FE-01: the local session, once — not again as the service's copy.
    await expect(mine.locator('[data-card-agents="1"]')).toHaveCount(1);
    await expect(mine.getByRole("link")).not.toHaveAccessibleName(/Viewer/);

    // In the issue, Decio's agent is listed but is not something to open.
    await decio.getByRole("link").click();
    const cloud = page.locator('[data-card-agent="cloud"]');
    await expect(cloud).toHaveCount(1);
    await expect(cloud).toContainText("Decio");
    await expect(
      page.getByRole("button", { name: /^Open Claude/ }),
    ).toHaveCount(0);
  } finally {
    await app.close();
    await plane.close();
    await removeProfile(profile);
  }
});

// ── FE-34: hand a card to an agent ─────────────────────────────────────────

/**
 * A board whose id is a UUID, as every cloud project's is: the host puts
 * the board's id in the agent's prompt, and takes nothing else.
 */
const handBoardId = "6a1c0d3e-5b7f-4c2a-9d1e-0f3b2a4c5d6e";
const handProjects: Project[] = [
  {
    id: handBoardId,
    slug: "alpha",
    name: "Alpha",
    path: null,
    baseBranch: null,
  },
  projects[1],
];

type Box = NonNullable<StubCard["checklist"]>[number];
const box = (key: string, text: string, fields: Partial<Box> = {}): Box => ({
  key,
  section: "decisions",
  text,
  checked: false,
  checkedAt: null,
  note: null,
  group: null,
  ...fields,
});
const ticked = { checked: true, checkedAt: "2026-09-30T08:00:00.000Z" };

function handCard(
  id: string,
  taskId: string,
  rank: string,
  checklist: Box[],
  fields: Partial<StubCard> = {},
): StubCard {
  return {
    id,
    revision: 1,
    title: `Work for ${taskId}`,
    body: "",
    columnKey: "todo",
    categoryKey: "frontend",
    taskId,
    priority: "medium",
    tags: [],
    rank,
    createdAt: null,
    updatedAt: null,
    checklist,
    assignees: { users: [], agents: [] },
    ...fields,
  };
}

/**
 * A stand-in `codex app-server` for a card's chat (FE-173): it answers the
 * engine's requests (`initialize`, `thread/start` naming the conversation,
 * `turn/start`) and does nothing with the turn.
 */
async function codexAppServer(dir: string) {
  const file = join(dir, "codex-app-server-stand-in.cjs");
  await writeFile(
    file,
    `#!${process.execPath}
const results = {
  "thread/start": { thread: { id: "01a0e5e8-3b95-7df3-a823-0000000000fe" } },
  "turn/start": { turn: { id: "turn-1" } },
};
let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let at;
  while ((at = buffer.indexOf("\\n")) >= 0) {
    const line = buffer.slice(0, at);
    buffer = buffer.slice(at + 1);
    let message;
    try { message = JSON.parse(line); } catch { continue; }
    if (typeof message.id !== "number" || !message.method) continue;
    const result = results[message.method] ?? {};
    process.stdout.write(JSON.stringify({ id: message.id, result }) + "\\n");
  }
});
`,
    { mode: 0o755 },
  );
  return file;
}

async function bootHanding(cards: StubCard[]) {
  const plane = await startStubPlane({ projects: handProjects });
  plane.setBoard(handBoardId, {
    columns: [
      { key: "todo", name: "To-Do", role: "start" },
      { key: "done", name: "Done", role: "done" },
    ],
    cards,
  });
  plane.setBoard("ws-beta", board);
  const { profile, home } = await seedProfile(plane.origin);
  // Each CLI prints every argument it was given on a line of its own: a
  // prompt the shell split into words would show up as several.
  const app = await boot(profile, home, plane.origin, {
    LANEWORK_TERMINAL_AGENTS: "claude,codex",
    LANEWORK_CLAUDE_BIN: await standIn(profile, "claude", "arg[%s]"),
    // A card's agent is a chat now (FE-173): Codex's runs an app-server.
    LANEWORK_CODEX_BIN: await codexAppServer(profile),
  });
  const page = await app.firstWindow();
  await switchTo(page, "Alpha");
  // A project opens on its Assistant since FE-206 (17d131f); these cards are
  // handed out from the Issues list.
  await toBoard(page);
  await expect(page).toHaveURL(/\/w\/alpha\/issues/);
  return { plane, profile, app, page };
}

/** A card's row in the Issues list, by the title `handCard` gives it. */
const handRow = (page: Page, taskId: string) =>
  issueRow(page, `Work for ${taskId}`);
const agentView = (page: Page, agent: "Claude" | "Codex") =>
  page.getByRole("region", { name: new RegExp(`^${agent} — `) });
const toBoard = (page: Page) =>
  page
    .getByRole("navigation", { name: "Project" })
    .getByRole("link", { name: /^Issues/ })
    .click();
/**
 * The trust question a card's agent asks first in a folder its CLI does not
 * trust yet (FE-173): answered without trusting, since Lanework never
 * trusts a folder by itself (FE-77/D3).
 */
async function startUntrusted(page: Page, agent: "Claude" | "Codex") {
  const ask = page.getByRole("alertdialog", {
    name: `Trust this folder for ${agent}?`,
  });
  await ask.getByRole("button", { name: "Start without trusting" }).click();
  await expect(ask).toHaveCount(0);
}
const checklistWrites = (calls: string[], card: string) =>
  calls.filter(
    (call) => call === `PUT /v1/boards/${handBoardId}/items/${card}/checklist`,
  );

test("FE-34: a settled card starts its agent at once; an open one is approved as recommended only on confirm — and a card being worked opens its session", async () => {
  const { plane, profile, app, page } = await bootHanding([
    handCard("card-41", "FE-41", "V", [
      box("D1", "Settled already", ticked),
      box("V1", "typecheck", { section: "verify" }),
    ]),
    handCard("card-42", "FE-42", "W", [
      box("D1a", "(Recommended) The header", { group: "entry" }),
      box("D1b", "The assignee field", { group: "entry" }),
      box("D2", "Write the agent on the card"),
      box("V1", "typecheck", { section: "verify" }),
    ]),
    handCard("card-49", "FE-49", "X", [], { columnKey: "done" }),
  ]);
  try {
    // Finished work is handed to nobody: no Assign in its menu. The list
    // leaves Done out until the status filter asks for it (FE-75).
    const issues = page.url();
    const finished = new URL(issues);
    finished.searchParams.set("status", "done");
    await page.goto(finished.toString());
    // …and draws it folded, as it draws every finished lane.
    await page.getByRole("button", { name: /^Done/, expanded: false }).click();
    await handRow(page, "FE-49").click({ button: "right" });
    await expect(page.getByRole("menuitem", { name: "Delete…" })).toBeVisible();
    await expect(
      page.getByRole("menuitem", { name: /^Assign to/ }),
    ).toHaveCount(0);
    await page.keyboard.press("Escape");
    await page.goto(issues);

    // Settled: the header's menu starts Claude straight away, no question
    // about the card. It opens a chat now (FE-173), its brief the first
    // message; only the folder's trust is asked first.
    await expect(handRow(page, "FE-41")).toHaveCount(1);
    await expect(handRow(page, "FE-42")).toHaveCount(1);
    await handRow(page, "FE-41").getByRole("link").click();
    // "Assign to agent", or "Assign" in a narrow issue pane.
    await page.getByRole("button", { name: /^Assign( to agent)?$/ }).click();
    // (Codex's two theme marks carry their own `<title>` text.) The
    // autonomy levels under them are radio items.
    await expect(page.getByRole("menuitem")).toHaveText([/Claude$/, /Codex$/]);
    await page.getByRole("menuitem", { name: "Claude" }).click();
    await startUntrusted(page, "Claude");
    await expect(page).toHaveURL(/\/agents\/chat\//);
    await expect(agentView(page, "Claude")).toContainText(
      `Work lanework card FE-41 on board ${handBoardId} end to end.`,
    );
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    expect(checklistWrites(plane.calls, "card-41")).toEqual([]);
    // D2: the agent is on the card now.
    await expect
      .poll(() => plane.readCard(handBoardId, "card-41")?.assignees)
      .toEqual({ users: [], agents: ["claude"] });

    // Open: the right-click menu asks first, and Cancel sends nothing.
    await toBoard(page);
    await handRow(page, "FE-42").click({ button: "right" });
    await page.getByRole("menuitem", { name: "Assign to Claude" }).click();
    await startUntrusted(page, "Claude");
    const dialog = page.getByRole("alertdialog");
    await expect(dialog).toContainText("Hand FE-42 to Claude?");
    await expect(dialog.locator("[data-pick]")).toHaveText([
      /^D1a.*The header/,
      /^D2.*Write the agent on the card/,
    ]);
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toHaveCount(0);
    expect(checklistWrites(plane.calls, "card-42")).toEqual([]);
    expect(plane.readCard(handBoardId, "card-42")?.assignees?.agents).toEqual(
      [],
    );

    // Confirmed: ONE write ticks exactly the listed boxes, with a note — and
    // only then does Codex start, briefed to work the card.
    await handRow(page, "FE-42").click({ button: "right" });
    await page.getByRole("menuitem", { name: "Assign to Codex" }).click();
    await startUntrusted(page, "Codex");
    await page
      .getByRole("alertdialog")
      .getByRole("button", { name: "Approve and start" })
      .click();
    await expect(agentView(page, "Codex")).toContainText(
      `Work lanework card FE-42 on board ${handBoardId} end to end.`,
    );
    expect(checklistWrites(plane.calls, "card-42")).toHaveLength(1);
    const approved = plane.readCard(handBoardId, "card-42");
    expect(
      approved?.checklist?.map(({ key, checked }) => [key, checked]),
    ).toEqual([
      ["D1a", true],
      ["D1b", false],
      ["D2", true],
      ["V1", false],
    ]);
    expect(approved?.checklist?.find((row) => row.key === "D2")?.note).toMatch(
      /^Approved as recommended from the desktop app on \d{4}-\d{2}-\d{2}$/,
    );
    expect(approved?.checklist?.find((row) => row.key === "D1b")?.note).toBe(
      null,
    );
    expect(approved?.assignees?.agents).toEqual(["codex"]);

    // D8: a card whose agent is still running is opened, not handed out again.
    // Its chat keeps no tab, so the agent here is one in a terminal, started
    // for the card through the terminal surface (what the menu used to do),
    // and the page reloaded to list it, as entering the project does.
    expect(
      await page.evaluate(
        (ws) =>
          (
            window as unknown as { desktop: { terminal: DesktopTerminalApi } }
          ).desktop.terminal
            .spawn(ws, 120, 36, "claude", undefined, {
              card: "FE-41",
              mode: "work",
            })
            .then(() => "started"),
        handBoardId,
      ),
    ).toBe("started");
    await page.reload();
    await toBoard(page);
    await handRow(page, "FE-41").click({ button: "right" });
    await expect(
      page.getByRole("menuitem", { name: /^Assign to/ }),
    ).toHaveCount(0);
    await page.keyboard.press("Escape");
    await handRow(page, "FE-41").getByRole("link").click();
    await page.getByRole("button", { name: "Open session" }).click();
    await expect(
      agentView(page, "Claude").locator(".xterm-rows"),
    ).toContainText("card FE-41");
  } finally {
    await app.close();
    await plane.close();
    await removeProfile(profile);
  }
});

test("FE-34: a group with no recommendation can only be reviewed in session — and main refuses a card it cannot vouch for", async () => {
  const { plane, profile, app, page } = await bootHanding([
    handCard("card-43", "FE-43", "V", [
      box("D1a", "One way", { group: "entry" }),
      box("D1b", "Another", { group: "entry" }),
    ]),
  ]);
  try {
    await handRow(page, "FE-43").click({ button: "right" });
    await page.getByRole("menuitem", { name: "Assign to Claude" }).click();
    await startUntrusted(page, "Claude");
    const dialog = page.getByRole("alertdialog");
    await expect(dialog).toContainText("entry has no recommended option");
    await expect(
      dialog.getByRole("button", { name: "Approve and start" }),
    ).toHaveCount(0);
    await dialog.getByRole("button", { name: "Review in session" }).click();
    // A chat now (FE-173), the review brief its first message.
    await expect(agentView(page, "Claude")).toContainText(
      `Review lanework card FE-43 on board ${handBoardId} with me first`,
    );
    // Nothing was approved for the person.
    expect(checklistWrites(plane.calls, "card-43")).toEqual([]);

    // Main's own checks, past any button: a card shaped wrong, a mode it
    // does not know, a card on a shell — each refused before the host is
    // asked.
    const spawn = (kind: string, resume: unknown, card: unknown) =>
      page.evaluate(
        ([ws, kind, resume, card]) =>
          (
            window as unknown as {
              desktop: { terminal: DesktopTerminalApi };
            }
          ).desktop.terminal
            .spawn(
              ws as string,
              80,
              24,
              kind as "claude",
              resume as string,
              card as never,
            )
            .then(
              () => "started",
              (error: Error) => error.message,
            ),
        [handBoardId, kind, resume, card] as const,
      );
    expect(
      await spawn("claude", null, { card: "FE-1; id", mode: "work" }),
    ).toMatch(/Unknown card/);
    expect(await spawn("claude", null, { card: "FE-43", mode: "go" })).toMatch(
      /Unknown card/,
    );
    expect(await spawn("shell", null, { card: "FE-43", mode: "work" })).toMatch(
      /A card starts a new agent/,
    );
  } finally {
    await app.close();
    await plane.close();
    await removeProfile(profile);
  }
});

test("folded, page headers clear the window controls and the rail shows each agent as an icon, without its sub-agents", async () => {
  const plane = await startStubPlane({ projects });
  plane.setBoard("ws-alpha", board);
  plane.setBoard("ws-beta", board);
  const { profile, home, repo } = await seedProfile(plane.origin);
  const agentHome = join(profile, "agent-home");
  await seedAgentHome(agentHome, repo);
  const claudeDir = join(
    agentHome,
    ".claude",
    "projects",
    claudeProjectDir(repo),
  );
  await mkdir(join(claudeDir, CLAUDE_ID, "subagents"), { recursive: true });
  await writeFile(join(claudeDir, CLAUDE_ID, "subagents", "x.jsonl"), "{}\n");
  // A real repository, so Changes and History draw their own headers.
  for (const args of [
    ["init", "-q", "-b", "main"],
    [
      "-c",
      "user.email=t@example.com",
      "-c",
      "user.name=T",
      "commit",
      "-q",
      "--allow-empty",
      "-m",
      "first",
    ],
  ])
    execFileSync("git", args, { cwd: repo });
  await writeFile(join(repo, "notes.md"), "changed\n");
  const env = {
    LANEWORK_TEST_AGENT_HOME: agentHome,
    LANEWORK_TERMINAL_AGENTS: "claude,codex",
  };
  const app = await boot(profile, home, plane.origin, env);
  try {
    const page = await app.firstWindow();
    await switchTo(page, "Alpha");
    await pullAndOpenSessions(page);
    await expect(
      page
        .locator("nav")
        .getByRole("button", { name: claudeRowName("Flaky login test") }),
    ).toBeVisible();
    // Folded, the way ⌘B does it.
    await app.evaluate(({ Menu }) => {
      Menu.getApplicationMenu()?.getMenuItemById("sidebar-toggle")?.click();
    });
    const rail = page.getByTestId("sidebar");
    await expect
      .poll(async () => (await rail.boundingBox())?.width ?? 0)
      .toBeLessThan(57);

    const agents = rail.getByRole("navigation", { name: "Agents" });
    const claude = agents.getByRole("button", {
      name: claudeRowName("Flaky login test"),
    });
    await expect(claude).toBeVisible();
    // Codex's reads "Open “…”" too now (FE-98).
    await expect(
      agents.getByRole("button", {
        name: claudeRowName("Settings page cleanup"),
      }),
    ).toBeVisible();
    const box = await claude.boundingBox();
    expect((box?.x ?? 99) + (box?.width ?? 0)).toBeLessThanOrEqual(56);
    // No sub-agent rows: those are the open rail's.
    await expect(
      rail.getByRole("button", { name: /a sub-agent of/ }),
    ).toHaveCount(0);

    // The sidebar button, back and forward sit beside the window controls,
    // over the top left of the page's card: every page's header starts right
    // of them or under them, never beneath them.
    const vibrancy = await page.evaluate(
      () => document.documentElement.dataset.vibrancy === "true",
    );
    const controls = page.getByRole("navigation", { name: "Window" });
    if (vibrancy) {
      await expect(controls).toBeVisible();
      await expect(
        page.getByRole("button", { name: "Show sidebar" }),
      ).toBeVisible();
    }
    const below = async (target: import("@playwright/test").Locator) => {
      await expect(target).toBeVisible();
      if (vibrancy)
        await expect
          .poll(async () => {
            const box = await target.boundingBox();
            const nav = await controls.boundingBox();
            if (!box || !nav) return false;
            return box.x >= nav.x + nav.width || box.y >= nav.y + nav.height;
          })
          .toBe(true);
      const box = await target.boundingBox();
      expect(box?.x ?? 0).toBeGreaterThanOrEqual(56);
    };
    await below(page.getByRole("heading", { level: 1 }).first());
    // Changes and History are the two views of Commits now, its one link.
    await rail.getByRole("link", { name: "Commits", exact: true }).click();
    await below(page.getByRole("heading", { level: 1, name: "Changes" }));
    await page
      .getByRole("group", { name: "Commits" })
      .getByRole("button", { name: "History" })
      .click();
    await below(page.getByPlaceholder(/Search commits/));
    // Pull requests are a tab of Inbox now (FE-203).
    await rail.getByRole("link", { name: "Inbox", exact: true }).click();
    await page
      .getByRole("group", { name: "Show" })
      .getByRole("button", { name: "Pull requests" })
      .click();
    await below(page.getByRole("heading", { level: 2 }).first());
    await page.screenshot({
      path: "../../.agents/artifacts/test-results/mini-agents.png",
      clip: { x: 0, y: 0, width: 420, height: 760 },
    });
  } finally {
    await app.close();
    await plane.close();
    await removeProfile(profile);
  }
});
