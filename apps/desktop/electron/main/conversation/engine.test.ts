// Run with `bun test apps/desktop/electron/main/conversation/engine.test.ts`.
//
// BE-44: a send written while a turn runs becomes the next turn. When its
// replay came in the same millisecond as the `result`, the settle timer read
// it as nothing queued, cleared the queue and dropped the new turn's card.
// A slash command the CLI never replays must still end the work (V3).

import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { ConversationEvent } from "../../../shared/conversation";
import type { Outgoing } from "./queue";

// The engine reaches main modules that import Electron at load; none of it
// runs here. `bun:test` has no types in this repo, hence the cast.
const { mock } = (await import("bun:test" as string)) as {
  mock: { module: (name: string, load: () => unknown) => void };
};
const inert: object = new Proxy(function inert() {}, {
  get: (_target, key) => (key === "then" ? undefined : inert),
  apply: () => inert,
  construct: () => inert,
});
mock.module("electron", () => ({
  app: inert,
  BrowserWindow: inert,
  dialog: inert,
  ipcMain: inert,
  Menu: inert,
  nativeImage: inert,
  net: inert,
  Notification: inert,
  powerMonitor: inert,
  protocol: inert,
  safeStorage: inert,
  session: inert,
  shell: inert,
  Tray: inert,
  default: inert,
}));
const { Engine } = await import("./engine");

/** A beat past the engine's settle grace (`SETTLE_MS`, 2.5 s). */
const PAST_SETTLE_MS = 2800;

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

function engineWithQueuedSend() {
  const events: ConversationEvent[] = [];
  const engine = new Engine("project-1", "conversation-1", "/tmp/be44", {
    cli: async () => {
      throw new Error("no CLI in this test");
    },
    emit: (event) => events.push(event),
    terminalOn: async () => null,
    killTerminal: async () => {},
    remember: () => {},
  });
  // A turn running, with a second send written to the CLI and not taken in.
  engine.busy = true;
  engine.posted = true;
  engine.inflight = [{ text: "second" } as unknown as Outgoing];
  return { engine, events };
}

const result = { type: "result", subtype: "success", result: "done" };
const replay = {
  type: "user",
  isReplay: true,
  message: { role: "user", content: "second" },
};
const ask = {
  type: "control_request",
  request_id: "ask-2",
  request: {
    subtype: "can_use_tool",
    tool_name: "AskUserQuestion",
    input: {
      questions: [
        {
          question: "Which one?",
          header: "Pick",
          multiSelect: false,
          options: [
            { label: "A", description: "a" },
            { label: "B", description: "b" },
          ],
        },
      ],
    },
  },
};

function dropped(events: ConversationEvent[], id: string): boolean {
  return events.some(
    (event) =>
      event.type === "permission-done" && (event as { id?: unknown }).id === id,
  );
}

describe("settle after a result with sends queued (BE-44)", () => {
  test("V1: a replay in the same millisecond as the result keeps the work and its card", async () => {
    const { engine, events } = engineWithQueuedSend();
    engine.handle(result);
    engine.handle(replay);
    engine.handle(ask);
    assert.equal(engine.permissions.has("ask-2"), true);
    await wait(PAST_SETTLE_MS);
    assert.equal(engine.busy, true);
    assert.equal(engine.state().state, "running");
    assert.equal(engine.permissions.has("ask-2"), true);
    assert.equal(dropped(events, "ask-2"), false);
  });

  test("D3: a card raised after the result is never dropped by the settle", async () => {
    const { engine, events } = engineWithQueuedSend();
    engine.handle(result);
    engine.handle(ask);
    // Whatever else the flag says, a card up at the settle stays up.
    engine.sinceResult = false;
    await wait(PAST_SETTLE_MS);
    assert.equal(engine.busy, true);
    assert.equal(engine.permissions.has("ask-2"), true);
    assert.equal(dropped(events, "ask-2"), false);
  });

  test("V3: a send the CLI never replays (/compact) still settles after the grace", async () => {
    const { engine } = engineWithQueuedSend();
    engine.handle(result);
    // Housekeeping after a result is no queued turn running.
    engine.handle({ type: "system", subtype: "commands_changed" });
    assert.equal(engine.busy, true);
    await wait(PAST_SETTLE_MS);
    assert.equal(engine.busy, false);
    assert.deepEqual(engine.inflight, []);
    assert.equal(engine.state().state, "idle");
  });
});
