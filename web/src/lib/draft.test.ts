import assert from "node:assert/strict";
import test from "node:test";
import {
  createEmptyDraft,
  draftFromExpense,
  draftFromTemplate,
  repeatExpense,
  validateExpenseDraft,
} from "./draft.ts";

test("validateExpenseDraft validates minimal and full drafts", () => {
  const minimal = {
    ...createEmptyDraft("wash", "2026-12-11"),
    amountInput: "950",
  };
  const minResult = validateExpenseDraft(minimal);
  assert.equal(minResult.ok, true);
  if (minResult.ok) {
    assert.deepEqual(minResult.payload, {
      category: "wash",
      amountKopecks: 95000,
      date: "2026-12-11",
      liters: null,
      odometerKm: null,
      comment: "",
      source: "manual",
    });
  }

  const full = {
    ...createEmptyDraft("fuel", "2026-12-11"),
    amountInput: "3 180,00",
    litersInput: "48,5",
    odometerInput: "84 200",
    comment: "  Газпромнефть АИ-95  ",
  };
  const fullResult = validateExpenseDraft(full);
  assert.equal(fullResult.ok, true);
  if (fullResult.ok) {
    assert.equal(fullResult.payload.amountKopecks, 318000);
    assert.equal(fullResult.payload.liters, 48.5);
    assert.equal(fullResult.payload.odometerKm, 84200);
    assert.equal(fullResult.payload.comment, "Газпромнефть АИ-95");
  }
});

test("validateExpenseDraft reports specific field errors", () => {
  const zeroAmount = validateExpenseDraft({
    ...createEmptyDraft("fuel", "2026-12-11"),
    amountInput: "0",
  });
  assert.equal(zeroAmount.ok, false);
  if (!zeroAmount.ok) assert.equal(zeroAmount.field, "amount");

  const badLiters = validateExpenseDraft({
    ...createEmptyDraft("fuel", "2026-12-11"),
    amountInput: "3200",
    litersInput: "-4",
  });
  assert.equal(badLiters.ok, false);
  if (!badLiters.ok) assert.equal(badLiters.field, "liters");

  const badOdo = validateExpenseDraft({
    ...createEmptyDraft("fuel", "2026-12-11"),
    amountInput: "3200",
    odometerInput: "abc",
  });
  assert.equal(badOdo.ok, false);
  if (!badOdo.ok) assert.equal(badOdo.field, "odometer");
});

test("validateExpenseDraft clears liters and skips liters validation for non-fuel categories", () => {
  for (const category of ["wash", "parking", "service"] as const) {
    const staleValidLiters = validateExpenseDraft({
      ...createEmptyDraft(category, "2026-12-11"),
      amountInput: "1500",
      litersInput: "45.5",
    });
    assert.equal(staleValidLiters.ok, true);
    if (staleValidLiters.ok) {
      assert.equal(staleValidLiters.payload.liters, null);
      assert.equal(staleValidLiters.updatePayload.liters, null);
    }

    const staleInvalidLiters = validateExpenseDraft({
      ...createEmptyDraft(category, "2026-12-11"),
      amountInput: "1500",
      litersInput: "-10",
    });
    assert.equal(staleInvalidLiters.ok, true);
    if (staleInvalidLiters.ok) {
      assert.equal(staleInvalidLiters.payload.liters, null);
      assert.equal(staleInvalidLiters.updatePayload.liters, null);
    }
  }
});

test("draftFromExpense converts existing expense cleanly", () => {
  const draft = draftFromExpense({
    id: 101,
    date: "2026-12-09",
    category: "fuel",
    amountKopecks: 294050,
    liters: 45,
    odometerKm: 83680,
    isFullTank: false,
    missedPrevious: true,
    comment: "Лукойл",
    source: "manual",
    attachmentCount: 0,
    createdAt: "2026-12-09T10:15:00Z",
    updatedAt: "2026-12-09T10:15:00Z",
  });

  assert.equal(draft.amountInput, "2940.50");
  assert.equal(draft.litersInput, "45");
  assert.equal(draft.odometerInput, "83680");
  assert.equal(draft.comment, "Лукойл");
  const result = validateExpenseDraft(draft);
  assert.ok(result.ok);
  assert.equal(result.updatePayload.isFullTank, false);
  assert.equal(result.updatePayload.missedPrevious, true);
});

test("draftFromTemplate pre-fills expense fields from template", () => {
  const base = {
    id: 7, name: "АЗС", category: "fuel" as const, amountKopecks: 320050, liters: 42.5,
    comment: "АИ-95", useCount: 3, lastUsedAt: null, createdAt: "", updatedAt: "",
  };
  assert.deepEqual(draftFromTemplate(base, "2026-12-11"), {
    ...createEmptyDraft("fuel", "2026-12-11"),
    amountInput: "3200.50", litersInput: "42.5", comment: "АИ-95",
  });
  assert.deepEqual(
    draftFromTemplate({ ...base, category: "parking", amountKopecks: null, liters: null, comment: "" }, "2026-12-11"),
    createEmptyDraft("parking", "2026-12-11"),
  );
});

test("fuel price and liters determine the saved amount without stale totals", () => {
  const priced = { ...createEmptyDraft("fuel", "2026-12-11"), amountInput: "900", fuelPriceInput: "63,55" };
  const missingVolume = validateExpenseDraft(priced);
  assert.ok(!missingVolume.ok);
  assert.equal(missingVolume.field, "liters");

  const fractional = validateExpenseDraft({ ...priced, litersInput: "3,500", isFullTank: false });
  assert.ok(fractional.ok);
  assert.equal(fractional.payload.amountKopecks, 22243);
  assert.equal(fractional.payload.isFullTank, false);

  const invalid = validateExpenseDraft({ ...priced, litersInput: "3", fuelPriceInput: "63,551" });
  assert.ok(!invalid.ok);
  assert.equal(invalid.field, "fuelPrice");

  const overLimit = validateExpenseDraft({ ...priced, litersInput: "100", fuelPriceInput: "10000000" });
  assert.ok(!overLimit.ok);
  assert.equal(overLimit.field, "amount");
});

test("repeatExpense copies the purchase without historical mileage or receipt metadata", () => {
  const draft = repeatExpense({
    id: 21, date: "2026-10-10", category: "fuel", amountKopecks: 321045,
    liters: 42.7, odometerKm: 73000, isFullTank: false, missedPrevious: true,
    comment: "АИ-95", source: "qr", attachmentCount: 1, createdAt: "", updatedAt: "",
  }, "2026-12-12");
  assert.deepEqual(draft, {
    ...createEmptyDraft("fuel", "2026-12-12"),
    amountInput: "3210.45", litersInput: "42.7", comment: "АИ-95",
  });
});
