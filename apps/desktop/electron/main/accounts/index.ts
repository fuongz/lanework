// Harness instances (FE-195, FE-197): Settings lists, adds, renames and
// removes each harness's instances and signs one in, in Terminal; a
// conversation is moved to another instance; each instance's quota is read.
//
// NOTE: The renderer names an instance id (and, for a conversation, its
// tab, chat or routine), never a folder or a command. Main picks the folder
// from its store and the command from the harness's adapter. Other features
// import `instances.ts`, not this file.
import {
  type AccountHarness,
  type HarnessInstance,
  type InstanceLoginCommand,
  type InstanceSwitch,
  type InstancesList,
  type InstanceTarget,
  instanceChannels,
} from "../../../shared/accounts";
import { shQuote } from "../harness/rules";
import { runInTerminal } from "../harness/terminal";
import { broadcast, handle } from "../ipc";
import {
  assignRoutine,
  conversationInstance,
  ensure,
  envOf,
  forgetAssignments,
  instanceOfTab,
  instanceStore,
  moveOffInstance,
  mustAdapter,
  probeInstance,
  resolveInstance,
  routineInstance,
  switcherOf,
} from "./instances";
import { forgetQuotas, instanceQuota } from "./quota";
import { ACCOUNT_HARNESSES, adapterFor } from "./registry";

function list(): InstancesList {
  const store = instanceStore();
  return {
    instances: store.all(),
    lastPicked: Object.fromEntries(
      ACCOUNT_HARNESSES.map((harness) => [
        harness,
        store.lastPicked(harness).id,
      ]),
    ),
  };
}

function changed(): InstancesList {
  forgetQuotas();
  const current = list();
  broadcast(instanceChannels.changed, current);
  return current;
}

/** The one object argument a handler takes. */
function request(args: unknown[], name: string): Record<string, unknown> {
  const value = args[0];
  if (args.length !== 1 || !value || typeof value !== "object")
    throw new Error(`${name} takes one request`);
  return value as Record<string, unknown>;
}

/** A harness that has instances. */
function harnessArg(value: unknown): AccountHarness {
  return mustAdapter(value).harness;
}

/** An instance named by `{ id }`. */
function instanceArg(args: unknown[], name: string): HarnessInstance {
  return instanceStore().must(request(args, name).id);
}

const ID = /^[A-Za-z0-9._-]{1,200}$/;

/** A conversation target off the wire, every part checked. */
function targetArg(value: unknown): InstanceTarget {
  if (!value || typeof value !== "object")
    throw new Error("A conversation is required");
  const v = value as Record<string, unknown>;
  const id = (key: string): string => {
    const part = v[key];
    if (typeof part !== "string" || !ID.test(part))
      throw new Error(`A ${key} is required`);
    return part;
  };
  switch (v.kind) {
    case "tab":
      return { kind: "tab", id: id("id") };
    case "chat":
      return {
        kind: "chat",
        project: id("project"),
        conversation: id("conversation"),
        harness: harnessArg(v.harness),
      };
    case "routine":
      return { kind: "routine", id: id("id"), harness: harnessArg(v.harness) };
    default:
      throw new Error("Unknown kind of conversation");
  }
}

/**
 * Move a conversation to `instance` (FE-197/D3), and make it the harness's
 * last pick.
 *
 * @throws When the instance is another harness's, or the conversation's
 *   feature cannot move it.
 */
async function setConversationInstance(
  target: InstanceTarget,
  instance: HarnessInstance,
): Promise<InstanceSwitch> {
  // Its links are made before any CLI runs as it.
  await ensure(instance);
  let result: InstanceSwitch;
  if (target.kind === "routine") {
    if (instance.harness !== target.harness)
      throw new Error("That instance is another harness's");
    assignRoutine(target.harness, target.id, instance.id);
    result = { instance, restarted: null, kept: null };
  } else {
    if (target.kind === "chat" && instance.harness !== target.harness)
      throw new Error("That instance is another harness's");
    const switcher = switcherOf(target.kind);
    if (!switcher) throw new Error("Conversations are not ready yet.");
    result = await switcher(target, instance);
  }
  if (await instanceStore().setLastPicked(instance.id)) changed();
  return result;
}

/** The instance a conversation runs on now; null without instances. */
async function instanceOfTarget(
  target: InstanceTarget,
): Promise<HarnessInstance | null> {
  switch (target.kind) {
    case "tab":
      return instanceOfTab(target.id);
    case "chat":
      return resolveInstance(
        target.harness,
        conversationInstance(target.harness, target.conversation),
      );
    case "routine":
      return resolveInstance(
        target.harness,
        routineInstance(target.harness, target.id),
      );
  }
}

/**
 * Sign the instance in, in Terminal (where the CLI can open the browser and
 * ask for a pasted code).
 *
 * The folder and its links are made first, so the CLI writes its credential
 * into the instance and finds everything else where it always does.
 */
async function startLogin(
  instance: HarnessInstance,
): Promise<InstanceLoginCommand> {
  await ensure(instance);
  const env = envOf(instance);
  const command = mustAdapter(instance.harness).loginCommand(instance.dir, env);
  const line = [
    ...Object.entries(command.env).map(
      ([key, value]) => `${key}=${shQuote(value)}`,
    ),
    command.file,
    ...command.args.map(shQuote),
  ].join(" ");
  await runInTerminal(
    `sign-in-${instance.harness}-${instance.id}`,
    line,
    "sign-in",
  );
  return {
    harness: instance.harness,
    id: instance.id,
    file: command.file,
    args: command.args,
    env: command.env,
    line,
  };
}

async function add(harness: unknown, label: unknown): Promise<HarnessInstance> {
  const instance = await instanceStore().add(harnessArg(harness), label);
  await ensure(instance);
  changed();
  return instance;
}

/**
 * Remove an instance's folder and forget it. What runs on it moves to its
 * harness's default now; conversations that named it start there next.
 */
async function remove(instance: HarnessInstance): Promise<void> {
  // Its live tabs and chats restart on the default and resume first, so
  // none keeps running as an account that no longer exists.
  await moveOffInstance(instance);
  await adapterFor(instance.harness)?.onRemove?.(instance);
  await instanceStore().remove(instance.id);
  forgetAssignments(instance.id);
}

export function registerAccounts(devUrl?: string): void {
  // ── FE-197 ──────────────────────────────────────────────────────────────
  handle(instanceChannels.list, devUrl, (args) => {
    if (args.length) throw new Error("list takes no arguments");
    return list();
  });
  handle(instanceChannels.add, devUrl, (args) => {
    const req = request(args, "add");
    return add(req.harness, req.label);
  });
  handle(instanceChannels.rename, devUrl, async (args) => {
    const req = request(args, "rename");
    const instance = await instanceStore().rename(req.id, req.label);
    changed();
    return instance;
  });
  handle(instanceChannels.remove, devUrl, async (args) => {
    await remove(instanceArg(args, "remove"));
    return changed();
  });
  handle(instanceChannels.probe, devUrl, (args) =>
    probeInstance(instanceArg(args, "probe")),
  );
  handle(instanceChannels.startLogin, devUrl, (args) => {
    forgetQuotas();
    return startLogin(instanceArg(args, "startLogin"));
  });
  // NOTE: An instance alone; only percentages and times come back.
  handle(instanceChannels.quota, devUrl, (args) =>
    instanceQuota(instanceArg(args, "quota")),
  );
  handle(instanceChannels.setConversationInstance, devUrl, (args) => {
    const req = request(args, "setConversationInstance");
    return setConversationInstance(
      targetArg(req.target),
      instanceStore().must(req.instanceId),
    );
  });
  handle(instanceChannels.conversationInstance, devUrl, (args) =>
    instanceOfTarget(targetArg(request(args, "conversationInstance").target)),
  );
  handle(instanceChannels.lastPicked, devUrl, (args) =>
    instanceStore().lastPicked(harnessArg(request(args, "lastPicked").harness)),
  );
  handle(instanceChannels.setLastPicked, devUrl, async (args) => {
    const instance = instanceArg(args, "setLastPicked");
    await ensure(instance);
    if (await instanceStore().setLastPicked(instance.id)) return changed();
    return list();
  });

  // Each launch, every instance's links catch up with what the default
  // homes gained since (and drop what FE-197 made private).
  for (const harness of ACCOUNT_HARNESSES)
    for (const instance of instanceStore().list(harness))
      void ensure(instance).catch((error) =>
        console.error(
          `[accounts] could not prepare the ${instance.displayName} instance:`,
          error,
        ),
      );
}
