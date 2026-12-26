import { z } from "zod";
import type { ParkingSession } from "@shared/types";
import { estimateParkingCostKopecks } from "./parking-sms.ts";

// Only retain references to unpaid sessions in this tab, never the spot, photo or coordinates.
const prefix = (userId: number) => "checkin:parking-later:" + userId + ":";
const pending = z.object({
  id: z.number().int().positive(),
  endedAt: z.iso.datetime({ offset: true }),
  authorId: z.number().int().positive().nullable(),
  estimate: z.number().int().nonnegative(),
});
export type DeferredParking = z.infer<typeof pending>;

export function deferredParking(session: ParkingSession, endedAt: string): DeferredParking {
  return {
    id: session.id, endedAt, authorId: session.createdBy?.id ?? null,
    estimate: estimateParkingCostKopecks(session.startedAt, endedAt, session.hourlyRateKopecks ?? 0),
  };
}

export function loadDeferredParking(userId: number, carId: number): DeferredParking[] {
  try {
    const raw = sessionStorage.getItem(prefix(userId) + carId);
    return raw ? pending.array().parse(JSON.parse(raw)) : [];
  } catch {
    return [];
  }
}

export function saveDeferredParking(userId: number, carId: number, items: DeferredParking[]) {
  const key = prefix(userId) + carId;
  try {
    if (items.length) sessionStorage.setItem(key, JSON.stringify(items));
    else sessionStorage.removeItem(key);
    return true;
  } catch {
    return false;
  }
}

export function clearDeferredParking(userId: number) {
  const start = prefix(userId);
  try {
    for (const key of Object.keys(sessionStorage)) {
      if (key.startsWith(start)) sessionStorage.removeItem(key);
    }
  } catch {
    // The browser may deny access to session storage.
  }
}
