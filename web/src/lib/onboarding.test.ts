import assert from "node:assert/strict";
import test from "node:test";
import { buildWebDeepLink, parseGarageDeepLink } from "./garage-link.ts";
import {
  buildActivationChecklist,
  INTERFACE_TOUR_HIGHLIGHTS,
  INTERFACE_TOUR_VERSION,
  loadChecklistDismissed,
  loadTourBannerDismissed,
  resolveOnboardingRole,
  saveChecklistDismissed,
  saveTourBannerDismissed,
  shouldShowInterfaceTourPrompt,
  trackOnboardingEvent,
} from "./onboarding.ts";

function installMockStorage(initial: Record<string, string> = {}, shouldThrow = false) {
  const store = new Map(Object.entries(initial));
  const previous = Object.getOwnPropertyDescriptor(globalThis, "window");
  const localStorage = {
    getItem(key: string) {
      if (shouldThrow) throw new Error("storage unavailable");
      return store.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      if (shouldThrow) throw new Error("storage unavailable");
      store.set(key, value);
    },
    removeItem(key: string) {
      if (shouldThrow) throw new Error("storage unavailable");
      store.delete(key);
    },
  };
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: { localStorage },
  });
  return () => {
    if (previous) Object.defineProperty(globalThis, "window", previous);
    else Reflect.deleteProperty(globalThis, "window");
  };
}

test("resolveOnboardingRole maps permissions and archive/readOnly flags to owner, editor, or guest", () => {
  assert.equal(resolveOnboardingRole({ manageCar: true, editor: false, readOnly: false, archived: false }), "owner");
  assert.equal(resolveOnboardingRole({ manageCar: false, editor: true, readOnly: false, archived: false }), "editor");
  assert.equal(resolveOnboardingRole({ manageCar: true, editor: false, readOnly: true, archived: false }), "guest");
  assert.equal(resolveOnboardingRole({ manageCar: true, editor: false, readOnly: false, archived: true }), "guest");
  assert.equal(resolveOnboardingRole({ manageCar: false, editor: true, readOnly: true, archived: false }), "guest");
  assert.equal(resolveOnboardingRole({ manageCar: false, editor: true, readOnly: false, archived: true }), "guest");
  assert.equal(resolveOnboardingRole({ manageCar: false, editor: false, readOnly: false, archived: false }), "guest");
});

test("buildActivationChecklist builds 3-step owner checklist and hides when all done or dismissed", () => {
  const fresh = buildActivationChecklist({
    role: "owner",
    onboardingPending: true,
    hasExpenses: false,
    hasMaintenance: false,
    dismissed: false,
  });
  assert.equal(fresh.role, "owner");
  assert.deepEqual(fresh.items.map((item) => item.id), ["car_profile", "first_expense", "maintenance_plan"]);
  assert.deepEqual(fresh.items.map((item) => item.done), [false, false, false]);
  assert.equal(fresh.completedCount, 0);
  assert.equal(fresh.totalCount, 3);
  assert.equal(fresh.allDone, false);
  assert.equal(fresh.visible, true);

  const partial = buildActivationChecklist({
    role: "owner",
    onboardingPending: false,
    hasExpenses: true,
    hasMaintenance: false,
    dismissed: false,
  });
  assert.deepEqual(partial.items.map((item) => item.done), [true, true, false]);
  assert.equal(partial.completedCount, 2);
  assert.equal(partial.allDone, false);
  assert.equal(partial.visible, true);

  const done = buildActivationChecklist({
    role: "owner",
    onboardingPending: false,
    hasExpenses: true,
    hasMaintenance: true,
    dismissed: false,
  });
  assert.equal(done.completedCount, 3);
  assert.equal(done.allDone, true);
  assert.equal(done.visible, false);

  const dismissed = buildActivationChecklist({
    role: "owner",
    onboardingPending: true,
    hasExpenses: false,
    hasMaintenance: false,
    dismissed: true,
  });
  assert.equal(dismissed.visible, false);
});

test("buildActivationChecklist builds 2-step family editor checklist with own-record permissions note", () => {
  const editor = buildActivationChecklist({
    role: "editor",
    onboardingPending: true,
    hasExpenses: false,
    hasMaintenance: true,
    dismissed: false,
  });
  assert.equal(editor.role, "editor");
  assert.deepEqual(editor.items.map((item) => item.id), ["first_expense", "review_maintenance"]);
  assert.deepEqual(editor.items.map((item) => item.done), [false, true]);
  assert.equal(editor.completedCount, 1);
  assert.equal(editor.totalCount, 2);
  assert.equal(editor.allDone, false);
  assert.equal(editor.visible, true);
  assert.match(editor.subtitle, /свои записи/i);

  const editorDone = buildActivationChecklist({
    role: "editor",
    onboardingPending: true,
    hasExpenses: true,
    hasMaintenance: true,
    dismissed: false,
  });
  assert.equal(editorDone.allDone, true);
  assert.equal(editorDone.visible, false);
});

test("buildActivationChecklist builds read-only orientation card for guest without write CTAs", () => {
  const guest = buildActivationChecklist({
    role: "guest",
    onboardingPending: true,
    hasExpenses: false,
    hasMaintenance: false,
    dismissed: false,
  });
  assert.equal(guest.role, "guest");
  assert.deepEqual(guest.items, []);
  assert.equal(guest.completedCount, 0);
  assert.equal(guest.totalCount, 0);
  assert.equal(guest.allDone, false);
  assert.equal(guest.visible, true);

  const dismissedGuest = buildActivationChecklist({
    role: "guest",
    onboardingPending: false,
    hasExpenses: true,
    hasMaintenance: true,
    dismissed: true,
  });
  assert.equal(dismissedGuest.visible, false);
});

test("shouldShowInterfaceTourPrompt distinguishes existing users from new users and seen versions", () => {
  assert.equal(
    shouldShowInterfaceTourPrompt({
      userTourVersion: undefined,
      onboardingPending: false,
      hasPendingOwnedCar: false,
      dismissedLocally: false,
    }),
    true,
  );
  assert.equal(
    shouldShowInterfaceTourPrompt({
      userTourVersion: "v0",
      onboardingPending: false,
      hasPendingOwnedCar: false,
      dismissedLocally: false,
    }),
    true,
  );
  assert.equal(
    shouldShowInterfaceTourPrompt({
      userTourVersion: INTERFACE_TOUR_VERSION,
      onboardingPending: false,
      hasPendingOwnedCar: false,
      dismissedLocally: false,
    }),
    false,
  );
  assert.equal(
    shouldShowInterfaceTourPrompt({
      userTourVersion: undefined,
      onboardingPending: true,
      hasPendingOwnedCar: false,
      dismissedLocally: false,
    }),
    false,
  );
  assert.equal(
    shouldShowInterfaceTourPrompt({
      userTourVersion: undefined,
      onboardingPending: false,
      hasPendingOwnedCar: true,
      dismissedLocally: false,
    }),
    false,
  );
  assert.equal(
    shouldShowInterfaceTourPrompt({
      userTourVersion: undefined,
      onboardingPending: false,
      hasPendingOwnedCar: false,
      dismissedLocally: true,
    }),
    false,
  );
});

test("interface tour highlights link to distinct garage actions", () => {
  const actions = INTERFACE_TOUR_HIGHLIGHTS.map(({ action }) => action);
  assert.ok(actions.length > 0);
  assert.equal(new Set(actions).size, actions.length);
  for (const action of actions) {
    const url = new URL(buildWebDeepLink("https://garage.example.com", 42, action));
    const link = parseGarageDeepLink(url.search);
    assert.equal(link?.carId, 42);
    if (action === "bank") {
      assert.ok(link?.tab === "expenses" && link.bank);
    } else {
      assert.ok(link && "action" in link);
      assert.equal(link.action, action);
    }
  }
});

test("checklist and tour banner dismissal helpers persist safely in localStorage", () => {
  const restore = installMockStorage();
  try {
    assert.equal(loadChecklistDismissed(10, 20), false);
    saveChecklistDismissed(10, 20, true);
    assert.equal(loadChecklistDismissed(10, 20), true);
    assert.equal(loadChecklistDismissed(10, 21), false);
    assert.equal(loadChecklistDismissed(11, 20), false);
    saveChecklistDismissed(10, 20, false);
    assert.equal(loadChecklistDismissed(10, 20), false);

    assert.equal(loadTourBannerDismissed(10), false);
    saveTourBannerDismissed(10, true);
    assert.equal(loadTourBannerDismissed(10), true);
    assert.equal(loadTourBannerDismissed(10, "v2"), false);
    assert.equal(loadTourBannerDismissed(11), false);
    saveTourBannerDismissed(10, false);
    assert.equal(loadTourBannerDismissed(10), false);
  } finally {
    restore();
  }

  const restoreThrowing = installMockStorage({}, true);
  try {
    assert.equal(loadChecklistDismissed(10, 20), false);
    assert.doesNotThrow(() => saveChecklistDismissed(10, 20, true));
    assert.equal(loadTourBannerDismissed(10), false);
    assert.doesNotThrow(() => saveTourBannerDismissed(10, true));
  } finally {
    restoreThrowing();
  }
});

test("trackOnboardingEvent posts telemetry fire-and-forget and swallows network failures", async (t) => {
  const calls: Array<{ url: string; method?: string; body?: BodyInit | null }> = [];
  t.mock.method(globalThis, "fetch", (url: string, init?: RequestInit) => {
    calls.push({ url, method: init?.method, body: init?.body });
    if (calls.length === 1) return Promise.resolve(new Response(null, { status: 204 }));
    return Promise.reject(new Error("offline"));
  });

  trackOnboardingEvent({ step: "welcome", outcome: "viewed", detail: "owner" });
  trackOnboardingEvent({ step: "interface_tour", outcome: "dismissed", detail: "tour_v1" });
  await new Promise((resolve) => setTimeout(resolve, 0));

  assert.equal(calls.length, 2);
  assert.equal(calls[0]?.url, "/api/v1/onboarding/events");
  assert.equal(calls[0]?.method, "POST");
  assert.equal(calls[0]?.body, JSON.stringify({ step: "welcome", outcome: "viewed", detail: "owner" }));
  assert.equal(calls[1]?.url, "/api/v1/onboarding/events");
});
