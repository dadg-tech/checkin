import assert from "node:assert/strict";
import test from "node:test";
import { hasOpenDialog, masterDetailEnabled, shouldCloseDetailOnEscape } from "./master-detail.ts";

test("master detail activates only on wide desktop layouts", () => {
  assert.equal(masterDetailEnabled("desktop", true), true);
  assert.equal(masterDetailEnabled("mac", true), true);
  assert.equal(masterDetailEnabled("mobile", true), false);
  assert.equal(masterDetailEnabled("desktop", false), false);
  assert.equal(masterDetailEnabled("mac", false), false);
});

test("escape closes the detail only when nothing blocks it", () => {
  assert.equal(shouldCloseDetailOnEscape("Escape", false), true);
  assert.equal(shouldCloseDetailOnEscape("Escape", true), false);
  assert.equal(shouldCloseDetailOnEscape("Enter", false), false);
});

test("open dialogs block escape selection clearing", () => {
  const open = { querySelector: (selector: string) => selector.includes("dialog") ? {} : null } as unknown as Document;
  const closed = { querySelector: () => null } as unknown as Document;
  assert.equal(hasOpenDialog(open), true);
  assert.equal(hasOpenDialog(closed), false);
  assert.equal(hasOpenDialog(undefined), false);
});
