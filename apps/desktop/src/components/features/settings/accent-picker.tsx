import { Tick02Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { type ReactElement, useEffect, useRef, useState } from "react";
import { Button } from "#/components/ui/button";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  InputGroupText,
} from "#/components/ui/input-group";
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
import { ACCENT_PRESETS, isLightHex, readAccent } from "#/lib/accent";
import { cn } from "#/lib/utils";
import { usePreferences } from "#/stores/preferences";

const SWATCH =
  "relative grid size-6 shrink-0 place-items-center rounded-full outline-none transition-shadow duration-150 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background motion-reduce:transition-none";

/** The ring round the chosen swatch, a gap of the page between. */
const CHOSEN = "ring-2 ring-foreground/70 ring-offset-2 ring-offset-background";

function Tip({ label, children }: { label: string; children: ReactElement }) {
  return (
    <Tooltip>
      <TooltipTrigger render={children} />
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

/** A tick drawn in white on a dark swatch, in ink on a light one. */
function Tick({ dark = false }: { dark?: boolean }) {
  return (
    <HugeiconsIcon
      icon={Tick02Icon}
      strokeWidth={2.5}
      aria-hidden="true"
      className={cn(
        "size-3.5",
        dark
          ? "text-neutral-900"
          : "text-white drop-shadow-[0_0_1px_rgb(0_0_0/0.6)]",
      )}
    />
  );
}

const DEFAULT_CUSTOM = ACCENT_PRESETS[0].swatch;
const CUSTOM_SWATCH_BG =
  "conic-gradient(from 90deg, #ef4444, #f59e0b, #22c55e, #06b6d4, #3b82f6, #8b5cf6, #ec4899, #ef4444)";
const SHORT_HEX_PATTERN = /^[0-9a-f]{3}$/;

/** Parses a 3- or 6-digit hex string (with or without `#`) into `#rrggbb`. */
function parseHexInput(raw: string): string | null {
  const cleaned = raw.trim().replace(/^#+/, "").toLowerCase();
  if (SHORT_HEX_PATTERN.test(cleaned)) {
    const [r, g, b] = cleaned;
    return `#${r}${r}${g}${g}${b}${b}`;
  }
  return readAccent(`#${cleaned}`);
}

const formatHexBody = (hex: string) => hex.replace(/^#/, "").toUpperCase();

/**
 * The accent colour (FE-143): Lanework's orange, the presets beside it, and a
 * custom hex picker in a popover. "Reset" shows once the accent is not the
 * default.
 */
export function AccentPicker() {
  const accent = usePreferences((state) => state.accent);
  const setAccent = usePreferences((state) => state.setAccent);
  const [open, setOpen] = useState(false);
  const [hexInput, setHexInput] = useState(() =>
    formatHexBody(accent ?? DEFAULT_CUSTOM),
  );
  const [invalid, setInvalid] = useState(false);
  const colorInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) {
      setHexInput(formatHexBody(accent ?? DEFAULT_CUSTOM));
      setInvalid(false);
    }
  }, [accent, open]);

  const isPreset =
    accent === null || ACCENT_PRESETS.some((preset) => preset.value === accent);
  const isCustom = accent !== null && !isPreset;
  const colorValue = parseHexInput(hexInput) ?? accent ?? DEFAULT_CUSTOM;

  const commitHex = () => {
    const parsed = parseHexInput(hexInput);
    if (!parsed) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    setAccent(parsed);
    setHexInput(formatHexBody(parsed));
  };

  return (
    <div className="flex items-center gap-3">
      {accent !== null && (
        <Button
          size="sm"
          variant="ghost"
          onClick={() => setAccent(null)}
          className="text-muted-foreground h-7 rounded-lg px-2 text-[length:calc(12px*var(--lw-font-scale,1))]"
        >
          Reset
        </Button>
      )}
      <fieldset
        aria-label="Accent colour"
        className="m-0 flex min-w-0 items-center gap-2.5 border-0 p-0"
      >
        {ACCENT_PRESETS.map((preset) => {
          const chosen = preset.value === accent;
          return (
            <Tip key={preset.name} label={preset.name}>
              <button
                type="button"
                aria-pressed={chosen}
                aria-label={preset.name}
                onClick={() => setAccent(preset.value)}
                className={cn(SWATCH, chosen && CHOSEN)}
                style={{ backgroundColor: preset.swatch }}
              >
                {chosen && <Tick />}
              </button>
            </Tip>
          );
        })}
        <Popover
          open={open}
          onOpenChange={(next) => {
            setOpen(next);
            if (next) {
              setHexInput(formatHexBody(accent ?? DEFAULT_CUSTOM));
              setInvalid(false);
            }
          }}
        >
          <Tooltip>
            <TooltipTrigger
              render={
                <PopoverTrigger
                  aria-label={isCustom ? `Custom (${accent})` : "Custom"}
                  aria-pressed={isCustom}
                  className={cn(
                    SWATCH,
                    isCustom && CHOSEN,
                    isCustom &&
                      isLightHex(accent) &&
                      "ring-offset-background border border-foreground/15",
                  )}
                  style={
                    isCustom
                      ? { backgroundColor: accent }
                      : { backgroundImage: CUSTOM_SWATCH_BG }
                  }
                >
                  {isCustom && <Tick dark={isLightHex(accent)} />}
                </PopoverTrigger>
              }
            />
            <TooltipContent>Custom</TooltipContent>
          </Tooltip>
          <PopoverContent
            align="end"
            sideOffset={8}
            className="w-56 gap-2.5 p-3"
          >
            <p className="text-xs font-medium text-foreground">Custom colour</p>
            <InputGroup className="h-8 rounded-full">
              <InputGroupAddon
                align="inline-start"
                className="gap-1.5 pl-1.5 has-[>button]:ml-0"
              >
                <button
                  type="button"
                  aria-label="Pick custom colour"
                  onClick={() => colorInputRef.current?.click()}
                  className="size-5 shrink-0 cursor-pointer rounded-[6px] border border-foreground/15 outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  style={{ backgroundColor: colorValue }}
                />
                <input
                  ref={colorInputRef}
                  type="color"
                  tabIndex={-1}
                  aria-hidden="true"
                  value={colorValue}
                  onChange={(event) => {
                    const next = event.target.value.toLowerCase();
                    setInvalid(false);
                    setHexInput(formatHexBody(next));
                    setAccent(next);
                  }}
                  className="sr-only"
                />
                <InputGroupText className="font-mono select-none">
                  #
                </InputGroupText>
              </InputGroupAddon>
              <InputGroupInput
                type="text"
                aria-label="Hex colour"
                aria-invalid={invalid}
                value={hexInput}
                placeholder={formatHexBody(DEFAULT_CUSTOM)}
                maxLength={7}
                spellCheck={false}
                className="h-8 pr-3 pl-0.5 font-mono uppercase tabular-nums"
                onChange={(event) => {
                  setHexInput(event.target.value.replace(/^#+/, ""));
                  setInvalid(false);
                }}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    commitHex();
                  }
                }}
                onBlur={commitHex}
              />
            </InputGroup>
          </PopoverContent>
        </Popover>
      </fieldset>
    </div>
  );
}
