import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "@babel/parser";
import traverse from "@babel/traverse";

const src = fileURLToPath(new URL("../src/", import.meta.url));
const outerLayers = new Set(["infrastructure", "presentation"]);
const domainExclusions = new Set([...outerLayers, "components", "mobile", "app", "features", "lib"]);
const domGlobals = new Set([
  "Document", "Element", "Event", "EventTarget", "HTMLElement", "HTMLButtonElement", "KeyboardEvent",
  "MouseEvent", "Navigator", "Node", "Window", "document", "fetch", "indexedDB", "localStorage", "navigator",
  "sessionStorage", "window",
]);

const violations: string[] = [];
let checked = 0;

function checkLayer(folder: string, layer: "domain" | "application") {
  const path = join(src, folder);
  const excluded = layer === "domain" ? domainExclusions : outerLayers;

  for (const file of readdirSync(path, { recursive: true, encoding: "utf8" }).sort()) {
    if (!/\.[cm]?[jt]sx?$/.test(file)) continue;
    const filename = join(path, file);
    const ast = parse(readFileSync(filename, "utf8"), {
      sourceType: "module",
      plugins: file.endsWith("x") ? ["typescript", "jsx"] : ["typescript"],
    });
    checked++;

    function report(line: number | undefined, message: string) {
      violations.push(`${relative(src, filename)}:${line ?? 1} ${layer} ${message}`);
    }

    function checkImport(specifier: string, line: number | undefined) {
      const target = specifier.startsWith(".") ? resolve(dirname(filename), specifier) : resolve(src, specifier.replace(/^@?\//, ""));
      const segments = relative(src, target).split(sep);
      if ((layer === "domain" && /^(react|react-dom)(\/|$)/.test(specifier)) ||
        (segments[0] !== ".." && segments.some(segment => excluded.has(segment)))) {
        report(line, `cannot import "${specifier}"`);
      }
    }

    traverse(ast, {
      ImportDeclaration({ node }) {
        checkImport(node.source.value, node.loc?.start.line);
      },
      ExportNamedDeclaration({ node }) {
        if (node.source) checkImport(node.source.value, node.loc?.start.line);
      },
      ExportAllDeclaration({ node }) {
        checkImport(node.source.value, node.loc?.start.line);
      },
      ImportExpression({ node }) {
        if (node.source.type === "StringLiteral") checkImport(node.source.value, node.loc?.start.line);
        if (node.source.type === "TemplateLiteral" && node.source.expressions.length === 0) {
          const specifier = node.source.quasis[0]?.value.cooked;
          if (specifier != null) checkImport(specifier, node.loc?.start.line);
        }
      },
      TSImportType({ node }) {
        checkImport(node.source.value, node.loc?.start.line);
      },
      TSExternalModuleReference({ node }) {
        checkImport(node.expression.value, node.loc?.start.line);
      },
      CallExpression({ node, scope }) {
        const [argument] = node.arguments;
        if (node.callee.type === "Identifier" && node.callee.name === "require" &&
          !scope.getBinding("require") && argument?.type === "StringLiteral") {
          checkImport(argument.value, node.loc?.start.line);
        }
      },
      Identifier(path) {
        const { node, scope } = path;
        if (domGlobals.has(node.name) && path.isReferencedIdentifier() && !scope.getBinding(node.name)) {
          report(node.loc?.start.line, `cannot reference DOM global "${node.name}"`);
        }
      },
      "MemberExpression|OptionalMemberExpression"({ node, scope }) {
        if (node.object.type !== "Identifier" || node.object.name !== "globalThis" ||
          scope.getBinding("globalThis")) return;
        const property = node.computed
          ? node.property.type === "StringLiteral" ? node.property.value : undefined
          : node.property.type === "Identifier" ? node.property.name : undefined;
        if (property && domGlobals.has(property)) report(node.loc?.start.line, `cannot reference DOM global "${property}"`);
      },
      "JSXElement|JSXFragment"({ node }) {
        if (layer === "domain") report(node.loc?.start.line, "cannot use JSX");
      },
    });
  }
}

checkLayer("domain", "domain");
checkLayer("apps/mcp-garage/domain", "domain");
checkLayer("apps/mcp-garage/application", "application");

if (violations.length) {
  console.error(violations.join("\n"));
  process.exitCode = 1;
} else {
  console.log(`Architecture boundaries passed (${checked} files).`);
}
