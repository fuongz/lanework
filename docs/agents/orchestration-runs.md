# Orchestration runs: recovery tools

A lead coordinates a run through the `lanework-control` CLI/MCP. This page lists
what a run offers when a worker stalls, so maintainers and agents use the same
words. Prompts: `apps/desktop/electron/main/orchestration/prompts.ts`,
`apps/desktop/src/lib/orchestration-prompt.ts`.

## On the card (the user)

- **Cancel run**: stops every worker and ends the run.
- **Mark done**: closes a task the user finished by hand.
- **Retry on...**: continues the same worktree on another agent and model, from
  the worker's last checkpoint.
- **Resume at reset**: a worker stopped on a usage limit shows `limited` with
  the time its limit lifts. Resume is offered; it is automatic only when the
  user ticks "Resume automatically at reset". A lead never presses it for them.

## Control actions (the lead)

- `adopt` `{ taskId, note? }`: marks a task as merged by hand. It ends accepted
  without merging its worktree. Use it when the lead already did the job.
- `retry` `{ taskId, text?, files?, agent?, model? }`: with `agent` and `model`
  it continues the same worktree on them. Prefer it over waiting out a limit.
- `list` shows each choice's quota: percent used per window and a near-limit
  flag. Pick from it and avoid a near-limit model for heavy tasks (Jev does).

## Results: status, brief check, returned rounds

- **Status**: a worker's report starts with `Status: done`,
  `done_with_concerns`, `needs_context` or `blocked`. The task keeps it as
  `reportStatus`. With no such line, or two that disagree, it is `not_stated`,
  which never reads as done. `needs_context` and `blocked` make the task
  `blocked`: answer with `message`.
- **Diff**: `get` with `"diff": true` returns what a stopped worker changed,
  credentials redacted. Read it before `review` of a code change.
- **Facts**: when a worker finishes, Lanework looks at its files, with no
  model, before the lead or the brief check does. `facts` holds three results:
  `exists` (each file its task says it creates is there), `scope` (nothing
  outside its write scope changed) and `intact` (no file was emptied, shrank
  below half or holds only a TODO). A certain failure sends the worker back
  once per task by itself (`factReturn`), with the reason; it is not one of the
  lead's rounds, and it survives a restart. A second failure is the lead's: a
  change outside scope blocks the task, anything else leaves it for review.
  - Certain means: the write scope names that file exactly, and the brief
    neither asks for a removal or a rewrite nor is in a language the word lists
    cannot read. A missing file is certain only when the brief plainly says
    "create `path`". Everything else is `unsure`: the lead is told, the worker
    is not sent back.
  - A write to agent config outside its scope (`.claude`, `.vscode`...) goes
    straight to the lead: the next turn's CLI would load it. So does a write a
    CLI reports while it works, which stops the worker at once.
- **Run checks automatically**: a switch on the proposal, always off until the
  user clicks it; with `"autoChecks": true` the lead only suggests it, and the
  card says so. A task may name up to 5 exact
  shell commands in `checks`, all shown on the card. With the switch on they
  run in the worker's checkout, in the user's login shell, after the facts
  passed and before Jev and the brief check. The task stays `running`
  meanwhile. `checkRuns` holds each one's exit status or timeout (10 minutes
  each) and its last lines, credentials removed.
  - They run with the worker's git guard: a commit, a tag or a push is refused,
    in any repository the command touches, and the branch is audited again after
    the last one. The setup command is not guarded.
  - A failure goes to the lead; it never sends the worker back by itself.
  - Pause, cancel, stop and a new turn of the worker kill a running command.
    After a pause or a restart the worker takes a turn, then they run again.
  - A task delegated later has no commands, and neither does a proposal
    approved from the Assistant's list, which does not show them.
  - Files the commands change count as the worker's: they are listed under
    `checkRuns.changed` (git-ignored ones are not), and one outside its scope
    makes `review` block the task.
  - A team lead's own `checks` stay text for the worker's report: never run.
- **Brief check**: optional per run, a switch on the proposal; the lead may
  suggest it with `"briefCheck": true`. When a worker finishes, one call on the
  standard tier (never Opus) compares its diff with its prompt and the lead's
  later messages, not with its report. `briefCheck` lists what is missing and
  what was not asked for. It informs; it does not stop `review`. Diffs of at
  most 20 lines in 2 files are skipped. A check that could not be made, or
  read only part of the diff, is `unavailable`, never a pass. `costUSD` is what
  the call cost.
- **Returned rounds**: a lead may send finished work back 3 times per task. The
  next `message` or `retry` is held (`askedUser` in the answer) until the user
  clicks **Send back again**, which allows one round. A crash, a usage limit, a
  merge conflict or an answer to `needs_context` does not count.
- **Background jobs**: a Claude worker that ends its turn with a command still
  running stays `running` until the command ends, for at most 10 minutes. After
  that the task settles and `backgroundJobs` says how many still run. Jobs of
  Codex, OpenCode and Antigravity workers cannot be seen; every worker is told
  not to leave one.

## Worker setup: files and dependencies

A worker's checkout starts with the project's tracked, changed and unignored
files. **Settings → Projects → (project) → Worker setup** adds what a fresh
checkout lacks. It is kept in the app, per project, never in the repository.

- **Files to copy**: paths or globs inside the project (`.env`,
  `apps/*/.env.local`). Only git-ignored files are copied. A path or link that
  leads outside the project is refused.
- **Setup command**: runs in the user's login shell in each new checkout,
  before the worker starts. The app suggests one from the lockfile; nothing
  runs until the user saves it.
- **Log**: `<app data>/orchestration/worktrees/<run>/<task>.setup.log`, beside
  the checkout and readable by the owner only. It holds the command's output
  as printed; the error shown on the task has credentials removed.
- **Failure**: a refused file, a non-zero exit or the time limit fails the task
  with the reason and the log's last lines. No worker starts. `retry` makes the
  checkout again and runs the setup again. Pausing or cancelling ends a command
  still running.
- **What counts as the worker's**: when setup ends, the app records the
  git-ignored files in the checkout, copied or made by the command (size, time
  and hash, never contents), in the worktree's git dir. A file unchanged since
  then is never merged, moved, saved or counted toward the limits, even when
  the user edits or deletes the project's own copy meanwhile. A file the
  command made and the worker changed is merged like any other ignored file.
- **Secrets**: copies are readable by the owner only, live in the app's data
  and go when the checkout is removed. A copy the worker changed is never
  written into the project and never put in a git ref: when the project's file
  differs or is gone, it is listed under `notMerged` and the checkout stays
  until **Clean up leftovers**. When a worker takes a copy's ignore rule away or
  stages it (`git add -f`), its task is blocked, or its checkout kept at the
  end of the run, before Lanework puts anything in git. Not covered: a worker
  that writes a secret's contents into another file, or that gets past the git
  guard and commits the copy itself (those commits are kept in a rogue ref).

Not covered: ports or dev servers per checkout, and worktrees made by the user
or by routines.

## Work that was not merged

- `review` merges every file in the task's write scope, git-ignored ones
  included (a report under `.agents/research/`). Install and build output
  (`node_modules`, `dist`, `target`...) is never merged or saved. An ignored
  file the checkout already has with other content is not written over: it is
  kept aside, and the answer's `notMerged` says so.
- Before `finish` or a stop removes a checkout, work that never reached the
  main checkout (a cancelled task, one adopted by hand) is saved to
  `refs/lanework/saved/<run>/<task>`. Read a file with
  `git show <ref>:<path>`. When files cannot go in a ref (too many, or named
  like secrets), the checkout itself stays.
- The task (`savedWork`) and the run's summary name what was kept. It stays
  until the user removes it with **Clean up leftovers**.

## Credential lifetime

The control credential lasts until the run finishes, across turns and app
restarts. A lead that comes back later can still `list`, review, `adopt`,
`cancel` and `finish`. On return, run `list` first.

## Scratch files: `.agents/runs/<runId>/`

A lead keeps every helper script, poll loop and scratch note there
(`mkdir -p`; the run id is in the control environment or in `list`), never
under a shared `/tmp` path another session may overwrite (D7). Writing under
`.agents/` never trips the lead-wrote guard.
