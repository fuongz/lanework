// Run with `bun test ./electron/main/conversation/antigravity-protocol.test.ts`.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import type { ToolCallFields } from "../acp/schema";
import { agyAnswerText, agyQuestionsOf } from "./antigravity-protocol";

const fixture = JSON.parse(
  readFileSync(
    new URL("./__fixtures__/agy-ask-question.json", import.meta.url),
    "utf8",
  ),
);

const callOf = (raw: Record<string, unknown>): ToolCallFields => ({
  toolCallId: "call_1",
  title: raw.title as string,
  kind: "other",
  rawInput: raw.rawInput,
});

const single = callOf(
  fixture.singleQuestion.frames[1].params.update as Record<string, unknown>,
);
const multi = callOf(fixture.multiQuestion.toolCall);

describe("agy ask_question (BE-29)", () => {
  test("one question is built from rawInput, the prefix kept", () => {
    assert.deepEqual(agyQuestionsOf(single), [
      {
        question: "What is your favourite colour?",
        options: ["(Recommended) Blue", "Green", "Red"],
        multiSelect: false,
      },
    ]);
  });

  test("two questions keep their order and multi-select", () => {
    const questions = agyQuestionsOf(multi);
    assert.equal(questions?.length, 2);
    assert.equal(questions?.[0]?.multiSelect, false);
    assert.equal(questions?.[1]?.multiSelect, true);
  });

  test("other calls are not questions", () => {
    assert.equal(
      agyQuestionsOf({ toolCallId: "c", title: "Run ls", rawInput: {} }),
      null,
    );
    assert.equal(
      agyQuestionsOf({ toolCallId: "c", title: "Run ask_question" }),
      null,
    );
  });

  test("answers are one numbered line per question", () => {
    const one = agyQuestionsOf(single) ?? [];
    assert.equal(
      agyAnswerText(one, {
        "What is your favourite colour?": "(Recommended) Blue",
      }),
      "1: (Recommended) Blue",
    );
    const two = agyQuestionsOf(multi) ?? [];
    assert.equal(
      agyAnswerText(two, {
        "What is your favourite primary colour?": "Blue",
        "Which colour palettes do you enjoy?":
          "Warm tones (red, orange, yellow), Cool tones (blue, green, purple)",
      }),
      "1: Blue\n2: Warm tones (red, orange, yellow), Cool tones (blue, green, purple)",
    );
  });

  test("an unanswered question is left out, numbers kept", () => {
    const two = agyQuestionsOf(multi) ?? [];
    assert.equal(
      agyAnswerText(two, {
        "Which colour palettes do you enjoy?":
          "Warm tones (red, orange, yellow)",
      }),
      "2: Warm tones (red, orange, yellow)",
    );
    assert.equal(agyAnswerText(two, {}), null);
  });
});
