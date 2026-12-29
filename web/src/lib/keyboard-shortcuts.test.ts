import assert from "node:assert/strict";
import test from "node:test";
import { isEditableShortcutTarget, resolveWorkspaceShortcut, type ShortcutEvent } from "./keyboard-shortcuts.ts";

const base: ShortcutEvent = {
  key: "",
  metaKey: false,
  ctrlKey: false,
  altKey: false,
};

const desktop = { readOnly: false, mac: true, sectionCount: 5, overlayOpen: false };

test("letters and digits map to workspace actions", () => {
  assert.deepEqual(resolveWorkspaceShortcut({ ...base, key: "n" }, desktop), { kind: "new-record" });
  assert.deepEqual(resolveWorkspaceShortcut({ ...base, key: "N" }, desktop), { kind: "new-record" });
  assert.deepEqual(resolveWorkspaceShortcut({ ...base, key: "e" }, desktop), { kind: "new-expense" });
  assert.deepEqual(resolveWorkspaceShortcut({ ...base, key: "?" }, desktop), { kind: "help" });
  assert.deepEqual(resolveWorkspaceShortcut({ ...base, key: "1" }, desktop), { kind: "section", index: 0 });
  assert.deepEqual(resolveWorkspaceShortcut({ ...base, key: "5" }, desktop), { kind: "section", index: 4 });
  assert.equal(resolveWorkspaceShortcut({ ...base, key: "6" }, desktop), null);
});

test("search modifier follows the current platform", () => {
  assert.deepEqual(resolveWorkspaceShortcut({ ...base, key: "k", metaKey: true }, desktop), { kind: "search" });
  assert.equal(resolveWorkspaceShortcut({ ...base, key: "k", ctrlKey: true }, desktop), null);
  assert.deepEqual(resolveWorkspaceShortcut({ ...base, key: "k", ctrlKey: true }, { ...desktop, mac: false }), { kind: "search" });
  assert.equal(resolveWorkspaceShortcut({ ...base, key: "k", metaKey: true, shiftKey: true }, desktop), null);
});

test("shortcuts respect read-only, overlays, composing, and editable targets", () => {
  assert.equal(resolveWorkspaceShortcut({ ...base, key: "n" }, { ...desktop, readOnly: true }), null);
  assert.equal(resolveWorkspaceShortcut({ ...base, key: "1" }, { ...desktop, readOnly: true })?.kind, "section");
  assert.equal(resolveWorkspaceShortcut({ ...base, key: "?" }, { ...desktop, overlayOpen: true }), null);
  assert.equal(resolveWorkspaceShortcut({ ...base, key: "?", isComposing: true }, desktop), null);
  assert.equal(resolveWorkspaceShortcut({ ...base, key: "n", target: { tagName: "TEXTAREA" } }, desktop), null);
  assert.equal(resolveWorkspaceShortcut({ ...base, key: "n", target: { tagName: "INPUT" } }, desktop), null);
  assert.equal(resolveWorkspaceShortcut({ ...base, key: "e", target: { tagName: "SELECT" } }, desktop), null);
  assert.equal(resolveWorkspaceShortcut({ ...base, key: "1", target: { tagName: "DIV", isContentEditable: true } }, desktop), null);
  assert.equal(resolveWorkspaceShortcut({ ...base, key: "?", target: { tagName: "DIV", getAttribute: () => "true" } }, desktop), null);
  assert.equal(resolveWorkspaceShortcut({ ...base, key: "n", metaKey: true }, desktop), null);
  assert.equal(resolveWorkspaceShortcut({ ...base, key: "n", altKey: true }, desktop), null);
  assert.equal(resolveWorkspaceShortcut({ ...base, key: "n", ctrlKey: true }, desktop), null);
  assert.equal(isEditableShortcutTarget({ tagName: "BUTTON" }), false);
});
