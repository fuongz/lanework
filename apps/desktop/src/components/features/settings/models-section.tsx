import {
  Add01Icon,
  ArrowDown01Icon,
  ArrowRight01Icon,
  Delete02Icon,
  DragDropVerticalIcon,
  PaintbrushIcon,
  Search01Icon,
  StarIcon,
  Tick02Icon,
  ToggleOffIcon,
  ToggleOnIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { Reorder, useDragControls } from "motion/react";
import { useMemo, useState } from "react";
import {
  type AgentModel,
  antigravityModelName,
  type ConversationAgent,
  effortFor,
} from "#/../shared/conversation";
import {
  arrangeModels,
  modelGroupKey,
  useModels,
} from "#/components/shared/conversation/composer.models";
import {
  SelectContent,
  SelectItem,
} from "#/components/shared/navigation/select";
import { SettingsCard } from "#/components/shared/settings/settings-page";
import { Button } from "#/components/ui/button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "#/components/ui/empty";
import { Select, SelectTrigger, SelectValue } from "#/components/ui/select";
import { Switch } from "#/components/ui/switch";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "#/components/ui/tooltip";
import { cn } from "#/lib/utils";
import {
  useNewChatDefaults,
  useNewChatDefaultsStore,
} from "#/stores/new-chat-defaults";
import { isModelOffered, usePreferences } from "#/stores/preferences";
import { AddModelDialog } from "./models-section.add";

export type DeprecatedFilter = "active" | "all" | "deprecated";

const DEPRECATED_FILTER_LABELS: Record<DeprecatedFilter, string> = {
  active: "Active",
  all: "All",
  deprecated: "Deprecated",
};

export function ModelsSectionActions({
  filter,
  onFilterChange,
  onAdd,
}: {
  filter: DeprecatedFilter;
  onFilterChange: (filter: DeprecatedFilter) => void;
  onAdd: () => void;
}) {
  return (
    <div className="flex items-center gap-2">
      <Select
        value={filter}
        onValueChange={(value) => {
          if (value) onFilterChange(value as DeprecatedFilter);
        }}
      >
        <SelectTrigger
          aria-label="Filter models by deprecated status"
          className="h-7 w-auto min-w-24 shrink-0 rounded-lg px-2 text-[length:calc(12px*var(--lw-font-scale,1))]"
        >
          <SelectValue>
            {(value: string) =>
              DEPRECATED_FILTER_LABELS[value as DeprecatedFilter] ?? value
            }
          </SelectValue>
        </SelectTrigger>
        <SelectContent align="end" alignItemWithTrigger={false}>
          {(["active", "all", "deprecated"] as const).map((choice) => (
            <SelectItem key={choice} value={choice}>
              {DEPRECATED_FILTER_LABELS[choice]}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Button
        size="sm"
        variant="outline"
        onClick={onAdd}
        className="h-7 shrink-0 gap-1 rounded-lg px-2 text-[length:calc(12px*var(--lw-font-scale,1))]"
      >
        <HugeiconsIcon
          icon={Add01Icon}
          strokeWidth={2}
          data-icon="inline-start"
          aria-hidden="true"
        />
        Add model
      </Button>
    </div>
  );
}

function matchesFilter(
  entry: AgentModel,
  filter: DeprecatedFilter,
  query: string,
): boolean {
  if (filter === "active" && entry.legacy) return false;
  if (filter === "deprecated" && !entry.legacy) return false;
  if (!query) return true;
  return (
    entry.label.toLowerCase().includes(query) ||
    entry.id.toLowerCase().includes(query)
  );
}

/** One group's models: a CLI's, or one OpenCode provider's. */
interface ModelGroup {
  key: string;
  title: string;
  entries: AgentModel[];
}

/** `models` by group, each in the user's order (stars are not lifted here). */
function groupsOf(
  models: readonly AgentModel[],
  order: Readonly<Record<string, readonly string[]>>,
): ModelGroup[] {
  const out: ModelGroup[] = [];
  for (const entry of arrangeModels(models, order)) {
    const key = modelGroupKey(entry);
    const last = out.at(-1);
    if (last?.key === key) last.entries.push(entry);
    else
      out.push({
        key,
        title: entry.agent === "opencode" ? (entry.group ?? "Other") : "",
        entries: [entry],
      });
  }
  return out;
}

const ICON_BUTTON =
  "text-muted-foreground hover:text-foreground hover:bg-foreground/[0.06] grid size-6 shrink-0 place-items-center rounded-md transition-colors disabled:pointer-events-none disabled:opacity-30";

/**
 * One model: a handle to drag or keyboard-reorder it, its star, its name
 * with its id as a slug, default status, and whether the picker offers it.
 */
function ModelRow({
  entry,
  searching,
  favorite,
  shown,
  isDefault,
  onMove,
  onFavorite,
  onShown,
  onSetDefault,
}: {
  entry: AgentModel;
  /** While searching the list is a subset: it is not reordered. */
  searching: boolean;
  favorite: boolean;
  shown: boolean;
  isDefault: boolean;
  onMove: (step: -1 | 1) => void;
  onFavorite: () => void;
  onShown: (shown: boolean) => void;
  onSetDefault: () => void;
}) {
  const drag = useDragControls();
  const removeCustom = usePreferences((state) => state.removeCustomModel);
  return (
    <Reorder.Item
      as="li"
      value={entry.id}
      dragListener={false}
      dragControls={drag}
      className="group/row bg-card relative flex h-10 items-center gap-1.5 px-2.5"
      whileDrag={{ zIndex: 10, boxShadow: "0 6px 20px -6px rgb(0 0 0 / 0.25)" }}
    >
      <Tooltip>
        <TooltipTrigger
          render={
            <button
              type="button"
              aria-label={`Reorder ${entry.label}`}
              disabled={searching}
              onPointerDown={(event) => drag.start(event)}
              onKeyDown={(event) => {
                if (searching) return;
                if (event.key === "ArrowUp") {
                  event.preventDefault();
                  onMove(-1);
                } else if (event.key === "ArrowDown") {
                  event.preventDefault();
                  onMove(1);
                }
              }}
              className={cn(
                ICON_BUTTON,
                "cursor-grab touch-none active:cursor-grabbing",
              )}
            >
              <HugeiconsIcon
                icon={DragDropVerticalIcon}
                className="size-3.5"
                strokeWidth={1.8}
                aria-hidden="true"
              />
            </button>
          }
        />
        <TooltipContent>Drag or use arrow keys to reorder</TooltipContent>
      </Tooltip>
      <Tooltip>
        <TooltipTrigger
          render={
            <button
              type="button"
              aria-label={`${favorite ? "Unstar" : "Star"} ${entry.label}`}
              aria-pressed={favorite}
              onClick={onFavorite}
              className={cn(
                ICON_BUTTON,
                favorite && "text-tone-amber hover:text-tone-amber",
              )}
            >
              <HugeiconsIcon
                icon={StarIcon}
                className={cn("size-3.5", favorite && "fill-current")}
                strokeWidth={1.8}
                aria-hidden="true"
              />
            </button>
          }
        />
        <TooltipContent>
          {favorite ? "Favourite: first in the picker" : "Add to favourites"}
        </TooltipContent>
      </Tooltip>
      <span className="ml-1 flex min-w-0 flex-1 items-baseline gap-2">
        <span className="shrink-0 truncate text-[length:calc(13px*var(--lw-font-scale,1))]">
          {entry.label}
        </span>
        <span className="text-muted-foreground min-w-0 truncate font-mono text-[length:calc(12px*var(--lw-font-scale,1))]">
          {entry.agent === "antigravity"
            ? antigravityModelName(entry.id)
            : entry.id}
        </span>
      </span>
      {entry.legacy && (
        <span className="text-muted-foreground shrink-0 text-xs">
          Deprecated
        </span>
      )}
      {entry.custom && (
        <>
          <span className="text-muted-foreground shrink-0 text-xs">Custom</span>
          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  aria-label={`Remove ${entry.label}`}
                  onClick={() => removeCustom(entry.id)}
                  className={ICON_BUTTON}
                >
                  <HugeiconsIcon
                    icon={Delete02Icon}
                    className="size-3.5"
                    strokeWidth={1.8}
                    aria-hidden="true"
                  />
                </button>
              }
            />
            <TooltipContent>Remove this model</TooltipContent>
          </Tooltip>
        </>
      )}
      {isDefault ? (
        <Tooltip>
          <TooltipTrigger
            render={
              <button
                type="button"
                onClick={onSetDefault}
                aria-label={`${entry.label} is default. Click to use CLI default`}
                className="text-primary hover:bg-primary/10 inline-flex h-6 shrink-0 items-center gap-1 rounded-md px-1.5 text-xs font-medium transition-colors"
              >
                <HugeiconsIcon
                  icon={Tick02Icon}
                  className="size-3.5"
                  strokeWidth={2}
                  aria-hidden="true"
                />
                Default
              </button>
            }
          />
          <TooltipContent>Click to reset to CLI default</TooltipContent>
        </Tooltip>
      ) : (
        shown && (
          <button
            type="button"
            onClick={onSetDefault}
            className="text-muted-foreground hover:text-foreground hover:bg-foreground/[0.06] h-6 shrink-0 rounded-md px-1.5 text-xs transition-colors"
          >
            Set default
          </button>
        )
      )}
      <Switch
        size="sm"
        aria-label={`Show ${entry.label} in the picker`}
        checked={shown}
        onCheckedChange={onShown}
      />
    </Reorder.Item>
  );
}

/**
 * One group's rows, dragged or keyboard-stepped into the user's order, with a
 * header (OpenCode's providers) that folds it.
 */
function GroupList({
  group,
  query,
  deprecatedFilter,
  defaultModelId,
  onSetDefault,
  open,
  onToggle,
  titled,
}: {
  group: ModelGroup;
  query: string;
  deprecatedFilter: DeprecatedFilter;
  defaultModelId: string | null;
  onSetDefault: (id: string | null) => void;
  open: boolean;
  onToggle: () => void;
  /** OpenCode's providers have a header; a CLI's one list does not. */
  titled: boolean;
}) {
  const hidden = usePreferences((state) => state.hiddenModels);
  const optedIn = usePreferences((state) => state.shownModels);
  const setModelsShown = usePreferences((state) => state.setModelsShown);
  const favorites = usePreferences((state) => state.favoriteModels);
  const setFavorite = usePreferences((state) => state.setModelFavorite);
  const setOrder = usePreferences((state) => state.setModelOrder);
  const hiddenSet = useMemo(() => new Set(hidden), [hidden]);
  const optedSet = useMemo(() => new Set(optedIn), [optedIn]);
  const offered = (entry: AgentModel) =>
    isModelOffered(entry, hiddenSet, optedSet);
  const favoriteIds = useMemo(() => new Set(favorites), [favorites]);
  const ids = group.entries.map((entry) => entry.id);
  const q = query.trim().toLowerCase();
  const shown = group.entries.filter((entry) =>
    matchesFilter(entry, deprecatedFilter, q),
  );
  const shownIds = shown.map((entry) => entry.id);
  const visible = group.entries.filter(offered).length;

  // Preserve the positions of models hidden by the deprecated filter.
  const mergeShownOrder = (reorderedShownIds: string[]) => {
    const shownSet = new Set(shownIds);
    let cursor = 0;
    return ids.map((id) =>
      shownSet.has(id) ? (reorderedShownIds[cursor++] ?? id) : id,
    );
  };

  const move = (id: string, step: -1 | 1) => {
    const at = shownIds.indexOf(id);
    const to = at + step;
    if (at < 0 || to < 0 || to >= shownIds.length) return;
    const next = [...shownIds];
    [next[at], next[to]] = [next[to], next[at]];
    setOrder(group.key, mergeShownOrder(next));
  };

  return (
    <section aria-label={group.title || "Models"}>
      {titled && (
        <div className="flex h-11 items-center gap-2 pr-4 pl-2.5">
          <button
            type="button"
            onClick={onToggle}
            aria-expanded={open}
            disabled={Boolean(q)}
            className="hover:bg-foreground/[0.05] flex h-8 min-w-0 flex-1 items-center gap-2 rounded-lg px-1.5 text-left transition-colors disabled:hover:bg-transparent"
          >
            <HugeiconsIcon
              icon={open ? ArrowDown01Icon : ArrowRight01Icon}
              className="text-muted-foreground size-3.5 shrink-0"
              strokeWidth={2}
              aria-hidden="true"
            />
            <span className="truncate text-[length:calc(13px*var(--lw-font-scale,1))] font-medium">
              {group.title}
            </span>
            <span className="text-muted-foreground shrink-0 text-xs tabular-nums">
              {visible}/{ids.length}
            </span>
          </button>
          <Switch
            aria-label={`Show every ${group.title} model`}
            checked={visible === ids.length}
            onCheckedChange={(checked) =>
              setModelsShown(group.entries, checked)
            }
          />
        </div>
      )}
      {open && (
        <Reorder.Group
          as="ul"
          axis="y"
          values={shownIds}
          onReorder={(next) => setOrder(group.key, mergeShownOrder(next))}
          className="divide-border divide-y pb-1"
        >
          {shown.map((entry) => (
            <ModelRow
              key={entry.id}
              entry={entry}
              searching={Boolean(q)}
              favorite={favoriteIds.has(entry.id)}
              shown={offered(entry)}
              isDefault={defaultModelId === entry.id}
              onMove={(step) => move(entry.id, step)}
              onFavorite={() =>
                setFavorite(entry.id, !favoriteIds.has(entry.id))
              }
              onShown={(on) => setModelsShown([entry], on)}
              onSetDefault={() =>
                onSetDefault(defaultModelId === entry.id ? null : entry.id)
              }
            />
          ))}
        </Reorder.Group>
      )}
    </section>
  );
}

/**
 * A CLI's models in Settings → Harness → <CLI> (FE-146): which the composer's
 * picker offers, which are starred (first in it, and its Favourites) and in
 * what order. OpenCode's are one group per provider, each folding and
 * reordered on its own; the first starts open.
 *
 * Lanework's own list, kept on this machine. A CLI's own picker is neither
 * read nor changed, and a hidden model still runs the chats already on it.
 */
export function HarnessModels({
  agent,
  deprecatedFilter = "active",
  adding: addingProp,
  onAddingChange,
}: {
  agent: ConversationAgent;
  deprecatedFilter?: DeprecatedFilter;
  adding?: boolean;
  onAddingChange?: (open: boolean) => void;
}) {
  const all = useModels();
  const order = usePreferences((state) => state.modelOrder);
  const setOrder = usePreferences((state) => state.setModelOrder);
  const groups = useMemo(
    () =>
      groupsOf(
        all.filter((entry) => entry.agent === agent),
        order,
      ),
    [all, agent, order],
  );
  const defaultGroups = useMemo(
    () =>
      groupsOf(
        all.filter((entry) => entry.agent === agent),
        {},
      ),
    [all, agent],
  );
  const hasCustomOrder = useMemo(() => {
    const byKey = new Map(
      defaultGroups.map((g) => [g.key, g.entries.map((e) => e.id)]),
    );
    return groups.some((group) => {
      if (!order[group.key]) return false;
      const def = byKey.get(group.key);
      if (!def || def.length !== group.entries.length) return true;
      return group.entries.some((entry, index) => entry.id !== def[index]);
    });
  }, [defaultGroups, groups, order]);
  const [query, setQuery] = useState("");
  /** Groups opened or closed by hand, against the default (first open). */
  const [flipped, setFlipped] = useState<ReadonlySet<string>>(new Set());
  const count = groups.reduce((sum, group) => sum + group.entries.length, 0);
  const hidden = usePreferences((state) => state.hiddenModels);
  const optedIn = usePreferences((state) => state.shownModels);
  const setModelsShown = usePreferences((state) => state.setModelsShown);
  const [addingLocal, setAddingLocal] = useState(false);
  const adding = addingProp ?? addingLocal;
  const setAdding = onAddingChange ?? setAddingLocal;
  const allEntries = groups.flatMap((group) => group.entries);
  const defaults = useNewChatDefaults();
  const setHarnessDefault = useNewChatDefaultsStore(
    (state) => state.setHarnessDefault,
  );
  const harnessPick = defaults.harnesses[agent] ?? null;
  // "Disable all" while any is offered; once every one is hidden, "Enable".
  const noneHidden = allEntries.some((entry) =>
    isModelOffered(entry, hidden, optedIn),
  );
  const titled = agent === "opencode";
  const q = query.trim().toLowerCase();
  const matching = groups.filter((group) => {
    const titleMatch = Boolean(q) && group.title.toLowerCase().includes(q);
    return group.entries.some((entry) =>
      matchesFilter(entry, deprecatedFilter, titleMatch ? "" : q),
    );
  });

  const resetOrder = () => {
    for (const group of groups) {
      if (order[group.key]) setOrder(group.key, null);
    }
  };

  const handleSetDefault = (id: string | null) => {
    if (!id) {
      void setHarnessDefault(agent, null);
      return;
    }
    void setHarnessDefault(agent, {
      model: id,
      effort: effortFor(id, harnessPick?.effort ?? "medium"),
    });
  };

  return (
    <SettingsCard className="overflow-hidden">
      {/* The list's header: search, optional reset order, and disable all (FE-146). */}
      <div className="flex h-11 items-center gap-2 pr-2.5 pl-4">
        <HugeiconsIcon
          icon={Search01Icon}
          className="text-muted-foreground size-4 shrink-0"
          strokeWidth={1.8}
          aria-hidden="true"
        />
        <input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search models"
          aria-label="Search models"
          className="placeholder:text-muted-foreground min-w-0 flex-1 bg-transparent text-[length:calc(13px*var(--lw-font-scale,1))] outline-none"
        />
        {hasCustomOrder && (
          <Button
            size="sm"
            variant="ghost"
            onClick={resetOrder}
            className="text-muted-foreground h-7 shrink-0 gap-1.5 rounded-lg px-2 text-[length:calc(12px*var(--lw-font-scale,1))]"
          >
            <HugeiconsIcon
              icon={PaintbrushIcon}
              strokeWidth={1.8}
              data-icon="inline-start"
              aria-hidden="true"
            />
            Reset order
          </Button>
        )}
        {count > 0 && (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => setModelsShown(allEntries, !noneHidden)}
            className="text-muted-foreground h-7 shrink-0 gap-1.5 rounded-lg px-2 text-[length:calc(12px*var(--lw-font-scale,1))]"
          >
            <HugeiconsIcon
              icon={noneHidden ? ToggleOffIcon : ToggleOnIcon}
              strokeWidth={1.8}
              data-icon="inline-start"
              aria-hidden="true"
            />
            {noneHidden ? "Disable all" : "Enable all"}
          </Button>
        )}
      </div>
      <AddModelDialog agent={agent} open={adding} onOpenChange={setAdding} />
      {matching.length === 0 ? (
        <Empty className="py-8">
          <EmptyHeader>
            <EmptyTitle>
              {q
                ? "No matches"
                : deprecatedFilter === "deprecated"
                  ? "No deprecated models"
                  : "No models"}
            </EmptyTitle>
            <EmptyDescription>
              {q
                ? `No model matches “${query.trim()}”.`
                : deprecatedFilter === "deprecated"
                  ? "This CLI has no deprecated models."
                  : "This CLI lists no model yet."}
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        matching.map((group, index) => (
          <GroupList
            key={group.key}
            group={group}
            query={q && group.title.toLowerCase().includes(q) ? "" : query}
            deprecatedFilter={deprecatedFilter}
            defaultModelId={harnessPick?.model ?? null}
            onSetDefault={handleSetDefault}
            titled={titled}
            open={
              !titled || Boolean(q) || (index === 0) !== flipped.has(group.key)
            }
            onToggle={() =>
              setFlipped((current) => {
                const next = new Set(current);
                if (!next.delete(group.key)) next.add(group.key);
                return next;
              })
            }
          />
        ))
      )}
    </SettingsCard>
  );
}
