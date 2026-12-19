import assert from "node:assert/strict";
import test from "node:test";
import { resolveAxis, sampleStudioDrive, studioDrive, type MapView } from "./garage-motion.ts";

test("map, X-ray and list redirect along one shared axis", () => {
  const views: MapView[] = ["diagram", "xray", "list"];
  for (const [index, from] of views.entries()) {
    for (const [other, to] of views.entries()) {
      assert.equal(resolveAxis(from, to), Math.sign(other - index));
    }
  }
  assert.equal(resolveAxis("custom", "xray"), 0);
});

test("the studio drive stops in 250–350ms with critical damping and no overshoot", () => {
  const { duration, anticipation, mass, stiffness, damping } = studioDrive;
  assert.ok(duration >= 250 && duration <= 350);
  assert.equal(damping / (2 * Math.sqrt(stiffness * mass)), 1);
  assert.deepEqual(sampleStudioDrive(anticipation), { remaining: 1, velocity: 0 });
  let previous = 1;
  for (let elapsed = 0; elapsed <= duration + 1; elapsed += 0.5) {
    const { remaining, velocity } = sampleStudioDrive(elapsed);
    assert.ok(remaining >= 0 && remaining <= previous);
    assert.ok(velocity <= 0);
    previous = remaining;
  }
  assert.deepEqual(sampleStudioDrive(duration), { remaining: 0, velocity: 0 });
});
