import assert from "node:assert/strict";
import test from "node:test";
import { stepCoast } from "../components/bmw/stage.ts";

test("coast integrates yaw and pitch with exponential damping", () => {
  const yaw = { value: 0, velocity: 10 };
  const pitch = { value: 0.5, velocity: 0 };
  const moving = stepCoast(yaw, pitch, 0.016);
  assert.equal(moving, true);
  assert.ok(yaw.value > 0);
  assert.ok(Math.abs(yaw.velocity - 10 * Math.exp(-4.4 * 0.016)) < 1e-9);
  assert.equal(pitch.value, 0.5);
});

test("coast clamps pitch to its limits and zeroes pitch velocity", () => {
  const topYaw = { value: 0, velocity: 0 };
  const topPitch = { value: 1.5, velocity: 6 };
  stepCoast(topYaw, topPitch, 0.016);
  assert.equal(topPitch.value, 1.52);
  assert.equal(topPitch.velocity, 0);

  const bottomYaw = { value: 0, velocity: 0 };
  const bottomPitch = { value: 0.05, velocity: -6 };
  stepCoast(bottomYaw, bottomPitch, 0.016);
  assert.equal(bottomPitch.value, 0.04);
  assert.equal(bottomPitch.velocity, 0);
});

test("coast stops once both velocities drop below the epsilon", () => {
  const yaw = { value: 0, velocity: 8 };
  const pitch = { value: 0.4, velocity: 3 };
  let moving = true;
  for (let i = 0; i < 400 && moving; i += 1) moving = stepCoast(yaw, pitch, 0.016);
  assert.equal(moving, false);
  assert.ok(Math.abs(yaw.velocity) <= 0.02);
  assert.ok(Math.abs(pitch.velocity) <= 0.02);
  const lastYaw = yaw.value;
  assert.equal(stepCoast(yaw, pitch, 0.016), false);
  assert.ok(yaw.value > lastYaw);
});
