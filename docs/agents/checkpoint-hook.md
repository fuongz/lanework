# The checkpoint hook

One script, `apps/desktop/electron/hook/lanework-checkpoint.ts`, leaves a
checkpoint on the card a session is working (BE-17), so another agent can
resume it. Root `AGENTS.md` § "Checkpoints and resuming a card" covers what a
checkpoint is and how to resume one; this page covers where the hook is
installed and when it runs.

## Where it is installed

| Install | File | Events |
| --- | --- | --- |
| Desktop app, Claude Code (Settings → Agents) | `~/.claude/settings.json` | `Stop`, `StopFailure`, `PreCompact`, `SessionStart` (matcher `compact`) |
| Desktop app, Codex | `~/.codex/hooks.json` | `Stop` |
| Desktop app, OpenCode | `~/.config/opencode/plugins/` | `session.idle` |
| Plugin, Claude Code (INF-03) | `plugins/lanework/hooks/hooks.json` in lanework-dev/plugins | `Stop`, `PreCompact`, `SessionStart` (matcher `compact`); `StopFailure` must be added there by hand (BE-59) |

Every app entry runs the same command, `'<app home>/hooks/lanework-checkpoint'
--agent claude-code|codex`. The plugin's hook stands down whenever the app's
is in `~/.claude/settings.json` **and can run** (BE-59/D5), for every event, so
one compaction is never checkpointed twice. It can run when the shim exists,
and the app binary and bundled hook the shim names exist. If the app was
deleted or moved, the entry in `settings.json` stays but does nothing, so the
plugin's hook takes over.

An app install from before FE-117 (Stop only) gets the two compaction entries
on the next launch, once. An install from before BE-59 gets `StopFailure` the
same way, once, and only that entry (`stopFailureEvent` in the hooks'
`config.json`). An entry you remove after that stays removed; turning the
switch off and on again puts all four back.

The shim (`~/.lanew/hooks/lanework-checkpoint`) starts with
`[ -x <app> ] && [ -f <hook> ] || exit 0`: with the app gone it exits 0 and
prints nothing, instead of failing on every turn (BE-59/D5).

## When it runs and what it does

| Event | Output to the session | What it does |
| --- | --- | --- |
| `Stop` | none | A checkpoint from the transcript, in a detached worker. Skipped when nothing changed within a minute. |
| `StopFailure` | none | The same checkpoint, never skipped, its summary starting `[turn failed: <error>]` and naming the error (`rate_limit`, …). `Stop` does not run on that turn. |
| `PreCompact` | one fixed text (Claude Code), card or not | The same checkpoint, never skipped, its summary starting `[pre-compact, manual]` or `[pre-compact, auto]`. Leaves a marker for the next `SessionStart`. Prints the text below (BE-65). |
| `SessionStart`, source `compact` | one reminder, or none | Takes the marker; if the session is bound to a card, asks the model to record its next step and to re-run a check before reporting it. |

`nextStep` comes only from the model, through the MCP `checkpoint` tool. The
riskiest moment to lose it is compaction, so after one the hook adds this to
the model's context, through `hookSpecificOutput.additionalContext`:

> Lanework: the context was just compacted while you were working FE-117 on
> board Lanework (b6a40239-…). Before continuing, call the lanework
> `checkpoint` tool for card FE-117 with `next_step` (and a `summary` of where
> the work stands). Re-run a check before you report its result: any result
> from before the compaction may be out of date.

The board part (BE-65) comes from what the `PreCompact` worker already had at
hand, through the marker: the bound card's own board (BE-70), with its id, and
the name for a local board. A cloud board
shows its id only, and a worker that was offline or had not finished names no
board. No call is made just for it. The board id and name are checked against a
plain-character pattern before they are printed.

### What PreCompact prints (BE-65)

Claude Code appends a `PreCompact` hook's stdout to the compaction
instructions (read from the installed 2.1.358; see below). So for **every**
Claude Code session with the hook, bound to a card or not (D1), the hook
prints this one text:

> When you write the summary, keep: the user's exact words and titles as they
> typed them; every standing "do not" rule; every open question; and the last
> tool result, saying whether it finished. Mark each check result (a build,
> typecheck, lint or test run) as "before compaction", so it is not taken as
> current.

It is a constant (`PRECOMPACT_INSTRUCTION` in `compaction.ts`): no id, no
variable, the same bytes in every session, so the prompt cache is not touched.
Codex gets nothing (what it does with `PreCompact` output is not established).

This **changes FE-117's rule** that `PreCompact` prints nothing (D3). It is
an experiment (D4): **remove it again if 10 or more compactions show no
improvement** in what the summaries keep.

- **Bound to a card** means what it means on Stop (BE-59/D1): the last card a
  lanework WRITE tool (`create_review`, `checkpoint`, `toggle_item`,
  `set_status`, `update_review`, `review_card`) was called with and the server
  accepted, or the id `create_review` returned, else a task id the user typed
  (which is how `Work on BE-59.` at the session's start counts). A read
  (`get_review`) and a refused write bind nothing. No card, no reminder.
- **Once per compaction**: `PreCompact` writes
  `~/.cache/lanework/checkpoint/compact-<sha256(session)>.json`; the
  `SessionStart` that follows renames it away before reading it. No marker (no
  `PreCompact` seen, another run took it, or older than 15 minutes) means
  silence.
- **Prompt cache** (INF-07): the reminder is a fixed template, only the task
  id and the board vary, and each must look like one (`FE-117`). Compaction
  rebuilds the context anyway. Nothing is printed on `Stop`. `PreCompact`
  prints only the constant text above, which Claude Code appends to the
  compaction instructions.

Failures, the pre-compact checkpoints and the reminders are logged to
`~/.cache/lanework/checkpoint/hook.log`, never to the session.

## What a checkpoint keeps of a turn (BE-59)

- **The tail** (D6): the last reply is the END of the turn's text: the last
  message whole when it fits, then earlier text from the end back, 5,000
  characters in all, an ellipsis where the front was cut. Claude's
  `last_assistant_message` (sent on `Stop`) is used when the transcript has not
  caught up; the CLI's own "API Error: …" line is never taken as a reply.
- **A conductor's turns** (D2): a conductor's messages are wrapped in
  `<lanework_conductor …>`; the request is the envelope's last `<user_request>`,
  so each of its turns starts clean. A handoff block (`<lanework-handoff`)
  yields the text after `User message:`. Any other `<lanework_…>` block, such
  as a `<lanework_sessions>` note, is no typed text and no request, but it does
  start a turn (the conductor answers it): the earlier replies stop piling up
  and the request of the turn before stays. The CLI's own tags (`<command-name>`,
  …) still start nothing.
- **A turn ended by an API error** (D3, Claude Code): `StopFailure` carries
  `error` (e.g. `rate_limit`) and `last_assistant_message` (the error text, not
  a reply). The checkpoint says the turn ended on that error and keeps what the
  session had written before it. Fixtures: `electron/hook/fixtures/`, captured
  from Claude Code 2.1.358.
- **Unsent checkpoints** (D4): a cloud send that fails on the network, a
  timeout, a 408, 429 or 5xx is kept in
  `~/.cache/lanework/checkpoint/pending-<sha256(session)>.json` (mode 0600,
  already redacted, one per session, the newest wins) and sent, once, after the
  next checkpoint that lands; stale after 7 days. Any other 4xx is dropped (it
  would fail again). `failure.json` there holds the newest failure; Settings →
  Agents shows "Not delivered: …" until a later checkpoint lands. Local boards
  have no outbox: a failed local write is only shown.
- **Local retention** matches the cloud's: the newest 5 plus the newest one
  with a `nextStep`, at most 6 per card, written in the same transaction as the
  insert (`keepCheckpoints`).

## Which board a checkpoint goes to (BE-70)

- **The bound card's own board** (D1): a session is bound to the card of its
  last accepted write together with that write's `board_id` (and
  `create_review`'s `board_id` for the card it minted). Claude Code, Codex
  (structured items and the code-mode fallback) and OpenCode all read it from
  the call's arguments. The checkpoint goes to that board: a live local board
  with that id (the offline server's `board_id` is the local project id), else
  the cloud board with it. A local board since moved to the cloud (FE-122)
  answers with its cloud id, here and in the outbox. A `board_id` that is not
  a plain id (`[A-Za-z0-9_-]{1,64}`) counts as none.
- **No board, the remote decides**: a card bound by a task id the user typed
  has no board, and goes to the repo's board as before (the one local board
  linked to `origin`, else the cloud board linked to it).
- **Another repo's board** (D2): when the bound board is not this repo's (or
  that cannot be told, e.g. the lookup failed), the checkpoint keeps its text,
  files and commands but leaves out the git part and the WIP snapshot: whoever
  resumes the card in the other repo could not use them.
- **The outbox** keeps the board with the checkpoint, so a resent one goes to
  the same board; one saved before BE-70 has none and the remote decides.
- A 403/404/409 on a bound board does not forget the repo's cached board: that
  board was never looked up through the remote.

### StopFailure on Codex and OpenCode

Not built. **Codex** 0.180 lists `Stop`, `SubagentStop`, `SessionStart`,
`SessionEnd`, `PreCompact`, `PostCompact`, `PreToolUse`, `PostToolUse`,
`PermissionRequest`, `UserPromptSubmit` and `Notification`; there is no
`StopFailure` (read from the installed binary's strings; the vendor's docs were
not consulted). What a failed Codex turn runs, if any, is not established.
**OpenCode** has `session.error` beside `session.idle` (the app's plugin
listens to `session.idle` only), so an equivalent exists; whether `session.idle`
also fires after an error is not established.

## Credentials, approval and the WIP ref

The app rewrites `~/.lanew/hooks/lanework-checkpoint` on each launch and runs it
under its own Node, so no bun is needed. The hook costs no model quota, redacts
secrets on the machine, and uses the app's machine credential from the Keychain
(revoking the machine revokes the hook).

### What `redact()` removes (BE-61)

`electron/hook/redact.ts` cleans every checkpoint before it leaves the machine:
the last reply (its last 5,000 characters), the request (2,000) and each command. It also
decides whether a WIP snapshot may be pushed: an added line `redact()` would
change keeps the snapshot home. The rules come from `@lanework/contracts`
(`src/redact/patterns.ts`), the one copy the cloud and this app share. The
bundlers inline them, so the hook and the renderer load no package at run time.

- **Vendor prefixes:** GitHub, GitLab, Stripe, Anthropic, OpenAI, AWS, Google,
  Slack, SendGrid, Vercel, Supabase, Cloudflare, Linear, Notion, Groq, Docker,
  DigitalOcean, Shopify, Sentry, Postman, New Relic, Databricks, Twilio, Mailgun,
  Atlassian, Telegram bot tokens, Discord webhook URLs and `Cookie:` headers.
  Add a new vendor in the contracts repo: one line there plus a row in its
  `src/redact/samples.ts`, then bump the pin here.
- **`KEY=value`:** three shapes, and when unsure it redacts.
  - A quoted literal of 4 or more characters after any secret-looking name.
  - Env style: an `UPPER_SNAKE` name before `=` or `:` (`DB_PASS` counts,
    `BYPASS` does not), or any secret name after `export`. Any unquoted value
    is redacted except a whole reference: `$UPPER_NAME`, `${NAME}` or
    `$(...)`. `${NAME:-default}` is redacted, since the default can be the
    secret, and `$ecret99pass` is not upper case, so it reads as a password.
    With `:` or a spaced `=` (docker-compose, YAML, TypeScript), a primitive
    type, a call or a member chain without digits also stays.
  - Code style (any other secret name before `:` or `=`, value on the same
    line): a value that mixes letters and digits is redacted unless it is a
    call, a generic or a typed-array name (`Uint8Array`). Otherwise it is
    redacted unless it is recognisably code: a primitive type or keyword, a
    capitalised type, a member access, a camelCase identifier, a `$`
    reference, or a number. A bare number counts as code after a token name
    (`maxTokens: 200000`) but not after a password-like name (`password`,
    `pwd`, `pass`, `passphrase`, `secret`).
- **`<private>…</private>`:** blocks are removed from the request, the reply and
  the commands, and from every other text that goes through `redact()` (mobile
  wire, board view, permission summaries). An unclosed `<private>` hides
  everything after it.
- **Samples:** `REDACT_SAMPLES` from `@lanework/contracts` is one table of texts that must and
  must not change; `electron/hook/redact.test.ts` runs every row bare and inside
  a sentence.

Codex runs a new hook only after you approve it in Codex, once (`/hooks`); the
app never approves it for you. Hooks are on by default in current Codex — only
`[features] hooks = false` in `~/.codex/config.toml` turns them off.

A second switch in Settings → Agents, off by default, also force-pushes the
uncommitted working tree (tracked changes plus untracked, non-ignored files) to
`refs/lanework/wip/<task-id>` — a ref on no branch; your branch, index and
history are never touched.

## The plugin (INF-03)

Without the app, Claude Code users install the plugin from
[lanework-dev/plugins](https://github.com/lanework-dev/plugins):
`/plugin marketplace add lanework-dev/plugins`, `/plugin install lanework@lanework`,
then `! lanework login`. Its bundle, `plugins/lanework/bin/lanework-checkpoint.cjs`,
is committed there and built from this repo's `apps/desktop/electron/hook/`.
Once the gate passes on a push to main, `.github/workflows/plugin-sync.yml`
runs (INF-18): it rebuilds the bundle and, when it changed, opens or refreshes the `sync/hook` PR there with
the bundle, `build.json` and a patch bump of the plugin's version (secret
`PLUGINS_SYNC_TOKEN` in the `plugin-sync` environment). By hand: `bun run build:plugin` writes into a clone of
the plugins repo (`--out <dir>`, `LANEWORK_PLUGINS_DIR`, or
`../lanework-dev/plugins`); commit the bundle and `build.json` there.
`build.json` names the commit here it came from; the plugins repo's CI
rebuilds from that commit and fails on any difference. This repo carries no
copy of the hook of its own — two installs would checkpoint every turn twice.

## Codex (FE-117/D5)

Codex 0.165 lists `PreCompact`, `PostCompact` and `SessionStart` (source
`compact`) among its hook events, with the same input shape as Claude Code.
The app still installs Codex's `Stop` hook only. Each new entry needs its own
approval in Codex (`/hooks`), which Settings does not track, and nothing
documents that Codex starts a `compact` session after it compacts. The hook
script already handles both events if they are ever registered.
