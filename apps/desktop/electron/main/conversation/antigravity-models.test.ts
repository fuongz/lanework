// Run with `bun test ./electron/main/conversation/antigravity-models.test.ts`.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { AgentModel } from "../../../shared/conversation";
import type { ConfigOption } from "../acp/schema";
import {
  antigravityModelsOf,
  createAntigravityModels,
  effortWithin,
  keptAntigravityModels,
} from "./antigravity-models";

const modelsOpt = (current: string): ConfigOption => ({
  id: "model",
  name: "Model",
  category: "model",
  type: "select",
  currentValue: current,
  values: [
    {
      value: "gemini-4-neon",
      name: "Gemini 4 Neon",
      description: null,
      group: null,
    },
    {
      value: "claude-sonnet-5-5",
      name: "Claude Sonnet 5.5",
      description: null,
      group: null,
    },
  ],
});

const thoughtOpt = (values: string[], current = "high"): ConfigOption => ({
  id: "thought_level",
  name: "Thinking Level",
  category: "thought_level",
  type: "select",
  currentValue: current,
  values: values.map((value) => ({
    value,
    name: value,
    description: null,
    group: null,
  })),
});

describe("antigravityModelsOf", () => {
  test("reads per-model efforts from probe and preserves them across session updates", () => {
    const probed = antigravityModelsOf(
      [
        modelsOpt("gemini-4-neon"),
        thoughtOpt(["low", "medium", "high", "xhigh"]),
      ],
      [],
      {
        "gemini-4-neon": ["low", "medium", "high", "xhigh"],
        "claude-sonnet-5-5": ["low", "medium", "high"],
      },
    );
    assert.deepEqual(probed[0]?.efforts, ["low", "medium", "high", "xhigh"]);
    assert.deepEqual(probed[1]?.efforts, ["low", "medium", "high"]);

    // Switching to Claude in a live session keeps Neon's xhigh.
    const afterSwitch = antigravityModelsOf(
      [modelsOpt("claude-sonnet-5-5"), thoughtOpt(["low", "medium", "high"])],
      probed,
    );
    assert.deepEqual(afterSwitch[0]?.efforts, [
      "low",
      "medium",
      "high",
      "xhigh",
    ]);
    assert.deepEqual(afterSwitch[1]?.efforts, ["low", "medium", "high"]);
  });

  test("leaves efforts empty when agy exposes no thought_level option", () => {
    const list = antigravityModelsOf([modelsOpt("gemini-4-neon")]);
    assert.deepEqual(list[0]?.efforts, []);
  });
});

describe("keptAntigravityModels & upgrade probe", () => {
  test("keeps valid cached efforts and auto-probes once when legacy cache has none", async () => {
    const legacy = keptAntigravityModels([
      {
        id: "agy:gemini-4-neon",
        label: "Gemini 4 Neon",
        agent: "antigravity",
        efforts: [],
        fast: false,
      },
    ]);
    assert.deepEqual(legacy[0]?.efforts, []);

    let saved: AgentModel[] = legacy;
    let probes = 0;
    const store = createAntigravityModels({
      cache: {
        get: () => saved,
        set: (v) => {
          saved = v;
        },
      },
      probe: async () => {
        probes += 1;
        return {
          options: [
            modelsOpt("gemini-4-neon"),
            thoughtOpt(["low", "medium", "high", "xhigh"]),
          ],
          effortsByModel: {
            "gemini-4-neon": ["low", "medium", "high", "xhigh"],
          },
        };
      },
      onChange: () => {},
    });
    const first = await store.read(false);
    assert.equal(probes, 1);
    assert.deepEqual(first[0]?.efforts, ["low", "medium", "high", "xhigh"]);
    await store.read(false);
    assert.equal(probes, 1);

    const restored = keptAntigravityModels(saved);
    assert.deepEqual(restored[0]?.efforts, ["low", "medium", "high", "xhigh"]);
  });
});

describe("effortWithin", () => {
  test("clamps unsupported effort down to nearest offered level", () => {
    assert.equal(effortWithin(["low", "medium", "high"], "xhigh"), "high");
    assert.equal(effortWithin(["low", "medium", "high"], "max"), "high");
    assert.equal(
      effortWithin(["low", "medium", "high", "xhigh"], "xhigh"),
      "xhigh",
    );
  });
});
