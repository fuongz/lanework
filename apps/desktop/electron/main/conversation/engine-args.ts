// The Claude CLI's arguments for one conversation process (`engineArgs`).
//
// NOTE: Kept apart from ./engine.ts, which pulls in Electron through its
// accounts and Antigravity imports, so a plain `bun test` can build a
// process's arguments (mcp-args.test.ts, BE-35 git-guard.test.ts). Nothing
// here may import Electron.

import {
  type ComposerSettings,
  checkSettings,
} from "../../../shared/conversation";
import { isAgentSessionId } from "../../../shared/terminal";
import {
  claudeDeniedMcpServers,
  claudeDisallowedTools,
  withDisallowedTools,
} from "../connectors/flags";
import { belowMinimumNow } from "../harness/minimums";
import { type ConnectorPlan, WRITE_TOOLS } from "../orchestration/engine-tap";
import { claudeControlAllowArgs, claudeMcpArgs, type KitMcp } from "./mcp-args";

/**
 * The CLI's arguments for `settings`, every value from a fixed list.
 *
 * A `fresh` conversation has no transcript yet: the CLI starts it under `id`
 * (`--session-id`) instead of resuming it.
 *
 * A folder Claude has not recorded as trusted loads user settings only
 * (FE-77/D3, SX-01): `-p` skips Claude's trust dialog, so the repo's
 * `.claude/settings*.json` hooks, `env` and `apiKeyHelper` would otherwise
 * run unasked. A trusted folder's arguments are unchanged.
 *
 * A `guarded` lead (its run active or paused, FE-136/D1) starts without its
 * edit tools: it delegates instead.
 *
 * A process with the control tools runs their safe ones without asking: a
 * conductor's all of its own, any other `thread_read` (`claudeControlAllowArgs`),
 * an `routine` run's (FE-172) also its schedule_* tools, and the project
 * `assistant`'s (BE-21) its conductors_* ones its policy does not ask before.
 *
 * `connectors` (FE-166) are the MCP servers this process starts without, as
 * `connectorPlan` says: fixed for the process's life, never changed mid-session.
 * They are left unstarted through `deniedMcpServers`, or all claude.ai ones at
 * once through `disableClaudeAiConnectors` (FE-225), and their tools denied
 * as well. A session a conductor started gets the same, from its conductor.
 *
 * `denied` (FE-179) is a conductor's own tool policy, `conductorToolDeny`'s
 * answer: [] for any other process, its sessions and workers included.
 *
 * `ask` (FE-206) is the project Assistant's `permissions.ask` rules, from its
 * autonomy policy: the CLI asks before them even in a mode that would not.
 * [] for any other process.
 *
 * `workerDeny` (BE-35) is a run worker's git deny list, `workerToolDeny`'s
 * answer: [] for any other process. Merged into the same one flag.
 *
 * `cloudWorker` (BE-18) is a worker's cloud `lanework` entry with its role
 * header (`claudeWorkerEntry`); null keeps the user's entry. `worker` starts
 * the local shim with the worker role.
 *
 * @throws When the settings are off the lists or `id` is not a session id.
 */
export function engineArgs(
  id: string,
  value: ComposerSettings,
  fresh = false,
  trusted = true,
  localMcp: string | null = null,
  hint: string | null = null,
  guarded = false,
  controlMcp: string | null = null,
  kitMcp: KitMcp | null = null,
  conductor = false,
  connectors: ConnectorPlan | null = null,
  routine = false,
  denied: readonly string[] = [],
  ask: readonly string[] = [],
  cloudWorker: Record<string, unknown> | null = null,
  worker = false,
  assistant = false,
  workerDeny: readonly string[] = [],
): string[] {
  const settings = checkSettings(value);
  if (!settings || !isAgentSessionId(id)) throw new Error("Unknown settings");
  const args = [
    "-p",
    "--input-format",
    "stream-json",
    "--output-format",
    "stream-json",
    "--verbose",
    "--include-partial-messages",
    "--replay-user-messages",
    fresh ? "--session-id" : "--resume",
    id,
    "--model",
    settings.model,
    "--effort",
    settings.effort,
    "--permission-mode",
    settings.permission,
    "--permission-prompt-tool",
    "stdio",
  ];
  // `fastMode` is the CLI's own settings key (its init line reports
  // `fast_mode_state`); an account or model without fast mode ignores it.
  // FE-206: the Assistant's ask rules ride in the same flag, never a second.
  // FE-225: so do the switched-off connectors, which then never start.
  const flagSettings: Record<string, unknown> = {};
  if (settings.fast) flagSettings.fastMode = true;
  if (ask.length) flagSettings.permissions = { ask: [...ask] };
  // A process that may use no claude.ai connector unloads the whole set.
  const claudeAiOff = connectors?.claudeAiOff === true;
  if (claudeAiOff) flagSettings.disableClaudeAiConnectors = true;
  const deniedServers = claudeDeniedMcpServers(
    connectors?.deny ?? [],
    claudeAiOff,
  );
  if (deniedServers.length) flagSettings.deniedMcpServers = deniedServers;
  if (Object.keys(flagSettings).length)
    args.push("--settings", JSON.stringify(flagSettings));
  if (!trusted) args.push("--setting-sources", "user");
  // FE-121/D9: this conversation's board is on this machine.
  // FE-155: plus the control tools, for a process holding a control token.
  // FE-158: this build's lwk for the kit, unless its backend is ts.
  // BE-18: a worker's cloud board, with its role header.
  args.push(
    ...claudeMcpArgs(localMcp, controlMcp, kitMcp, cloudWorker, worker),
  );
  // BE-01: what this process may ask of the app, fixed for its life.
  if (hint) args.push("--append-system-prompt", hint);
  if (guarded) args.push("--disallowedTools", [...WRITE_TOOLS].join(","));
  // FE-168/D2: an older Claude Code asks before thread_read as before.
  if (controlMcp)
    args.push(
      ...claudeControlAllowArgs(
        conductor,
        !belowMinimumNow("claude"),
        routine,
        assistant,
      ),
    );
  // FE-166: a run worker holds only the servers `--mcp-config` names.
  if (connectors?.strict) args.push("--strict-mcp-config");
  // NOTE: Merged into the guard's `--disallowedTools` when there is one,
  // never a second flag of its own: the connectors' rules (the backstop
  // behind `deniedMcpServers`), then the conductor's tool policy (FE-179).
  return withDisallowedTools(args, [
    ...claudeDisallowedTools(connectors?.deny ?? []),
    ...denied,
    // BE-35: a run worker's git commands, never a conductor's own.
    ...workerDeny,
  ]);
}
