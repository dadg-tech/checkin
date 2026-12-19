import assert from "node:assert/strict";
import { test } from "node:test";
import type { CarIssue, Warranty } from "@shared/types";
import { findRecurrences, type RecurrenceLog } from "./recurrence.ts";

function log(id: number, kind: RecurrenceLog["kind"], title: string, doneDate: string, zones: RecurrenceLog["zones"] = []): RecurrenceLog {
  return { id, kind, title, doneDate, zones, odometerKm: null, amountKopecks: null, expenseId: null, issueId: null };
}

function resolvedIssue(id: number, title: string, resolvedLogId: number | null = null): CarIssue {
  return {
    id, title, resolvedLogId, status: "resolved", severity: "medium", description: "",
    reportedDate: "2026-10-01", reportedOdometerKm: null, maintenanceItemId: null,
    resolvedAt: "2026-11-05", createdAt: "", updatedAt: "",
  };
}

test("recurrence ranks both, subject and zone, then date, and limits results to three", () => {
  const input = { subject: "Стук тормозных колодок", zones: ["brakes"] as const, date: "2026-12-11" };
  const logs = [
    log(1, "repair", "Ремонт педали", "2026-12-10", ["brakes"]),
    log(2, "service", "Замена колодки", "2026-12-09"),
    log(3, "repair", "Замена колодки", "2025-12-11", ["brakes"]),
    log(4, "service", "Промывка", "2026-12-11", ["brakes"]),
    log(5, "document", "Замена колодки", "2026-12-10", ["brakes"]),
    log(6, "repair", "Замена колодки", "2025-12-10", ["brakes"]),
    log(7, "repair", "Замена колодки", "2026-12-12", ["brakes"]),
  ];
  const matches = findRecurrences(input, logs, [resolvedIssue(1, "Промывка", 4)]);
  assert.deepEqual(matches.map(({ logId, matchedBy, daysAgo }) => [logId, matchedBy, daysAgo]),
    [[3, "both", 365], [2, "subject", 2], [4, "zone", 0]]);
  assert.deepEqual(findRecurrences({ ...input, windowDays: 1 }, logs).map(({ logId }) => logId), [1]);
});

test("recurrence recognizes Russian and English stems or two distinct content words", () => {
  const cases = [
    ["Стук, ШУМ, диагностика подвески", "Работы по подвеске", true],
    ["NOISE: bent struts", "REPLACEMENT OF STRUT", true],
    ["Замена ёмкости омывателя", "Ремонт емкости омывателя", true],
    ["Свист ремня ГРМ", "Замена ремня ГРМ", true],
    ["Ошибка датчика парковки", "Замена датчика давления масла", false],
    ["Ошибка датчика давления масла", "Замена датчика давления масла", true],
    ["Ремонт диагностика стук шум работа", "Замена после ремонта: стуки, шумы, работы", false],
    ["Стук справа справа", "Ремонт справа", false],
  ] as const;
  for (const [subject, title, expected] of cases) {
    assert.equal(findRecurrences({ subject, date: "2026-12-11" }, [log(1, "repair", title, "2026-11-05")]).length > 0, expected, subject);
  }
});

test("recurrence matches resolved issue titles and active warranties, preferring direct links", () => {
  const work = { ...log(2, "service", "Ремонт", "2026-11-05"), issueId: 4, expenseId: 10, odometerKm: 100, amountKopecks: 850000 };
  const issues = [resolvedIssue(4, "Отказ генератора")];
  const input = { subject: "Генератор шумит", date: "2026-12-05", today: "2026-12-11", odometerKm: 110, currentOdometerKm: 120 };
  const warranty = {
    id: "1", startDate: "2026-11-05", months: 1, startKm: null, distanceKm: null,
    endKm: null, estimatedDate: null, expired: false, dueSoon: false, attachmentCount: 0,
  } as const;
  const otherLogWarranty: Warranty = { ...warranty, serviceLogId: 1, title: "Генератор", endDate: "2027-02-01" };
  const direct: Warranty = { ...warranty, expenseId: 10, title: "Гарантия СТО", endDate: "2026-12-11", endKm: 121 };
  const matches = findRecurrences(input, [work], issues, [otherLogWarranty, direct]);
  assert.deepEqual(matches, [{
    logId: 2, title: "Ремонт", doneDate: "2026-11-05", daysAgo: 30, odometerKm: 100, distanceSinceKm: 10,
    amountKopecks: 850000, matchedBy: "subject", activeWarranty: { title: "Гарантия СТО", endDate: "2026-12-11", endKm: 121 },
  }]);
  assert.equal(findRecurrences(input, [work], issues, [otherLogWarranty])[0]?.activeWarranty, undefined);

  for (const inactive of [{ endDate: "2026-12-10" }, { endKm: 120 }, { expired: true }, { startDate: "2026-12-12" }]) {
    const [match] = findRecurrences({ ...input, odometerKm: 90 }, [work], issues, [{ ...direct, ...inactive }]);
    assert.equal(match?.activeWarranty, undefined);
    assert.equal(match?.distanceSinceKm, null);
  }
});
