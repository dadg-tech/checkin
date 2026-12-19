import assert from "node:assert/strict";
import test from "node:test";
import { searchPartsCatalog, type CatalogEntry, type CatalogQuery, type PartsCatalog, type VehicleFacts } from "./parts-catalog.ts";

const position = { zone: "front", name: "Стойка", side: "left", axle: "front" } as const;
const query: CatalogQuery = { position, sku: "", manufacturer: "" };
const facts: VehicleFacts = {
  document: "Тестовая карта комплектации",
  model: "Orion 7", trim: "Polar", productionDate: "2023-01-01", options: { XX1: true, XX2: false },
};
const entry: CatalogEntry = {
  kind: "original", manufacturer: "Astra", sku: "000-7a.1",
  source: "Тестовый справочник, таблица 3", asOf: "2024-06-01",
  fitment: {
    ...position, model: "Orion 7", trim: "Polar", from: "2023-01-01", until: "2023-12-31",
    options: { XX1: true, XX2: false }, checks: [],
  },
};

function lookup(response: unknown, vehicle: VehicleFacts = facts, request = query) {
  return searchPartsCatalog({ search: async () => response }, request, new AbortController().signal, vehicle);
}

test("Подтверждение документировано для каждой границы периода выпуска и обеих опций", async () => {
  for (const productionDate of [entry.fitment.from, entry.fitment.until]) {
    const [part] = await lookup([entry], { ...facts, productionDate });
    assert.equal(part?.status, "verified");
    assert.equal(part.source, entry.source);
    assert.equal(part.asOf, entry.asOf);
    assert.match(part.restrictions.join(" "), /XX2 · исключена/);
    assert.deepEqual(part.matched, ["Документ по машине · Тестовая карта комплектации", "Узел", "Позиция", "Сторона", "Ось", "Модификация", "Комплектация",
      "Дата выпуска", "Опция XX1", "Опция XX2"]);
  }
  const [unproven] = await lookup([entry], { ...facts, document: " " });
  assert.equal(unproven?.status, "unverified");
  assert.deepEqual(unproven.missing, ["Документ с параметрами машины"]);
});

test("Неизвестный код, комплектация, дата, сторона или дополнительное условие блокируют подтверждение", async () => {
  const [part] = await lookup([entry], { document: facts.document, model: facts.model, productionDate: "2023-02-29", options: { XX2: false } },
    { ...query, position: { ...position, side: undefined } });
  assert.equal(part?.status, "unverified");
  assert.deepEqual(part.missing, ["Сторона", "Комплектация", "Дата выпуска", "Опция XX1"]);
  const [manual] = await lookup([{ ...entry, fitment: { ...entry.fitment, checks: ["Рынок поставки"] } }]);
  assert.equal(manual?.status, "unverified");
  assert.deepEqual(manual.missing, ["Рынок поставки"]);
  const [empty] = await lookup([entry], {});
  assert.equal(empty?.status, "unverified");
  assert.ok(empty.missing.includes("Модификация"));
  const extra = { ...entry, source: "Дополнение", fitment: { ...entry.fitment, options: { XX3: true } } };
  const rows = await lookup([entry, extra]);
  assert.ok(rows.every(row => row.status === "unverified" && row.missing.includes("Опция XX3")));
});

test("Конфликт важнее пробелов в данных и положительного ответа другого источника по той же детали", async () => {
  const other = { ...entry, manufacturer: "Boreal", kind: "analog" };
  const conflict = { ...entry, source: "Второй справочник", fitment: { ...entry.fitment, side: "right" } };
  const candidates = await lookup([entry, conflict, other]);
  assert.deepEqual(candidates.map(group => group.status), ["conflict", "conflict", "verified"]);
  assert.deepEqual(candidates[1]?.conflicts, ["Сторона"]);
  assert.match(candidates[0]!.conflicts.join(" "), /Противоречивые/);
  const [part] = await lookup([entry], {
    document: facts.document, trim: "Sport", productionDate: "2022-12-31", options: { XX1: false, XX2: true },
  }, { ...query, position: { ...position, axle: "rear" } });
  assert.equal(part?.status, "conflict");
  assert.deepEqual(part.conflicts, ["Ось не совпадает с выбранной подвеской", "Ось", "Комплектация", "Дата выпуска", "Опция XX1", "Опция XX2"]);
  assert.deepEqual(part.missing, ["Модификация"]);
});

test("Фильтры ищут по написанию номера и марки, оставляют исходные строки с ведущими нулями", async () => {
  const rows = [entry, { ...entry, manufacturer: "Boreal" }, { ...entry, sku: "7a.1" }];
  const results = await lookup(rows, facts, { ...query, manufacturer: "AST-RA", sku: "00 07A1" });
  assert.deepEqual(results.map(part => [part.manufacturer, part.sku]), [["Astra", "000-7a.1"]]);
});

test("Противоречие двух источников видно и при неизвестном коде опции машины", async () => {
  const opposite = { ...entry, source: "Второй справочник", fitment: { ...entry.fitment, options: { XX1: false } } };
  const rows = await lookup([entry, opposite], { ...facts, options: {} });
  assert.equal(rows.length, 2);
  for (const row of rows) {
    assert.equal(row.status, "conflict");
    assert.match(row.conflicts.join(" "), /XX1/);
  }
});

test("Сбой, лишние поля и неполные правила не дают рекомендации и не раскрывают диагностические данные", async () => {
  for (const row of [
    { ...entry, source: " " }, { ...entry, asOf: "2024-02-31" }, { ...entry, status: "verified" },
    { ...entry, fitment: { ...entry.fitment, options: undefined } },
    { ...entry, fitment: { ...entry.fitment, until: "2020-01-01" } },
    { ...entry, fitment: { ...entry.fitment, gearbox: "extra" } },
  ]) await assert.rejects(lookup([entry, row]), { message: "Каталог временно недоступен." });
});

test("Паспорт, факты авто и VIN не уходят в URL, запросы и журнал ошибок", async t => {
  const vin = "WBA12345678901234";
  const logs = [t.mock.method(console, "error"), t.mock.method(console, "warn"), t.mock.method(console, "log")];
  const requests: CatalogQuery[] = [];
  const catalog: PartsCatalog = {
    async search(input) {
      requests.push(input);
      throw new Error("https://example.test/?" + vin);
    },
  };
  const signal = new AbortController().signal;
  for (const input of [
    { ...query, sku: vin }, { ...query, manufacturer: vin.toLowerCase() },
    { ...query, position: { ...position, name: "См. WBA-1234567 8901234" } },
  ]) await assert.rejects(searchPartsCatalog(catalog, input, signal), { message: "Удалите VIN из запроса к каталогу." });
  assert.equal(requests.length, 0);
  const request = { ...query, vin, position: { ...position, purchaseUrl: "https://example.test/" + vin, vin } };
  const vehicle = { ...facts, vin };
  await assert.rejects(searchPartsCatalog(catalog, request, signal, vehicle), { message: "Каталог временно недоступен." });
  assert.deepEqual(requests, [query]);
  for (const log of logs) assert.equal(log.mock.callCount(), 0);
});

test("Запоздалый результат не возвращается даже при игнорировании сигнала адаптером", async () => {
  const controller = new AbortController();
  const adapter = { search: async () => [entry] };
  const pending = searchPartsCatalog(adapter, query, controller.signal, facts);
  controller.abort();
  await assert.rejects(pending, { name: "AbortError" });
});
