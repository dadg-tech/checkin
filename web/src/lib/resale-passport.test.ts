import assert from "node:assert/strict";
import test from "node:test";
import type { CarPassport, ServiceBookResponse } from "@shared/types";
import { buildResalePassportReadModel } from "./resale-passport.ts";

const report: ServiceBookResponse = {
  car: {
    name: "Volvo V60",
    spec: "D4",
    plate: "А 456 МР 77",
    odometerKm: 86_523,
    odometerUpdatedAt: "2026-03-01",
    bodyCode: "",
    coverCatalogId: "",
    coverSource: "catalog",
    coverUrl: "",
    coverShareUrl: "",
    vin: "",
  },
  works: [
    {
      id: 1,
      kind: "service",
      title: "Замена ремня ГРМ",
      doneDate: "2026-02-15",
      odometerKm: 86_210,
      amountKopecks: 1_234_567,
      comment: "Заменены ролики и натяжитель",
      archived: false,
      evidence: "receipt",
      parts: [{ name: "Ремень", sku: "CT-111", manufacturer: "Contitech" }],
      attachments: [],
    },
    {
      id: 2,
      kind: "repair",
      title: "Ремонт стартера",
      doneDate: "2026-01-12",
      odometerKm: null,
      amountKopecks: null,
      comment: "",
      archived: true,
      evidence: "none",
      parts: [],
      attachments: [],
    },
  ],
  readings: [
    { id: 1, odometerKm: 86_523, recordedDate: "2026-03-01", source: "manual", archived: false },
  ],
};

const passport: CarPassport = {
  vin: "wba8e9g50gn123456",
  plate: "А 456 МР 77",
  engine: "",
  engineNumber: "",
  trim: "",
  color: "",
  productionDate: "",
  country: "",
  ownership: {
    purchaseDate: "2024-05-01",
    purchasePriceKopecks: null,
    initialOdometerKm: null,
    receivedDate: "",
  },
  insurancePolicies: [],
  items: [],
};

test("builds a complete resale readiness read model and server-consistent masked VIN", () => {
  const model = buildResalePassportReadModel({ report, passport });
  assert.deepEqual(model.readiness, {
    hasVin: true,
    hasOwnershipDetails: true,
    totalWorks: 2,
    verifiedWorks: 1,
    odometerReadings: 1,
    score: 100,
    label: "Готов к продаже",
  });
  assert.equal(model.maskedVin, "WBA••••••••••3456");
  assert.equal(model.maskedVin?.length, 17);
});

test("prefers the passport VIN, masks nothing for an invalid VIN and scores partial data", () => {
  const noPassport = buildResalePassportReadModel({ report, passport: null });
  assert.equal(noPassport.readiness.hasVin, false);
  assert.equal(noPassport.readiness.hasOwnershipDetails, false);
  assert.equal(noPassport.readiness.score, 55);
  assert.equal(noPassport.readiness.label, "Дополняется");
  assert.equal(noPassport.maskedVin, null);

  const shortVin = buildResalePassportReadModel({ passport: { ...passport, vin: "WBA1234" } });
  assert.equal(shortVin.readiness.hasVin, false);
  assert.equal(shortVin.maskedVin, null);
  assert.equal(shortVin.readiness.score, 20);
  assert.equal(shortVin.readiness.label, "Дополняется");

  const empty = buildResalePassportReadModel();
  assert.deepEqual(empty.readiness, {
    hasVin: false,
    hasOwnershipDetails: false,
    totalWorks: 0,
    verifiedWorks: 0,
    odometerReadings: 0,
    score: 0,
    label: "Пустой паспорт",
  });
  assert.equal(empty.maskedVin, null);
});

test("masks report VIN when passport is absent and reports the five redaction guarantees", () => {
  const withReportVin = buildResalePassportReadModel({
    report: { ...report, car: { ...report.car, vin: "WBA8E9G50GN123456" } },
  });
  assert.equal(withReportVin.readiness.hasVin, true);
  assert.equal(withReportVin.maskedVin, "WBA••••••••••3456");

  const { redactionGuarantees } = buildResalePassportReadModel({ report, passport });
  assert.deepEqual(redactionGuarantees.map((item) => item.id), [
    "prices", "privateNotes", "sourceFiles", "plate", "fullVin",
  ]);
  assert.deepEqual(redactionGuarantees.map((item) => item.title), [
    "Цены",
    "Личные заметки и комментарии",
    "Исходные файлы и чеки",
    "Госномер",
    "Полный VIN",
  ]);
  assert.deepEqual(redactionGuarantees.map((item) => item.always), [
    false, true, true, true, true,
  ]);
  assert.match(redactionGuarantees[4]!.description, /Маскируется на сервере/);
});
