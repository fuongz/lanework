import { Add01Icon, Cancel01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useState } from "react";
import { SettingsCard } from "#/components/shared/settings/settings-page";
import { Button } from "#/components/ui/button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "#/components/ui/empty";
import { Input } from "#/components/ui/input";

/**
 * Editable list of Claude Code permission rules inside a settings card:
 * rules list (or an empty state) above a mono input and add button.
 */
export function ToolRulesCard({
  rules,
  onChange,
  addLabel,
  emptyDescription,
  placeholder,
  listLabel = "Tool rules",
  inputLabel = "New rule",
  maxRules,
  maxLength,
}: {
  rules: string[];
  onChange: (rules: string[]) => void;
  addLabel: string;
  emptyDescription: string;
  placeholder: string;
  listLabel?: string;
  inputLabel?: string;
  maxRules?: number;
  maxLength?: number;
}) {
  const [rule, setRule] = useState("");
  const full = maxRules !== undefined && rules.length >= maxRules;
  const next = rule.trim();
  const canAdd = !!next && !full && !rules.includes(next);

  const add = () => {
    if (!canAdd) return;
    onChange([...rules, next]);
    setRule("");
  };

  return (
    <SettingsCard>
      {rules.length ? (
        <ul
          aria-label={listLabel}
          className="divide-border flex flex-col divide-y"
        >
          {rules.map((entry, index) => (
            <li
              key={entry}
              className="group flex items-center gap-2.5 px-3.5 py-2"
            >
              <span className="min-w-0 flex-1 truncate font-mono text-xs">
                {entry}
              </span>
              <button
                type="button"
                aria-label={`Remove ${entry}`}
                onClick={() => onChange(rules.filter((_, at) => at !== index))}
                className="text-muted-foreground hover:text-foreground focus-visible:ring-ring/30 grid size-6 shrink-0 place-items-center rounded-md opacity-0 transition-opacity outline-none group-hover:opacity-100 focus-visible:opacity-100 focus-visible:ring-2"
              >
                <HugeiconsIcon
                  icon={Cancel01Icon}
                  className="size-3.5"
                  strokeWidth={1.5}
                  aria-hidden="true"
                />
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <Empty className="px-4 py-6">
          <EmptyHeader>
            <EmptyTitle>No rules yet</EmptyTitle>
            <EmptyDescription>{emptyDescription}</EmptyDescription>
          </EmptyHeader>
        </Empty>
      )}
      <div className="flex items-center gap-2 px-3.5 py-2.5">
        <Input
          aria-label={inputLabel}
          placeholder={placeholder}
          value={rule}
          maxLength={maxLength}
          disabled={full}
          onChange={(event) => setRule(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              add();
            }
          }}
          className="flex-1 font-mono"
        />
        <Button
          variant="outline"
          type="button"
          disabled={!canAdd}
          onClick={add}
        >
          <HugeiconsIcon icon={Add01Icon} strokeWidth={1.5} aria-hidden />
          {addLabel}
        </Button>
      </div>
    </SettingsCard>
  );
}
