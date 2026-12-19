import assert from "node:assert/strict";
import test from "node:test";
import {
  computePresetRanges,
  formatFileSizeRu,
  formatSignedKopecks,
  formatSignedPercent,
} from "./stage4.ts";

test("computePresetRanges handles month_prev across year boundary and leap years", () => {
  const jan = computePresetRanges("month_prev", "2026-01");
  assert.deepEqual(jan, {
    from: "2026-01-01",
    to: "2026-01-31",
    compareFrom: "2025-12-01",
    compareTo: "2025-12-31",
  });

  const marLeap = computePresetRanges("month_prev", "2024-03");
  assert.deepEqual(marLeap, {
    from: "2024-03-01",
    to: "2024-03-31",
    compareFrom: "2024-02-01",
    compareTo: "2024-02-29",
  });
});

test("computePresetRanges handles month_yoy, quarter_prev, and year_yoy", () => {
  const yoy = computePresetRanges("month_yoy", "2026-12");
  assert.deepEqual(yoy, {
    from: "2026-12-01",
    to: "2026-12-31",
    compareFrom: "2025-12-01",
    compareTo: "2025-12-31",
  });

  const q = computePresetRanges("quarter_prev", "2026-12");
  assert.deepEqual(q, {
    from: "2026-10-01",
    to: "2026-12-31",
    compareFrom: "2026-07-01",
    compareTo: "2026-09-30",
  });

  const yr = computePresetRanges("year_yoy", "2026-06");
  assert.deepEqual(yr, {
    from: "2026-01-01",
    to: "2026-12-31",
    compareFrom: "2025-01-01",
    compareTo: "2025-12-31",
  });
});

test("formatSignedKopecks, formatSignedPercent, and formatFileSizeRu format cleanly", () => {
  assert.equal(formatSignedKopecks(0), "0 ₽");
  assert.match(formatSignedKopecks(320000), /^\+3[\s\u00A0]200\s₽$/);
  assert.match(formatSignedKopecks(-15050), /^−150,50\s₽$/);

  assert.equal(formatSignedPercent(null), null);
  assert.equal(formatSignedPercent(0), "0%");
  assert.equal(formatSignedPercent(29), "+29%");
  assert.equal(formatSignedPercent(-12), "−12%");

  assert.equal(formatFileSizeRu(512), "512 Б");
  assert.equal(formatFileSizeRu(248 * 1024), "248 КБ");
  assert.equal(formatFileSizeRu(1536 * 1024), "1,5 МБ");
});
