import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const contextFiles = [
  "AGENTS.md",
  "README.md",
  "shared/api-contract.md",
  "shared/types.ts",
  "deploy/selfhost/README.md",
];

console.log("context-bytes");
let contextTotal = 0;
for (const rel of contextFiles) {
  const full = join(repo, rel);
  if (!existsSync(full)) continue;
  const bytes = statSync(full).size;
  contextTotal += bytes;
  console.log(`${bytes}\t${rel}`);
}
console.log(`${contextTotal}\tTOTAL`);

const webRoot = join(repo, "web");
const srcRoot = join(webRoot, "src");

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) walk(path, out);
    else out.push(path);
  }
  return out;
}

const sourceFiles = walk(srcRoot).filter((path) => /\.(ts|tsx|css)$/.test(path));
const byRel = new Map(sourceFiles.map((path) => [relative(webRoot, path), path]));

function resolveImport(fromRel: string, spec: string): string | null {
  if (!spec.startsWith(".")) return null;
  const base = resolve(webRoot, dirname(fromRel), spec.split("?")[0]);
  const relBase = relative(webRoot, base);
  const candidates = [
    relBase,
    `${relBase}.ts`,
    `${relBase}.tsx`,
    `${relBase}.css`,
    `${relBase}/index.ts`,
    `${relBase}/index.tsx`,
  ];
  return candidates.find((candidate) => byRel.has(candidate)) ?? null;
}

const importRe = /(?:from\s+|import\s*\(\s*|import\s+)["'](\.[^"']+)["']/g;

function importsOf(rel: string): string[] {
  const path = byRel.get(rel);
  if (!path) return [];
  const text = readFileSync(path, "utf8");
  const found: string[] = [];
  for (const match of text.matchAll(importRe)) {
    const resolved = resolveImport(rel, match[1]);
    if (resolved) found.push(resolved);
  }
  return found;
}

const tests = /\.(?:test\.tsx?|fixture\.ts)$/;
const seen = new Set<string>();
const queue = ["src/main.tsx", "src/apps/parts/main.tsx", "src/apps/mcp-garage/main.ts", "src/vite-env.d.ts"];
while (queue.length > 0) {
  const rel = queue.pop();
  if (!rel || seen.has(rel) || !byRel.has(rel)) continue;
  seen.add(rel);
  for (const next of importsOf(rel)) queue.push(next);
}

const unreachable = [...byRel.keys()].filter((rel) => !tests.test(rel) && !seen.has(rel)).sort();
console.log("web-unreachable");
if (unreachable.length === 0) console.log("(none)");
for (const rel of unreachable) console.log(rel);

const exportRe = /export\s+(?:async\s+)?(?:function|const|class|type|interface|enum)\s+([A-Za-z0-9_]+)/g;
console.log("web-exports-named-once");
let orphanExports = 0;
// Count whole identifiers in the application. Tests can hide otherwise unused exports.
const counts = new Map<string, number>();
const exportsByFile: [string, string][] = [];
for (const rel of [...seen].sort()) {
  if (!/\.tsx?$/.test(rel) || rel.endsWith(".d.ts")) continue;
  const path = byRel.get(rel);
  if (!path) continue;
  const source = readFileSync(path, "utf8");
  for (const name of source.match(/[A-Za-z_$][\w$]*/g) ?? []) {
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  for (const [, name] of source.matchAll(exportRe)) exportsByFile.push([rel, name]);
}
for (const [rel, name] of exportsByFile) {
  if (counts.get(name) !== 1) continue;
  orphanExports++;
  console.log(`${rel}\t${name}`);
}
if (orphanExports === 0) console.log("(none)");
