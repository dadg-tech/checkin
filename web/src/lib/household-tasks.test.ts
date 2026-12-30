import assert from "node:assert/strict";
import test from "node:test";
import { createCarApi } from "./api.ts";
import { loadCatalog } from "./i18n.ts";

test("family requests include the selected role and use the scoped member endpoint", async (t) => {
  const requests: Array<{ url: string; init: RequestInit }> = [];
  t.mock.method(globalThis, "fetch", (url: string, init: RequestInit) => {
    requests.push({ url, init });
    if (init.method === "PATCH") return Promise.resolve(new Response(null, { status: 204 }));
    return Promise.resolve(Response.json({ id: 10, role: "viewer" }, { status: 201 }));
  });
  const car = createCarApi(7);
  assert.equal((await car.createFamilyInvite("viewer-invite", "viewer")).role, "viewer");
  await car.updateFamilyMemberRole(12, "fuel_only");
  assert.equal(requests[0]?.url, "/api/v1/cars/7/family/invites");
  assert.equal(new Headers(requests[0]?.init.headers).get("Idempotency-Key"), "viewer-invite");
  assert.deepEqual(JSON.parse(String(requests[0]?.init.body)), { role: "viewer" });
  assert.equal(requests[1]?.url, "/api/v1/cars/7/family/members/12");
  assert.equal(requests[1]?.init.method, "PATCH");
  assert.deepEqual(JSON.parse(String(requests[1]?.init.body)), { role: "fuel_only" });
});

test("maintenance assignment calls preserve a user ID and an explicit null", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", (_url: string, init: RequestInit) =>
    Promise.resolve(Response.json(JSON.parse(String(init.body)))));
  const car = createCarApi(7);
  const created = await car.createMaintenanceItem({ kind: "service", title: "Oil", assignedUserId: 12 });
  assert.equal(created.assignedUserId, 12);
  const updated = await car.updateMaintenanceItem(9, { assignedUserId: null });
  assert.equal(updated.assignedUserId, null);
  assert.equal(fetch.mock.calls[1]?.arguments[0], "/api/v1/cars/7/maintenance/9");
});

test("viewer role and maintenance assignment labels are localized", async () => {
  const [en, ru] = await Promise.all([loadCatalog("en"), loadCatalog("ru")]);
  assert.equal(en["FamilyAccessSection.roleViewer"], "Viewer");
  assert.equal(ru["FamilyAccessSection.roleViewer"], "Наблюдатель");
  assert.equal(en["MaintenanceAssigneeField.unassigned"], "Unassigned");
  assert.equal(ru["MaintenanceAssigneeField.unassigned"], "Не назначен");
});
