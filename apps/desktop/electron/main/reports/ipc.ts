// Reports' IPC (PD-13): the page reads the rollup for a window and a scope.
// Tokens and quota come from app.sqlite; lines come live from git. Never
// calls an LLM.

import {
  checkReportsRequest,
  type QuotaDayRow,
  type ReportAgent,
  type ReportsRequest,
  type ReportsResponse,
  reportsChannels,
  type TokenDayRow,
} from "../../../shared/reports";
import type { ForecastWindow } from "../../../shared/usage-forecast";
import { appDb } from "../app-db/db";
import { locDays } from "../git/log-stats";
import { broadcast, handle } from "../ipc";
import { menuBarProjects, projectFolders } from "../projects";
import { onReportsChanged, refreshReports, reportsStatus } from "./rollup";

const orNull = (value: unknown): string | null =>
  typeof value === "string" && value ? value : null;

function tokenRows(request: ReportsRequest): TokenDayRow[] {
  const scoped = request.project !== null;
  const rows = appDb()
    .prepare(
      `SELECT day, project, agent, model, instance, input, output, cached, cost_usd
         FROM report_day
        WHERE day >= ? AND day <= ?${scoped ? " AND project = ?" : ""}
        ORDER BY day, project, agent, model, instance`,
    )
    .all(
      ...(scoped
        ? [request.from, request.to, request.project ?? ""]
        : [request.from, request.to]),
    );
  return rows.map((row) => ({
    day: String(row.day),
    project: orNull(row.project),
    agent: String(row.agent) as ReportAgent,
    model: orNull(row.model),
    instance: orNull(row.instance),
    input: Number(row.input),
    output: Number(row.output),
    cached: Number(row.cached),
    costUsd: row.cost_usd === null ? null : Number(row.cost_usd),
  }));
}

// Quota is account-wide, so the project scope never narrows it.
function quotaRows(request: ReportsRequest): QuotaDayRow[] {
  const rows = appDb()
    .prepare(
      `SELECT day, agent, instance, "window", peak_percent, end_percent, samples
         FROM report_quota_day
        WHERE day >= ? AND day <= ?
        ORDER BY day, agent, instance, "window"`,
    )
    .all(request.from, request.to);
  return rows.map((row) => ({
    day: String(row.day),
    agent: String(row.agent) as ReportAgent,
    instance: orNull(row.instance),
    window: String(row.window) as ForecastWindow,
    peakPercent: Number(row.peak_percent),
    endPercent: Number(row.end_percent),
    samples: Number(row.samples),
  }));
}

async function locRows(request: ReportsRequest) {
  // Resolved here from the project list, never from a path the page sent.
  const slugs =
    request.project !== null
      ? [request.project]
      : (await menuBarProjects()).map((project) => project.slug);
  const perProject = await Promise.all(
    slugs.map(async (slug) => {
      const folders = await projectFolders(slug).catch(() => []);
      return locDays(slug, folders, request.from, request.to);
    }),
  );
  return perProject
    .flat()
    .sort((a, b) =>
      a.day === b.day
        ? a.project.localeCompare(b.project)
        : a.day < b.day
          ? -1
          : 1,
    );
}

async function read(request: ReportsRequest): Promise<ReportsResponse> {
  return {
    request,
    tokens: tokenRows(request),
    quota: quotaRows(request),
    loc: await locRows(request),
    status: reportsStatus(),
  };
}

export function registerReports(devUrl?: string): void {
  handle(reportsChannels.get, devUrl, (args) => {
    const request = checkReportsRequest(args[0]);
    if (!request) throw new Error("That report window is not valid.");
    return read(request);
  });
  handle(reportsChannels.refresh, devUrl, () => refreshReports());
  onReportsChanged((change) => broadcast(reportsChannels.changed, change));
}
