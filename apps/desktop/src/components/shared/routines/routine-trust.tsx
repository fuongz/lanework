import { SecurityCheckIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useCallback, useEffect, useState } from "react";
import type { RoutineAgent } from "#/../shared/routines";
import { Button } from "#/components/ui/button";
import { ipcMessage } from "#/lib/ipc-error";

/** What trusting loads, in the words the chat's own notice uses. */
const LOADS: Record<RoutineAgent, string> = {
  claude: "the project’s .claude settings",
  codex: "the project’s .codex config and AGENTS.md",
  antigravity: "the project’s agy settings",
};

const NAMES: Record<RoutineAgent, string> = {
  claude: "Claude",
  codex: "Codex",
  antigravity: "Antigravity",
};

/** The project's folder and whether an agent trusts it. */
export interface FolderTrustState {
  /** The folder, home shortened; null when there is none or it is unread. */
  folder: string | null;
  /** Null while reading, when the read fails, or with no folder. */
  trusted: boolean | null;
  busy: boolean;
  error: string | null;
  /** Writes the CLI's own trust record for the folder. */
  trust: () => Promise<void>;
}

/**
 * The project's folder and whether `agent` trusts it (FE-173/D4).
 *
 * One read serves both the routine's summary, which always shows the
 * folder's state, and the notice, which offers the button when it is
 * missing.
 *
 * NOTE: Trusting writes the CLI's own record (FE-101), the one its trust
 * screen writes.
 */
export function useFolderTrust(
  slug: string | null,
  agent: RoutineAgent,
): FolderTrustState {
  const [folder, setFolder] = useState<string | null>(null);
  const [trusted, setTrusted] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let gone = false;
    setFolder(null);
    setTrusted(null);
    setError(null);
    const setup = window.desktop?.agentSetup;
    if (!slug || !setup) return;
    void setup
      .trust(slug)
      .then((found) => {
        if (gone) return;
        setFolder(found.folder);
        // A project with no folder here has nothing to trust.
        // NOTE: Lanework keeps no folder trust for Antigravity (BE-56), so
        // there is nothing to warn about; main runs it as trusted too.
        setTrusted(
          !found.folder
            ? null
            : agent === "antigravity"
              ? true
              : found[agent].trusted,
        );
      })
      .catch(() => {
        if (!gone) setTrusted(null);
      });
    return () => {
      gone = true;
    };
  }, [slug, agent]);

  const trust = useCallback(async () => {
    if (!slug || agent === "antigravity") return;
    setBusy(true);
    setError(null);
    try {
      const found = await window.desktop?.agentSetup.setTrust(
        slug,
        agent,
        true,
      );
      setTrusted(found ? found[agent].trusted : true);
    } catch (caught) {
      setError(ipcMessage(caught, "Could not trust this folder."));
    } finally {
      setBusy(false);
    }
  }, [slug, agent]);

  return { folder, trusted, busy, error, trust };
}

/**
 * Says when the routine's agent does not trust the project's folder, with a
 * button to trust it. Nothing while trusted, or while the read is pending
 * or failed.
 *
 * NOTE: A run nobody watches starts Supervised in an untrusted folder
 * (FE-173/D3), so it may wait on a permission until its timeout.
 *
 * @param trust A read the caller already holds, so a page that also shows
 * the folder reads it once; without it the notice reads its own.
 */
export function RoutineTrust({
  slug,
  agent,
  trust,
}: {
  slug: string | null;
  agent: RoutineAgent;
  trust?: FolderTrustState;
}) {
  if (trust) return <TrustNotice slug={slug} agent={agent} state={trust} />;
  return <OwnTrust slug={slug} agent={agent} />;
}

/** The notice with a read of its own; a hook cannot be called on a branch. */
function OwnTrust({
  slug,
  agent,
}: {
  slug: string | null;
  agent: RoutineAgent;
}) {
  const state = useFolderTrust(slug, agent);
  return <TrustNotice slug={slug} agent={agent} state={state} />;
}

function TrustNotice({
  slug,
  agent,
  state,
}: {
  slug: string | null;
  agent: RoutineAgent;
  state: FolderTrustState;
}) {
  if (state.trusted !== false || !slug) return null;
  return (
    // Amber: an untrusted folder is a warning, runs may hang on it.
    <div
      role="status"
      className="border-tone-amber/30 bg-tone-amber/[0.06] flex items-start gap-3 rounded-xl border px-4 py-3"
    >
      <HugeiconsIcon
        icon={SecurityCheckIcon}
        className="text-tone-amber mt-0.5 size-4 shrink-0"
        strokeWidth={1.8}
        aria-hidden="true"
      />
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <p className="text-[length:calc(13px*var(--lw-font-scale,1))] font-medium">
          {NAMES[agent]} doesn’t trust this project’s folder
        </p>
        <p className="text-muted-foreground text-xs/relaxed">
          Runs start in Supervised mode without {LOADS[agent]}, so a run can
          wait for a permission nobody answers until it times out. Trust the
          folder to run with the permission you set.
        </p>
        {state.error && (
          <p role="alert" className="text-destructive text-xs/relaxed">
            {state.error}
          </p>
        )}
      </div>
      <Button
        size="sm"
        variant="outline"
        className="self-center"
        disabled={state.busy}
        onClick={() => void state.trust()}
      >
        {state.busy ? "Trusting…" : "Trust folder"}
      </Button>
    </div>
  );
}
