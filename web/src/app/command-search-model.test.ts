import assert from "node:assert/strict";
import test from "node:test";
import type { CarNote, Expense, InstalledPart, MaintenanceItem, ServiceLog } from "@shared/types";
import {
  buildCommandSearchModel,
  moveSearchIndex,
  shouldLoadSearchCollections,
  shouldRunServerSearch,
  type ActionSearchItem,
} from "./command-search-model.ts";

function action(id: string, name: string): ActionSearchItem {
  return { id, name, icon: "search", run: () => {} };
}

function expense(id: number, comment: string): Expense {
  return {
    id,
    date: "2026-12-20",
    category: "service",
    amountKopecks: 125000,
    liters: null,
    odometerKm: null,
    isFullTank: false,
    missedPrevious: false,
    comment,
    source: "manual",
    attachmentCount: 0,
    createdAt: "2026-12-20T10:00:00Z",
    updatedAt: "2026-12-20T10:00:00Z",
  };
}

function serviceLog(id: number, title: string): ServiceLog {
  return {
    id,
    kind: "service",
    title,
    doneDate: "2026-12-21",
    odometerKm: 10000,
    amountKopecks: 450000,
    comment: "",
    maintenanceItemId: null,
    issueId: null,
    expenseId: null,
    attachmentCount: 0,
    createdAt: "2026-12-21T10:00:00Z",
    updatedAt: "2026-12-21T10:00:00Z",
  };
}

function maintenanceItem(id: number, title: string): MaintenanceItem {
  return {
    id,
    kind: "service",
    title,
    notes: "",
    intervalMonths: 12,
    intervalKm: null,
    lastDoneDate: null,
    lastDoneOdometerKm: null,
    dueDate: "2027-01-10",
    dueOdometerKm: null,
    remindDaysBefore: 7,
    remindKmBefore: 500,
    status: "ok",
    daysRemaining: 20,
    kmRemaining: null,
    estimatedDueDate: null,
    createdAt: "2026-12-01T10:00:00Z",
    updatedAt: "2026-12-01T10:00:00Z",
  };
}

function part(id: string, name: string): InstalledPart {
  return {
    id,
    zone: "engine",
    name,
    sku: "SKU-" + id,
    manufacturer: "Mann",
    purchaseUrl: "",
    serviceLogId: 1,
    amountKopecks: 250000,
    expenseId: null,
    doneDate: "2026-12-21",
    odometerKm: 10000,
  };
}

function note(id: number, text: string, kind: CarNote["kind"] = "note"): CarNote {
  return { id, kind, text, createdAt: "2026-12-22T09:00:00Z", fileName: "", mimeType: "" };
}

const input = {
  actions: [action("oil", "Oil change"), action("parking", "Parking")],
  expenses: [expense(1, "Oil filter"), expense(2, "Car wash")],
  serviceLogs: [serviceLog(3, "Oil service"), serviceLog(4, "Brake pads")],
  maintenance: [maintenanceItem(5, "Oil replacement"), maintenanceItem(6, "Tires")],
  parts: [part("p1", "Oil filter"), part("p2", "Wiper blades")],
  notes: [note(7, "Oil level check"), note(8, "Parking spot")],
};

test("empty query returns only quick actions and never record results", () => {
  const model = buildCommandSearchModel({ ...input, query: "" });
  assert.equal(model.term, "");
  assert.deepEqual(model.sections.map((section) => section.id), ["actions"]);
  assert.deepEqual(model.flat.map((item) => item.id), ["action:oil", "action:parking"]);
  assert.equal(model.flat.length, 2);
});

test("recent actions lead the empty search once and unavailable commands stay hidden", () => {
  const recentActionIds = ["deleted", "parking", "parking"];
  const empty = buildCommandSearchModel({ ...input, query: "  ", recentActionIds });
  assert.deepEqual(empty.sections.map(section => section.id), ["recent", "actions"]);
  assert.deepEqual(empty.flat.map(item => item.id), ["action:parking", "action:oil"]);
  const typed = buildCommandSearchModel({ ...input, query: "oil", recentActionIds });
  assert.equal(typed.sections[0]?.id, "actions");
  assert.equal(typed.flat[0]?.id, "action:oil");
});

test("short queries stay local and below the server and collection thresholds", () => {
  assert.equal(shouldRunServerSearch("a", true), false);
  assert.equal(shouldRunServerSearch("ab", true), true);
  assert.equal(shouldRunServerSearch("ab", false), false);
  assert.equal(shouldRunServerSearch("  a  ", true), false);
  assert.equal(shouldLoadSearchCollections("a"), false);
  assert.equal(shouldLoadSearchCollections(" ab "), true);

  const model = buildCommandSearchModel({
    ...input,
    expenses: [],
    serviceLogs: [],
    parts: [],
    notes: [],
    query: "pa",
  });
  assert.deepEqual(model.sections.map((section) => section.id), ["actions"]);
  assert.deepEqual(model.flat.map((item) => item.id), ["action:parking"]);
});

test("filters across all record kinds and groups results in the expected order", () => {
  const model = buildCommandSearchModel({ ...input, query: "  OIL  " });
  assert.deepEqual(model.sections.map((section) => section.id), [
    "actions",
    "expenses",
    "service",
    "maintenance",
    "partsNotes",
  ]);
  assert.deepEqual(model.flat.map((item) => item.id), [
    "action:oil",
    "expense:1",
    "service-log:3",
    "maintenance:5",
    "part:p1",
    "note:7",
  ]);
  const partsAndNotes = model.sections.find((section) => section.id === "partsNotes");
  assert.deepEqual(partsAndNotes?.items.map((item) => item.kind), ["part", "note"]);
  assert.deepEqual(
    model.sections.flatMap((section) => section.items).map((item) => item.id),
    model.flat.map((item) => item.id),
  );
});

test("filters record fields such as sku, note text, and maintenance notes", () => {
  const model = buildCommandSearchModel({
    ...input,
    query: "sku-p2",
  });
  assert.deepEqual(model.flat.map((item) => item.id), ["part:p2"]);

  const noteModel = buildCommandSearchModel({ ...input, query: "parking spot" });
  assert.deepEqual(noteModel.flat.map((item) => item.id), ["note:8"]);

  const maintenanceWithNotes = {
    ...input,
    maintenance: [{ ...maintenanceItem(9, "Inspection"), notes: "Check oil drain plug" }],
    query: "drain plug",
  };
  const maintenanceModel = buildCommandSearchModel(maintenanceWithNotes);
  assert.deepEqual(maintenanceModel.flat.map((item) => item.id), ["maintenance:9"]);
});

test("server-matched expenses and service logs are preserved verbatim", () => {
  const log = {
    ...serviceLog(13, "Плановое обслуживание"),
    supplies: [{ supplyId: 1, name: "Масляный фильтр", location: "garage" as const, unit: "pcs" as const, quantity: 1 }],
  };
  const model = buildCommandSearchModel({
    ...input,
    expenses: [expense(11, "Свечи зажигания")],
    serviceLogs: [log],
    serverMatched: true,
    query: "масляный фильтр",
  });
  assert.deepEqual(model.flat.map((item) => item.id), ["expense:11", "service-log:13"]);

  const offlineModel = buildCommandSearchModel({
    ...input,
    expenses: [expense(11, "Свечи зажигания")],
    serviceLogs: [log],
    query: "масляный фильтр",
  });
  assert.deepEqual(offlineModel.flat.map((item) => item.id), ["service-log:13"]);
});

test("keyboard index mapping wraps through the flat result list", () => {
  const model = buildCommandSearchModel({ ...input, query: "oil" });
  assert.equal(model.flat.length, 6);
  assert.equal(moveSearchIndex(0, 1, model.flat.length), 1);
  assert.equal(moveSearchIndex(5, 1, model.flat.length), 0);
  assert.equal(moveSearchIndex(0, -1, model.flat.length), 5);
  assert.equal(moveSearchIndex(0, 1, 0), 0);
  assert.equal(moveSearchIndex(9, 1, 3), 0);
  assert.equal(model.flat[moveSearchIndex(1, 1, model.flat.length)]?.id, "service-log:3");
});
