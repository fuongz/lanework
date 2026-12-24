// Re-run a workflow run that failed only because GitHub had no runner for it.
//
//   node .github/scripts/retry-no-runner.mjs <run id> [attempt] [--dry-run]
//
// A hosted job no runner takes within about 15 minutes is cancelled before
// its first step, with NO_RUNNER as its annotation. Only that is re-run: a
// job that failed, timed out or was cancelled by hand is left for a person.
import { execFileSync } from "node:child_process";

/** Re-runs after the first attempt. */
const MAX_RETRIES = 3;
const NO_RUNNER = "was not acquired by Runner of type hosted";

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const [id, givenAttempt] = args.filter((arg) => arg !== "--dry-run");
const repo = process.env.GITHUB_REPOSITORY;
if (!repo || !/^\d+$/.test(id ?? ""))
  throw new Error("Needs GITHUB_REPOSITORY and a run id.");

const api = (path, ...more) => {
  const out = execFileSync("gh", ["api", `repos/${repo}/${path}`, ...more], {
    encoding: "utf8",
  });
  return out ? JSON.parse(out) : null;
};

/** Why the attempt is not re-run, or null when it is to be. */
function reasonToLeave(attempt) {
  if (attempt > MAX_RETRIES) return `it was re-run ${attempt - 1} times`;
  const { jobs } = api(
    `actions/runs/${id}/attempts/${attempt}/jobs?per_page=100`,
  );
  const unfinished = jobs.filter(
    (job) => !["success", "skipped", "neutral"].includes(job.conclusion),
  );
  if (!unfinished.length) return "no job failed";
  for (const job of unfinished) {
    const noRunner =
      job.conclusion === "cancelled" &&
      !job.runner_id &&
      api(`check-runs/${job.id}/annotations`).some((note) =>
        note.message?.includes(NO_RUNNER),
      );
    if (!noRunner) return `"${job.name}" ended as ${job.conclusion}`;
  }
  return null;
}

const attempt = Number(givenAttempt ?? api(`actions/runs/${id}`).run_attempt);
const reason = reasonToLeave(attempt);
if (reason) {
  console.log(`Run ${id}, attempt ${attempt}: left alone, ${reason}.`);
} else {
  if (!dryRun) api(`actions/runs/${id}/rerun-failed-jobs`, "--method", "POST");
  console.log(
    `::notice::Run ${id}, attempt ${attempt}: no runner took it; ${dryRun ? "would re-run" : "re-running"} (${attempt} of ${MAX_RETRIES}).`,
  );
}
