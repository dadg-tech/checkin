import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { trimPhosphorWeights } from "./phosphor.ts";

const registry = readFileSync(new URL("../src/ui/Icon.tsx", import.meta.url), "utf8");
const definitions = new URL("../node_modules/@phosphor-icons/react/dist/defs/", import.meta.url);

test("all registry symbols retain exactly their rendered Phosphor variants", () => {
  const imports = [...registry.matchAll(/from "@phosphor-icons\/react\/(\w+)"/g)];
  assert.ok(imports.length > 0);
  for (const [, name] of imports) {
    const file = new URL(name + ".es.js", definitions);
    const trimmed = trimPhosphorWeights(readFileSync(file, "utf8"), file.pathname);
    assert.ok(trimmed, name);
    const keys = [...trimmed.matchAll(/\[\s*"([a-z]+)",/g)].map(match => match[1]).sort();
    const expected = name === "CaretRight" ? ["bold", "regular"]
      : name === "Play" || name === "Stop" ? ["fill"] : ["regular"];
    assert.deepEqual(keys, expected, name);
  }
});

test("Phosphor optimization skips other packages and unexpected module shapes", () => {
  const file = new URL("Plus.es.js", definitions);
  const source = readFileSync(file, "utf8");
  assert.equal(trimPhosphorWeights(source, "/src/defs/Plus.es.js"), undefined);
  assert.equal(trimPhosphorWeights(source.replace('"regular"', '"future"'), file.pathname), undefined);
  assert.equal(trimPhosphorWeights("export default {}", file.pathname), undefined);
});
