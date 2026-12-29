import assert from "node:assert/strict";
import test from "node:test";
import type { MaintenanceItem, Symptom, Warranty } from "@shared/types";
import { buildVisitBrief } from "./visit-brief.ts";

function task(id: number, title: string, extra: Partial<MaintenanceItem> = {}): MaintenanceItem {
  return {
    id, kind: "service", title, notes: "", intervalMonths: null, intervalKm: null,
    lastDoneDate: null, lastDoneOdometerKm: null, dueDate: null, dueOdometerKm: null,
    remindDaysBefore: 0, remindKmBefore: 0, status: "ok", daysRemaining: null,
    kmRemaining: null, estimatedDueDate: null, createdAt: "2026-12-01T00:00:00Z",
    updatedAt: "2026-12-01T00:00:00Z", ...extra,
  };
}

function warranty(id: string, title: string, extra: Partial<Warranty> = {}): Warranty {
  return {
    id, expenseId: 1, title, startDate: "2026-01-01", months: 12, startKm: null, distanceKm: null,
    endDate: "2027-01-01", endKm: null, estimatedDate: null, expired: false, dueSoon: false,
    attachmentCount: 0, ...extra,
  };
}

const symptoms: Symptom[] = [
  { id: 1, date: "2026-12-01", odometerKm: null, note: "Личный симптом" },
  { id: 2, date: "2026-12-20", odometerKm: 110_000, note: "Скрип тормозов" },
];

const tasks = [
  task(10, "Замена масла", {
    dueDate: "2027-01-15", dueOdometerKm: 125_000, notes: "секретная заметка",
    expectedAmountKopecks: 500_000, lastAmountKopecks: 480_000,
  }),
  task(11, "Личная задача"),
];

const warranties = [
  warranty("w1", "Гарантия на стойку", { endDate: "2027-06-01", endKm: 130_000 }),
  warranty("w2", "Истёкшая гарантия", { expired: true, endDate: "2027-05-01" }),
  warranty("w3", "Гарантия по пробегу", { endKm: 60_000, endDate: "2028-01-01" }),
];

test("visit brief includes selected symptoms, tasks and active warranties only", () => {
  const brief = buildVisitBrief({
    draft: {
      symptoms: "Стук на неровностях, А123ВС77, 12 500 ₽",
      questions: "Что входит в гарантию?",
      selectedSymptomIds: [2, 99],
      selectedTaskIds: [10, 77],
    },
    car: { name: "Volvo V60", spec: "D4", plate: "А123ВС77", odometerKm: 115_000 },
    symptoms,
    tasks,
    warranties,
    today: "2026-12-29",
  });
  assert.match(brief, /Volvo V60 · D4/);
  assert.match(brief, /Жалобы \/ симптомы:\n• Стук на неровностях, …, …/);
  assert.match(brief, /• Скрип тормозов · 20 дек 2026 · 110/);
  assert.match(brief, /Вопросы для СТО:\n• Что входит в гарантию\?/);
  assert.match(brief, /Запланированные работы:\n• Замена масла · срок до 15 янв 2027 · до 125/);
  assert.match(brief, /Активные гарантии:\n• Гарантия на стойку · гарантия до 1 июн 2027 · до 130/);
  assert.doesNotMatch(brief, /Личный симптом|Личная задача|секретная заметка|Истёкшая гарантия|Гарантия по пробегу/);
  assert.doesNotMatch(brief, /12 500|500|480|₽|А123ВС77/);
});

test("visit brief never includes unselected records or missing selections", () => {
  const brief = buildVisitBrief({
    draft: { symptoms: "", questions: "", selectedSymptomIds: [], selectedTaskIds: [] },
    car: { name: "Volvo V60", odometerKm: 115_000 },
    symptoms,
    tasks,
    warranties,
    today: "2026-12-29",
  });
  assert.match(brief, /Volvo V60/);
  assert.match(brief, /Активные гарантии:\n• Гарантия на стойку/);
  assert.doesNotMatch(brief, /Скрип тормозов|Личный симптом|Замена масла|Личная задача|Истёкшая гарантия|Гарантия по пробегу/);
});

test("the shared preview and clipboard text redacts selected titles and questions", () => {
  const brief = buildVisitBrief({
    draft: {
      symptoms: "",
      questions: "Can I email master@shop.example?",
      selectedSymptomIds: [2],
      selectedTaskIds: [10, 11],
    },
    car: { name: "BMW", spec: "B48" },
    symptoms: [{ ...symptoms[1]!, note: "Cold squeak, last quote 250 USD" }],
    tasks: [task(10, "Pads, last quote $250"), task(11, "Service €180 / 12 000 ₽")],
    warranties: [],
    today: "2026-12-29",
  });
  assert.match(brief, /• Cold squeak, last quote … ·/);
  assert.match(brief, /• Can I email …\?/);
  assert.match(brief, /• Pads, last quote …\n• Service … \/ …/);
  assert.doesNotMatch(brief, /250 USD|\$250|€180|12 000 ₽|master@shop\.example/);
});
