import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import type { Expense, ParkingSession, ServiceLog } from "@shared/types";
import { clearBrowserAccount } from "./browser-account.ts";
import {
  buildSavedPlaceHistory, clearSavedPlaceConflicts, clearSavedPlacesForUser, clearSavedPlacesPending,
  createSavedPlace, filterSavedPlaces, fuelPricePerLiterKopecks, hasPendingSavedPlaces, hasUnresolvedSavedPlaceConflicts,
  keepLocalSavedPlaceConflicts, lastSavedPlacePrice, loadSavedPlaceConflicts, loadSavedPlaces, loadSavedPlacesPending, loadSavedPlacesPendingMeta,
  markSavedPlacesPending, parseSavedPlaceConflicts, parseSavedPlaces, saveSavedPlaceConflicts,
  savedPlaceDirections, savedPlaceFromParking, savedPlaceLinkCandidates, savedPlacesConflictsKey, savedPlacesKey,
  savedPlacesPendingKey, saveSavedPlaces, sameSavedPlaceCoordinates, suggestSavedPlaceLinks, updateSavedPlace,
  withSavedPlaceDismissal, withSavedPlaceFavorite, withSavedPlaceLink,
} from "./saved-places.ts";

function memoryStorage() {
  const values = new Map<string, string>();
  return {
    get length() { return values.size; },
    key: (index: number) => [...values.keys()][index] ?? null,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  };
}

function storage(t: TestContext) {
  const local = memoryStorage();
  const session = memoryStorage();
  Object.defineProperty(globalThis, "window", {
    configurable: true, value: Object.assign(new EventTarget(), { localStorage: local }),
  });
  Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: session });
  t.after(() => {
    Reflect.deleteProperty(globalThis, "window");
    Reflect.deleteProperty(globalThis, "sessionStorage");
  });
  return local;
}

function fuelExpense(overrides: Partial<Expense> = {}): Expense {
  return {
    id: 1, date: "2026-05-12", category: "fuel", amountKopecks: 250000, liters: 40, odometerKm: 80000,
    isFullTank: true, missedPrevious: false, comment: "Лукойл АИ-95", source: "manual", attachmentCount: 0,
    createdAt: "2026-05-12T10:00:00Z", updatedAt: "2026-05-12T10:00:00Z", ...overrides,
  };
}

function serviceLog(overrides: Partial<ServiceLog> = {}): ServiceLog {
  return {
    id: 5, kind: "service", title: "СТО Ленина — замена масла", doneDate: "2026-06-01", odometerKm: 81000,
    amountKopecks: 800000, comment: "", maintenanceItemId: null, issueId: null, expenseId: null,
    attachmentCount: 0, createdAt: "2026-06-01T10:00:00Z", updatedAt: "2026-06-01T10:00:00Z", ...overrides,
  };
}

test("saved places stay private to the account and selected car", t => {
  const local = storage(t);
  const fuel = createSavedPlace({
    name: "  Лукойл на Ленина  ", category: "fuel", latitude: 55.751234, longitude: 37.618567,
    favorite: true, note: "  у входа ", address: "  Ленина, 1 ",
  }, 1000);
  assert.equal(fuel.name, "Лукойл на Ленина");
  assert.equal(fuel.note, "у входа");
  assert.equal(fuel.latitude, 55.75123);
  const parking = createSavedPlace({ name: "Parking B", category: "parking", latitude: 55.76, longitude: 37.62 }, 2000);
  const otherAccount = createSavedPlace({ name: "Other account", category: "service", latitude: 55.7, longitude: 37.6 }, 3000);
  assert.ok(saveSavedPlaces(7, 12, [fuel]));
  assert.ok(saveSavedPlaces(7, 13, [parking]));
  assert.ok(saveSavedPlaces(71, 12, [otherAccount]));
  assert.deepEqual(loadSavedPlaces(7, 12), [fuel]);
  assert.deepEqual(loadSavedPlaces(7, 13), [parking]);
  assert.deepEqual(loadSavedPlaces(71, 12), [otherAccount]);
  assert.deepEqual(loadSavedPlaces(7, 99), []);
  assert.equal(local.getItem(savedPlacesKey(7, 12)), JSON.stringify([fuel]));
  assert.deepEqual(parseSavedPlaces([fuel]), [fuel]);
  assert.equal(parseSavedPlaces([{ ...fuel, latitude: 120 }]), null);
  markSavedPlacesPending(7, 12, 100, [fuel]);
  assert.equal(loadSavedPlacesPending(7, 12), 100);
  assert.deepEqual(loadSavedPlacesPendingMeta(7, 12)?.basePlaces, [fuel]);
  assert.equal(local.getItem(savedPlacesPendingKey(7, 12)), JSON.stringify({ revision: 100, basePlaces: [fuel] }));
  clearSavedPlacesPending(7, 12, 99);
  assert.equal(loadSavedPlacesPending(7, 12), 100);
  clearSavedPlacesPending(7, 12, 100);
  assert.equal(loadSavedPlacesPending(7, 12), null);
  markSavedPlacesPending(7, 13, 200);
  assert.equal(hasPendingSavedPlaces(), true);
  const conflicts = [{
    id: fuel.id, name: fuel.name, reason: "deleted_locally_edited_server" as const,
    local: null, server: fuel,
  }];
  assert.deepEqual(parseSavedPlaceConflicts(conflicts), conflicts);
  assert.equal(parseSavedPlaceConflicts([{ ...conflicts[0], reason: "unknown" }]), null);
  assert.ok(saveSavedPlaceConflicts(7, 12, conflicts));
  assert.deepEqual(loadSavedPlaceConflicts(7, 12), conflicts);
  assert.equal(local.getItem(savedPlacesConflictsKey(7, 12)), JSON.stringify(conflicts));
  assert.equal(hasUnresolvedSavedPlaceConflicts(), true);
  clearBrowserAccount(7);
  assert.equal(hasPendingSavedPlaces(), false);
  assert.equal(hasUnresolvedSavedPlaceConflicts(), false);
  assert.equal(local.getItem(savedPlacesConflictsKey(7, 12)), null);
  assert.deepEqual(loadSavedPlaces(7, 12), []);
  assert.deepEqual(loadSavedPlaces(7, 13), []);
  assert.equal(local.getItem(savedPlacesPendingKey(7, 13)), null);
  assert.deepEqual(loadSavedPlaces(71, 12), [otherAccount]);
  saveSavedPlaceConflicts(71, 12, [{ id: otherAccount.id, name: otherAccount.name, reason: "edited_both", local: otherAccount, server: otherAccount }]);
  clearSavedPlaceConflicts(71, 12);
  assert.deepEqual(loadSavedPlaceConflicts(71, 12), []);
  saveSavedPlaceConflicts(71, 12, [{ id: otherAccount.id, name: otherAccount.name, reason: "edited_both", local: otherAccount, server: otherAccount }]);
  clearSavedPlacesForUser(71);
  assert.deepEqual(loadSavedPlaces(71, 12), []);
  assert.deepEqual(loadSavedPlaceConflicts(71, 12), []);
});

test("malformed or invalid stored places are ignored and cannot be written", t => {
  const local = storage(t);
  local.setItem(savedPlacesKey(7, 12), "{broken");
  assert.deepEqual(loadSavedPlaces(7, 12), []);
  local.setItem(savedPlacesKey(7, 12), JSON.stringify([{ id: "not-a-uuid", name: "", category: "fuel", address: "", note: "", latitude: 120, longitude: 0, favorite: false, expenseIds: [], serviceLogIds: [], createdAt: 0, updatedAt: 0 }]));
  assert.deepEqual(loadSavedPlaces(7, 12), []);
  const place = createSavedPlace({ name: "Fuel", category: "fuel", latitude: 55.75, longitude: 37.61 }, 1);
  assert.equal(saveSavedPlaces(7, 12, [{ ...place, latitude: 120 }]), false);
  assert.equal(saveSavedPlaces(0, 12, [place]), false);
  assert.deepEqual(loadSavedPlaces(7, 12), []);
});

test("keeping the local conflict pin moves its links and preserves unrelated records", () => {
  const input = { category: "service" as const, latitude: 55.75, longitude: 37.61 };
  const first = { ...createSavedPlace({ ...input, name: "First" }, 1), expenseIds: [42, 7], serviceLogIds: [7, 42] };
  const second = createSavedPlace({ ...input, name: "Second" }, 2);
  const local = { ...second, expenseIds: [42], serviceLogIds: [7] };
  const places = [first, second];
  const conflicts = parseSavedPlaceConflicts([
    { id: second.id, name: second.name, reason: "edited_both", local, server: second },
  ]);
  assert.ok(conflicts);
  assert.deepEqual(keepLocalSavedPlaceConflicts(places, conflicts, 3), [
    { ...first, expenseIds: [7], serviceLogIds: [42], updatedAt: 3 },
    local,
  ]);
  assert.deepEqual(first.expenseIds, [42, 7]);
  assert.deepEqual(first.serviceLogIds, [7, 42]);
});

test("filters by category and favorites while keeping the order deterministic", () => {
  const a = createSavedPlace({ name: "A", category: "fuel", latitude: 55.75, longitude: 37.61 }, 1);
  const b = createSavedPlace({ name: "B", category: "service", latitude: 55.76, longitude: 37.62, favorite: true }, 2);
  const c = createSavedPlace({ name: "C", category: "fuel", latitude: 55.77, longitude: 37.63, favorite: true }, 3);
  const places = [a, b, c];
  assert.deepEqual(filterSavedPlaces(places, { category: "fuel", favoritesOnly: false }).map(place => place.name), ["C", "A"]);
  assert.deepEqual(filterSavedPlaces(places, { category: "all", favoritesOnly: true }).map(place => place.name), ["C", "B"]);
  assert.deepEqual(filterSavedPlaces(places, { category: "parking", favoritesOnly: false }), []);
  assert.deepEqual(places.map(place => place.name), ["A", "B", "C"]);
});

test("parking coordinates are reused with city, zone and rate", () => {
  const session: ParkingSession = {
    id: 9, carId: 12, spotNote: "P2", zoneCode: "1001", cityCode: "msk",
    latitude: 55.751234, longitude: 37.618567, hasPhoto: false, startedAt: "2026-05-12T10:00:00Z",
    expiresAt: null, warnMinutes: 10, warnSentAt: null, hourlyRateKopecks: 15000, expenseId: null,
    createdBy: null, endedAt: null, createdAt: "2026-05-12T10:00:00Z", updatedAt: "2026-05-12T10:00:00Z",
  };
  const place = savedPlaceFromParking(session, undefined, 1000);
  assert.equal(place.category, "parking");
  assert.equal(place.name, "P2");
  assert.equal(place.latitude, 55.75123);
  assert.equal(place.longitude, 37.61857);
  assert.deepEqual(place.parking, { cityCode: "msk", zoneCode: "1001", hourlyRateKopecks: 15000 });
  assert.ok(sameSavedPlaceCoordinates(place, { latitude: 55.751234, longitude: 37.618567 }));
  assert.equal(savedPlaceFromParking(session, "Мой двор").name, "Мой двор");
  assert.throws(() => savedPlaceFromParking({ ...session, latitude: null, longitude: null }));
});

test("suggestions stay for review and history labels recorded fuel prices", () => {
  const place = createSavedPlace({
    name: "Лукойл на Ленина", category: "fuel", latitude: 55.75, longitude: 37.61,
  }, 1000);
  const matching = fuelExpense({ id: 1, date: "2026-05-12", amountKopecks: 250000, liters: 40 });
  const otherBrand = fuelExpense({ id: 2, date: "2026-06-10", comment: "Роснефть", amountKopecks: 90000, liters: 15 });
  const refund = fuelExpense({ id: 3, date: "2026-06-12", comment: "Лукойл", isRefund: true, refundOfExpenseId: 1 });
  const suggestions = suggestSavedPlaceLinks(place, [otherBrand, matching, refund], [], [place]);
  assert.deepEqual(suggestions.map(item => item.kind === "expense" ? item.expense.id : -1), [1]);
  assert.equal(suggestions[0]?.kind === "expense" ? suggestions[0].matchedBy : "", "brand");
  assert.deepEqual(place.expenseIds, []);

  const linked = withSavedPlaceLink(place, "expense", 1, true, 2000);
  assert.deepEqual(linked.expenseIds, [1]);
  assert.deepEqual(suggestSavedPlaceLinks(linked, [matching, otherBrand], [], [linked]), []);
  const unlinked = withSavedPlaceLink(linked, "expense", 1, false, 3000);
  assert.deepEqual(unlinked.expenseIds, []);

  const visitLog = serviceLog({ id: 5, title: "Лукойл на Ленина", doneDate: "2026-04-01", amountKopecks: 120000 });
  const historyPlace = withSavedPlaceLink(withSavedPlaceLink(place, "expense", matching.id, true), "service", visitLog.id, true);
  const visits = buildSavedPlaceHistory(historyPlace, [matching, refund], [visitLog]);
  assert.deepEqual(visits.map(visit => visit.kind), ["expense", "service"]);
  assert.equal(fuelPricePerLiterKopecks(matching), 6250);
  const price = lastSavedPlacePrice(visits);
  assert.deepEqual(price, { kind: "fuelPerLiter", kopecks: 6250, date: "2026-05-12" });
  assert.equal(lastSavedPlacePrice([{ kind: "service", log: visitLog }])?.kind, "amount");
  const candidates = savedPlaceLinkCandidates({ ...place, category: "service" }, [otherBrand, fuelExpense({ id: 6, category: "service" })], [visitLog], []);
  assert.deepEqual(candidates.map(item => item.kind), ["expense", "service"]);
  assert.deepEqual(withSavedPlaceFavorite(place, true, 4000).favorite, true);
  assert.deepEqual(updateSavedPlace(place, {
    name: "Лукойл", category: "fuel", address: "Ленина, 1", note: "", latitude: 55.75, longitude: 37.61,
  }, 5000).address, "Ленина, 1");
});

test("suggestions and manual candidates exclude records linked anywhere or dismissed on this pin", () => {
  const place = createSavedPlace({ name: "СТО Ленина", category: "service", latitude: 55.75, longitude: 37.61 });
  const other = {
    ...createSavedPlace({ name: "СТО Ленина 2", category: "service", latitude: 55.76, longitude: 37.62 }),
    expenseIds: [1], serviceLogIds: [5],
  };
  const dismissedExpense = withSavedPlaceDismissal(place, "expense", 2);
  assert.ok(dismissedExpense);
  const dismissed = withSavedPlaceDismissal(dismissedExpense, "service", 6);
  assert.ok(dismissed);
  const expenses = [1, 2, 3].map(id => fuelExpense({ id, category: "service", comment: "СТО Ленина" }));
  const logs = [5, 6, 7].map(id => serviceLog({ id }));
  for (const getMatches of [suggestSavedPlaceLinks, savedPlaceLinkCandidates]) {
    const ids = (pin: typeof place) => getMatches(pin, expenses, logs, [pin, other])
      .map(match => match.kind === "expense" ? match.expense.id : match.log.id);
    assert.deepEqual(ids(dismissed), [7, 3]);
    assert.deepEqual(ids(other), [7, 6, 3, 2]);
  }
  assert.equal(withSavedPlaceLink(dismissed, "expense", 2, true).dismissedExpenseIds, undefined);
  assert.equal(withSavedPlaceLink(dismissed, "service", 6, true).dismissedServiceLogIds, undefined);
  assert.deepEqual(parseSavedPlaces([{ ...other, dismissedExpenseIds: [3, 1, 2, 3] }])?.[0]?.dismissedExpenseIds, [2, 3]);
  assert.equal(parseSavedPlaces([{ ...other, dismissedServiceLogIds: [0] }]), null);
});

test("directions include the saved coordinates", () => {
  const links = savedPlaceDirections({ latitude: 55.75, longitude: 37.61 });
  assert.match(links.yandex, /rtext=~55\.75,37\.61/);
  assert.match(links.twoGis, /2gis\.ru\/geo\/37\.61,55\.75/);
});

test("an address may replace both coordinates, never just one", () => {
  const addressOnly = createSavedPlace({ name: "Garage", category: "service", address: "Main St", latitude: null, longitude: null });
  assert.deepEqual(parseSavedPlaces([addressOnly]), [addressOnly]);
  assert.equal(parseSavedPlaces([{ ...addressOnly, address: " " }]), null);
  assert.equal(parseSavedPlaces([{ ...addressOnly, latitude: 42 }]), null);
  assert.equal(parseSavedPlaces([{ ...addressOnly, longitude: 12 }]), null);
  assert.equal(sameSavedPlaceCoordinates(addressOnly, { latitude: 0, longitude: 0 }), false);
  const mapped = updateSavedPlace(addressOnly, { ...addressOnly, latitude: 0, longitude: 0 });
  assert.ok(sameSavedPlaceCoordinates(mapped, { latitude: 0, longitude: 0 }));
  assert.deepEqual(parseSavedPlaces([addressOnly, mapped]), [addressOnly, mapped]);
});
