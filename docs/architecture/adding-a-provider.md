# Adding an AI Provider (Harness)

This guide explains how to integrate a new AI CLI provider ("harness") into Lanework, using the **Google Antigravity (`agy` over ACP)** integration as the reference case study.

For general process boundaries and app architecture, see [How Lanework works](overview.md) and [Process boundaries](../standards/process-boundaries.md).

---

## 1. Core Concept: `HarnessAgent` vs. `TerminalAgent`

Lanework distinguishes between two tiers of agents in [`apps/desktop/shared/harness.ts`](../../apps/desktop/shared/harness.ts):

- **`TerminalAgent`** (`claude`, `codex`, `opencode`): Runs in PTY terminals, uses transcript watchers and Stop hooks, and also powers headless chats.
- **`HarnessAgent`** (`TerminalAgent | "antigravity"`): Any agent CLI Lanework drives. A chat-only provider like Antigravity joins `HarnessAgent` and `HARNESS_AGENTS` without becoming a `TerminalAgent`, avoiding PTY terminals, hooks, and transcript watchers.

When adding a new provider, decide upfront whether it needs interactive PTY tabs (`TerminalAgent`) or runs purely as a headless chat engine (`HarnessAgent` + `ConversationAgent`).

---

## 2. Case Study Timeline: Antigravity (`agy`)

Antigravity was added in two waves between 2026-12-08 and 2026-12-10:

### Initial wave (`v0.24.0`, BE-25)
- **`a6022bd`** (`feat(desktop): Google Antigravity (agy over ACP) as the fourth harness (BE-25)`): Added 136 files across shared contracts, ACP JSON-RPC client, `antigravity/` installation/profile/login/usage-home modules, `antigravity-engine.ts`, `antigravity-log.ts`, `antigravity-models.ts`, `antigravity-protocol.ts`, `reports/rollup/antigravity*.ts`, `accounts/` adapter, `harness/antigravity-ipc.ts`, preload bridge, Zustand store, and UI components.
- **`db90138` / `054c7b0`** (`v0.24.0`): Documented known limits (private token copy for quota, local DB backfill for Reports, price-change dates, no Pulls for external chats).

### Post-launch fixes & polish (`v0.25.0`, `v0.25.1`, BE-27, BE-28, FE-229)
Real-world usage immediately surfaced edge cases that required targeted follow-ups:
- **`d20ccc6`** (`FE-229`): Hid empty user turns in Antigravity chats when hidden orchestration notes were stripped.
- **`383f567`** (`FE-229`): Preserved single line breaks, sent queued follow-ups on Stop, titled new rail rows from first prompt, preserved image attachment metadata without logging base64, and kept the working indicator past 10 minutes.
- **`7c7250c`** (`BE-27`): Named each agent's own question tool (`AskUserQuestion`, `ask_question`, etc.) in conductor prompts so agents invoke their real tool instead of trailing off.
- **`17ea8e2`**: Stripped inline attachment placeholders (`[name]`) from chat titles.
- **`7ddafd2`** (`v0.25.0`): Added per-model thinking effort (`thought_level`) probing/selector, a quota refresh button, active-model **Limits** row in the context popover, and the root `README.md` entry.
- **`767b75f`** (`v0.25.1`): Added startup healing (`healStuckBackground`) and steady emerald background-job indicators so stale `bg_running` counts do not leave a stuck blue `working` dot.
- **Uncommitted `BE-28` (`apps/desktop/electron/main/antigravity/usage-home.ts`)**: Added `AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "1"` and `AGY_CLI_DISABLE_AUTO_UPDATE: "true"` to `usageEnv`, plus two-way OAuth token sync (`prepareUsageHome` / `settleUsageHome` with `token-sync.json`, `withInstanceLock`, and generation counters) to prevent macOS Keychain prompts and refresh-token races.

---

## 3. End-to-End Integration Checklist by Layer

Use the Antigravity files below as templates when wiring a new provider.

```mermaid
flowchart TD
  UI["Renderer UI (src/stores, components)"] -->|"window.desktop"| IPC["Preload & IPC (preload/index.ts, harness/antigravity-ipc.ts)"]
  IPC --> EngineReg["Conversation Router (conversation/engine.ts)"]
  IPC --> Setup["Setup & Auth (installation.ts, login.ts, profile.ts)"]
  IPC --> UsagePoller["Quota Poller (terminal/usage.ts)"]

  EngineReg --> AgyEngine["Provider Engine (antigravity-engine.ts over acp/client.ts)"]
  AgyEngine -->|"--gemini-dir"| ProfileDir["Isolated Profile (profileAppDataDir)"]
  AgyEngine -->|"writes turns"| JsonlLog["Chat Log (antigravity-log.ts)"]
  AgyEngine -->|"live turn usage"| Rollup["Reports Rollup (reports/rollup/antigravity.ts)"]

  UsagePoller -->|"withInstanceLock + 2-way sync"| UsageHome["Usage Home (usage-home.ts / usageHomeDir)"]
  ProfileDir <-->|"token-sync.json"| UsageHome

  AgyEngine -->|"spawns agy acp"| CliAcp["External CLI (agy acp)"]
  UsageHome -->|"spawns with HOME=usageHomeDir"| CliUsage["External CLI (agy usage --json)"]
  Rollup -->|"backfills *.db"| ProfileDir
```

### A. Shared Contracts & Types (`apps/desktop/shared/`)
All IPC channel names, pure validators, and cross-process types live here (no Node or Electron imports):
- [`shared/harness.ts`](../../apps/desktop/shared/harness.ts): Add the agent id to `HarnessAgent` and `HARNESS_AGENTS`, and define its version floor in `CLI_MINIMUMS` (plus any ceiling/feature floor constants like `ANTIGRAVITY_CEILING` and `ANTIGRAVITY_QUOTA_MINIMUM`).
- [`shared/conversation.ts`](../../apps/desktop/shared/conversation.ts): Add to `ConversationAgent`, `AGENT_LABELS`, model ID validation/prefixing (e.g., `ANTIGRAVITY_MODEL_ID`, `ANTIGRAVITY_MODEL_PREFIX = "agy:"`), and title/attachment helpers.
- [`shared/accounts.ts`](../../apps/desktop/shared/accounts.ts): Add auth method types and labels (`AntigravityAuthMethod`, `ANTIGRAVITY_AUTH_LABELS`, `antigravityAuthUsesBrowser`).
- [`shared/<provider>-setup.ts`](../../apps/desktop/shared/antigravity-setup.ts): Define provider-specific setup/login/MCP-pref IPC channels and state types (e.g., `antigravityChannels`, `AgyState`, `AgyLoginView`, `DesktopAntigravityApi`).
- [`shared/terminal.ts`](../../apps/desktop/shared/terminal.ts), [`shared/reports.ts`](../../apps/desktop/shared/reports.ts), [`shared/usage-forecast.ts`](../../apps/desktop/shared/usage-forecast.ts), [`shared/harness-enabled.ts`](../../apps/desktop/shared/harness-enabled.ts): Extend union types and forecast/report shapes.
- [`shared/conductor-prompt.ts`](../../apps/desktop/shared/conductor-prompt.ts), [`shared/conductor-chains.ts`](../../apps/desktop/shared/conductor-chains.ts), [`shared/conductor-sessions.ts`](../../apps/desktop/shared/conductor-sessions.ts), [`shared/orchestration.ts`](../../apps/desktop/shared/orchestration.ts): Register the provider's ask tool name (`ASK_TOOL`), catalog eligibility, and conductor defaults.

### B. Installation, Probe & Version Gating (`electron/main/harness/` & `electron/main/<provider>/`)
- [`antigravity/paths.ts`](../../apps/desktop/electron/main/antigravity/paths.ts): Define `LANEWORK_HOME`-scoped directories (`antigravityHomeDir`, `profileDir`, `profileAppDataDir`, `usageHomeDir`) so tests never touch the user's real home.
- [`antigravity/installation.ts`](../../apps/desktop/electron/main/antigravity/installation.ts): Probe candidate binaries (`probeBinary`), resolve login-shell `PATH` (`loginPath`), and support in-app install (`installViaScript`).
- [`harness/probe.ts`](../../apps/desktop/electron/main/harness/probe.ts): Add provider-specific probing (`probeAgy`) falling back from login-shell `command -v` to managed/script paths.
- [`harness/rules.ts`](../../apps/desktop/electron/main/harness/rules.ts): Add `NPM_PACKAGES`, `HARNESS_COMMANDS`, `installMethodOf`, and `updateCommandOf`.
- [`harness/latest.ts`](../../apps/desktop/electron/main/harness/latest.ts): Fetch latest version from npm, Homebrew, or the provider's manifest (`fromAgyManifest`).
- [`harness/minimums.ts`](../../apps/desktop/electron/main/harness/minimums.ts): Enforce `belowMinimumNow` and `outOfRange` (including upper version ceilings if needed).

### C. Auth, Profile Isolation & Multi-Account (`electron/main/<provider>/` & `accounts/`)
- [`antigravity/profile.ts`](../../apps/desktop/electron/main/antigravity/profile.ts): Create `0700` per-instance profile directories, link/copy user MCP configs, and build a **clean child environment** (`STRIPPED` ambient keys removed).
- [`antigravity/login.ts`](../../apps/desktop/electron/main/antigravity/login.ts): Handle browser OAuth flows and `safeStorage`-encrypted API keys/Vertex credentials (kept in main's memory, passed only via child env, never returned to renderer).
- [`accounts/adapter.ts`](../../apps/desktop/electron/main/accounts/adapter.ts) & [`accounts/registry.ts`](../../apps/desktop/electron/main/accounts/registry.ts): Implement `AccountAdapter` (including `onRemove` cleanup for private profiles).
- [`harness/accounts.ts`](../../apps/desktop/electron/main/harness/accounts.ts) & [`agent-setup/prefs.ts`](../../apps/desktop/electron/main/agent-setup/prefs.ts): Wire account labels and per-provider MCP toggle preferences.

### D. Conversation Engine & Protocol (`electron/main/conversation/` & `acp/`)
- [`acp/client.ts`](../../apps/desktop/electron/main/acp/client.ts), [`acp/json-rpc.ts`](../../apps/desktop/electron/main/acp/json-rpc.ts), [`acp/schema.ts`](../../apps/desktop/electron/main/acp/schema.ts): Reusable JSON-RPC 2.0 ACP client over stdio (no Electron imports).
- [`conversation/antigravity-engine.ts`](../../apps/desktop/electron/main/conversation/antigravity-engine.ts): Implements `ConversationEngine` (`session/new`, `session/resume`, `session/load`, `session/prompt`, `session/cancel`, `session/set_config_option`, `session/request_permission`).
- [`conversation/antigravity-protocol.ts`](../../apps/desktop/electron/main/conversation/antigravity-protocol.ts): Pure mapping of ACP `session/update` tool calls and permission requests into Lanework `ToolCall` / `PermissionSubject` shapes.
- [`conversation/antigravity-log.ts`](../../apps/desktop/electron/main/conversation/antigravity-log.ts): Lanework's own JSONL transcript log under `<app home>/antigravity/conversations/<id>.jsonl` (used when the CLI's native history format is opaque or undocumented).
- [`conversation/engine.ts`](../../apps/desktop/electron/main/conversation/engine.ts) & [`conversation/index.ts`](../../apps/desktop/electron/main/conversation/index.ts): Register the engine in `createEngines` and handle token counts, model caching, and turn queuing.
- [`conversation/mcp-args.ts`](../../apps/desktop/electron/main/conversation/mcp-args.ts): Build `mcpServers` entries for `lanework`, `lanework-kit`, and `lanework_control` (passing `CONTROL_ROLE_ENV` and `SESSIONS_ENV`).

```mermaid
sequenceDiagram
  participant UI as "Renderer UI"
  participant Main as "conversation/engine.ts"
  participant Engine as "antigravity-engine.ts"
  participant CLI as "agy acp (ACP stdio)"
  participant Log as "antigravity-log.ts"

  UI->>Main: "Send prompt (sessionId, text, attachments)"
  Main->>Engine: "send(turn)"
  opt "First turn in process"
    Engine->>CLI: "initialize (no terminal, no file writes)"
    CLI-->>Engine: "InitializeResult"
    Engine->>CLI: "authenticate (method)"
    Engine->>CLI: "session/new or session/resume (mcpServers)"
    CLI-->>Engine: "SessionSetup (sessionId, configOptions)"
  end
  Engine->>Log: "Append user turn (JSONL)"
  Engine->>CLI: "session/prompt (content blocks)"
  loop "Streaming turn"
    CLI-->>Engine: "session/update (text, tool_call, usage)"
    Engine-->>UI: "ConversationEvent (delta / tool update)"
    opt "Supervised mode tool approval"
      CLI->>Engine: "session/request_permission"
      Engine-->>UI: "PermissionRequest card"
      UI-->>Engine: "PermissionAnswer"
      Engine-->>CLI: "PermissionOutcome"
    end
  end
  CLI-->>Engine: "PromptResult (stopReason, usage)"
  Engine->>Log: "Write assistant turn (JSONL)"
  Engine-->>UI: "Turn complete & rollup recorded"
```

### E. Models & Thinking Effort
- [`conversation/antigravity-models.ts`](../../apps/desktop/electron/main/conversation/antigravity-models.ts): Parse `model` and `thought_level` config options (`modelOption`, `thoughtOption`, `effortsOf`, `effortWithin`), prefix model IDs (`agy:<id>`), and persist discovered models in app settings.
- [`conversation/antigravity-engine.ts`](../../apps/desktop/electron/main/conversation/antigravity-engine.ts): Export `probeAntigravityOptions` to discover available models and per-model effort levels when none are cached yet.
- [`conversation/models-list.ts`](../../apps/desktop/electron/main/conversation/models-list.ts): Merge the provider's models into the global model catalog.

### F. Usage & Quota Polling (`electron/main/terminal/usage.ts` & `antigravity/usage-home.ts`)
- [`antigravity/usage-home.ts`](../../apps/desktop/electron/main/antigravity/usage-home.ts): Isolated `HOME` for `agy usage --json`, `parseAgyUsage`, `quotaGroupOf`, and `readAgyUsage`.
- [`terminal/usage.ts`](../../apps/desktop/electron/main/terminal/usage.ts) & [`terminal/usage-history.ts`](../../apps/desktop/electron/main/terminal/usage-history.ts): Poll quota windows (`antigravityWindowsNow`), support manual refresh, and record usage history.
- [`accounts/quota.ts`](../../apps/desktop/electron/main/accounts/quota.ts) & [`orchestration/quota.ts`](../../apps/desktop/electron/main/orchestration/quota.ts): Map models to quota groups (`antigravityGroupOf`) for account-level and conductor-level quota checks.

### G. Reports & Token Rollup (`electron/main/reports/rollup/`)
- [`reports/rollup/antigravity.ts`](../../apps/desktop/electron/main/reports/rollup/antigravity.ts): Record live ACP turn usage (`recordAntigravityTurn`) and backfill historical conversations (`scanAntigravity`), deduplicating against `liveFirstAt` so turns are never double-counted.
- [`reports/rollup/antigravity-decode.ts`](../../apps/desktop/electron/main/reports/rollup/antigravity-decode.ts): Read-only decoder for `agy`'s local `conversations/*.db` protobuf blobs.
- [`reports/rollup/homes.ts`](../../apps/desktop/electron/main/reports/rollup/homes.ts), [`scan.ts`](../../apps/desktop/electron/main/reports/rollup/scan.ts), [`ledger.ts`](../../apps/desktop/electron/main/reports/rollup/ledger.ts), [`store.ts`](../../apps/desktop/electron/main/reports/rollup/store.ts), [`index.ts`](../../apps/desktop/electron/main/reports/rollup/index.ts): Register the provider's history roots and rollup scanner.

### H. Orchestration, Conductors & MCP Control
- [`orchestration/runtime.ts`](../../apps/desktop/electron/main/orchestration/runtime.ts) & [`orchestration/engine-tap.ts`](../../apps/desktop/electron/main/orchestration/engine-tap.ts): Add the provider to `PolicyAgent`, lead/worker model selection, and session routing.
- [`electron/mcp-control/tools.ts`](../../apps/desktop/electron/mcp-control/tools.ts): Add the provider to `AGENTS` and tool schemas so conductors can spawn/message workers on it.

### I. IPC & Preload
- [`harness/antigravity-ipc.ts`](../../apps/desktop/electron/main/harness/antigravity-ipc.ts): Register IPC handlers (`registerAntigravity`) and push state/login updates.
- [`harness/index.ts`](../../apps/desktop/electron/main/harness/index.ts) & [`harness/enabled.ts`](../../apps/desktop/electron/main/harness/enabled.ts): Wire registration, enable/disable toggles, and update execution.
- [`electron/preload/index.ts`](../../apps/desktop/electron/preload/index.ts): Expose the typed `DesktopAntigravityApi` bridge under `window.desktop.harness.antigravity`.

### J. Frontend UI, Stores & Docs
- [`src/stores/antigravity.ts`](../../apps/desktop/src/stores/antigravity.ts): Zustand store subscribing to `changed` and `loginChanged` events.
- [`src/components/ui/svgs/antigravity.tsx`](../../apps/desktop/src/components/ui/svgs/antigravity.tsx) & [`src/components/shared/agents/agent-mark.tsx`](../../apps/desktop/src/components/shared/agents/agent-mark.tsx): Provider icon and badge.
- Settings, shell & conversation UI:
  - Settings page & header (`src/components/shared/settings/`, `src/routes/settings/harness.$cli.tsx`)
  - Composer model/effort menus (`src/components/shared/conversation/composer*.tsx`)
  - Usage strip & forecast island (`src/components/features/shell/agent-usage-strip.tsx`, `usage-forecast-island.tsx`)
  - Context popover (`src/components/shared/agents/conversation-facts.tsx`)
  - Reports charts & cost table (`src/components/shared/reports/`, `src/lib/session-cost.ts`)
- Root [`README.md`](../../README.md): Add the new harness to the supported agents list.

### Recommended Build Order

```mermaid
flowchart LR
  S1["1. Shared Contracts (shared/)"] --> S2["2. Discovery & Probe (paths, installation, probe)"]
  S2 --> S3["3. Auth & Profile (profile, login, accounts)"]
  S3 --> S4["4. Engine & Models (acp, engine, models, rules)"]
  S4 --> S5["5. Usage & Rollup (usage-home, rollup)"]
  S5 --> S6["6. IPC & UI (preload, stores, settings, composer)"]
  S6 --> S7["7. Verification (typecheck, build, isolation smoke)"]
```

---

## 4. Pitfalls & Lessons Learned from Antigravity

Every item below came from a real bug or architectural constraint discovered during `BE-25`, `FE-229`, `BE-27`, and `BE-28`:

1. **macOS Keychain breaks under a private `$HOME` (`AGY_CLI_FORCE_FILE_TOKEN_STORAGE`)**
   - `agy` 1.5 stores Google OAuth sign-ins in the macOS Keychain (`service "gemini"`) by default, which every profile shares—including the user's personal `agy`. Even setting `SSH_CONNECTION` alone was insufficient on `agy` 1.5.26.
   - Running `agy usage --json` under an isolated `HOME` without file-token storage triggers macOS `"Keychain Not Found"` dialogs on token refresh.
   - **Fix**: Set `AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "1"` in **every** spawned `agy` environment (`login.ts`, `profile.ts`, and `usageEnv` in `usage-home.ts`), and strip ambient credential env vars (`GEMINI_API_KEY`, `GOOGLE_API_KEY`, etc.).

2. **Avoid symlinking data dirs for quota polling; use two-way token sync (`BE-28`)**
   - `agy usage --json` has no `--gemini-dir` flag and reads `.gemini/antigravity-cli/` under `$HOME`. Pointing `$HOME` at the real profile or symlinking the whole `agy` data directory risks concurrent writes and corrupting/overwriting rotated OAuth refresh tokens when `agy usage` and `agy acp` run simultaneously.
   - **Fix** (`usage-home.ts`): Copy only the `antigravity-oauth-token` file (never opened or parsed by Lanework) into a private `usageHomeDir` using `0600` atomic temp-file renames, serialize runs per instance with `withInstanceLock`, and perform **two-way sync** (`prepareUsageHome` before, `settleUsageHome` after) tracked via a `token-sync.json` stamp sidecar (`size`, `mtimeMs`, `ino`) and a `clearUsageHome` generation counter. If both sides changed, the profile wins.

```mermaid
sequenceDiagram
  participant Poller as "terminal/usage.ts"
  participant Sync as "usage-home.ts (withInstanceLock)"
  participant Profile as "profileAppDataDir (token)"
  participant Private as "usageHomeDir (copy + token-sync.json)"
  participant CLI as "agy usage --json"

  Poller->>Sync: "readAgyUsage(instanceId)"
  Sync->>Profile: "stat token file"
  alt "Profile changed or copy missing"
    Sync->>Private: "prepareUsageHome: atomic 0600 copy + update stamps"
  end
  Sync->>CLI: "spawn with HOME=usageHomeDir, AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1"
  CLI-->>Sync: "JSON quota + exit code (may rotate OAuth token)"
  Sync->>Private: "settleUsageHome: stat copy & profile"
  alt "Only copy changed (and generation unchanged)"
    Sync->>Profile: "atomic 0600 copy back + update token-sync.json"
  else "Both changed"
    Note over Sync,Profile: "Profile wins; next run overwrites copy"
  end
  Sync-->>Poller: "Parsed quota windows or status"
```

3. **Suppress CLI auto-updates during probes and sessions**
   - Background self-updates during `--version`, `acp --help`, or `usage --json` cause hangs, version drift mid-session, or unexpected stdout.
   - **Fix**: Always set `AGY_CLI_DISABLE_AUTO_UPDATE: "true"` in `probeEnv()`, `agyEnvironment()`, `agyEnv()`, and `usageEnv()`.

4. **GUI-launched Electron has a minimal `PATH`**
   - macOS GUI apps do not inherit `~/.zshrc` / `~/.bash_profile` `PATH` entries, so `execFile("agy")` fails even when `agy` works in Terminal.
   - **Fix**: Probe via `runInLoginShell` with explicit start/end markers (`probeShell` in `harness/probe.ts`, `loginPath` in `antigravity/installation.ts`) and fall back to known install-script locations.

5. **Model ID collisions across providers**
   - `agy` serves Claude and GPT models alongside Gemini models. Storing bare model IDs (e.g., `claude-sonnet-4-5`) would route them to the Claude engine.
   - **Fix**: Namespace every model ID with a provider prefix (`agy:<id>`, `ANTIGRAVITY_MODEL_PREFIX`) and strip the prefix only when talking to `agy`.

6. **ACP capability negotiation affects edit behavior**
   - In `antigravity-engine.ts`, `initialize` intentionally advertises **no terminal** and **no file writes**, because advertising file-write capability causes `agy` to swap structured diff edits for whole-file writes.
   - Because `agy` keeps its native history in an undocumented protobuf SQLite format, Lanework writes its own JSONL chat log (`antigravity-log.ts`) for UI rendering while still letting `agy` resume via `session/resume` / `session/load`.

7. **Empty user turns when stripping hidden orchestration blocks (`FE-229`)**
   - Main injects `<lanework_orchestration>` / `<lanework_sessions>` notes into turns. When `antigravity-log.ts` strips hidden blocks, a note-only user turn becomes empty text with no attachments, rendering a blank bubble on reload.
   - **Fix** (`visibleTurns` in `src/lib/orchestration-prompt.ts`): Drop user turns whose `visibleText(turn.text)` is blank and `turn.attachments.length === 0`.

8. **Chat title attachment placeholders (`17ea8e2`)**
   - Inline attachment placeholders like `[screenshot.png]` leaked into auto-generated rail/header titles.
   - **Fix** (`shared/conversation.ts`, `terminal/index.ts`, `conversation-view.tsx`): Strip attachment-matching `[name]` placeholders when deriving chat titles, falling back to image-count labels when a prompt has only images.

9. **Name each provider's ask tool in conductor prompts (`BE-27`)**
   - Generic instructions to "ask the user" caused non-Claude agents to trail off with `"see below"` instead of invoking their structured question tool.
   - **Fix** (`ASK_TOOL` in `shared/conductor-prompt.ts`): Explicitly map each `ConversationAgent` to its real tool name (`claude: "the AskUserQuestion tool"`, `antigravity: "the ask_question tool"`, etc.).

10. **Stuck working dots & long-running turn indicators (`FE-229`, `v0.25.1`)**
    - Ensure the working indicator persists past 10 minutes for long ACP turns (`383f567`), and ensure background-task counters are healed on startup (`healStuckBackground` in `electron/main/sessions/heal.ts`, `767b75f`) so stale background counts do not leave a permanent blue `working` dot.

11. **Enforce both version floor and ceiling**
    - `belowMinimum` alone does not guard against breaking major versions (e.g., `agy` 2.0). Pair `CLI_MINIMUMS` with an explicit ceiling (`ANTIGRAVITY_CEILING`) checked in `outOfRange` (`harness/minimums.ts`) and `agyServeOf` (`shared/antigravity-setup.ts`).

---

## 5. Verification & Release Checklist

Before shipping a new provider:

1. **Process boundaries & typecheck**: Run `bun run typecheck` and `bun run build` in `apps/desktop/` (see [Process boundaries](../standards/process-boundaries.md) to ensure shared/plain-Node modules never import Electron).
2. **Isolation check**: Verify with `LANEWORK_HOME` pointed at a temp directory that probing, signing in, running a chat, and polling quota never read or write the user's real `~/.<provider>` config or OS keychain.
3. **End-to-end smoke checks** (when booting the built app):
   - Install/probe detection, version floor/ceiling warnings, and in-app update feedback.
   - Sign-in, multi-account switching, and sign-out (confirming user's external CLI session stays signed in).
   - New chat, streaming text, tool calls, permission card in Supervised mode, steer, Stop, resume, and handoff to/from another harness.
   - Model & effort selector persistence, quota popover + manual refresh, and Reports token/cost rollup.
   - Conductor lead & worker execution with `lanework`, `lanework-kit`, and `lanework_control` MCP servers.
4. **Release notes & README**: Add a `.agents/release-notes/YYYY-MM-DD-vX.Y.Z.md` entry (including known limits) and update `README.md`.
