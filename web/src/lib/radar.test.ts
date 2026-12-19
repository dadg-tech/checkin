import test from "node:test";
import assert from "node:assert/strict";
import { compileRadarPacks } from "../../../scripts/radar-compiler.mjs";
import type { RadarCarInput, RadarFamilyId, RadarHit, RadarPack } from "@shared/radar/schema.ts";
import { detectRadarFamily } from "./radar-router.ts";
import { evaluateRadar, radarLogged, radarPlan, radarQuestion } from "./radar-engine.ts";

const FAMILIES = [
  "bmw", "vag", "mercedes", "toyota", "nissan", "china", "euro-japan", "universal",
] as const satisfies readonly RadarFamilyId[];

const BMW_LEGACY_IDS = [
  "b-oil-filter-seals",
  "b48-pcv",
  "b48-cover",
  "n47-chain-rattle",
  "diesel-intake-soot",
  "diesel-dpf-loading",
  "m57-intake-flaps",
  "n43-n53-injector",
  "n55-charge-pipe",
  "n55-oil-gasket",
  "s65-rod-bearings",
  "n20-oil-pump-drive",
  "n54-hpfp",
  "n54-wastegate",
  "n63-valve-seals",
  "n52-lifter-noise",
] as const;

const compiled = compileRadarPacks();

function pack(family: RadarFamilyId): RadarPack {
  const entry = compiled.packs.get(family);
  if (!entry) throw new Error(`missing radar pack ${family}`);
  return entry.pack;
}

function car(name: string, spec: string, odometerKm: number): RadarCarInput {
  return { name, spec, odometerKm };
}

function radar(input: RadarCarInput, history: { title: string; text?: string }[] = []) {
  const family = detectRadarFamily(input);
  const primary = family ? pack(family) : undefined;
  const evaluation = evaluateRadar(input, {
    ...(primary ? { primary } : {}),
    universal: pack("universal"),
  }, history);
  return { family, ...evaluation };
}

function ids(hits: readonly { id: string }[]): string[] {
  return hits.map((hit) => hit.id);
}

function requireHit(hits: readonly RadarHit[], id: string): RadarHit {
  const hit = hits.find((item) => item.id === id);
  assert.ok(hit, `missing ${id}; got ${ids(hits).join(", ")}`);
  return hit;
}

test("compileRadarPacks собирает 8 семейств и 16 карточек BMW", () => {
  assert.equal(compiled.manifest.v, 1);
  assert.deepEqual(Object.keys(compiled.manifest.packs).sort(), [...FAMILIES].sort());
  assert.deepEqual([...compiled.packs.keys()].sort(), [...FAMILIES].sort());

  for (const family of FAMILIES) {
    const entry = compiled.manifest.packs[family];
    const built = pack(family);
    assert.equal(built.v, 1);
    assert.equal(built.family, family);
    assert.ok(built.label.trim());
    assert.ok(built.cards.length > 0, family);
    assert.equal(entry.family, family);
    assert.equal(entry.cards, built.cards.length);
    assert.equal(entry.hash.length, 8);
    assert.ok(entry.bytes > 0);
    assert.equal(entry.url, `/assets/radar/${family}.${entry.hash}.json`);
    for (const card of built.cards) {
      assert.ok(card.id && card.title && card.check && card.rules.length > 0, card.id);
    }
  }

  const bmw = pack("bmw");
  assert.deepEqual(bmw.cards.map((card) => card.id), [...BMW_LEGACY_IDS]);
  assert.ok(bmw.cards.every((card) => card.legacyMarkerPrefix === "bmw-radar"));
  assert.equal(compiled.manifest.packs.bmw.cards, 16);
});

test("detectRadarFamily различает семьи по имени, шифру и VIN", () => {
  const cases: [RadarCarInput, RadarFamilyId | null][] = [
    [car("БМВ 320i", "", 0), "bmw"],
    [car("BMW X5", "", 0), "bmw"],
    [car("mini cooper", "", 0), "bmw"],
    [car("Семейная", "G20 · B48", 0), "bmw"],
    [car("", "B58", 0), "bmw"],
    [car("Фольксваген Тигуан", "", 0), "vag"],
    [car("VW Tiguan", "2.0 TSI", 0), "vag"],
    [car("Ауди A4", "B9", 0), "vag"],
    [car("Шкода Октавия", "", 0), "vag"],
    [car("Порше", "EA888 DQ500", 0), "vag"],
    [car("Мерседес E200", "W213", 0), "mercedes"],
    [car("Mercedes-Benz", "M274", 0), "mercedes"],
    [car("GLC 300", "", 0), "mercedes"],
    [car("Тойота Камри", "", 0), "toyota"],
    [car("Lexus RX350", "", 0), "toyota"],
    [car("Camry", "XV70", 0), "toyota"],
    [car("Ниссан X-Trail", "T32", 0), "nissan"],
    [car("Кашкай", "", 0), "nissan"],
    [car("Инфинити QX50", "", 0), "nissan"],
    [car("Geely Monjaro", "", 0), "china"],
    [car("Джили Монджаро", "", 0), "china"],
    [car("LiXiang L9", "", 0), "china"],
    [car("Лисян L7", "", 0), "china"],
    [car("Tank 300", "", 0), "china"],
    [car("Exeed TXL", "", 0), "china"],
    [car("Chery Tiggo", "", 0), "china"],
    [car("Volvo XC60", "Drive-E", 0), "euro-japan"],
    [car("Вольво", "", 0), "euro-japan"],
    [car("Mazda CX-5", "", 0), "euro-japan"],
    [car("Хонда CR-V", "", 0), "euro-japan"],
    [car("Subaru Forester", "", 0), "euro-japan"],
    [car("Range Rover Evoque", "", 0), "euro-japan"],
    [car("Genesis GV70", "", 0), "euro-japan"],
    [car("Mitsubishi Outlander", "2.4 CVT 4WD", 0), null],
    [car("Hyundai Solaris", "", 0), null],
    [car("Ford Focus", "", 0), null],
    [car("", "", 0), null],
    [car("L9", "", 0), null],
  ];
  for (const [input, family] of cases) {
    assert.equal(detectRadarFamily(input), family, `${input.name} ${input.spec}`);
  }

  const vins: [string, RadarFamilyId | null][] = [
    ["WBA8D9C50JA123456", "bmw"],
    ["WBS12345678901234", "bmw"],
    ["5UX12345678901234", "bmw"],
    ["WVWZZZ3CZWE123456", "vag"],
    ["WAUZZZF49JA123456", "vag"],
    ["XW8ZZZ5NZBG123456", "vag"],
    ["WDD2130451A123456", "mercedes"],
    ["W1K2130451A123456", "mercedes"],
    ["4JG12345678901234", "mercedes"],
    ["JTDKN3DU0A0123456", "toyota"],
    ["JTHBK1GG5D2123456", "toyota"],
    ["SB1KS56E00E123456", "toyota"],
    ["JN1TBNT32U0123456", "nissan"],
    ["SJNFAAJ11U0123456", "nissan"],
  ];
  for (const [vin, family] of vins) {
    assert.equal(detectRadarFamily({ name: "Toyota Camry", spec: "", vin }), family, vin);
  }
  assert.equal(detectRadarFamily({ name: "", spec: "", vin: "1HGCM82633A123456" }), null);
});

test("BMW 320i G20 B48 попадает в карточки B48 и помнит bmw-radar", () => {
  const input = car("BMW 320i", "G20 · B48", 100_000);
  const open = radar(input);
  assert.equal(open.family, "bmw");
  assert.equal(open.ambiguous, false);
  for (const id of ["b48-pcv", "b48-cover", "b-oil-filter-seals"]) {
    const hit = requireHit(open.hits, id);
    assert.equal(hit.family, "bmw");
    assert.equal(hit.markerPrefix, "bmw-radar");
    assert.equal(hit.status, "upcoming");
    assert.equal(hit.confidence, "exact");
    assert.match(hit.matchedBy, /B48/);
  }
  assert.ok(!ids(open.hits).includes("n47-chain-rattle"));
  assert.ok(!ids(open.hits).includes("n55-charge-pipe"));
  assert.ok(open.hits.length <= 5);

  const hidden = radar(input, [{ title: "Другое", text: "уже спросили bmw-radar:b48-pcv" }]);
  assert.ok(!ids(hidden.hits).includes("b48-pcv"));
  assert.ok(ids(hidden.hits).includes("b48-cover"));
  assert.ok(ids(hidden.hits).includes("b-oil-filter-seals"));
});

test("VW Tiguan 2 EA888 DQ500 и Audi A4 B9 2.0 TFSI попадают в карточки VAG", () => {
  const tiguan = radar(car("VW Tiguan 2", "2.0 TSI EA888 DQ500", 90_000));
  assert.equal(tiguan.family, "vag");
  assert.equal(tiguan.ambiguous, false);
  const haldex = requireHit(tiguan.hits, "vag-haldex5-service");
  assert.equal(haldex.topic, "awd-coupling");
  assert.equal(haldex.markerPrefix, "radar");
  assert.equal(haldex.intervalKm, 45_000);
  assert.equal(haldex.intervalMonths, 36);
  const dsg = requireHit(tiguan.hits, "vag-wet-dsg-fluid");
  assert.equal(dsg.topic, "dct-fluid");
  assert.equal(dsg.intervalKm, 60_000);
  assert.equal(dsg.intervalMonths, 48);
  assert.equal(dsg.markerPrefix, "radar");
  requireHit(tiguan.hits, "vag-ea888-cooling-pump");
  assert.ok(!ids(tiguan.hits).includes("vag-dq200-mechatronics"));
  assert.ok(!ids(tiguan.hits).includes("vag-ea211-timing-belt"));
  assert.ok(!ids(tiguan.hits).some((id) => id.startsWith("universal-") && (
    id.includes("awd") || id.includes("dct") || id.includes("cvt")
  )));

  const a4 = radar(car("Audi A4 B9 2.0 TFSI", "", 95_000));
  assert.equal(a4.family, "vag");
  assert.match(a4.matchedLabel, /A4/);
  assert.match(a4.matchedLabel, /B9/);
  assert.ok(!a4.matchedLabel.includes("Gen4"), a4.matchedLabel);
  assert.ok(!ids(a4.hits).includes("vag-haldex5-service"));
  const dl501 = requireHit(a4.hits, "vag-dl501-fluid");
  assert.equal(dl501.intervalKm, 60_000);
  assert.equal(dl501.intervalMonths, 48);
  const cooling = requireHit(a4.hits, "vag-ea888-cooling-pump");
  assert.match(cooling.matchedBy, /Gen3/);
  assert.ok(!cooling.matchedBy.includes("Gen4"));
  assert.ok(!ids(a4.hits).includes("vag-wet-dsg-fluid"));

  const a4Quattro = radar(car("Audi A4 B9 2.0 TFSI quattro", "", 95_000));
  const a4Haldex = requireHit(a4Quattro.hits, "vag-haldex5-service");
  assert.equal(a4Haldex.status, "overdue");
});

test("Tiguan 2.0 TSI EA888 DQ500 не подтверждает EA888 Gen4", () => {
  const tiguan = radar(car("VW Tiguan 2", "2.0 TSI EA888 DQ500", 90_000));
  assert.equal(tiguan.ambiguous, false);
  assert.match(tiguan.matchedLabel, /DQ500/);
  assert.ok(!tiguan.matchedLabel.includes("Gen4"), tiguan.matchedLabel);
  const cooling = requireHit(tiguan.hits, "vag-ea888-cooling-pump");
  assert.match(cooling.matchedBy, /Gen3/);
  assert.ok(!cooling.matchedBy.includes("Gen4"), cooling.matchedBy);
});

test("Mercedes E200 W213 M274 попадает в карточки M274 и 9G", () => {
  const e200 = radar(car("Mercedes E200", "W213 M274", 85_000));
  assert.equal(e200.family, "mercedes");
  assert.equal(e200.ambiguous, false);
  assert.match(e200.matchedLabel, /W213/);
  assert.match(e200.matchedLabel, /M274/);
  const fluid = requireHit(e200.hits, "mb-7g9g-at-fluid");
  assert.equal(fluid.topic, "at-fluid");
  assert.equal(fluid.markerPrefix, "radar");
  assert.equal(fluid.intervalKm, 60_000);
  assert.equal(fluid.intervalMonths, 48);
  requireHit(e200.hits, "mb-m274-thermostat");
  requireHit(e200.hits, "mb-m274-cam-adjusters");
  requireHit(e200.hits, "mb-m274-crankcase-vent");
  assert.ok(!ids(e200.hits).includes("mb-m264-cylinder-head"));
  assert.ok(!ids(e200.hits).includes("mb-om654-timing-chain"));
  assert.ok(!ids(e200.hits).includes("universal-at-fluid"));
});

test("Toyota Camry 70 2.5 выбирает A25A-FKS и UB80, а не 2GR", () => {
  const camry = radar(car("Toyota Camry 70 2.5", "", 80_000));
  assert.equal(camry.family, "toyota");
  assert.equal(camry.ambiguous, false, `${camry.matchedLabel}; hits: ${ids(camry.hits).join(", ")}`);
  const expected = [
    "a25a-fks-egr-cooler",
    "a25a-fks-electric-water-pump",
    "a25a-fks-intake-valves",
    "ua80e-ub80e-atf",
  ];
  const missing = expected.filter((id) => !ids(camry.hits).includes(id));
  assert.deepEqual(missing, [], `hits: ${ids(camry.hits).join(", ")}`);
  assert.ok(!ids(camry.hits).includes("2gr-fe-vvti-oil-line"));
  assert.ok(!ids(camry.hits).includes("2gr-fe-rear-bank-plugs"));
  const atf = requireHit(camry.hits, "ua80e-ub80e-atf");
  assert.equal(atf.topic, "at-fluid");
  assert.equal(atf.intervalKm, 50_000);
  assert.ok(!ids(camry.hits).includes("universal-at-fluid"));
});

test("Lexus RX350 попадает в полный привод и ATF UA80, без гибридных карточек", () => {
  const rx = radar(car("Lexus RX350", "", 90_000));
  assert.equal(rx.family, "toyota");
  assert.equal(rx.ambiguous, false, `${rx.matchedLabel}; hits: ${ids(rx.hits).join(", ")}`);
  requireHit(rx.hits, "toyota-awd-transfer-diff-oil");
  requireHit(rx.hits, "toyota-awd-coupling-check");
  const atf = requireHit(rx.hits, "ua80e-ub80e-atf");
  assert.equal(atf.topic, "at-fluid");
  assert.equal(atf.intervalKm, 50_000);
  assert.ok(!ids(rx.hits).some((id) => id.startsWith("hybrid-")));
  assert.ok(!ids(rx.hits).includes("universal-awd-coupling"));
});

test("Nissan X-Trail T32 CVT показывает JF016E и глушит общий вариатор", () => {
  const input = car("Nissan X-Trail T32 2.5 CVT", "", 50_000);
  const xtrail = radar(input);
  assert.equal(xtrail.family, "nissan");
  const fluid = requireHit(xtrail.hits, "jatco-jf016e-fluid-filter");
  assert.equal(fluid.topic, "cvt-fluid");
  assert.equal(fluid.family, "nissan");
  assert.equal(fluid.markerPrefix, "radar");
  assert.equal(fluid.intervalKm, 45_000);
  requireHit(xtrail.hits, "jatco-cvt-radiator-clean");
  assert.ok(!ids(xtrail.hits).includes("universal-cvt-fluid"));
  assert.ok(!ids(xtrail.hits).includes("qr25de-timing-chain"));
  assert.ok(!ids(xtrail.hits).includes("jatco-jf011e-fluid-filter"));

  const universalOnly = evaluateRadar(input, { universal: pack("universal") });
  assert.ok(ids(universalOnly.hits).includes("universal-cvt-fluid"));
});

test("Geely Monjaro и LiXiang L9 попадают в свои карточки", () => {
  const monjaro = radar(car("Geely Monjaro", "", 55_000));
  assert.equal(monjaro.family, "china");
  assert.equal(monjaro.ambiguous, false);
  const plugs = requireHit(monjaro.hits, "geely-20t-spark-plugs");
  assert.equal(plugs.status, "overdue");
  assert.equal(plugs.intervalKm, 35_000);
  const atf = requireHit(monjaro.hits, "aisin-8at-fluid");
  assert.equal(atf.topic, "at-fluid");
  assert.equal(atf.intervalKm, 55_000);
  const haldex = requireHit(monjaro.hits, "cma-haldex-coupling");
  assert.equal(haldex.topic, "awd-coupling");
  assert.equal(haldex.intervalKm, 50_000);
  assert.ok(!ids(monjaro.hits).some((id) => id.startsWith("li-")));
  assert.ok(!ids(monjaro.hits).includes("universal-at-fluid"));
  assert.ok(!ids(monjaro.hits).includes("universal-awd-coupling"));

  const l9 = radar(car("LiXiang L9", "", 45_000));
  assert.equal(l9.family, "china");
  assert.equal(l9.ambiguous, false);
  assert.match(l9.matchedLabel, /L9/);
  const front = requireHit(l9.hits, "li-reducer-front");
  assert.equal(front.intervalKm, 50_000);
  requireHit(l9.hits, "li-reducer-rear");
  const cooling = requireHit(l9.hits, "li-rev-cooling");
  assert.equal(cooling.topic, "hybrid-cooling");
  assert.ok(!ids(l9.hits).some((id) => id.startsWith("geely-") || id.startsWith("cma-")));
  assert.ok(!ids(l9.hits).includes("universal-hybrid-cooling"));
  assert.ok(!ids(l9.hits).includes("universal-air-suspension"));
});

test("Volvo XC60 Drive-E попадает в ремень, PCV и просроченное масло Aisin", () => {
  const xc60 = radar(car("Volvo XC60", "Drive-E", 80_000));
  assert.equal(xc60.family, "euro-japan");
  assert.equal(xc60.ambiguous, false);
  assert.match(xc60.matchedLabel, /XC60/);
  assert.match(xc60.matchedLabel, /Drive-E/);
  const atf = requireHit(xc60.hits, "volvo-aisin-8at-fluid");
  assert.equal(atf.status, "overdue");
  assert.equal(atf.topic, "at-fluid");
  assert.equal(atf.intervalKm, 55_000);
  const belt = requireHit(xc60.hits, "volvo-drive-e-timing-belt");
  assert.equal(belt.intervalKm, 100_000);
  assert.equal(belt.markerPrefix, "radar");
  requireHit(xc60.hits, "volvo-drive-e-pcv");
  assert.ok(!ids(xc60.hits).includes("volvo-haldex-oil"));
  assert.ok(!ids(xc60.hits).includes("universal-at-fluid"));
  assert.ok(!ids(xc60.hits).some((id) => id.startsWith("mazda-") || id.startsWith("honda-")));
});

test("неизвестная марка берёт общий пакет по CVT и 4WD, а до 15 000 км молчит", () => {
  const input = car("Mitsubishi Outlander 2.4 CVT 4WD", "", 50_000);
  assert.equal(detectRadarFamily(input), null);
  const open = radar(input);
  assert.equal(open.family, null);
  const cvt = requireHit(open.hits, "universal-cvt-fluid");
  assert.equal(cvt.family, "universal");
  assert.equal(cvt.topic, "cvt-fluid");
  assert.equal(cvt.markerPrefix, "radar");
  assert.equal(cvt.intervalKm, 55_000);
  assert.equal(cvt.matchedBy, "Вариатор");
  const awd = requireHit(open.hits, "universal-awd-coupling");
  assert.equal(awd.topic, "awd-coupling");
  assert.equal(awd.intervalKm, 50_000);
  assert.equal(awd.matchedBy, "Полный привод");
  assert.ok(open.hits.every((hit) => hit.family === "universal"));

  const early = radar({ ...input, odometerKm: 10_000 });
  assert.deepEqual(early.hits, []);
});

test("карточка бренда с topic глушит такую же карточку общего пакета", () => {
  const samples = [
    car("BMW 320i", "G20 · B48", 100_000),
    car("VW Tiguan 2", "2.0 TSI EA888 DQ500", 90_000),
    car("Audi A4 B9 2.0 TFSI", "", 95_000),
    car("Mercedes E200", "W213 M274", 85_000),
    car("Nissan X-Trail T32 2.5 CVT", "", 50_000),
    car("Geely Monjaro", "", 55_000),
    car("LiXiang L9", "", 45_000),
    car("Volvo XC60", "Drive-E", 80_000),
  ];
  for (const input of samples) {
    const result = radar(input);
    const claimed = new Set(result.hits.filter((hit) => hit.family !== "universal" && hit.topic).map((hit) => hit.topic));
    const duplicated = result.hits.filter((hit) => hit.family === "universal" && hit.topic && claimed.has(hit.topic));
    assert.deepEqual(duplicated.map((hit) => hit.id), [], `${input.name}: ${ids(result.hits).join(", ")}`);
  }

  const atInput = car("Mercedes E200", "W213 M274 9G", 70_000);
  const withBrand = radar(atInput);
  const atOnly = evaluateRadar(atInput, { universal: pack("universal") });
  assert.equal(requireHit(withBrand.hits, "mb-7g9g-at-fluid").topic, "at-fluid");
  assert.ok(ids(atOnly.hits).includes("universal-at-fluid"));
  assert.ok(!ids(withBrand.hits).includes("universal-at-fluid"));

  const awdInput = car("VW Tiguan 2", "2.0 TSI EA888 DQ500 4Motion", 60_000);
  const awdBrand = radar(awdInput);
  const awdOnly = evaluateRadar(awdInput, { universal: pack("universal") });
  assert.equal(requireHit(awdBrand.hits, "vag-haldex5-service").topic, "awd-coupling");
  assert.ok(ids(awdOnly.hits).includes("universal-awd-coupling"));
  assert.ok(!ids(awdBrand.hits).includes("universal-awd-coupling"));
});

test("маркер bmw-radar совпадает по границе id", () => {
  const history = [{ title: "Другое", text: "закрыто bmw-radar:b48-pcv." }];
  assert.equal(radarLogged("b48-pcv", "Свист", history, "bmw-radar"), true);
  assert.equal(radarLogged("b48-pcv-2", "Следующая ревизия", history, "bmw-radar"), false);
  assert.equal(radarLogged("b48", "Мотор", history, "bmw-radar"), false);

  const shorter = [{ title: "Другое", text: "только bmw-radar:b48 в заметке" }];
  assert.equal(radarLogged("b48-pcv", "Свист", shorter, "bmw-radar"), false);
  assert.equal(radarLogged("b48", "Мотор", shorter, "bmw-radar"), true);

  const radarPrefix = [{ title: "Другое", text: "radar:vag-ea888-pcv отмечен" }];
  assert.equal(radarLogged("vag-ea888-pcv", "Вентиляция", radarPrefix), true);
  assert.equal(radarLogged("vag-ea888-pcv-2", "Вентиляция 2", radarPrefix), false);
});

test("план и вопрос несут префикс маркера и интервал", () => {
  const bmw = requireHit(radar(car("BMW 320i", "G20 · B48", 100_000)).hits, "b48-pcv");
  const bmwPlan = radarPlan(bmw);
  assert.equal(bmwPlan.kind, "service");
  assert.equal(bmwPlan.title, bmw.title);
  assert.match(bmwPlan.notes ?? "", /^bmw-radar:b48-pcv /);
  assert.ok((bmwPlan.notes ?? "").length <= 500);
  assert.equal(bmwPlan.intervalKm, undefined);
  assert.equal(bmwPlan.intervalMonths, undefined);
  assert.equal(bmwPlan.dueOdometerKm, bmw.dueOdometerKm);
  const bmwQuestion = radarQuestion(bmw, 100_000, "2026-12-16");
  assert.equal(bmwQuestion.severity, "low");
  assert.equal(bmwQuestion.reportedDate, "2026-12-16");
  assert.equal(bmwQuestion.reportedOdometerKm, 100_000);
  assert.match(bmwQuestion.description ?? "", /^bmw-radar:b48-pcv /);
  assert.ok((bmwQuestion.description ?? "").length <= 1000);

  const dsg = requireHit(radar(car("VW Tiguan 2", "2.0 TSI EA888 DQ500", 90_000)).hits, "vag-wet-dsg-fluid");
  const plan = radarPlan(dsg);
  assert.match(plan.notes ?? "", /^radar:vag-wet-dsg-fluid /);
  assert.equal(plan.intervalKm, 60_000);
  assert.equal(plan.intervalMonths, 48);
  assert.deepEqual(plan.zones, ["transmission"]);
  const question = radarQuestion(dsg, 90_000, "2026-12-16");
  assert.match(question.description ?? "", /^radar:vag-wet-dsg-fluid /);
  assert.equal(question.reportedOdometerKm, 90_000);
  assert.deepEqual(question.zones, ["transmission"]);
});

test("явная марка побеждает коллизии кодов, противоречивые данные не дают ложных карточек", () => {
  // Explicit make beats chassis/model hints
  assert.equal(detectRadarFamily({ name: "Genesis G80", spec: "2.5T" }), "euro-japan");
  assert.equal(detectRadarFamily({ name: "Toyota Q5", spec: "2.0" }), "toyota");
  assert.equal(detectRadarFamily({ name: "Кроссовер", spec: "T32 2.5" }), "nissan");

  // Contradictory explicit engines must not confirm both
  const conflictEngines = radar(car("BMW 320", "F30 B48 N47", 100_000));
  assert.ok(!ids(conflictEngines.hits).includes("b48-pcv"));
  assert.ok(!ids(conflictEngines.hits).includes("n47-chain-rattle"));

  // Year eliminating all candidates must not emit primary engine hits
  const impossibleYear = radar(car("BMW 320d", "F30 N47 2022", 100_000));
  assert.ok(!ids(impossibleYear.hits).includes("n47-chain-rattle"));

  // Explicit FWD must never recommend Haldex AWD service
  const a4Fwd = radar(car("Audi A4 B9", "2.0 TFSI FWD", 55_000));
  assert.ok(!ids(a4Fwd.hits).includes("vag-haldex5-service"));

  // Conflicting bodyCode vs spec chassis must not emit primary hits
  const chassisConflict = radar({ ...car("BMW 320i", "F30 B48", 100_000), bodyCode: "G20" });
  assert.ok(!ids(chassisConflict.hits).includes("b48-pcv"));

  // Use the shared diesel variant even in builds without classic trims.
  const diesel = radar(car("BMW 320d", "G20", 125_000));
  assert.ok(ids(diesel.hits).includes("diesel-dpf-loading"));

  // Whole-token history title matching does not false-match partial words
  assert.equal(
    radarLogged("brake-discs", "Замена тормозных дисков", [{ title: "Замена тормозных дисковых колодок" }]),
    false,
  );
});
