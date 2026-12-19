import assert from "node:assert/strict";
import test from "node:test";
import { parsePartsCart, type ParsedCartPart } from "./parts-cart-parser.ts";

const cases = [
  {
    text: "Exist\r\nMANN-FILTER HU 816 x Фильтр масляный 1 шт. 1\u202f450 ₽\r\nИтого 1 450 ₽",
    store: "exist", manufacturer: "MANN-FILTER", sku: "HU 816 x", name: "Фильтр масляный",
    quantity: 1, amountKopecks: 145000, zone: "engine", skippedLines: 2,
  },
  {
    text: "Autodoc\nАртикул Производитель Наименование Количество Цена\nATE | 13.0460-7294.2 | Колодки тормозные передние | 2 | 6 890,50",
    store: "autodoc", manufacturer: "ATE", sku: "13.0460-7294.2", name: "Колодки тормозные передние",
    quantity: 2, amountKopecks: 689050, zone: "brakes", skippedLines: 2,
  },
  {
    text: "Emex\nSACHS\t3000 951 877\tКомплект сцепления\t1\t12 345",
    store: "emex", manufacturer: "SACHS", sku: "3000 951 877", name: "Комплект сцепления",
    quantity: 1, amountKopecks: 1234500, zone: "transmission", skippedLines: 1,
  },
  {
    text: "Ozon\nЗаказ №123\nЩётка стеклоочистителя\nБренд: Bosch\nАртикул Ozon: 987654321\n2 шт.\n1 289,90 ₽\nhttps://www.ozon.ru/product/987654321\nДоставка 0 ₽",
    store: "ozon", manufacturer: "Bosch", sku: "987654321", name: "Щётка стеклоочистителя",
    quantity: 2, amountKopecks: 128990, zone: "body", skippedLines: 3, purchaseUrl: "https://www.ozon.ru/product/987654321",
  },
  {
    text: "Wildberries\nНаименование: Лампа H7\nПроизводитель: OSRAM\nАртикул WB: 11223344\nКоличество: 3\nЦена: 200 руб.\nСкидка 10 ₽\nК оплате: 590 ₽",
    store: "wildberries", manufacturer: "OSRAM", sku: "11223344", name: "Лампа H7",
    quantity: 3, amountKopecks: 20000, zone: "electrical", skippedLines: 3,
  },
  {
    text: "Свеча 2 × 1 299 ₽",
    store: "generic", manufacturer: "", sku: "", name: "Свеча",
    quantity: 2, amountKopecks: 129900, zone: "engine", skippedLines: 0,
  },
  {
    text: "Артикул | Производитель | Наименование | Цена | Количество\n13.0460-7294.2 | ATE | Колодки | 6 890,50 | 2",
    store: "generic", manufacturer: "ATE", sku: "13.0460-7294.2", name: "Колодки",
    quantity: 2, amountKopecks: 689050, zone: "brakes", skippedLines: 1,
  },
  {
    text: "Шина 205 x 55 R16 4 шт. 6 000 ₽",
    store: "generic", manufacturer: "", sku: "", name: "Шина 205 x 55 R16",
    quantity: 4, amountKopecks: 600000, zone: "wheels", skippedLines: 0,
  },
  {
    text: "Ozon\nЩётка стеклоочистителя\n\nАртикул Ozon: 123456\n\nПроизводитель: Bosch\n\n2 шт.\n\n200 ₽\n\nhttps://example.org/part",
    store: "ozon", manufacturer: "Bosch", sku: "123456", name: "Щётка стеклоочистителя",
    quantity: 2, amountKopecks: 20000, zone: "body", skippedLines: 1, purchaseUrl: "https://example.org/part",
  },
  {
    text: "Фильтр 200 ₽\nСумма заказа: 999 ₽\nОбщая сумма: 999 ₽\nИтого к оплате: 999 ₽\nСтоимость доставки: 300 ₽",
    store: "generic", manufacturer: "", sku: "", name: "Фильтр",
    quantity: 1, amountKopecks: 20000, zone: "engine", skippedLines: 4,
  },
] satisfies (Omit<ParsedCartPart, "id" | "purchaseUrl"> & { text: string; skippedLines: number; purchaseUrl?: string })[];

for (const { text, skippedLines, ...part } of cases) {
  test(`Распознаёт ${part.store}: ${part.name}`, () => {
    assert.deepEqual(parsePartsCart(text), {
      store: part.store, skippedLines, items: [{ id: "1", purchaseUrl: "", ...part }],
    });
  });
}

test("Ограничивает длину полей и отбрасывает VIN и небезопасные ссылки", () => {
  const { items } = parsePartsCart(
    `Название: ${"я".repeat(150)}\nБренд: ${"ж".repeat(100)}\nАртикул: VIN WBA12345678901234\nСсылка: https://user@emex.ru/part\n\n` +
    `Шина\nАртикул: ${"XQ".repeat(45)}\nСсылка: http://example.org\n\n` +
    `Амортизатор задний 1 шт. 7 ₽\nhttps://example.org/${"x".repeat(2048)}`,
  );
  assert.equal(items.length, 3);
  const [first, second, third] = items;
  assert.equal(first?.name.length, 120);
  assert.equal(first?.manufacturer.length, 80);
  assert.equal(first?.sku, "");
  assert.equal(first?.purchaseUrl, "");
  assert.equal(second?.sku.length, 80);
  assert.equal(second?.purchaseUrl, "");
  assert.equal(second?.zone, "wheels");
  assert.equal(second?.amountKopecks, null);
  assert.equal(third?.zone, "rear");
  assert.equal(third?.purchaseUrl, "");
});

test("Отбрасывает VIN с пробелами и дефисами", () => {
  for (const vin of ["WBA 12345678901234", "WBA-1234567-8901234"]) {
    const { items } = parsePartsCart("Колодки\nАртикул: " + vin);
    assert.equal(items.length, 1);
    assert.equal(items[0]?.sku, "");
  }
});

test("Проверяет допустимый диапазон порта ссылки", () => {
  for (const port of ["0", "65536", "", "abc", "1", "65535"]) {
    const url = `https://example.org:${port}/part`;
    const { items } = parsePartsCart("Колодки\nАртикул: ABC123\n" + url);
    assert.equal(items.length, 1);
    assert.equal(items[0]?.purchaseUrl, port === "1" || port === "65535" ? url : "", port);
  }
});

test("preserves item boundaries when multiple labeled items start with manufacturer", () => {
  const raw = [
    "Бренд: Bosch", "Артикул: A123", "Название: Фильтр масляный", "Цена: 1200 ₽",
    "",
    "Бренд: ATE", "Артикул: B456", "Название: Колодки тормозные передние", "Цена: 4800 ₽",
  ].join("\n");
  const { items } = parsePartsCart(raw);
  assert.equal(items.length, 2);
  assert.deepEqual(items.map(({ manufacturer, sku }) => [manufacturer, sku]), [
    ["Bosch", "A123"],
    ["ATE", "B456"],
  ]);
});

test("распознаёт Колёса Даром и сохраняет размер и модель шины", () => {
  for (const heading of ["Колёса Даром — заказ", "Колеса Даром", "kolesa-darom.ru"]) {
    const result = parsePartsCart(heading + "\nMichelin Pilot Sport 5 225/45ZR18 4 шт. 9 400 ₽\nИтого 37 600 ₽");
    assert.equal(result.store, "kolesa-darom");
    assert.equal(result.skippedLines, 2);
    assert.deepEqual(result.items, [{
      id: "1", name: "Michelin Pilot Sport 5 225/45ZR18", quantity: 4, amountKopecks: 940000,
      manufacturer: "", sku: "", zone: "wheels", store: "kolesa-darom", purchaseUrl: "",
    }]);
  }
});

test("сохраняет артикул и размер из таблицы заказа шин", () => {
  const result = parsePartsCart("Товар | Код товара | Количество\nNokian Hakkapeliitta 10 225/55 R17 | NK123 | 4", "kolesa-darom");
  assert.equal(result.items[0]?.name, "Nokian Hakkapeliitta 10 225/55 R17");
  assert.equal(result.items[0]?.sku, "NK123");
  assert.equal(result.items[0]?.quantity, 4);
  assert.equal(result.items[0]?.zone, "wheels");
});

test("добавляет размер из отдельной строки к модели шины", () => {
  const { items } = parsePartsCart("Колёса Даром\nMichelin Pilot Sport 5\nРазмер: 225/45 R18\n4 шт.");
  assert.equal(items.length, 1);
  assert.equal(items[0]?.name, "Michelin Pilot Sport 5 225/45 R18");
  assert.equal(items[0]?.quantity, 4);
});

test("присоединяет размер перед моделью и не теряет следующий артикул", () => {
  for (const name of ["Michelin Pilot Sport 5", "Название: Michelin Pilot Sport 5"]) {
    const { items, skippedLines } = parsePartsCart(`Размер: 225/45 R18\n\n${name}\nАртикул: MP225\nЦена: 9 400 ₽`);
    assert.equal(skippedLines, 0);
    assert.equal(items.length, 1);
    assert.deepEqual(items[0], {
      id: "1", store: "generic", zone: "wheels", name: "Michelin Pilot Sport 5 225/45 R18",
      sku: "MP225", quantity: 1, amountKopecks: 940000, manufacturer: "", purchaseUrl: "",
    });
  }
});
