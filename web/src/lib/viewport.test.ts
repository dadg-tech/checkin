import assert from "node:assert/strict";
import test from "node:test";
import { computeViewportState } from "./viewport.ts";

test("computeViewportState tracks normal browser viewport without keyboard", () => {
  const state = computeViewportState({
    innerHeight: 844,
    visualHeight: 844,
    visualOffsetTop: 0,
    visualScale: 1,
    telegramViewportHeight: null,
    baselineHeight: 844,
  });

  assert.deepEqual(state, {
    heightPx: 844,
    offsetTopPx: 0,
    keyboardOpen: false,
  });
});

test("computeViewportState detects focused iOS visualViewport keyboard shrink and offsetTop", () => {
  const state = computeViewportState({
    innerHeight: 844,
    visualHeight: 502,
    visualOffsetTop: 18.4,
    visualScale: 1,
    telegramViewportHeight: null,
    baselineHeight: 844,
    inputFocused: true,
  });

  assert.deepEqual(state, {
    heightPx: 502,
    offsetTopPx: 18,
    keyboardOpen: true,
  });
});

test("computeViewportState ignores viewport shrink when no editable element is focused", () => {
  const state = computeViewportState({
    innerHeight: 844,
    visualHeight: 502,
    visualOffsetTop: 18.4,
    visualScale: 1,
    telegramViewportHeight: null,
    baselineHeight: 844,
    inputFocused: false,
  });

  assert.deepEqual(state, {
    heightPx: 502,
    offsetTopPx: 18,
    keyboardOpen: false,
  });
});

test("computeViewportState keeps compact Telegram half-sheet without a focused input keyboard-free", () => {
  const idle = computeViewportState({
    innerHeight: 844,
    visualHeight: 844,
    visualOffsetTop: 0,
    visualScale: 1,
    telegramViewportHeight: 500,
    telegramStableHeight: 500,
    baselineHeight: 844,
    inputFocused: false,
  });
  assert.deepEqual(idle, {
    heightPx: 500,
    offsetTopPx: 0,
    keyboardOpen: false,
  });

  const focusedWithoutDrop = computeViewportState({
    innerHeight: 844,
    visualHeight: 844,
    visualOffsetTop: 0,
    visualScale: 1,
    telegramViewportHeight: 500,
    telegramStableHeight: 500,
    baselineHeight: 844,
    inputFocused: true,
  });
  assert.deepEqual(focusedWithoutDrop, {
    heightPx: 500,
    offsetTopPx: 0,
    keyboardOpen: false,
  });
});

test("computeViewportState detects Telegram keyboard shrink against stable height only when focused", () => {
  const unfocused = computeViewportState({
    innerHeight: 844,
    visualHeight: 844,
    visualOffsetTop: 0,
    visualScale: 1,
    telegramViewportHeight: 320,
    telegramStableHeight: 500,
    baselineHeight: 844,
    inputFocused: false,
  });
  assert.equal(unfocused.heightPx, 320);
  assert.equal(unfocused.keyboardOpen, false);

  const focused = computeViewportState({
    innerHeight: 844,
    visualHeight: 844,
    visualOffsetTop: 0,
    visualScale: 1,
    telegramViewportHeight: 320,
    telegramStableHeight: 500,
    baselineHeight: 844,
    inputFocused: true,
  });
  assert.deepEqual(focused, {
    heightPx: 320,
    offsetTopPx: 0,
    keyboardOpen: true,
  });
});

test("computeViewportState shrinks to Telegram viewportHeight and reports keyboard only when focused", () => {
  const unfocused = computeViewportState({
    innerHeight: 844,
    visualHeight: 844,
    visualOffsetTop: 0,
    visualScale: 1,
    telegramViewportHeight: 490,
    baselineHeight: 844,
    inputFocused: false,
  });
  assert.deepEqual(unfocused, {
    heightPx: 490,
    offsetTopPx: 0,
    keyboardOpen: false,
  });

  const focused = computeViewportState({
    innerHeight: 844,
    visualHeight: 844,
    visualOffsetTop: 0,
    visualScale: 1,
    telegramViewportHeight: 490,
    baselineHeight: 844,
    inputFocused: true,
  });
  assert.deepEqual(focused, {
    heightPx: 490,
    offsetTopPx: 0,
    keyboardOpen: true,
  });
});

test("computeViewportState respects focused input threshold (>= 100px drop)", () => {
  const unfocused = computeViewportState({
    innerHeight: 667,
    visualHeight: 560,
    visualOffsetTop: 0,
    visualScale: 1,
    telegramViewportHeight: null,
    baselineHeight: 667,
    inputFocused: false,
  });
  assert.equal(unfocused.keyboardOpen, false);

  const focused = computeViewportState({
    innerHeight: 667,
    visualHeight: 560,
    visualOffsetTop: 0,
    visualScale: 1,
    telegramViewportHeight: null,
    baselineHeight: 667,
    inputFocused: true,
  });
  assert.equal(focused.keyboardOpen, true);
});

test("computeViewportState ignores pinch-zoom scale shrinkage and zeroes offsetTop", () => {
  const state = computeViewportState({
    innerHeight: 844,
    visualHeight: 410,
    visualOffsetTop: 120,
    visualScale: 2.0,
    telegramViewportHeight: null,
    baselineHeight: 844,
  });

  assert.deepEqual(state, {
    heightPx: 844,
    offsetTopPx: 0,
    keyboardOpen: false,
  });
});
