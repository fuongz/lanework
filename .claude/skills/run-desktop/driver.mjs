// Drive the built desktop app (apps/desktop/dist) like a user, one command per
// stdin line. See SKILL.md for the command list.
//
// - Isolated state: a temp LANEWORK_HOME and userData, so the real ~/.lanew
//   and the real login are never touched; and a temp agent home,
//   CLAUDE_CONFIG_DIR and CODEX_HOME, so the real ~/.claude.json, Claude
//   settings and Codex config (their `lanework` MCP entry, the Stop hook) are
//   never touched either.
// - Local mode: onboarding is skipped with "Skip for now", so no account and
//   no control plane are needed.
// - Read-only on GitHub by convention: nothing here merges, reviews or
//   comments unless a command clicks it.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, copyFile, mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const DESKTOP = join(ROOT, "apps/desktop");
// Playwright lives in the desktop app's node_modules, not the repo root's.
const { _electron: electron } = createRequire(join(DESKTOP, "package.json"))(
  "@playwright/test",
);

const argv = process.argv.slice(2);
const flag = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i < 0 ? fallback : argv[i + 1];
};
const folder = resolve(flag("folder", ROOT));
const ghMode = flag("gh", "real"); // real | missing | loggedout | offline
// Inside the repo (git-ignored): lanework-kit read_image reads only there.
const shots = flag("shots", join(ROOT, ".agents/scratch/shots"));
const setup = !argv.includes("--no-setup");

if (!existsSync(join(DESKTOP, "dist"))) {
  console.error("No apps/desktop/dist. Run `bun run build` first.");
  process.exit(1);
}
await mkdir(shots, { recursive: true });

// `--profile <dir>` and `--home <dir>` keep the state between runs (a restart
// check): the first run sets up as usual, the next one passes `--no-setup`.
// Default: fresh temp dirs every run.
const keptProfile = flag("profile", null);
const keptHome = flag("home", null);
if (keptProfile) await mkdir(resolve(keptProfile), { recursive: true });
if (keptHome) await mkdir(resolve(keptHome), { recursive: true });
const profile = keptProfile
  ? resolve(keptProfile)
  : await mkdtemp(join(tmpdir(), "run-desktop-profile-"));
const home = keptHome
  ? resolve(keptHome)
  : await mkdtemp(join(tmpdir(), "run-desktop-home-"));
// INF-06 (SR-06): the agents' own config lives under the temp profile too. On
// launch the app files its `lanework` MCP entry (in local mode, a shim into
// this throwaway store) in ~/.claude.json and the Codex config, and may
// install the Stop hook. Without these, one driver run would repoint every
// real Claude Code and Codex session on the machine. Same seams as
// apps/desktop/tests/auth-fixtures.ts agentConfigEnv.
const agentHome = join(profile, "agent-home");
await mkdir(agentHome, { recursive: true });
const env = Object.fromEntries(
  Object.entries(process.env).filter(([, v]) => v !== undefined),
);
Object.assign(env, {
  LANEWORK_TEST_USER_DATA: profile,
  LANEWORK_HOME: home,
  // `~` for everything the app reads about the agents (dev builds only).
  LANEWORK_TEST_AGENT_HOME: agentHome,
  CLAUDE_CONFIG_DIR: join(profile, "claude"),
  CODEX_HOME: join(profile, "codex"),
  // The hook's credential: a 0600 file here instead of the login Keychain.
  LANEWORK_HOOK_SECRET_FILE: join(profile, "hook-secret"),
  // A port nothing listens on: local mode must never need the control plane.
  LANEWORK_API_URL: "http://127.0.0.1:9",
  // Answers the native folder chooser (a test seam, dev builds only).
  LANEWORK_TEST_FOLDERS: folder,
});
delete env.ELECTRON_RUN_AS_NODE;
delete env.ELECTRON_RENDERER_URL;

// `--seed-claude <file.jsonl>`: a copy of one Claude transcript, filed under
// `--folder` in the temp agent config, so a long real chat can be opened
// (e.g. to profile scrolling). The original is only read.
const seed = flag("seed-claude", null);
if (seed) {
  const slot = folder.replace(/[^A-Za-z0-9]/g, "-");
  for (const root of [join(profile, "claude"), join(agentHome, ".claude")]) {
    const dir = join(root, "projects", slot);
    await mkdir(dir, { recursive: true });
    await copyFile(resolve(seed), join(dir, seed.split("/").pop()));
  }
}

// `gh-login` flips this; until then the `loggedout` wrapper hides the login.
const loginFlag = join(profile, "gh-logged-in");
if (ghMode === "missing") env.LANEWORK_GH_PATH = join(profile, "no-such-gh");
if (ghMode === "offline") {
  // What gh prints when it cannot reach api.github.com.
  const wrapper = join(profile, "gh");
  await writeFile(
    wrapper,
    `#!/bin/sh\necho 'error connecting to api.github.com' >&2\necho 'check your internet connection or https://githubstatus.com' >&2\nexit 1\n`,
  );
  await chmod(wrapper, 0o755);
  env.LANEWORK_GH_PATH = wrapper;
}
if (ghMode === "loggedout") {
  const realGh = execFileSync("/bin/sh", ["-lc", "command -v gh"])
    .toString()
    .trim();
  const empty = join(profile, "gh-empty");
  await mkdir(empty, { recursive: true });
  const wrapper = join(profile, "gh");
  await writeFile(
    wrapper,
    `#!/bin/sh\nif [ -f "${loginFlag}" ]; then exec "${realGh}" "$@"; fi\nGH_CONFIG_DIR="${empty}" GH_TOKEN= GITHUB_TOKEN= exec "${realGh}" "$@"\n`,
  );
  await chmod(wrapper, 0o755);
  env.LANEWORK_GH_PATH = wrapper;
}

const app = await electron.launch({ args: [DESKTOP], env });
const page = await app.firstWindow();
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
page.on("console", (m) => m.type() === "error" && errors.push(m.text()));

let count = 0;
const say = (...a) => console.log(...a);
const named = (text) => {
  const m = /^\/(.*)\/([a-z]*)$/.exec(text);
  return m ? new RegExp(m[1], m[2]) : text;
};

async function firstProject() {
  await page.getByRole("button", { name: "Get started" }).click();
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("button", { name: "Skip for now" }).click();
  await page.getByRole("button", { name: "Create your first project" }).click();
  await page.getByLabel("New project name").fill("Lanework");
  await page.getByRole("button", { name: "Create project" }).click();
  await page
    .getByRole("button", { name: /^Switch project/ })
    .waitFor({ timeout: 15_000 });
  // Settings → Projects lists projects; the folders are on the project's page.
  await page.goto("app://lanework/settings/projects/lanework");
  await page
    .getByRole("button", { name: "Source folders for Lanework" })
    .click();
  await page.getByRole("button", { name: /^Add folders/ }).click();
  await page.getByRole("button", { name: "Save folders" }).click();
  await page.getByText(folder, { exact: true }).first().waitFor();
  await page.goto("app://lanework/w/lanework/issues");
}

const COMMANDS = {
  async goto(path) {
    await page.goto(`app://lanework${path.startsWith("/") ? "" : "/"}${path}`);
    say("url", page.url());
  },
  async click(text) {
    await page.getByText(named(text)).first().click();
  },
  async button(name) {
    await page
      .getByRole("button", { name: named(name) })
      .first()
      .click();
  },
  async tab(name) {
    await page
      .getByRole("tab", { name: named(name) })
      .first()
      .click();
  },
  async fill(rest) {
    const [, label, value] = /^"([^"]+)"\s+(.*)$/.exec(rest) ?? [];
    if (!label) throw new Error('usage: fill "<label>" <value>');
    await page.getByLabel(label).fill(value);
  },
  async size(rest) {
    const [width, height] = rest.split(/\s+/).map(Number);
    if (!width || !height) throw new Error("usage: size <width> <height>");
    await app.evaluate(
      ({ BrowserWindow }, [w, h]) => {
        const win = BrowserWindow.getAllWindows()[0];
        win?.setMinimumSize(400, 300);
        win?.setSize(w, h);
      },
      [width, height],
    );
    await page.waitForTimeout(300);
  },
  async press(key) {
    await page.keyboard.press(key);
  },
  // Window coordinates, as a screenshot at 1x shows them (half a 2x shot's).
  async drag(rest) {
    const [x1, y1, x2, y2] = rest.split(/\s+/).map(Number);
    await page.mouse.move(x1, y1);
    await page.mouse.down();
    await page.mouse.move(x2, y2, { steps: 8 });
    await page.mouse.up();
  },
  async mclick(rest) {
    const [x, y, mods = ""] = rest.split(/\s+/);
    const keys = mods ? mods.split("+") : [];
    for (const key of keys) await page.keyboard.down(key);
    await page.mouse.click(Number(x), Number(y));
    for (const key of keys.reverse()) await page.keyboard.up(key);
  },
  async wait(ms) {
    await page.waitForTimeout(Number(ms) || 1000);
  },
  async shot(name) {
    const file = join(
      shots,
      `${String(++count).padStart(2, "0")}-${name || "shot"}.png`,
    );
    await page.screenshot({ path: file });
    say("shot", file);
  },
  async text(after) {
    const all = await page.evaluate(() => document.body.innerText);
    const at = after ? all.lastIndexOf(after) : 0;
    say(at < 0 ? `(no "${after}" on screen)` : all.slice(at, at + 1500));
  },
  async eval(js) {
    say(JSON.stringify(await page.evaluate(js)));
  },
  async url() {
    say(page.url());
  },
  async errors() {
    say(JSON.stringify(errors));
  },
  async home() {
    say("home", home, "git/ exists:", existsSync(join(home, "git")));
  },
  async "gh-login"() {
    await writeFile(loginFlag, "");
    say("gh now answers as the real login");
  },
};

try {
  if (setup) await firstProject();
  say(`ready (folder ${folder}, gh ${ghMode}, shots ${shots})`);
} catch (error) {
  say("SETUP FAILED:", error.message.split("\n")[0]);
}

const lines = createInterface({ input: process.stdin });
for await (const raw of lines) {
  const line = raw.trim();
  if (!line || line.startsWith("#")) continue;
  const [name, ...rest] = line.split(" ");
  if (name === "quit") break;
  const run = COMMANDS[name];
  if (!run) {
    say(`unknown: ${name} (${Object.keys(COMMANDS).join(", ")}, quit)`);
    continue;
  }
  try {
    await run(rest.join(" "));
  } catch (error) {
    say(`FAILED ${name}:`, error.message.split("\n")[0]);
  }
}
await app.close();
