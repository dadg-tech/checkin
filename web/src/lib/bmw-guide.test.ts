import archive from "./bmw-archive.ts";
import test from "node:test";
import assert from "node:assert/strict";
import {
  applies, byChassis, byEngine, engines, generations, issues, matches, researched,
  suggestBMW, transmissions, variantId, variants, variantText,
} from "./bmw-guide.ts";

test("каталог BMW: ссылки, ключи, периоды, покрытия и ограничения согласованы", () => {
  assert.equal(byChassis.size, generations.length);
  assert.equal(byEngine.size, engines.length);
  assert.equal(new Set(researched.map(variantId)).size, researched.length);
  assert.ok(variants.length >= (archive.length ? 1300 : 350));
  assert.ok(variants.filter(v => v.gearbox).length > (archive.length ? 650 : 200));
  for (const g of generations) {
    assert.ok(g.from <= (g.to ?? 2026) && (g.to ?? 2026) >= 2006 && g.from <= 2026, g.code);
  }
  assert.ok(new Set(variants.map(v => v.chassis)).size >= (archive.length ? generations.length : 60));
  assert.ok(new Set(variants.map(v => v.engine)).size >= (archive.length ? engines.length : 15));
  for (const v of variants) {
    assert.ok(byChassis.has(v.chassis) && byEngine.has(v.engine) && v.model.trim(), variantId(v));
    if (v.gearboxUrl) assert.equal(new URL(v.gearboxUrl).protocol, "https:");
  }
  const cards = [...issues, ...transmissions];
  assert.equal(new Set(cards.map(t => t.id)).size, cards.length);
  for (const item of cards) {
    assert.ok(item.chassis.length + item.engines.length > 0, item.id);
    assert.ok(item.chassis.every(c => byChassis.has(c)), item.id);
    if (item.id === "oil-filter-housing") {
      // The bulletin names exact variants. The guide indexes engine families.
      assert.deepEqual(item.engines, ["B46D", "B48P", "XB1G"]);
    } else {
      assert.ok(item.engines.every(k => byEngine.has(k)), item.id);
    }
    assert.ok(item.excludeEngines?.every(k => byEngine.has(k)) ?? true, item.id);
    assert.ok(item.check && item.scope && item.description && item.title, item.id);
  }
  assert.ok(cards.filter(item => variants.some(v => applies(item, v))).length >= (archive.length ? cards.length : 33));
  assert.equal(new Set(issues.map(t => t.title)).size, issues.length);
  assert.ok(issues.every(i => i.symptoms && i.source && i.title.length <= 120));
  for (const item of [...generations, ...engines, ...variants, ...cards]) {
    assert.equal(new URL(item.url).protocol, "https:");
  }
});

test("не угадываем мотор по шильдику или данным, противоречащим VIN", () => {
  assert.equal(suggestBMW("BMW 320i", "F30").selected, undefined);
  assert.equal(suggestBMW("BMW 320Li", "").selected, undefined);
  assert.equal(suggestBMW("BMW 320i", "G20", "WBA5V71000A123456").selected, undefined);
  assert.equal(suggestBMW("BMW 320i", "G20 · 2008").selected, undefined);
  assert.equal(suggestBMW("Мой автомобиль", "", "WBA5V71000A123456").selected?.engine, "B47");
  const results = variants.filter(v => matches(variantText(v), "B48 g20 320i"));
  assert.deepEqual(results.map(v => v.model), ["320i", "320i xDrive"]);
});

test("G28: рынок и год выпуска ограничивают подборку, 325Li и 320Li различаются", () => {
  const hint = suggestBMW("БМВ 320Li", "G28 · B48 · 2022");
  const row = hint.selected!;
  assert.equal(row.market, "Китай");
  assert.equal(row.volume, "2,0 л");
  const recall = issues.find(i => i.id === "cn-starter-relay")!;
  assert.ok(applies(recall, row, 2020));
  assert.ok(!applies(recall, row, hint.year));
  assert.ok(!applies(issues.find(i => i.id === "oil-filter-housing")!, row));
  assert.ok(issues.some(i => applies(i, row) && matches(i.symptoms, "антифриз")));
  const diff = transmissions.find(t => t.id === "g28-rear-190al")!;
  assert.ok(applies(diff, row, 2022));
  assert.ok(!applies(diff, row, 2021));
  assert.ok(!applies(diff, suggestBMW("BMW 325Li G28", "B48").selected!));
});

test("электропривод и ДВС одного кузова не смешиваются", () => {
  const ev = variants.find(v => v.chassis === "G26" && v.model === "i4 xDrive40")!;
  const ice = variants.find(v => v.chassis === "G26" && v.model === "430i xDrive")!;
  const loss = issues.find(i => i.id === "ev-power-loss")!;
  assert.ok(applies(loss, ev));
  assert.ok(!applies(loss, ice));
  assert.ok(!applies(transmissions.find(t => t.id === "xdrive-atx13")!, ev));
});
