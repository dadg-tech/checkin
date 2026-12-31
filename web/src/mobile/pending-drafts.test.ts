import assert from "node:assert/strict";
import test from "node:test";
import type { InboundEmailDraft } from "@shared/types";
import { createEmptyDraft, generateIdempotencyKey, validateExpenseDraft } from "../lib/draft.ts";
import { draftFields, type StoredExpenseDraft } from "../lib/expense-drafts.ts";
import {
  inboundDraftComment,
  inboundDraftToExpenseDraft,
  localDraftExpenseRequest,
} from "./pending-drafts.ts";

function inbound(overrides: Partial<InboundEmailDraft> = {}): InboundEmailDraft {
  return {
    id: 1,
    carId: 12,
    date: "2026-11-03",
    amountKopecks: 249550,
    category: "fuel",
    merchant: "Лукойл",
    liters: 42.5,
    comment: "",
    sourceLabel: "Яндекс Заправки",
    status: "pending",
    createdAt: "2026-11-03T10:00:00Z",
    ...overrides,
  };
}

function local(overrides: Partial<StoredExpenseDraft> = {}): StoredExpenseDraft {
  const draft = { ...createEmptyDraft("wash", "2026-11-05"), amountInput: "1 200", comment: "Мойка" };
  return {
    version: 1,
    userId: 7,
    carId: 12,
    idempotencyKey: generateIdempotencyKey(),
    initialCategory: "wash",
    updatedAt: Date.now(),
    templateId: null,
    status: "editing",
    fields: draftFields(draft),
    ...overrides,
  };
}

test("inbound draft prefills amount, category, date, merchant and fuel liters", () => {
  const expense = inboundDraftToExpenseDraft(inbound());
  assert.equal(expense.amountInput, "2495.50");
  assert.equal(expense.category, "fuel");
  assert.equal(expense.date, "2026-11-03");
  assert.equal(expense.comment, "Лукойл");
  assert.equal(expense.litersInput, "42.5");
  assert.equal(expense.isFullTank, false);

  const wash = inboundDraftToExpenseDraft(inbound({
    category: "wash", liters: null, amountKopecks: 50000, date: "2026-11-04",
    comment: "Мойка · Лукойл", merchant: "Лукойл",
  }));
  assert.equal(wash.amountInput, "500");
  assert.equal(wash.category, "wash");
  assert.equal(wash.date, "2026-11-04");
  assert.equal(wash.comment, "Мойка · Лукойл");
  assert.equal(wash.litersInput, "");
});

test("an edited inbound refuel keeps unknown tank status through save and local recovery", () => {
  const draft = inboundDraftToExpenseDraft(inbound());
  const result = validateExpenseDraft({ ...draft, amountInput: "2500" });
  assert.ok(result.ok);
  assert.equal(result.payload.tankStatus, "unknown");
  const recovered = localDraftExpenseRequest(local({ fields: draftFields(draft), inboundDraftId: 1 }));
  assert.equal(recovered?.tankStatus, "unknown");
});

test("the selected inbound category controls category-specific defaults", () => {
  const fuel = inboundDraftToExpenseDraft(inbound({ category: "service", liters: null }), { category: "fuel", mileage: "84000" });
  assert.equal(fuel.category, "fuel");
  assert.equal(fuel.odometerInput, "84000");
  assert.equal(fuel.isFullTank, false);
  assert.equal(fuel.tankStatus, "unknown");

  const wash = inboundDraftToExpenseDraft(inbound(), { category: "wash" });
  assert.equal(wash.litersInput, "");
  assert.equal(wash.tankStatus, undefined);
});

test("inbound merchant is added when the source comment omits it", () => {
  assert.equal(inboundDraftComment(inbound({ comment: "Яндекс Заправки", merchant: "Лукойл" })), "Яндекс Заправки · Лукойл");
  assert.equal(inboundDraftComment(inbound({ comment: "", merchant: "Пятёрочка" })), "Пятёрочка");
});

test("local draft confirms only when complete and not awaiting review", () => {
  const entry = local();
  const request = localDraftExpenseRequest(entry, "RUB");
  assert.ok(request);
  assert.equal(request.category, "wash");
  assert.equal(request.amountKopecks, 120000);
  assert.equal(request.date, "2026-11-05");
  assert.equal(request.comment, "");
  assert.equal(localDraftExpenseRequest({ ...entry, status: "check" }, "RUB"), null);
  const empty = { ...entry, fields: draftFields(createEmptyDraft("wash", "2026-11-05")) };
  assert.equal(localDraftExpenseRequest(empty, "RUB"), null);
});

test("one-tap confirmation keeps the template and explicit trip choice", () => {
  for (const tripId of [0, 19]) {
    const request = localDraftExpenseRequest(local({ templateId: 23, tripId, inboundDraftId: 41 }), "RUB");
    assert.equal(request?.templateId, 23);
    assert.equal(request?.tripId, tripId);
    assert.equal(request?.inboundDraftId, 41);
  }
});
