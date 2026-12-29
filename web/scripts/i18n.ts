import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { basename, extname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "@babel/parser";
import traverseImport from "@babel/traverse";

type Traverse = typeof import("@babel/traverse").default;
const traverseCandidate: unknown = traverseImport;
const traverse: Traverse = typeof traverseCandidate === "function"
  ? (traverseCandidate as Traverse)
  : (traverseCandidate as { default: Traverse }).default;

type Quasi = { value: { cooked?: string | null } };
type AstNode = {
  type: string;
  start?: number | null;
  end?: number | null;
  name?: string;
  value?: unknown;
  expressions?: readonly AstNode[];
  quasis?: readonly Quasi[];
  property?: AstNode;
  callee?: AstNode;
};

const root = fileURLToPath(new URL("../src/", import.meta.url));
const mode = process.argv[2];
const auditPath = process.argv[3];
if (mode === undefined || !["--audit", "--check", "--write"].includes(mode) || (auditPath && mode !== "--audit")) {
  console.error("Usage: node web/scripts/i18n.ts --audit [src-relative-path] | --check | --write");
  process.exit(2);
}
const pathFor = (lang: string): string => join(root, "lib/locales", lang + ".json");
const read = (lang: string): Record<string, string> => {
  const parsed: unknown = JSON.parse(readFileSync(pathFor(lang), "utf8"));
  return parsed as Record<string, string>;
};
const en = read("en");
const ru = read("ru");
const slots = (text: string): string => (text.match(/{{[A-Za-z_]\w*}}/g) ?? []).sort().join(" ");
for (const id of new Set([...Object.keys(en), ...Object.keys(ru)])) {
  const russian = ru[id];
  const english = en[id];
  if (typeof russian !== "string" || !russian.length || typeof english !== "string" || !english.length) {
    throw new Error(`Missing translation for ${id}`);
  }
  if (slots(russian) !== slots(english)) throw new Error(`Interpolation fields differ for ${id}`);
}

function keyFor(file: string, russian: string, english: string): string {
  const prefix = basename(file, extname(file)) + ".";
  const words = english.match(/[a-z0-9]+/gi)?.slice(0, 8) ?? ["label"];
  const label = words.map((word, i) => i ? word[0]!.toUpperCase() + word.slice(1) : word.toLowerCase()).join("");
  const base = prefix + label;
  let id = base;
  for (let i = 2; Object.hasOwn(en, id); ++i) {
    if (ru[id] === russian && en[id] === english) return id;
    id = base + i;
  }
  ru[id] = russian;
  en[id] = english;
  return id;
}

const files = readdirSync(root, { recursive: true }).filter((name): name is string =>
  typeof name === "string" && /\.tsx?$/.test(name) && !/\.(?:test|d)\.tsx?$/.test(name)).sort().map(name => join(root, name));
function literal(node: AstNode): string | null | undefined {
  if (node.type === "StringLiteral") return typeof node.value === "string" ? node.value : undefined;
  if (node.type === "TemplateLiteral" && !node.expressions?.length) return node.quasis?.[0]?.value.cooked;
}

function startOf(node: AstNode): number {
  if (node.start == null) throw new Error("Missing node start");
  return node.start;
}
function endOf(node: AstNode): number {
  if (node.end == null) throw new Error("Missing node end");
  return node.end;
}

// Extract equivalent expressions once. Leave language-specific grammar for manual review.
function parameterized(args: readonly AstNode[], source: string): [string, string, string] | undefined {
  if (args.length !== 2) return;
  const [ruArg, enArg] = args;
  if (!ruArg || !enArg || ruArg.type !== "TemplateLiteral" || enArg.type !== "TemplateLiteral") return;
  const ruExpressions = ruArg.expressions;
  const enExpressions = enArg.expressions;
  if (!ruExpressions || !enExpressions || !ruExpressions.length || ruExpressions.length !== enExpressions.length) return;
  const code = (node: AstNode): string => source.slice(startOf(node), endOf(node));
  const expressionsMatch = ruExpressions.every((node, i) => {
    const translated = enExpressions[i];
    return translated !== undefined && code(node) === code(translated) && !/\bt\(/.test(code(node));
  });
  if (!expressionsMatch) return;
  const names = new Set<string>();
  const fields = ruExpressions.map((node) => {
    const hint = node.name ?? node.property?.name ?? node.callee?.name;
    const base = /^[a-zA-Z]\w*$/.test(hint ?? "") ? hint! : "value";
    let name = base;
    for (let n = 2; names.has(name); n++) name = base + n;
    names.add(name);
    return `${name}: ${code(node)}`;
  });
  const ruQuasis = ruArg.quasis;
  const enQuasis = enArg.quasis;
  if (!ruQuasis || !enQuasis) return;
  const pattern = (quasis: readonly Quasi[]): string => quasis.map((part, i) =>
    part.value.cooked! + (i < fields.length ? "{{" + [...names][i]! + "}}" : "")).join("");
  return [pattern(ruQuasis), pattern(enQuasis), "{ " + fields.join(", ") + " }"];
}

let pairs = 0, dynamic = 0, keyed = 0, candidates = 0, invalid = 0;
for (const file of files) {
  const path = relative(root, file);
  if (auditPath && !path.startsWith(auditPath)) continue;
  const source = readFileSync(file, "utf8");
  const ast = parse(source, {
    sourceFilename: path, sourceType: "module",
    plugins: file.endsWith(".tsx") ? ["jsx", "typescript"] : ["typescript"],
  });
  let count = 0;
  const edits: [number, number, string][] = [];
  traverse(ast, {
    CallExpression(call) {
      const { callee, arguments: args } = call.node;
      if (callee.type !== "Identifier") return;
      const binding = call.scope.getBinding(callee.name)?.path;
      if (!binding?.isImportSpecifier() || binding.node.imported.type !== "Identifier" || binding.node.imported.name !== "t") return;
      const declaration = binding.parent;
      if (declaration.type !== "ImportDeclaration" || !declaration.source.value.endsWith("/i18n.ts")) return;
      const values = args.map(arg => literal(arg as AstNode));
      if ((values.length === 1 || (args.length === 2 && args[1]!.type === "ObjectExpression")) && typeof values[0] === "string") {
        keyed++;
        if (!Object.hasOwn(en, values[0])) {
          console.error(`${path}: unknown key ${values[0]}`);
          invalid++;
        }
      } else if (values.length === 2 && typeof values[0] === "string" && typeof values[1] === "string") {
        pairs++;
        if (mode === "--write") {
          const id = keyFor(file, values[0], values[1]);
          edits.push([startOf(args[0] as AstNode), endOf(args[1] as AstNode), JSON.stringify(id)]);
        }
      } else {
        const parts = parameterized(args as readonly AstNode[], source);
        if (!parts) {
          dynamic++;
          return;
        }
        pairs++;
        if (mode === "--write") {
          const id = keyFor(file, parts[0], parts[1]);
          edits.push([startOf(args[0] as AstNode), endOf(args[1] as AstNode), JSON.stringify(id) + ", " + parts[2]]);
        }
      }
      call.skip();
    },
    "StringLiteral|JSXText|TemplateElement"(nodePath) {
      const { node } = nodePath;
      const value = node.type === "TemplateElement" ? (node.value.cooked as string) : node.value;
      if (/[а-яё]/i.test(value)) {
        count++;
        if (auditPath) console.log(`${path}:${node.loc!.start.line}`, JSON.stringify(value).slice(0, 120));
      }
    },
  });
  candidates += count;
  if (mode === "--audit" && count) console.log(count, path);
  if (edits.length) {
    let text = source;
    for (const [start, end, replacement] of edits.reverse()) text = text.slice(0, start) + replacement + text.slice(end);
    writeFileSync(file, text);
  }
}
if (mode === "--write") {
  for (const [lang, values] of Object.entries({ en, ru })) {
    const sorted = Object.fromEntries(Object.keys(values).sort().map(id => [id, values[id]]));
    writeFileSync(pathFor(lang), JSON.stringify(sorted, null, 2) + "\n");
  }
}
console.log({ keyed, pairs, dynamic, candidates, keys: Object.keys(en).length });
if (invalid || (mode === "--check" && pairs)) {
  if (pairs) console.error("Extract inline messages with node web/scripts/i18n.ts --write");
  process.exitCode = 1;
}
