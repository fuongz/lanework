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
