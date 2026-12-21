// What this desktop answers today (BE-39 slice 3), named in the contract's
// words so a phone shows only what works.
//
// - `core`: hello and ping.
// - `sessions.read`: projects, the session list, subscribe, earlier turns.
// - `needs`: `needs.list` with its cards, and the `permission`,
//   `permission_done` and `needs` events.
// - `sessions.send`, `sessions.stop`: a prompt and a stop, each signed.
// - `permissions.answer`: allow once or deny a card, or answer a question,
//   signed.
// - `assistant`: `assistant.open` names the project Assistant's conversation;
//   chat is `sessions.*` by that id.
// - `assistant.start`: makes that conversation when it has none, empty until
//   the first send (BE-54), signed.
// - `assistant.clear`, `assistant.wrapup`: the Mac's reset and Wrap up of
//   that conversation, sharing its lock and hourly cap (BE-55), signed. A
//   wrap-up answers `running`; its end is the `assistant_wrapped` event.
//
// - `board.read`: `board.view` and `board.card`, the board read only (slice
//   7). No lane move, tick, edit or comment: board writes stay on the Mac.
// - `device.revoke`: the phone unpairs itself, signed (BE-45). The socket's
//   own device only; it closes with 4403 after the answer.
import type { Capability } from "@lanework/contracts";

export const SUPPORTED_CAPABILITIES: readonly Capability[] = [
  "core",
  "sessions.read",
  "needs",
  "sessions.send",
  "sessions.stop",
  "permissions.answer",
  "assistant",
  "assistant.start",
  "assistant.clear",
  "assistant.wrapup",
  "board.read",
  "device.revoke",
];
