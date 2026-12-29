import assert from "node:assert/strict";
import { test } from "node:test";
import { currencies } from "./exchange.ts";
import { buildMasterBrief } from "./master-brief.ts";
import type { RecurrenceMatch } from "./recurrence.ts";

test("renders the car and only populated sections", () => {
  assert.equal(buildMasterBrief({
    carName: "Volvo V60", carSpec: "D4", symptoms: [], recurrences: [], parts: [],
  }), "Volvo V60 · D4");
});

test("formats questions, planned tasks and warranties with redaction", () => {
  const brief = buildMasterBrief({
    carName: "Volvo V60", symptoms: [], recurrences: [], parts: [],
    questions: "Что входит в работы?\nЗвонить +7 (999) 123-45-67",
    tasks: [{ title: "Замена масла 5 000 ₽", dueDate: "2027-01-15", dueOdometerKm: 125000 }],
    warranties: [{ title: "Стойка", endDate: "2027-06-01", endKm: 130000 }],
  });
  assert.match(brief, /Вопросы для СТО:\n• Что входит в работы\?\n• Звонить …/);
  assert.match(brief, /Запланированные работы:\n• Замена масла … · срок до 15 янв 2027 · до 125/);
  assert.match(brief, /Активные гарантии:\n• Стойка · гарантия до 1 июн 2027 · до 130/);
  assert.doesNotMatch(brief, /999|5 000/);
});

test("redacts supported currency amounts and email addresses while preserving technical specs", () => {
  const specs = "5W-30, 120 000 км, N55, BMW 530i, 2026, B48, 12 500";
  const prices = [
    "$250", "250$", "€250", "250 €", "£250", "$1,250.50", "12 500 ₽", "1 200 руб.", "250 р.",
    "1.250,50 €", "£1\u202f250.50", "USD 1,250.50", "1 250,50 EUR", "USD250",
    "R$ 1.250,50", "1 250 zł", "د.إ 250", "250 د.إ.", "CA$ 120", "AU$120", "MX$250",
    "CN¥250", "250 Br", "Fr. 250", "250 грн.", "₸250", "₾250", "֏250", "₺250", "₹250",
    "₹1,25,000", "1,25,000 INR", "د.إ ٢٥٠",
    "₹1,23,45,67,89,01,23,456", "€1.234.567.890.123.456.789",
    "1 234 567 890 123 456 789 €", "₹1234567890123456789",
    ...currencies.map(currency => `250 ${currency}`),
  ];
  const brief = buildMasterBrief({
    carName: "Volvo V60", symptoms: [], recurrences: [], parts: [],
    tasks: [{ title: "Pads, last quote $250" }, { title: "Service €180 / 12 000\n₽" }],
    questions: `Prices: ${prices.join(" / ")}\nEmail master@shop.example or name+tag@domain.tld?\nCheck ${specs}\nSame line: ₹1,25,000 120 000 км | €250 30 км | €250 120 000 км | 12 500 ₽ 120 000 км | €1 250 120 000 км | €1 234 567 890 123 456 789 120 000 км\nБюджет €250 миллионов\nПробег 250 миль`,
  });
  assert.ok(brief.includes(`• Prices: ${prices.map(() => "…").join(" / ")}`));
  assert.match(brief, /• Email … or …\?/);
  assert.match(brief, /• Pads, last quote …\n• Service … \/ …/);
  assert.ok(brief.includes("• Same line: … 120 000 км | … 30 км | … 120 000 км | … 120 000 км | … 120 000 км | … 120 000 км"));
  assert.ok(brief.includes("• Бюджет … миллионов"));
  assert.ok(brief.includes("• Пробег 250 миль"));
  assert.ok(brief.includes(specs));
  for (const price of prices) assert.ok(!brief.includes(price), price);
  assert.doesNotMatch(brief, /master@shop\.example|name\+tag@domain\.tld|€180|12 000 ₽/);
});

test("redacts grouped prices without consuming adjacent model names or sentence punctuation", () => {
  const cases = [
    ["Quote 100 000 RUB", "Quote …"],
    ["€1 250 320i", "… 320i"],
    ["₹1,250,50", "…,50"],
    ["250 Fr.Next", "….Next"],
    ["250 руб.Следом", "….Следом"],
    ["Fr.250", "…"],
    ["250 р.Следом", "250 р.Следом"],
  ];
  for (const [input, expected] of cases) {
    const brief = buildMasterBrief({
      carName: "Volvo V60", symptoms: [], recurrences: [], parts: [], questions: input,
    });
    assert.equal(brief.split("\n").at(-1), `• ${expected}`, input);
  }
});

test("formats workshop details, caps symptoms and deduplicates recurring work", () => {
  const match: RecurrenceMatch = {
    logId: 5, title: "Замена стойки", doneDate: "2026-03-14", daysAgo: 100, odometerKm: null,
    distanceSinceKm: null, amountKopecks: 10000, matchedBy: "zone",
    activeWarranty: { title: "Стойка", endDate: "2027-03-14", endKm: 150000 },
  };
  const brief = buildMasterBrief({
    carName: "Volvo V60", vin: "WBA12345678901234", plate: "А123ВС77", odometerKm: 115000,
    symptoms: Array.from({ length: 9 }, (_, i) => ({
      note: i === 0 ? "Стук\n№1, WBA12345678901234, A 123 BC 77, +7 (999) 123-45-67, 12 500 ₽" : `Стук\n№${i + 1}`, date: "2026-07-01", odometerKm: null,
    })),
    recurrences: [{ symptomNote: "Стук", matches: [match] }, { symptomNote: "Другой стук", matches: [match] }],
    parts: [{ zone: "front", name: "Стойка", side: "left", manufacturer: "Sachs", sku: "123456" }],
    stoUrl: "https://example.test/sto/#token",
  });
  assert.match(brief, /VIN: WBA••••••••••1234\nПробег: 115/);
  assert.match(brief, /Жалобы \/ симптомы:\n• Стук №1/);
  assert.doesNotMatch(brief, /№9|WBA12345678901234|A 123 BC 77|999|12 500/);
  assert.equal(brief.match(/Замена стойки/g)?.length, 1);
  assert.match(brief, /гарантия до 14 мар[а-я.]* 2027/);
  assert.match(brief, /Стойка · слева · Sachs · 123456/);
  assert.ok(brief.endsWith("Ссылка с деталями и медиа: https://example.test/sto/#token"));
});
