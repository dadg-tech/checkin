import { generateIdempotencyKey } from "./draft.ts";

const sessions = new Map<string, string>();

// One id per car, explicit review generation and text. Re-renders reuse it.
// A new check or a saved estimate opens the next generation.
export function estimateReviewDraftId(carId: number, generation: number, text: string): string {
  const normalized = text.trim();
  if (carId <= 0 || generation <= 0 || normalized === "") return "";
  const key = `${carId}:${generation}:${normalized}`;
  const existing = sessions.get(key);
  if (existing) return existing;
  const id = generateIdempotencyKey();
  sessions.set(key, id);
  return id;
}
