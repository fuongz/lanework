// What Settings does with paired devices (BE-40): list them, revoke one or
// all, change the projects one may see.
//
// NOTE: Revoke is immediate and in this order, in one synchronous section:
// `revoked_at` is set, the device's tickets are deleted, its socket is closed
// with 4403, then one audit row is written. The mint and the upgrade both
// check `revoked_at` themselves, so a ticket or proof already in flight dies
// at its next check.
import { MOBILE_CLOSE_CODES } from "@lanework/contracts";
import type { MobileDevice } from "../../../shared/mobile-settings";
import { menuBarProjects } from "../projects/session";
import { recordAudit } from "./audit";
import {
  clearDeviceTickets,
  type DeviceRecord,
  getDevice,
  listDevices,
  markRevoked,
  setProjects,
  setSendNeedsApproval,
} from "./devices-store";
import { thumbprintOf } from "./proof";
import type { SocketRegistry } from "./server";

const PROJECTS_MAX = 200;
const DEVICE_ID = /^[A-Za-z0-9_-]{22}$/;

/** A device as Settings reads it: no key, a `connected` flag. */
export function deviceOf(
  device: DeviceRecord,
  registry: SocketRegistry,
): MobileDevice {
  return {
    id: device.id,
    name: device.name,
    scopes: device.scopes,
    projects: device.projects,
    createdAt: device.createdAt,
    lastSeenAt: device.lastSeenAt,
    lastIp: device.lastIp,
    connected: registry.has(device.id) ? 1 : 0,
    sendNeedsApproval: device.sendNeedsApproval,
  };
}

export function deviceList(registry: SocketRegistry): MobileDevice[] {
  return listDevices().map((device) => deviceOf(device, registry));
}

/**
 * Revoke one device, from Settings on the Mac or by the phone itself
 * (`device.revoke`, BE-45/D1). The audit row says which.
 *
 * @returns false when it is unknown or already revoked.
 */
export function revokeDevice(
  registry: SocketRegistry,
  id: string,
  by: "mac" | "phone" = "mac",
  now = Date.now(),
): boolean {
  if (!markRevoked(id, now)) return false;
  clearDeviceTickets(id);
  registry.closeDevice(id, MOBILE_CLOSE_CODES.revoked, "revoked");
  recordAudit({
    kind: "device_revoked",
    deviceId: id,
    ...(by === "phone" ? { detail: JSON.stringify({ by }) } : {}),
  });
  return true;
}

/** The active device paired with the key of this thumbprint (BE-45/D3). */
export function deviceByThumbprint(thumbprint: string): DeviceRecord | null {
  return (
    listDevices().find((device) => thumbprintOf(device.key) === thumbprint) ??
    null
  );
}

/**
 * A device was paired again in place (BE-45/D3): what its old pairing left
 * open goes. Its tickets are deleted and a socket still up closes with 4409,
 * as a newer socket of the same device does. The pairing's own audit row
 says it replaced the row.
 */
export function endOldPairing(registry: SocketRegistry, id: string): void {
  clearDeviceTickets(id);
  registry.closeDevice(id, MOBILE_CLOSE_CODES.replaced, "replaced");
}

/** Revoke every device that is not revoked yet. */
export function revokeAll(registry: SocketRegistry): void {
  for (const device of listDevices()) revokeDevice(registry, device.id);
}

/** A device id from IPC, or an error. */
export function checkDeviceId(value: unknown): string {
  if (typeof value !== "string" || !DEVICE_ID.test(value))
    throw new Error("A device id is required.");
  return value;
}

/**
 * Project keys from IPC, each one a project this app knows, as the key the
 * gateway stores (`Project.id`, else its slug). Duplicates collapse.
 *
 * @throws When the value is not a list of strings, is too long, or names a
 *   project that is not on this machine.
 */
export async function checkProjects(value: unknown): Promise<string[]> {
  if (!Array.isArray(value) || value.length > PROJECTS_MAX)
    throw new Error("A list of projects is required.");
  const asked = new Set<string>();
  for (const item of value) {
    if (typeof item !== "string" || item.length === 0 || item.length > 200)
      throw new Error("A list of projects is required.");
    asked.add(item);
  }
  if (asked.size === 0) return [];
  const known = new Map<string, string>();
  for (const project of await menuBarProjects()) {
    const key = project.id ?? project.slug;
    known.set(key, key);
    known.set(project.slug, key);
  }
  const keys = new Set<string>();
  for (const item of asked) {
    const key = known.get(item);
    if (!key) throw new Error("That project is not on this machine.");
    keys.add(key);
  }
  return [...keys];
}

/** Replace the projects of device `id`. */
/** Turn the device's "Sending requires approval on the Mac" switch on or off. */
export function changeSendApproval(
  registry: SocketRegistry,
  id: string,
  on: boolean,
): MobileDevice {
  if (!setSendNeedsApproval(id, on))
    throw new Error("That device is not paired.");
  recordAudit({
    kind: "device_send_approval",
    deviceId: id,
    detail: JSON.stringify({ on }),
  });
  const device = getDevice(id);
  if (!device) throw new Error("That device is not paired.");
  return deviceOf(device, registry);
}

export function changeProjects(
  registry: SocketRegistry,
  id: string,
  projects: readonly string[],
): MobileDevice {
  if (!setProjects(id, projects)) throw new Error("That device is not paired.");
  const device = getDevice(id);
  if (!device) throw new Error("That device is not paired.");
  return deviceOf(device, registry);
}
