import assert from "node:assert/strict";
import test from "node:test";
import type { Expense } from "@shared/types";
import { expenseRestoreRequest } from "./expense-restore.ts";

test("deleted EV charging expense restores energy, tariff and battery health", () => {
  const deleted: Expense = {
    id: 41,
    date: "2026-12-28",
    category: "fuel",
    amountKopecks: 25000,
    liters: null,
    odometerKm: 1000,
    isFullTank: false,
    missedPrevious: false,
    comment: "ночная зарядка",
    source: "manual",
    energyWh: 10000,
    chargingType: "home_night",
    batterySohPct: 88,
    attachmentCount: 0,
    createdAt: "2026-12-28T10:00:00Z",
    updatedAt: "2026-12-28T10:00:00Z",
  };
  const body = expenseRestoreRequest(deleted, "RUB");
  assert.equal(body.energyWh, 10000);
  assert.equal(body.chargingType, "home_night");
  assert.equal(body.batterySohPct, 88);
  assert.equal(body.ledgerCurrency, "RUB");
  assert.equal(body.tripId, undefined);
});
