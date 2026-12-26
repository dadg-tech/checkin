import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { basename, extname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "@babel/parser";
import babel from "@babel/traverse";

const traverse = typeof babel === "function" ? babel : babel.default;

const root = fileURLToPath(new URL("../src/", import.meta.url));
const [mode, auditPath] = process.argv.slice(2);
if (!["--audit", "--check", "--write"].includes(mode) || (auditPath && mode !== "--audit")) {
  console.error("Usage: node web/scripts/i18n.mjs --audit [src-relative-path] | --check | --write");
  process.exit(2);
}
const pathFor = lang => join(root, "lib/locales", lang + ".json");
const read = lang => JSON.parse(readFileSync(pathFor(lang), "utf8"));
const en = read("en");
const ru = read("ru");
const slots = text => (text.match(/{{[A-Za-z_]\w*}}/g) ?? []).sort().join(" ");
for (const id of new Set([...Object.keys(en), ...Object.keys(ru)])) {
  if (![ru[id], en[id]].every(value => typeof value === "string" && value.length)) {
    throw new Error(`Missing translation for ${id}`);
  }
  if (slots(ru[id]) !== slots(en[id])) throw new Error(`Interpolation fields differ for ${id}`);
}

function keyFor(file, russian, english) {
  const prefix = basename(file, extname(file)) + ".";
  const words = english.match(/[a-z0-9]+/gi)?.slice(0, 8) ?? ["label"];
  const label = words.map((word, i) => i ? word[0].toUpperCase() + word.slice(1) : word.toLowerCase()).join("");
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

const files = readdirSync(root, { recursive: true }).filter(name =>
  /\.tsx?$/.test(name) && !/\.(?:test|d)\.tsx?$/.test(name)).sort().map(name => join(root, name));
function literal(node) {
  if (node.type === "StringLiteral") return node.value;
  if (node.type === "TemplateLiteral" && !node.expressions.length) return node.quasis[0].value.cooked;
}

// Extract equivalent expressions once. Leave language-specific grammar for manual review.
function parameterized(args, source) {
  if (args.length !== 2 || !args.every(arg => arg.type === "TemplateLiteral")) return;
  const [ru, en] = args;
  const code = node => source.slice(node.start, node.end);
  if (!ru.expressions.length || ru.expressions.length !== en.expressions.length ||
      ru.expressions.some((node, i) => code(node) !== code(en.expressions[i]) || /\bt\(/.test(code(node)))) return;
  const names = new Set();
  const fields = ru.expressions.map((node, i) => {
    const hint = node.name ?? node.property?.name ?? node.callee?.name;
    const base = /^[a-zA-Z]\w*$/.test(hint ?? "") ? hint : "value";
    let name = base;
    for (let n = 2; names.has(name); n++) name = base + n;
    names.add(name);
    return `${name}: ${code(node)}`;
  });
  const pattern = node => node.quasis.map((part, i) =>
    part.value.cooked + (i < fields.length ? "{{" + [...names][i] + "}}" : "")).join("");
  return [pattern(ru), pattern(en), "{ " + fields.join(", ") + " }"];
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
  const edits = [];
  traverse(ast, {
    CallExpression(call) {
      const { callee, arguments: args } = call.node;
      if (callee.type !== "Identifier") return;
      const binding = call.scope.getBinding(callee.name)?.path;
      if (!binding?.isImportSpecifier() || binding.node.imported.name !== "t" ||
          !binding.parent.source.value.endsWith("/i18n.ts")) return;
      const values = args.map(literal);
      if ((values.length === 1 || (args.length === 2 && args[1].type === "ObjectExpression")) && typeof values[0] === "string") {
        keyed++;
        if (!Object.hasOwn(en, values[0])) {
          console.error(`${path}: unknown key ${values[0]}`);
          invalid++;
        }
      } else if (values.length === 2 && values.every(value => typeof value === "string")) {
        pairs++;
        if (mode === "--write") {
          const id = keyFor(file, values[0], values[1]);
          edits.push([args[0].start, args[1].end, JSON.stringify(id)]);
        }
      } else {
        const parts = parameterized(args, source);
        if (!parts) {
          dynamic++;
          return;
        }
        pairs++;
        if (mode === "--write") {
          const id = keyFor(file, parts[0], parts[1]);
          edits.push([args[0].start, args[1].end, JSON.stringify(id) + ", " + parts[2]]);
        }
      }
      call.skip();
    },
    "StringLiteral|JSXText|TemplateElement"({ node }) {
      const value = node.type === "TemplateElement" ? node.value.cooked : node.value;
      if (/[а-яё]/i.test(value)) {
        count++;
        if (auditPath) console.log(`${path}:${node.loc.start.line}`, JSON.stringify(value).slice(0, 120));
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
  if (pairs) console.error("Extract inline messages with node web/scripts/i18n.mjs --write");
  process.exitCode = 1;
}
