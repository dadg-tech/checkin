import { existsSync, readdirSync, readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";

const assets = new URL("../dist/assets/", import.meta.url);
const budgets = [
  { label: "index entry", prefix: "main", bytes: 1_250 },
  { label: "App", prefix: "App", bytes: 136_000 },
  { label: "App CSS", prefix: "App", bytes: 39_999, rawCss: true },
  { label: "SessionGate", prefix: "SessionGate", bytes: 11_500 },
];

if (!existsSync(assets)) {
  console.error("dist/assets is missing. Run npm run build first.");
  process.exit(1);
}

const files = readdirSync(assets, { withFileTypes: true }).filter(file => file.isFile());
for (const { name } of files) {
  if (!name.endsWith(".css")) continue;
  const css = readFileSync(new URL(name, assets), "utf8");
  const directive = css.match(/@(?:apply|theme|utility|reference|tailwind|source|custom-variant|variant)\b/);
  if (directive) {
    console.error(`${name}: uncompiled Tailwind directive ${directive[0]}`);
    process.exitCode = 1;
  }
  const cycle = css.match(/(--[\w-]+):\s*var\(\1\)/);
  if (cycle) {
    console.error(`${name}: circular CSS token ${cycle[1]}`);
    process.exitCode = 1;
  }
}

for (const { label, prefix, bytes, rawCss } of budgets) {
  const pattern = new RegExp(`^${prefix}-[\\w-]+\\.${rawCss ? "css" : "js"}$`);
  const matches = files.filter(file => pattern.test(file.name));
  const [chunk] = matches;
  if (!chunk || matches.length !== 1) {
    console.error(`${label}: expected one hashed chunk in dist/assets, found ${matches.length}`);
    process.exitCode = 1;
    continue;
  }
  const source = readFileSync(new URL(chunk.name, assets));
  const actual = rawCss ? source.length : gzipSync(source).length;
  const summary = `${label}: ${actual} / ${bytes} bytes ${rawCss ? "raw" : "gzip"} (${chunk.name})`;
  if (actual > bytes) {
    console.error(`${summary}, over budget by ${actual - bytes} bytes`);
    process.exitCode = 1;
  } else {
    console.log(summary);
  }
}
