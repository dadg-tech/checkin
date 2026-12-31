import assert from "node:assert/strict";
import test from "node:test";
import { buildWebDeepLink, parseGarageDeepLink } from "./garage-link.ts";
import {
  ACTIVATION_GOALS,
  buildActivationChecklist,
  buildActivationGoalOptions,
  INTERFACE_TOUR_HIGHLIGHTS,
  INTERFACE_TOUR_VERSION,
  loadActivationGoalState,
  loadChecklistDismissed,
  loadTourBannerDismissed,
  onboardingEventForAction,
  onboardingEventForGoal,
  resolveOnboardingRole,
  resolveSelectedActivationGoal,
  resumeActivationGoal,
  retentionEventForAction,
  retentionEventForGoal,
  saveActivationGoalState,
  saveChecklistDismissed,
  saveMaintenanceSetup,
  saveTourBannerDismissed,
  selectActivationGoal,
  setActivationUnknownHistory,
  shouldShowInterfaceTourPrompt,
  shouldShowStandaloneGoalActivation,
  skipActivationGoal,
  trackOnboardingEvent,
  type PendingServiceHistory,
} from "./onboarding.ts";

test("service setup retries only the previous service with the same request key", async () => {
  const history: Array<PendingServiceHistory | null> = [];
  const requests: Array<{ body: unknown; idempotencyKey: string }> = [];
  let schedules = 0;
  async function createLog(request: { body: unknown; idempotencyKey: string }) {
    requests.push(request);
    if (requests.length === 1) throw new Error("response lost");
  }
  const remember = (entry: PendingServiceHistory | null) => { history.push(entry); };

  await assert.rejects(saveMaintenanceSetup({
    createSchedule: async () => { schedules++; return { id: 23 }; },
    previousService: { title: "Service", doneDate: "2026-05-02", odometerKm: 60000 },
  }, createLog, remember), /response lost/);
  const pending = history[0];
  assert.ok(pending);
  assert.equal(pending.maintenanceItemId, 23);
  assert.ok(pending.idempotencyKey);

  await saveMaintenanceSetup({ history: pending }, createLog, remember);
  assert.equal(schedules, 1);
  assert.deepEqual(requests[1], requests[0]);
  assert.deepEqual(history, [pending, null]);
});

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

test("activation goal state persists per user and vehicle, supports skip/resume and unknown history, and handles storage failures", () => {
  const restore = installMockStorage();
  try {
    const initial = loadActivationGoalState(10, 100);
    assert.deepEqual(initial, { goal: null, skipped: false, resumed: false, unknownHistory: false });
    assert.equal(shouldShowStandaloneGoalActivation(initial, true), false);

    const selected = selectActivationGoal(setActivationUnknownHistory(initial, true), "service");
    saveActivationGoalState(10, 100, selected);
    assert.deepEqual(loadActivationGoalState(10, 100), {
      goal: "service",
      skipped: false,
      resumed: false,
      unknownHistory: true,
    });
    assert.equal(shouldShowStandaloneGoalActivation(selected, true), true);
    assert.equal(shouldShowStandaloneGoalActivation(selected, false), false);
    // Strict vehicle and user isolation
    assert.deepEqual(loadActivationGoalState(10, 101), {
      goal: null,
      skipped: false,
      resumed: false,
      unknownHistory: false,
    });
    assert.deepEqual(loadActivationGoalState(11, 100), {
      goal: null,
      skipped: false,
      resumed: false,
      unknownHistory: false,
    });

    assert.deepEqual(resumeActivationGoal(selected), selected);

    // Skip persists and clears active goal, keeping unknownHistory and standalone resume availability
    const skipped = skipActivationGoal(selected);
    saveActivationGoalState(10, 100, skipped);
    assert.deepEqual(loadActivationGoalState(10, 100), {
      goal: null,
      skipped: true,
      resumed: false,
      unknownHistory: true,
    });
    assert.equal(shouldShowStandaloneGoalActivation(skipped, true), true);

    // Resume persists resumed state independently of first-run empty state without losing unknownHistory
    const resumed = resumeActivationGoal(skipped);
    saveActivationGoalState(10, 100, resumed);
    assert.deepEqual(loadActivationGoalState(10, 100), {
      goal: null,
      skipped: false,
      resumed: true,
      unknownHistory: true,
    });
    assert.equal(shouldShowStandaloneGoalActivation(resumed, true), true);

    // Returning to default removes the storage entry cleanly
    saveActivationGoalState(10, 100, { goal: null, skipped: false, resumed: false, unknownHistory: false });
    assert.deepEqual(loadActivationGoalState(10, 100), {
      goal: null,
      skipped: false,
      resumed: false,
      unknownHistory: false,
    });
  } finally {
    restore();
  }

  // Corrupted or unknown JSON falls back safely
  const restoreCorrupt = installMockStorage({
    "checkin:onboarding:goal:10:100": "{bad-json",
    "checkin:onboarding:goal:10:101": JSON.stringify({ goal: "unknown_goal", skipped: true, unknownHistory: true }),
  });
  try {
    assert.deepEqual(loadActivationGoalState(10, 100), { goal: null, skipped: false, resumed: false, unknownHistory: false });
    assert.deepEqual(loadActivationGoalState(10, 101), { goal: null, skipped: true, resumed: false, unknownHistory: true });
  } finally {
    restoreCorrupt();
  }

  // Throwing storage never throws
  const restoreThrowing = installMockStorage({}, true);
  try {
    assert.deepEqual(loadActivationGoalState(10, 100), { goal: null, skipped: false, resumed: false, unknownHistory: false });
    assert.doesNotThrow(() => saveActivationGoalState(10, 100, { goal: "resale", skipped: false, resumed: false, unknownHistory: false }));
  } finally {
    restoreThrowing();
  }
});

test("buildActivationGoalOptions enforces role, currency, offline, and unknown-history rules", () => {
  // Owner online RUB gets all 5 goals with real routes
  const ownerRub = buildActivationGoalOptions({ role: "owner", isOnline: true, currency: "RUB", unknownHistory: false });
  assert.deepEqual(ownerRub.map((item) => item.id), [...ACTIVATION_GOALS]);
  assert.equal(ownerRub.find((item) => item.id === "expenses")?.primaryAction.action, "expense");
  assert.equal(ownerRub.find((item) => item.id === "service")?.primaryAction.action, "maintenance_plan");
  assert.equal(ownerRub.find((item) => item.id === "estimates")?.primaryAction.action, "estimate");
  assert.equal(ownerRub.find((item) => item.id === "import")?.primaryAction.action, "bank");
  assert.equal(ownerRub.find((item) => item.id === "resale")?.primaryAction.action, "service_book");

  // Owner online USD omits RUB-only bank/receipt imports and uses CSV import as primary
  const ownerUsd = buildActivationGoalOptions({ role: "owner", isOnline: true, currency: "USD", unknownHistory: false });
  assert.equal(ownerUsd.find((item) => item.id === "import")?.primaryAction.action, "csv_import");
  const expensesUsdActions = ownerUsd.find((item) => item.id === "expenses")?.secondaryActions.map((item) => item.action);
  assert.deepEqual(expensesUsdActions, ["csv_import"]);

  // Offline keeps manual expense enabled while disabling online-only actions
  const ownerOffline = buildActivationGoalOptions({ role: "owner", isOnline: false, currency: "RUB", unknownHistory: true });
  assert.equal(ownerOffline.find((item) => item.id === "expenses")?.primaryAction.offlineDisabled, false);
  assert.equal(ownerOffline.find((item) => item.id === "service")?.primaryAction.offlineDisabled, true);
  assert.equal(ownerOffline.find((item) => item.id === "estimates")?.primaryAction.offlineDisabled, true);
  assert.equal(ownerOffline.find((item) => item.id === "import")?.primaryAction.offlineDisabled, true);
  assert.equal(ownerOffline.find((item) => item.id === "resale")?.primaryAction.offlineDisabled, true);
  assert.ok(ownerOffline.every((item) => Boolean(item.unknownHistoryHint)));

  // Family editor gets only editor-allowed goals (no owner-only import or resale management)
  const editorOptions = buildActivationGoalOptions({ role: "editor", isOnline: true, currency: "RUB", unknownHistory: false });
  assert.deepEqual(editorOptions.map((item) => item.id), ["expenses", "service", "estimates"]);
  assert.equal(resolveSelectedActivationGoal({ goal: "resale", skipped: false, resumed: false, unknownHistory: false }, editorOptions), null);
  assert.equal(resolveSelectedActivationGoal({ goal: "estimates", skipped: false, resumed: false, unknownHistory: false }, editorOptions)?.id, "estimates");

  // Guest / read-only / archived gets no write goals
  assert.deepEqual(buildActivationGoalOptions({ role: "guest", isOnline: true, currency: "RUB" }), []);
});

test("goal selection tracks intent without crediting an action until dispatch", () => {
  // Goal selection records viewed intent only, never premature action_selected
  assert.deepEqual(onboardingEventForGoal(), { step: "aha_prompt", outcome: "viewed" });

  assert.deepEqual(retentionEventForGoal("estimates"), { event: "login_goal_estimate" });
  assert.deepEqual(retentionEventForGoal("resale"), { event: "login_goal_passport" });
  assert.equal(retentionEventForGoal("expenses"), null);
  assert.equal(retentionEventForGoal("service"), null);
  assert.equal(retentionEventForGoal("import"), null);

  // Action dispatch records the exact concrete action once
  assert.deepEqual(onboardingEventForAction("receipt"), { step: "aha_prompt", outcome: "action_selected", detail: "receipt" });
  assert.deepEqual(onboardingEventForAction("last_order"), { step: "aha_prompt", outcome: "action_selected", detail: "last_order" });
  assert.deepEqual(onboardingEventForAction("bank"), { step: "aha_prompt", outcome: "action_selected", detail: "bank" });
  assert.deepEqual(onboardingEventForAction("manual"), { step: "aha_prompt", outcome: "action_selected", detail: "manual" });
  assert.deepEqual(onboardingEventForAction("expense"), { step: "aha_prompt", outcome: "action_selected", detail: "manual" });
  // CSV import must not be misattributed as bank or work order
  assert.deepEqual(onboardingEventForAction("csv_import"), { step: "aha_prompt", outcome: "action_selected", detail: "" });
  assert.deepEqual(retentionEventForAction("estimate"), { event: "login_goal_estimate" });
  assert.deepEqual(retentionEventForAction("service_book"), { event: "login_goal_passport" });
  assert.deepEqual(retentionEventForAction("passport"), { event: "login_goal_passport" });
  assert.equal(retentionEventForAction("expense"), null);
});


test("the expenses goal offers an ongoing action after the first entry", () => {
  const context = { role: "owner", isOnline: true, currency: "RUB" } as const;
  const first = buildActivationGoalOptions(context).find(goal => goal.id === "expenses");
  const ongoing = buildActivationGoalOptions({ ...context, hasExpenses: true }).find(goal => goal.id === "expenses");
  assert.equal(first?.primaryAction.action, "expense");
  assert.equal(ongoing?.primaryAction.action, "expense");
  assert.notEqual(first?.primaryAction.label, ongoing?.primaryAction.label);
});
