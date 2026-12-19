import assert from "node:assert/strict";
import test from "node:test";
import { estimateReviewDraftId } from "./estimate-review.ts";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

test("estimate review session is stable until the check changes", () => {
  const first = estimateReviewDraftId(7, 1, "  Замена масла 1800  ");
  assert.match(first, uuid);
  assert.equal(estimateReviewDraftId(7, 1, "Замена масла 1800"), first);
  assert.notEqual(estimateReviewDraftId(7, 2, "Замена масла 1800"), first);
  assert.notEqual(estimateReviewDraftId(8, 1, "Замена масла 1800"), first);
  assert.notEqual(estimateReviewDraftId(7, 1, "Фильтр 500"), first);
  assert.equal(estimateReviewDraftId(0, 1, "Замена масла 1800"), "");
  assert.equal(estimateReviewDraftId(7, 0, "Замена масла 1800"), "");
  assert.equal(estimateReviewDraftId(7, 1, "   "), "");
});
