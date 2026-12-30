import assert from "node:assert/strict";
import test from "node:test";
import {
  buildBotDeepLink,
  buildWebDeepLink,
  parseGarageDeepLink,
  type GarageDeepLinkAction,
} from "./garage-link.ts";

test("parseGarageDeepLink preserves existing tab query params and Telegram item/expense startParams", () => {
  assert.deepEqual(parseGarageDeepLink("?car=53&tab=expenses&bank=1"), {
    carId: 53,
    tab: "expenses",
    bank: true,
  });
  assert.deepEqual(parseGarageDeepLink("?car=53&tab=expenses&bank=1&month=2025-12"), {
    carId: 53,
    tab: "expenses",
    bank: true,
    month: "2025-12",
  });
  assert.deepEqual(parseGarageDeepLink("?car=53&tab=expenses&bank=1&month=2025-13"), {
    carId: 53,
    tab: null,
  });
  assert.deepEqual(parseGarageDeepLink("?car=12&tab=maintenance&item=44"), {
    carId: 12,
    tab: "maintenance",
    itemId: 44,
  });
  assert.deepEqual(parseGarageDeepLink("?car=12&tab=maintenance&symptoms=1"), {
    carId: 12,
    tab: "maintenance",
    itemId: null,
    symptoms: true,
  });
  assert.deepEqual(parseGarageDeepLink("?car=12&tab=journal&expense=99"), {
    carId: 12,
    tab: "journal",
    expenseId: 99,
  });
  assert.deepEqual(parseGarageDeepLink("", "item_42"), {
    carId: undefined,
    tab: "maintenance",
    itemId: 42,
  });
  assert.deepEqual(parseGarageDeepLink("", "expense_77"), {
    carId: undefined,
    tab: "journal",
    expenseId: 77,
  });
});

test("maintenance links ignore invalid IDs and preserve the requested tab", () => {
  for (const item of ["", "0", "1e2", "9007199254740992"]) {
    assert.deepEqual(parseGarageDeepLink(`?tab=maintenance&item=${item}`), {
      carId: undefined, tab: "maintenance", itemId: null,
    });
  }
  assert.deepEqual(parseGarageDeepLink("?tab=maintenance"), {
    carId: undefined, tab: "maintenance", itemId: null,
  });
  assert.deepEqual(parseGarageDeepLink("?tab=journal&item=42"), {
    carId: undefined, tab: "journal", expenseId: null,
  });
  assert.equal(parseGarageDeepLink("", "item_-42"), null);
});

test("parseGarageDeepLink parses action query params and normalizes bank and maintenance_plan", () => {
  for (const action of ["setup", "receipt", "estimate", "forecast", "order", "passport", "tires", "tour", "calendar"] as const) {
    assert.deepEqual(parseGarageDeepLink(`?car=7&action=${action}`), {
      carId: 7,
      tab: null,
      action,
    });
  }

  assert.deepEqual(parseGarageDeepLink("?car=7&action=bank"), {
    carId: 7,
    tab: "expenses",
    bank: true,
  });
  assert.deepEqual(parseGarageDeepLink("?car=7&action=bank&month=2026-03"), {
    carId: 7,
    tab: "expenses",
    bank: true,
    month: "2026-03",
  });
  assert.deepEqual(parseGarageDeepLink("?car=7&action=bank&month=invalid"), {
    carId: 7,
    tab: null,
  });

  assert.deepEqual(parseGarageDeepLink("?car=7&action=maintenance_plan"), {
    carId: 7,
    tab: "maintenance",
    itemId: null,
    action: "maintenance_plan",
  });
  assert.deepEqual(parseGarageDeepLink("?tab=maintenance&action=plan"), {
    carId: undefined,
    tab: "maintenance",
    itemId: null,
    action: "maintenance_plan",
  });
  assert.deepEqual(parseGarageDeepLink("?car=9&tab=maintenance&action=plan"), {
    carId: 9,
    tab: "maintenance",
    itemId: null,
    action: "maintenance_plan",
  });
});

test("parseGarageDeepLink parses bare and car-scoped Telegram startParam action tokens", () => {
  assert.deepEqual(parseGarageDeepLink("", "setup"), {
    carId: undefined,
    tab: null,
    action: "setup",
  });
  assert.deepEqual(parseGarageDeepLink("", "receipt"), {
    carId: undefined,
    tab: null,
    action: "receipt",
  });
  assert.deepEqual(parseGarageDeepLink("", "bank"), {
    carId: undefined,
    tab: "expenses",
    bank: true,
  });
  assert.deepEqual(parseGarageDeepLink("", "maintenance_plan"), {
    carId: undefined,
    tab: "maintenance",
    itemId: null,
    action: "maintenance_plan",
  });
  assert.deepEqual(parseGarageDeepLink("", "tour"), {
    carId: undefined,
    tab: null,
    action: "tour",
  });

  assert.deepEqual(parseGarageDeepLink("", "car_15_receipt"), {
    carId: 15,
    tab: null,
    action: "receipt",
  });
  assert.deepEqual(parseGarageDeepLink("", "car_15_bank"), {
    carId: 15,
    tab: "expenses",
    bank: true,
  });
  assert.deepEqual(parseGarageDeepLink("", "car_15_maintenance_plan"), {
    carId: 15,
    tab: "maintenance",
    itemId: null,
    action: "maintenance_plan",
  });
  assert.deepEqual(parseGarageDeepLink("", "car_15_tires"), {
    carId: 15,
    tab: null,
    action: "tires",
  });
});

test("parseGarageDeepLink ignores invalid actions and malformed startParams", () => {
  assert.equal(parseGarageDeepLink(""), null);
  assert.equal(parseGarageDeepLink("?action=unknown"), null);
  assert.equal(parseGarageDeepLink("?action=plan"), null);
  assert.deepEqual(parseGarageDeepLink("?car=5&action=unknown"), { carId: 5, tab: null });
  assert.equal(parseGarageDeepLink("", "unknown_action"), null);
  assert.equal(parseGarageDeepLink("", "car_0_receipt"), null);
  assert.equal(parseGarageDeepLink("", "car_-3_receipt"), null);
  assert.equal(parseGarageDeepLink("", "car_12_invalid"), null);
});

test("buildBotDeepLink validates bot username and formats start payloads", () => {
  assert.equal(buildBotDeepLink("checkin_car_bot", "start"), "https://t.me/checkin_car_bot");
  assert.equal(buildBotDeepLink("checkin_car_bot", "receipt"), "https://t.me/checkin_car_bot?start=receipt");
  assert.equal(buildBotDeepLink("checkin_car_bot", "receipt", 12), "https://t.me/checkin_car_bot?start=car_12_receipt");
  assert.equal(buildBotDeepLink("checkin_car_bot", "receipt", 0), null);
  assert.equal(buildBotDeepLink("checkin_car_bot", "order"), "https://t.me/checkin_car_bot?start=order");
  assert.equal(buildBotDeepLink("checkin_car_bot", "bank"), "https://t.me/checkin_car_bot?start=bank");
  assert.equal(buildBotDeepLink("checkin_car_bot", "setup"), "https://t.me/checkin_car_bot?start=setup");

  assert.equal(buildBotDeepLink(undefined, "receipt"), null);
  assert.equal(buildBotDeepLink("", "receipt"), null);
  assert.equal(buildBotDeepLink("ab", "receipt"), null);
  assert.equal(buildBotDeepLink("@checkin_car_bot", "receipt"), null);
  assert.equal(buildBotDeepLink("bad-bot", "receipt"), null);
  assert.equal(buildBotDeepLink("a".repeat(65), "receipt"), null);
});

test("buildWebDeepLink builds clean URLs that round-trip through parseGarageDeepLink", () => {
  assert.equal(
    buildWebDeepLink("https://garage.example.com/", 12, "receipt"),
    "https://garage.example.com/?car=12&action=receipt",
  );
  assert.equal(
    buildWebDeepLink("https://garage.example.com", null, "tour"),
    "https://garage.example.com/?action=tour",
  );

  const actions: GarageDeepLinkAction[] = [
    "setup",
    "receipt",
    "estimate",
    "forecast",
    "order",
    "bank",
    "maintenance_plan",
    "passport",
    "tires",
    "tour",
  ];
  for (const action of actions) {
    const url = new URL(buildWebDeepLink("https://garage.example.com", 42, action));
    const parsed = parseGarageDeepLink(url.search);
    assert.ok(parsed);
    assert.equal(parsed.carId, 42);
    if (action === "bank") {
      assert.deepEqual(parsed, { carId: 42, tab: "expenses", bank: true });
    } else if (action === "maintenance_plan") {
      assert.deepEqual(parsed, { carId: 42, tab: "maintenance", itemId: null, action: "maintenance_plan" });
    } else {
      assert.deepEqual(parsed, { carId: 42, tab: null, action });
    }
  }
});

test("opens the selected car's parking sheet from web and Telegram links", () => {
  const expected = { carId: 7, tab: null, action: "parking" };
  assert.deepEqual(parseGarageDeepLink("?car=7&action=parking"), expected);
  assert.deepEqual(parseGarageDeepLink("", "car_7_parking"), expected);
});

test("saved estimate restoration requires a specific car and positive safe estimate ID", () => {
  assert.deepEqual(parseGarageDeepLink("?car=42&action=estimate&estimateId=7"),
    { tab: null, carId: 42, action: "estimate", estimateId: 7 });
  for (const search of ["?action=estimate&estimateId=7", "?car=42&action=estimate&estimateId=-1", "?car=42&action=forecast&estimateId=7"]) {
    assert.equal(Object.hasOwn(parseGarageDeepLink(search)!, "estimateId"), false);
  }
});
