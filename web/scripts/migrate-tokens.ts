// Run from web/. Default to a unified diff, --write to migrate, --check for CI.
import { spawnSync } from "node:child_process";
import { globSync, readFileSync, writeFileSync } from "node:fs";

const mode = process.argv[2] ?? "--diff";
if (!["--diff", "--write", "--check"].includes(mode)) throw new Error("Expected --diff, --write or --check");

// Only merge aliases with identical meanings across themes. Category, chart
// and money colors keep their own names for use in data visualizations.
const groups = {
  bg: "canvas-bg canvas desktop-bg outer outer-backdrop fade-edge",
  "surface-1": "card-bg desktop-card cell surface sidebar-bg chrome seg-active instrument-face",
  "surface-2": "bg-grouped fill track seg-track shimmer-a",
  "surface-3": "fill-2 cell-hover row-hover press shimmer-b",
  "surface-sheet": "sheet-bg sheet-surface panel-solid surface-elevated panel-bg",
  "ink-1": "ink label tint instrument accent-deep",
  "ink-2": "label-2 ink-secondary teal",
  "ink-3": "label-3 ink-muted violet",
  accent: "action accent-2 glass-tint-bg bubble-user",
  "on-accent": "accent-ink bubble-user-ink",
  "action-hover": "tint-hover",
  "accent-soft": "tint-soft",
  line: "card-border cell-brd chrome-border surface-border",
  "line-strong": "sep",
  danger: "red",
  "danger-soft": "red-soft",
  success: "green",
  "success-soft": "green-soft",
  warning: "orange amber",
  "glass-fill": "glass glass-strong tab-bg",
  "glass-bg": "glass-panel glass-lens",
  "glass-specular": "card-specular glass-tint-specular",
  "elev-1": "card-shadow instrument-edge surface-shadow",
  "elev-2": "shadow-floating shadow-pop glass-shadow glass-tint-shadow",
  "elev-3": "shadow-sheet",
  "n-900": "card-dark",
  "focus-ring": "focus",
};
const aliases = new Map<string, string>();
for (const [target, names] of Object.entries(groups)) {
  for (const name of names.split(" ")) aliases.set("--" + name, "--" + target);
}
const sizes: Record<string, string> = { 11: "fs-11", 12: "text-caption", 13: "fs-13", 14: "text-label", 15: "fs-15",
  16: "text-body", 17: "fs-17", 20: "fs-20", 24: "fs-24", 28: "text-heading", 32: "fs-32", 40: "fs-40" };
const radii: Record<string, string> = { 8: "radius-xs", 12: "radius-sm", 16: "radius-md", 20: "radius-lg", 24: "card-radius", 28: "radius-xl", 30: "radius-sheet", 999: "radius-pill" };
const weights: Record<string, string> = { 400: "fw-regular", 500: "fw-medium", 550: "weight-medium", 600: "fw-semibold", 620: "weight-semibold", 700: "weight-bold" };
function scale(tokens: Record<string, string>, value: number): string {
  const nearest = Object.keys(tokens).reduce((a, b) => Math.abs(value - Number(a)) <= Math.abs(value - Number(b)) ? a : b);
  return "var(--" + tokens[nearest]! + ")";
}

function migrate(path: string, source: string): string {
  if (path === "src/styles/tokens.css") {
    return source.replace(/^  (--[\w-]+): [^;]+;\n/gm, (line: string, name: string) => aliases.has(name) ? "" : line);
  }
  const css = source.replace(/var\((--[\w-]+)\b/g, (match: string, name: string) => aliases.has(name) ? "var(" + aliases.get(name)! : match);
  if (!path.endsWith(".css") || path.startsWith("src/mobile/")) return css;
  return css
    .replace(/var\((--(?:glass-bg|glass-border|glass-specular|elev-2)), var\(--[\w-]+(?:, var\(--[\w-]+\))?\)\)/g, "var($1)")
    .replace(/var\((--[\w-]+), var\(\1\)\)/g, "var($1)")
    .replace(/\bfont-size: ([\d.]+)(px|rem)(?=\s*[;}])/g, (_match: string, n: string, unit: string) =>
      "font-size: " + scale(sizes, Number(n) * (unit === "rem" ? 16 : 1)))
    .replace(/\bfont-weight: (\d+)(?=\s*[;}])/g, (_match: string, n: string) => "font-weight: " + scale(weights, Number(n)))
    .replace(/\bborder-radius: (\d+)px(?=\s*[;}])/g, (match: string, n: string) =>
      Number(n) < 5 ? match : "border-radius: " + scale(radii, Number(n)))
    .replace(/(?<!drop-shadow\()0 (\d+)px (\d+)px (?:-?\d+px )?color-mix\(in srgb, var\(--n-1000\) \d+%, transparent\)/g,
      (match: string, offset: string, blur: string) => Number(offset) === 0 ? match : Number(blur) <= 6 ? "var(--elev-1)" : "var(--elev-2)");
}

const files = globSync("src/**/*.{css,ts,tsx}", {
  exclude: [
    "src/**/PassportPrint.css",
    "src/lib/*-card.ts",
    "src/lib/draw-wrapped.ts",
    "src/apps/mcp-garage/**",
  ],
});
for (const path of files.sort()) {
  const before = readFileSync(path, "utf8");
  if (mode === "--check") {
    for (const match of before.matchAll(/(?<![\w-])--[\w-]+/g)) {
      if (!aliases.has(match[0])) continue;
      console.error(path + ":" + before.slice(0, match.index!).split("\n").length + " obsolete token " + match[0]);
      process.exitCode = 1;
    }
    continue;
  }
  const after = migrate(path, before);
  if (before === after) continue;
  if (mode === "--write") writeFileSync(path, after);
  else {
    const diff = spawnSync("diff", ["-u", path, "-"], { input: after, encoding: "utf8" });
    if (diff.status !== 1) throw diff.error ?? new Error(diff.stderr);
    process.stdout.write(diff.stdout);
  }
}
