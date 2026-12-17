---
name: qc-daily
description: Daily session review for the owner (BE-52). Measures one local day of Claude, Codex, OpenCode and Antigravity sessions on this machine (errors, retry loops, denials, compactions, tokens, rule breaks from the QC eval set) and writes a numbers-only report plus a baseline JSON under .agents/research/qc/. Read-only on every source.
runtime: python3
entrypoint: python3 -I main.py scan [--day YYYY-MM-DD] [--project NAME]
---

# qc-daily

Fills the three gaps lanework-kit's `read_chat` leaves for the Quality
Checker's daily review: Antigravity (from the app's own rollup, tokens and
turns only), permission denials and hook blocks (read from tool results), and
chats with more than 200 tool calls (read in full here).

```sh
python3 -I .claude/tools/qc-daily/main.py scan --day 2026-12-16   # default: yesterday
python3 -I .claude/tools/qc-daily/main.py scan --dry-run          # print, write nothing
python3 -I .claude/tools/qc-daily/main.py watch add EV-07 --day 2026-12-16
python3 -I .claude/tools/qc-daily/main.py watch list
python3 -I .claude/tools/qc-daily/main.py init-evals              # writes .agents/evals/qc/
python3 -I .claude/tools/qc-daily/main.py selftest                # every case: hit counts, miss doesn't
```

Rules it keeps:

- Every source is opened read-only (SQLite with `mode=ro`); it never touches
  `~/.lanew` or the running app.
- It writes only under the repo's `.agents/` and refuses any other path.
- Output holds ids, counts, rule ids, tool and model names, project folder
  names. No prompt, answer, command or tool output text, so no secrets.
- `scan` prints a JSON summary; `quiet: true` means the routine answers
  `NOTHING_TO_REPORT`.

The eval set lives in `.agents/evals/qc/cases.json` (it overrides the
built-in copy). The routine prompt is `.agents/evals/qc/routine-prompt.md`.
