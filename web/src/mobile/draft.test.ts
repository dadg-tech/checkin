import assert from "node:assert/strict";
import test from "node:test";
import { createEmptyDraft } from "../lib/draft.ts";
import { applyExpenseDictation, composeReview, parseComposeDraft } from "./draft.ts";

const today = "2026-03-01";
const parse = (phrase: string) => parseComposeDraft(phrase, today, 84312);

test("fuel-only review never pre-fills unrelated payments, even after explicitly choosing fuel", () => {
  const wash = parse("Мойка 900");
  assert.equal(composeReview(wash, null, true, false), null);
  assert.equal(composeReview(wash, "wash", true, false), null);
  assert.deepEqual(composeReview(wash, "fuel", true, false), { kind: "fuel", draft: { kind: "fuel" } });
  assert.equal(composeReview(parse(""), null, false, false)?.kind, "fuel");
  const fuel = parse("Refueled 31 L for 60 EUR");
  assert.deepEqual(composeReview(fuel, null, true, false), { kind: "fuel", draft: fuel });
  assert.deepEqual(composeReview(wash, null, true, true), { kind: "wash", draft: wash });
});

test("expense dictation fills the manual form and leaves unrelated speech out of financial fields", () => {
  const initial = createEmptyDraft("fuel", today);
  const phrase = "Заправил вчера 31 л за 2 080 ₽";
  const options = { kind: "expense", carOdometerKm: 84312, fuelOnly: false } as const;
  assert.deepEqual(applyExpenseDictation(initial, phrase, options), {
    ...initial, date: "2026-02-28", amountInput: "2080", litersInput: "31", comment: phrase, source: "voice",
  });
  assert.equal(applyExpenseDictation(initial, "Мойка 900", options).category, "wash");
  const limited = applyExpenseDictation(initial, "Мойка 900", { ...options, fuelOnly: true });
  assert.deepEqual(limited, { ...initial, comment: "Мойка 900" });
  const unrelated = "Поездка в Казань с бюджетом 20 000 ₽";
  assert.deepEqual(applyExpenseDictation(initial, unrelated, options), { ...initial, comment: unrelated });
  const cleared = { ...initial, date: "" };
  assert.deepEqual(applyExpenseDictation(cleared, phrase, options), { ...cleared, comment: phrase });
});

test("failed or comment-only dictation preserves existing form fields and appends partial text", () => {
  const draft = { ...createEmptyDraft("tires", today), amountInput: "3000", comment: "Зима" };
  assert.equal(applyExpenseDictation(draft, "", { kind: "comment" }), draft);
  assert.deepEqual(applyExpenseDictation(draft, "Мойка 900", { kind: "comment" }), {
    ...draft, comment: "Зима Мойка 900",
  });
});

test("draft review recognizes the full set of record kinds and relevant fields", () => {
  const cases = [
    ["Заправил 31 л за 2 080 ₽", { kind: "fuel", date: today, amount: 2080, liters: 31 }],
    ["Refueled 31 L for 60 EUR", { kind: "fuel", date: today, amount: 60, liters: 31 }],
    ["Заправился на АЗС Лукойл, АИ-95, 42 л за 2700 ₽", { kind: "fuel", date: today, amount: 2700, liters: 42, fuel: "АИ-95", station: "Лукойл" }],
    ["Мойка 900", { kind: "wash", date: today, amount: 900 }],
    ["Оплатил парковку 450 рублей", { kind: "parking", date: today, amount: 450 }],
    ["Страховка 15000", { kind: "insurance", date: today, amount: 15000 }],
    ["ТО за 3 900 ₽", { kind: "service", date: today, name: "ТО", amount: 3900 }],
    ["Потратил 100 рублей", { kind: "expense", date: today, amount: 100 }],
    ["Не забыть взять щётку", { kind: "note" }],
    ["Пробег 92100 км", { kind: "odometer", km: 92100 }],
    ["Скрип при торможении", { kind: "issue", name: "Скрип при торможении" }],
    ["Заменил масло за 5500 ₽", { kind: "work", date: today, name: "Заменил масло", amount: 5500 }],
    ["Напомни проверить стойки через 1000 км", { kind: "reminder", name: "проверить стойки", km: 1000 }],
    ["Припарковался у дома на 1 час 30 минут", { kind: "park", minutes: 90, name: "у дома" }],
    ["Поездка в Казань с бюджетом 20 000 ₽", { kind: "trip", name: "Казань", amount: 20_000 }],
  ] as const;
  for (const [phrase, expected] of cases) assert.deepEqual(parse(phrase), expected, phrase);
});

test("quick expenses separate mileage, quantities, rates and payments", () => {
  const cases = [
    ["поменял масло 6500 на 84700", { kind: "work", name: "поменял масло", amount: 6500, odometerKm: 84700 }],
    ["поменял масло 6500 на пробеге 84700", { kind: "work", name: "поменял масло", amount: 6500, odometerKm: 84700 }],
    ["поменял масло 6500", { kind: "work", name: "поменял масло", amount: 6500 }],
    ["мойка 800 вчера", { kind: "wash", amount: 800, date: "2026-02-28" }],
    ["вчера мойка 800", { kind: "wash", amount: 800, date: "2026-02-28" }],
    ["заправка 2900", { kind: "fuel", amount: 2900 }],
    ["бензин 95 на 2900", { kind: "fuel", fuel: "АИ-95", amount: 2900 }],
    ["заправка 40 л 2900", { kind: "fuel", liters: 40, amount: 2900 }],
    ["заправил 40 литров по 72", { kind: "fuel", liters: 40, amount: 2880 }],
    ["Заправился 40 л по 55 рублей за литр", { kind: "fuel", liters: 40, amount: 2200 }],
    ["заправка 40 литров на 2900, пробег 84700", { kind: "fuel", liters: 40, amount: 2900, odometerKm: 84700 }],
    ["штраф 750", { kind: "expense", amount: 750 }],
    ["fuel 40 l 2900", { kind: "fuel", liters: 40, amount: 2900 }],
    ["car wash 800 yesterday", { kind: "wash", amount: 800, date: "2026-02-28" }],
    ["parking 350 today", { kind: "parking", amount: 350 }],
    ["insurance 15000", { kind: "insurance", amount: 15000 }],
    ["service 500 at 84700 km", { kind: "service", name: "service", amount: 500, odometerKm: 84700 }],
    ["changed oil 6500 at 84700", { kind: "work", name: "changed oil", amount: 6500, odometerKm: 84700 }],
    ["fine 750", { kind: "expense", amount: 750 }],
    ["fuel 40 l at 2.10", { kind: "fuel", liters: 40, amount: 84 }],
    ["fuel 40 liters at 2.35", { kind: "fuel", liters: 40, amount: 94 }],
    ["fuel 40 litres at 72 total 2900", { kind: "fuel", liters: 40, amount: 2900 }],
    ["fuel 40 l 2900, odometer 53000 miles", { kind: "fuel", liters: 40, amount: 2900, odometerKm: 85295 }],
    ["позавчера мойка 900", { kind: "wash", amount: 900, date: "2026-02-27" }],
    ["сегодня мойка 900", { kind: "wash", amount: 900 }],
    ["мойка 900 31.12", { kind: "wash", amount: 900, date: "2025-12-31" }],
    ["wash 900 5-2", { kind: "wash", amount: 900, date: "2026-02-05" }],
    ["28/02/2025 wash 900", { kind: "wash", amount: 900, date: "2025-02-28" }],
    ["мойка 900 5 февраля", { kind: "wash", amount: 900, date: "2026-02-05" }],
    ["wash 900 5 February", { kind: "wash", amount: 900, date: "2026-02-05" }],
    ["wash 900 31.02", { kind: "wash", amount: 900, date: "" }],
    ["wash 900 01.05.2026", { kind: "wash", amount: 900, date: "" }],
  ] as const;
  for (const [phrase, expected] of cases) assert.deepEqual(parse(phrase), { date: today, ...expected }, phrase);
});

test("English commands keep their own distance, budget and text fields", () => {
  assert.deepEqual(parse("odometer reading 84700 km"), { kind: "odometer", km: 84700 });
  assert.deepEqual(parse("mileage 53000 mi"), { kind: "odometer", km: 85295 });
  assert.deepEqual(parse("remind me to change oil in 1000 miles"), { kind: "reminder", name: "change oil", km: 1609 });
  assert.deepEqual(parse("trip to York budget 200"), { kind: "trip", name: "York", amount: 200 });
  assert.deepEqual(parse("issue: brake noise"), { kind: "issue", name: "issue: brake noise" });
  assert.deepEqual(parse("note: fuel receipt"), { kind: "note" });
  assert.equal(parseComposeDraft("fuel 50 l 2900 mileage 53000", today, 84312, "mi").odometerKm, 85295);
});

test("ambiguous numbers, identifiers and rates without volumes are never payments", () => {
  for (const phrase of [
    "Мойка от 400 до 600 ₽", "заправка по 72", "fuel 72 per liter", "fuel 40 l at 72 per hour",
    "поменял масло 84700", "поменял масло на 84700", "мойка 84312", "заправка 40 л 84700 км",
    "заправка 40 л на 84700", "поменял масло на 6500", "fuel 40 l at 84700", "заправка 40 л 84700",
    "мойка 800 900", "ремонт 2024", "страховка 2025", "мойка +7 (999) 123-45-67",
    "сервис 89991234567", "заменил масло 5W-30", "поменял фильтр AB-1234", "ремонт артикул 1234",
    "service part # 1234", "ТО-2", "заправка АИ-95", "заправка 95", "fuel 40 l at 84700 km",
  ]) assert.equal(parse(phrase).amount, undefined, phrase);
  assert.deepEqual(parse("Пробег 120000–121000 км"), { kind: "odometer" });
  assert.equal(parse("масло 5W-30 поменял за 6500").amount, 6500);
  assert.equal(parseComposeDraft("поменял масло 6500 на 84700", today, 0).odometerKm, 84700);
  assert.equal(parse("ТО-2 6500 на 84700").amount, 6500);
  assert.equal(parse("поменял масло на пробеге 84700").odometerKm, 84700);
  assert.equal(parseComposeDraft("поменял масло 6500", today, 6480).amount, undefined);
});

test("everyday round and large prices are kept without becoming mileage", () => {
  for (const [text, amount] of [
    ["мойка 2000", 2000], ["заправка 2000", 2000], ["заправка на 2000", 2000], ["заправился на 1950 лукойл", 1950],
    ["заправка 50 л 2050", 2050], ["заправка 95 2500", 2500], ["ремонт 25000", 25000], ["replaced brakes 15000", 15000],
  ] as const) assert.equal(parseComposeDraft(text, today, 84312).amount, amount, text);
  for (const [text, mileage] of [
    ["поменял лобовое 2024", 84312], ["ремонт 84000", 84312], ["ремонт 60000", 84312], ["ремонт 25000", 0],
    ["ремонт 25000", 26000], ["мойка на 84500", 84312],
  ] as const) assert.equal(parseComposeDraft(text, today, mileage).amount, undefined, `${text} at ${mileage}`);
});

test("a per-unit price is not read as a date", () => {
  for (const text of ["fuel 2.10 per liter 40 l", "заправка 2.10 за литр 40 л"]) {
    const { amount, date } = parseComposeDraft(text, today, 84312);
    assert.deepEqual({ amount, date }, { amount: 84, date: today }, text);
  }
});
