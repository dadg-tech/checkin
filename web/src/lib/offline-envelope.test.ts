import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import type { CarOption, CarResponse, User } from "@shared/types";
import {
  clearOfflineEnvelope,
  loadOfflineEnvelope,
  offlineSessionAllowsMiniAppUser,
  parseOfflineEnvelope,
  saveOfflineCarEnvelope,
  saveOfflineEnvelope,
  saveOfflineSessionEnvelope,
  sessionFromOfflineEnvelope,
} from "./offline-envelope.ts";

const user: User = {
  id: 7,
  telegramId: 101,
  displayName: "Водитель",
  carLimit: 5,
  activeCarCount: 1,
  notifications: { dueSoon: true, overdue: true, monthlyReport: false, missedFuel: true },
};

const carOption: CarOption = {
  onboardingPending: false,
  id: 12,
  name: "Тигуан",
  archivedAt: null,
  accessRole: "owner",
  writesAllowed: true,
};

const carResponse: CarResponse = {
  id: 12,
  name: "Тигуан",
  archivedAt: null,
  accessRole: "owner",
  writesAllowed: true,
  spec: "2.0 TSI",
  plate: "А 418 МР 777",
  odometerKm: 84_200,
  odometerUpdatedAt: "2026-12-10",
  photoUrl: null,
  photoFocalY: 55,
  photoStyle: "cover",
  bodyCode: "5N",
  coverCatalogId: "vw-tiguan",
  coverSource: "catalog",
  coverUrl: "/cover.webp",
  coverShareUrl: "/share.webp",
  fuelStats: { avgLitersPer100Km: 9.2, lastPricePerLiterKopecks: 6_300 },
};

function storage(t: TestContext) {
  const values = new Map<string, string>();
  const localStorage = {
    get length() { return values.size; },
    key: (i: number) => [...values.keys()][i] ?? null,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  };
  Object.defineProperty(globalThis, "window", {
    configurable: true, value: { localStorage },
  });
  t.after(() => { Reflect.deleteProperty(globalThis, "window"); });
  return localStorage;
}

test("offline envelope round-trips session and selected car without secrets", (t) => {
  const local = storage(t);
  assert.equal(saveOfflineSessionEnvelope({ user, cars: [carOption] }), true);
  assert.equal(loadOfflineEnvelope()?.car, null);
  assert.equal(saveOfflineCarEnvelope(user.id, carResponse), true);
  const loaded = loadOfflineEnvelope();
  assert.equal(loaded?.version, 1);
  assert.equal(loaded?.userId, user.id);
  assert.equal(loaded?.cars.length, 1);
  assert.equal(loaded?.car?.id, 12);
  assert.equal(loaded?.car?.odometerKm, 84_200);
  assert.doesNotMatch(local.getItem("checkin:offline-envelope:v1") ?? "", /session|token|cookie|receipt/i);

  // Saving a fresh cars list keeps the selected car only while it still exists.
  saveOfflineSessionEnvelope({ user: { ...user, displayName: "Новое имя" }, cars: [carOption] });
  assert.equal(loadOfflineEnvelope()?.car?.id, 12);
  saveOfflineSessionEnvelope({ user, cars: [] });
  assert.equal(loadOfflineEnvelope()?.car, null);
  assert.equal(saveOfflineCarEnvelope(user.id, carResponse), false);

  clearOfflineEnvelope();
  assert.equal(loadOfflineEnvelope(), null);
});

test("offline sessions keep disabled modules after saving the selected car", (t) => {
  storage(t);
  const features = { bmw: false, club: false, pilot: true };
  assert.equal(saveOfflineSessionEnvelope({ user, features, cars: [carOption] }), true);
  assert.equal(saveOfflineCarEnvelope(user.id, carResponse), true);
  assert.deepEqual(sessionFromOfflineEnvelope(loadOfflineEnvelope()!).features, features);
});

test("offline envelope rejects corrupt or mismatched data", (t) => {
  const local = storage(t);
  saveOfflineEnvelope({ user, cars: [carOption], car: carResponse });
  const valid = JSON.parse(local.getItem("checkin:offline-envelope:v1")!) as Record<string, unknown>;
  assert.ok(parseOfflineEnvelope(JSON.stringify(valid)));
  assert.equal(parseOfflineEnvelope("{"), null);
  assert.equal(parseOfflineEnvelope(JSON.stringify({ ...valid, version: 2 })), null);
  assert.equal(parseOfflineEnvelope(JSON.stringify({ ...valid, userId: 99 })), null);
  assert.equal(parseOfflineEnvelope(JSON.stringify({ ...valid, extra: true })), null);
  assert.equal(parseOfflineEnvelope(JSON.stringify({ ...valid, car: { ...carResponse, id: 99 } })), null);
  assert.equal(parseOfflineEnvelope(JSON.stringify({ ...valid, cars: [{ id: "12" }] })), null);

  local.setItem("checkin:offline-envelope:v1", "{broken");
  assert.equal(loadOfflineEnvelope(), null);
  assert.equal(local.getItem("checkin:offline-envelope:v1"), null);
});

test("offline Mini App fallback only opens the cached envelope owner's garage", (t) => {
  storage(t);
  saveOfflineEnvelope({ user, cars: [carOption] });
  const envelope = loadOfflineEnvelope()!;
  assert.equal(offlineSessionAllowsMiniAppUser(envelope, user.telegramId), true);
  // A different Telegram user's launch must never see the cached envelope.
  assert.equal(offlineSessionAllowsMiniAppUser(envelope, user.telegramId + 1), false);
  // A launch without a user id may reopen the envelope already cached on this device.
  assert.equal(offlineSessionAllowsMiniAppUser(envelope, null), true);
  assert.equal(offlineSessionAllowsMiniAppUser(null, null), false);
  assert.equal(offlineSessionAllowsMiniAppUser(null, user.telegramId), false);
});

test("synthetic session restores only the minimal authenticated garage", (t) => {
  storage(t);
  saveOfflineEnvelope({ user, access: { status: "club_member", tier: "club", source: "channel", checkedAt: null }, cars: [carOption] });
  const envelope = loadOfflineEnvelope()!;
  const session = sessionFromOfflineEnvelope(envelope);
  assert.equal(session.authenticated, true);
  assert.equal(session.user?.id, 7);
  assert.deepEqual(session.cars, [carOption]);
  assert.equal(session.access?.status, "club_member");
  assert.equal(session.isAdmin, false);
  assert.deepEqual(session.authModes, {
    telegramOidc: false, telegramMiniApp: false, devBypass: false, invitations: false,
  });
});

test("offline car details cannot relabel the stored ledger", t => {
  storage(t);
  assert.ok(saveOfflineSessionEnvelope({ user, cars: [{ ...carOption, currency: "EUR" }] }));
  assert.equal(saveOfflineCarEnvelope(user.id, { ...carResponse, currency: "USD" }), false);
  assert.ok(saveOfflineCarEnvelope(user.id, { ...carResponse, currency: "EUR" }));
  assert.equal(loadOfflineEnvelope()?.car?.currency, "EUR");
  assert.ok(saveOfflineSessionEnvelope({ user, cars: [carOption] }));
  assert.equal(loadOfflineEnvelope()?.car, null);
});

test("offline envelope keeps cars of every family role", (t) => {
  storage(t);
  for (const accessRole of ["owner", "editor", "fuel_only", "viewer"] as const) {
    assert.equal(saveOfflineSessionEnvelope({ user, cars: [{ ...carOption, accessRole }] }), true, accessRole);
    assert.equal(saveOfflineCarEnvelope(user.id, { ...carResponse, accessRole }), true, accessRole);
    assert.equal(loadOfflineEnvelope()?.car?.accessRole, accessRole);
  }
});

test("a session that cannot be stored replaces the older offline copy", (t) => {
  storage(t);
  assert.equal(saveOfflineSessionEnvelope({ user, cars: [carOption] }), true);
  const unknown = { ...carOption, accessRole: "future_role" } as unknown as CarOption;
  assert.equal(saveOfflineSessionEnvelope({ user, cars: [unknown] }), false);
  assert.equal(loadOfflineEnvelope(), null);
});
