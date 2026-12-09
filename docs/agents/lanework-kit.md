# Lanework Kit for agents (FE-152)

Fast code and chat search that ships with the Lanework desktop app, from
[lanework-dev/kit](https://github.com/lanework-dev/kit). Two ways in:

- **`lanework-kit`**, an MCP server (stdio) the app registers next to the
  `lanework` board server in Claude Code, Codex and OpenCode. On by default;
  a switch per harness in **Settings → Harness → Lanework Kit**.
- **`lwk`**, a command-line tool at `~/.lanew/bin/lwk`.

Both are `lwk`, the Rust kit (`lanework-kit` runs `lwk mcp`). They answer
through the app when it is running (its warm `lwk serve`, scoped to the
project's linked folders) and on their own when it is not; the results are
the same either way. Every conversation the app starts gets the server and a
short hint to search with it. How it is wired:
[architecture](../architecture/lanework-kit.md).

## When to use it instead of Grep/Glob

| Need | Use |
| --- | --- |
| A file whose name you half remember (typos, abbreviations: `convview`) | `find_files` / `lwk find` |
| Text across a large repo, `.gitignore` respected | `search_text` / `lwk grep` |
| Code by its shape, e.g. `useEffect($A, [])`, `fn $F($$$A)` | `search_structural` / `lwk sg` |
| Every file under a folder, `.gitignore` respected | `list_files` / `lwk ls` |
| A past chat (Claude Code, Codex, OpenCode) by what was said in it | `search_chats` / `lwk chats grep` |
| Past chats by agent, date, title or first prompt | `list_chats` / `lwk chats ls` |
| One chat summed up: turns, tool calls and their durations, tokens | `read_chat` / `lwk chats show` |
| A screenshot or other PNG/JPEG, at a fraction of the tokens | `read_image` / `lwk image` |

For one known file or a one-off `grep` in a small folder, the harness's own
tools are just as good. An empty answer is complete: do not search again with
`grep` or `find` unless the question is about files `.gitignore` excludes.

## Tools and commands

| MCP tool | `lwk` | Input |
| --- | --- | --- |
| `find_files` | `lwk find <query>` | `query`, `path?`, `limit?`, `git?` |
| `search_text` | `lwk grep [-E] [-i] [-g glob] <query> [path]` | `query`, `regex?`, `case_sensitive?`, `globs?`, `path?`, `limit?`, `max_lines?` |
| `search_structural` | `lwk sg <pattern> [path]` | `pattern`, `lang?`, `globs?`, `path?`, `limit?`, `max_lines?` |
| `list_files` | `lwk ls [path]` | `path?`, `limit?` |
| `search_chats` | `lwk chats grep <phrase> [path]` | `query`, `path?`, `limit?` |
| `list_chats` | `lwk chats ls [path]` | `agent?`, `since?`, `until?`, `match?`, `archived?`, `path?`, `limit?` |
| `read_chat` | `lwk chats show <id> [path]` | `id`, `agent?`, `path?`, `limit?` |
| `archive_chats` | `lwk chats archive [id…]` | `ids?` and/or the `list_chats` filters, `confirm?`, `path?`, `limit?` |
| `restore_chats` | `lwk chats restore [id…]` | as `archive_chats` |
| `read_image` | `lwk image <path> [--out file]` | `path`, `max_edge?` |

`path` is a folder, or one file for `search_text` and `search_structural`
(`folder` is its older name). `limit` counts files. The contract (names,
inputs, limits, result shapes) is `contract/kit.json` in the kit repository.
`lwk … --json` prints the same shapes as the MCP tools. Exit codes: 0 found,
1 nothing found, 2 error.

The chat tools came in with lwk 0.4.0 (contract 2.0.0, kit card BE-03; the
app side is FE-153). `search_sessions` and `lwk sessions` are gone with no
alias: use `search_chats` and `lwk chats grep`, whose results name each chat
by `agent` and `id`. (`search_sessions` had moved here from the `lanework`
board server in FE-152.) The app's own UI still says "Sessions".

`read_image` came in with lwk 0.5.0 (contract 2.1.0). It scales a PNG or
JPEG down to at most 1024 px on its long edge (never up) and re-encodes it,
JPEG unless it has transparency. The MCP tool answers with the picture and
one line of sizes; `lwk image` writes the copy to `--out` or a temp file and
prints its path. The original is never written. A 2240×1520 screenshot drops
from 287 KB (about 4.5k image tokens) to 1024×695 and 70 KB (about 0.95k).
Conductors are told to view screenshots this way instead of a plain Read.
Like every tool it reads only inside the project, so save screenshots there
(e.g. under the git-ignored `.agents/scratch/`), not in `/tmp`.

## Archiving and restoring chats

`archive_chats` and `restore_chats` move chats only through the running app,
so its rail and session store follow the files. They are off until the user
turns on **Settings → Harness → Claude Code or Codex → Lanework → Chat
management**. While it is off, or the app is not running, they refuse and
change nothing, and `lwk mcp` does not list them at all.

- **A dry run first.** Without `confirm` the tool only lists what it would
  move and gives a `confirm` token (15 minutes). Call it again with the same
  ids or filters and that token to act. `lwk chats archive … --yes` skips the
  dry run on the command line; MCP always needs the token.
- **Claude Code and Codex only.** OpenCode chats are listed as skipped.
- **Never deleted.** Permanent delete stays in the app.
- The app checks every chat again before moving it: inside the project's
  folders, really that folder's chat, and not running in a Lanework tab.
  A chat that fails is listed under `failed` with the reason; the rest still
  move.

## Scope

Every call searches only the folder it runs in (the agent's project) or a
folder inside it; the chat tools see only chats run there. A path outside it, `../`, a symlink that leads out, or a
start from `$HOME` or `/` is refused.

## Anything else is the real command

`lwk` handles only the commands above (`find`, `grep`, `sg`, `ls`, `chats`). Any other first word runs the
command itself, unchanged: `lwk git status` *is* `git status`, with the same
output and exit code.

## The rewrite hook (off by default)

`lwk hook on` adds a Claude Code `PreToolUse` hook that turns a plain
`grep -rn "literal" dir` into `lwk grep -F … dir`. It rewrites only commands
it fully understands and leaves everything else exactly as written:
regex escapes like `a\|b`, unknown flags, pipes, redirects, variables, `cd …
&&`. It never wraps a command twice, and it never approves a command: your own
permission rules still apply. `lwk hook off` removes it; `lwk hook status`
says which.

Why off: silently rewriting an agent's shell commands changes their meaning
when the two tools disagree (grep's basic regex vs ripgrep's), and the agent
cannot see why its command failed.
