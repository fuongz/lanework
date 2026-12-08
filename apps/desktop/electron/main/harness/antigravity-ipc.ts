// The IPC for Antigravity's install and sign-in (BE-25/D6, D9): what Settings ›
// Agents calls. Every handler checks its arguments; the renderer names a
// method and an instance, never a command, a path or a URL.

import { isAntigravityAuthMethod } from "../../../shared/accounts";
import {
  type AgyCredentialsInput,
  antigravityChannels,
} from "../../../shared/antigravity-setup";
import type { AgentModel } from "../../../shared/conversation";
import {
  antigravityMcpPref,
  setAntigravityMcpPref,
} from "../agent-setup/prefs";
import {
  agyState,
  cancelInstall,
  installViaScript,
  onAgyChanged,
} from "../antigravity/installation";
import {
  cancelLogin,
  loginView,
  saveCredentials,
  signInStatus,
  signOut,
  startLogin,
  submitLoginCode,
} from "../antigravity/login";
import { handle } from "../ipc";
import { arity, id } from "../ipc-args";
import { clearAntigravityUsage } from "../terminal/usage";

function text(value: unknown, max = 200): string {
  if (typeof value !== "string" || value.length > max)
    throw new Error("Expected a short text");
  return value;
}

function gcpOf(
  value: unknown,
): { project: string; location: string } | undefined {
  if (value === undefined || value === null) return undefined;
  const raw = value as { project?: unknown; location?: unknown };
  return { project: text(raw.project), location: text(raw.location) };
}

function credentialsOf(value: unknown): AgyCredentialsInput {
  const raw = (value ?? {}) as Record<string, unknown>;
  const method = raw.method;
  if (
    !isAntigravityAuthMethod(method) ||
    (method !== "api-key" && method !== "vertex" && method !== "enterprise")
  )
    throw new Error("That method keeps no credentials.");
  return {
    instanceId: id(raw.instanceId),
    method,
    apiKey: raw.apiKey === undefined ? undefined : text(raw.apiKey, 512),
    gcpProject: raw.gcpProject === undefined ? undefined : text(raw.gcpProject),
    gcpLocation:
      raw.gcpLocation === undefined ? undefined : text(raw.gcpLocation),
  };
}

type ModelSource = () => Promise<AgentModel[]>;
let modelSource: ModelSource = async () => [];

/**
 * Wire where the picker's `agy:` models come from: the conversation engine
 * (BE-25/W1), which asks a running `agy acp` for them. Until it is set the
 * list is empty, so no agy model can be picked.
 */
export function setAntigravityModelSource(source: ModelSource): void {
  modelSource = source;
}

/**
 * @param onInstalled Called when the install state changed, so the harness
 *   list re-probes (the version and install tier shown there).
 */
export function registerAntigravity(
  devUrl: string | undefined,
  onInstalled: () => void,
): void {
  let last = "";
  onAgyChanged((state) => {
    // Only a finished step changes what the probe would find.
    const key = `${state.install.state}:${state.path}`;
    if (key === last) return;
    last = key;
    if (state.install.state === "done" || state.install.state === "idle")
      onInstalled();
  });
  handle(antigravityChannels.state, devUrl, async (args) => {
    arity(args, 0, "state takes no arguments");
    return agyState(true);
  });
  handle(antigravityChannels.models, devUrl, async (args) => {
    arity(args, 0, "models takes no arguments");
    return modelSource();
  });
  handle(antigravityChannels.installScript, devUrl, async (args) => {
    arity(args, 0, "installScript takes no arguments");
    return installViaScript();
  });
  handle(antigravityChannels.cancelInstall, devUrl, async (args) => {
    arity(args, 0, "cancelInstall takes no arguments");
    return cancelInstall();
  });
  handle(antigravityChannels.signInStatus, devUrl, async (args) => {
    const [instance] = arity(args, 1, "signInStatus takes an instance");
    return signInStatus(id(instance));
  });
  handle(antigravityChannels.startLogin, devUrl, async (args) => {
    if (args.length < 2 || args.length > 3)
      throw new Error("startLogin takes an instance, a method and a project");
    return startLogin(id(args[0]), args[1], gcpOf(args[2]));
  });
  handle(antigravityChannels.submitCode, devUrl, async (args) => {
    const [instance, code] = arity(
      args,
      2,
      "submitCode takes an instance and a code",
    );
    return submitLoginCode(id(instance), code);
  });
  handle(antigravityChannels.cancelLogin, devUrl, async (args) => {
    const [instance] = arity(args, 1, "cancelLogin takes an instance");
    return cancelLogin(id(instance));
  });
  handle(antigravityChannels.saveCredentials, devUrl, async (args) => {
    const [input] = arity(args, 1, "saveCredentials takes one object");
    return saveCredentials(credentialsOf(input));
  });
  handle(antigravityChannels.signOut, devUrl, async (args) => {
    const [instance] = arity(args, 1, "signOut takes an instance");
    const instanceId = id(instance);
    const status = await signOut(instanceId);
    // BE-25/D16: the signed-out account's quota is no longer shown.
    clearAntigravityUsage(instanceId);
    return status;
  });
  handle(antigravityChannels.mcpPrefs, devUrl, async (args) => {
    arity(args, 0, "mcpPrefs takes no arguments");
    return antigravityMcpPref();
  });
  handle(antigravityChannels.setMcpPref, devUrl, async (args) => {
    const [key, on] = arity(args, 2, "setMcpPref takes a key and a flag");
    if ((key !== "board" && key !== "kit") || typeof on !== "boolean")
      throw new Error("Expected board or kit, and on or off");
    await setAntigravityMcpPref(key, on);
    return antigravityMcpPref();
  });
  void loginView;
}
