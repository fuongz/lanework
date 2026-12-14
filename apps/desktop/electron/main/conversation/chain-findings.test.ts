import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  extractFindingReport,
  extractFindings,
  findingKeys,
  formatFindings,
  keysHash,
  normaliseText,
} from "./chain-findings";

const ROOT = "/Users/ann/work/app";

describe("extractFindings", () => {
  test("tsc: path(line,col) and path:line:col forms", () => {
    const out = [
      "src/a.ts(12,5): error TS2322: Type 'string' is not assignable to type 'number'.",
      `${ROOT}/src/b.ts:7:3 - error TS2304: Cannot find name 'x'.`,
      "Found 2 errors in 2 files.",
    ].join("\n");
    assert.deepEqual(extractFindings(out, ROOT), [
      {
        what: "TS2322: Type 'string' is not assignable to type 'number'.",
        where: "src/a.ts:12",
        fix: null,
      },
      { what: "TS2304: Cannot find name 'x'.", where: "src/b.ts:7", fix: null },
    ]);
  });

  test("bun test: failed cases, not the summary", () => {
    const out = [
      "src/a.test.ts:",
      "(fail) parses a header [1.20ms]",
      "✗ keeps the tail [0.4ms]",
      " 1 pass",
      " 2 fail",
    ].join("\n");
    const found = extractFindings(out, ROOT);
    assert.deepEqual(
      found.map((finding) => finding.what),
      ["parses a header", "keeps the tail"],
    );
  });

  test("vitest: FAIL file > case carries the file", () => {
    const out = ` FAIL  src/x.test.ts > suite > does a thing\nAssertionError: expected 1 to be 2`;
    assert.deepEqual(extractFindings(out, ROOT), [
      { what: "suite > does a thing", where: "src/x.test.ts", fix: null },
    ]);
  });

  test("eslint stylish rows take the file above them", () => {
    const out = [
      `${ROOT}/src/c.ts`,
      "  4:10  error  'y' is defined but never used  no-unused-vars",
      "  9:1   error  Unexpected console statement   no-console",
      "",
      "✖ 2 problems (2 errors, 0 warnings)",
    ].join("\n");
    const found = extractFindings(out, ROOT);
    assert.deepEqual(
      found.map((finding) => finding.where),
      ["src/c.ts:4", "src/c.ts:9"],
    );
  });

  test("a summary count is used only when nothing else matched", () => {
    const found = extractFindings("running…\n3 failed, 10 passed", ROOT);
    assert.deepEqual(found, [{ what: "3 failed", where: null, fix: null }]);
  });

  test("a plain shell failure is one finding of the last lines", () => {
    const found = extractFindings("sh: 1: nope: command not found\n", ROOT);
    assert.deepEqual(found, [
      { what: "sh: 1: nope: command not found", where: null, fix: null },
    ]);
  });

  test("a 50-error output returns 30 findings and a total of 50", () => {
    const out = Array.from(
      { length: 50 },
      (_, index) => `src/f.ts(${index + 1},1): error TS1000: bad ${index}`,
    ).join("\n");
    const report = extractFindingReport(out, ROOT);
    assert.equal(report.findings.length, 30);
    assert.equal(report.total, 50);
    assert.match(
      formatFindings(report.findings, report.total),
      /\n…and 20 more$/,
    );
  });

  test("at most 30 findings", () => {
    const out = Array.from(
      { length: 50 },
      (_, index) => `src/f.ts(${index + 1},1): error TS1000: bad ${index}`,
    ).join("\n");
    assert.equal(extractFindings(out, ROOT).length, 30);
  });
});

describe("keys", () => {
  test("timings, absolute paths and ANSI do not change them", () => {
    const esc = String.fromCharCode(27);
    const a = [
      `${esc}[31m${ROOT}/src/a.ts:12:5 - error TS2322: bad (12ms)${esc}[39m`,
      "(fail) parses a header [1.20ms]",
    ].join("\n");
    const b = [
      "/Users/bob/other/checkout/src/a.ts:12:5 - error TS2322: bad (340ms)",
      "(fail) parses a header [88.51ms]",
    ].join("\n");
    const keysA = findingKeys(extractFindings(a, ROOT));
    const keysB = findingKeys(extractFindings(b, "/Users/bob/other/checkout"));
    assert.deepEqual(keysA, keysB);
    assert.equal(keysHash(keysA), keysHash(keysB));
  });

  test("temp dirs, hex ids, PIDs and timestamps are dropped", () => {
    const a = normaliseText(
      "2026-01-02T03:04:05.678Z pid 4242 /var/folders/ab/cd1/T/run-7a3f9c1e/x.log id 0xdeadbeef failed in 3.2s",
    );
    const b = normaliseText(
      "2027-05-06T07:08:09.001Z pid 99 /tmp/run-11223344ff/x.log id 0xabc123 failed in 120ms",
    );
    assert.equal(a, b);
  });
});

test("formatFindings numbers them", () => {
  assert.equal(
    formatFindings([
      { what: "bad", where: "src/a.ts:1", fix: null },
      { what: "worse", where: null, fix: null },
    ]),
    "1. src/a.ts:1: bad\n2. worse",
  );
});
