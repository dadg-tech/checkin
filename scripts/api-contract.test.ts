import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";

const read = (path: string | URL) => readFileSync(new URL(path, import.meta.url), "utf8");
const contract = read("../shared/api-contract.md");

test("HTTP contract names exported client types", () => {
  const types = read("../shared/types.ts");
  const exported = new Set(Array.from(types.matchAll(/^export (?:type|interface) (\w+)/gm), (m) => m[1]));
  const references = contract.match(/\b[A-Z]\w+(?:Body|Request|Response|Input|Details|Result|Report|Status|Payload|Overview)\b/g) ?? [];
  assert.deepEqual([...new Set(references)].filter((name) => !exported.has(name)), [],
    "Use the exported names from shared/types.ts in shared/api-contract.md");
});

test("HTTP contract matches registered methods and paths", () => {
  const car = "/api/v1/cars/{carId}";
  const documented = new Set<string>();
  for (const [, method, path] of contract.matchAll(/(?:^- |^### | and )`([A-Z]+) (\/[^?` ]+)/gm)) {
    if (path.startsWith("/assets/")) continue;
    documented.add(method + " " + (path.startsWith("/api/") ? path : car + path));
  }
  for (const [, method, action] of contract.matchAll(/^\| (GET|POST)( `\/\{id\}\/\w+`)? \|/gm)) {
    documented.add(method + " " + car + "/pilot" + (action ? "/{id}/{action}" : ""));
  }

  const dir = new URL("../server/internal/httpapi/", import.meta.url);
  const registered = new Set(["POST /api/v1/mcp"]);
  for (const name of readdirSync(dir)) {
    if (!name.endsWith(".go") || name.endsWith("_test.go")) continue;
    const source = read(new URL(name, dir));
    for (const [, call, path, routes] of source.matchAll(/^\s*(registerCar\(|register\(\w+, prefix\+)"([^"]*)",([\s\S]*?)\)\s*$/gm)) {
      const base = call === "registerCar(" ? car : "/api/v1";
      for (const [, method] of routes.matchAll(/(?:route\{|car(?:Read|Fuel|Record|Manage)\()"([A-Z]+)"/g)) {
        registered.add(method + " " + base + path);
      }
    }
  }
  assert.deepEqual(documented, registered, "Sync shared/api-contract.md with server/internal/httpapi routes");
});
