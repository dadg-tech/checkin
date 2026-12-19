import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import type { CsvPreviewResponse, Expense } from "@shared/types";
import { checkPreview, journalByteLimit, openJournal, packJournal, TransferError } from "./journal-transfer.ts";

const expense: Expense = {
  id: 1324, date: "2025-05-21", category: "fuel", amountKopecks: 1999,
  liters: 15.001, odometerKm: 777, tankStatus: "unknown", isFullTank: false,
  missedPrevious: false, comment: "text: =a, \"b\"\r\nnext", source: "manual",
  attachmentCount: 2, externalTransactionId: "secret-bank-reference",
  createdBy: { id: 21, displayName: "private name" }, createdAt: "private date", updatedAt: "edited date",
  links: [{ type: "payment", targetType: "work_order", targetId: 999999 }],
};
const rejects = (reason: TransferError["reason"]) => (e: unknown) => e instanceof TransferError && e.reason === reason;

test("owner-only transfer excludes co-authors, unknown authors, refund pairs and all foreign IDs", async () => {
  const { file, payload } = await packJournal([
    expense, { ...expense, id: 2, createdBy: undefined, comment: "anonymous" },
    { ...expense, id: 3, createdBy: { id: 22, displayName: "family" }, comment: "other user" },
    { ...expense, id: 4, comment: "refunded purchase" },
    { ...expense, id: 5, refundOfExpenseId: 4, isRefund: true },
  ], 21, "RUB");
  assert.deepEqual(payload.omitted, { otherAuthors: 2, refundRows: 2, attachments: 2, links: 1, externalIds: 1 });
  assert.equal(payload.entries.length, 1);
  assert.equal(payload.entries[0]?.litersMl, 15001);
  const { csv } = await openJournal(file, "RUB");
  for (const text of [await file.text(), await csv.text()]) {
    assert.doesNotMatch(text, /anonymous|family|private name|other user|refunded purchase|private date|edited date|secret-bank-reference|999999|targetId|refund_of_expense_id|external_transaction_id/);
  }
  assert.match(await csv.text(), /"15.001"/);
  assert.match(await csv.text(), /"text: text: =a, ""b""\\r\nnext"/);
});

test("corruption, invalid UTF-8, mismatched currency and unsupported schema fail before upload", async () => {
  const { file, payload } = await packJournal([expense], 21, "RUB");
  await assert.rejects(openJournal(new Blob([(await file.text()).replace("1999", "1998")]), "RUB"), rejects("checksum"));
  await assert.rejects(openJournal(new Blob([new Uint8Array([0xff])]), "RUB"), rejects("format"));
  await assert.rejects(openJournal(file, "EUR"), rejects("currency"));
  await assert.rejects(openJournal(new Blob([new Uint8Array(journalByteLimit + 1)]), "RUB"), rejects("size"));
  for (const field of [{ refundOfExpenseId: 54 }, { links: [] }, { externalTransactionId: "bank" },
    { createdBy: { id: 7 } }, { lineItems: [{ kind: "work", name: "test", quantity: 1, amountKopecks: 99, targetId: 88 }] },
    { exchange: { amountMinor: 999, currency: "USD", rateMicros: 1000000 } }]) {
    const body = { ...payload, entries: [{ ...payload.entries[0], ...field }] };
    const sha256 = createHash("sha256").update(JSON.stringify(body)).digest("hex");
    await assert.rejects(openJournal(new Blob([JSON.stringify({ payload: body, sha256 })]), "RUB"), rejects("format"));
  }
  const next = { ...payload, version: 2 };
  const sha256 = createHash("sha256").update(JSON.stringify(next)).digest("hex");
  await assert.rejects(openJournal(new Blob([JSON.stringify({ payload: next, sha256 })]), "RUB"), rejects("format"));
});

test("preflight rejects a different car, invalid rows and changed values and skips possible matches", async () => {
  const { payload } = await packJournal([expense], 21, "RUB");
  const preview: CsvPreviewResponse = {
    carId: 12, token: "review", columns: [], headerErrors: [], needsUnits: false, total: 1,
    from: expense.date, to: expense.date, ready: 0, totalKopecks: 0, duplicates: 0, possible: 1, invalid: 0,
    reconciledMonths: [], rows: [{ row: 2, status: "possible", match: {
      date: expense.date, category: "parking", amountKopecks: 1999, comment: "Destination note",
      isFullTank: true, missedPrevious: false,
    }, values: {
      date: expense.date, category: "fuel", amountKopecks: 1999, comment: expense.comment, isFullTank: false,
      missedPrevious: false, litersMl: 15001, odometerKm: 777, datePrecision: "day", tankStatus: "unknown",
    } }],
  };
  assert.deepEqual(checkPreview(preview, payload, 12), { 2: "skip" });
  assert.throws(() => checkPreview(preview, payload, 13), rejects("preview"));
  assert.throws(() => checkPreview({ ...preview, invalid: 1 }, payload, 12), rejects("preview"));
  assert.throws(() => checkPreview({ ...preview, totalKopecks: 1 }, payload, 12), rejects("preview"));
  assert.throws(() => checkPreview({ ...preview, rows: [{ ...preview.rows[0]!, matchRow: 3 }] }, payload, 12), rejects("preview"));
  assert.throws(() => checkPreview({ ...preview, rows: [{ ...preview.rows[0]!, match: undefined }] }, payload, 12), rejects("preview"));
  preview.rows[0]!.values!.comment = "changed";
  assert.throws(() => checkPreview(preview, payload, 12), rejects("preview"));
});

test("five years of synthetic daily expenses round-trip without changing measurements or comments", async () => {
  const rows = Array.from({ length: 1827 }, (_, i) => ({
    ...expense, id: i + 1, date: new Date(Date.UTC(2020, 0, 1 + i)).toISOString().slice(0, 10),
    amountKopecks: 1250 + i, odometerKm: i * 50 + 10, comment: "Record " + i,
  }));
  const { file, payload } = await packJournal(rows, 21, "RUB");
  const opened = await openJournal(file, "RUB");
  assert.deepEqual(opened.payload.entries, payload.entries);
  assert.equal(opened.payload.entries.at(-1)?.date, "2024-12-31");
  assert.equal(opened.payload.entries.at(-1)?.odometerKm, rows.at(-1)?.odometerKm);
});
