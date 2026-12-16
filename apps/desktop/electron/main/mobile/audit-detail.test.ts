// Run with `bun test ./electron/main/mobile/audit-detail.test.ts` from apps/desktop.
// The audit row's detail is metadata only (BE-43/D4).
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  HELD_RESULTS,
  readDetail,
  SEND_RESULTS,
  STOP_RESULTS,
  safeDetail,
  withDeviceName,
} from "./audit-detail";

const DROPPED = '{"dropped":true}';

test("flat short scalars are kept as given", () => {
  for (const detail of [
    '{"by":"phone"}',
    '{"code":4403}',
    '{"interface":"en0","port":47610}',
    '{"on":true,"from":null}',
    "{}",
  ])
    assert.equal(safeDetail(detail), detail);
  assert.equal(safeDetail(undefined), undefined);
});

test("anything that could carry content is dropped", () => {
  for (const detail of [
    "not json",
    '"a string"',
    "[1,2]",
    "null",
    '{"nested":{"a":1}}',
    '{"list":[1]}',
    `{"text":"${"x".repeat(81)}"}`,
    '{"bad key":1}',
    `{${Array.from({ length: 9 }, (_, i) => `"k${i}":1`).join(",")}}`,
  ])
    assert.equal(safeDetail(detail), DROPPED, detail);
});

test("Settings reads a stored detail back as an object, or null", () => {
  assert.deepEqual(readDetail('{"by":"phone"}'), { by: "phone" });
  assert.deepEqual(readDetail('{"idleDays":91}'), { idleDays: 91 });
  assert.equal(readDetail(null), null);
  assert.equal(readDetail("garbage"), null);
  assert.equal(readDetail('{"nested":{"a":1}}'), null);
});

test("the device's name is added as `device`, within the limits", () => {
  assert.equal(withDeviceName(undefined, "Pixel"), '{"device":"Pixel"}');
  assert.equal(
    withDeviceName('{"by":"phone"}', "iPhone"),
    '{"by":"phone","device":"iPhone"}',
  );
  assert.equal(withDeviceName('{"by":"phone"}', null), '{"by":"phone"}');
  assert.equal(withDeviceName(undefined, ""), undefined);
  // Never overwrites, never overfills, never fixes a bad detail.
  assert.equal(withDeviceName('{"device":"a"}', "b"), '{"device":"a"}');
  const full = JSON.stringify(
    Object.fromEntries([1, 2, 3, 4, 5, 6, 7, 8].map((n) => [`k${n}`, n])),
  );
  assert.equal(withDeviceName(full, "x"), full);
  assert.equal(withDeviceName("not json", "x"), "not json");
  // A long name is cut so the row still passes the guard.
  const long = withDeviceName(undefined, "n".repeat(120));
  assert.equal(safeDetail(long), long);
  assert.equal(readDetail(long ?? null)?.device, "n".repeat(80));
});

test("result lists are short fixed strings", () => {
  for (const list of [SEND_RESULTS, STOP_RESULTS, HELD_RESULTS])
    for (const value of list) assert.match(value, /^[a-z_]{1,16}$/);
});
