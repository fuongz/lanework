// Writes a small Claude Code transcript a conductor can own, for run-desktop.
// node seed-conductor-chat.mjs <sessionId> <cacheRead> <cacheCreate> <input> <out.jsonl> [leadId] [cwd]
// The newest reply's usage sets the context the chat shows (input + cache).
import { writeFileSync } from "node:fs";

const [id, cr, cc, inp, out, lead = "x", cwd = process.cwd()] =
  process.argv.slice(2);
const at = (m) => new Date(Date.UTC(2026, 10, 30, 9, m)).toISOString();
const common = { sessionId: id, cwd, gitBranch: "main", version: "2.1.0" };
const user = (n, uuid, content) => ({
  ...common,
  type: "user",
  uuid,
  timestamp: at(n),
  message: { role: "user", content },
});
const asst = (n, uuid, mid, text, usage) => ({
  ...common,
  type: "assistant",
  uuid,
  timestamp: at(n),
  message: {
    id: mid,
    type: "message",
    role: "assistant",
    model: "claude-opus-5-5",
    content: [{ type: "text", text }],
    stop_reason: "end_turn",
    usage,
  },
});
const env = (req) =>
  `<lanework_conductor id="p1" lead="${lead}" context="c1">\n<user_request>\n${req}\n</user_request>\n</lanework_conductor>`;
const lines = [
  { type: "mode", mode: "normal", sessionId: id },
  user(0, "u-1", env("Plan the release checklist.")),
  asst(1, "a-1", "msg_1", "Here is the release plan: bump, notes, package.", {
    input_tokens: 3000,
    cache_read_input_tokens: 0,
    cache_creation_input_tokens: 22000,
    output_tokens: 200,
  }),
  {
    ...common,
    type: "system",
    subtype: "turn_duration",
    durationMs: 4000,
    timestamp: at(1),
  },
  user(5, "u-2", env("Now check the notes for v0.12.")),
  asst(
    6,
    "a-2",
    "msg_2",
    "The v0.12 notes look complete; two entries need a date.",
    {
      input_tokens: Number(inp),
      cache_read_input_tokens: Number(cr),
      cache_creation_input_tokens: Number(cc),
      output_tokens: 300,
    },
  ),
  {
    ...common,
    type: "system",
    subtype: "turn_duration",
    durationMs: 5000,
    timestamp: at(6),
  },
];
writeFileSync(out, `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`);
