import assert from "node:assert/strict";
import test from "node:test";
import { canAdjustVirtualScroll } from "./virtual-scroll.ts";

const pane = { scrollTop: 0, scrollHeight: 40000, clientHeight: 800 };

test("delayed row measurements cannot undo a jump to the top or another section", () => {
  assert.equal(canAdjustVirtualScroll(pane, 39200), false);
  assert.equal(canAdjustVirtualScroll({ ...pane, scrollTop: 15000 }, 39200), false);
  assert.equal(canAdjustVirtualScroll({ ...pane, scrollTop: 39200 }, 15000), false);
});

test("row height corrections keep their anchor across rounding and clamping at the end", () => {
  assert.equal(canAdjustVirtualScroll({ ...pane, scrollTop: 800 }, 800.5), true);
  assert.equal(canAdjustVirtualScroll({ ...pane, scrollTop: 39200 }, 39309), true);
  assert.equal(canAdjustVirtualScroll({ ...pane, scrollTop: 39100 }, 39309), false);
});
