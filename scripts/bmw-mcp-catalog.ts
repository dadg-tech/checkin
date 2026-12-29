// Regenerate the MCP search projection from shared BMW guide variants.
import { readFile, writeFile } from "node:fs/promises";
import classic from "../shared/bmw/classic.json" with { type: "json" };
import modern from "../shared/bmw/modern.json" with { type: "json" };
import supplement from "../shared/bmw/supplement.json" with { type: "json" };
import longWheelbase from "../shared/bmw/long-wheelbase.json" with { type: "json" };

const output = new URL("../server/internal/garagemcp/bmw.tsv", import.meta.url);
const columns = ["chassis", "model", "engine", "drive", "market", "gearbox"] as const;

function catalog() {
  if (classic.length !== 0) throw new Error("shared/bmw/classic.json must be empty");
  const rows = new Set<string>();
  for (const variant of [...modern, ...supplement, ...longWheelbase]) {
    const cells = columns.map((column) => variant[column]);
    if (cells.some((cell) => /[\t\r\n]/.test(cell))) {
      throw new Error(`BMW catalog cell contains a delimiter: ${variant.chassis} ${variant.model}`);
    }
    rows.add(cells.join("\t"));
  }
  return [...rows].sort().join("\n") + "\n";
}

const content = catalog();
if (process.argv.includes("--check")) {
  const current = await readFile(output, "utf8").catch(() => "");
  if (current !== content) {
    console.error("server/internal/garagemcp/bmw.tsv is out of date. Run node scripts/bmw-mcp-catalog.ts");
    process.exitCode = 1;
  }
} else {
  await writeFile(output, content);
}
