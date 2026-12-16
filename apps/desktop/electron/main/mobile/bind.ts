// Which address the mobile gateway may bind (BE-39). Pure: it reads a
// snapshot of `os.networkInterfaces()` and decides, so it needs no Electron.
//
// NOTE: Only a Tailscale address (100.64.0.0/10, fd7a:115c:a1e0::/48) or a
// private IPv4 LAN address (RFC 1918) is eligible. Loopback, link-local,
// public and wildcard addresses are never bound, even when asked for by name:
// the gateway is the first listener of this app that other machines can reach.
import { isIP } from "node:net";
import type {
  MobileGatewayReason,
  MobileInterfaceChoice,
} from "../../../shared/mobile-settings";

/** The shape of one `os.networkInterfaces()` entry that this file reads. */
export interface NetAddress {
  address: string;
  family: string | number;
  internal: boolean;
}

export type NetInterfaces = Record<string, NetAddress[] | undefined>;

/** An address's class, or null when it is never bound. */
export function kindOf(address: string): MobileInterfaceChoice["kind"] | null {
  const version = isIP(address);
  if (version === 4) {
    const [a, b] = address.split(".").map(Number) as [number, number];
    if (a === 100 && b >= 64 && b <= 127) return "tailscale";
    if (a === 10) return "lan";
    if (a === 172 && b >= 16 && b <= 31) return "lan";
    if (a === 192 && b === 168) return "lan";
    return null;
  }
  if (version === 6) {
    // A LAN is IPv4 only here; v6 counts only as Tailscale's own range.
    return address.toLowerCase().startsWith("fd7a:115c:a1e0:")
      ? "tailscale"
      : null;
  }
  return null;
}

/** Whether `address` is one `listen` may be given. */
export function isBindable(address: string): boolean {
  return kindOf(address) !== null;
}

/**
 * Every interface with an eligible address, one entry each, IPv4 first.
 *
 * Sorted LAN before Tailscale, then by name, so the list reads the same on
 * every call.
 */
export function listInterfaces(nets: NetInterfaces): MobileInterfaceChoice[] {
  const choices: MobileInterfaceChoice[] = [];
  for (const [name, addresses] of Object.entries(nets)) {
    const eligible = (addresses ?? [])
      .filter(({ internal, address }) => !internal && isBindable(address))
      .sort((a, b) => isIP(a.address) - isIP(b.address));
    const first = eligible[0];
    if (!first) continue;
    const kind = kindOf(first.address);
    if (kind) choices.push({ name, kind, address: first.address });
  }
  return choices.sort(
    (a, b) =>
      Number(a.kind === "tailscale") - Number(b.kind === "tailscale") ||
      a.name.localeCompare(b.name),
  );
}

export type Binding =
  | { ok: true; choice: MobileInterfaceChoice }
  | {
      ok: false;
      reason: Extract<MobileGatewayReason, "no-lan" | "interface-missing">;
    };

/**
 * Interface names that are never the automatic choice: tunnels (Tailscale's
 * utun among them), loopback, bridges, and VM or container links. They stay
 * in the list for the person to pick by hand.
 */
const NOT_PRIMARY =
  /^(utun|tun|tap|lo|bridge|br-|virbr|vmnet|vboxnet|docker|veth|awdl|llw|anpi|gif|stf|ipsec|ppp|wg|tailscale|zt)/i;

/**
 * The automatic choice: the default route's interface, when it is a LAN one
 * and not a tunnel, bridge or virtual link. Null otherwise.
 */
export function primaryLan(
  choices: MobileInterfaceChoice[],
  primary: string | null,
): MobileInterfaceChoice | null {
  if (!primary || NOT_PRIMARY.test(primary)) return null;
  return (
    choices.find(({ name, kind }) => name === primary && kind === "lan") ?? null
  );
}

/**
 * The interface to bind: the saved name, or the default route's LAN
 * interface when none is saved. `primary` is that route's interface name.
 *
 * NOTE: A saved interface that has no address is not replaced by another one.
 * Falling back would move a listener onto a network the person never chose.
 * LAN is the default because not everyone runs Tailscale (changed by the user
 * 2026-12-16); Tailscale is picked by name.
 */
export function resolveBinding(
  saved: string | null,
  nets: NetInterfaces,
  primary: string | null,
): Binding {
  const choices = listInterfaces(nets);
  if (saved === null) {
    const lan = primaryLan(choices, primary);
    return lan ? { ok: true, choice: lan } : { ok: false, reason: "no-lan" };
  }
  const named = choices.find(({ name }) => name === saved);
  return named
    ? { ok: true, choice: named }
    : { ok: false, reason: "interface-missing" };
}

/**
 * Throw unless `host` may be bound: a wildcard or any other address outside
 * {@link kindOf}'s classes never reaches `listen`.
 */
export function assertBindable(host: string): void {
  if (!isBindable(host)) throw new Error("Refusing to bind this address");
}
