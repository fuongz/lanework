import { useCallback, useEffect } from "react";
import {
  ensureBroadcastInitialized,
  useBroadcastStore,
} from "#/stores/broadcast";
import { mask } from "../../shared/broadcast";

/**
 * FE-247: Broadcast mode state and render-time text masking helper.
 *
 * Returns `{ enabled, toggle, setEnabled, maskText }`. When `enabled` is
 * false, `maskText` returns its input unchanged.
 */
export function useBroadcast() {
  const enabled = useBroadcastStore((state) => state.enabled);
  const context = useBroadcastStore((state) => state.context);
  const toggle = useBroadcastStore((state) => state.toggle);
  const setEnabled = useBroadcastStore((state) => state.setEnabled);

  useEffect(() => {
    ensureBroadcastInitialized();
  }, []);

  const maskText = useCallback(
    (text: string): string => (enabled ? mask(text, context) : text),
    [enabled, context],
  );

  return { enabled, toggle, setEnabled, maskText };
}
