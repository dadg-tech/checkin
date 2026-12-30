import assert from "node:assert/strict";
import test from "node:test";
import { createEmptyDraft, type ExpenseDraft } from "../../lib/draft.ts";
import type { OfflineOperation } from "../../lib/offline-queue-model.ts";
import {
  applyRecognizedDraft,
  canCorrectExpense,
  correctionDraft,
  detectAppliedReceiptFields,
  extractReceiptLiters,
} from "./sheet/expenseSheetHelpers.ts";
import type { RecognizedReceiptFields } from "../../components/ReceiptFilePicker.tsx";

test("opening and abandoning a rejected entry preserves the original and starts an independent correction", () => {
  const original: OfflineOperation = {
    id: "c8607f99-0707-42c8-869b-6bdc0b7267d5", seq: 7, carId: 8, userId: 9, carName: "Car",
    createdAt: 100, date: "2026-01-10",
    state: { status: "failed", failedAt: 101, httpStatus: 400, code: "validation_error", message: "Check" },
    payload: { kind: "fuel", body: {
      category: "fuel", amountKopecks: 87600, liters: 32.567, odometerKm: 70400,
      comment: "Station", source: "qr", ofdFiscalKey: "1:2:3", missedPrevious: true, tankStatus: "unknown",
      tripId: 0, inboundDraftId: 11, templateId: 99,
    } },
  };
  const snapshot = structuredClone(original);
  const fuelRole = { userId: 9, carId: 8, currency: "RUB", canAddExpense: true, canWriteNonFuel: false };
  assert.equal(canCorrectExpense(original, fuelRole), true);
  for (const denied of [{ userId: 10 }, { carId: 10 }, { canAddExpense: false }, { currency: "EUR" }]) {
    assert.equal(canCorrectExpense(original, { ...fuelRole, ...denied }), false);
  }
  const wash: OfflineOperation = { ...original, payload: { kind: "expense", body: { amountKopecks: 12300, category: "wash" } } };
  assert.equal(canCorrectExpense(wash, fuelRole), false);
  assert.equal(canCorrectExpense(wash, { ...fuelRole, canWriteNonFuel: true }), true);
  const first = correctionDraft(original);
  assert.ok(first?.resume);
  assert.notEqual(first.idempotencyKey, original.id);
  assert.equal(first.tripId, 0);
  assert.equal(first.inboundDraftId, 11);
  assert.equal(first.resume.templateId, 99);
  assert.deepEqual(first.resume.draft, {
    ...createEmptyDraft("fuel", original.date, "qr"), amountInput: "876", odometerInput: "70400",
    litersInput: "32.567", comment: "Station", isFullTank: false, missedPrevious: true,
    tankStatus: "unknown", exchange: undefined, ofdFiscalKey: "1:2:3",
  });
  first.resume.draft.amountInput = "25";
  assert.deepEqual(original, snapshot);
  assert.equal(correctionDraft(original)?.resume?.draft.amountInput, "876");
  assert.equal(correctionDraft({ ...original, state: { ...snapshot.state, status: "failed",
    failedAt: 103, code: "unauthorized", message: "Sign in", httpStatus: 401 } }), null);
});

function draft(overrides: Partial<ExpenseDraft> = {}): ExpenseDraft {
  return {
    ...createEmptyDraft("fuel", "2026-04-01"),
    ...overrides,
  };
}

function recognized(overrides: Partial<RecognizedReceiptFields> = {}): RecognizedReceiptFields {
  return {
    amountKopecks: null,
    date: null,
    source: "photo",
    ...overrides,
  };
}

test("extractReceiptLiters parses Russian and English liter patterns", () => {
  assert.equal(extractReceiptLiters("Количество 42.50 л"), "42.50");
  assert.equal(extractReceiptLiters("Объём: 42,5 л"), "42.5");
  assert.equal(extractReceiptLiters("Volume 42.5 L"), "42.5");
  assert.equal(extractReceiptLiters("42.5 liters"), "42.5");
  assert.equal(extractReceiptLiters("42,5 литра"), "42.5");
});

test("extractReceiptLiters rejects missing, non-positive, and over-limit values", () => {
  assert.equal(extractReceiptLiters(undefined), null);
  assert.equal(extractReceiptLiters(""), null);
  assert.equal(extractReceiptLiters("ИТОГО 1234.50 руб"), null);
  assert.equal(extractReceiptLiters("0 л"), null);
  assert.equal(extractReceiptLiters("0.00 л"), null);
  assert.equal(extractReceiptLiters("501 л"), null);
  assert.equal(extractReceiptLiters("1000 л"), null);
  assert.equal(extractReceiptLiters("500 л"), "500");
});

test("extractReceiptLiters rejects negative values and rounds to two decimals", () => {
  assert.equal(extractReceiptLiters("-42 л"), null);
  assert.equal(extractReceiptLiters("−42,5 л"), null);
  assert.equal(extractReceiptLiters("- 42 л"), null);
  assert.equal(extractReceiptLiters("-    42 л"), null);
  assert.equal(extractReceiptLiters("42.5555 л"), "42.56");
  assert.equal(extractReceiptLiters("42,5549 л"), "42.55");
  assert.equal(extractReceiptLiters("0.001 л"), null);
});

test("applyRecognizedDraft skips liters for split receipts and non-fuel categories", () => {
  const fuel = draft();
  const split = applyRecognizedDraft(
    fuel,
    fuel.amountInput,
    fuel.date,
    recognized({
      ocrText: "42.5 л",
      items: [{ name: "Фрукты", amountKopecks: 10000 }],
    }),
  );
  assert.equal(split.litersInput, "");

  const wash = draft({ category: "wash" });
  const next = applyRecognizedDraft(
    wash,
    wash.amountInput,
    wash.date,
    recognized({ ocrText: "42.5 л" }),
  );
  assert.equal(next.litersInput, "");
});

test("applyRecognizedDraft refreshes OCR liters when baseline matches but preserves manual edits", () => {
  const refinedDraft = draft({ litersInput: "42.5" });
  const refined = applyRecognizedDraft(
    refinedDraft,
    refinedDraft.amountInput,
    refinedDraft.date,
    recognized({ ocrText: "42.75 л" }),
    "42.5",
  );
  assert.equal(refined.litersInput, "42.75");

  const editedDraft = draft({ litersInput: "40" });
  const edited = applyRecognizedDraft(
    editedDraft,
    editedDraft.amountInput,
    editedDraft.date,
    recognized({ ocrText: "42.75 л" }),
    "42.5",
  );
  assert.equal(edited.litersInput, "40");
  assert.equal(edited, editedDraft);
});

test("applyRecognizedDraft keeps pre-entered liters when baselineLiters is empty", () => {
  const manual = draft({ litersInput: "40" });
  const next = applyRecognizedDraft(
    manual,
    manual.amountInput,
    manual.date,
    recognized({ ocrText: "42.75 л" }),
    "",
  );
  assert.equal(next.litersInput, "40");
  assert.equal(next, manual);
});

test("applyRecognizedDraft fills amount, date, and liters from receipt OCR", () => {
  const current = draft();
  const next = applyRecognizedDraft(
    current,
    current.amountInput,
    current.date,
    recognized({ amountKopecks: 250_000, date: "2026-04-02", ocrText: "Итого 2500.00\n42,5 л" }),
  );
  assert.equal(next.amountInput, "2500");
  assert.equal(next.date, "2026-04-02");
  assert.equal(next.litersInput, "42.5");
});

test("applyRecognizedDraft keeps existing liters and user-edited amount", () => {
  const current = draft({ amountInput: "900", litersInput: "10" });
  const next = applyRecognizedDraft(
    current,
    "500",
    current.date,
    recognized({ amountKopecks: 250_000, date: "2026-04-02", ocrText: "42.5 л" }),
  );
  assert.equal(next.amountInput, "900");
  assert.equal(next.date, "2026-04-02");
  assert.equal(next.litersInput, "10");
});

test("applyRecognizedDraft applies OCR liters even when amount and date do not apply", () => {
  const current = draft({ amountInput: "900" });
  const next = applyRecognizedDraft(
    current,
    "500",
    current.date,
    recognized({ amountKopecks: null, date: null, ocrText: "42.5 L" }),
  );
  assert.notEqual(next, current);
  assert.equal(next.amountInput, "900");
  assert.equal(next.litersInput, "42.5");
});

test("applyRecognizedDraft returns current when nothing applies", () => {
  const current = draft({ litersInput: "10" });
  const next = applyRecognizedDraft(
    current,
    current.amountInput,
    current.date,
    recognized({ ocrText: "42.5 л" }),
  );
  assert.equal(next, current);
});

test("detectAppliedReceiptFields reports each changed field in stable order", () => {
  const before = draft();
  assert.deepEqual(detectAppliedReceiptFields(before, before), []);
  assert.deepEqual(
    detectAppliedReceiptFields(before, { ...before, amountInput: "100" }),
    ["amount"],
  );
  assert.deepEqual(
    detectAppliedReceiptFields(before, { ...before, date: "2026-04-02" }),
    ["date"],
  );
  assert.deepEqual(
    detectAppliedReceiptFields(before, { ...before, litersInput: "42.5" }),
    ["liters"],
  );
  assert.deepEqual(
    detectAppliedReceiptFields(before, { ...before, amountInput: "100", date: "2026-04-02", litersInput: "42.5" }),
    ["amount", "date", "liters"],
  );
});
