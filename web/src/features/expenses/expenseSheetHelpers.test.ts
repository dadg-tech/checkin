import assert from "node:assert/strict";
import test from "node:test";
import { createEmptyDraft, type ExpenseDraft } from "../../lib/draft.ts";
import {
  applyRecognizedDraft,
  detectAppliedReceiptFields,
  extractReceiptLiters,
} from "./sheet/expenseSheetHelpers.ts";
import type { RecognizedReceiptFields } from "../../components/ReceiptFilePicker.tsx";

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
