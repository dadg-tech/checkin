import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";

test("English yearly recap in an isolated language context", () => {
  const fixture = fileURLToPath(new URL("./wrapped-english.fixture.ts", import.meta.url));
  const result = spawnSync(process.execPath, [fixture], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr + result.stdout);
});
