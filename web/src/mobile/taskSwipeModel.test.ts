import assert from "node:assert/strict";
import test from "node:test";
import {
  TASK_EDGE_GUARD_PX,
  TASK_SWIPE_THRESHOLD_PX,
  buildMaintenanceRestoreBody,
  isEdgeBlocked,
  resolveTaskSwipe,
} from "./taskSwipeModel.ts";

test("swipe constants match the task contract", () => {
  assert.equal(TASK_SWIPE_THRESHOLD_PX, 76);
  assert.equal(TASK_EDGE_GUARD_PX, 24);
});

test("edge guard blocks touches within 24px of either screen edge", () => {
  const width = 390;
  assert.equal(isEdgeBlocked(0, width), true);
  assert.equal(isEdgeBlocked(23, width), true);
  assert.equal(isEdgeBlocked(24, width), false);
  assert.equal(isEdgeBlocked(195, width), false);
  assert.equal(isEdgeBlocked(366, width), false);
  assert.equal(isEdgeBlocked(367, width), true);
  assert.equal(isEdgeBlocked(390, width), true);
});

test("right swipe past threshold resolves to done", () => {
  assert.equal(resolveTaskSwipe(80, 0), "done");
  assert.equal(resolveTaskSwipe(76, 0), "done");
});

test("left swipe past threshold resolves to later", () => {
  assert.equal(resolveTaskSwipe(-80, 0), "later");
  assert.equal(resolveTaskSwipe(-76, 0), "later");
});

test("flick velocity commits below the distance threshold", () => {
  assert.equal(resolveTaskSwipe(40, 0.8), "done");
  assert.equal(resolveTaskSwipe(-40, -0.8), "later");
});

test("below-threshold slow drags cancel", () => {
  assert.equal(resolveTaskSwipe(0, 0), null);
  assert.equal(resolveTaskSwipe(50, 0), null);
  assert.equal(resolveTaskSwipe(-50, 0), null);
  assert.equal(resolveTaskSwipe(20, 2), null);
});

test("velocity against the swipe direction cancels the commit", () => {
  assert.equal(resolveTaskSwipe(80, -0.6), null);
  assert.equal(resolveTaskSwipe(-80, 0.6), null);
});

test("custom threshold is honored", () => {
  assert.equal(resolveTaskSwipe(60, 0, 50), "done");
  assert.equal(resolveTaskSwipe(-60, 0, 50), "later");
  assert.equal(resolveTaskSwipe(60, 0, 76), null);
});

test("restore body carries the previous due date and odometer", () => {
  assert.deepEqual(
    buildMaintenanceRestoreBody({ dueDate: "2026-06-01", dueOdometerKm: 100000 }),
    { dueDate: "2026-06-01", dueOdometerKm: 100000 },
  );
});

test("restore body preserves empty deadlines as null", () => {
  const body = buildMaintenanceRestoreBody({ dueDate: null, dueOdometerKm: null });
  assert.deepEqual(body, { dueDate: null, dueOdometerKm: null });
  assert.deepEqual(Object.keys(body).sort(), ["dueDate", "dueOdometerKm"]);
});
