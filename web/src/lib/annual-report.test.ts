import assert from "node:assert/strict";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { annualReport } from "./annual-report.ts";

const summary = {
  distanceCoverage: { complete: true, fromDate: "2025-01-01", toDate: "2025-12-31" },
  month: "2025-03", distanceKm: 1500, totalLiters: 70, fuelCount: 2, entryCount: 3,
  totalKopecks: 125000, serviceVisitCount: 1, trackingStartedOn: "2025-03-26",
  byCategory: [{ category: "fuel" as const, count: 2, totalKopecks: 100000, sharePercent: 80 }],
  recentExpenses: [{ comment: "PRIVATE" }], plate: "PRIVATE", name: "PRIVATE",
  coverShareUrl: "https://example.invalid/PRIVATE", createdBy: "PRIVATE",
};

test("the default report includes only aggregate activity and a generic filename", () => {
  const report = annualReport(summary, "USD");
  assert.equal(report.filename, "checkin-2025.txt");
  assert.match(report.text, /Годовой отчёт · 2025/);
  assert.match(report.text, /Заправки · 2/);
  assert.doesNotMatch(report.text, /USD|₽|PRIVATE|example.invalid|2025-03|1250/);
});

test("costs are opt-in and no cost per distance is invented for a missing reading", () => {
  const { text } = annualReport({ ...summary, distanceKm: null }, "EUR", true);
  assert.match(text, /EUR/);
  assert.match(text, /Топливо/);
  assert.doesNotMatch(text, /Пробег|километр|PRIVATE|₽/);
});

test("English report uses miles, US gallons, and the selected currency", () => {
  const script = `
    Object.defineProperty(globalThis,"localStorage",{value:{getItem: key =>
      key === "checkin.language" ? "en" : JSON.stringify({ region:"en-US", distance:"mi", volume:"us" })}});
    const { annualReport } = await import(${JSON.stringify(new URL("./annual-report.ts", import.meta.url).href)});
    console.log(annualReport(${JSON.stringify(summary)}, "USD", true).text);
  `;
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Annual ownership report · 2025/);
  assert.match(result.stdout, /932\.1\smi/);
  assert.match(result.stdout, /US gal/);
  assert.match(result.stdout, /Per mile · 1\.34\sUSD/);
  assert.doesNotMatch(result.stdout, /PRIVATE|₽|[А-Яа-я]/);
});

test("partial and legacy mileage cannot produce a full-year rate", () => {
  for (const distanceCoverage of [undefined, { complete: false, fromDate: "2025-05-12", toDate: "2025-05-19" }]) {
    const { text } = annualReport({ ...summary, distanceCoverage }, "RUB", true);
    assert.match(text, /Пробег за часть года/);
    if (distanceCoverage) assert.match(text, /12–19 мая/);
    assert.doesNotMatch(text, /На километр/);
  }
});
