import { parseSync, type Plugin } from "vite";

const definitions = /\/@phosphor-icons\/react\/dist\/defs\/([\w]+)\.es\.js$/;
const known = new Set(["bold", "duotone", "fill", "light", "regular", "thin"]);

// Only trim the six-weight Map emitted by Phosphor 2.1. Leave other formats untouched.
export function trimPhosphorWeights(code: string, id: string) {
  const name = definitions.exec(id)?.[1];
  if (!name) return;
  const ast = parseSync(id, code);
  if (ast.errors.length) return;
  const declarations = ast.program.body.filter(statement => statement.type === "VariableDeclaration");
  if (declarations.length !== 1) return;
  const map = declarations[0]?.declarations[0]?.init;
  if (map?.type !== "NewExpression" || map.callee.type !== "Identifier" || map.callee.name !== "Map") return;
  const entries = map.arguments[0];
  if (entries?.type !== "ArrayExpression" || entries.elements.length !== known.size) return;

  const keep = name === "Play" || name === "Stop" ? ["fill"]
    : name === "CaretRight" ? ["regular", "bold"]
    : name === "Wrench" || name === "SquaresFour" ? ["regular", "fill"] : ["regular"];
  const remaining = new Set(known);
  const selected: string[] = [];
  for (const pair of entries.elements) {
    if (pair?.type !== "ArrayExpression" || pair.elements.length !== 2) return;
    const key = pair.elements[0];
    if (key?.type !== "Literal" || typeof key.value !== "string" || !remaining.delete(key.value)) return;
    if (keep.includes(key.value)) selected.push(code.slice(pair.start, pair.end));
  }
  return code.slice(0, entries.start) + "[" + selected.join(",") + "]" + code.slice(entries.end);
}

export function phosphorWeights(): Plugin {
  return {
    name: "checkin-phosphor-weights",
    apply: "build",
    enforce: "pre",
    transform: {
      filter: { id: definitions },
      handler(code, id) {
        const trimmed = trimPhosphorWeights(code, id);
        if (trimmed) return { code: trimmed, map: null };
      },
    },
  };
}
