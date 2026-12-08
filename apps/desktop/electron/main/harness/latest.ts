// The newest version of an agent CLI, from wherever its install method gets
// updates: Homebrew for a cask or formula, npm for the rest.
import type { HarnessAgent, InstallMethod } from "../../../shared/harness";
import {
  brewNameOf,
  cleanVersion,
  NPM_PACKAGES,
  parseBrewOutdated,
} from "./rules";
import { afterMarker, runInLoginShell, type ShellOptions } from "./shell";

const NPM_REGISTRY = "https://registry.npmjs.org";

/** Google's auto-updater: one small manifest per platform target. */
const AGY_MANIFEST_BASE =
  "https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests";

/** The manifest target for this machine, or null for one Google skips. */
function agyTarget(): string | null {
  const os =
    process.platform === "darwin"
      ? "darwin"
      : process.platform === "linux"
        ? "linux"
        : null;
  const cpu =
    process.arch === "arm64"
      ? "arm64"
      : process.arch === "x64"
        ? "amd64"
        : null;
  return os && cpu ? `${os}_${cpu}` : null;
}

/**
 * agy's newest version, from the manifest `agy update` itself asks.
 *
 * NOTE: Read only: the version string is the one field taken. The archive
 * URL and its hash in the body are never fetched or followed.
 */
async function fromAgyManifest(options: LatestOptions): Promise<string | null> {
  const target = agyTarget();
  if (!target) return null;
  try {
    const response = await fetch(
      `${options.agyManifest ?? AGY_MANIFEST_BASE}/${target}.json`,
      {
        headers: { accept: "application/json" },
        signal: AbortSignal.timeout(options.timeoutMs ?? 5_000),
      },
    );
    if (!response.ok) return null;
    const body = (await response.json()) as { version?: unknown } | null;
    return cleanVersion(body?.version);
  } catch {
    return null;
  }
}

interface LatestOptions extends Partial<ShellOptions> {
  /** agy's manifest base. A spec points it somewhere unreachable. */
  agyManifest?: string;
  /** The npm registry. A spec points it somewhere unreachable. */
  registry?: string;
}

const BREW_MARKER = "__lanework_harness_brew__";

async function fromBrew(
  method: "brew-cask" | "brew-formula",
  realPath: string | null,
  installed: string | null,
  options: LatestOptions,
): Promise<string | null> {
  const name = brewNameOf(realPath);
  if (!name) return null;
  const cask = method === "brew-cask" ? " --cask" : "";
  // `brew` runs through the login shell, because it is only on the profile's
  // PATH. No `brew` there means no marker, which reads as unknown, never as an
  // error. No auto-update: `outdated` reads what brew already knows and never
  // refreshes taps.
  const { stdout } = await runInLoginShell(
    `command -v brew >/dev/null 2>&1 && printf '\\n%s\\n' '${BREW_MARKER}' && HOMEBREW_NO_AUTO_UPDATE=1 brew outdated --json=v2${cask} ${name} 2>/dev/null`,
    {
      shell: options.shell,
      env: options.env,
      timeoutMs: options.timeoutMs ?? 20_000,
    },
  );
  const json = afterMarker(stdout, BREW_MARKER);
  return json === null
    ? null
    : parseBrewOutdated(
        json,
        method === "brew-cask" ? "cask" : "formula",
        name,
        installed,
      );
}

async function fromNpm(
  agent: HarnessAgent,
  options: LatestOptions,
): Promise<string | null> {
  const registry = (options.registry ?? NPM_REGISTRY).replace(/\/+$/, "");
  try {
    const response = await fetch(`${registry}/${NPM_PACKAGES[agent]}/latest`, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(options.timeoutMs ?? 5_000),
    });
    if (!response.ok) return null;
    const body = (await response.json()) as { version?: unknown } | null;
    return cleanVersion(body?.version);
  } catch {
    return null;
  }
}

/**
 * The newest version this CLI's install method offers.
 *
 * Never throws: an unknown latest only means no island. Claude's native
 * installer updates from the same releases npm publishes, so `native` asks npm
 * too.
 *
 * @returns Null when it is not known: offline, no `brew`, a registry that
 *   answered nonsense, or an install the app cannot place.
 */
export async function latestVersion(
  agent: HarnessAgent,
  method: InstallMethod,
  realPath: string | null,
  installed: string | null,
  options: LatestOptions = {},
): Promise<string | null> {
  if (process.platform === "win32") return null;
  if (agent === "antigravity") return fromAgyManifest(options);
  try {
    switch (method) {
      case "brew-cask":
      case "brew-formula":
        return await fromBrew(method, realPath, installed, options);
      case "native":
      case "npm":
        return await fromNpm(agent, options);
      default:
        return null;
    }
  } catch {
    return null;
  }
}
