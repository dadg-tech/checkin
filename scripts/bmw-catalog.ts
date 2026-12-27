// Regenerate the archive portion of the local BMW type index. No network access during builds.
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";

interface BimmerArchiveRow {
  brand: string;
  chassis: string;
  model: string;
  engine: string;
  code: string;
}

const revision = "58b012a2a5531f9572b86bcc4b4f86b197da3323";
const url = `https://raw.githubusercontent.com/alisacorporation/bimmerarchive-open-data/${revision}/api/v1/production-codes.json`;
async function downloadArchive() {
  const response = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  if (!response.ok) throw new Error(`BimmerArchive download failed: HTTP ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
}

const raw = process.argv[2] ? await readFile(process.argv[2]) : await downloadArchive();
if (createHash("sha256").update(raw).digest("hex") !== "24db723cb97aca46396a2934e1734c24bad1594c6c3f6f1e180aa1b802f2e893") {
  throw new Error("Unexpected BimmerArchive data. Check source revision before importing.");
}

const groups = new Map<string, string[]>();
const parsed = JSON.parse(raw.toString("utf8")) as { results: BimmerArchiveRow[] };
for (const row of parsed.results) {
  if (row.brand !== "BMW" || !/^[EFGI]\d\d\b/.test(row.chassis)) continue;
  // Skip truncated labels in the archive.
  if (/^72$|tourin$|xdriv$|IXLFACELIFT$/i.test(row.model)) continue;
  const model = row.model.replace(/^x(\d)/, "X$1").replace(/xdrive/i, "xDrive").replace(/sdrive/i, "sDrive");
  const engine = row.engine.match(/^[BMNS]\d{2}/)?.[0] ?? row.engine;
  const key = JSON.stringify([row.chassis.slice(0, 3), model, engine]);
  if (!groups.has(key)) groups.set(key, []);
  groups.get(key)!.push(row.code);
}

const lines = Array.from(groups, ([key, codes]) => {
  const fields = JSON.parse(key) as [string, string, string];
  return "  " + JSON.stringify([...fields, codes.sort().join(" ")]);
}).sort();
const header = `// BMW type keys from bimmerarchive.org via BimmerArchive Open Data.
// Generated with node scripts/bmw-catalog.ts. See README for sources and limitations.
const archive: [chassis: string, model: string, engine: string, codes: string][] = [`;
await writeFile(new URL("../web/src/lib/bmw-archive.ts", import.meta.url),
  [header, lines.join(",\n"), "];", "", "export default archive;", ""].join("\n"));
