// Signing an Antigravity instance in (BE-25/D6), and the environment its
// `agy` runs in.
//
// Four methods, one profile (`GEMINI_HOME`) per instance:
//
// - Google account and Gemini Enterprise: `agy acp --login` in the
//   instance's profile. Its output carries an accounts.google.com link,
//   which is opened in the browser; the code Google shows is pasted back and
//   written to the process's stdin. agy keeps the token in the profile.
// - Gemini API key and Agent Platform (Vertex): a key kept encrypted with
//   `safeStorage` (like Jev's), handed to agy only as an environment
//   variable (`GEMINI_API_KEY`, `GOOGLE_API_KEY`). Never an argument, never
//   a file of agy's, never sent back to the renderer.
//
// NOTE: Lanework never writes into `~/.gemini`: every instance runs on its
// own `profileDir()`. The child's ambient Google variables are stripped, so
// a `GOOGLE_API_KEY` in the user's shell cannot sign an instance in as
// someone it is not.
import { type ChildProcess, spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { safeStorage, shell } from "electron";
import {
  ANTIGRAVITY_AUTH_LABELS,
  type AntigravityAuthMethod,
  antigravityAuthUsesBrowser,
  isAntigravityAuthMethod,
} from "../../../shared/accounts";
import {
  type AgyCredentialsInput,
  type AgyLoginView,
  type AgySignInStatus,
  antigravityChannels,
} from "../../../shared/antigravity-setup";
import { broadcast } from "../ipc";
import { usableAgy } from "./installation";
import {
  AGY_APP_DATA_NAME,
  AGY_DEFAULT_INSTANCE_ID,
  antigravityHomeDir,
  profileAppDataDir,
  profileDir,
  usageHomeDir,
} from "./paths";

/** The `auth.type` agy's `settings.json` names for each method. */
const SETTINGS_TYPE: Record<AntigravityAuthMethod, string> = {
  google: "oauth-personal",
  enterprise: "oauth-business",
  "api-key": "gemini-api-key",
  vertex: "agent-platform",
};

/** Where agy keeps a browser sign-in's token inside the profile. */
const TOKEN_FILES = ["antigravity-oauth-token", "acp_token.json"] as const;

/** Variables that would sign the child in as someone else. */
const STRIPPED = new Set([
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "GOOGLE_APPLICATION_CREDENTIALS",
  "GOOGLE_CLOUD_PROJECT",
  "GOOGLE_CLOUD_LOCATION",
  "GOOGLE_CLOUD_QUOTA_PROJECT",
  "GOOGLE_GENAI_USE_VERTEXAI",
  "GCLOUD_PROJECT",
  "CLOUDSDK_CORE_PROJECT",
  "AGY_ACP_CCPA_PROJECT",
  "AGY_ACP_ENABLE_OAUTH",
  "GEMINI_HOME",
  "AGY_CLI_FORCE_FILE_TOKEN_STORAGE",
  "AGY_CLI_DISABLE_AUTO_UPDATE",
  "BROWSER",
  "PYTHONUNBUFFERED",
  "ELECTRON_RUN_AS_NODE",
]);

// ── Profile files ──────────────────────────────────────────────────────────

interface ProfileSettings {
  method: AntigravityAuthMethod | null;
  project: string;
  location: string;
}

function settingsPath(instanceId: string): string {
  return join(profileAppDataDir(instanceId), "settings.json");
}

async function readSettings(instanceId: string): Promise<ProfileSettings> {
  try {
    const parsed = JSON.parse(
      await readFile(settingsPath(instanceId), "utf8"),
    ) as {
      auth?: { type?: unknown };
      gcp?: { project?: unknown; location?: unknown };
    };
    const type = parsed.auth?.type;
    const method =
      (Object.entries(SETTINGS_TYPE).find(([, value]) => value === type)?.[0] as
        | AntigravityAuthMethod
        | undefined) ?? null;
    const text = (value: unknown) => (typeof value === "string" ? value : "");
    return {
      method,
      project: text(parsed.gcp?.project),
      location: text(parsed.gcp?.location),
    };
  } catch {
    return { method: null, project: "", location: "" };
  }
}

/** `auth.type` names the method (so a native logout clears only its own); never a credential. */
async function writeSettings(
  instanceId: string,
  method: AntigravityAuthMethod,
  gcp: { project: string; location: string },
): Promise<void> {
  const dir = profileAppDataDir(instanceId);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const body = {
    auth: { type: SETTINGS_TYPE[method] },
    ...(gcp.project || gcp.location
      ? {
          gcp: {
            ...(gcp.project ? { project: gcp.project } : {}),
            ...(gcp.location ? { location: gcp.location } : {}),
          },
        }
      : {}),
  };
  await writeFile(
    settingsPath(instanceId),
    `${JSON.stringify(body, null, 2)}\n`,
    {
      mode: 0o600,
    },
  );
}

// ── The kept API key ───────────────────────────────────────────────────────

function keyFile(instanceId: string): string {
  // `profileDir` validates the id: it can never walk out of the folder.
  return join(
    antigravityHomeDir(),
    "keys",
    `${profileDir(instanceId).split(/[\\/]/).pop()}.bin`,
  );
}

async function writeKey(instanceId: string, key: string): Promise<void> {
  if (!safeStorage.isEncryptionAvailable())
    throw new Error(
      "This system cannot encrypt the key, so Lanework will not keep it.",
    );
  await mkdir(join(antigravityHomeDir(), "keys"), {
    recursive: true,
    mode: 0o700,
  });
  await writeFile(keyFile(instanceId), safeStorage.encryptString(key), {
    mode: 0o600,
  });
}

/** The kept key, decrypted; null when none can be read. Main only. */
function readKey(instanceId: string): string | null {
  try {
    const data = readFileSync(keyFile(instanceId));
    return data.length ? safeStorage.decryptString(data) : null;
  } catch {
    return null;
  }
}

async function hasFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).size > 0;
  } catch {
    return false;
  }
}

// ── The environment ────────────────────────────────────────────────────────

/**
 * The environment `agy` runs in for an instance: the base environment
 * without ambient Google variables, then this instance's profile and, for a
 * key method, its key.
 *
 * NOTE: The one place a key becomes a variable. The conversation engine
 * (BE-25/W1) spawns `agy acp` with this and `extendEnv: false` semantics.
 */
export async function agyEnvironment(
  instanceId: string,
  base: NodeJS.ProcessEnv = process.env,
): Promise<NodeJS.ProcessEnv> {
  const settings = await readSettings(instanceId);
  const env: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(base))
    if (!STRIPPED.has(name.toUpperCase())) env[name] = value;
  const key = readKey(instanceId);
  if (settings.method === "api-key" && key) env.GEMINI_API_KEY = key;
  if (settings.method === "vertex" && key) env.GOOGLE_API_KEY = key;
  // The 1.5 CLI keeps Google sign-ins in one OS keyring entry (macOS
  // Keychain, service "gemini") that every profile shares, the user's own
  // `agy` included. `AGY_CLI_FORCE_FILE_TOKEN_STORAGE` keeps each
  // instance's token in its own profile instead; `SSH_CONNECTION` alone does
  // not (checked on 1.5.26: it still signs in from the keyring).
  if (!settings.method || antigravityAuthUsesBrowser(settings.method))
    env.SSH_CONNECTION = base.SSH_CONNECTION || "127.0.0.1 0 127.0.0.1 0";
  env.GEMINI_HOME = profileDir(instanceId);
  env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE = "1";
  env.AGY_CLI_DISABLE_AUTO_UPDATE = "true";
  env.PYTHONUNBUFFERED = "1";
  return env;
}

/** The arguments of `agy acp` for an instance: fixed words and its profile. */
export function agyAcpArgs(instanceId: string, extra: string[] = []): string[] {
  return [
    "acp",
    "--gemini-dir",
    profileDir(instanceId),
    "--app-data-dir",
    AGY_APP_DATA_NAME,
    ...extra,
  ];
}

// ── Status ─────────────────────────────────────────────────────────────────

/**
 * Whether an instance is signed in, and how: read from files in its own
 * profile. Never opens a token, only sees that one is there.
 */
export async function signInStatus(
  instanceId: string,
): Promise<AgySignInStatus> {
  const settings = await readSettings(instanceId);
  const dir = profileAppDataDir(instanceId);
  const hasToken = (
    await Promise.all(TOKEN_FILES.map((name) => hasFile(join(dir, name))))
  ).some(Boolean);
  const hasKey = readKey(instanceId) !== null;
  const method = settings.method;
  let signedIn = false;
  if (method === "api-key") signedIn = hasKey;
  else if (method === "vertex")
    signedIn = hasKey || !!(settings.project && settings.location) || hasToken;
  else signedIn = hasToken;
  return {
    instanceId,
    signedIn,
    method: signedIn ? method : null,
    label: signedIn && method ? ANTIGRAVITY_AUTH_LABELS[method] : null,
    hasKey,
  };
}

// ── Browser sign-in ────────────────────────────────────────────────────────

interface Running {
  child: ChildProcess;
  view: AgyLoginView;
  cwd: string;
  timer: NodeJS.Timeout;
  codeSent: boolean;
}

const running = new Map<string, Running>();
const AUTH_URL = /https:\/\/accounts\.google\.com\/[^\s"'<>]+/;
const LOGIN_TIMEOUT_MS = 10 * 60_000;
const MAX_CODE = 4096;

/** The Google link in a line of agy's output, only when it is exactly that. */
export function googleUrlIn(line: string): string | null {
  const match = AUTH_URL.exec(line);
  if (!match) return null;
  try {
    const url = new URL(match[0]);
    return url.protocol === "https:" &&
      url.hostname === "accounts.google.com" &&
      !url.username &&
      !url.password &&
      match[0].length <= 16_384
      ? url.toString()
      : null;
  } catch {
    return null;
  }
}

function setView(instanceId: string, view: AgyLoginView): AgyLoginView {
  const entry = running.get(instanceId);
  if (entry) entry.view = view;
  broadcast(antigravityChannels.loginChanged, view);
  return view;
}

function end(instanceId: string): void {
  const entry = running.get(instanceId);
  if (!entry) return;
  running.delete(instanceId);
  clearTimeout(entry.timer);
  void rm(entry.cwd, { recursive: true, force: true }).catch(() => {});
}

/** The login in flight for an instance, or idle. */
export function loginView(instanceId: string): AgyLoginView {
  return running.get(instanceId)?.view ?? { instanceId, state: "idle" };
}

/**
 * Run `agy acp --login` for an instance and open the Google link it prints.
 *
 * The flow then waits in `awaiting-code` for {@link submitLoginCode}.
 *
 * @throws When no agy serves, the method is not a browser one, or a login
 *   is already running for the instance.
 */
export async function startLogin(
  instanceId: string,
  method: unknown,
  gcp?: { project: string; location: string },
): Promise<AgyLoginView> {
  if (!isAntigravityAuthMethod(method) || !antigravityAuthUsesBrowser(method))
    throw new Error("That method does not sign in through the browser.");
  profileDir(instanceId); // Validates the id.
  if (running.has(instanceId)) return loginView(instanceId);
  const agy = await usableAgy();
  if (!agy)
    throw new Error(
      "Install Antigravity first: no agy that Lanework serves was found.",
    );
  if (method === "enterprise" && !(gcp?.project && gcp.location))
    throw new Error("Gemini Enterprise needs a GCP project and a location.");

  await mkdir(profileAppDataDir(instanceId), { recursive: true, mode: 0o700 });
  await writeSettings(instanceId, method, {
    project: gcp?.project.trim() ?? "",
    location: gcp?.location.trim() ?? "",
  });
  const cwd = await mkdtemp(join(tmpdir(), "lanework-agy-login-"));
  // Without a display agy prints the link instead of opening a browser here.
  const env = await agyEnvironment(instanceId);
  env.SSH_CONNECTION = process.env.SSH_CONNECTION || "127.0.0.1 0 127.0.0.1 0";
  delete env.DISPLAY;
  delete env.WAYLAND_DISPLAY;
  const child = spawn(agy.binary.path, agyAcpArgs(instanceId, ["--login"]), {
    cwd,
    env,
    stdio: ["pipe", "pipe", "pipe"],
  });
  const entry: Running = {
    child,
    cwd,
    codeSent: false,
    view: { instanceId, state: "starting", method },
    timer: setTimeout(() => child.kill(), LOGIN_TIMEOUT_MS),
  };
  running.set(instanceId, entry);
  setView(instanceId, entry.view);

  let opened = false;
  let stderrTail = "";
  const scan = (stream: NodeJS.ReadableStream, keep: boolean) => {
    let pending = "";
    stream.setEncoding?.("utf8");
    stream.on("data", (chunk: string) => {
      if (keep) stderrTail = (stderrTail + chunk).slice(-400);
      pending += chunk;
      const lines = pending.split(/\r?\n/);
      pending = lines.pop() ?? "";
      if (pending.length > 20_000) pending = "";
      for (const line of lines) {
        if (opened) continue;
        const url = googleUrlIn(line);
        if (!url) continue;
        opened = true;
        void shell.openExternal(url).catch(() => {});
        setView(instanceId, {
          instanceId,
          state: "awaiting-code",
          method,
          url,
        });
      }
    });
  };
  if (child.stdout) scan(child.stdout, false);
  if (child.stderr) scan(child.stderr, true);
  child.stdin?.on("error", () => {});
  child.once("error", (error) => {
    setView(instanceId, {
      instanceId,
      state: "failed",
      message: `Could not start agy: ${error.message}`,
    });
    end(instanceId);
  });
  child.once("close", async (code) => {
    if (!running.has(instanceId)) return;
    const status = code === 0 ? await signInStatus(instanceId) : null;
    if (code === 0 && status?.signedIn)
      setView(instanceId, { instanceId, state: "done", method });
    else if (running.get(instanceId)?.view.state !== "failed")
      setView(instanceId, {
        instanceId,
        state: "failed",
        message:
          code === 0
            ? "agy finished, but no sign-in was stored. Start sign-in again."
            : `agy could not finish the sign-in${stderrTail.trim() ? `:\n${stderrTail.trim()}` : "."}`,
      });
    end(instanceId);
  });
  return entry.view;
}

/**
 * Write the code Google showed to the login process.
 *
 * @throws When no login waits for a code, or the code is not one line.
 */
export function submitLoginCode(
  instanceId: string,
  code: unknown,
): AgyLoginView {
  const entry = running.get(instanceId);
  if (entry?.view.state !== "awaiting-code" || entry.codeSent)
    throw new Error("No sign-in is waiting for a code.");
  if (
    typeof code !== "string" ||
    !code.trim() ||
    code.length > MAX_CODE ||
    /[\r\n]/.test(code.trim())
  )
    throw new Error("Paste the one-line code Google showed.");
  entry.codeSent = true;
  entry.child.stdin?.write(`${code.trim()}\n`);
  return setView(instanceId, {
    instanceId,
    state: "finishing",
    method: entry.view.method,
  });
}

/** Stop a login in flight. */
export function cancelLogin(instanceId: string): AgyLoginView {
  const entry = running.get(instanceId);
  if (entry) {
    entry.child.kill();
    const view = setView(instanceId, { instanceId, state: "idle" });
    end(instanceId);
    return view;
  }
  return { instanceId, state: "idle" };
}

// ── Key methods ────────────────────────────────────────────────────────────

/**
 * Keep an instance's key and project and make it the instance's method.
 *
 * @throws When the input is not valid for the method, or the key cannot be
 *   encrypted.
 */
export async function saveCredentials(
  input: AgyCredentialsInput,
): Promise<AgySignInStatus> {
  profileDir(input.instanceId);
  const { method } = input;
  if (method !== "api-key" && method !== "vertex" && method !== "enterprise")
    throw new Error("That method keeps no credentials.");
  const apiKey = (input.apiKey ?? "").trim();
  const project = (input.gcpProject ?? "").trim();
  const location = (input.gcpLocation ?? "").trim();
  if (apiKey.length > 512 || /\s/.test(apiKey))
    throw new Error("That does not look like an API key.");
  if (method === "api-key" && !apiKey)
    throw new Error("Enter a Gemini API key.");
  if (method === "vertex" && !apiKey && !(project && location))
    throw new Error(
      "Agent Platform needs an API key, or a project and a location.",
    );
  if (method === "enterprise" && !(project && location))
    throw new Error("Gemini Enterprise needs a GCP project and a location.");
  if (apiKey) await writeKey(input.instanceId, apiKey);
  await writeSettings(input.instanceId, method, { project, location });
  return signInStatus(input.instanceId);
}

/** Forget an instance's sign-in: its token files and its kept key. */
export async function signOut(instanceId: string): Promise<AgySignInStatus> {
  cancelLogin(instanceId);
  const dir = profileAppDataDir(instanceId);
  await Promise.all([
    ...TOKEN_FILES.map((name) => rm(join(dir, name), { force: true })),
    rm(keyFile(instanceId), { force: true }),
  ]);
  return signInStatus(instanceId);
}

/** The default instance's sign-in label, for Settings › Harness' account row. */
export async function agyAccountLabel(): Promise<{
  signedIn: boolean;
  label: string | null;
}> {
  const status = await signInStatus(AGY_DEFAULT_INSTANCE_ID);
  return { signedIn: status.signedIn, label: status.label };
}

/**
 * Delete a removed instance's own folders: its private profile, its kept
 * key and its usage home, all under Lanework's `<app home>/antigravity`.
 *
 * Never the default instance, and never anything outside those three
 * places: the user's `~/.gemini` is not reachable from here, because every
 * path is built by `paths.ts` from a validated instance id.
 *
 * @throws When `instanceId` is the default or not a valid instance id.
 */
export async function removeInstanceData(instanceId: string): Promise<void> {
  if (instanceId === AGY_DEFAULT_INSTANCE_ID)
    throw new Error("The default Antigravity instance cannot be removed.");
  cancelLogin(instanceId);
  const home = antigravityHomeDir();
  for (const target of [
    profileDir(instanceId),
    usageHomeDir(instanceId),
    keyFile(instanceId),
  ]) {
    // Belt and braces: each must sit strictly inside the Antigravity home.
    const inside = relative(home, target);
    if (!inside || inside.startsWith("..") || inside === target)
      throw new Error(
        "Refusing to delete outside Lanework's Antigravity home.",
      );
    await rm(target, { recursive: true, force: true });
  }
}
