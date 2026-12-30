import assert from "node:assert/strict";
import test from "node:test";
import { readdirSync, readFileSync } from "node:fs";
import {
  hasFreeRecallRepair,
  loadRecallCatalog,
  matchRecallCampaigns as matchCampaigns,
  recallCatalog,
  recallCheckId,
} from "./recalls.ts";

import { lookupBMW } from "./bmw-catalog.ts";

function matchRecallCampaigns(...[campaigns, car]: Parameters<typeof matchCampaigns>) {
  return matchCampaigns(campaigns, car, car.vin ? lookupBMW(car.vin) : undefined);
}

test("recall catalogs follow the car family and load only the selected pack", async () => {
  const samples = [
    ["BMW 320Li", "bmw", "cn-starter-relay"],
    ["Джили Атлас", "geely", "ru-geely-atlas-parking"],
    ["Chery Tiggo 5x", "chery", "cn-chery-rear-axle"],
    ["Chery Exeed RX", "exeed", "ru-exeed-rx-infotainment"],
    ["TANK 500", "tank", "ru-tank-500-fuel"],
    ["Li Xiang MEGA", "lixiang", "cn-li-mega-coolant"],
    ["Volkswagen Tiguan", "vag", "us-vw-tiguan-airbag"],
    ["Mercedes-Benz GLE", "mercedes", "us-mercedes-48v-ground"],
    ["Lexus LX600", "toyota", "us-toyota-lexus-v35a"],
  ] as const;
  const loaded = await Promise.all(samples.map(async ([name, expected, id]) => {
    const catalog = recallCatalog({ name, spec: "" });
    assert.equal(catalog, expected);
    const cards = await loadRecallCatalog(catalog);
    assert.ok(cards.some((card) => card.id === id), name);
    const english = await loadRecallCatalog(catalog, "en");
    assert.deepEqual(english.map(recallCheckId), cards.map(recallCheckId));
    for (const card of english) {
      assert.doesNotMatch([card.title, card.scope, card.check, card.campaignCode].join(" "), /[а-яё]/i, card.id);
      assert.ok(card.title.length <= 120 && card.scope && card.check, card.id);
    }
    return cards;
  }));
  assert.ok(loaded[0]?.some((card) => card.id === "ru-bmw-e46-takata"));
  const ids = loaded.flat().map((card) => card.id);
  assert.equal(new Set(ids).size, ids.length, "a loader must not include another pack's cards");
  assert.equal(recallCatalog({ name: "BMW 320Li", spec: "" }, false), undefined);
  assert.equal(recallCatalog({ name: "Volkswagen Tiguan", spec: "" }, false), "vag");
  assert.equal(recallCatalog({ name: "Volvo XC60", spec: "" }), undefined);
});

test("campaign applicability uses model, chassis, engine and inclusive year bounds", async () => {
  const bmw = await loadRecallCatalog("bmw");
  const starter = bmw.find((card) => card.id === "cn-starter-relay")!;
  const profile = { name: "BMW 320Li", bodyCode: "F35", spec: "B48 2020" };
  assert.deepEqual(matchRecallCampaigns([starter], profile), [starter]);
  assert.deepEqual(matchRecallCampaigns([starter], { ...profile, bodyCode: "G30" }), []);
  assert.deepEqual(matchRecallCampaigns([starter], { ...profile, engine: "B47" }), []);
  assert.deepEqual(matchRecallCampaigns([starter], { ...profile, spec: "B48 2021" }), []);
  assert.deepEqual(matchRecallCampaigns([starter], { ...profile, productionDate: "2018-10-09" }), [starter]);
  assert.deepEqual(matchRecallCampaigns([starter], { ...profile, productionDate: "2021-01-01" }), []);

  const [tank] = await loadRecallCatalog("tank");
  assert.ok(tank);
  assert.deepEqual(matchRecallCampaigns([tank], { name: "Танк 500 Blacktrail", spec: "2023" }), [tank]);
  assert.deepEqual(matchRecallCampaigns([tank], { name: "Tank 300", spec: "2023" }), []);
  assert.deepEqual(matchRecallCampaigns([tank], { name: "Tank 500", spec: "2025" }), []);
});

test("only free recalls display the recall badge and related bulletins share their recall status", async () => {
  const bmw = await loadRecallCatalog("bmw");
  const starter = bmw.find((card) => card.id === "cn-starter-relay")!;
  const vent = bmw.find((card) => card.id === "coolant-vent-line")!;
  const oil = bmw.find((card) => card.id === "oil-filter-housing")!;
  assert.equal(starter.kind, "recall");
  assert.equal(vent.kind, "service_action");
  assert.equal(oil.kind, "tsb");
  assert.equal(hasFreeRecallRepair(starter), true);
  assert.equal(vent.freeAtDealer, true);
  assert.equal(hasFreeRecallRepair(vent), false);
  assert.equal(hasFreeRecallRepair(oil), false);
  const egr = bmw.filter((card) => card.campaignCode === "21V-907");
  assert.equal(egr.length, 2);
  assert.equal(new Set(egr.map(recallCheckId)).size, 1);
});

test("official BMW and multi-brand campaign JSON obey the catalog schema", () => {
  const catalogDir = new URL("../../../shared/recalls/", import.meta.url);
  const files = readdirSync(catalogDir).filter((name) => name.endsWith(".json")).map((name) => new URL(name, catalogDir));
  files.push(new URL("../../../shared/bmw/issues.json", import.meta.url));
  const ids = new Set<string>();

  for (const file of files) {
    const rows = JSON.parse(readFileSync(file, "utf8"));
    assert.ok(Array.isArray(rows) && rows.length > 0, file.pathname);
    for (const card of rows) {
      const label = `${file.pathname}: ${card.id}`;
      assert.match(card.id, /^[a-z0-9][a-z0-9-]{0,95}$/, label);
      assert.ok(!ids.has(card.id), label);
      ids.add(card.id);
      assert.ok(["recall", "tsb", "service_action"].includes(card.kind), label);
      assert.ok(["RU", "CN", "US", "EU", "GLOBAL"].includes(card.market), label);
      assert.equal(typeof card.freeAtDealer, "boolean", label);
      if (card.kind === "recall") assert.equal(card.freeAtDealer, true, label);
      if (card.kind === "tsb") assert.equal(card.freeAtDealer, false, label);
      for (const field of ["title", "check", "scope", "source", "campaignCode"]) {
        assert.ok(typeof card[field] === "string" && card[field].trim(), `${label} · ${field}`);
      }
      if (card.kind !== "recall") assert.equal(card.vinCheckUrl, undefined, label);
      for (const link of [card.url, card.vinCheckUrl].filter(Boolean)) {
        const url = new URL(link);
        assert.equal(url.protocol, "https:", `${label} · ${link}`);
        assert.ok(!url.username && !url.password, `${label} · ${link}`);
        assert.ok(![...url.searchParams.keys()].some((key) => /vin/i.test(key)), `${label} · ${link}`);
      }
      assert.ok(Array.isArray(card.chassis) && Array.isArray(card.engines), label);
      assert.ok(card.chassis.length || card.models?.length || card.modelRanges?.length || card.engines.length, label);
      for (const field of ["chassis", "models", "engines", "excludeModels", "excludeEngines"]) {
        const terms = card[field];
        assert.ok(terms === undefined || (Array.isArray(terms) && terms.every(
          (term) => typeof term === "string" && term.trim(),
        )), `${label} · ${field}`);
      }
      for (const range of card.modelRanges ?? []) {
        assert.ok(Array.isArray(range.models) && range.models.length > 0 &&
          range.models.every((model: unknown) => typeof model === "string" && model.trim()), label);
      }
      for (const range of [card, ...card.modelRanges ?? []]) {
        for (const year of [range.since, range.until]) {
          assert.ok(year === undefined || (Number.isInteger(year) && year >= 1900 && year <= 2099), label);
        }
        assert.ok((range.since ?? card.since ?? 0) <= (range.until ?? card.until ?? Infinity), label);
        for (const date of [range.productionSince, range.productionUntil]) {
          if (date !== undefined) assert.match(date, /^(?:19|20)\d{2}-\d{2}-\d{2}$/, label);
        }
        if (range.productionSince && range.productionUntil) {
          assert.ok(range.productionSince <= range.productionUntil, label);
        }
      }
    }
  }
});

test("BMW recall matching fills missing VIN details and respects manual engine and chassis", async () => {
  const bmw = await loadRecallCatalog("bmw");
  const recall = bmw.find(({ id }) => id === "n57-egr")!;
  const car = { name: "BMW X5 xDrive35d", spec: "2015", vin: "5UXKS4C000A123456" };
  assert.deepEqual(matchRecallCampaigns([recall], car), [recall]);
  assert.deepEqual(matchRecallCampaigns([recall], { ...car, vin: "", bodyCode: "F10", engine: "N57T" }), [recall]);
  assert.deepEqual(matchRecallCampaigns([recall], { ...car, spec: "2015 N57T" }), [recall]);
  assert.deepEqual(matchRecallCampaigns([recall], { ...car, engine: "N55" }), []);
  assert.deepEqual(matchRecallCampaigns([recall], { ...car, spec: "2015 F11" }), []);
  const petrol = { ...recall, chassis: ["G20"], engines: ["B58"] };
  assert.deepEqual(matchRecallCampaigns([petrol], { name: "BMW M340i", spec: "G20 B58" }), [petrol]);
  const modelSpecific = { ...recall, models: ["X5 xDrive35d"] };
  assert.deepEqual(matchRecallCampaigns([modelSpecific], { ...car, name: "BMW" }), [modelSpecific]);
  assert.deepEqual(matchRecallCampaigns([modelSpecific], { ...car, name: "BMW 530d" }), []);
});

test("24V-381 separates production windows from model years by model", async () => {
  const [recall] = await loadRecallCatalog("toyota");
  assert.ok(recall);
  const car = { name: "Toyota Tundra", spec: "", productionDate: "2021-11-02" };
  for (const spec of ["", "2021", "2022", "MY 2022"]) {
    assert.deepEqual(matchRecallCampaigns([recall], { ...car, spec }), [recall]);
  }
  assert.deepEqual(matchRecallCampaigns([recall], { name: car.name, spec: "2021" }), [recall]);
  assert.deepEqual(matchRecallCampaigns([recall], { ...car, spec: "MY 2021" }), []);
  assert.deepEqual(matchRecallCampaigns([recall], { ...car, productionDate: "2021-11-01" }), []);
  assert.deepEqual(matchRecallCampaigns([recall], { ...car, productionDate: "2023-02-14" }), []);
  assert.deepEqual(matchRecallCampaigns([recall], { name: "Lexus LX600", spec: "", productionDate: "2023-02-01" }), []);
});

test("24V-207 matches compact and spaced trims against their own model years", async () => {
  const [recall] = await loadRecallCatalog("mercedes");
  assert.ok(recall);
  for (const [name, spec, expected] of [
    ["GLE450", "2020", true], ["Mercedes GLE 450 4MATIC", "2024", true],
    ["GLE 350", "2020", false], ["GLE350", "2023", true],
    ["GLS450", "2019", true], ["GLS 450", "2024", false],
    ["GLS580", "2024", false], ["GLE580", "2023", true],
    ["GLS600 Maybach", "2024", false], ["GLS63 AMG", "2023", true],
    ["AMG GLE53 Coupe", "2024", true], ["GLE63S Coupe", "2021", true],
    ["GLE 500", "2023", false],
  ] as const) {
    assert.equal(recallCatalog({ name, spec }), "mercedes", name);
    assert.equal(matchRecallCampaigns([recall], { name, spec }).length, Number(expected), `${name} ${spec}`);
  }
});

test("SIB 11 10 25 includes documented engine variants and family-level candidates", async () => {
  const bmw = await loadRecallCatalog("bmw");
  const bulletin = bmw.find(({ id }) => id === "oil-filter-housing")!;
  for (const engine of ["B46D", "b48p", "XB1G", "B46", "B48"]) {
    assert.deepEqual(matchRecallCampaigns([bulletin], { name: "BMW", spec: "", bodyCode: "G20", engine }), [bulletin], engine);
  }
  for (const engine of ["B48A", "B58", "XB1H"]) {
    assert.deepEqual(matchRecallCampaigns([bulletin], { name: "BMW", spec: "", bodyCode: "G20", engine }), [], engine);
  }
});
