<p align="center">
  <a href="https://lanework.dev">
    <img src="./apps/desktop/build/icon.png" width="80" height="80" alt="Lanework logo" />
  </a>
</p>

<h1 align="center">Lanework</h1>

<p align="center">Orchestrate the coding agents you already pay for: approve the plan before they code, check the proof before you merge.</p>

<p align="center">
  <a href="https://github.com/lanework-dev/lanework/releases/latest"><strong>Download</strong></a>
  &nbsp;&nbsp;|&nbsp;&nbsp;
  <a href="https://lanework.dev">Website</a>
  &nbsp;&nbsp;|&nbsp;&nbsp;
  <a href="./docs/development.md">Develop</a>
</p>

<!-- demo: docs/media/demo.gif (a short clip: a card started in Claude Code, handed to Codex, finished) -->

What is the agent about to do, and has it proved it? Lanework keeps both answers on a card: the decisions you approve before any code, then the checks that show the work is done.

It runs the coding agents already on your machine in one app: Claude Code and Codex, plus OpenCode and Google's Antigravity CLI. Agents pick cards up, and Claude Code, Codex and OpenCode leave a checkpoint after each turn, so another agent can carry on where the last one stopped.

## What it looks like

- **Approve first.** You ask for a feature. The agent writes a card with the choices that matter, its own pick marked. You choose, and then it starts to code.
- **Claude Code runs out of quota.** Pick a Codex model in the same chat and send. Codex gets the recent conversation and carries on, in the same folder.
- **One task, three workers.** A conductor splits the task. Each worker edits its own checkout, and the conductor reviews each result before it merges it into yours.
- **Check the proof.** Each check an agent ticks can carry the command it ran and whether it passed. You read that, then move the card to Done.

## What you get

- **Handoff between agents.** A hook saves progress on the card after every turn. Codex can pick up where Claude Code stopped, on this machine or another.
- **Your subscriptions.** Lanework drives the official CLIs you are already signed in to. Sign-in stays with each CLI, and Lanework never resells access.
- **A board agents can use.** Through the Lanework MCP server an agent reads, creates and ticks cards, on a board in the cloud or one that stays on this machine.
- **Conductors.** A lead agent splits a large task into workers, picks their models and reviews what each one returns.
- **Fast search for agents.** Lanework Kit (`lwk`) gives agents file, text, code-shape and past-chat search, faster and quieter than the shell.
- **Git built in.** Worktrees, changes, history and pull requests, next to the chat.
- **Open.** The desktop app and the Claude Code plugin are MIT licensed.

## Install

Lanework runs on macOS on Apple Silicon only, for now.

### Desktop app

[Download the latest release](https://github.com/lanework-dev/lanework/releases/latest) for macOS on Apple Silicon (`Lanework-<version>-arm64.dmg`), open it and drag Lanework to Applications. The app updates itself.

### Sign in to an agent

Lanework needs at least one agent that is installed and signed in. For example, install [Claude Code](https://claude.com/product/claude-code) and run `claude auth login`, or install [Codex CLI](https://developers.openai.com/codex/cli) and run `codex login`. Lanework sets up its MCP servers and hooks for them from **Settings → Harness**.

### Claude Code plugin

Without the app, the plugin from [lanework-dev/plugins](https://github.com/lanework-dev/plugins) brings the board's MCP tools and the checkpoint hook to Claude Code:

```text
/plugin marketplace add lanework-dev/plugins
/plugin install lanework@lanework
```

### Lanework Kit on the command line

The app ships `lwk`. To use it on its own, from [lanework-dev/kit](https://github.com/lanework-dev/kit):

```bash
brew install lanework-dev/tap/lanework-kit
```

## Questions and limits

**Which systems does it run on?** macOS 13 or later on Apple Silicon. There is no Windows or Linux build: the installer, updates and some native helpers are macOS only today.

**What happens when I quit the app?** Running agents and terminals stop, and routines do not run while the app is closed. If a terminal is still running, Lanework asks first. Cards, checkpoints and chats stay, and the next launch offers to reopen the agent tabs it can resume.

**Does approval lock the agent out of my code?** No. Agents are told to wait for your decisions, and that is an instruction, not a lock. What an agent may edit or run is set by the permission mode you give it.

**Does Lanework check the proof itself?** No. The agent reports the command and its result, and Lanework does not run it again. A cloud board refuses to move a card to Review or Done while a check an agent ticked has no passing result. A local board does not have that rule yet.

**Does a handoff carry everything over?** No. The next agent gets the turns that matter most, about 16 KB at most, and one line for each tool call without its output. It reads your files again for the rest.

**Do I need an account?** No. Without one, your boards stay on this machine. Sign in to use a cloud board from more than one machine.

**What goes to the cloud board?** Your cards and their checkpoints: your last request, the agent's last message, file names, commands, the branch and the machine's name. Secrets the hook recognizes are removed first. Your code is not sent unless you turn on pushing unfinished work, and that goes to your own git remote.

**What is open source?** The desktop app, the Claude Code plugin and [`@lanework/contracts`](https://github.com/lanework-dev/contracts), all MIT licensed. The cloud API and its MCP server are not.

## Documentation

- [How Lanework works](./docs/architecture/overview.md)
- [Lanework Kit](./docs/architecture/lanework-kit.md)
- [The checkpoint hook](./docs/agents/checkpoint-hook.md)
- [Release notes](./.agents/release-notes/)

[All docs](./docs/README.md) has the full list.

## Contributing

Small, focused fixes are the most likely to be merged. The API and the remote MCP server are not in this repository.

- Read [CONTRIBUTING.md](./CONTRIBUTING.md) before you report a bug or open a pull request.
- Build and run from source with the [development guide](./docs/development.md).
- Agents working in this repository follow [AGENTS.md](./AGENTS.md).

## License

[MIT](./LICENSE). The Lanework name and logo are covered by [TRADEMARKS.md](./TRADEMARKS.md).
