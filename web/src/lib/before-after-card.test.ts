import test from "node:test";
import assert from "node:assert/strict";
import { computeBeforeAfterLayout } from "./before-after-card.ts";

test("граница, обрезка и ручка совпадают для произвольной пропорции", () => {
  assert.deepEqual(computeBeforeAfterLayout(1200, 900, 35.5), {
    splitX: 426, beforeClipWidth: 426, afterStartX: 426, handleX: 426,
  });
});

test("сравнение поддерживает обе крайние позиции", () => {
  assert.equal(computeBeforeAfterLayout(320, 200, -1).handleX, 0);
  assert.equal(computeBeforeAfterLayout(320, 200, 125).beforeClipWidth, 320);
  assert.equal(computeBeforeAfterLayout(320, 200, Number.NaN).splitX, 160);
});
