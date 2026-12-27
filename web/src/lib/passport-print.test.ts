import assert from "node:assert/strict";
import test from "node:test";
import type { CarPassport, ServiceBookResponse } from "@shared/types";
import { ownerPrint, resalePrint, workByYear } from "./passport-print.ts";

const marker = "PRIVATE-MARKER";
const report: ServiceBookResponse = {
  car: {
    name: marker, spec: marker, plate: marker, vin: marker, bodyCode: marker,
    odometerKm: 42500, odometerUpdatedAt: "2026-01-02", coverSource: "catalog",
    coverCatalogId: marker, coverShareUrl: marker, coverUrl: marker,
  },
  works: [{
    id: 70001, kind: "repair", title: marker, comment: marker, archived: true, evidence: "receipt",
    doneDate: "2025-04-20", odometerKm: 41123, amountKopecks: 790011,
    parts: [{ name: marker, sku: marker, manufacturer: marker }],
    attachments: [{ id: 987, originalName: marker }],
  }],
  readings: [41234, 41000, 42500].map((odometerKm, id) => ({
    id, odometerKm, recordedDate: id < 2 ? "2025-04-20" : "2026-01-02", archived: false, source: "manual",
  })),
};

test("resale document is a closed projection with no source IDs or owner-controlled text", () => {
  const extra = { ...report, owner: marker, works: report.works.map(work => ({ ...work, newField: marker })) };
  assert.deepEqual(resalePrint(extra), {
    mode: "resale", odometerKm: 42500,
    annual: [
      { year: 2026, min: 42500, max: 42500, count: 1 },
      { year: 2025, min: 41000, max: 41234, count: 2 },
    ],
    works: [{ kind: "repair", date: "2025-04", odometerKm: 41123, evidence: "receipt" }],
  });
});

test("buyer preview identifies recorded evidence without exposing files or inferring proof from attachments", () => {
  const origins = ["qr", "receipt", "attachment", "none"] as const;
  const works = origins.map(evidence => ({ ...report.works[0]!, evidence }));
  const output = resalePrint({ ...report, works });
  assert.deepEqual(output.works.map(row => row.evidence), origins);
  assert.doesNotMatch(JSON.stringify(output), /PRIVATE-MARKER|originalName|attachments/);
});

test("yearly presentation counts each work once and keeps unknown dates separate", () => {
  const source = report.works[0]!;
  const copy = resalePrint({ ...report, works: [
    source, { ...source, kind: "service", evidence: "none" },
    { ...source, doneDate: marker }, { ...source, doneDate: "2026-01-01", evidence: "qr" },
  ] });
  assert.deepEqual(workByYear(copy.works), [
    { year: "2026", service: 0, repair: 1, withEvidence: 1 },
    { year: "2025", service: 1, repair: 1, withEvidence: 1 },
    { year: "—", service: 0, repair: 1, withEvidence: 1 },
  ]);
});

test("invalid values cannot enter resale output through a date, type, mileage or proof label", () => {
  const invalid = JSON.parse(JSON.stringify(report));
  Object.assign(invalid.works[0], { doneDate: marker, evidence: marker, odometerKm: marker });
  invalid.works.push({ ...invalid.works[0], kind: marker });
  invalid.readings[0].recordedDate = marker;
  invalid.car.odometerKm = marker;
  const output = resalePrint(invalid);
  assert.deepEqual(output.works, [{ kind: "repair", date: null, odometerKm: null, evidence: "none" }]);
  assert.equal(output.odometerKm, null);
  assert.doesNotMatch(JSON.stringify(output), /PRIVATE-MARKER/);
});

test("owner opt-in includes identity and purchase details, leaves custom fields and comments out", () => {
  const passport: CarPassport = {
    vin: "WVGZZZ5NZKW123456", plate: "A100BC", engine: "Hybrid", engineNumber: "PRIVATE-NUMBER",
    trim: "", color: "", productionDate: "", country: "", items: [{ key: "Phone", value: "PRIVATE-NUMBER" }],
    insurancePolicies: [], ownership: {
      purchaseDate: "2025-01-01", receivedDate: "", purchasePriceKopecks: 500000, initialOdometerKm: 40000,
    },
  };
  const owner = ownerPrint(report, passport);
  assert.equal(owner.vin, passport.vin);
  assert.equal(owner.purchasePrice, 500000);
  assert.equal(owner.works[0]?.amountKopecks, 790011);
  assert.equal(owner.works[0]?.date, "2025-04-20");
  assert.doesNotMatch(JSON.stringify(owner), /PRIVATE-NUMBER|comment|attachments/);
  assert.doesNotMatch(JSON.stringify(resalePrint(report)), /PRIVATE-MARKER|790011|70001/);
});
