import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

test("BMW MCP catalog matches the generator", () => {
  const script = fileURLToPath(new URL("./bmw-mcp-catalog.ts", import.meta.url));
  const result = spawnSync(process.execPath, [script, "--check"], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr || result.stdout);
});

test("synthetic archive variants cannot enter the MCP projection", (t) => {
  const root = mkdtempSync(join(tmpdir(), "checkin-bmw-catalog-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const path of ["shared/bmw", "web/src/lib"]) {
    cpSync(new URL(`../${path}`, import.meta.url), join(root, path), { recursive: true });
  }
  mkdirSync(join(root, "scripts"));
  mkdirSync(join(root, "server/internal/garagemcp"), { recursive: true });
  const script = join(root, "scripts/bmw-mcp-catalog.ts");
  cpSync(new URL("./bmw-mcp-catalog.ts", import.meta.url), script);
  writeFileSync(join(root, "web/src/lib/bmw-archive.ts"), 'export default [["F20", "ArchiveOnly", "B48", "TEST"]];');
  const result = spawnSync(process.execPath, [script], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const catalog = readFileSync(join(root, "server/internal/garagemcp/bmw.tsv"), "utf8");
  assert.equal(catalog.includes("ArchiveOnly"), false);
  assert.equal(catalog, readFileSync(new URL("../server/internal/garagemcp/bmw.tsv", import.meta.url), "utf8"));
});
