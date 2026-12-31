import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "@babel/parser";
import traverseImport from "@babel/traverse";

type Traverse = typeof import("@babel/traverse").default;
const traverseCandidate: unknown = traverseImport;
const traverse: Traverse = typeof traverseCandidate === "function"
  ? (traverseCandidate as Traverse)
  : (traverseCandidate as { default: Traverse }).default;

const src = fileURLToPath(new URL("../src/", import.meta.url));
const allowlistPath = fileURLToPath(new URL("./architecture-allowlist.json", import.meta.url));
const updateAllowlist = process.argv.includes("--update-allowlist");

const outerLayers = new Set(["infrastructure", "presentation"]);
const domainExclusions = new Set([...outerLayers, "components", "mobile", "app", "features", "lib"]);
const domGlobals = new Set([
  "Document", "Element", "Event", "EventTarget", "HTMLElement", "HTMLButtonElement", "KeyboardEvent",
  "MouseEvent", "Navigator", "Node", "Window", "document", "fetch", "indexedDB", "localStorage", "navigator",
  "sessionStorage", "window",
]);

interface Allowlist {
  wrongWayImports: string[];
}

function readAllowlist(): Allowlist {
  try {
    const parsed = JSON.parse(readFileSync(allowlistPath, "utf8")) as Partial<Allowlist>;
    return {
      wrongWayImports: Array.isArray(parsed.wrongWayImports) ? parsed.wrongWayImports : [],
    };
  } catch {
    return { wrongWayImports: [] };
  }
}

function normalizeRel(filePath: string): string {
  return relative(src, filePath).split(sep).join("/");
}

function collectSpecifiers(filename: string): Array<{ specifier: string; line: number; isTypeOnly: boolean }> {
  const ast = parse(readFileSync(filename, "utf8"), {
    sourceType: "module",
    plugins: filename.endsWith("x") ? ["typescript", "jsx"] : ["typescript"],
  });
  const found: Array<{ specifier: string; line: number; isTypeOnly: boolean }> = [];
  const push = (specifier: string, line: number | undefined, isTypeOnly = false) => {
    found.push({ specifier, line: line ?? 1, isTypeOnly });
  };

  traverse(ast, {
    ImportDeclaration({ node }) {
      push(node.source.value, node.loc?.start.line, node.importKind === "type");
    },
    ExportNamedDeclaration({ node }) {
      if (node.source) push(node.source.value, node.loc?.start.line, node.exportKind === "type");
    },
    ExportAllDeclaration({ node }) {
      push(node.source.value, node.loc?.start.line, node.exportKind === "type");
    },
    ImportExpression({ node }) {
      if (node.source.type === "StringLiteral") push(node.source.value, node.loc?.start.line);
      if (node.source.type === "TemplateLiteral" && node.source.expressions.length === 0) {
        const specifier = node.source.quasis[0]?.value.cooked;
        if (specifier != null) push(specifier, node.loc?.start.line);
      }
    },
    TSImportType({ node }) {
      push(node.source.value, node.loc?.start.line, true);
    },
    TSExternalModuleReference({ node }) {
      push(node.expression.value, node.loc?.start.line);
    },
    CallExpression({ node, scope }) {
      const [argument] = node.arguments;
      if (node.callee.type === "Identifier" && node.callee.name === "require" &&
        !scope.getBinding("require") && argument?.type === "StringLiteral") {
        push(argument.value, node.loc?.start.line);
        return;
      }
      if (
        node.callee.type === "MemberExpression" &&
        !node.callee.computed &&
        node.callee.object.type === "MetaProperty" &&
        node.callee.object.meta.name === "import" &&
        node.callee.object.property.name === "meta" &&
        node.callee.property.type === "Identifier" &&
        node.callee.property.name === "glob" &&
        argument
      ) {
        const patterns: string[] = [];
        if (argument.type === "StringLiteral") {
          patterns.push(argument.value);
        } else if (argument.type === "ArrayExpression") {
          for (const element of argument.elements) {
            if (element?.type === "StringLiteral") patterns.push(element.value);
          }
        }
        for (const rawPattern of patterns) {
          const pattern = rawPattern.startsWith("!") ? rawPattern.slice(1) : rawPattern;
          const staticPrefix = pattern.split(/[*?[{]/, 1)[0] ?? "";
          if (staticPrefix) push(staticPrefix, node.loc?.start.line);
        }
      }
    },
  });

  return found;
}

const violations: string[] = [];
let checked = 0;

function checkCleanLayer(folder: string, layer: "domain" | "application") {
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
      violations.push(`${normalizeRel(filename)}:${line ?? 1} ${layer} ${message}`);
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
      Identifier(nodePath) {
        const { node, scope } = nodePath;
        if (domGlobals.has(node.name) && nodePath.isReferencedIdentifier() && !scope.getBinding(node.name)) {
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

function wrongWayReason(fromRel: string, targetRel: string): string | null {
  const fromParts = fromRel.split("/");
  const targetParts = targetRel.split("/");
  const fromLayer = fromParts[0];
  const targetLayer = targetParts[0];

  if (fromLayer === "lib" || fromLayer === "ui") {
    if (targetLayer === "components" || targetLayer === "features" || targetLayer === "mobile" || targetLayer === "app") {
      return `${fromLayer} cannot import ${targetLayer}`;
    }
  } else if (fromLayer === "components") {
    if (targetLayer === "features" || targetLayer === "mobile" || targetLayer === "app") {
      return `components cannot import ${targetLayer}`;
    }
  } else if (fromLayer === "features") {
    if (targetLayer === "app" || targetLayer === "mobile") {
      return `features cannot import ${targetLayer}`;
    }
    if (targetLayer === "features" && fromParts[1] && targetParts[1] && fromParts[1] !== targetParts[1]) {
      return `feature "${fromParts[1]}" cannot import feature "${targetParts[1]}"`;
    }
  } else if (fromLayer === "mobile") {
    if (targetLayer === "app") {
      return `mobile cannot import app`;
    }
  }

  return null;
}

function checkFrontendLayers() {
  const allowlist = readAllowlist();
  const allowedSet = new Set(allowlist.wrongWayImports);
  const seenEdges = new Set<string>();
  const folders = ["lib", "ui", "components", "features", "mobile"] as const;

  for (const folder of folders) {
    const dir = join(src, folder);
    for (const file of readdirSync(dir, { recursive: true, encoding: "utf8" }).sort()) {
      if (!/\.[cm]?[jt]sx?$/.test(file) || /\.test\.[jt]sx?$/.test(file)) continue;
      const filename = join(dir, file);
      const fromRel = normalizeRel(filename);
      checked++;

      for (const { specifier, line } of collectSpecifiers(filename)) {
        if (!specifier.startsWith(".")) continue;
        const resolved = resolve(dirname(filename), specifier);
        const targetRel = normalizeRel(resolved);
        if (targetRel.startsWith("..")) continue;

        const reason = wrongWayReason(fromRel, targetRel);
        if (!reason) continue;

        const edge = `${fromRel} -> ${targetRel}`;
        seenEdges.add(edge);
        if (!allowedSet.has(edge)) {
          violations.push(`${fromRel}:${line} ${reason} ("${specifier}")`);
        }
      }
    }
  }

  if (updateAllowlist) {
    const next: Allowlist = {
      wrongWayImports: Array.from(seenEdges).sort(),
    };
    writeFileSync(allowlistPath, `${JSON.stringify(next, null, 2)}\n`, "utf8");
    console.log(`Updated architecture allowlist (${next.wrongWayImports.length} legacy edges across ${checked} files).`);
    return;
  }

  for (const allowed of allowlist.wrongWayImports) {
    if (!seenEdges.has(allowed)) {
      violations.push(`architecture-allowlist.json stale entry: "${allowed}" (remove it so the allowlist shrinks)`);
    }
  }
}

checkCleanLayer("domain", "domain");
checkCleanLayer("apps/mcp-garage/domain", "domain");
checkCleanLayer("apps/mcp-garage/application", "application");
checkFrontendLayers();

if (!updateAllowlist) {
  if (violations.length) {
    console.error(violations.join("\n"));
    process.exitCode = 1;
  } else {
    const allowlist = readAllowlist();
    console.log(
      `Architecture boundaries passed (${checked} files checked, ${allowlist.wrongWayImports.length} legacy allowlisted edges).`,
    );
  }
}
