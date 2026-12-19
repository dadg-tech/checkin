import assert from "node:assert/strict";
import test from "node:test";
import { engineDescriptions, issueCopy, transmissionCopy } from "./bmw-guide.en.ts";
import {
  applies, guideReference, matches, suggestBMW, variantDetails, variantId, variants, variantText,
} from "./bmw-guide.ts";

const ru = guideReference("ru");
const en = guideReference("en");
const cyrillic = /\p{Script=Cyrillic}/u;

function checkText(before: string, after: string, field: string) {
  assert.equal(after.trim().length > 0, before.trim().length > 0, field);
  assert.doesNotMatch(after, cyrillic, field);
}

test("English reference covers every generation, engine, transmission and issue", () => {
  assert.deepEqual([...en.byChassis.keys()], [...ru.byChassis.keys()]);
  for (const [code, { body, ...metadata }] of ru.byChassis) {
    const { body: translated, ...englishMetadata } = en.byChassis.get(code)!;
    checkText(body, translated, code);
    assert.deepEqual(englishMetadata, metadata, code);
  }

  assert.deepEqual(Object.keys(engineDescriptions).sort(), ru.engines.map(e => e.code).sort());
  for (const [index, { fuel, layout, volume, description, ...metadata }] of ru.engines.entries()) {
    const translated = en.engines[index];
    assert.ok(translated, metadata.code);
    const { fuel: ef, layout: el, volume: ev, description: ed, ...englishMetadata } = translated;
    checkText(fuel, ef, metadata.code + ".fuel");
    checkText(layout, el, metadata.code + ".layout");
    checkText(volume, ev, metadata.code + ".volume");
    checkText(description, ed, metadata.code + ".description");
    assert.deepEqual(englishMetadata, metadata, metadata.code);
  }

  assert.deepEqual(Object.keys(transmissionCopy).sort(), ru.transmissions.map(part => part.id).sort());
  assert.deepEqual(Object.keys(issueCopy).sort(), ru.issues.map(issue => issue.id).sort());
  for (const [index, { title, scope, description, check, ...rules }] of ru.transmissions.entries()) {
    const translated = en.transmissions[index];
    assert.ok(translated, rules.id);
    const { title: et, scope: es, description: ed, check: ec, ...englishRules } = translated;
    checkText(title, et, rules.id + ".title");
    checkText(scope, es, rules.id + ".scope");
    checkText(description, ed, rules.id + ".description");
    checkText(check, ec, rules.id + ".check");
    assert.deepEqual(englishRules, rules, rules.id);
  }
  for (const [index, issue] of ru.issues.entries()) {
    const translated = en.issues[index];
    assert.ok(translated, issue.id);
    const fields = ["title", "scope", "description", "check", "symptoms", "system", "source"] as const;
    for (const field of fields) checkText(issue[field], translated[field], issue.id + "." + field);
    assert.deepEqual(
      { ...translated, ...Object.fromEntries(fields.map(field => [field, issue[field]])) },
      issue,
      issue.id,
    );
  }
});

test("variant details cover both archived and researched variants", () => {
  for (const row of variants) {
    const translated = variantDetails(row, "en");
    assert.equal(variantDetails(row, "ru"), row);
    for (const field of ["drive", "market", "gearbox", "specification", "volume"] as const) {
      checkText(row[field] ?? "", translated[field] ?? "", variantId(row) + "." + field);
    }
  }
});

test("English model terms are searchable and issue applicability retains the factory vehicle data", () => {
  const row = suggestBMW("BMW 320Li", "G28 · B48 · 2022").selected!;
  assert.equal(en.byChassis.get(row.chassis)?.body, "Sedan · long wheelbase, including i3");
  assert.ok(matches(variantText(row, "en"), "sedan china rear wheel drive"));
  assert.ok(matches(variantText(row), "седан китай задний"));
  assert.equal(variantDetails(row, "en").specification, "BMW China · August 2022 · 1 998 cm³ · 156 PS · 250 N·m · wheelbase 2 961 mm");
  assert.equal(variantDetails(row, "en").volume, "2.0 L");
  const recall = en.issues.find(issue => issue.id === "cn-starter-relay")!;
  assert.equal(recall.title, "Water ingress in the starter relay");
  assert.equal(recall.source, "SAMR · China · S2025M0176V");
  assert.ok(applies(recall, row, 2019));
  assert.ok(!applies(recall, row, 2022));
  const xdrive = en.transmissions.find(part => part.id === "xdrive-atx13")!;
  const fourWheelDrive = variants.find(car => car.chassis === "G01" && car.model === "X3 xDrive20d")!;
  assert.ok(applies(xdrive, fourWheelDrive));
  assert.ok(!applies(xdrive, { ...fourWheelDrive, drive: row.drive }));
});
