import type { CreateExpenseRequest } from "@shared/types";
import { todayIso } from "./date.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { CartImportAttempts, hasTireDetails, identifyCartItems, prepareTireCartImport, TireCartImportAttempt } from "./parts-cart-import.ts";
import { parsePartsCart } from "./parts-cart-parser.ts";

test("Сохраняет статус и ключ повтора после редактирования корзины", () => {
  const attempts = new CartImportAttempts();
  const parse = (text: string) => identifyCartItems(parsePartsCart(text).items);
  const text = "Фильтр 200 ₽\nЛампа 2 шт. 300 ₽";
  const [filter, lamp] = parse(text);
  attempts.start(filter!.id).done = true;
  const retry = attempts.start(lamp!.id);

  const edited = parse("Щётка 400 ₽\n\n" + text + "\n");
  assert.deepEqual(edited.filter(item => !attempts.get(item.id)?.done).map(item => item.name), ["Щётка", "Лампа"]);
  assert.equal(attempts.start(edited[2]!.id).key, retry.key);

  const [changed] = parse("Лампа 3 шт. 300 ₽");
  assert.notEqual(attempts.start(changed!.id).key, retry.key);

  const [, duplicate] = parse("Фильтр 200 ₽\nФильтр 200 ₽");
  assert.equal(attempts.get(duplicate!.id), undefined);
});

test("imports a seasonal set and retries a failed expense without overwriting the set again", async () => {
  const [item] = parsePartsCart("Колёса Даром\nMichelin Pilot Sport 5 225/45ZR18 4 шт. 9 400,25 ₽").items;
  const purchase = prepareTireCartImport(item!, "winter", true)!;
  const attempt = new TireCartImportAttempt(purchase);
  const expenseKeys: string[] = [];
  const addExpense = async (body: CreateExpenseRequest, key: string) => {
    assert.deepEqual(body, { category: "tires", amountKopecks: 3760100, date: todayIso(), comment: item!.name });
    expenseKeys.push(key);
    if (expenseKeys.length === 1) throw new Error("expense response lost");
  };
  await assert.rejects(attempt.save(addExpense, async input => {
    assert.deepEqual(input, { season: "winter", details: {
      size: "225/45 R18", model: "Michelin Pilot Sport 5", storageLocation: "", purchaseDate: todayIso(),
      purchaseExpenseId: null, lifespanKm: null,
    } });
  }));
  assert.equal(attempt.done, false);
  assert.equal(attempt.expensePending, true);
  await attempt.save(addExpense, async () => assert.fail("unexpected set update"));
  assert.deepEqual(expenseKeys, [attempt.key, attempt.key]);
  assert.equal(attempt.done, true);
  assert.equal(attempt.expensePending, false);
  await attempt.save(async () => assert.fail("duplicate expense"), async () => assert.fail("duplicate tyre set"));
});

test("imports a sized wheel item without an expense and excludes ordinary parts", async () => {
  const [wheel, part] = parsePartsCart("Nokian Hakkapeliitta 225/55 R17 4 шт. 8900 ₽\nКолодки 1200 ₽").items;
  assert.equal(prepareTireCartImport(part!, "summer", true), undefined);
  const attempt = new TireCartImportAttempt(prepareTireCartImport(wheel!, "summer", false)!);
  await attempt.save(async () => assert.fail("unexpected expense"), async ({ season, details }) => {
    assert.equal(season, "summer");
    assert.equal(details.size, "225/55 R17");
    assert.equal(details.purchaseExpenseId, null);
  });
});

test("keeps labeled line totals without multiplying by quantity again", () => {
  const [item] = parsePartsCart("Колёса Даром\nТовар: Michelin Pilot Sport 5 225/45 R18\nКоличество: 4\nСумма: 37 600 ₽").items;
  const purchase = prepareTireCartImport(item!, "summer", true)!;
  assert.equal(purchase.expense?.amountKopecks, 3760000);
  for (const [column, value] of [["Цена", "9 400"], ["Сумма", "37 600"], ["Стоимость", "37 600"]]) {
    const table = `Товар | Количество | ${column}\nMichelin Pilot Sport 5 225/45 R18 | 4 | ${value} ₽`;
    const [row] = parsePartsCart(table, "kolesa-darom").items;
    assert.equal(prepareTireCartImport(row!, "summer", true)?.expense?.amountKopecks, 3760000, column);
  }
});

test("a replacement can keep storage and the original wear link without duplicating an expense", async () => {
  const [item] = parsePartsCart("Колёса Даром\nMichelin Pilot Sport 5 225/45 R18 4 шт. 9 400 ₽").items;
  const current = { model: "", size: "", storageLocation: "Garage", purchaseDate: "2026-03-14", purchaseExpenseId: 55, lifespanKm: 50000 };
  assert.equal(hasTireDetails(current), true);
  assert.equal(hasTireDetails({ model: "", size: "", storageLocation: "", purchaseDate: null }), false);
  const retained = prepareTireCartImport(item!, "summer", true, { storageLocation: current.storageLocation, purchase: current })!;
  const attempt = new TireCartImportAttempt(retained);
  await attempt.save(async () => assert.fail("expense is already linked"), async ({ details }) => {
    assert.deepEqual(details, { ...current, model: "Michelin Pilot Sport 5", size: "225/45 R18" });
  });
  const fresh = prepareTireCartImport(item!, "summer", true, { storageLocation: current.storageLocation })!;
  assert.equal(fresh.details.purchaseExpenseId, null);
  assert.equal(fresh.details.lifespanKm, null);
  assert.equal(fresh.details.storageLocation, "Garage");
  assert.equal(fresh.expense?.amountKopecks, 3760000);
  assert.equal(fresh.expense?.date, fresh.details.purchaseDate);
});
