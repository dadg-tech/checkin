import assert from "node:assert/strict";
import test from "node:test";
import { formatFileSizeRu } from "./file-size.ts";

test("formatFileSizeRu formats cleanly", () => {
  assert.equal(formatFileSizeRu(512), "512 Б");
  assert.equal(formatFileSizeRu(248 * 1024), "248 КБ");
  assert.equal(formatFileSizeRu(1536 * 1024), "1,5 МБ");
});
