// Run with `bun test ./electron/main/mobile/bind.test.ts` from apps/desktop.
// Which interface the gateway binds (BE-39): LAN by default, from the default
// route; Tailscale only by name.
import assert from "node:assert/strict";
import { test } from "node:test";
import { listInterfaces, type NetInterfaces, resolveBinding } from "./bind";
import { parseDarwinRoute, parseLinuxRoute } from "./route";

const v4 = (address: string) => ({ address, family: "IPv4", internal: false });

const nets: NetInterfaces = {
  lo0: [{ address: "127.0.0.1", family: "IPv4", internal: true }],
  en0: [v4("192.168.1.20")],
  utun6: [v4("100.107.240.13")],
  bridge100: [v4("192.168.64.1")],
};

test("the default is the default route's LAN interface", () => {
  const binding = resolveBinding(null, nets, "en0");
  assert.deepEqual(binding, {
    ok: true,
    choice: { name: "en0", kind: "lan", address: "192.168.1.20" },
  });
});

test("a default route through a tunnel or a bridge is no default", () => {
  assert.deepEqual(resolveBinding(null, nets, "utun6"), {
    ok: false,
    reason: "no-lan",
  });
  assert.deepEqual(resolveBinding(null, nets, "bridge100"), {
    ok: false,
    reason: "no-lan",
  });
  assert.deepEqual(resolveBinding(null, nets, null), {
    ok: false,
    reason: "no-lan",
  });
});

test("Tailscale is bound when picked by name", () => {
  const binding = resolveBinding("utun6", nets, "en0");
  assert.equal(binding.ok && binding.choice.kind, "tailscale");
});

test("the list puts LAN first and never a loopback or wildcard", () => {
  const names = listInterfaces(nets).map(({ name }) => name);
  assert.deepEqual(names, ["bridge100", "en0", "utun6"]);
});

test("route output is parsed on macOS and Linux", () => {
  assert.equal(
    parseDarwinRoute(
      "   route to: default\ndestination: default\n  interface: en0\n",
    ),
    "en0",
  );
  assert.equal(parseDarwinRoute("route: writing to routing socket"), null);
  const table = [
    "Iface\tDestination\tGateway\tFlags\tRefCnt\tUse\tMetric\tMask",
    "wlan0\t00000000\t0101A8C0\t0003\t0\t0\t600\t00000000",
    "eth0\t00000000\t0101A8C0\t0003\t0\t0\t100\t00000000",
    "eth0\t0001A8C0\t00000000\t0001\t0\t0\t100\t00FFFFFF",
  ].join("\n");
  assert.equal(parseLinuxRoute(table), "eth0");
});
