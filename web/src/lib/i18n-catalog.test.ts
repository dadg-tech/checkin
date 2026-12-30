import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { loadCatalog } from "./i18n.ts";
import en from "./locales/en.json" with { type: "json" };
import ru from "./locales/ru.json" with { type: "json" };

test("each message resolves in both supported languages", async () => {
  assert.deepEqual(Object.keys(en).sort(), Object.keys(ru).sort());
  assert.deepEqual(await loadCatalog("en"), en);
  assert.deepEqual(await loadCatalog("ru"), ru);
  assert.equal(en["language.allowStorage"], "Allow site storage to switch languages.");
  assert.ok(ru["language.allowStorage"].includes("хранение"));
  for (const lang of [en, ru]) assert.ok(Object.values(lang).every(value => value.length > 0));
});

test("catalog extraction preserves aliases, nested calls, whitespace and unrelated functions", context => {
  const dir = mkdtempSync(fileURLToPath(new URL("../../.i18n-test-", import.meta.url)));
  context.after(() => rmSync(dir, { recursive: true, force: true }));
  const script = join(dir, "scripts/i18n.ts");
  const input = join(dir, "src/Card.tsx");
  const locales = join(dir, "src/lib/locales");
  mkdirSync(join(dir, "scripts"));
  mkdirSync(locales, { recursive: true });
  copyFileSync(new URL("../../scripts/i18n.ts", import.meta.url), script);
  for (const lang of ["en", "ru"]) writeFileSync(join(locales, lang + ".json"), "{}");
  writeFileSync(input, `import { t as label } from "./lib/i18n.ts";
    const title = <div>{label(" Гараж ", " Garage ")}</div>;
    const other = label("Другой гараж", " Garage ");
    const dynamic = label(name, label(" Гараж ", " Garage "));
    function nested(label) { return label("А", "B"); }`);
  function run(mode: string, expected: number) {
    const result = spawnSync(process.execPath, [script, mode], { encoding: "utf8" });
    assert.equal(result.status, expected, result.stderr);
  }
  run("--check", 1);
  run("--write", 0);
  const migrated = readFileSync(input, "utf8");
  assert.ok(migrated.includes('label(name, label("Card.garage"))'));
  assert.ok(migrated.includes('return label("А", "B")'));
  assert.deepEqual(JSON.parse(readFileSync(join(locales, "ru.json"), "utf8")), {
    "Card.garage": " Гараж ", "Card.garage2": "Другой гараж",
  });
  run("--write", 0);
  assert.equal(readFileSync(input, "utf8"), migrated);
  run("--check", 0);
  writeFileSync(join(locales, "ru.json"), "{}");
  run("--check", 1);
});

test("translated placeholders can repeat or move without reinterpreting user text", async () => {
  const { interpolate } = await import("./i18n.ts");
  assert.equal(interpolate("{{cost}} · {{name}} · {{cost}}", { name: "{{cost}} $&", cost: 12 }), "12 · {{cost}} $& · 12");
  assert.equal(interpolate("{{missing}}", {}), "{{missing}}");
});
