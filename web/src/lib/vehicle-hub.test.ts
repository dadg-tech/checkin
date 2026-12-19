import assert from "node:assert/strict";
import test from "node:test";
import type { CarIssue, MaintenanceItem, MaintenanceOverviewResponse } from "@shared/types";
import { buildVehicleHeroReadModel, vehicleHeroDisclaimer } from "./vehicle-hub.ts";

const today = "2026-12-01";

function item(overrides: Partial<MaintenanceItem> = {}): MaintenanceItem {
  return {
    id: 1, kind: "service", title: "Замена масла", notes: "", intervalMonths: null, intervalKm: null,
    lastDoneDate: null, lastDoneOdometerKm: null, dueDate: "2027-01-01", dueOdometerKm: null,
    remindDaysBefore: 14, remindKmBefore: 1000, status: "ok", daysRemaining: 31, kmRemaining: null,
    estimatedDueDate: null, createdAt: today, updatedAt: today, ...overrides,
  };
}

function issue(overrides: Partial<CarIssue> = {}): CarIssue {
  return {
    id: 1, title: "Стук спереди", description: "", severity: "medium", status: "open",
    reportedDate: today, reportedOdometerKm: null, maintenanceItemId: null, resolvedAt: null,
    resolvedLogId: null, createdAt: today, updatedAt: today, ...overrides,
  };
}

function overview(overrides: Partial<MaintenanceOverviewResponse> = {}): MaintenanceOverviewResponse {
  return {
    odometerKm: 10000, odometerUpdatedAt: today, urgentCount: 0, overdueCount: 0,
    items: [], ...overrides,
  };
}

test("пустой гараж даёт no_data, восемь no_data и нет ближайшего события", () => {
  const model = buildVehicleHeroReadModel({ maintenance: overview(), issues: [], today });
  assert.deepEqual(model.health, { kind: "no_data" });
  assert.equal(model.subsystems.items.length, 8);
  assert.equal(model.subsystems.observedCount, 0);
  assert.equal(model.subsystems.unassignedCount, 0);
  for (const line of model.subsystems.items) {
    assert.equal(line.status, "no_data", line.zone);
    assert.equal(line.recordCount, 0, line.zone);
  }
  assert.equal(model.nextEvent, null);
  assert.equal(model.disclaimer, vehicleHeroDisclaimer);
  assert.equal(model.disclaimer, "Цифровая модель по вашим записям, не телеметрия с датчиков");
});

test("открытая проблема без плана ТО даёт missing_schedule и остаётся ближайшим событием", () => {
  const model = buildVehicleHeroReadModel({
    maintenance: overview(),
    issues: [issue()], today,
  });
  assert.deepEqual(model.health, { kind: "missing_schedule", open: 1 });
  assert.deepEqual(model.nextEvent, { kind: "issue", issue: issue() });
});

test("устаревший или отсутствующий замер пробега даёт stale_odometer с данными замера", () => {
  const stale = buildVehicleHeroReadModel({
    maintenance: overview({
      odometerKm: 12000,
      odometerUpdatedAt: "2026-10-01",
      items: [item({ dueOdometerKm: 15000, dueDate: null })],
    }),
    issues: [issue()], today,
  });
  assert.deepEqual(stale.health, {
    kind: "stale_odometer", planned: 1, open: 1, odometerKm: 12000, ageDays: 61,
  });
  assert.deepEqual(stale.nextEvent, { kind: "issue", issue: issue() });

  const missing = buildVehicleHeroReadModel({
    maintenance: overview({
      odometerKm: 0,
      odometerUpdatedAt: null,
      items: [item({ dueOdometerKm: 15000, dueDate: null })],
    }),
    issues: [], today,
  });
  assert.deepEqual(missing.health, {
    kind: "stale_odometer", planned: 1, open: 0, odometerKm: null, ageDays: null,
  });
  assert.deepEqual(missing.nextEvent, { kind: "maintenance", item: item({ dueOdometerKm: 15000, dueDate: null }) });
});

test("score возвращает тон, факторы и счётчики для всех трёх порогов", () => {
  const good = buildVehicleHeroReadModel({
    maintenance: overview({ items: [item({ status: "due_soon" })] }),
    issues: [issue({ severity: "medium" })], today,
  });
  assert.equal(good.health.kind, "score");
  if (good.health.kind === "score") {
    assert.equal(good.health.score, 80);
    assert.equal(good.health.tone, "good");
    assert.equal(good.health.planned, 1);
    assert.equal(good.health.open, 1);
    assert.equal(good.health.factors.length, 2);
    assert.deepEqual(good.health.factors.map((factor) => factor.kind), ["issue", "service"]);
  }

  const warn = buildVehicleHeroReadModel({
    maintenance: overview({ items: [item({ status: "overdue" }), item({ id: 2, status: "due_soon" })] }),
    issues: [], today,
  });
  assert.equal(warn.health.kind, "score");
  if (warn.health.kind === "score") {
    assert.equal(warn.health.score, 75);
    assert.equal(warn.health.tone, "warn");
  }

  const bad = buildVehicleHeroReadModel({
    maintenance: overview({ items: [item({ status: "overdue" })] }),
    issues: [issue({ severity: "high" })], today,
  });
  assert.equal(bad.health.kind, "score");
  if (bad.health.kind === "score") {
    assert.equal(bad.health.score, 45);
    assert.equal(bad.health.tone, "bad");
  }
});

test("subsystems берутся из maintenance.subsystems, а нулевые записи никогда не становятся ok", () => {
  const model = buildVehicleHeroReadModel({
    maintenance: overview({
      subsystems: {
        items: [
          { zone: "engine", status: "ok", recordCount: 2, urgentCount: 0, soonCount: 0 },
          { zone: "transmission", status: "ok", recordCount: 0, urgentCount: 0, soonCount: 0 },
          { zone: "front", status: "soon", recordCount: 1, urgentCount: 0, soonCount: 1 },
          { zone: "brakes", status: "urgent", recordCount: 3, urgentCount: 1, soonCount: 0 },
        ],
        unassignedCount: 4,
      },
    }),
    issues: [], today,
  });
  const byZone = new Map(model.subsystems.items.map((entry) => [entry.zone, entry]));
  assert.equal(model.subsystems.items.length, 8);
  assert.equal(byZone.get("engine")?.status, "ok");
  assert.equal(byZone.get("engine")?.label, "Мотор");
  assert.equal(byZone.get("transmission")?.status, "no_data");
  assert.equal(byZone.get("front")?.status, "soon");
  assert.equal(byZone.get("brakes")?.status, "urgent");
  assert.equal(byZone.get("rear")?.status, "no_data");
  assert.equal(model.subsystems.observedCount, 3);
  assert.equal(model.subsystems.urgentCount, 1);
  assert.equal(model.subsystems.soonCount, 1);
  assert.equal(model.subsystems.unassignedCount, 4);
});

test("nextEvent выбирает самую важную открытую проблему, затем просрочку/срок, затем ближайшее плановое ТО", () => {
  const low = issue({ id: 1, severity: "low" });
  const high = issue({ id: 2, severity: "high" });
  const resolved = issue({ id: 3, severity: "high", status: "resolved" });
  const issueModel = buildVehicleHeroReadModel({
    maintenance: overview({ items: [item({ status: "overdue" })] }),
    issues: [low, resolved, high], today,
  });
  assert.equal(issueModel.nextEvent?.kind, "issue");
  if (issueModel.nextEvent?.kind === "issue") assert.equal(issueModel.nextEvent.issue.id, 2);

  const overdue = item({ id: 4, status: "overdue", dueDate: "2026-11-01", daysRemaining: -30 });
  const dueSoon = item({ id: 5, status: "due_soon", dueDate: "2026-12-15", daysRemaining: 14 });
  const attentionModel = buildVehicleHeroReadModel({
    maintenance: overview({ items: [dueSoon, overdue] }),
    issues: [resolved], today,
  });
  assert.deepEqual(attentionModel.nextEvent, { kind: "maintenance", item: overdue });

  const soonModel = buildVehicleHeroReadModel({
    maintenance: overview({ items: [dueSoon] }),
    issues: [resolved], today,
  });
  assert.deepEqual(soonModel.nextEvent, { kind: "maintenance", item: dueSoon });

  const later = item({ id: 6, status: "ok", dueDate: "2027-03-01", daysRemaining: 90 });
  const nearer = item({ id: 7, status: "ok", dueDate: "2027-01-15", daysRemaining: 45 });
  const scheduledModel = buildVehicleHeroReadModel({
    maintenance: overview({ items: [later, nearer] }),
    issues: [], today,
  });
  assert.deepEqual(scheduledModel.nextEvent, { kind: "maintenance", item: nearer });

  const document = item({ id: 8, kind: "document", dueDate: "2026-11-01", status: "overdue" });
  const documentModel = buildVehicleHeroReadModel({
    maintenance: overview({ items: [document] }),
    issues: [], today,
  });
  assert.equal(documentModel.nextEvent, null);
});
