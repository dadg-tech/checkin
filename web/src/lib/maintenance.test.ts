import assert from "node:assert/strict";
import test from "node:test";
import { zodResolver } from "@hookform/resolvers/zod";
import {
  completeWorkSchema,
  formatMaintenanceRemaining,
  issueSchema,
  maintenanceItemSchema,
  nextMaintenanceDate,
  postponeSchema,
  supplySchema,
} from "./maintenance.ts";
import { formatSupplyQuantity } from "./supplies.ts";
import { supplyPart } from "./supply-match.ts";
import { computeMaintenanceProgress } from "./maintenance-format.ts";

test("service rules support mileage schedules and use service reminder defaults", () => {
  const result = maintenanceItemSchema.parse({
    kind: "service",
    title: "  Замена масла  ",
    intervalKm: "10 000",
    lastDoneOdometerKm: "85 000",
    remindDaysBefore: "0",
  });
  assert.equal(result.title, "Замена масла");
  assert.equal(result.intervalKm, 10_000);
  assert.equal(result.lastDoneOdometerKm, 85_000);
  assert.equal(result.remindDaysBefore, 0);
  assert.equal(result.remindKmBefore, 1000);
  assert.equal(result.dueDate, null);

  assert.equal(maintenanceItemSchema.safeParse({ ...result, intervalKm: "99" }).success, false);
  assert.equal(maintenanceItemSchema.safeParse({ ...result, intervalKm: "100.5" }).success, false);
  assert.equal(maintenanceItemSchema.safeParse({ ...result, remindKmBefore: "50001" }).success, false);
});

test("document rules use document reminder defaults with optional mileage", () => {
  const document = maintenanceItemSchema.parse({
    kind: "document",
    title: "ОСАГО",
    dueDate: "2027-02-28",
  });
  assert.equal(document.remindDaysBefore, 30);
  assert.equal(document.remindKmBefore, 0);
  assert.equal(document.intervalKm, null);
  assert.equal(maintenanceItemSchema.safeParse({ ...document, dueOdometerKm: 100_000 }).success, true);
  assert.equal(maintenanceItemSchema.safeParse({ ...document, dueDate: "2027-02-29" }).success, false);
  assert.equal(maintenanceItemSchema.safeParse({ ...document, title: " " }).success, false);
  assert.equal(maintenanceItemSchema.safeParse({ ...document, notes: "а".repeat(501) }).success, false);
});

test("a maintenance item needs at least one schedule target", () => {
  const result = maintenanceItemSchema.safeParse({ kind: "service", title: "ТО", intervalKm: "", dueDate: "" });
  assert.equal(result.success, false);
  if (!result.success) {
    assert.deepEqual(result.error.issues[0]?.path, ["dueDate"]);
  }
});

test("postpone can mix date and mileage actions, rejects conflicting pairs and empty forms", () => {
  assert.deepEqual(postponeSchema.parse({ postponeDays: 7, dueOdometerKm: "86 000" }), {
    dueDate: undefined,
    dueOdometerKm: 86_000,
    postponeDays: 7,
    postponeKm: undefined,
  });
  assert.equal(postponeSchema.safeParse({ dueDate: "2027-02-01", postponeDays: 7 }).success, false);
  assert.equal(postponeSchema.safeParse({ dueOdometerKm: 86_000, postponeKm: 500 }).success, false);
  assert.equal(postponeSchema.safeParse({ postponeDays: 3651 }).success, false);
  assert.equal(postponeSchema.safeParse({}).success, false);
});

test("work resolver submits exact kopecks and accepts empty or zero cost", async () => {
  const form = { doneDate: "2026-12-11", costRubles: "3 180,05", odometerKm: "85 200" };
  const result = await zodResolver(completeWorkSchema)(form, undefined, {
    fields: {},
    shouldUseNativeValidation: false,
  });
  assert.deepEqual(result.errors, {});
  assert.ok("amountKopecks" in result.values);
  assert.equal(result.values.amountKopecks, 318_005);
  assert.equal(result.values.odometerKm, 85_200);
  for (const costRubles of ["", "0", "0,00"]) {
    assert.equal(completeWorkSchema.parse({ ...form, costRubles }).amountKopecks, null);
  }
  for (const costRubles of ["-1", "4,123", "NaN"]) {
    assert.equal(completeWorkSchema.safeParse({ ...form, costRubles }).success, false);
  }
});

test("a stock purchase charges the lot once and keeps the last milliliter", () => {
  const oil = {
    name: " Масло 5W-30 ", unit: "ml", location: "trunk", quantity: "4,001",
    purchaseDate: "2025-10-01", costRubles: "3 200,05",
  };
  assert.deepEqual(supplySchema.parse(oil), {
    name: "Масло 5W-30", unit: "ml", location: "trunk", quantity: 4001,
    purchaseDate: "2025-10-01", amountKopecks: 320005,
  });
  assert.equal(formatSupplyQuantity({ unit: "ml", quantity: 1 }), "0,001\u00a0л");
  assert.equal(supplySchema.safeParse({ ...oil, quantity: "1,0004" }).success, false);
  const filters = { ...oil, unit: "pcs", quantity: "2", costRubles: "" };
  assert.equal(supplySchema.parse(filters).amountKopecks, null);
  for (const quantity of ["", "0", "-1", "1,1", "1e3", "10000000"]) {
    assert.equal(supplySchema.safeParse({ ...filters, quantity }).success, false);
  }
});

test("a supply keeps an optional part number in the existing 120-character name", () => {
  const form = {
    name: "Фильтр", sku: " 00-47 / B ", unit: "pcs", location: "garage", quantity: "1",
    purchaseDate: "2025-10-01", costRubles: "",
  };
  const supply = supplySchema.parse(form);
  assert.equal(supply.name, "Фильтр SKU: 00-47 / B");
  assert.deepEqual(supplyPart(supply.name), { name: "Фильтр", sku: "00-47 / B" });
  assert.deepEqual(supplyPart("Фильтр Артикул: 01-2"), { name: "Фильтр", sku: "01-2" });
  assert.deepEqual(supplyPart("Масло 5W-30"), { name: "Масло 5W-30", sku: "" });
  assert.equal("sku" in supply, false);
  assert.equal(supplySchema.parse({ ...form, sku: " " }).name, "Фильтр");
  assert.equal(supplySchema.safeParse({ ...form, name: "a".repeat(119) }).success, false);
  assert.equal(supplySchema.safeParse({ ...form, sku: "a".repeat(81) }).success, false);
});

test("resolution can either link an item or create an interval", () => {
  const form = { doneDate: "2026-12-11" };
  assert.equal(completeWorkSchema.safeParse({ ...form, maintenanceItemId: "42" }).success, true);
  assert.equal(completeWorkSchema.safeParse({ ...form, createInterval: true }).success, false);
  assert.equal(completeWorkSchema.safeParse({ ...form, createInterval: true, intervalMonths: 12, maintenanceItemId: 42 }).success, false);
  assert.equal(completeWorkSchema.parse({ ...form, createInterval: true, intervalMonths: "12" }).intervalMonths, 12);
});

test("issue form validates severity, date, mileage and linked item ID", () => {
  const form = { title: "Стук в подвеске", severity: "high", reportedDate: "2026-12-08" };
  assert.equal(issueSchema.parse({ ...form, maintenanceItemId: "42" }).maintenanceItemId, 42);
  assert.equal(issueSchema.safeParse({ ...form, severity: "urgent" }).success, false);
  assert.equal(issueSchema.safeParse({ ...form, reportedOdometerKm: 0 }).success, false);
  assert.equal(issueSchema.safeParse({ ...form, reportedDate: "2026-11-31" }).success, false);
});

test("remaining labels show overdue, upcoming and reached deadlines", () => {
  assert.equal(formatMaintenanceRemaining({ daysRemaining: -5, kmRemaining: -300 }), "Просрочено на 5 дн. · Превышено на 300\u00a0км");
  assert.equal(formatMaintenanceRemaining({ daysRemaining: 0, kmRemaining: null }), "Сегодня");
  assert.equal(formatMaintenanceRemaining({ daysRemaining: 12, kmRemaining: 800 }), "Через 12 дн. · Осталось 800\u00a0км");
  assert.equal(formatMaintenanceRemaining({ daysRemaining: null, kmRemaining: 0 }), "Пробег достигнут");
  assert.equal(formatMaintenanceRemaining({ daysRemaining: null, kmRemaining: null }), "Без срока");
});

test("next calendar deadline is capped at the target month's last day", () => {
  assert.equal(nextMaintenanceDate("2027-01-31", 1), "2027-02-28");
  assert.equal(nextMaintenanceDate("2028-01-31", 1), "2028-02-29");
  assert.equal(nextMaintenanceDate("2026-12-11", 12), "2027-12-11");
  assert.equal(nextMaintenanceDate("2026-02-29", 1), null);
});

test("computeMaintenanceProgress computes km, days, winning basis, clamping, and overdue fallbacks", () => {
  const base = {
    intervalKm: null,
    kmRemaining: null,
    intervalMonths: null,
    daysRemaining: null,
    lastDoneDate: null,
    dueDate: null,
    status: "ok" as const,
  };

  assert.deepEqual(
    computeMaintenanceProgress({ ...base, intervalKm: 10_000, kmRemaining: 2_500 }),
    { percent: 75, basis: "km" },
  );

  assert.deepEqual(
    computeMaintenanceProgress({
      ...base,
      daysRemaining: 15,
      lastDoneDate: "2026-01-01",
      dueDate: "2026-01-31",
    }),
    { percent: 50, basis: "days" },
  );

  assert.deepEqual(
    computeMaintenanceProgress({
      ...base,
      intervalMonths: 12,
      daysRemaining: 183,
      lastDoneDate: "2026-05-01",
      dueDate: "2026-04-01",
    }),
    { percent: 50, basis: "days" },
  );

  assert.deepEqual(
    computeMaintenanceProgress({
      ...base,
      intervalKm: 10_000,
      kmRemaining: 4_000,
      intervalMonths: 12,
      daysRemaining: 73,
      status: "due_soon",
    }),
    { percent: 80, basis: "days" },
  );

  assert.deepEqual(
    computeMaintenanceProgress({
      ...base,
      intervalKm: 10_000,
      kmRemaining: 5_000,
      lastDoneDate: "2026-01-01",
      dueDate: "2026-01-31",
      daysRemaining: 15,
    }),
    { percent: 50, basis: "km" },
  );

  assert.deepEqual(
    computeMaintenanceProgress({ ...base, intervalKm: 10_000, kmRemaining: 12_000 }),
    { percent: 0, basis: "km" },
  );
  assert.deepEqual(
    computeMaintenanceProgress({ ...base, intervalKm: 10_000, kmRemaining: -500, status: "overdue" }),
    { percent: 100, basis: "km" },
  );

  assert.deepEqual(
    computeMaintenanceProgress({ ...base, kmRemaining: -200, status: "overdue" }),
    { percent: 100, basis: "km" },
  );
  assert.deepEqual(
    computeMaintenanceProgress({ ...base, daysRemaining: -5, status: "overdue" }),
    { percent: 100, basis: "days" },
  );
  assert.equal(computeMaintenanceProgress({ ...base, status: "ok" }), null);
});
