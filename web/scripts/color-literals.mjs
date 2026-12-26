import { globSync, readFileSync } from "node:fs";

const exceptions = [
  "src/styles/tokens.css",
  "src/**/PassportPrint.css",
  "src/lib/*-card.ts",
  "src/lib/draw-wrapped.ts",
  "src/components/bmw/{exterior,mechanics,stage}.ts",
];
const literal = /#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})\b|\b(?:rgb|hsl)a?\(/gi;

for (const path of globSync("src/**/*.{css,ts,tsx}", { exclude: exceptions }).sort()) {
  const source = readFileSync(path, "utf8");
  const matches = [...source.matchAll(literal)];
  if (matches.length) {
    const line = source.slice(0, matches[0].index).split("\n").length;
    console.warn(`${path}:${line} - ${matches.length} color literals outside the theme`);
  }
}
