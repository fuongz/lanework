import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import type { ChainView } from "../../../shared/conductor-chains";
import {
  type ChainConductor,
  type ChainHost,
  type ChainNotice,
  ChainRunner,
  type CheckRunner,
} from "./conductor-chains";

const conductor: ChainConductor = {
  project: "p",
  conversation: "conv",
  agent: "claude",
  id: "lead",
};

const tsError = (n: number) => `src/a.ts(${n},1): error TS2322: bad ${n}`;
const failures = (count: number) =>
  Array.from({ length: count }, (_, index) => tsError(index + 1)).join("\n");

/** A runner whose steps end at once and whose check answers from `outputs`. */
async function setup(
  outputs: Array<{ exitCode: number; tail: string }>,
  options: { chainsJson?: unknown } = {},
) {
  const dir = await mkdtemp(join(tmpdir(), "chain-test-"));
  const file = join(dir, "conductor-chains.json");
  if (options.chainsJson)
    await writeFile(file, JSON.stringify(options.chainsJson));
  const prompts: string[] = [];
  const notices: ChainNotice[] = [];
  let sessions = 0;
  let runner: ChainRunner;
  const host: ChainHost = {
    startStep: async (_conductor, chainId, input) => {
      prompts.push(input.prompt);
      const id = `s${++sessions}`;
      // The turn runs and ends a tick later, as a real one does.
      setTimeout(() => {
        runner.onStepState(chainId, "p", id, { state: "running" });
        setTimeout(
          () => runner.onStepState(chainId, "p", id, { state: "idle" }),
          1,
        );
      }, 1);
      return id;
    },
    role: async () => {
      throw new Error("no roles");
    },
    instance: () => {},
    working: async () => 0,
    state: async () => ({ state: "idle" }),
    waitingOn: () => [],
    lastReply: async () => "did the work",
    stop: async () => {},
    folderOf: async () => dir,
    bypass: async () => true,
    conductorOf: async () => "lead",
    notify: (_project, _conversation, notice) => void notices.push(notice),
    emit: () => {},
  };
  let call = 0;
  const runCheck: CheckRunner = async () => {
    const next = outputs[Math.min(call, outputs.length - 1)];
    call += 1;
    return next ?? { exitCode: 0, tail: "" };
  };
  runner = new ChainRunner({ host, file, runCheck });
  const finished = async (chainId: string): Promise<ChainView> => {
    for (let tries = 0; tries < 400; tries++) {
      const view = await runner.get(conductor, chainId);
      if (view.status !== "running") return view;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    throw new Error("the chain never settled");
  };
  const start = (maxRounds = 5) =>
    runner.start(conductor, {
      title: "Fix",
      steps: [
        {
          title: "Fix",
          prompt: "Round {{round}}\n{{findings}}\n--\n{{check}}",
        },
      ],
      loop: { from: 0, to: 0, maxRounds },
      check: "bun test",
      taskId: "BE-36",
    });
  const ledger = async () =>
    (
      await readFile(join(dir, "conductor-chains.ledger.jsonl"), "utf8").catch(
        () => "",
      )
    )
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Record<string, unknown>);
  return { runner, start, finished, prompts, notices, ledger, dir, file };
}

describe("the loop's progress rule", () => {
  test("an easy failure passes in round 2", async () => {
    const t = await setup([
      { exitCode: 1, tail: failures(2) },
      { exitCode: 0, tail: "ok" },
    ]);
    const { chainId } = await t.start();
    const view = await t.finished(chainId);
    assert.equal(view.status, "passed");
    assert.equal(view.round, 2);
  });

  test("the same failure twice stops after round 2 as repeated-failure", async () => {
    const t = await setup([{ exitCode: 1, tail: failures(12) }]);
    const { chainId } = await t.start();
    const view = await t.finished(chainId);
    assert.equal(view.status, "capped");
    assert.equal(view.waiting?.reason, "repeated-failure");
    assert.equal(view.round, 2);
    const info = (await t.runner.list("p", "conv")).find(
      (c) => c.chainId === chainId,
    );
    assert.match(info?.reason ?? "", /^12 open, same as round 1\. First: /);
  });

  test("findings 12 → 5 → 1 keep looping, then pass", async () => {
    const t = await setup([
      { exitCode: 1, tail: failures(12) },
      { exitCode: 1, tail: failures(5) },
      { exitCode: 1, tail: failures(1) },
      { exitCode: 0, tail: "ok" },
    ]);
    const { chainId } = await t.start(5);
    const view = await t.finished(chainId);
    assert.equal(view.status, "passed");
    assert.equal(view.round, 4);
  });

  test("50 → 40 errors keeps looping (past the 30 cap), 40 → 40 stops", async () => {
    const keeps = await setup([
      { exitCode: 1, tail: failures(50) },
      { exitCode: 1, tail: failures(40) },
      { exitCode: 0, tail: "ok" },
    ]);
    const first = await keeps.start();
    assert.equal((await keeps.finished(first.chainId)).status, "passed");

    const stops = await setup([
      { exitCode: 1, tail: failures(40) },
      { exitCode: 1, tail: failures(40) },
    ]);
    const second = await stops.start();
    const view = await stops.finished(second.chainId);
    assert.equal(view.waiting?.reason, "repeated-failure");
    const info = (await stops.runner.list("p", "conv")).find(
      (chain) => chain.chainId === second.chainId,
    );
    assert.match(info?.reason ?? "", /^40 open, same as round 1/);
  });

  test("a flaky check whose output differs and falls does not stop as a repeat", async () => {
    const t = await setup([
      { exitCode: 1, tail: `${tsError(1)}\n${tsError(2)}\n${tsError(3)}` },
      { exitCode: 1, tail: "src/z.ts(9,1): error TS1005: other" },
      { exitCode: 0, tail: "ok" },
    ]);
    const { chainId } = await t.start();
    assert.equal((await t.finished(chainId)).status, "passed");
  });

  test("a tool error (-1) fails the chain as infra, never as a repeat", async () => {
    const t = await setup([
      { exitCode: 1, tail: failures(3) },
      { exitCode: -1, tail: "\n[killed: the check ran past 10 minutes]" },
    ]);
    const { chainId } = await t.start();
    const view = await t.finished(chainId);
    assert.equal(view.status, "failed");
    assert.equal(view.waiting, null);
  });

  test("chain_continue with extraRounds runs on after a repeated failure", async () => {
    const t = await setup([
      { exitCode: 1, tail: failures(4) },
      { exitCode: 1, tail: failures(4) },
      { exitCode: 1, tail: failures(4) },
      { exitCode: 1, tail: failures(4) },
    ]);
    const { chainId } = await t.start(5);
    assert.equal(
      (await t.finished(chainId)).waiting?.reason,
      "repeated-failure",
    );
    await t.runner.continue(conductor, chainId, 2);
    const again = await t.finished(chainId);
    // The round after the OK is the new baseline; the one after it is held
    // to it, and 4 → 4 stops again.
    assert.equal(again.waiting?.reason, "repeated-failure");
    assert.equal(again.round, 4);
  });
});

describe("the findings placeholder and the ledger", () => {
  test("{{findings}} fills the next prompt, {{check}} still the tail", async () => {
    const t = await setup([
      { exitCode: 1, tail: failures(2) },
      { exitCode: 0, tail: "ok" },
    ]);
    const { chainId } = await t.start();
    await t.finished(chainId);
    assert.equal(t.prompts[0], "Round 1\n\n--\n");
    assert.match(
      t.prompts[1] ?? "",
      /^Round 2\n1\. src\/a\.ts:1: TS2322: bad 1\n2\. src\/a\.ts:2: TS2322: bad 2\n--\nsrc\/a\.ts\(1,1\)/,
    );
  });

  test("the ledger has one line per round, every round's sessions, and one per chain", async () => {
    const t = await setup([
      { exitCode: 1, tail: failures(3) },
      { exitCode: 1, tail: failures(1) },
      { exitCode: 0, tail: "ok" },
    ]);
    const { chainId } = await t.start();
    await t.finished(chainId);
    // The ledger appends in the background: let it land.
    await new Promise((resolve) => setTimeout(resolve, 50));
    const lines = await t.ledger();
    const rounds = lines.filter((line) => line.type === "round");
    assert.deepEqual(
      rounds.map((line) => [
        line.round,
        line.exitCode,
        line.findings,
        line.sessionIds,
      ]),
      [
        [1, 1, 3, ["s1"]],
        [2, 1, 1, ["s2"]],
        [3, 0, 0, ["s3"]],
      ],
    );
    const settled = lines.filter((line) => line.type === "chain");
    assert.equal(settled.length, 1);
    assert.equal(settled[0]?.status, "passed");
    assert.equal(settled[0]?.taskId, "BE-36");
    assert.deepEqual(settled[0]?.sessionIds, ["s1", "s2", "s3"]);
    assert.equal(typeof rounds[0]?.keysHash, "string");
  });

  test("a chain saved before BE-36 loads and runs", async () => {
    const old = {
      id: "ch_0123456789abcdef",
      project: "p",
      conductor: "conv",
      conductorAgent: "claude",
      conductorId: "lead",
      title: "Old",
      steps: [{ title: "Fix", prompt: "Fix: {{findings}}" }],
      loop: { from: 0, to: 0, maxRounds: 3 },
      check: "bun test",
      status: "capped",
      waiting: { reason: "round-cap" },
      waitingRequest: null,
      round: 2,
      cursor: 0,
      phase: "step",
      runs: [{ sessionId: "old1", status: "done", summary: "x" }],
      previous: "x",
      checkResult: { exitCode: 1, tail: tsError(7) },
      checkApproved: true,
      paidApproved: null,
      reason: null,
      told: "capped:2",
      createdAt: 1,
      updatedAt: 2,
    };
    const t = await setup([{ exitCode: 0, tail: "ok" }], {
      chainsJson: { v: 1, chains: [old] },
    });
    assert.equal((await t.runner.get(conductor, old.id)).status, "capped");
    await t.runner.continue(conductor, old.id, 1);
    const view = await t.finished(old.id);
    assert.equal(view.status, "passed");
    assert.match(t.prompts[0] ?? "", /^Fix: 1\. src\/a\.ts:7: TS2322: bad 7$/);
  });
});
