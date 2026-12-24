// FE-247: Broadcast mode — render-time masking of personal & sensitive info
// when screen-sharing or recording. Pure, deterministic, zero Node/Electron
// imports so it runs in the renderer without touching disk or agent payloads.

import { buildSecretRules } from "@lanework/contracts";

export const broadcastChannels = {
  getState: "broadcast:get-state",
  setEnabled: "broadcast:set-enabled",
  changed: "broadcast:changed",
  contextChanged: "broadcast:context-changed",
} as const;

export interface BroadcastMachineContext {
  homeDir: string;
  username: string;
  accountEmail: string | null;
  gitEmail: string | null;
  hostname: string | null;
  /** Only `owner/name` repos where GitHub `private` flag is true (D9). */
  privateRepos: readonly string[];
}

export interface BroadcastState {
  enabled: boolean;
  context: BroadcastMachineContext;
}

export interface DesktopBroadcastApi {
  getState: () => Promise<BroadcastState>;
  setEnabled: (enabled: boolean) => Promise<boolean>;
  onChanged: (listener: (enabled: boolean) => void) => () => void;
  onContextChanged: (
    listener: (context: BroadcastMachineContext) => void,
  ) => () => void;
}

export const EMPTY_BROADCAST_CONTEXT: BroadcastMachineContext = {
  homeDir: "",
  username: "",
  accountEmail: null,
  gitEmail: null,
  hostname: null,
  privateRepos: [],
};

const SECRET_RULES = buildSecretRules({
  secret: "••••",
  key: "•••• key",
  jwt: "•••• jwt",
  pemPrefix: "•••• $1",
});

// IPv4: four 0-255 octets, not glued to another dot or digit.
const IPV4_RE =
  /(?<![.\d])\b(?:(?:25[0-5]|2[0-4]\d|1?\d\d?)\.){3}(?:25[0-5]|2[0-4]\d|1?\d\d?)\b(?![.\d])/g;

// IPv6: full 8-group or `::`-compressed addresses (avoids `12:34:56` / `std::x`).
const IPV6_RE =
  /(?<![:\w])(?:[0-9a-fA-F]{1,4}:){7}[0-9a-fA-F]{1,4}(?![:\w])|(?<![:\w])(?:[0-9a-fA-F]{1,4}:){1,6}:[0-9a-fA-F]{1,4}(?::[0-9a-fA-F]{1,4}){0,5}(?![:\w])|(?<![:\w])::(?:[0-9a-fA-F]{1,4}:){0,5}[0-9a-fA-F]{1,4}(?![:\w])|(?<![:\w])(?:[0-9a-fA-F]{1,4}:){1,7}:(?![:\w])/g;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Mask personal & sensitive info in `text` for Broadcast mode.
 *
 * Order matters:
 * 1. Secrets (`sk-ant-...`, `ghp_...`, etc.) before paths/usernames so tokens
 *    aren't partially mangled.
 * 2. Home directory (`homeDir` -> `~`) before `username`, so `/Users/alice/x`
 *    becomes `~/x` instead of `/Users/user/x`.
 * 3. Account & git emails -> `••••@••••`.
 * 4. Private GitHub repos (`owner/name`) -> `private-repo`.
 * 5. Hostname -> `••••`, remaining standalone `username` -> `user`.
 * 6. IPv4 / IPv6 addresses -> masked.
 */
export function mask(text: string, context: BroadcastMachineContext): string {
  if (!text) return text;
  let out = text;

  for (const [pattern, replacement] of SECRET_RULES) {
    out = out.replace(pattern, replacement);
  }

  const home = context.homeDir.replace(/[\\/]+$/, "");
  if (home) {
    const homeRe = new RegExp(escapeRegExp(home), "g");
    out = out.replace(homeRe, "~");
  }

  for (const email of [context.accountEmail, context.gitEmail]) {
    const trimmed = email?.trim();
    if (!trimmed) continue;
    const emailRe = new RegExp(escapeRegExp(trimmed), "gi");
    out = out.replace(emailRe, "••••@••••");
  }

  for (const repo of context.privateRepos) {
    const trimmed = repo.trim();
    if (!trimmed) continue;
    const repoRe = new RegExp(escapeRegExp(trimmed), "gi");
    out = out.replace(repoRe, "private-repo");
  }

  const host = context.hostname?.trim();
  if (host) {
    const candidates = new Set<string>([host]);
    const dot = host.indexOf(".");
    if (dot > 2) candidates.add(host.slice(0, dot));
    for (const candidate of [...candidates].sort(
      (a, b) => b.length - a.length,
    )) {
      if (candidate.length < 3) continue;
      const hostRe = new RegExp(`\\b${escapeRegExp(candidate)}\\b`, "gi");
      out = out.replace(hostRe, "••••");
    }
  }

  const user = context.username.trim();
  if (user) {
    const userRe = new RegExp(`\\b${escapeRegExp(user)}\\b`, "g");
    out = out.replace(userRe, "user");
  }

  out = out.replace(IPV4_RE, "•••.•••.•••.•••");
  out = out.replace(IPV6_RE, "••••:••••");

  return out;
}
