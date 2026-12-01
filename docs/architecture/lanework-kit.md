# Lanework Kit

How agents search code through the app. For when and how an agent should
call the tools, see [the agents' guide](../agents/lanework-kit.md).

Lanework Kit is `lwk`, a Rust binary from
[lanework-dev/kit](https://github.com/lanework-dev/kit). The app ships a pinned
release of it and runs every search on it (FE-158, FE-161): the agents', and
since FE-159/FE-160 the app's own ⌘P, `@` suggestions and ⌘⇧F too.

## The tools

| Tool | `lwk` | Finds | Engine |
| --- | --- | --- | --- |
| `find_files` | `lwk find` | A file by a half-remembered name, typos allowed | Fuzzy path ranking; `git: true` adds git signals |
| `search_text` | `lwk grep` | Text, `.gitignore` respected | ripgrep's crates |
| `search_structural` | `lwk sg` | Code by its shape: `useEffect($A, [])` | ast-grep |
| `list_files` | `lwk ls` | The files under a folder | `ignore` walker |
| `search_sessions` | `lwk sessions` | A past Claude Code, Codex or OpenCode chat | transcript reader |

Every call stays inside the folder it starts in: `..`, outward symlinks, `$HOME`
and `/` are refused. The tools' names, inputs and result shapes are the kit's
contract (`contract/kit.json` in the kit repository); the app pins its version.

## How a search travels

```text
 Agent ──MCP──▶ lwk mcp ──────────┐
 Shell ──────▶ lwk grep/find/… ──┤   ask the app first
                                 ▼
                   ~/.lanew/run/kit.sock  (the app; resolves the project's roots)
                                 │
 The app's own search ───────────┤   ⌘P, `@`, ⌘⇧F (text and structural)
                                 ▼
                     lwk serve, run by the app  ──▶ answer

 App not running: lwk answers in-process, from the same engine.
```

- **The MCP server.** Each agent's `lanework-kit` entry runs a shim,
  `~/.lanew/bin/lanework-kit-mcp`, which starts this build's `lwk mcp`. It is on
  by default (Settings → Harness → Lanework Kit). Conversations the app starts
  get the same server, plus a short hint to search with it instead of the
  shell.
- **The socket.** `kit.sock` belongs to the app: it works out the project and
  its folders, then forwards the call.
- **How the app runs `lwk`**, chosen in Settings → Power saver → Search engine
  (lwk): Always running (default), On demand (stops after 5 idle minutes), or
  Per search (nothing resident, with `LWK_NO_SOCKET=1` so it never calls the
  app back).

## The app's own search

The app's search UI calls the same client (`callLwk` in `lwk-serve.ts`),
through `electron/main/lwk-search.ts`, scoped to the project folder it names:

| UI | Tool | Notes |
| --- | --- | --- |
| ⌘P (Repository › Files) | `find_files`, `git: true` | Uncommitted and recently committed files rank first |
| `@` in the composer | `find_files`, `git: true` | Folders of the matched files are offered too |
| ⌘⇧F, text | `search_text` | Regex, case and file filters as the page sets them |
| ⌘⇧F, Structural | `search_structural` | `lang` when the page names one |

Agents' calls keep `git: false`. Each keystroke's call aborts the window's
previous one (lwk-serve sends `cancel {id}`), which answers an empty list; the
page also drops any answer older than its latest keystroke. When lwk is not
there (binary missing, serve crashed or restarting), ⌘P and `@` rank the
folder's git file list in the app instead, and ⌘⇧F shows its error state.

The Sessions search (⌘K on the rail) still reads transcripts with the bundled
ripgrep (`electron/main/transcripts/`): it needs regex, case and harness
filters that `search_sessions` does not take.

## Updating lwk

1. Release a new version of the kit repository.
2. Put its version, contract version and per-target sha256 in
   `apps/desktop/lwk.lock.json`.
3. `bun run gate` fetches it (`scripts/fetch-lwk.mjs`) and checks the versions
   (`scripts/check-lwk-contract.mjs`).

## Where the code is

| Part | Path |
| --- | --- |
| Pin and fetch | `apps/desktop/lwk.lock.json`, `apps/desktop/scripts/fetch-lwk.mjs` |
| Process manager | `apps/desktop/electron/main/lwk-serve.ts` |
| Socket | `apps/desktop/electron/main/kit-socket.ts` |
| The app's own search | `apps/desktop/electron/main/lwk-search.ts`, `repo-search.ts`, `structural-search.ts`, `conversation/suggest.ts` |
| MCP entry, shim and hint | `apps/desktop/electron/main/agent-setup/mcp-entry.ts`, `conversation/mcp-args.ts` |
