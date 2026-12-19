import { strict as assert } from "node:assert";
import { test } from "node:test";
import { readLanguage, t } from "./i18n.ts";

test("Russian remains the default if preferences are missing, invalid or blocked", () => {
  for (const value of [null, "ru", "invalid"]) assert.equal(readLanguage(() => value), "ru");
  assert.equal(readLanguage(() => { throw new Error("blocked"); }), "ru");
  assert.equal(t("Гараж", "Garage"), "Гараж");
});

test("English is opt-in", () => {
  assert.equal(readLanguage(() => "en"), "en");
});
