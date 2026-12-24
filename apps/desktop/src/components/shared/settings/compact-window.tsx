// Where a conductor's conversation compacts (FE-258): the Select Settings →
// Power saver and the conductor editor both draw, and the line that says
// when the app's environment sets the CLI's own variable instead.

import { useEffect, useState } from "react";
import {
  COMPACT_ENV,
  COMPACT_WINDOW_LABELS,
  COMPACT_WINDOWS,
  type CompactAgent,
  type CompactEnv,
  type CompactWindow,
} from "#/../shared/conversation";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "#/components/ui/select";

/** The row's words, the same in both places (FE-258/D5, D8). */
export const COMPACT_WINDOW_DESCRIPTION =
  "Where a conductor's conversation compacts. A higher limit keeps more history, and every turn costs more. A model with a smaller window compacts at its own limit. Applies when a conductor next starts.";

export const COMPACT_WINDOW_KEYWORDS =
  "compact compaction context window limit tokens history cost 200k 400k conductor claude antigravity agy auto compact";

/** The editor's choice that keeps the app's limit (the field absent). */
const APP = "app";

/**
 * What the app's environment sets for each CLI's variable, as main read it
 * at the Power saver read; null until it answers.
 */
export function useCompactEnv(): CompactEnv | null {
  const [env, setEnv] = useState<CompactEnv | null>(null);
  useEffect(() => {
    let disposed = false;
    void window.desktop?.conversation
      .power()
      .then((settings) => {
        if (!disposed)
          setEnv(settings.compactEnv ?? { claude: null, antigravity: null });
      })
      .catch(() => {});
    return () => {
      disposed = true;
    };
  }, []);
  return env;
}

/** The agents of `agents` whose variable the environment sets. */
function setBy(env: CompactEnv | null, agents: readonly CompactAgent[]) {
  return env ? agents.filter((agent) => env[agent] !== null) : [];
}

/**
 * One line per variable the environment sets, naming it and its value
 * (FE-258/D6); nothing when none is.
 */
export function CompactEnvLine({
  env,
  agents,
}: {
  env: CompactEnv | null;
  agents: readonly CompactAgent[];
}) {
  const set = setBy(env, agents);
  if (!env || set.length === 0) return null;
  return (
    <div className="text-muted-foreground flex flex-col gap-0.5 text-xs leading-relaxed">
      {set.map((agent) => (
        <p key={agent}>
          Your environment sets{" "}
          <code className="font-mono">
            {COMPACT_ENV[agent]}={env[agent]}
          </code>
          , which wins over this setting.
        </p>
      ))}
    </div>
  );
}

/**
 * The limit Select. With `inherit`, its first choice is the app's limit
 * (`undefined`). Disabled once every agent it covers has its variable set
 * by the environment.
 */
export function CompactWindowSelect({
  label,
  value,
  onChange,
  env,
  agents,
  inherit = false,
  disabled = false,
}: {
  label: string;
  value: CompactWindow | undefined;
  onChange: (value: CompactWindow | undefined) => void;
  env: CompactEnv | null;
  agents: readonly CompactAgent[];
  inherit?: boolean;
  disabled?: boolean;
}) {
  const locked =
    agents.length > 0 && setBy(env, agents).length === agents.length;
  const current = value ?? (inherit ? APP : "200k");
  return (
    <Select
      value={current}
      disabled={disabled || locked}
      onValueChange={(next) =>
        onChange(next === APP ? undefined : (next as CompactWindow))
      }
    >
      <SelectTrigger aria-label={label} className="min-w-36">
        <SelectValue>
          {(picked: string) =>
            picked === APP
              ? "Use app setting"
              : COMPACT_WINDOW_LABELS[picked as CompactWindow]
          }
        </SelectValue>
      </SelectTrigger>
      <SelectContent>
        {inherit && <SelectItem value={APP}>Use app setting</SelectItem>}
        {COMPACT_WINDOWS.map((window) => (
          <SelectItem key={window} value={window}>
            {COMPACT_WINDOW_LABELS[window]}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
