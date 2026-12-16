// Run with `bun test ./shared/command-display.test.ts` from apps/desktop.
// FE-235: the Bash permission prompt shows a command as readable steps. The
// parser only cuts and labels: whatever it returns must join back into the
// input character for character.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  addTarget,
  COMMAND_DISPLAY_MAX,
  displayCommand,
  extraFlags,
  gitTitle,
  layoutSteps,
  type MessageSpan,
} from "./command-display";

const joined = (input: string) =>
  displayCommand(input)
    .steps.map((s) => s.text + s.sep)
    .join("");

function read(input: string) {
  const out = displayCommand(input);
  assert.equal(joined(input), input, "round trip");
  for (const s of out.steps) assert.equal(input.slice(s.start, s.end), s.text);
  return out;
}

const heredoc = (tail: string) =>
  [
    "git commit -q -F - <<'EOF'",
    "feat(desktop): readable commands",
    "",
    "Shows git steps one per line.",
    "",
    "Co-Authored-By: Claude <noreply@anthropic.com>",
    "Signed-off-by: Pat <pat@example.com>",
    "EOF",
    tail,
  ].join("\n");

test("one plain command is one step with no labels", () => {
  const out = read("git status");
  assert.equal(out.ok, true);
  assert.equal(out.steps.length, 1);
  assert.deepEqual(out.steps[0].risk, []);
  assert.equal(out.steps[0].message, undefined);
});

test("a chain splits at && and labels the push", () => {
  const out = read(
    'git add a.ts b.ts && git commit -m "fix: x" && git push origin main && git log --oneline -1',
  );
  assert.deepEqual(
    out.steps.map((s) => s.text),
    [
      "git add a.ts b.ts",
      'git commit -m "fix: x"',
      "git push origin main",
      "git log --oneline -1",
    ],
  );
  assert.equal(out.steps[0].sep, " && ");
  assert.deepEqual(out.steps[2].risk, ["push origin main"]);
  // A -m message has no block: the step line holds it.
  assert.equal(out.steps[1].message, undefined);
  assert.equal(out.steps[1].text, 'git commit -m "fix: x"');
});

test("a heredoc commit keeps its message as one block, then the push", () => {
  const input = `git add a.ts && ${heredoc("git push -q origin main")}`;
  const out = read(input);
  assert.deepEqual(
    out.steps.map((s) => s.text.split("\n")[0]),
    ["git add a.ts", "git commit -q -F - <<'EOF'", "git push -q origin main"],
  );
  const commit = out.steps[1];
  const message = commit.message;
  if (!message) throw new Error("the commit step has no message");
  assert.equal(
    message.text,
    [
      "feat(desktop): readable commands",
      "",
      "Shows git steps one per line.",
      "",
      "Co-Authored-By: Claude <noreply@anthropic.com>",
      "Signed-off-by: Pat <pat@example.com>",
      "",
    ].join("\n"),
  );
  // The step's own text and its block make the step again.
  assert.equal(
    input.slice(commit.start, message.start) +
      input.slice(message.start, message.end) +
      input.slice(message.end, commit.end),
    commit.text,
  );
  assert.equal(input.slice(message.end, commit.end), "EOF");
  assert.equal(commit.sep, "\n");
  assert.deepEqual(out.steps[2].risk, ["push origin main"]);
});

test("a line that starts with && after the end marker still splits", () => {
  const out = read(heredoc("&& git push -q origin main"));
  assert.equal(out.steps.length, 2);
  assert.equal(out.steps[1].text, "git push -q origin main");
  assert.equal(out.steps[0].sep, "\n&& ");
});

test("the push line may chain more after the heredoc", () => {
  const out = read(heredoc("git push -q origin main && git log --oneline -1"));
  assert.deepEqual(
    out.steps.map((s) => s.text.split("\n")[0]),
    [
      "git commit -q -F - <<'EOF'",
      "git push -q origin main",
      "git log --oneline -1",
    ],
  );
  assert.deepEqual(out.steps[1].risk, ["push origin main"]);
  assert.deepEqual(out.steps[2].risk, []);
});

test("several -m values stay in one step, with no message block", () => {
  const out = read(
    'git commit -m "subject" -m "body line" -m "Co-Authored-By: Claude <noreply@anthropic.com>"',
  );
  assert.equal(out.steps.length, 1);
  assert.equal(out.steps[0].message, undefined);
});

test("risky git steps are named", () => {
  assert.deepEqual(
    read("git push --force-with-lease -u origin feature/x").steps[0].risk,
    ["push origin feature/x", "force push"],
  );
  assert.deepEqual(read("git push origin --delete old").steps[0].risk, [
    "push",
    "branch delete",
  ]);
  assert.deepEqual(read("git push --tags").steps[0].risk, ["push", "tag"]);
  assert.deepEqual(read("git push -f origin main").steps[0].risk, [
    "push origin main",
    "force push",
  ]);
  assert.deepEqual(read("git push origin +main").steps[0].risk, [
    "push",
    "force push",
  ]);
  assert.deepEqual(read("git -C ../x push origin :old").steps[0].risk, [
    "push",
    "branch delete",
  ]);
  assert.deepEqual(read("git reset --hard HEAD~1").steps[0].risk, [
    "reset --hard",
  ]);
  assert.deepEqual(read("git clean -fd").steps[0].risk, ["clean -f"]);
  assert.deepEqual(read("git branch -D old").steps[0].risk, ["branch delete"]);
  assert.deepEqual(read("git rebase main").steps[0].risk, ["rewrites history"]);
  assert.deepEqual(read("git commit --amend --no-edit").steps[0].risk, [
    "rewrites history",
  ]);
  assert.deepEqual(read("gh release create v1").steps[0].risk, ["release"]);
  assert.deepEqual(read("mise run release:bump patch").steps[0].risk, [
    "release",
  ]);
});

test("a pipe stays inside its step; ; and newlines split", () => {
  const out = read("git log | head -3; ls\npwd");
  assert.deepEqual(
    out.steps.map((s) => s.text),
    ["git log | head -3", "ls", "pwd"],
  );
});

test("an operator inside quotes or $( ) does not split", () => {
  const out = read("echo \"a && b\" && echo $(x && y) && echo '; z'");
  assert.equal(out.steps.length, 3);
});

test("an unclosed quote falls back to one verbatim step", () => {
  const input = 'git commit -m "oops && git push';
  const out = read(input);
  assert.equal(out.ok, false);
  assert.equal(out.steps.length, 1);
  assert.equal(out.steps[0].text, input);
  assert.deepEqual(out.steps[0].risk, []);
});

test("a heredoc without its end marker falls back", () => {
  const input = "git commit -F - <<'EOF'\nsubject\n\nbody\n";
  const out = read(input);
  assert.equal(out.ok, false);
  assert.equal(out.steps.length, 1);
  assert.equal(out.steps[0].text, input);
});

test("an unclosed $( ) falls back", () => {
  assert.equal(read("echo $(date && ls").ok, false);
});

test("a command that is not git splits with no labels", () => {
  const out = read("bun run build && ls dist");
  assert.equal(out.ok, true);
  assert.equal(out.steps.length, 2);
  assert.deepEqual(
    out.steps.map((s) => s.risk),
    [[], []],
  );
  assert.equal(out.steps[0].message, undefined);
});

test("a command over the limit falls back", () => {
  const input = `echo ${"x".repeat(5000 - 5)}`;
  assert.equal(input.length, 5000);
  assert.ok(input.length > COMMAND_DISPLAY_MAX);
  const out = read(input);
  assert.equal(out.ok, false);
  assert.equal(out.steps.length, 1);
});

// Message ranges: colour only, every character stays, in order.
function spansOf(input: string): [string, string][] | undefined {
  const step = read(input).steps.find((x) => x.spans);
  if (!step?.spans) return undefined;
  const sp: MessageSpan[] = step.spans;
  const first = sp[0].start;
  const last = sp[sp.length - 1].end;
  const rebuilt = sp.map((x) => input.slice(x.start, x.end)).join("");
  assert.equal(rebuilt, input.slice(first, last), "spans join to their region");
  sp.forEach((x, i) => {
    if (i) assert.equal(x.start, sp[i - 1].end, "contiguous");
  });
  return sp.map((x) => [x.kind, input.slice(x.start, x.end)]);
}

const BS = "\\"; // one backslash

test("-m with a literal backslash-n is not split into lines", () => {
  const input = `git commit -q -m "feat(ui): add x${BS}n${BS}nCo-Authored-By: Claude <a@b.c>"`;
  const sp = spansOf(input);
  assert.deepEqual(sp?.[0], ["type", "feat(ui):"]);
  assert.ok(!sp?.some(([k]) => k === "key"));
  assert.equal(
    sp?.map(([, v]) => v).join(""),
    `feat(ui): add x${BS}n${BS}nCo-Authored-By: Claude <a@b.c>`,
  );
});

test("-m with real newlines marks the trailer key and value", () => {
  const input =
    'git add docs/x.md && git commit -q -m "docs: explain the hook\n\nCo-Authored-By: Claude <n@a.com>" && git log --oneline -1';
  const sp = spansOf(input);
  assert.deepEqual(sp?.[0], ["type", "docs:"]);
  assert.ok(sp?.some(([k, v]) => k === "key" && v === "Co-Authored-By:"));
  assert.ok(sp?.some(([k, v]) => k === "value" && v === " Claude <n@a.com>"));
});

test("-m in single quotes is read the same way", () => {
  const sp = spansOf("git commit -m 'fix: the thing'");
  assert.deepEqual(sp?.[0], ["type", "fix:"]);
  assert.deepEqual(sp?.[1], ["text", " the thing"]);
});

test("conventional subject: scope and breaking mark are one type range", () => {
  assert.deepEqual(spansOf('git commit -m "feat(desktop)!: x"')?.[0], [
    "type",
    "feat(desktop)!:",
  ]);
  const plain = spansOf('git commit -m "Update the readme: now"');
  assert.ok(plain && !plain.some(([k]) => k === "type"));
});

test("heredoc message: bullets, code, bold and trailers", () => {
  const input = [
    "git commit -q -F - <<'EOF'",
    "feat(x): y",
    "",
    "# Why",
    "- uses `code` here",
    "* a **bold** word",
    "",
    "Co-Authored-By: Claude <noreply@anthropic.com>",
    "EOF",
    "git push origin main",
  ].join("\n");
  const sp = spansOf(input);
  assert.deepEqual(sp?.[0], ["type", "feat(x):"]);
  const has = (k: string, v: string) =>
    sp?.some(([a, b]) => a === k && b === v);
  assert.ok(has("heading", "# Why"));
  assert.equal(sp?.filter(([k]) => k === "bullet").length, 2);
  assert.ok(has("code", "`code`"));
  assert.ok(has("bold", "**bold**"));
  assert.ok(has("key", "Co-Authored-By:"));
  assert.ok(has("value", " Claude <noreply@anthropic.com>"));
  const step = displayCommand(input).steps[0];
  assert.equal(step.spans?.[0].start, step.message?.start);
  assert.equal(step.spans?.[step.spans.length - 1].end, step.message?.end);
});

test("odd quoting gets no ranges", () => {
  for (const input of [
    "git commit -m $'feat: a\\nb'",
    'git commit -m "$MSG"',
    'git commit -m "fix: $(date)"',
    'git commit -m "fix: `x`"',
    'git commit -m "a" -m "b"',
    'git commit -m "a"b',
    "git commit --amend --no-edit",
    "git status",
  ])
    assert.equal(spansOf(input), undefined, input);
});

// The card title for a git command.
const title = (input: string) => gitTitle(displayCommand(input).steps);

test("git title: one writing step", () => {
  assert.equal(title('git commit -m "fix: x"'), "Commit");
  assert.equal(title("git pull --rebase"), "Pull");
  assert.equal(title("git checkout -b x"), "Checkout");
  assert.equal(title("git stash"), "Stash");
});

test("git title: steps join in order, deduplicated", () => {
  assert.equal(
    title('git add a && git commit -m "x" && git push origin main'),
    "Add, commit and push",
  );
  assert.equal(
    title("git add a && git add b && git commit -m x"),
    "Add and commit",
  );
  // Read-only steps add nothing beside a writing one.
  assert.equal(
    title(
      "git add a && git commit -m x && git log --oneline -1 && git status --short",
    ),
    "Add and commit",
  );
});

test("git title: a force push, a hard reset and a delete are said", () => {
  for (const cmd of [
    "git push --force-with-lease -u origin feature/x",
    "git push -f origin main",
    "git push origin +main",
    "git push --force origin main",
  ])
    assert.equal(title(cmd), "Force push", cmd);
  assert.equal(title("git reset --hard HEAD~1"), "Hard reset");
  assert.equal(title("git reset HEAD file"), "Reset");
  assert.equal(title("git push origin --delete old"), "Push and delete branch");
  assert.equal(title("git push --tags"), "Push tags");
  assert.equal(title("git commit --amend --no-edit"), "Amend");
  assert.equal(title("git rebase main"), "Rebase");
});

test("git title: read-only chains", () => {
  assert.equal(title("git status"), "Git status");
  assert.equal(title("git log --oneline -3"), "Git log");
  assert.equal(title("git branch"), "Git branch");
  assert.equal(title("git status && git diff"), "Read git state");
  assert.equal(title("git stash list"), "Git stash");
});

test("git title: more than three verbs keep every risky one", () => {
  assert.equal(
    title(
      "git add a && git commit -m x && git pull && git merge dev && git tag v1 && git fetch",
    ),
    "Add, commit, tag and 3 more",
  );
  assert.equal(
    title(
      "git add a && git commit -m x && git pull && git merge dev && git push origin main",
    ),
    "Add, commit, push and 2 more",
  );
  assert.equal(
    title(
      "git add a && git commit -m x && git fetch && git merge dev && git push -f origin main",
    ),
    "Add, commit, force push and 2 more",
  );
});

test("git title: non-git steps are counted at the end, a risky one is a verb", () => {
  assert.equal(
    title("cd x && git commit -m y && bun run build"),
    "Commit, plus 2 other steps",
  );
  assert.equal(title("git add a && make"), "Add, plus 1 other step");
  assert.equal(title("git status && ls"), "Git status, plus 1 other step");
  assert.equal(
    title("git push origin main && mise run release:bump patch"),
    "Push and release",
  );
  assert.equal(
    title(
      "git add a && git commit -m x && git pull && git merge dev && git push -f o m && ls",
    ),
    "Add, commit, force push and 2 more, plus 1 other step",
  );
});

test("git title: null when there is no git step or it cannot be read", () => {
  assert.equal(title("bun run build && ls dist"), null);
  assert.equal(title('git commit -m "oops && git push'), null);
  assert.equal(title("git log | sh"), null);
  assert.equal(title('git commit -m "$(rm -rf x)"'), null);
  assert.equal(title("x".repeat(COMMAND_DISPLAY_MAX + 1)), null);
});

// What a `git add` step stages.
test("add: literal paths, a separator, quotes", () => {
  assert.deepEqual(addTarget("git add a.ts b/c.ts"), {
    kind: "paths",
    paths: ["a.ts", "b/c.ts"],
  });
  assert.deepEqual(addTarget("git add -f -- -odd.txt a"), {
    kind: "paths",
    paths: ["-odd.txt", "a"],
  });
  assert.deepEqual(addTarget("git add \"my file.md\" 'x y'"), {
    kind: "paths",
    paths: ["my file.md", "x y"],
  });
  assert.deepEqual(addTarget("git add -A src"), {
    kind: "paths",
    paths: ["src"],
  });
});

test("add: everything", () => {
  for (const cmd of [
    "git add .",
    "git add -A",
    "git add --all",
    "git add a .",
    "git add -A -u",
  ])
    assert.deepEqual(addTarget(cmd), { kind: "all" }, cmd);
});

test("add -u never stages untracked files: carried as update", () => {
  assert.deepEqual(addTarget("git add -u"), { kind: "all", update: true });
  assert.deepEqual(addTarget("git add --update ."), {
    kind: "all",
    update: true,
  });
  assert.deepEqual(addTarget("git add -u src/a.ts"), {
    kind: "paths",
    paths: ["src/a.ts"],
    update: true,
  });
  assert.deepEqual(addTarget("git add src/a.ts"), {
    kind: "paths",
    paths: ["src/a.ts"],
  });
});

test("add: a glob is not expanded here", () => {
  assert.deepEqual(addTarget("git add src/*.ts"), {
    kind: "glob",
    paths: ["src/*.ts"],
  });
});

test("add: odd forms read as null", () => {
  for (const cmd of [
    "git add",
    "git add -p",
    "git add -i",
    "git add --chmod=+x a",
    "git add $FILES",
    "git add ~/x",
    "git add :(top)a",
    "git -C other add a",
    "FOO=1 git add a",
    "git commit -m x",
    'git add "oops',
  ])
    assert.equal(addTarget(cmd), null, cmd);
});

test("add on a step: set for a plain add, not after a cd", () => {
  const out = read("git add a && cd x && git add b && git commit -m y");
  assert.deepEqual(out.steps[0].add, { kind: "paths", paths: ["a"] });
  assert.equal(out.steps[2].add, undefined);
  assert.equal(out.steps[3].add, undefined);
});

// Flags beyond the plain form, shown as labels where a block replaces the step.
test("flags: a plain add and a plain commit have none", () => {
  assert.deepEqual(extraFlags("git add a b"), []);
  assert.deepEqual(extraFlags("git add -- a"), []);
  assert.deepEqual(extraFlags('git commit -m "x"'), []);
  assert.deepEqual(extraFlags('git commit -q -m "x"'), []);
  assert.deepEqual(extraFlags("git commit -q -F - <<'EOF'"), []);
});

test("flags: add", () => {
  assert.deepEqual(extraFlags("git add -f a"), ["force (-f)"]);
  assert.deepEqual(extraFlags("git add -A -v"), ["all (-A)", "verbose"]);
  assert.deepEqual(extraFlags("git add -fN a"), [
    "force (-f)",
    "intent to add",
  ]);
  assert.deepEqual(extraFlags("git add --sparse a"), ["--sparse"]);
});

test("flags: commit", () => {
  assert.deepEqual(extraFlags('git commit --amend --no-verify -m "x"'), [
    "amend",
    "no-verify",
  ]);
  assert.deepEqual(extraFlags('git commit -a -m "x"'), ["all (-a)"]);
  assert.deepEqual(extraFlags('git commit -am "x"'), ["all (-a)"]);
  assert.deepEqual(extraFlags('git commit -s -n -m "x"'), [
    "signoff",
    "no-verify",
  ]);
  assert.deepEqual(extraFlags('git commit -m "x" --cleanup=strip'), [
    "--cleanup=strip",
  ]);
  // A path after commit commits only that file: shown as it is.
  assert.deepEqual(extraFlags('git commit -m "x" src/a.ts'), ["src/a.ts"]);
});

test("flags: not a plain add or commit is null", () => {
  assert.equal(extraFlags("git -C other commit -m x"), null);
  assert.equal(extraFlags("FOO=1 git add a"), null);
  assert.equal(extraFlags("git push origin main"), null);
  assert.equal(extraFlags('git commit -m "oops'), null);
});

test("flags on a step only when its whole text is accounted for", () => {
  const plain = read(
    'git add a && git commit -q --amend -m "x: y" && git push origin main',
  );
  assert.deepEqual(plain.steps[0].flags, []);
  assert.deepEqual(plain.steps[1].flags, ["amend"]);
  assert.equal(plain.steps[2].flags, undefined);
  // A redirect, a comment or a global option keeps the step's own line.
  for (const input of [
    "git add a > /dev/null",
    "git add a # later",
    'git commit -m "x: y" 2>&1',
    'git -c core.x=1 commit -m "x: y"',
    'FOO=1 git commit -m "x: y"',
    'git commit -m "a" -m "b"',
    "git add a && cd x && git add b",
  ]) {
    const out = read(input);
    const last = out.steps[out.steps.length - 1];
    assert.equal(last.flags, undefined, input);
  }
  const heredocCommit = read(
    "git commit -q -F - <<'EOF'\nfeat: x\nEOF\ngit push origin main",
  );
  assert.deepEqual(heredocCommit.steps[0].flags, []);
  const odd = read("git commit -q -F - <<'EOF' > /dev/null\nfeat: x\nEOF");
  assert.equal(odd.steps[0].flags, undefined);
});

// Read-only steps and the body's layout.
const reads = (input: string) => read(input).steps.map((s) => !!s.readOnly);
const layout = (input: string) =>
  layoutSteps(read(input).steps).map((item) =>
    item.kind === "section"
      ? `section ${item.n}/${item.of} adds:${item.adds.join(",")} commit:${item.commit}`
      : `${item.kind} ${item.step}`,
  );

test("read-only: plain reads of the listed subcommands", () => {
  for (const input of [
    "git log --oneline -3",
    "git status --short",
    "git status -s -b",
    "git diff --stat HEAD~1",
    "git diff --cached -- src/a.ts",
    "git show --format=%H -s HEAD",
    "git rev-parse --show-toplevel",
    "git ls-files --others --exclude-standard",
    "git branch",
    "git branch -a",
    "git branch -r -v --list",
  ])
    assert.deepEqual(reads(input), [true], input);
});

test("read-only: anything that writes, runs or is unknown is not", () => {
  for (const input of [
    "git diff --output=x",
    "git diff --ext-diff",
    "git show --textconv HEAD",
    "git log --foo",
    "git log -o x",
    "git branch -D x",
    "git branch -m old new",
    "git branch feature",
    "git branch --set-upstream-to=origin/x",
    "git status > out.txt",
    "git log | head",
    "git log $(echo x)",
    "FOO=1 git status",
    "git -C other status",
    "git -c core.pager=x log",
    "git push origin main",
    "git fetch",
    "git stash list",
    "ls",
  ])
    assert.equal(reads(input)[0], false, input);
});

test("layout: reads are hidden beside other steps, kept alone", () => {
  assert.deepEqual(
    layout(
      "git push origin main && git log --oneline -3 && git status --short",
    ),
    ["line 0"],
  );
  assert.deepEqual(layout("git status && git log --oneline"), [
    "line 0",
    "line 1",
  ]);
  assert.deepEqual(layout("git diff --output=x && git status"), ["line 0"]);
  assert.deepEqual(layout("git branch -D x && git branch"), ["line 0"]);
});

test("layout: an add and its commit are one section; one commit, one of one", () => {
  assert.deepEqual(
    layout(
      'git add a && git commit -m "feat: x" && git log --oneline -3 && git status --short',
    ),
    ["section 1/1 adds:0 commit:1"],
  );
});

test("layout: two commits are paired in order, a push stays a line", () => {
  assert.deepEqual(
    layout(
      'git add a && git commit -m "feat: a" && git add b && git commit -m "fix: b" && git push origin main',
    ),
    ["section 1/2 adds:0 commit:1", "section 2/2 adds:2 commit:3", "line 4"],
  );
});

test("layout: consecutive adds stack in one section; a bare commit is alone", () => {
  assert.deepEqual(
    layout(
      'git add a && git add b && git commit -m "feat: x" && git commit --amend -m "fix: y"',
    ),
    ["section 1/2 adds:0,1 commit:2", "section 2/2 adds: commit:3"],
  );
});

test("layout: an add with no commit after it, or a changing step between, is not paired", () => {
  assert.deepEqual(layout("git add a && git push origin main"), [
    "files 0",
    "line 1",
  ]);
  assert.deepEqual(layout('git add a && cd x && git commit -m "feat: x"'), [
    "files 0",
    "line 1",
    "message 2",
  ]);
  assert.deepEqual(layout('git add a ; git commit -m "feat: x"'), [
    "files 0",
    "message 1",
  ]);
  // A read between an add and its commit is hidden and does not break it.
  assert.deepEqual(
    layout('git add a && git status && git commit -m "feat: x"'),
    ["section 1/1 adds:0 commit:2"],
  );
});

test("git title: several commits read as N commits", () => {
  const two =
    'git add a && git commit -m "feat: a" && git add b && git commit -m "fix: b"';
  assert.equal(title(two), "2 commits");
  assert.equal(title(`${two} && git push origin main`), "2 commits and push");
  assert.equal(
    title(`${two} && git push -f origin main`),
    "2 commits and force push",
  );
  assert.equal(title(`${two} && make`), "2 commits, plus 1 other step");
  assert.equal(title('git add a && git commit -m "feat: a"'), "Add and commit");
  assert.equal(
    title(`${two} && git tag v1 && git pull && git push origin main`),
    "2 commits, tag, push and 1 more",
  );
});
