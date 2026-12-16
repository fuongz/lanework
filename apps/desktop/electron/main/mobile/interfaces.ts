// What the interface watcher does on each look (BE-43, plan 2.4): the
// gateway polls every 10 s and on wake or unlock, resolves the saved
// interface again (`bind.ts`) and compares it with what it is bound to.
//
// - The interface vanished or lost its address: stop listening (every socket
//   closes with 1001), audit `interface_changed`, and say why in the status
//   (`no-interface` / `interface-missing`, or `no-lan` in automatic mode).
// - Its address changed: stop, audit, bind the new address.
// - It came back: bind again. The watcher keeps running while the gateway is
//   on, so this needs nothing from the person.
//
// NOTE: Pure, so the rule is unit-tested; `index.ts` carries it out.
import type { Binding } from "./bind";

/** What the listener is bound to now, or null when it is not listening. */
export interface BoundTo {
  name: string | null;
  host: string;
}

export type WatchStep =
  /** Bound to the address the setting resolves to: nothing to do. */
  | { kind: "stay" }
  /** Bound, but the interface is gone or has no usable address: close, then report. */
  | { kind: "stop"; reason: Extract<Binding, { ok: false }>["reason"] }
  /** Not bound, and nothing to bind: report (again) why. */
  | { kind: "wait"; reason: Extract<Binding, { ok: false }>["reason"] }
  /** Bound elsewhere (address or interface changed): close, then bind `choice`. */
  | { kind: "move"; choice: Extract<Binding, { ok: true }>["choice"] }
  /** Not bound and there is an address: bind it (first start, or it came back). */
  | { kind: "bind"; choice: Extract<Binding, { ok: true }>["choice"] };

export function watchStep(bound: BoundTo | null, binding: Binding): WatchStep {
  if (!binding.ok)
    return bound
      ? { kind: "stop", reason: binding.reason }
      : { kind: "wait", reason: binding.reason };
  const { choice } = binding;
  if (!bound) return { kind: "bind", choice };
  if (bound.host === choice.address && bound.name === choice.name)
    return { kind: "stay" };
  return { kind: "move", choice };
}
