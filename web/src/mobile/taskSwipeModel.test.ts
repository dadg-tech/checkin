import assert from "node:assert/strict";
import test from "node:test";
import {
  TASK_EDGE_GUARD_PX,
  TASK_SWIPE_THRESHOLD_PX,
  TASK_UNDO_WINDOW_MS,
  cancelPendingTask,
  claimPendingTask,
  enqueuePendingTask,
  flushPendingTasks,
  isEdgeBlocked,
  pendingTaskPhase,
  resolveTaskSwipe,
  type PendingTaskMap,
} from "./taskSwipeModel.ts";

test("swipe constants match the task contract", () => {
  assert.equal(TASK_SWIPE_THRESHOLD_PX, 76);
  assert.equal(TASK_EDGE_GUARD_PX, 24);
  assert.equal(TASK_UNDO_WINDOW_MS, 5000);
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

test("enqueuePendingTask dedupes an existing task and keeps its idempotency key", () => {
  let keyCount = 0;
  const createKey = () => `key-${++keyCount}`;
  const first = enqueuePendingTask(new Map(), 7, "done", createKey);
  assert.equal(first.deduped, false);
  assert.equal(first.entry.idempotencyKey, "key-1");
  assert.equal(keyCount, 1);

  const second = enqueuePendingTask(first.pending, 7, "later", createKey);
  assert.equal(second.deduped, true);
  assert.equal(second.pending, first.pending);
  assert.deepEqual(second.entry, first.entry);
  assert.equal(keyCount, 1);
  assert.deepEqual(flushPendingTasks(second.pending), [first.entry]);
});

test("cancelPendingTask removes a pending task without touching others", () => {
  const first = enqueuePendingTask(new Map(), 1, "done", () => "key-1");
  const second = enqueuePendingTask(first.pending, 2, "later", () => "key-2");
  const cancelled = cancelPendingTask(second.pending, 1);
  assert.deepEqual(cancelled.entry, first.entry);
  assert.deepEqual(flushPendingTasks(cancelled.pending), [second.entry]);

  const missing = cancelPendingTask(cancelled.pending, 1);
  assert.equal(missing.entry, null);
  assert.equal(missing.pending, cancelled.pending);
});

test("claimPendingTask prevents a claimed task from being flushed again", () => {
  const first = enqueuePendingTask(new Map(), 1, "done", () => "key-1");
  const second = enqueuePendingTask(first.pending, 2, "later", () => "key-2");
  const claimed = claimPendingTask(second.pending, 1);
  assert.deepEqual(claimed.entry, first.entry);
  assert.deepEqual(flushPendingTasks(claimed.pending), [second.entry]);

  const again = claimPendingTask(claimed.pending, 1);
  assert.equal(again.entry, null);
  assert.equal(again.pending, claimed.pending);
  assert.deepEqual(flushPendingTasks(again.pending), [second.entry]);
});

test("flushPendingTasks returns every queued entry once", () => {
  const first = enqueuePendingTask(new Map(), 1, "done", () => "key-1");
  const second = enqueuePendingTask(first.pending, 2, "later", () => "key-2");
  const entries = flushPendingTasks(second.pending);
  assert.deepEqual(entries, [first.entry, second.entry]);
  assert.equal(pendingTaskPhase(undefined), "idle");
  assert.equal(pendingTaskPhase(first.entry), "folding");
  assert.equal(pendingTaskPhase(second.entry), "postponed");
});

test("empty pending map stays empty", () => {
  const pending: PendingTaskMap = new Map();
  assert.deepEqual(flushPendingTasks(pending), []);
});
