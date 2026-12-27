import assert from "node:assert/strict";
import test from "node:test";
import { documentsWithoutWarranty, suggestedWarrantyMonths, warrantyFollowUp } from "./warranty-review.ts";

test("only attached records without a linked warranty appear in document review", () => {
  const records = [
    { target: { expenseId: 5 }, count: 1 },
    { target: { serviceLogId: 5 }, count: 2 },
    { target: { serviceLogId: 2 }, count: 0 },
    { target: { expenseId: 8 }, count: 1 },
  ];
  assert.deepEqual(documentsWithoutWarranty(records, [{ expenseId: 5 }, { expenseId: 5 }]), [records[1], records[3]]);
  assert.deepEqual(documentsWithoutWarranty(records, [{ serviceLogId: 5 }, { expenseId: 8 }]), [records[0]]);
  assert.equal(records.length, 4);
});

test("warranty follow-up responds to an attached receipt and server expiry status", () => {
  const active = { expired: false, dueSoon: false, attachmentCount: 0 };
  assert.equal(warrantyFollowUp(active), "attachReceipt");
  assert.equal(warrantyFollowUp({ ...active, attachmentCount: 1 }), null);
  assert.equal(warrantyFollowUp({ ...active, dueSoon: true }), "findReceipt");
  assert.equal(warrantyFollowUp({ ...active, dueSoon: true, attachmentCount: 1 }), "reviewTerms");
  assert.equal(warrantyFollowUp({ ...active, dueSoon: true, expired: true }), null);
});

test("suggest only a single unqualified warranty duration available in the work order form", () => {
  assert.equal(suggestedWarrantyMonths("Замена масла 8000\nГарантия: 6 мес.\r\nИтого 8000"), 6);
  assert.equal(suggestedWarrantyMonths("Гарантия 2 года"), 24);
  assert.equal(suggestedWarrantyMonths("Warranty — 1 year"), 12);
  assert.equal(suggestedWarrantyMonths("Warranty 3 months"), 3);
  for (const text of ["", "Гарантия на работы 6 мес.", "Warranty: 0 months", "Warranty 4 years",
    "Гарантия 12 месяцев или 5000 км", "Гарантия 6 мес.\nГарантия 3 мес.", "No warranty 12 months"]) {
    assert.equal(suggestedWarrantyMonths(text), null, text);
  }
});
