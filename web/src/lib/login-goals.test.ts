import test from "node:test";
import assert from "node:assert/strict";
import { allowLoginGoal, loginGoal, loginGoals } from "./login-goals.ts";
import { parseGarageDeepLink } from "./garage-link.ts";

test("the sign-in chooser only offers implemented garage destinations", () => {
  assert.equal(allowLoginGoal(new URLSearchParams()), true);
  for (const goal of loginGoals) {
    const query = new URLSearchParams({ action: goal });
    assert.equal(allowLoginGoal(query), true);
    assert.equal(loginGoal(query), goal);
    assert.deepEqual(parseGarageDeepLink(query.toString()), { tab: null, action: goal, carId: undefined });
  }
});

test("the sign-in chooser cannot overwrite another launch intent", () => {
  for (const query of ["tab=maintenance", "transfer=1", "admin=users", "action=tour", "notification=abc", "car=3&action=estimate", "reauth=1", "mcp=1"]) {
    assert.equal(allowLoginGoal(new URLSearchParams(query)), false);
  }
});
