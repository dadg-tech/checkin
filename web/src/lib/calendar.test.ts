import assert from "node:assert/strict";
import test from "node:test";
import {
  composeIsoFromSegments,
  normalizeSegmentInput,
  padSegment,
  parseIsoSegments,
  stepSegmentValue,
} from "./dateSegments.ts";

test("segments parse and compose only valid full ISO dates", () => {
  assert.deepEqual(parseIsoSegments("2024-02-29"), { day: "29", month: "02", year: "2024" });
  assert.equal(parseIsoSegments("2025-02-29"), null);
  assert.equal(parseIsoSegments(""), null);

  assert.equal(composeIsoFromSegments({ day: "29", month: "02", year: "2024" }), "2024-02-29");
  assert.equal(composeIsoFromSegments({ day: "9", month: "4", year: "2025" }), "2025-04-09");
  assert.equal(composeIsoFromSegments({ day: "29", month: "02", year: "2025" }), "");
  assert.equal(composeIsoFromSegments({ day: "9", month: "4", year: "25" }), "");
  assert.equal(composeIsoFromSegments({ day: "", month: "04", year: "2025" }), "");
});

test("segment input normalizes, pads, and steps values", () => {
  assert.equal(normalizeSegmentInput("day", "1a2b3"), "12");
  assert.equal(normalizeSegmentInput("year", "20x25"), "2025");
  assert.equal(padSegment("day", "9"), "09");
  assert.equal(padSegment("month", "3"), "03");
  assert.equal(padSegment("year", "25"), "25");

  assert.equal(stepSegmentValue("day", "31", 1, 2026), "01");
  assert.equal(stepSegmentValue("day", "01", -1, 2026), "31");
  assert.equal(stepSegmentValue("month", "12", 1, 2026), "01");
  assert.equal(stepSegmentValue("month", "01", -1, 2026), "12");
  assert.equal(stepSegmentValue("year", "2024", 1, 2026), "2025");
  assert.equal(stepSegmentValue("year", "", 1, 2026), "2026");
  assert.equal(stepSegmentValue("day", "", 1, 2026), "01");
});

test("calendar input rejects impossible month ends and handles century leap years", () => {
  for (const [year, month, day, expected] of [
    ["1900", "02", "29", ""],
    ["2000", "02", "29", "2000-02-29"],
    ["2026", "04", "31", ""],
    ["2026", "12", "31", "2026-12-31"],
    ["2027", "01", "01", "2027-01-01"],
  ] as const) {
    assert.equal(composeIsoFromSegments({ year, month, day }), expected);
  }
});

test("calendar segments clamp invalid values and keep the year within range", () => {
  assert.equal(stepSegmentValue("month", "13", 1, 2026), "12");
  assert.equal(stepSegmentValue("day", "00", -1, 2026), "01");
  assert.equal(stepSegmentValue("year", "9999", 1, 2026), "9999");
  assert.equal(stepSegmentValue("year", "0001", -1, 2026), "1");
});
