import assert from "node:assert/strict";
import test from "node:test";
import { canCompleteTask } from "./maintenance-permissions.ts";

const author = { id: 1, displayName: "Owner" };
const editor = { canAssignMaintenance: true, editor: true, userId: 2 };

test("editors complete tasks they created or were assigned", () => {
  assert.equal(canCompleteTask(editor, { createdBy: author, assignedUserId: 2 }), true);
  assert.equal(canCompleteTask(editor, { createdBy: { id: 2, displayName: "Editor" }, assignedUserId: null }), true);
  assert.equal(canCompleteTask(editor, { createdBy: author, assignedUserId: 3 }), false);
  assert.equal(canCompleteTask(editor, { createdBy: author, assignedUserId: null }), false);
});

test("owners complete any task while members without task access complete none", () => {
  const task = { createdBy: author, assignedUserId: 2 };
  assert.equal(canCompleteTask({ canAssignMaintenance: true, editor: false, userId: 1 }, task), true);
  assert.equal(canCompleteTask({ canAssignMaintenance: false, editor: false, userId: 2 }, task), false);
});
