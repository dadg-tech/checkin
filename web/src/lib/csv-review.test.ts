import assert from "node:assert/strict";
import test from "node:test";
import type { CsvPreviewResponse, CsvValues } from "@shared/types";
import { csvSelection } from "./csv-review.ts";

const values: CsvValues = {
  date: "2026-03-01", amountKopecks: 25001, category: "wash", comment: "", isFullTank: true, missedPrevious: false,
};
const preview: CsvPreviewResponse = {
  carId: 1, token: "preview", columns: [], headerErrors: [], needsUnits: false, total: 14, from: "2026-03-01",
  to: "2026-04-15", ready: 10, totalKopecks: 19999, duplicates: 1, invalid: 1, possible: 2,
  reconciledMonths: ["2026-04"],
  rows: [
    { row: 2, status: "ready", values: { ...values, amountKopecks: 1500 } },
    { row: 3, status: "invalid" },
    { row: 4, status: "duplicate", values },
    { row: 6, status: "possible", values, reconciled: true },
    { row: 15, status: "possible", values: { ...values, date: "2026-04-10", amountKopecks: 1 } },
  ],
};

test("CSV selection keeps the server total beyond the sample and adds only explicit choices", () => {
  assert.deepEqual(csvSelection(preview, {}), { count: 10, amount: 19999, months: ["2026-04"], pending: 2 });
  assert.deepEqual(csvSelection(preview, { 6: "include" }), {
    count: 11, amount: 45000, months: ["2026-03", "2026-04"], pending: 1,
  });
  assert.deepEqual(csvSelection(preview, { 6: "skip", 15: "include" }), {
    count: 11, amount: 20000, months: ["2026-04"], pending: 0,
  });
});
