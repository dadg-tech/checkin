import assert from "node:assert/strict";
import test from "node:test";
import {
  clampIsoDate,
  composeIsoFromSegments,
  daysInMonth,
  monthGrid,
  normalizeSegmentInput,
  padSegment,
  parseIsoSegments,
  shiftIsoDate,
  shiftIsoMonths,
  stepSegmentValue,
  weekdayIndex,
} from "./calendar.ts";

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

test("monthGrid builds a Monday-first 42-cell grid across year boundaries", () => {
  const grid = monthGrid("2026-12");
  assert.equal(grid.length, 42);
  assert.equal(grid[0]?.iso, "2026-11-30");
  assert.equal(grid[0]?.inMonth, false);
  assert.equal(grid[1]?.iso, "2026-12-01");
  assert.equal(grid[1]?.inMonth, true);
  assert.equal(grid[41]?.iso, "2027-01-10");
  assert.equal(grid[41]?.inMonth, false);
  assert.equal(grid[41]?.day, 10);

  const leap = monthGrid("2024-02");
  assert.equal(leap[0]?.iso, "2024-01-29");
  assert.ok(leap.some((cell) => cell.iso === "2024-02-29" && cell.inMonth));
  assert.equal(leap[41]?.iso, "2024-03-10");
});

test("date math handles leap years, year boundaries, and month clamping", () => {
  assert.equal(daysInMonth("2024-02"), 29);
  assert.equal(daysInMonth("2025-02"), 28);
  assert.equal(daysInMonth("2026-12"), 31);
  assert.equal(daysInMonth("bad"), 0);

  assert.equal(shiftIsoDate("2024-02-28", 1), "2024-02-29");
  assert.equal(shiftIsoDate("2024-02-28", 2), "2024-03-01");
  assert.equal(shiftIsoDate("2026-12-31", 1), "2027-01-01");
  assert.equal(shiftIsoDate("2026-01-01", -1), "2025-12-31");

  assert.equal(shiftIsoMonths("2024-01-31", 1), "2024-02-29");
  assert.equal(shiftIsoMonths("2026-01-31", 1), "2026-02-28");
  assert.equal(shiftIsoMonths("2026-12-15", 1), "2027-01-15");
  assert.equal(shiftIsoMonths("2026-01-15", -12), "2025-01-15");
  assert.equal(shiftIsoMonths("bad", 1), "bad");

  assert.equal(clampIsoDate("2026-12-20", "2026-12-15"), "2026-12-15");
  assert.equal(clampIsoDate("2026-12-10", "2026-12-15"), "2026-12-10");

  assert.equal(weekdayIndex("2026-12-14"), 0);
  assert.equal(weekdayIndex("2026-12-15"), 1);
  assert.equal(weekdayIndex("2026-12-20"), 6);
});
