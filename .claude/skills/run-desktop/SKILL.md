---
name: run-desktop
description: Launch the built Lanework desktop app (Electron, apps/desktop) and drive it like a user — navigate, click, read the screen, screenshot — in an isolated local-mode profile. Use to check a change in the real app (not the test suite), e.g. Pull requests, Changes, History, Settings.
---

# Run the desktop app

A Playwright `_electron` driver for `apps/desktop/dist`. Not a test: it runs
no spec, so the repo's "no tests unless asked" rule does not block it. It does
drive the real app, so keep it read-only on GitHub (no merge, review or
comment) unless the user asked for that.

## Before

```bash
bun run build          # the driver runs dist/, not the sources
```

## Launch

From the repo root, commands on stdin, one per line:

```bash
node .claude/skills/run-desktop/driver.mjs [--folder <path>] [--gh real|missing|loggedout|offline] [--shots <dir>] [--no-setup] <<'EOF'
goto /w/lanework/pulls?status=merged
wait 5000
shot pulls
click Harness update island
tab Summary
text Activity
quit
EOF
```

What setup does (skip with `--no-setup`):

- Temp `LANEWORK_HOME` and userData. The real `~/.lanew` and login are never
  touched.
- Temp agent config, always (also with `--no-setup`): `LANEWORK_TEST_AGENT_HOME`,
  `CLAUDE_CONFIG_DIR`, `CODEX_HOME` and `LANEWORK_HOOK_SECRET_FILE` all point
  under the temp profile, as `apps/desktop/tests/auth-fixtures.ts`
  `agentConfigEnv` does. The app's `lanework` MCP entry and Stop hook land
  there, so the real `~/.claude.json`, `~/.claude/settings.json` and Codex
  config are not rewritten. The flip side: the app sees no real Claude Code
  or Codex sessions, memory or settings, only the empty temp ones.
- Welcome → Continue → **Skip for now** (local mode), then creates project
  **Lanework** (slug `lanework`) and links `--folder` (default: this repo)
  through the folder-chooser seam `LANEWORK_TEST_FOLDERS`.
- `--seed-claude <file.jsonl>` copies one Claude transcript into the temp
  agent config under `--folder`, so a real (e.g. long) chat can be opened.
  The original is only read.
- `--profile <dir> --home <dir>` keep the app's state between runs, to check
  what survives a restart: set up once, then relaunch with the same two
  directories and `--no-setup`. Without them every run is a fresh temp profile.
- `--gh missing` points `LANEWORK_GH_PATH` at nothing; `--gh loggedout` wraps
  the real `gh` with an empty config until the `gh-login` command;
  `--gh offline` answers every call with gh's "error connecting" text.

## Commands

| Command | Does |
| --- | --- |
| `goto <path>` | `app://lanework<path>`, e.g. `/w/lanework/changes`, `/settings/projects` |
| `click <text>` | first element with that text (`/regex/i` works) |
| `button <name>` / `tab <name>` | by ARIA role and accessible name |
| `fill "<label>" <value>` | type into a labelled field |
| `size <w> <h>` | resize the window, to check a narrow layout |
| `press <key>` | e.g. `ControlOrMeta+n` |
| `drag <x1> <y1> <x2> <y2>` | press at one point, move to the other, release; window coordinates (a 1x screenshot's, half a 2x one's) |
| `mclick <x> <y> [mods]` | click at window coordinates, holding e.g. `Shift` or `Meta+Shift` |
| `wait <ms>` | `gh` reads take seconds; wait before `shot` |
| `shot <name>` | screenshot to `--shots` (default `.agents/scratch/shots`, git-ignored). View it with lanework-kit `read_image` (it reads only inside the repo), not a plain Read |
| `text [after]` | window text, from the last match of `after` (1500 chars) |
| `eval <js>` / `url` / `errors` | page JS, current URL, page errors so far |
| `home` | the temp app home, and whether its `git/` folder exists |
| `gh-login` | with `--gh loggedout`: `gh` answers as the real login from now on |
| `quit` | close the app |

## Seed a conductor chat

The profile has no Claude login, so no turn runs. To see a conductor's chat
(e.g. a long context, FE-178):

1. `node .claude/skills/run-desktop/seed-conductor-chat.mjs <uuid> <cacheRead>
   <cacheCreate> <input> <dir>/<uuid>.jsonl <leadId> <folder>`. The file must be
   named `<sessionId>.jsonl`, and its user turns carry the conductor envelope
   with `<user_request>`, or the app skips it as untitled.
2. Set up once with `--profile/--home`, create the conductor in the UI (rail:
   New conductor), quit. Relaunch with `--no-setup --seed-claude <file>` and
   click **Pull from Claude Code** so the chat is listed.
3. Quit, then bind it in `<home>/lw.db` (table `agent_session`): set
   `conductor_id` to the conductor's id and `conductor_project` to the
   project's uuid on that row. Relaunch with `--no-setup`.
4. A turn that must run (e.g. Wrap up): `LANEWORK_CLAUDE_BIN` points the app at
   a stand-in `claude` script in a test run only. It reads stream-json from
   stdin and appends the assistant lines to the transcript itself.

## Gotchas

- Slug is `lanework` after setup; routes are `/w/lanework/<screen>`.
- Wheel scrolling does not reach nested panes. Collapse sections (e.g.
  `button Description`) or use `text <heading>` to read below the fold.
- The CSP blocks remote images (`img-src 'self' data:`), so GitHub avatars log
  console errors. That is expected, not a failure.
- Two Claude homes in one profile: the app reads transcripts from
  `<profile>/agent-home/.claude` (`LANEWORK_TEST_AGENT_HOME`), but `lwk`, the
  CLIs and anything else spawned with the driver's env use
  `CLAUDE_CONFIG_DIR=<profile>/claude`. A test where both must see the same
  chats (lwk `chats` tools, archive/restore, search) needs them joined:
  symlink `<profile>/claude/projects` and `<profile>/claude/archived_sessions`
  to the `agent-home/.claude` ones before seeding (FE-153).
- Trying an unreleased lwk: `LANEWORK_TEST_LWK=<kit>/target/release/lwk`
  points lwk serve, the MCP entry and `<home>/bin/lwk` at that build (dev
  builds only; any contract major is accepted).
