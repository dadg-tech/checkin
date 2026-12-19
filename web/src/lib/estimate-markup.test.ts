import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { checkEstimate, estimateFindings, mechanicQuestions } from "./estimate.ts";

const fixtures: { name: string; text: string; flags: string[] }[] =
  JSON.parse(readFileSync(new URL("../../../shared/estimate-markup.fixture.json", import.meta.url), "utf8"));

for (const fixture of fixtures) {
  test("Подсказки в смете · " + fixture.name, () => {
    const review = checkEstimate(fixture.text, [], [], "2026-12-17");
    const flags = review.rows.flatMap(row => row.markupFlags ?? []);
    assert.deepEqual(flags.map(flag => `${flag.line}:${flag.code}:${flag.severity}`), fixture.flags);
    for (const row of review.rows) {
      for (const flag of row.markupFlags ?? []) {
        assert.ok(estimateFindings(row).includes(flag.message));
        assert.ok(mechanicQuestions(review).includes(flag.question));
      }
    }
  });
}
