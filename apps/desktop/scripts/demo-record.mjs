/**
 * Play the demo video's nine shots (`.agents/scratch/demo-video/script.md`)
 * through the real UI of the dev app on the DEMO profile, and record the app
 * window.
 *
 *   mise run demo:seed -- --reset      first, every take (agents edit the repo)
 *   mise run demo:record               one take
 *   mise run demo:record -- --backup   copy ~/.claude.json and ~/.codex/config.toml
 *   mise run demo:record -- --untrust  remove the demo folder's trust entries
 *
 * Output, in `.agents/scratch/demo-video/takes/<YYYY-MM-DD-HHmm>/`:
 *   raw.mp4        the app window only, constant 30 fps
 *   events.json    meta, actions (clicks with boxes in VIDEO pixels) and
 *                  segments (wait / human) in ms from the video's start
 *   dev.log, frames/ (kept with --keep-frames), stuck.png on a failure
 *
 * HOW IT RECORDS: CDP `Page.startScreencast` on the app's page, frames to
 * jpeg, then ffmpeg's concat demuxer with each frame held until the next one.
 * Why not the alternatives:
 * - `screencapture -v -l <window>` needs the Screen Recording permission for
 *   this terminal, and it records whatever overlaps the window (a
 *   notification, another window), plus the REAL cursor, which Remotion draws
 *   itself.
 * - Playwright `recordVideo` only exists for a context Playwright launched;
 *   this attaches to a dev app that `scripts/dev.mjs` starts.
 * Screencast takes the page's own pixels: no permission, no overlap, no
 * cursor, and the Dock can stay where it is. Its cost: only the web contents
 * (no macOS title bar), and frames arrive only when the page changes, which
 * the hold-until-next-frame concat handles.
 *
 * WAITS: agent progress is read from the demo board's own SQLite file
 * (read-only), the UI from the DOM; never a fixed sleep. When a step cannot
 * go on alone the take keeps recording, prints what to click, logs a "human"
 * segment and polls until the page is in the expected state.
 *
 * Only the demo profile: `~/.lanew-demo`, `~/lanework-demo`, userData
 * "Lanework (Demo)". The ONE exception is the trust the app writes for the
 * demo folder into the agents' own config, which `--backup` / `--untrust`
 * bracket.
 */
import { spawn, spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const desktop = resolve(here, "..");
const repoRoot = resolve(desktop, "../..");
const HOME = homedir();
const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const at = args.indexOf(`--${name}`);
  if (at < 0) return fallback;
  const next = args[at + 1];
  return next && !next.startsWith("--") ? next : true;
};

const APP_HOME = join(HOME, ".lanew-demo");
const USER_DATA = join(
  HOME,
  "Library",
  "Application Support",
  "Lanework (Demo)",
);
const DEMO_REPO = join(HOME, "lanework-demo", "todo-app");
const PORT = Number(flag("port", 9339));
const SLUG = "todo-app";
const HERO = "Add a due-date filter to the todo list";
const WIDTH = 1440;
const HEIGHT = 900;
const AGENT_TIMEOUT = Number(flag("agent-minutes", 5)) * 60_000;
const HUMAN_TIMEOUT = Number(flag("human-minutes", 15)) * 60_000;
const BACKUP = join(repoRoot, ".agents/scratch/demo-video/backup");
const CLAUDE_JSON = join(HOME, ".claude.json");
const CODEX_TOML = join(HOME, ".codex", "config.toml");

const log = (...parts) =>
  console.log(`[record ${new Date().toTimeString().slice(0, 8)}]`, ...parts);

// ── --backup / --untrust ────────────────────────────────────────────────────

function backup() {
  mkdirSync(BACKUP, { recursive: true });
  for (const file of [CLAUDE_JSON, CODEX_TOML]) {
    const target = join(BACKUP, file.split("/").pop().replace(/^\./, ""));
    if (existsSync(target)) {
      log(`backup exists, kept: ${target}`);
      continue;
    }
    copyFileSync(file, target);
    log(`backed up ${file} -> ${target}`);
  }
}

/** The `[projects."<path>"]` table of a Codex config, its lines, or null. */
function codexTable(text, path) {
  const lines = text.split("\n");
  const head = `[projects."${path}"]`;
  const start = lines.findIndex((line) => line.trim() === head);
  if (start < 0) return null;
  let end = start + 1;
  while (end < lines.length && !/^\s*\[/.test(lines[end])) end++;
  // Take the blank line that separated it from the next table too.
  while (end > start + 1 && lines[end - 1].trim() === "") end--;
  return { lines, start, end };
}

function untrust() {
  const backedClaude = JSON.parse(
    readFileSync(join(BACKUP, "claude.json"), "utf8"),
  );
  const backedToml = readFileSync(join(BACKUP, "config.toml"), "utf8");
  // Claude: delete only projects[<demo folder>], and only if it was not there before.
  if (!backedClaude.projects?.[DEMO_REPO]) {
    const text = readFileSync(CLAUDE_JSON, "utf8");
    const data = JSON.parse(text);
    if (data.projects?.[DEMO_REPO]) {
      delete data.projects[DEMO_REPO];
      const indent = /^\{\n( +)"/.exec(text)?.[1]?.length ?? 2;
      const mode = statSync(CLAUDE_JSON).mode;
      const tmp = `${CLAUDE_JSON}.demo-untrust.tmp`;
      writeFileSync(
        tmp,
        `${JSON.stringify(data, null, indent)}${text.endsWith("\n") ? "\n" : ""}`,
        { mode },
      );
      renameSync(tmp, CLAUDE_JSON);
      log("removed the demo folder from ~/.claude.json projects");
    } else log("~/.claude.json has no demo folder entry");
  } else
    log("the demo folder was in ~/.claude.json before the take: left alone");
  // Codex: remove only the demo project table, and only if it was not there before.
  if (!codexTable(backedToml, DEMO_REPO)) {
    const text = readFileSync(CODEX_TOML, "utf8");
    const found = codexTable(text, DEMO_REPO);
    if (found) {
      const { lines, start, end } = found;
      const out = [...lines.slice(0, start), ...lines.slice(end)];
      // A table leaves one blank line behind it: do not stack two.
      const joined = out.join("\n").replace(/\n{3,}/g, "\n\n");
      const tmp = `${CODEX_TOML}.demo-untrust.tmp`;
      writeFileSync(tmp, joined, { mode: statSync(CODEX_TOML).mode });
      renameSync(tmp, CODEX_TOML);
      log("removed the demo project table from ~/.codex/config.toml");
    } else log("~/.codex/config.toml has no demo project table");
  } else
    log(
      "the demo folder was in ~/.codex/config.toml before the take: left alone",
    );
  diffAgainstBackup();
}

function diffAgainstBackup() {
  const before = JSON.parse(readFileSync(join(BACKUP, "claude.json"), "utf8"));
  const after = JSON.parse(readFileSync(CLAUDE_JSON, "utf8"));
  const keys = (o) => Object.keys(o ?? {});
  const added = keys(after.projects).filter(
    (k) => !(k in (before.projects ?? {})),
  );
  const removed = keys(before.projects).filter(
    (k) => !(k in (after.projects ?? {})),
  );
  const top = [...new Set([...keys(before), ...keys(after)])].filter(
    (k) =>
      k !== "projects" &&
      JSON.stringify(before[k]) !== JSON.stringify(after[k]),
  );
  log("~/.claude.json vs backup:");
  log("  projects added:", added, " removed:", removed);
  log("  other top-level keys that differ (Claude Code's own churn):", top);
  log(
    "  mcpServers.lanework unchanged:",
    JSON.stringify(before.mcpServers?.lanework) ===
      JSON.stringify(after.mcpServers?.lanework),
    JSON.stringify(after.mcpServers?.lanework),
  );
  const toml = spawnSync("diff", [join(BACKUP, "config.toml"), CODEX_TOML], {
    encoding: "utf8",
  });
  log("~/.codex/config.toml vs backup:", toml.stdout.trim() || "identical");
}

if (flag("backup", false)) {
  backup();
  process.exit(0);
}
if (flag("untrust", false)) {
  untrust();
  process.exit(0);
}

// ── Take folder ─────────────────────────────────────────────────────────────

const pad = (n) => String(n).padStart(2, "0");
const now = new Date();
const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`;
const TAKE = resolve(
  String(
    flag("out", join(repoRoot, ".agents/scratch/demo-video/takes", stamp)),
  ),
);
const FRAMES = join(TAKE, "frames");
mkdirSync(FRAMES, { recursive: true });
log(`take folder ${TAKE}`);

if (!existsSync(join(APP_HOME, "data.sqlite"))) {
  console.error("No demo profile: run `mise run demo:seed -- --reset` first.");
  process.exit(1);
}

const require = createRequire(join(desktop, "package.json"));
const { chromium } = require("@playwright/test");
const { Database } = require("bun:sqlite");

// ── The app ─────────────────────────────────────────────────────────────────

let started = null;

async function cdpUp() {
  try {
    return (await fetch(`http://127.0.0.1:${PORT}/json/version`)).ok;
  } catch {
    return false;
  }
}

async function bootApp() {
  if (await cdpUp()) {
    log(`attaching to the app already on CDP port ${PORT}`);
    return;
  }
  log("booting the dev app on the demo profile");
  const out = join(TAKE, "dev.log");
  started = spawn("bun", ["run", "dev"], {
    cwd: desktop,
    detached: true,
    stdio: ["ignore", openLog(out), openLog(out)],
    env: {
      ...process.env,
      LANEWORK_BROADCAST: "1",
      LANEWORK_HOME: APP_HOME,
      LANEWORK_DEV_USER_DATA: USER_DATA,
      LANEWORK_DEV_DEBUG_PORT: String(PORT),
    },
  });
  const deadline = Date.now() + 120_000;
  while (!(await cdpUp())) {
    if (Date.now() > deadline)
      throw new Error("the dev app did not open its CDP port in 2 minutes");
    await sleep(500);
  }
}

function openLog(path) {
  return require("node:fs").openSync(path, "a");
}

function stopApp() {
  if (!started) return;
  try {
    process.kill(-started.pid, "SIGINT");
  } catch {}
  started = null;
}

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

// ── Reading the board (read-only) ───────────────────────────────────────────

function board() {
  const db = new Database(join(APP_HOME, "data.sqlite"), { readonly: true });
  try {
    const row = db
      .query(
        "SELECT task_id, status, checklist, checkpoint FROM project_issues WHERE title = ? AND deleted_at IS NULL",
      )
      .get(HERO);
    const checklist = JSON.parse(row.checklist);
    const checkpoint = row.checkpoint ? JSON.parse(row.checkpoint) : [];
    return {
      taskId: row.task_id,
      status: row.status,
      verifyTicked: checklist.filter((i) => i.section === "verify" && i.checked)
        .length,
      checkpoints: checkpoint.length,
      agents: checkpoint.map((c) => c.agent),
    };
  } finally {
    db.close();
  }
}

// ── Recording ───────────────────────────────────────────────────────────────

const rec = {
  session: null,
  frames: [], // { ts, file }
  seq: 0,
  minGap: 0, // ms between kept frames; raised while an agent runs
  lastKept: 0,
  meta: null,
  t0: 0,
};

async function startRecording(page) {
  rec.session = await page.context().newCDPSession(page);
  rec.session.on("Page.screencastFrame", async (frame) => {
    const ts = frame.metadata.timestamp * 1000;
    rec.session
      .send("Page.screencastFrameAck", { sessionId: frame.sessionId })
      .catch(() => {});
    if (!rec.meta) rec.meta = frame.metadata;
    if (rec.frames.length && ts - rec.lastKept < rec.minGap) return;
    rec.lastKept = ts;
    const file = join(FRAMES, `${String(rec.seq++).padStart(6, "0")}.jpg`);
    writeFileSync(file, Buffer.from(frame.data, "base64"));
    rec.frames.push({ ts, file });
  });
  await rec.session.send("Page.startScreencast", {
    format: "jpeg",
    quality: 88,
    maxWidth: WIDTH * 2,
    maxHeight: HEIGHT * 2,
    everyNthFrame: 1,
  });
  // The screencast only sends on change: nudge until the first frame lands.
  const until = Date.now() + 10_000;
  while (!rec.frames.length && Date.now() < until) {
    await page.bringToFront();
    await page.mouse.move(6 + (rec.seq % 3), 6);
    await sleep(150);
  }
  if (!rec.frames.length) throw new Error("no screencast frame arrived");
  rec.t0 = rec.frames[0].ts;
}

const wallToT = (wall) => Math.max(0, Math.round(wall - rec.t0));

async function stopRecording() {
  if (!rec.session) return null;
  await rec.session.send("Page.stopScreencast").catch(() => {});
  if (!rec.frames.length) return null;
  const list = [];
  for (let i = 0; i < rec.frames.length; i++) {
    const next = rec.frames[i + 1]?.ts ?? rec.frames[i].ts + 1500;
    list.push(
      `file '${rec.frames[i].file}'`,
      `duration ${Math.max(0.001, (next - rec.frames[i].ts) / 1000).toFixed(3)}`,
    );
  }
  list.push(`file '${rec.frames.at(-1).file}'`);
  const listFile = join(TAKE, "frames.txt");
  writeFileSync(listFile, `${list.join("\n")}\n`);
  const out = join(TAKE, "raw.mp4");
  const result = spawnSync(
    "ffmpeg",
    [
      "-y",
      "-loglevel",
      "error",
      "-f",
      "concat",
      "-safe",
      "0",
      "-i",
      listFile,
      "-vf",
      "fps=30,scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p",
      "-c:v",
      "libx264",
      "-preset",
      "veryfast",
      "-crf",
      "18",
      "-movflags",
      "+faststart",
      out,
    ],
    { encoding: "utf8" },
  );
  if (result.status !== 0) {
    log("ffmpeg failed:", result.stderr);
    return null;
  }
  rmSync(listFile, { force: true });
  if (!flag("keep-frames", false))
    rmSync(FRAMES, { recursive: true, force: true });
  return out;
}

// ── Events ──────────────────────────────────────────────────────────────────

const events = []; // css px until written
const segments = [];
let shot = 0;

function note(action, extra = {}) {
  const event = { t: wallToT(Date.now()), shot, action, ...extra };
  events.push(event);
  return event;
}

const toBox = (box) =>
  box && { x: box.x, y: box.y, w: box.width, h: box.height };

// ── Page helpers ────────────────────────────────────────────────────────────

let page;
let cursor = { x: WIDTH / 2, y: HEIGHT / 2 };

/** The first of these locators that has a visible match. */
async function first(locators, timeout = 15_000, what = "target") {
  const until = Date.now() + timeout;
  for (;;) {
    for (const locator of locators) {
      const one = locator.first();
      if (await one.isVisible().catch(() => false)) return one;
    }
    if (Date.now() > until)
      throw new Stuck(`not found within ${timeout / 1000}s: ${what}`);
    await sleep(200);
  }
}

class Stuck extends Error {}

async function aim(label, locator) {
  await locator.scrollIntoViewIfNeeded().catch(() => {});
  await sleep(120);
  const box = await locator.boundingBox();
  if (!box) throw new Stuck(`no box for ${label}`);
  const x = Math.round(box.x + box.width / 2);
  const y = Math.round(box.y + box.height / 2);
  note("move", {
    label,
    from: { ...cursor },
    point: { x, y },
    bbox: toBox(box),
  });
  await page.mouse.move(x, y, { steps: 14 });
  cursor = { x, y };
  return { x, y, box };
}

async function click(label, locator) {
  const { x, y, box } = await aim(label, locator);
  await sleep(180);
  note("click", { label, point: { x, y }, bbox: toBox(box) });
  await page.mouse.click(x, y);
}

/** A beat for the zoom in post, on a target. */
async function hold(label, ms, locator) {
  const box = locator
    ? toBox(await locator.boundingBox().catch(() => null))
    : null;
  note("hold", { label, ms, bbox: box });
  await sleep(ms);
}

async function caption(text) {
  note("caption", { text });
}

/** Run `fn` as a time-compressible wait: fewer frames, one segment. */
async function waiting(label, fn) {
  const segment = { type: "wait", shot, label, start: wallToT(Date.now()) };
  rec.minGap = 400;
  try {
    return await fn();
  } finally {
    rec.minGap = 0;
    segment.end = wallToT(Date.now());
    segments.push(segment);
  }
}

/** Keep recording and ask the user to click; continue when `done()` is true. */
async function human(label, instruction, done, timeout = HUMAN_TIMEOUT) {
  const segment = {
    type: "human",
    shot,
    label,
    instruction,
    start: wallToT(Date.now()),
  };
  const banner = `\n${"=".repeat(70)}\nHUMAN NEEDED (shot ${shot}): ${instruction}\nThe take keeps recording and continues by itself once it sees the result.\n${"=".repeat(70)}\n`;
  console.log(banner);
  writeFileSync(join(TAKE, "HUMAN_NEEDED.txt"), `${instruction}\n`);
  spawnSync("osascript", [
    "-e",
    `display notification ${JSON.stringify(instruction)} with title "Lanework demo take"`,
  ]);
  rec.minGap = 400;
  try {
    const until = Date.now() + timeout;
    while (!(await done())) {
      if (Date.now() > until)
        throw new Stuck(
          `no human action within ${timeout / 60000} min: ${instruction}`,
        );
      await page.bringToFront().catch(() => {});
      await sleep(500);
    }
  } finally {
    rec.minGap = 0;
    segment.end = wallToT(Date.now());
    segments.push(segment);
    rmSync(join(TAKE, "HUMAN_NEEDED.txt"), { force: true });
  }
  log(`human step done: ${label}`);
}

/** An unexpected permission prompt while an agent works is for the human. */
async function watchPrompts() {
  const prompt = page
    .getByRole("button", { name: /^(Allow|Approve|Allow once|Yes)\b/ })
    .first();
  if (await prompt.isVisible().catch(() => false)) {
    await human(
      "permission prompt",
      "An agent is asking for permission: click Allow in the app window.",
      async () => !(await prompt.isVisible().catch(() => false)),
    );
  }
}

async function openIssues() {
  const link = await first(
    [
      page.getByRole("link", { name: /^Issues$/ }),
      page.getByRole("button", { name: /^Issues$/ }),
      page.locator("nav, aside").getByText("Issues", { exact: true }),
    ],
    10_000,
    "sidebar Issues",
  );
  await click("Issues", link);
  await page
    .getByText("TO-DO", { exact: false })
    .first()
    .waitFor({ timeout: 10_000 });
}

async function openHero() {
  const row = await first(
    [page.getByText(HERO, { exact: true })],
    10_000,
    "hero card row",
  );
  await click("card FE", row);
  await page
    .getByText("Decisions", { exact: true })
    .first()
    .waitFor({ timeout: 10_000 });
}

/** Assign to agent > `agent`, at autonomy `level`. Answers "Trust and start". */
async function assign(agent, level = "Full") {
  const trigger = await first(
    [page.getByRole("button", { name: /^Assign( to agent)?$/ })],
    10_000,
    "Assign to agent",
  );
  await click("Assign to agent", trigger);
  const radio = await first(
    [page.getByRole("menuitemradio", { name: new RegExp(`^${level}`) })],
    8_000,
    `Autonomy ${level}`,
  );
  await hold("menu open", 600, radio);
  await click(`Autonomy ${level}`, radio);
  // The radio may or may not close the menu.
  const row = page.getByRole("menuitem", { name: new RegExp(agent, "i") });
  if (
    !(await row
      .first()
      .isVisible()
      .catch(() => false))
  ) {
    await click("Assign to agent", trigger);
  }
  const item = await first(
    [page.getByRole("menuitem", { name: new RegExp(agent, "i") })],
    8_000,
    `${agent} menu row`,
  );
  await hold(`menu: ${agent}`, 900, item);
  await click(`Assign ${agent}`, item);
  const trust = page.getByRole("button", { name: "Trust and start" });
  const seen = await trust.waitFor({ state: "visible", timeout: 4_000 }).then(
    () => true,
    () => false,
  );
  if (seen) {
    await hold("trust dialog", 700, trust);
    await click("Trust and start", trust);
  }
}

// ── The shots ───────────────────────────────────────────────────────────────

async function prepAgents(projectId) {
  // Cheap model for the agents: the card start reuses the last settings the
  // app ran with, so one throwaway turn on Sonnet sets them, and is stopped
  // at once. (Codex keeps its own default model.)
  const result = await page.evaluate(async (project) => {
    const surface = window.desktop.conversation;
    const settings = {
      model: "claude-sonnet-5-5",
      effort: "medium",
      fast: false,
      permission: "manual",
    };
    const started = await surface.start({
      project,
      text: "Reply with the single word OK.",
      attachments: [],
      settings,
    });
    await surface.stop(project, started.conversation).catch(() => {});
    return surface.lastSettings();
  }, projectId);
  log("agent settings now:", JSON.stringify(result));
  if (result?.model !== "claude-sonnet-5-5")
    log(
      "WARNING: the cheap model was not remembered; Claude will use",
      result?.model,
    );
}

async function playShots() {
  const hero = board();
  log(`hero card ${hero.taskId} in ${hero.status}`);
  if (hero.status !== "todo" || hero.checkpoints)
    throw new Stuck(
      "the demo board is not freshly seeded: run demo:seed -- --reset",
    );

  // Shot 1: the board.
  shot = 1;
  await caption("Your agents' work, on one board");
  await hold("board", 2800, page.getByText(HERO, { exact: true }).first());

  // Shot 2: the card.
  shot = 2;
  await caption("A card with a plan");
  await openHero();
  await hold("card detail", 1500);
  const verify = page.getByText("Verify", { exact: true }).first();
  await verify.scrollIntoViewIfNeeded().catch(() => {});
  await hold("decisions and verify", 1500, verify);
  await page
    .getByText(HERO, { exact: true })
    .first()
    .scrollIntoViewIfNeeded()
    .catch(() => {});
  await page
    .evaluate(() =>
      document.querySelector("[data-card-detail], main")?.scrollTo?.(0, 0),
    )
    .catch(() => {});

  // Shot 3: Claude.
  shot = 3;
  await caption("Start it in Claude Code");
  await assign("Claude");
  await page
    .getByRole("button", { name: "Stop", exact: true })
    .waitFor({ state: "visible", timeout: 60_000 })
    .catch(() => {
      throw new Stuck(
        "Claude's chat never showed a running turn (no Stop button within 60s)",
      );
    });
  await hold("chat opens", 1200);

  // Shot 4: Claude works, then stops mid-task.
  shot = 4;
  await caption("Claude stops mid-task");
  await waiting("Claude works until its first checkpoint", async () => {
    const until = Date.now() + AGENT_TIMEOUT;
    let tickedAt = 0;
    for (;;) {
      const now = board();
      if (now.checkpoints > 0) return now;
      if (now.status === "review" || now.status === "done")
        throw new Stuck(
          `Claude finished the whole card (${now.status}) before it could be stopped`,
        );
      // Ticked but never checkpointed: stop it anyway and ask once, below.
      if (now.verifyTicked > 0) tickedAt ||= Date.now();
      if (tickedAt && Date.now() - tickedAt > 30_000) return now;
      if (Date.now() > until)
        throw new Stuck(
          "Claude wrote no checkpoint and ticked nothing in the time allowed",
        );
      await watchPrompts();
      await sleep(200);
    }
  });
  const stop = page.getByRole("button", { name: "Stop", exact: true });
  const stopClaude = async () => {
    if (await stop.isVisible().catch(() => false)) {
      await click("Stop", stop);
      await stop.waitFor({ state: "hidden", timeout: 20_000 }).catch(() => {});
    }
  };
  await stopClaude();
  await hold("stopped", 1200);
  if (!board().checkpoints) {
    // The card text asks for a checkpoint per item; when Claude skipped it,
    // ask in the chat ourselves (no human typing), then stop it again.
    log("no checkpoint after the first tick: asking Claude for one");
    note("nudge", { label: "ask Claude for a checkpoint" });
    const box = page.getByPlaceholder(/Ask, build/).first();
    await click("composer", box);
    await page.keyboard.type("Call the checkpoint tool now, then stop.", {
      delay: 25,
    });
    await page.keyboard.press("Enter");
    const until = Date.now() + 120_000;
    while (!board().checkpoints && Date.now() < until) await sleep(300);
    await stopClaude();
    if (!board().checkpoints)
      throw new Stuck("Claude still wrote no checkpoint after being asked");
  }
  const afterClaude = board();
  log("after Claude:", JSON.stringify(afterClaude));

  // Shot 5: the checkpoint.
  shot = 5;
  await caption("It left a checkpoint");
  await openIssues();
  await openHero();
  const stopped = await first(
    [page.getByText(/stopped here/)],
    20_000,
    "Checkpoint 'stopped here'",
  );
  await stopped.scrollIntoViewIfNeeded().catch(() => {});
  await hold("Claude Code stopped here", 1800, stopped);
  const details = page.getByText("Details", { exact: true }).first();
  if (await details.isVisible().catch(() => false)) {
    await click("Details", details);
    await hold("checkpoint details", 1200);
  }
  const next = page.getByText("Next step", { exact: true }).first();
  if (await next.isVisible().catch(() => false))
    await hold("Next step", 1200, next);

  // Shot 6: Codex.
  shot = 6;
  await caption("Hand it to Codex");
  await readyToAssign();
  await assign("Codex");

  // Shot 7: Codex reads it and finishes.
  shot = 7;
  await caption("Codex reads it, picks up");
  await hold("Codex chat opens", 1500);
  await waiting("Codex finishes the card", async () => {
    const until = Date.now() + AGENT_TIMEOUT;
    for (;;) {
      const now = board();
      if (now.status === "review" || now.status === "done") return now;
      if (Date.now() > until)
        throw new Stuck(
          `the card did not reach Review in time (status ${now.status}, verify ticked ${now.verifyTicked})`,
        );
      await watchPrompts();
      await sleep(500);
    }
  });
  await hold("Codex done", 1200);

  // Shot 8: changes.
  shot = 8;
  await caption("Changes land in your repo");
  const commits = await first(
    [
      page.getByRole("link", { name: /^Commits/ }),
      page.getByRole("button", { name: /^Commits/ }),
      page.locator("nav, aside").getByText(/^Commits/),
    ],
    10_000,
    "sidebar Commits",
  );
  await click("Commits", commits);
  // Codex may or may not have committed: dirty files mean Changes, a clean
  // tree with a new commit means History on that commit.
  const dirty = spawnSync("git", ["status", "--porcelain"], {
    cwd: DEMO_REPO,
    encoding: "utf8",
  }).stdout.trim();
  const commitCount = Number(
    spawnSync("git", ["rev-list", "--count", "HEAD"], {
      cwd: DEMO_REPO,
      encoding: "utf8",
    }).stdout.trim(),
  );
  const view = dirty ? "Changes" : commitCount > 1 ? "History" : "Changes";
  log(
    `shot 8 view: ${view} (dirty files: ${dirty ? dirty.split("\n").length : 0}, commits: ${commitCount})`,
  );
  note("shot8-view", { label: view });
  if (view === "History") await caption("Codex's commit, in your repo");
  const tab = await first(
    [
      page.getByRole("tab", { name: view }),
      page.getByText(view, { exact: true }),
    ],
    10_000,
    `${view} tab`,
  );
  await click(view, tab);
  if (view === "Changes") {
    const files = await first(
      [page.getByText(/\d+ changed files?/)],
      15_000,
      "changed files header",
    );
    await hold("changed files", 1200, files);
    const todos = page.getByText("todos.js", { exact: false }).first();
    if (await todos.isVisible().catch(() => false)) {
      await click("src/todos.js", todos);
      await hold("diff", 1800);
    }
  } else {
    // The newest commit is the first row; the initial commit is the last.
    const rows = page.getByText(/^(feat|fix|chore|docs|test|refactor)/);
    const newest = await first([rows], 15_000, "newest commit row");
    await hold("history", 1000, newest);
    await click("newest commit", newest);
    await hold("commit diff", 2000);
  }

  // Shot 9: review.
  shot = 9;
  await caption("Verified. Waiting for you.");
  await openIssues();
  const review = page.getByText("REVIEW", { exact: false }).first();
  await hold("Review lane", 1500, review);
  await openHero();
  await hold("verified card", 1800);
  log("after Codex:", JSON.stringify(board()));
}

/**
 * After Stop the header may say "Open session" for a while (a tab not yet
 * exited, or a presence from the last MCP call). It flips to "Assign to
 * agent" by itself; wait for that, and only close the Claude tab when
 * "Open session" has stayed for 25 s.
 */
async function readyToAssign() {
  const assignBtn = page.getByRole("button", { name: /^Assign( to agent)?$/ });
  const openBtn = page.getByRole("button", { name: "Open session" });
  const state = async () => {
    if (
      await assignBtn
        .first()
        .isVisible()
        .catch(() => false)
    )
      return "assign";
    if (
      await openBtn
        .first()
        .isVisible()
        .catch(() => false)
    )
      return "open";
    return null;
  };
  /** Wait up to `ms` for the header to say "assign". */
  const settle = async (ms) => {
    const until = Date.now() + ms;
    while (Date.now() < until) {
      if ((await state()) === "assign") return true;
      await sleep(250);
    }
    return false;
  };
  if (await settle(25_000)) return;
  log("header still not 'Assign to agent': closing the Claude tab");
  note("workaround", { label: "close the Claude tab" });
  if ((await state()) === "open") {
    await click("Open session", openBtn.first()).catch(() => {});
    await sleep(1200);
    await page.keyboard.press("Meta+w");
    await sleep(800);
    await openIssues();
    await openHero();
    if (await settle(15_000)) return;
  }
  await human(
    "Open session",
    'The card header does not say "Assign to agent". Close the Claude chat tab, then open the FE-04 card in Issues until its header says "Assign to agent".',
    async () => (await state()) === "assign",
  );
}

// ── Main ────────────────────────────────────────────────────────────────────

let browser;
let failure = null;
let video = null;

try {
  await bootApp();
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${PORT}`);
  page =
    browser
      .contexts()[0]
      .pages()
      .find((p) => p.url().includes(":5175")) ??
    browser.contexts()[0].pages()[0];
  if (!page) throw new Error("no app page over CDP");
  await page.bringToFront();

  // Electron's CDP has no Browser.* window calls: pin the page's viewport to
  // 1440x900 at 2x instead. The screencast records that viewport whatever the
  // real window's size, so the take is the same on any screen.
  const pageSession = await page.context().newCDPSession(page);
  await pageSession.send("Emulation.setDeviceMetricsOverride", {
    width: WIDTH,
    height: HEIGHT,
    deviceScaleFactor: 2,
    mobile: false,
  });
  await sleep(600);
  const viewport = await page.evaluate(() => ({
    w: innerWidth,
    h: innerHeight,
    dpr: devicePixelRatio,
  }));
  log("viewport", JSON.stringify(viewport));

  await page.goto(`http://127.0.0.1:5175/w/${SLUG}/issues`);
  await page
    .getByText(HERO, { exact: true })
    .first()
    .waitFor({ timeout: 30_000 });
  // Dismiss the sidebar's "Continue anywhere" card so it is not in frame: its
  // close button is the one icon-only button in the card's own container.
  await page.evaluate(() => {
    const title = [...document.querySelectorAll("*")].find(
      (el) =>
        el.children.length === 0 && el.textContent === "Continue anywhere",
    );
    for (let el = title; el && el !== document.body; el = el.parentElement) {
      const close = [...el.querySelectorAll("button")].find(
        (b) => !b.textContent.trim(),
      );
      if (close) return close.click();
    }
  });

  const projectId = JSON.parse(
    readFileSync(join(APP_HOME, "projects/local/active.json"), "utf8"),
  ).activeId;
  await prepAgents(projectId);

  await startRecording(page);
  log(`recording; t0 = first frame`);
  note("start", { viewport });
  await playShots();
  log("all nine shots played");
} catch (error) {
  failure = error;
  console.error(`\nSTUCK in shot ${shot}: ${error.message}\n`);
  if (page)
    await page.screenshot({ path: join(TAKE, "stuck.png") }).catch(() => {});
} finally {
  if (rec.session) note("end", { stuck: failure ? failure.message : null });
  await sleep(1200);
  video = await stopRecording().catch((e) => {
    log("stopRecording failed", e.message);
    return null;
  });
  let size = null;
  if (video) {
    const probe = spawnSync(
      "ffprobe",
      [
        "-v",
        "error",
        "-select_streams",
        "v:0",
        "-show_entries",
        "stream=width,height:format=duration",
        "-of",
        "json",
        video,
      ],
      { encoding: "utf8" },
    );
    try {
      const info = JSON.parse(probe.stdout);
      size = {
        width: info.streams[0].width,
        height: info.streams[0].height,
        durationSec: Number(info.format.duration),
      };
    } catch {}
  }
  const scale = size && rec.meta ? size.width / rec.meta.deviceWidth : null;
  const px = (n) => (scale ? Math.round(n * scale * 10) / 10 : n);
  const pt = (p) => p && { x: px(p.x), y: px(p.y) };
  const bx = (b) => b && { x: px(b.x), y: px(b.y), w: px(b.w), h: px(b.h) };
  const outEvents = events.map((e) => ({
    ...e,
    ...(e.point ? { point: pt(e.point) } : {}),
    ...(e.from ? { from: pt(e.from) } : {}),
    ...(e.bbox !== undefined ? { bbox: bx(e.bbox) } : {}),
  }));
  writeFileSync(
    join(TAKE, "events.json"),
    `${JSON.stringify(
      {
        take: stamp,
        completed: !failure,
        stuck: failure ? { shot, reason: failure.message } : null,
        video: video ? { file: "raw.mp4", ...size, fps: 30 } : null,
        coordinates:
          "video pixels, origin top-left; t in ms from the first video frame",
        viewportCss: rec.meta
          ? { width: rec.meta.deviceWidth, height: rec.meta.deviceHeight }
          : null,
        cssToVideoScale: scale,
        shots: 9,
        events: outEvents,
        segments,
      },
      null,
      2,
    )}\n`,
  );
  await browser?.close().catch(() => {});
  stopApp();
  log(
    failure ? "take ended early" : "take complete",
    video
      ? `${video} (${size?.durationSec?.toFixed(1)}s, ${size?.width}x${size?.height})`
      : "no video",
  );
  process.exit(failure ? 2 : 0);
}
