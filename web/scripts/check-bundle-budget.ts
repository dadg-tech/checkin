import { existsSync, readdirSync, readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";

const assets = new URL("../dist/assets/", import.meta.url);
const budgets = [
  { label: "index entry", prefix: "main", bytes: 1_250 },
  { label: "App", prefix: "App", bytes: 136_000 },
  { label: "SessionGate", prefix: "SessionGate", bytes: 11_500 },
];

if (!existsSync(assets)) {
  console.error("dist/assets is missing. Run npm run build first.");
  process.exit(1);
}

const files = readdirSync(assets, { withFileTypes: true }).filter(file => file.isFile());
for (const { label, prefix, bytes } of budgets) {
  const pattern = new RegExp(`^${prefix}-[\\w-]+\\.js$`);
  const matches = files.filter(file => pattern.test(file.name));
  const [chunk] = matches;
  if (!chunk || matches.length !== 1) {
    console.error(`${label}: expected one hashed chunk in dist/assets, found ${matches.length}`);
    process.exitCode = 1;
    continue;
  }
  const actual = gzipSync(readFileSync(new URL(chunk.name, assets))).length;
  const summary = `${label}: ${actual} / ${bytes} bytes gzip (${chunk.name})`;
  if (actual > bytes) {
    console.error(`${summary}, over budget by ${actual - bytes} bytes`);
    process.exitCode = 1;
  } else {
    console.log(summary);
  }
}
