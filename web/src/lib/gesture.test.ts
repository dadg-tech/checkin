import assert from "node:assert/strict";
import test from "node:test";
import { resistance, shouldCommit, trackMotion } from "./gesture.ts";

test("a flick commits only while moving and beyond tap slop", () => {
  const motion = trackMotion(100, 0);
  motion.move(140, 50);
  assert.equal(shouldCommit(40, motion.release(55), 96), true);
  assert.equal(shouldCommit(28, 2, 64), false);
  motion.move(140, 140);
  assert.equal(shouldCommit(40, motion.release(145), 96), false);
  assert.equal(shouldCommit(96, 0, 96), true);
});

test("reversing a swipe cancels even beyond the distance threshold", () => {
  const motion = trackMotion(0, 0);
  motion.move(120, 80);
  motion.move(100, 100);
  assert.equal(shouldCommit(100, motion.release(105), 64), false);
  assert.equal(shouldCommit(-100, 2, 64), false);
});

test("overscroll is symmetric and stays bounded", () => {
  assert.equal(resistance(0, 24), 0);
  assert.equal(resistance(-60, 24), -resistance(60, 24));
  assert.ok(resistance(600, 24) < 24);
});
