// The interface the OS sends default-route traffic through (BE-39): the
// gateway's automatic choice is the primary Wi-Fi or Ethernet link, read
// from the routing table, never guessed from interface names.
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";

const TIMEOUT_MS = 2_000;

/** The `interface:` line of macOS `route -n get default`, or null. */
export function parseDarwinRoute(output: string): string | null {
  const match = /^\s*interface:\s*(\S+)\s*$/m.exec(output);
  return match?.[1] ?? null;
}

/**
 * The interface of Linux's `/proc/net/route` default entry (destination
 * 00000000, mask 00000000) with the lowest metric, or null.
 */
export function parseLinuxRoute(table: string): string | null {
  let best: { name: string; metric: number } | null = null;
  for (const line of table.split("\n").slice(1)) {
    const fields = line.trim().split(/\s+/);
    const [name, destination, , , , , metric, mask] = fields;
    if (!name || destination !== "00000000" || mask !== "00000000") continue;
    const value = Number(metric);
    if (!best || value < best.metric) best = { name, metric: value };
  }
  return best?.name ?? null;
}

/** The default route's interface name, or null when none or unknown. */
export async function defaultRouteInterface(): Promise<string | null> {
  try {
    if (process.platform === "darwin") {
      const output = await new Promise<string>((resolve, reject) => {
        execFile(
          "/sbin/route",
          ["-n", "get", "default"],
          { timeout: TIMEOUT_MS },
          (error, stdout) => (error ? reject(error) : resolve(stdout)),
        );
      });
      return parseDarwinRoute(output);
    }
    if (process.platform === "linux")
      return parseLinuxRoute(await readFile("/proc/net/route", "utf8"));
  } catch {
    // No default route (offline) answers as an error: nothing to pick.
  }
  return null;
}
