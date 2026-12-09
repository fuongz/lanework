// Run with `bun test ./electron/main/conversation/quote-reply.test.ts`.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { quoteReply } from "../../../shared/quote-reply";

describe("quoteReply", () => {
  test("leaves a short text alone", () => {
    assert.equal(quoteReply("done.", "sessions_read"), "done.");
  });
  test("keeps both ends and points at the tool", () => {
    const text = `Outcome first. ${"Word. ".repeat(300)}What's next: commit.`;
    const out = quoteReply(text, "thread_read", 100);
    assert.ok(out.startsWith("Outcome first."));
    assert.ok(out.endsWith("What's next: commit."));
    assert.ok(out.includes("\n…\n(cut: read the rest with thread_read)\n"));
    assert.ok(out.length < 160);
  });
  test("closes and reopens a fence the cut splits", () => {
    const out = quoteReply(
      `\`\`\`ts\n${"x = 1;\n".repeat(100)}\`\`\``,
      "sessions_read",
      100,
    );
    assert.ok(out.includes("\n```\n…\n(cut:"));
    assert.ok(out.includes("read the rest with sessions_read)\n```\n"));
  });
});
