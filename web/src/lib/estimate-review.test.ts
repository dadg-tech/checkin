import assert from "node:assert/strict";
import test from "node:test";
import { createEstimateReview } from "./estimate-review.ts";

test("a draft shares one anonymous id across stages, and rerenders never count twice", () => {
  const review = createEstimateReview();
  assert.match(review.draftId, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal(review.observe(0, "estimate_started"), undefined);
  for (const event of ["estimate_started", "estimate_reviewed", "estimate_report_shown", "estimate_save_confirmed", "estimate_checkout_started", "estimate_purchase_confirmed", "estimate_paid_report_shown"] as const) {
    assert.deepEqual(review.observe(7, event), { event, draftId: review.draftId });
    assert.equal(review.observe(7, event), undefined);
  }
  assert.notEqual(createEstimateReview().draftId, review.draftId);
});
