import {
  Alert02Icon,
  ArrowDown01Icon,
  FlashIcon,
  Search01Icon,
  Settings01Icon,
  StarIcon,
  Tick02Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useNavigate } from "@tanstack/react-router";
import {
  type KeyboardEvent,
  type ReactNode,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  AGENT_LABELS,
  type AgentModel,
  agentOfModel,
  type ComposerSettings,
  type ConversationAgent,
  EFFORT_LABELS,
  type Effort,
  effortFor,
  modelEfforts,
  modelHasFast,
  modelName,
} from "#/../shared/conversation";
import { harnessDisabledMessage } from "#/../shared/harness-enabled";
import {
  AccountSubmenu,
  type InstanceChoice,
} from "#/components/shared/accounts/instance-picker";
import { accountName } from "#/components/shared/accounts/instance-picker.utils";
import { AgentMark } from "#/components/shared/agents/agent-mark";
import { SegmentedControl } from "#/components/shared/common/segmented-control";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "#/components/ui/empty";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "#/components/ui/popover";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "#/components/ui/tooltip";
import { cn } from "#/lib/utils";
import { useEnabledHarnesses } from "#/stores/harness-enabled";
import { isModelOffered, usePreferences } from "#/stores/preferences";
import { ModelFace, PILL } from "./composer.menus";
import { arrangeModels, useModels } from "./composer.models";
import { handoffAgent } from "./composer-limit.utils";

const AGENTS = Object.keys(AGENT_LABELS) as readonly ConversationAgent[];
const NO_AGENTS: readonly ConversationAgent[] = [];

/** Shared inner divider tokens for the model selector columns and rows. */
export const MODEL_SELECTOR_DIVIDER_BORDER = "border-foreground/[0.06]";
export const MODEL_SELECTOR_DIVIDER_BG = "bg-foreground/[0.06]";

type ColumnId = "rail" | "models" | "effort";

function moveFocusInColumn(container: HTMLElement | null, delta: -1 | 1) {
  if (!container) return;
  const items = Array.from(
    container.querySelectorAll<HTMLElement>("button:not([disabled])"),
  );
  if (items.length === 0) return;
  const active = document.activeElement as HTMLElement | null;
  const index = active ? items.indexOf(active) : -1;
  const next =
    index < 0
      ? delta > 0
        ? 0
        : items.length - 1
      : (index + delta + items.length) % items.length;
  items[next]?.focus();
}

function focusColumn(root: HTMLElement | null, col: ColumnId) {
  if (!root) return;
  const colEl = root.querySelector<HTMLElement>(`[data-col="${col}"]`);
  if (!colEl) return;
  const target =
    colEl.querySelector<HTMLElement>(
      '[aria-pressed="true"]:not([disabled]), [aria-current="true"]:not([disabled]), button:not([disabled]), input:not([disabled])',
    ) ?? null;
  target?.focus();
}

function handleSelectorKeyDown(
  event: KeyboardEvent<HTMLDivElement>,
  root: HTMLElement | null,
) {
  const target = event.target as HTMLElement | null;
  const isInput = target?.tagName === "INPUT";
  if (isInput && event.key !== "Escape" && event.key !== "ArrowDown") {
    return;
  }
  const colEl = target?.closest<HTMLElement>("[data-col]");
  const col = (colEl?.dataset.col as ColumnId | undefined) ?? "models";

  if (event.key === "ArrowRight") {
    event.preventDefault();
    if (col === "rail") focusColumn(root, "models");
    else if (col === "models") focusColumn(root, "effort");
  } else if (event.key === "ArrowLeft") {
    event.preventDefault();
    if (col === "effort") focusColumn(root, "models");
    else if (col === "models") focusColumn(root, "rail");
  } else if (event.key === "ArrowDown") {
    event.preventDefault();
    if (isInput) {
      const firstBtn = root?.querySelector<HTMLElement>(
        '[data-col="models"] button:not([disabled])',
      );
      firstBtn?.focus();
    } else {
      moveFocusInColumn(colEl ?? null, 1);
    }
  } else if (event.key === "ArrowUp") {
    event.preventDefault();
    moveFocusInColumn(colEl ?? null, -1);
  }
}

/** Shared popover shell for model pickers (uses Popover so search inputs never lose keys to menu typeahead). */
export function ModelSelectorPopover({
  open,
  onOpenChange,
  trigger,
  triggerTooltip,
  side = "top",
  align,
  className,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  trigger: ReactNode;
  triggerTooltip?: ReactNode;
  side?: "top" | "bottom";
  align?: "start" | "end";
  className?: string;
  children: ReactNode;
}) {
  const popupRef = useRef<HTMLDivElement>(null);
  const triggerEl = <PopoverTrigger render={trigger as React.ReactElement} />;

  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      {triggerTooltip ? (
        <Tooltip>
          <TooltipTrigger render={triggerEl} />
          <TooltipContent>{triggerTooltip}</TooltipContent>
        </Tooltip>
      ) : (
        triggerEl
      )}
      <PopoverContent
        ref={popupRef}
        variant="menu"
        side={side}
        align={align ?? (side === "top" ? "start" : "end")}
        sideOffset={6}
        initialFocus={() =>
          popupRef.current?.querySelector<HTMLInputElement>(
            'input[aria-label="Search models"]',
          ) ?? null
        }
        className={cn(
          "max-w-[calc(100vw-1.5rem)] overflow-hidden p-0",
          className,
        )}
      >
        {children}
      </PopoverContent>
    </Popover>
  );
}

/** Shared left mini rail: favorites star, harness tabs, and optional settings gear. */
export function ModelSelectorRail({
  tabs,
  only,
  onSelect,
  showGear = true,
  onGearClick,
}: {
  tabs: readonly ConversationAgent[];
  only: ConversationAgent | "favorites";
  onSelect: (next: ConversationAgent | "favorites") => void;
  showGear?: boolean;
  onGearClick?: () => void;
}) {
  const starButton = (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            aria-label="Favorite models"
            aria-pressed={only === "favorites"}
            onClick={() => onSelect("favorites")}
            className="text-muted-foreground hover:text-foreground aria-pressed:bg-foreground/10 aria-pressed:text-foreground relative flex size-8 items-center justify-center rounded-lg transition-colors outline-none"
          >
            <HugeiconsIcon
              icon={StarIcon}
              className="size-4"
              strokeWidth={1.8}
            />
          </button>
        }
      />
      <TooltipContent side="right">Favorites</TooltipContent>
    </Tooltip>
  );

  return (
    <div
      data-col="rail"
      className={cn(
        "flex w-11 shrink-0 flex-col items-center border-r",
        MODEL_SELECTOR_DIVIDER_BORDER,
      )}
    >
      <div
        className={cn(
          "flex h-10 w-full shrink-0 items-center justify-center border-b",
          MODEL_SELECTOR_DIVIDER_BORDER,
        )}
      >
        {starButton}
      </div>
      <div className="flex w-full flex-1 flex-col items-center gap-1 py-1.5">
        {tabs.map((tab) => {
          const active = only === tab;
          return (
            <Tooltip key={tab}>
              <TooltipTrigger
                render={
                  <button
                    type="button"
                    aria-label={`${AGENT_LABELS[tab]} models`}
                    aria-pressed={active}
                    onClick={() => onSelect(tab)}
                    className="aria-pressed:bg-foreground/10 hover:bg-foreground/[0.06] relative flex size-8 items-center justify-center rounded-lg transition-colors outline-none"
                  >
                    <AgentMark kind={tab} className="size-4" />
                    {active && (
                      <span
                        aria-hidden="true"
                        className="bg-primary absolute -right-1.5 h-4 w-0.5 rounded-full"
                      />
                    )}
                  </button>
                }
              />
              <TooltipContent side="right">{AGENT_LABELS[tab]}</TooltipContent>
            </Tooltip>
          );
        })}
        {showGear && onGearClick && (
          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  aria-label="Manage models"
                  onClick={onGearClick}
                  className="text-muted-foreground hover:text-foreground hover:bg-foreground/[0.06] mt-auto flex size-8 items-center justify-center rounded-lg transition-colors outline-none"
                >
                  <HugeiconsIcon
                    icon={Settings01Icon}
                    className="size-4"
                    strokeWidth={1.8}
                    aria-hidden="true"
                  />
                </button>
              }
            />
            <TooltipContent side="right">Manage models</TooltipContent>
          </Tooltip>
        )}
      </div>
    </div>
  );
}

/** Shared search bar + scrollable model list column. */
export function ModelSelectorList({
  query,
  onQueryChange,
  models,
  selectedModel,
  onPickModel,
  only,
  effectiveAgent,
  switchable = false,
  auto,
  clearOption,
  showAgentMark = true,
  respectHidden = true,
}: {
  query: string;
  onQueryChange: (value: string) => void;
  models: readonly AgentModel[];
  selectedModel: string;
  onPickModel: (entry: AgentModel) => void;
  only: ConversationAgent | "favorites";
  effectiveAgent: ConversationAgent | null;
  switchable?: boolean;
  auto?: { active: boolean; onPick: () => void };
  clearOption?: { label: string; active: boolean; onPick: () => void };
  showAgentMark?: boolean;
  respectHidden?: boolean;
}) {
  const hiddenModels = usePreferences((state) => state.hiddenModels);
  const shownModels = usePreferences((state) => state.shownModels);
  const favorites = usePreferences((state) => state.favoriteModels);
  const setFavorite = usePreferences((state) => state.setModelFavorite);

  const hidden = useMemo(() => new Set(hiddenModels), [hiddenModels]);
  const optedIn = useMemo(() => new Set(shownModels), [shownModels]);
  const automatic = auto?.active ?? false;
  const q = query.trim().toLowerCase();

  const shown = useMemo(() => {
    const starred = new Set(favorites);
    return models.filter(
      (entry) =>
        (!respectHidden ||
          isModelOffered(entry, hidden, optedIn) ||
          entry.id === selectedModel) &&
        (!effectiveAgent || entry.agent === effectiveAgent) &&
        (only === "favorites" ? starred.has(entry.id) : entry.agent === only) &&
        (!q ||
          entry.label.toLowerCase().includes(q) ||
          entry.id.toLowerCase().includes(q) ||
          (entry.group?.toLowerCase().includes(q) ?? false)),
    );
  }, [
    models,
    respectHidden,
    hidden,
    optedIn,
    selectedModel,
    effectiveAgent,
    q,
    only,
    favorites,
  ]);

  const noOpenCode =
    !q &&
    only === "opencode" &&
    !models.some((entry) => entry.agent === "opencode");
  const allHidden =
    !q &&
    !noOpenCode &&
    only !== "favorites" &&
    shown.length === 0 &&
    models.some((entry) => entry.agent === only);

  const grouped = shown.some((entry) => entry.group);
  const current = shown.filter((entry) => !entry.legacy);
  const legacy = shown.filter((entry) => entry.legacy);
  const runs = grouped
    ? shown.reduce<{ group: string | null; entries: AgentModel[] }[]>(
        (out, entry) => {
          const group = entry.group ?? null;
          const last = out.at(-1);
          if (last && last.group === group) last.entries.push(entry);
          else out.push({ group, entries: [entry] });
          return out;
        },
        [],
      )
    : [];

  const renderModelRow = (entry: AgentModel) => {
    const isSelected = !automatic && entry.id === selectedModel;
    const isFav = favorites.includes(entry.id);
    return (
      <div
        key={entry.id}
        className={cn(
          "group/model hover:bg-foreground/[0.06] focus-within:bg-foreground/[0.06] flex h-8 items-center gap-1 rounded-lg px-2 transition-colors",
          isSelected && "bg-foreground/[0.06]",
        )}
      >
        <button
          type="button"
          aria-current={isSelected ? "true" : undefined}
          onClick={() => onPickModel(entry)}
          className="flex min-w-0 flex-1 items-center gap-2 text-left text-[length:calc(13px*var(--lw-font-scale,1))] outline-none"
        >
          {showAgentMark && (
            <AgentMark kind={entry.agent} className="size-3.5 shrink-0" />
          )}
          <span className="min-w-0 flex-1 truncate">{entry.label}</span>
          {entry.preferred && (
            <span className="text-muted-foreground shrink-0 text-[length:calc(11px*var(--lw-font-scale,1))]">
              Default
            </span>
          )}
        </button>
        <Tooltip>
          <TooltipTrigger
            render={
              <button
                type="button"
                aria-label={
                  isFav
                    ? `Remove ${entry.label} from favorites`
                    : `Add ${entry.label} to favorites`
                }
                aria-pressed={isFav}
                onClick={(event) => {
                  event.stopPropagation();
                  setFavorite(entry.id, !isFav);
                }}
                className={cn(
                  "hover:text-tone-amber flex size-5 shrink-0 items-center justify-center rounded transition-opacity outline-none",
                  isFav
                    ? "text-tone-amber"
                    : "text-muted-foreground opacity-0 group-hover/model:opacity-100 focus-visible:opacity-100",
                )}
              >
                <HugeiconsIcon
                  icon={StarIcon}
                  className={cn("size-3.5", isFav && "fill-current")}
                  strokeWidth={1.8}
                />
              </button>
            }
          />
          <TooltipContent>
            {isFav ? "Remove from favorites" : "Add to favorites"}
          </TooltipContent>
        </Tooltip>
        <HugeiconsIcon
          icon={Tick02Icon}
          className={cn(
            "size-4 shrink-0",
            isSelected ? "text-foreground" : "invisible",
          )}
          strokeWidth={2}
          aria-hidden="true"
        />
      </div>
    );
  };

  return (
    <div
      data-col="models"
      className={cn(
        "flex min-w-0 flex-1 flex-col border-r",
        MODEL_SELECTOR_DIVIDER_BORDER,
      )}
    >
      <label
        className={cn(
          "flex h-10 shrink-0 items-center gap-2 border-b px-3",
          MODEL_SELECTOR_DIVIDER_BORDER,
        )}
      >
        <HugeiconsIcon
          icon={Search01Icon}
          className="text-muted-foreground size-3.5 shrink-0"
          strokeWidth={1.8}
          aria-hidden="true"
        />
        <input
          value={query}
          onChange={(event) => onQueryChange(event.target.value)}
          placeholder="Search models"
          aria-label="Search models"
          className="placeholder:text-muted-foreground min-w-0 flex-1 bg-transparent text-[length:calc(13px*var(--lw-font-scale,1))] outline-none"
        />
      </label>
      <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
        {clearOption && (!q || clearOption.label.toLowerCase().includes(q)) && (
          <button
            type="button"
            aria-current={clearOption.active ? "true" : undefined}
            onClick={clearOption.onPick}
            className={cn(
              "hover:bg-foreground/[0.06] mb-1 flex h-8 w-full items-center gap-2 rounded-lg px-2 text-left text-[length:calc(13px*var(--lw-font-scale,1))] transition-colors outline-none",
              clearOption.active && "bg-foreground/[0.06]",
            )}
          >
            <span className="flex-1 truncate">{clearOption.label}</span>
            <HugeiconsIcon
              icon={Tick02Icon}
              className={cn(
                "size-4 shrink-0",
                clearOption.active ? "text-foreground" : "invisible",
              )}
              strokeWidth={2}
              aria-hidden="true"
            />
          </button>
        )}
        {switchable &&
          effectiveAgent === null &&
          only !== "favorites" &&
          only !== agentOfModel(selectedModel) && (
            <p className="text-muted-foreground px-2 pb-1 text-[length:calc(11px*var(--lw-font-scale,1))]">
              Hands off to {AGENT_LABELS[only]} on send
            </p>
          )}
        {auto && (
          <button
            type="button"
            aria-current={automatic ? "true" : undefined}
            onClick={auto.onPick}
            className={cn(
              "hover:bg-foreground/[0.06] mb-1 flex h-8 w-full items-center gap-2 rounded-lg px-2 text-left text-[length:calc(13px*var(--lw-font-scale,1))] transition-colors outline-none",
              automatic && "bg-foreground/[0.06]",
            )}
          >
            <span className="flex-1 truncate">Auto (by tier)</span>
            <HugeiconsIcon
              icon={Tick02Icon}
              className={cn(
                "size-4 shrink-0",
                automatic ? "text-foreground" : "invisible",
              )}
              strokeWidth={2}
              aria-hidden="true"
            />
          </button>
        )}
        {grouped ? (
          runs.map((run) => (
            <div key={run.entries[0]?.id} className="mb-1 last:mb-0">
              {run.group && (
                <div className="text-muted-foreground sticky -top-1.5 z-10 -mx-1.5 px-3.5 pt-2 pb-1 text-[length:calc(11px*var(--lw-font-scale,1))] font-medium backdrop-blur-xl">
                  {run.group}
                </div>
              )}
              {run.entries.map(renderModelRow)}
            </div>
          ))
        ) : (
          <>
            {current.map(renderModelRow)}
            {current.length > 0 && legacy.length > 0 && (
              <div
                aria-hidden="true"
                className={cn("mx-2 my-1 h-px", MODEL_SELECTOR_DIVIDER_BG)}
              />
            )}
            {legacy.map(renderModelRow)}
          </>
        )}
        {shown.length === 0 && (
          <Empty className="px-2.5 py-6">
            <EmptyHeader>
              <EmptyTitle>
                {noOpenCode
                  ? "No OpenCode models"
                  : allHidden
                    ? `Every ${AGENT_LABELS[only as ConversationAgent]} model is hidden`
                    : only === "favorites"
                      ? q
                        ? "No favorites match"
                        : "No favorites yet"
                      : q
                        ? `No ${AGENT_LABELS[only]} models match`
                        : "No matches"}
              </EmptyTitle>
              <EmptyDescription>
                {noOpenCode
                  ? "Configure a provider in OpenCode, then open this menu again."
                  : allHidden
                    ? "Show them again with Manage models, the gear below the tabs."
                    : only === "favorites" && !q
                      ? "Star a model to keep it here."
                      : "Try another search or switch tabs."}
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        )}
      </div>
    </div>
  );
}

/** Shared right-hand Effort column. */
export function ModelSelectorEffort({
  modelName: label,
  efforts,
  effort,
  effortSet = true,
  emptyText,
  defaultOption,
  onPickEffort,
}: {
  modelName: string;
  efforts: readonly Effort[];
  effort: Effort | null;
  effortSet?: boolean;
  emptyText?: string;
  defaultOption?: { active: boolean; onPick: () => void };
  onPickEffort: (next: Effort) => void;
}) {
  return (
    <div data-col="effort" className="flex w-36 shrink-0 flex-col sm:w-44">
      <div
        className={cn(
          "flex h-10 shrink-0 items-center justify-between gap-2 border-b px-3",
          MODEL_SELECTOR_DIVIDER_BORDER,
        )}
      >
        <span className="text-muted-foreground shrink-0 text-[length:calc(12px*var(--lw-font-scale,1))] font-medium">
          Effort
        </span>
        <span className="text-muted-foreground min-w-0 truncate text-[length:calc(12px*var(--lw-font-scale,1))]">
          {label}
        </span>
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto p-1.5">
        {emptyText ? (
          <p className="text-muted-foreground px-2 py-1.5 text-[length:calc(12px*var(--lw-font-scale,1))]">
            {emptyText}
          </p>
        ) : efforts.length === 0 ? (
          <p className="text-muted-foreground px-2 py-1.5 text-[length:calc(12px*var(--lw-font-scale,1))]">
            No effort options
          </p>
        ) : (
          <>
            {defaultOption && (
              <button
                type="button"
                aria-current={defaultOption.active ? "true" : undefined}
                onClick={defaultOption.onPick}
                className={cn(
                  "hover:bg-foreground/[0.06] flex h-8 w-full items-center gap-2 rounded-lg px-2 text-left text-[length:calc(13px*var(--lw-font-scale,1))] transition-colors outline-none",
                  defaultOption.active && "bg-foreground/[0.06] font-medium",
                )}
              >
                <span className="flex-1 truncate">Default</span>
                <HugeiconsIcon
                  icon={Tick02Icon}
                  className={cn(
                    "size-4 shrink-0",
                    defaultOption.active ? "text-foreground" : "invisible",
                  )}
                  strokeWidth={2}
                  aria-hidden="true"
                />
              </button>
            )}
            {efforts.map((step) => {
              const active = !defaultOption?.active && step === effort;
              return (
                <button
                  key={step}
                  type="button"
                  aria-current={active ? "true" : undefined}
                  onClick={() => {
                    if (!active) onPickEffort(step);
                  }}
                  className={cn(
                    "hover:bg-foreground/[0.06] flex h-8 w-full items-center gap-2 rounded-lg px-2 text-left text-[length:calc(13px*var(--lw-font-scale,1))] transition-colors outline-none",
                    active && "bg-foreground/[0.06] font-medium",
                  )}
                >
                  <span className="flex-1 truncate">{EFFORT_LABELS[step]}</span>
                  <HugeiconsIcon
                    icon={Tick02Icon}
                    className={cn(
                      "size-4 shrink-0",
                      active ? "text-foreground" : "invisible",
                    )}
                    strokeWidth={2}
                    aria-hidden="true"
                  />
                </button>
              );
            })}
            {effortSet && effort === "max" && (
              <span className="text-tone-amber bg-tone-amber/10 mt-1.5 flex h-6 items-center gap-1.5 self-start rounded-full px-2 text-[length:calc(11px*var(--lw-font-scale,1))] font-medium">
                <HugeiconsIcon
                  icon={Alert02Icon}
                  className="size-3.5 shrink-0"
                  strokeWidth={2}
                  aria-hidden="true"
                />
                3.5× or more usage
              </span>
            )}
          </>
        )}
      </div>
    </div>
  );
}

const SPEED_OPTIONS = [
  { value: "standard", label: "Standard" },
  { value: "fast", label: "Fast", icon: FlashIcon },
] as const;

/** Shared footer with Standard/Fast sliding SegmentedControl and optional account switcher. */
export function ModelSelectorFooter({
  showFast,
  isFast,
  onFastChange,
  account,
}: {
  showFast: boolean;
  isFast: boolean;
  onFastChange: (fast: boolean) => void;
  account: InstanceChoice | null;
}) {
  if (!showFast && !account) return null;

  return (
    <div
      className={cn(
        "flex flex-wrap items-center justify-between gap-2 border-t px-2.5 py-1.5",
        MODEL_SELECTOR_DIVIDER_BORDER,
      )}
    >
      {showFast && (
        <SegmentedControl
          label="Speed"
          value={isFast ? "fast" : "standard"}
          onChange={(next) => onFastChange(next === "fast")}
          options={SPEED_OPTIONS}
        />
      )}
      {account && (
        <div className="ml-auto min-w-0">
          <AccountSubmenu choice={account} />
        </div>
      )}
    </div>
  );
}

/**
 * 3-column model selector popover used by the composer, conductors, routines,
 * and proposals.
 */
export function ModelMenu({
  settings,
  agent = null,
  exclude: excludeProp = NO_AGENTS,
  onChange,
  disabled,
  side = "top",
  fast = true,
  auto,
  effortSet = true,
  className,
  open: openProp,
  onOpenChange: onOpenChangeProp,
  switchable = false,
  account = null,
}: {
  settings: ComposerSettings;
  agent?: ConversationAgent | null;
  exclude?: readonly ConversationAgent[];
  onChange: (next: Partial<ComposerSettings>) => void;
  disabled?: boolean;
  side?: "top" | "bottom";
  fast?: boolean;
  auto?: { active: boolean; onPick: () => void };
  effortSet?: boolean;
  className?: string;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  switchable?: boolean;
  account?: InstanceChoice | null;
}) {
  const all = useModels();
  const automatic = auto?.active ?? false;
  const name = automatic
    ? "Auto"
    : (modelName(settings.model) ?? (settings.model || "No model"));
  const crossing =
    switchable && agent ? handoffAgent(settings.model, agent) : null;
  const kind = crossing ?? agent ?? agentOfModel(settings.model);
  const efforts = modelEfforts(settings.model);
  const effort = effortFor(settings.model, settings.effort);
  const hasFast = modelHasFast(settings.model);
  const isFast = settings.fast && hasFast;
  const effortLabel = effortSet ? EFFORT_LABELS[effort] : "Default";
  const enabled = useEnabledHarnesses();
  const off = !automatic && !enabled[kind];

  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const open = openProp ?? uncontrolledOpen;
  const [query, setQuery] = useState("");
  const setOpen = (next: boolean) => {
    if (!next) setQuery("");
    if (onOpenChangeProp) onOpenChangeProp(next);
    else setUncontrolledOpen(next);
  };

  const effectiveAgent = switchable ? null : agent;
  const exclude = useMemo(() => {
    const disabledAgents = AGENTS.filter(
      (tab) => !enabled[tab] && tab !== effectiveAgent,
    );
    return disabledAgents.length
      ? [...excludeProp, ...disabledAgents]
      : excludeProp;
  }, [excludeProp, enabled, effectiveAgent]);

  const [only, setOnly] = useState<ConversationAgent | "favorites">(() => {
    if (effectiveAgent) return effectiveAgent;
    const of = agentOfModel(settings.model);
    return exclude.includes(of)
      ? (AGENTS.find((tab) => !exclude.includes(tab)) ?? of)
      : of;
  });

  const tabs = effectiveAgent
    ? [effectiveAgent]
    : AGENTS.filter((tab) => !exclude.includes(tab));

  const navigate = useNavigate();
  const favorites = usePreferences((state) => state.favoriteModels);
  const modelOrder = usePreferences((state) => state.modelOrder);

  const models = useMemo(
    () =>
      arrangeModels(
        all.filter((entry) => !exclude.includes(entry.agent)),
        modelOrder,
        favorites,
      ),
    [all, exclude, modelOrder, favorites],
  );

  const rootRef = useRef<HTMLDivElement>(null);

  const pickModel = (entry: AgentModel) => {
    const nextEffort = effortFor(entry.id, settings.effort);
    const loseFast = settings.fast && !modelHasFast(entry.id);
    onChange({
      model: entry.id,
      ...(nextEffort !== settings.effort ? { effort: nextEffort } : {}),
      ...(loseFast ? { fast: false } : {}),
    });
  };

  const showFast = fast && kind !== "opencode" && hasFast;

  const triggerButton = (
    <button
      type="button"
      disabled={disabled}
      aria-label={`Model: ${name}, effort ${effortLabel}${isFast ? ", fast" : ""}${crossing ? `, hands off to ${AGENT_LABELS[crossing]}` : ""}${account && !account.selected.isDefault ? `, ${accountName(account.selected)} account` : ""}${off ? `, unavailable: ${AGENT_LABELS[kind]} is turned off` : ""}`}
      className={cn(PILL, off && "text-muted-foreground", className)}
    >
      <ModelFace
        kind={automatic ? null : kind}
        name={name}
        effort={effortLabel}
      />
      {off && (
        <HugeiconsIcon
          icon={Alert02Icon}
          className="text-tone-amber size-3.5"
          strokeWidth={2}
          aria-hidden="true"
        />
      )}
      {effortSet && effort === "max" && (
        <HugeiconsIcon
          icon={Alert02Icon}
          className="text-tone-amber size-3.5"
          strokeWidth={2}
          aria-label="3.5× or more usage"
        />
      )}
      {isFast && (
        <HugeiconsIcon
          icon={FlashIcon}
          className="text-tone-amber size-3.5"
          strokeWidth={1.8}
          aria-hidden="true"
        />
      )}
      <HugeiconsIcon
        icon={ArrowDown01Icon}
        className="text-muted-foreground size-3.5"
        strokeWidth={2}
        aria-hidden="true"
      />
    </button>
  );

  return (
    <ModelSelectorPopover
      open={open}
      onOpenChange={setOpen}
      side={side}
      trigger={triggerButton}
      triggerTooltip={off ? harnessDisabledMessage(kind) : undefined}
      className="w-[min(36rem,calc(100vw-1.5rem))]"
    >
      {/* biome-ignore lint/a11y/noStaticElementInteractions: coordinates arrow-key navigation across the 3 columns */}
      <div
        ref={rootRef}
        onKeyDown={(event) => handleSelectorKeyDown(event, rootRef.current)}
        className="flex max-h-[min(28rem,var(--available-height))] flex-col"
      >
        <div className="flex min-h-0 flex-1">
          <ModelSelectorRail
            tabs={tabs}
            only={only}
            onSelect={setOnly}
            onGearClick={() => {
              setOpen(false);
              void navigate({ to: "/settings/harness" });
            }}
          />
          <ModelSelectorList
            query={query}
            onQueryChange={setQuery}
            models={models}
            selectedModel={settings.model}
            onPickModel={pickModel}
            only={only}
            effectiveAgent={effectiveAgent}
            switchable={switchable}
            auto={
              auto
                ? {
                    active: auto.active,
                    onPick: () => {
                      auto.onPick();
                      setOpen(false);
                    },
                  }
                : undefined
            }
          />
          <ModelSelectorEffort
            modelName={name}
            efforts={efforts}
            effort={effort}
            effortSet={effortSet}
            emptyText={automatic ? "Picked by tier" : undefined}
            onPickEffort={(step) => onChange({ effort: step })}
          />
        </div>
        <ModelSelectorFooter
          showFast={showFast}
          isFast={isFast}
          onFastChange={(next) => onChange({ fast: next })}
          account={account}
        />
      </div>
    </ModelSelectorPopover>
  );
}

/**
 * Shared 3-column catalog model picker (rail, search/list, and effort column,
 * without gear or footer), used by Settings project defaults and Jev tiers.
 */
export function CatalogModelPicker({
  model,
  effort,
  allowDefaultEffort = false,
  models: modelsProp,
  clearLabel,
  emptyEffortText = "Uses the harness default",
  ariaLabel,
  disabled,
  className,
  onPick,
  onPickEffort,
  respectHidden = true,
  ignoreDisabledHarnesses = false,
}: {
  model: string | null;
  effort?: Effort | null;
  allowDefaultEffort?: boolean;
  models?: readonly AgentModel[];
  clearLabel?: string;
  emptyEffortText?: string;
  ariaLabel: string;
  disabled?: boolean;
  className?: string;
  onPick: (entry: AgentModel | null) => void;
  onPickEffort?: (next: Effort | null) => void;
  respectHidden?: boolean;
  ignoreDisabledHarnesses?: boolean;
}) {
  const catalog = useModels();
  const enabled = useEnabledHarnesses();
  const favorites = usePreferences((state) => state.favoriteModels);
  const modelOrder = usePreferences((state) => state.modelOrder);

  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const exclude = useMemo(
    () =>
      ignoreDisabledHarnesses
        ? NO_AGENTS
        : AGENTS.filter((tab) => !enabled[tab]),
    [enabled, ignoreDisabledHarnesses],
  );
  const [only, setOnly] = useState<ConversationAgent | "favorites">(() => {
    const of = model ? agentOfModel(model) : "claude";
    return exclude.includes(of)
      ? (AGENTS.find((tab) => !exclude.includes(tab)) ?? of)
      : of;
  });
  const tabs = AGENTS.filter((tab) => !exclude.includes(tab));

  const models = useMemo(() => {
    const source = (modelsProp ?? catalog).filter(
      (entry) => !exclude.includes(entry.agent),
    );
    return arrangeModels(source, modelOrder, favorites);
  }, [modelsProp, catalog, exclude, modelOrder, favorites]);

  const label = model
    ? (models.find((m) => m.id === model)?.label ?? modelName(model) ?? model)
    : (clearLabel ?? "Select model");
  const kind = model ? agentOfModel(model) : null;
  const efforts = model ? modelEfforts(model) : [];
  const resolvedEffort =
    model && effort
      ? effortFor(model, effort)
      : model
        ? effortFor(model, "medium")
        : null;
  const effortLabel = !model
    ? null
    : efforts.length === 0
      ? null
      : allowDefaultEffort && effort === null
        ? "Default"
        : resolvedEffort
          ? EFFORT_LABELS[resolvedEffort]
          : null;
  const rootRef = useRef<HTMLDivElement>(null);

  return (
    <ModelSelectorPopover
      open={open}
      onOpenChange={(next) => {
        if (!next) setQuery("");
        setOpen(next);
      }}
      side="bottom"
      align="end"
      className="w-[min(36rem,calc(100vw-1.5rem))]"
      trigger={
        <button
          type="button"
          disabled={disabled}
          aria-label={ariaLabel}
          className={cn(
            "border-border bg-background hover:bg-foreground/[0.04] inline-flex h-8 min-w-44 items-center justify-between gap-2 rounded-lg border px-2.5 text-[length:calc(13px*var(--lw-font-scale,1))] transition-colors outline-none disabled:pointer-events-none disabled:opacity-50",
            className,
          )}
        >
          <span className="flex min-w-0 items-center gap-1.5">
            <ModelFace kind={kind} name={label} effort={effortLabel} />
          </span>
          <HugeiconsIcon
            icon={ArrowDown01Icon}
            className="text-muted-foreground size-3.5 shrink-0"
            strokeWidth={2}
            aria-hidden="true"
          />
        </button>
      }
    >
      {/* biome-ignore lint/a11y/noStaticElementInteractions: coordinates arrow-key navigation across the 3 columns */}
      <div
        ref={rootRef}
        onKeyDown={(event) => handleSelectorKeyDown(event, rootRef.current)}
        className="flex max-h-[min(28rem,var(--available-height))] flex-col"
      >
        <div className="flex min-h-0 flex-1">
          <ModelSelectorRail
            tabs={tabs}
            only={only}
            onSelect={setOnly}
            showGear={false}
          />
          <ModelSelectorList
            query={query}
            onQueryChange={setQuery}
            models={models}
            selectedModel={model ?? ""}
            onPickModel={(entry) => {
              onPick(entry);
            }}
            only={only}
            effectiveAgent={null}
            clearOption={
              clearLabel
                ? {
                    label: clearLabel,
                    active: !model,
                    onPick: () => {
                      onPick(null);
                    },
                  }
                : undefined
            }
            respectHidden={respectHidden}
          />
          <ModelSelectorEffort
            modelName={model ? label : "Default"}
            efforts={efforts}
            effort={
              allowDefaultEffort && effort === null ? null : resolvedEffort
            }
            effortSet={!allowDefaultEffort || effort !== null}
            emptyText={!model ? emptyEffortText : undefined}
            defaultOption={
              allowDefaultEffort && model && onPickEffort
                ? {
                    active: effort === null,
                    onPick: () => onPickEffort(null),
                  }
                : undefined
            }
            onPickEffort={(step) => onPickEffort?.(step)}
          />
        </div>
      </div>
    </ModelSelectorPopover>
  );
}
