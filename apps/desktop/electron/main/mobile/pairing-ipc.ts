// The Settings → Mobile channels for pairing and devices (BE-40). The renderer
// is the trusted sender (`handle()` checks it); every argument is still
// checked here, because main never trusts a payload's shape.
import type {
  MobileDevice,
  MobileHeldSend,
  MobilePairingStartResult,
  MobilePairingState,
} from "../../../shared/mobile-settings";
import { mobileChannels } from "../../../shared/mobile-settings";
import { handle } from "../ipc";
import {
  changeProjects,
  changeSendApproval,
  checkDeviceId,
  checkProjects,
  deviceList,
  revokeAll,
  revokeDevice,
} from "./devices";
import type { Pairing } from "./pairing";
import { qrDataUrl } from "./qr";
import type { SocketRegistry } from "./server";

export interface PairingIpcDeps {
  pairing: Pairing;
  registry: SocketRegistry;
  /** Called after a revoke, so Settings hears of it. */
  changed: () => void;
  /** A device, or every device (null), was revoked: its held prompts die. */
  revoked: (id: string | null) => void;
  heldSends: () => MobileHeldSend[];
  answerHeldSend: (id: string, decision: "allow" | "deny") => Promise<boolean>;
  /** Where a phone reaches the gateway now, or null while it is not listening. */
  endpoint: () => {
    host: string;
    port: number;
    pin: string;
    desktopId: string;
  } | null;
}

/** Register the pairing and device channels. */
export function registerPairingIpc(
  devUrl: string | undefined,
  deps: PairingIpcDeps,
): void {
  const { pairing, registry } = deps;
  const noArgs = (args: unknown[]): void => {
    if (args.length) throw new Error("This operation takes no arguments");
  };

  handle(
    mobileChannels.startPairing,
    devUrl,
    (args): MobilePairingStartResult => {
      const [options] = args;
      if (args.length > 1) throw new Error("Too many arguments");
      let confirmSas = true;
      if (options !== undefined && options !== null) {
        if (typeof options !== "object" || Array.isArray(options))
          throw new Error("Pairing options are required.");
        const value = (options as { confirmSas?: unknown }).confirmSas;
        if (value !== undefined && typeof value !== "boolean")
          throw new Error("confirmSas is true or false.");
        confirmSas = value !== false;
      }
      const endpoint = deps.endpoint();
      if (!endpoint) return { ok: false, reason: "gateway-off" };
      const opened = pairing.open({
        host: endpoint.host,
        port: endpoint.port,
        pin: endpoint.pin,
        desktopId: endpoint.desktopId,
        confirmSas,
      });
      if (!opened.ok) return opened;
      return {
        ok: true,
        url: opened.url,
        qr: qrDataUrl(opened.url),
        codeId: opened.codeId,
        expiresAt: opened.expiresAt,
        confirmSas,
      };
    },
  );

  handle(mobileChannels.cancelPairing, devUrl, (args): MobilePairingState => {
    noArgs(args);
    pairing.close("cancelled");
    return pairing.state();
  });

  handle(mobileChannels.pending, devUrl, (args): MobilePairingState => {
    noArgs(args);
    return pairing.state();
  });

  handle(
    mobileChannels.answerPairing,
    devUrl,
    async (args): Promise<MobilePairingState> => {
      const [decision, projects] = args;
      if (args.length !== 2 || (decision !== "allow" && decision !== "deny"))
        throw new Error("Allow or deny, and a list of projects, are required.");
      const keys = decision === "allow" ? await checkProjects(projects) : [];
      if (!pairing.answer(decision, keys))
        throw new Error("No pairing request is waiting.");
      return pairing.state();
    },
  );

  handle(mobileChannels.listDevices, devUrl, (args): MobileDevice[] => {
    noArgs(args);
    return deviceList(registry);
  });

  handle(mobileChannels.revokeDevice, devUrl, (args): MobileDevice[] => {
    if (args.length !== 1) throw new Error("A device id is required.");
    const id = checkDeviceId(args[0]);
    revokeDevice(registry, id);
    deps.revoked(id);
    deps.changed();
    return deviceList(registry);
  });

  handle(mobileChannels.revokeAll, devUrl, (args): MobileDevice[] => {
    noArgs(args);
    revokeAll(registry);
    deps.revoked(null);
    deps.changed();
    return deviceList(registry);
  });

  handle(
    mobileChannels.setDeviceProjects,
    devUrl,
    async (args): Promise<MobileDevice> => {
      if (args.length !== 2)
        throw new Error("A device id and projects are required.");
      const id = checkDeviceId(args[0]);
      return changeProjects(registry, id, await checkProjects(args[1]));
    },
  );

  handle(mobileChannels.setDeviceSendApproval, devUrl, (args): MobileDevice => {
    const [id, on] = args;
    if (args.length !== 2 || typeof on !== "boolean")
      throw new Error("A device id and true or false are required.");
    const device = changeSendApproval(registry, checkDeviceId(id), on);
    deps.changed();
    return device;
  });

  handle(mobileChannels.heldSends, devUrl, (args): MobileHeldSend[] => {
    noArgs(args);
    return deps.heldSends();
  });

  handle(
    mobileChannels.answerHeldSend,
    devUrl,
    async (args): Promise<MobileHeldSend[]> => {
      const [id, decision] = args;
      if (
        args.length !== 2 ||
        typeof id !== "string" ||
        id.length === 0 ||
        id.length > 64 ||
        (decision !== "allow" && decision !== "deny")
      )
        throw new Error("A held prompt and allow or deny are required.");
      if (!(await deps.answerHeldSend(id, decision)))
        throw new Error("That prompt is not waiting any more.");
      return deps.heldSends();
    },
  );
}
