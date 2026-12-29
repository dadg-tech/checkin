import assert from "node:assert/strict";
import test from "node:test";
import { createPressFeedback, markPressing } from "./useLongPress.ts";

function element() {
  return { dataset: {} as Record<string, string | undefined> };
}

test("markPressing marks press feedback and removes it cleanly", () => {
  const target = element();
  markPressing(target, true);
  assert.equal(target.dataset.pressing, "");
  assert.ok("pressing" in target.dataset);
  markPressing(target, false);
  assert.equal(target.dataset.pressing, undefined);
  assert.ok(!("pressing" in target.dataset));
});

test("press feedback clears the exact pressed element across move, cancel, reuse and unmount", () => {
  const feedback = createPressFeedback();
  const first = element();
  const second = element();

  feedback.press(first);
  assert.ok("pressing" in first.dataset);
  assert.ok(!("pressing" in second.dataset));

  // Dragging at least 8px or cancelling clears the element that was actually pressed.
  feedback.clear();
  assert.ok(!("pressing" in first.dataset));
  assert.ok(!("pressing" in second.dataset));

  feedback.press(second);
  assert.ok("pressing" in second.dataset);
  assert.ok(!("pressing" in first.dataset));

  // Pressing another element with the same handler state never leaves the old one marked.
  feedback.press(first);
  assert.ok("pressing" in first.dataset);
  assert.ok(!("pressing" in second.dataset));

  // Unmount / cancel clears the current element and repeated clears stay safe.
  feedback.clear();
  feedback.clear();
  assert.ok(!("pressing" in first.dataset));
  assert.ok(!("pressing" in second.dataset));
});
