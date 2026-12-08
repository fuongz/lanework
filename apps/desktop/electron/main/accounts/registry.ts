// Which harnesses have accounts (FE-195), and the adapter of each.
//
// NOTE: A third harness is its adapter file and one line here. Nothing else
// lists them: the store, the IPC and the renderer follow this map.
import type { AccountHarness } from "../../../shared/accounts";
import { antigravityAdapter } from "../harness/antigravity-account";
import type { AccountAdapter } from "./adapter";
import { claudeAdapter } from "./claude";
import { codexAdapter } from "./codex";

const ADAPTERS: Partial<Record<AccountHarness, AccountAdapter>> = {
  claude: claudeAdapter,
  codex: codexAdapter,
  antigravity: antigravityAdapter,
};

/** The harnesses that have accounts, in a fixed order. */
export const ACCOUNT_HARNESSES = Object.keys(ADAPTERS) as AccountHarness[];

/** The harness's adapter, or null when it has no accounts. */
export function adapterFor(harness: unknown): AccountAdapter | null {
  return typeof harness === "string" && Object.hasOwn(ADAPTERS, harness)
    ? (ADAPTERS[harness as AccountHarness] ?? null)
    : null;
}
