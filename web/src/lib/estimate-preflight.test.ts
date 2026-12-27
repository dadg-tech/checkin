import assert from "node:assert/strict";
import test from "node:test";
import { checkEstimate, mechanicQuestions, workshopChecklist, workshopFindings } from "./estimate.ts";

const today = "2026-12-12";

test("workshop checklist keeps every flagged line and separates private evidence from copied questions", () => {
  const review = checkEstimate("Клиент ИВАНОВ\nЗамена масла 1000\nЗамена масла 1500\nФильтр 2 × 500 = 950\nИтого 3500", [
    { kind: "service", title: "Сервис по регламенту", operation: "engine_oil", id: 5, doneDate: "2026-12-01", odometerKm: 60000, amountKopecks: 95000 },
  ], [{
    id: "w1", serviceLogId: 5, title: "Наряд № 37448", startDate: "2026-12-01", endDate: "2027-12-01",
    months: 12, startKm: 60000, endKm: 70000, distanceKm: 10000, estimatedDate: null,
    attachmentCount: 0, expired: false, dueSoon: false,
  }], today);
  const findings = workshopFindings(review);
  assert.deepEqual(findings.map(({ kind, line }) => [kind, line]), [
    ["total", undefined], ["recent", 2], ["warranty", 2], ["duplicate", 3],
    ["recent", 3], ["warranty", 3], ["calculation", 4],
  ]);
  assert.match(findings[2]!.evidence, /37448/u);
  assert.match(findings[6]!.evidence, /950.*1\D?000/u);
  const questions = workshopChecklist(findings).map(item => item.question);
  assert.equal(questions.length, findings.length);
  assert.deepEqual(mechanicQuestions(review), questions.slice(0, 4));
  assert.doesNotMatch(questions.join(" "), /ИВАНОВ|37448|регламенту/u);
});

test("general workshop prompts never count as findings on a clean estimate", () => {
  const review = checkEstimate("Диагностика 1000\nИтого 1000", [], [], today);
  assert.deepEqual(workshopFindings(review), []);
  assert.equal(mechanicQuestions(review).length, 2);
  assert.deepEqual(workshopFindings(checkEstimate("Итого 1000", [], [], today)), []);
});
