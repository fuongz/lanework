// Both money tables keep the same thing: which agent groups are open.
import { useState } from "react";

/**
 * A set of keys and a toggle: the expanded rows of the reports' tables.
 */
export function useToggleSet<K>(): [Set<K>, (key: K) => void] {
  const [set, setSet] = useState<Set<K>>(() => new Set());
  const toggle = (key: K) =>
    setSet((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  return [set, toggle];
}
