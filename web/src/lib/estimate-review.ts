import type { RetentionDraftEvent } from "@shared/types";
import { generateIdempotencyKey } from "./draft.ts";

// The flow belongs to one mounted draft. Never retain a copy of the estimate text.
export function createEstimateReview() {
  const draftId = generateIdempotencyKey();
  const observed = new Set<string>();
  return {
    draftId,
    observe(carId: number, event: Extract<RetentionDraftEvent, `estimate_${string}`>) {
      const key = `${carId}:${event}`;
      if (carId <= 0 || observed.has(key)) return;
      observed.add(key);
      return { event, draftId };
    },
  };
}
