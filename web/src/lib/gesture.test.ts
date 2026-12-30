import assert from "node:assert/strict";
import test from "node:test";
import { resistance, shouldCommit } from "./gesture.ts";

test("a flick commits only while moving and beyond tap slop", () => {
  assert.equal(shouldCommit(40, .8, 96), true);
  assert.equal(shouldCommit(28, 2, 64), false);
  assert.equal(shouldCommit(40, 0, 96), false);
  assert.equal(shouldCommit(96, 0, 96), true);
});

test("reversing a swipe cancels even beyond the distance threshold", () => {
  assert.equal(shouldCommit(100, -1, 64), false);
  assert.equal(shouldCommit(-100, 2, 64), false);
});

test("overscroll is symmetric and stays bounded", () => {
  assert.equal(resistance(0, 24), 0);
  assert.equal(resistance(-60, 24), -resistance(60, 24));
  assert.ok(resistance(600, 24) < 24);
});
