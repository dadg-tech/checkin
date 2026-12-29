import { globSync, readFileSync } from "node:fs";

const exceptions = [
  "src/styles/tokens.css",
  "src/apps/mcp-garage/presentation/styles.css",
  "src/**/PassportPrint.css",
  "src/lib/*-card.ts",
  "src/lib/draw-wrapped.ts",
  "src/components/bmw/{exterior,mechanics}.ts",
];
const literal = /#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})\b|\b(?:rgb|hsl)a?\(/gi;

const cssLiteral = new RegExp(literal.source + String.raw`|(?<![-\w])(?:white|black)(?![-\w])`, "gi");

for (const path of globSync("src/**/*.{css,ts,tsx}", { exclude: exceptions }).sort()) {
  const source = readFileSync(path, "utf8");
  const matches = [...source.matchAll(path.endsWith(".css") ? cssLiteral : literal)];
  if (matches.length) {
    const first = matches[0]!;
    const line = source.slice(0, first.index!).split("\n").length;
    process.exitCode = 1;
    console.error(`${path}:${line} - ${matches.length} color literals outside the theme`);
  }
}
