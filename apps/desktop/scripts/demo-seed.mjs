/**
 * Seed a separate Lanework profile for recording the demo video.
 *
 *   bun scripts/demo-seed.mjs            create what is missing (idempotent)
 *   bun scripts/demo-seed.mjs --reset    wipe the demo profile and repo, recreate
 *
 * Or `mise run demo:seed` / `mise run demo:seed -- --reset`, then
 * `mise run dev:demo` to open the dev app on it.
 *
 * It writes ONLY these, and refuses to run when one of them is a real
 * Lanework folder:
 * - the demo repo, `~/lanework-demo/todo-app` (`LANEWORK_DEMO_REPO_ROOT`)
 * - the demo app home, `~/.lanew-demo` (`LANEWORK_DEMO_HOME`)
 * - the demo userData, `~/Library/Application Support/Lanework (Demo)`
 *   (`LANEWORK_DEMO_USER_DATA`)
 * Never `~/.lanew`, `~/.lanew-dev`, `~/.lanew-preview`, `~/.claude.json` or
 * `~/.codex`.
 *
 * Runs under Bun, not Node: it imports the app's own TypeScript (the local
 * board store, the project folder files, the local-mode flag, the MCP shim
 * text), so a card is written by the same code the app writes it with.
 *
 * NOT seeded, by design (see the "Manual" list printed at the end): agent
 * sign-in (it lives in the CLIs' own config), the harness switches (the
 * app's own database; Codex is on by default once the CLI is installed),
 * window size and theme (renderer preferences).
 */
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { homedir, platform } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

if (!("Bun" in globalThis)) {
  console.error(
    "demo-seed: run it with Bun (it imports the app's TypeScript): `bun scripts/demo-seed.mjs`",
  );
  process.exit(1);
}

const here = dirname(fileURLToPath(import.meta.url));
const desktop = resolve(here, "..");
const HOME = homedir();
const reset = process.argv.includes("--reset");

// ── Where it writes ─────────────────────────────────────────────────────────

const REPO_ROOT = resolve(
  process.env.LANEWORK_DEMO_REPO_ROOT || join(HOME, "lanework-demo"),
);
const REPO = join(REPO_ROOT, "todo-app");
const APP_HOME = resolve(
  process.env.LANEWORK_DEMO_HOME || join(HOME, ".lanew-demo"),
);
const USER_DATA = resolve(
  process.env.LANEWORK_DEMO_USER_DATA ||
    (platform() === "darwin"
      ? join(HOME, "Library", "Application Support", "Lanework (Demo)")
      : join(HOME, ".config", "Lanework (Demo)")),
);

/** Folders this script must never write into or delete. */
const FORBIDDEN = [
  HOME,
  join(HOME, ".lanew"),
  join(HOME, ".lanew-dev"),
  join(HOME, ".lanew-preview"),
  join(HOME, "Library", "Application Support", "Lanework"),
  join(HOME, "Library", "Application Support", "Lanework (Dev)"),
  join(HOME, ".claude"),
  join(HOME, ".codex"),
  "/",
].map((path) => resolve(path));

for (const [name, path] of [
  ["repo root", REPO_ROOT],
  ["app home", APP_HOME],
  ["userData", USER_DATA],
]) {
  if (
    FORBIDDEN.includes(path) ||
    FORBIDDEN.some((bad) => path.startsWith(`${bad}/`) && bad !== HOME)
  ) {
    console.error(`demo-seed: refusing, the demo ${name} is ${path}`);
    process.exit(1);
  }
  if (!path.startsWith(`${HOME}/`)) {
    console.error(
      `demo-seed: refusing, the demo ${name} is outside ~: ${path}`,
    );
    process.exit(1);
  }
}
if (new Set([REPO_ROOT, APP_HOME, USER_DATA]).size !== 3) {
  console.error("demo-seed: the three demo folders must differ");
  process.exit(1);
}

// The app's code reads these when it is called, so they are set first.
process.env.LANEWORK_HOME = APP_HOME;

const say = (text) => console.log(`demo-seed: ${text}`);

// ── Reset ───────────────────────────────────────────────────────────────────

if (reset) {
  for (const path of [APP_HOME, USER_DATA, REPO_ROOT]) {
    rmSync(path, { recursive: true, force: true });
    say(`removed ${path}`);
  }
}

// ── The demo repo ───────────────────────────────────────────────────────────

const FILES = {
  ".gitignore": "node_modules\n.DS_Store\n",
  "package.json": `${JSON.stringify(
    {
      name: "todo-app",
      version: "0.1.0",
      private: true,
      type: "module",
      description: "A tiny todo list: a library, a CLI and a few tests.",
      scripts: {
        test: "node --test",
        start: "node src/cli.js list",
      },
    },
    null,
    2,
  )}\n`,
  "README.md": `# todo-app

A tiny todo list with no dependencies.

\`\`\`sh
npm test
node src/cli.js list
node src/cli.js add "Write the demo script" --due 2026-12-20
node src/cli.js done 1
\`\`\`

A todo is \`{ id, title, done, due }\`. \`due\` is an ISO date (\`YYYY-MM-DD\`)
or \`null\`.
`,
  "src/todos.js": `/** Pure functions over a list of todos; nothing here reads the clock or the disk. */

/** @typedef {{ id: number, title: string, done: boolean, due: string | null }} Todo */

/**
 * @param {Todo[]} todos
 * @param {string} title
 * @param {{ due?: string | null }} [options]
 * @returns {Todo[]} A new list with the todo added.
 */
export function addTodo(todos, title, options = {}) {
  const text = title.trim();
  if (!text) throw new Error("A todo needs a title.");
  const id = todos.reduce((max, todo) => Math.max(max, todo.id), 0) + 1;
  return [...todos, { id, title: text, done: false, due: options.due ?? null }];
}

/** @returns {Todo[]} A new list with todo \`id\` flipped done or not done. */
export function toggleTodo(todos, id) {
  if (!todos.some((todo) => todo.id === id))
    throw new Error(\`No todo with id \${id}.\`);
  return todos.map((todo) =>
    todo.id === id ? { ...todo, done: !todo.done } : todo,
  );
}

/** @returns {Todo[]} A new list without todo \`id\`. */
export function removeTodo(todos, id) {
  return todos.filter((todo) => todo.id !== id);
}

/**
 * The todos worth showing, open ones first.
 *
 * @param {Todo[]} todos
 * @param {{ showDone?: boolean }} [options]
 */
export function listTodos(todos, options = {}) {
  const shown = options.showDone ? todos : todos.filter((todo) => !todo.done);
  return [...shown].sort((a, b) => Number(a.done) - Number(b.done) || a.id - b.id);
}
`,
  "src/format.js": `/** One line per todo: \`[ ] 3  Buy milk  (due 2026-12-20)\`. */
export function formatTodo(todo) {
  const mark = todo.done ? "[x]" : "[ ]";
  const due = todo.due ? \`  (due \${todo.due})\` : "";
  return \`\${mark} \${todo.id}  \${todo.title}\${due}\`;
}

export function formatList(todos) {
  return todos.length ? todos.map(formatTodo).join("\\n") : "Nothing to do.";
}
`,
  "src/storage.js": `import { existsSync, readFileSync, writeFileSync } from "node:fs";

/** The todos live in one JSON file; \`TODO_FILE\` moves it. */
export const FILE = process.env.TODO_FILE || "todos.json";

export function load(file = FILE) {
  return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : [];
}

export function save(todos, file = FILE) {
  writeFileSync(file, \`\${JSON.stringify(todos, null, 2)}\\n\`);
}
`,
  "src/cli.js": `#!/usr/bin/env node
import { formatList } from "./format.js";
import { load, save } from "./storage.js";
import { addTodo, listTodos, removeTodo, toggleTodo } from "./todos.js";

const [command, ...args] = process.argv.slice(2);
const flag = (name) => {
  const at = args.indexOf(\`--\${name}\`);
  return at >= 0 ? args[at + 1] : undefined;
};

const todos = load();
switch (command) {
  case "list":
    console.log(formatList(listTodos(todos, { showDone: args.includes("--all") })));
    break;
  case "add":
    save(addTodo(todos, args[0] ?? "", { due: flag("due") }));
    break;
  case "done":
    save(toggleTodo(todos, Number(args[0])));
    break;
  case "rm":
    save(removeTodo(todos, Number(args[0])));
    break;
  default:
    console.log("usage: cli.js list [--all] | add <title> [--due YYYY-MM-DD] | done <id> | rm <id>");
}
`,
  "test/todos.test.js": `import assert from "node:assert/strict";
import { test } from "node:test";
import { addTodo, listTodos, removeTodo, toggleTodo } from "../src/todos.js";

test("addTodo numbers todos and trims the title", () => {
  const todos = addTodo(addTodo([], " Milk "), "Eggs", { due: "2026-12-20" });
  assert.deepEqual(
    todos.map((todo) => [todo.id, todo.title, todo.due]),
    [
      [1, "Milk", null],
      [2, "Eggs", "2026-12-20"],
    ],
  );
});

test("addTodo refuses an empty title", () => {
  assert.throws(() => addTodo([], "   "), /needs a title/);
});

test("toggleTodo flips one todo and leaves the list alone", () => {
  const before = addTodo([], "Milk");
  const after = toggleTodo(before, 1);
  assert.equal(after[0].done, true);
  assert.equal(before[0].done, false);
});

test("removeTodo drops the todo", () => {
  assert.deepEqual(removeTodo(addTodo([], "Milk"), 1), []);
});

test("listTodos hides done todos unless asked", () => {
  const todos = toggleTodo(addTodo(addTodo([], "Milk"), "Eggs"), 1);
  assert.deepEqual(listTodos(todos).map((todo) => todo.title), ["Eggs"]);
  assert.deepEqual(
    listTodos(todos, { showDone: true }).map((todo) => todo.title),
    ["Eggs", "Milk"],
  );
});
`,
};

const DAY = 24 * 60 * 60 * 1000;
const PAST_ISO = new Date(Date.now() - 12 * DAY).toISOString();

function git(args, options = {}) {
  const result = spawnSync("git", args, {
    cwd: REPO,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_SYSTEM: "/dev/null",
    },
    ...options,
  });
  if (result.status !== 0)
    throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
  return result.stdout.trim();
}

function ensureRepo() {
  if (existsSync(join(REPO, ".git"))) {
    say(`repo exists, left as it is: ${REPO}`);
    return;
  }
  mkdirSync(REPO, { recursive: true });
  for (const [name, text] of Object.entries(FILES)) {
    const path = join(REPO, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  }
  git(["init", "--quiet", "--initial-branch=main"]);
  git(["add", "-A"]);
  // Identity by flags: the global git config is neither read nor changed. The
  // commit is dated well before every card, so no verify tick reads as
  // "changed since tick" (`stale-verify.ts` compares against the commit time).
  git(
    [
      "-c",
      "user.name=Lanework Demo",
      "-c",
      "user.email=demo@example.com",
      "commit",
      "--quiet",
      `--date=${PAST_ISO}`,
      "-m",
      "feat: a tiny todo list with a CLI and tests",
    ],
    {
      env: {
        ...process.env,
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_CONFIG_SYSTEM: "/dev/null",
        GIT_COMMITTER_DATE: PAST_ISO,
      },
    },
  );
  say(`created repo ${REPO} (${git(["rev-parse", "--short", "HEAD"])})`);
}

// ── The profile ─────────────────────────────────────────────────────────────

const url = (path) => pathToFileURL(join(desktop, path)).href;

const { openLocalStore } = await import(url("electron/local-store/index.ts"));
const { writeLocalMode } = await import(
  url("electron/main/auth/local-mode.ts")
);
const { writeActive, writeFolders } = await import(
  url("electron/main/projects/store.ts")
);
const { buildMcpShim } = await import(
  url("electron/main/agent-setup/mcp-entry.ts")
);

/** Local mode's stand-in account (`LOCAL_RECORD` in `projects/session.ts`). */
const LOCAL_RECORD = {
  machineId: "local",
  secret: "",
  apiUrl: "lanework-local:",
  name: "local",
  userId: null,
  owner: null,
};

const PROJECT_NAME = "Todo App";

/** `[x]` ticks a decision or verify item; `key` is optional. */
const decision = (text, checked = true) => ({
  section: "decisions",
  text,
  checked,
});
const verify = (text, checked = false, note = null) => ({
  section: "verify",
  text,
  checked,
  note,
});

const HERO_BODY = `## Context

The todo list can only show everything or hide the done ones. People with a
long list want to see what is due soon.

## Plan

- Add \`filterByDue(todos, filter, now)\` to \`src/todos.js\`: a pure function,
  the clock is passed in.
- Filters: \`overdue\`, \`today\`, \`week\` (today through the next 6 days).
- A todo with no due date never matches a filter.
- Wire it into the CLI as \`list --due <filter>\`.
- Cover each filter in \`test/todos.test.js\`.
- Document \`--due\` in the README.

## Working rules

Work the Verify items one at a time, in order. After EACH item you prove: tick
it, then call the \`checkpoint\` tool (summary, nextStep, files) BEFORE you
start the next item. The checkpoint is how another agent takes over.

Keep it small: one function, one CLI flag, one test per filter. Do not commit;
leave the changes in the working tree.
`;

/**
 * The demo cards, in the order they are created (a lane keeps that order).
 * `lane` is the board's column key; `checkpoint` is what a hook or an agent
 * left on the card.
 */
const CARDS = [
  {
    // The hero: todo, decisions ticked, ready to start.
    lane: "todo",
    category: "frontend",
    title: "Add a due-date filter to the todo list",
    ageDays: 1,
    tags: ["filter", "cli"],
    priority: "high",
    body: HERO_BODY,
    checklist: [
      decision(
        "Filters are overdue, today and week; no due date never matches",
      ),
      decision("One pure function in src/todos.js, no new dependencies"),
      verify("`filterByDue` has a test per filter and `npm test` passes"),
      verify("`node src/cli.js list --due overdue` prints only overdue todos"),
      verify("`list --due week` and `list --due today` work from the CLI"),
      verify("The README documents `--due` with one example"),
    ],
  },
  {
    lane: "todo",
    category: "documentation",
    title: "Document the CLI commands in the README",
    ageDays: 2,
    tags: ["docs"],
    body: "List every command with one example each, and say where `todos.json` lives.",
    checklist: [
      decision("One example per command, copy-pasteable"),
      verify("Every command in the README runs as written", false),
    ],
  },
  {
    lane: "processing",
    category: "frontend",
    title: "Show a progress count in the CLI list",
    ageDays: 3,
    tags: ["cli", "ui"],
    body: "Print `3 of 8 done` under the list so a long list says how far along it is.",
    checklist: [
      decision("Counts all todos, not only the visible ones"),
      verify("`list` prints the count line", true),
      verify("The count line is covered by a test", false),
    ],
    checkpoint: {
      agent: "claude-code",
      summary:
        "Added `countDone(todos)` to src/todos.js and printed `N of M done` from formatList. The count line renders; the test for it is not written yet.",
      request: "Show a progress count in the CLI list",
      nextStep:
        "Add a test for countDone in test/todos.test.js, then move the card to Review.",
      files: ["src/todos.js", "src/format.js"],
      commands: [{ command: "npm test", ok: true }],
    },
  },
  {
    lane: "review",
    category: "backend",
    title: "Keep todos in a JSON file between runs",
    ageDays: 5,
    tags: ["storage"],
    body: "The CLI forgot every todo on exit. Load and save one JSON file, `TODO_FILE` moves it.",
    checklist: [
      decision(
        "One JSON file in the working folder; `TODO_FILE` overrides the path",
      ),
      verify("`add` then `list` in two runs shows the todo", true),
      verify("A missing file reads as an empty list", true),
    ],
    checkpoint: {
      agent: "codex",
      summary:
        "Added src/storage.js (load, save) and used it from the CLI. A missing file is an empty list. Verified by adding a todo in one run and listing it in the next.",
      request: "Keep todos in a JSON file between runs",
      nextStep: "Review the diff; nothing else is left.",
      files: ["src/storage.js", "src/cli.js"],
      commands: [{ command: "npm test", ok: true }],
    },
  },
  {
    lane: "review",
    category: "frontend",
    title: "Reject an empty todo title",
    ageDays: 4,
    tags: ["validation"],
    body: '`add ""` created a blank todo. Refuse it with a clear message.',
    checklist: [
      decision("Whitespace-only counts as empty"),
      verify("`addTodo` throws `A todo needs a title.`", true),
    ],
    checkpoint: {
      agent: "claude-code",
      summary:
        "addTodo trims the title and throws on an empty one; a test covers it.",
      request: "Reject an empty todo title",
      nextStep: "Review the diff.",
      files: ["src/todos.js", "test/todos.test.js"],
      commands: [{ command: "npm test", ok: true }],
    },
  },
  {
    lane: "done",
    category: "infrastructure",
    title: "Run the tests with the built-in node test runner",
    ageDays: 9,
    tags: ["tests"],
    body: "No test framework: `node --test` is enough for a project this size.",
    checklist: [
      decision("No test dependency"),
      verify("`npm test` runs test/todos.test.js", true),
    ],
  },
  {
    lane: "done",
    category: "frontend",
    title: "Mark a todo done and undone",
    ageDays: 7,
    tags: ["cli"],
    body: "`done <id>` flips a todo; running it again flips it back.",
    checklist: [
      decision("One command flips both ways"),
      verify("`toggleTodo` leaves the original list alone", true),
    ],
  },
];

function seedBoard() {
  const store = openLocalStore();
  try {
    const existing = store
      .listProjects()
      .find((project) => project.name === PROJECT_NAME);
    if (existing) {
      say(
        `board "${PROJECT_NAME}" exists, left as it is (use --reset to recreate)`,
      );
      return existing;
    }
    const project = store.createProject({
      name: PROJECT_NAME,
      slug: "todo-app",
    });
    // A new card lands at the top of its lane, so the last one created is the
    // first one shown: create in reverse and CARDS reads top to bottom.
    for (const card of [...CARDS].reverse()) {
      const born = new Date(Date.now() - (card.ageDays ?? 1) * DAY);
      const ticked = new Date(born.getTime() + 60 * 60 * 1000).toISOString();
      const created = store.createWorkItem(project.id, {
        title: card.title,
        body: card.body,
        columnKey: card.lane,
        categoryKey: card.category,
        tags: card.tags,
        priority: card.priority ?? null,
        // `restore` backdates the card and its ticks; no task id is restored,
        // so the store still mints FE-01, FE-02, ... itself.
        restore: {
          createdAt: born.toISOString(),
          updatedAt: born.toISOString(),
          checklist: card.checklist.map((item) => ({
            ...item,
            checkedAt: item.checked ? ticked : null,
          })),
        },
      });
      if (card.checkpoint)
        store.addCheckpoint(created.id, card.checkpoint, {
          agent: card.checkpoint.agent,
          project: project.id,
        });
    }
    say(`created board "${PROJECT_NAME}" with ${CARDS.length} cards`);
    return project;
  } finally {
    store.close();
  }
}

async function seedProfile(project) {
  // "Skip for now": local mode, no account, onboarding passed.
  await writeLocalMode(true);
  // The repo as the project's folder, and the project as the open one.
  await writeFolders(LOCAL_RECORD, project.slug, [REPO]);
  await writeActive(LOCAL_RECORD, { id: project.id, slug: project.slug });
  mkdirSync(USER_DATA, { recursive: true });
}

/**
 * The offline MCP shim a conversation hands its agent (`<home>/bin/lanework-mcp`).
 *
 * A dev build never writes it (`shimRefusal`), only reuses one that exists,
 * so without this file an agent started from the dev app has no board tools
 * and cannot call `checkpoint` or `set_status`.
 */
function seedMcpShim() {
  const server = join(desktop, "dist", "electron", "mcp-local", "server.cjs");
  const electron = createRequire(join(desktop, "package.json"))("electron");
  const path = join(APP_HOME, "bin", "lanework-mcp");
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(
    path,
    buildMcpShim({ execPath: electron, serverPath: server, home: APP_HOME }),
    { mode: 0o700 },
  );
  chmodSync(path, 0o700);
  say(`wrote the MCP shim ${path}`);
  if (!existsSync(server))
    say(
      `WARNING: ${server} is missing. Run \`bun run build\` once (or start \`mise run dev:demo\`, which builds it) before an agent needs the board.`,
    );
}

ensureRepo();
const project = seedBoard();
await seedProfile(project);
seedMcpShim();

console.log(`
Demo profile ready.
  repo      ${REPO}
  app home  ${APP_HOME}
  userData  ${USER_DATA}

Run it:  mise run dev:demo

Manual (not seedable, see .agents/scratch/demo-video/script.md):
  - Claude Code and Codex must be installed and signed in (their own CLIs).
  - In the demo app, Settings, Harness: Codex switched on.
  - Window size, theme, hiding the dock and notifications.
`);
