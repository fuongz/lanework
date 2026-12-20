import {
  SelectContent,
  SelectItem,
} from "#/components/shared/navigation/select";
import { Select, SelectTrigger, SelectValue } from "#/components/ui/select";
import {
  INTERFACE_SCALES,
  type InterfaceScale,
  usePreferences,
} from "#/stores/preferences";

const LABEL: Record<InterfaceScale, string> = {
  0.9: "90%",
  1: "100%",
  1.1: "110%",
  1.25: "125%",
};

/**
 * Fixed interface scale presets (`90%`, `100%`, `110%`, `125%`) as a Select
 * dropdown matching `FontPicker` and the other rows in Appearance.
 */
export function InterfaceScaleToggle() {
  const interfaceScale = usePreferences((state) => state.interfaceScale);
  const setInterfaceScale = usePreferences((state) => state.setInterfaceScale);

  const handleChange = (value: string | null) => {
    const parsed = Number(value) as InterfaceScale;
    if ((INTERFACE_SCALES as readonly number[]).includes(parsed)) {
      setInterfaceScale(parsed);
    }
  };

  return (
    <Select value={String(interfaceScale)} onValueChange={handleChange}>
      <SelectTrigger aria-label="Interface scale" className="w-28 tabular-nums">
        <SelectValue>
          {(value: string) => LABEL[Number(value) as InterfaceScale] ?? "100%"}
        </SelectValue>
      </SelectTrigger>
      <SelectContent alignItemWithTrigger={false}>
        {INTERFACE_SCALES.map((scale) => (
          <SelectItem
            key={scale}
            value={String(scale)}
            className="tabular-nums"
          >
            {LABEL[scale]}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
