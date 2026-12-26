import assert from "node:assert/strict";
import test from "node:test";
import { parseComposeDraft } from "./draft.ts";

test("draft review recognizes the full set of record kinds and relevant fields", () => {
  const cases = [
    ["Заправился на АЗС Лукойл, АИ-95, 42 л за 2700 ₽", { kind: "fuel", amount: 2700, liters: 42, fuel: "АИ-95", station: "Лукойл" }],
    ["Мойка 900", { kind: "wash", amount: 900 }],
    ["Оплатил парковку 450 рублей", { kind: "parking", amount: 450 }],
    ["Страховка 15000", { kind: "insurance", amount: 15000 }],
    ["ТО за 3 900 ₽", { kind: "service", name: "ТО", amount: 3900 }],
    ["Потратил 100 рублей", { kind: "expense", amount: 100 }],
    ["Не забыть взять щётку", { kind: "note" }],
    ["Пробег 92100 км", { kind: "odometer", km: 92100 }],
    ["Скрип при торможении", { kind: "issue", name: "Скрип при торможении" }],
    ["Заменил масло за 5500 ₽", { kind: "work", name: "Заменил масло", amount: 5500 }],
    ["Напомни проверить стойки через 1000 км", { kind: "reminder", name: "проверить стойки", km: 1000 }],
    ["Припарковался у дома на 1 час 30 минут", { kind: "park", minutes: 90, name: "у дома" }],
    ["Поездка в Казань с бюджетом 20 000 ₽", { kind: "trip", name: "Казань", amount: 20_000 }],
  ] as const;
  for (const [phrase, expected] of cases) assert.deepEqual(parseComposeDraft(phrase), expected, phrase);
});

test("draft review leaves rates and ambiguous ranges unset for manual confirmation", () => {
  assert.deepEqual(parseComposeDraft("Заправился 40 л по 55 рублей за литр"), { kind: "fuel", liters: 40 });
  assert.deepEqual(parseComposeDraft("Мойка от 400 до 600 ₽"), { kind: "wash" });
  assert.deepEqual(parseComposeDraft("Пробег 120000–121000 км"), { kind: "odometer" });
});
