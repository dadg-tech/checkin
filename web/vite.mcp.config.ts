import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { compile } from "tailwindcss";
import { defineConfig } from "vite";

const widget = new URL("./src/apps/mcp-garage/", import.meta.url);
const embed = new URL(
  "../server/internal/garagemcp/garage.html",
  import.meta.url,
);

export default defineConfig({
  publicDir: false,
  build: {
    target: "es2022",
    write: false,
    lib: {
      entry: fileURLToPath(new URL("main.ts", widget)),
      name: "McpGarage",
      formats: ["iife"],
    },
  },
  plugins: [
    {
      name: "checkin-mcp-embed",
      async generateBundle(_, bundle) {
        const files = Object.values(bundle);
        const entry = files[0];
        if (
          files.length !== 1 ||
          entry?.type !== "chunk" ||
          !entry.isEntry ||
          entry.imports.length ||
          entry.dynamicImports.length
        ) {
          this.error(
            "The MCP widget must bundle to a single self-contained script",
          );
        }
        const html = readFileSync(new URL("template.html", widget), "utf8");
        const stylesheet = readFileSync(
          new URL("presentation/styles.css", widget),
          "utf8",
        );
        // Keep the license banner without an external URL in the offline embed.
        const css = (await compile(stylesheet))
          .build([])
          .replace(/^(\/\*! tailwindcss [^\n]*?) \| https:\/\/tailwindcss\.com \*\//, "$1 */");
        const script = entry.code.replace(/<\/(?=script)/gi, "<\\/");
        writeFileSync(
          embed,
          html
            .replace("/* inline styles */", () => css + "  ")
            .replace(
              "/* inline script */",
              () => "\n" + script.trimEnd() + "\n  ",
            ),
        );
      },
    },
  ],
});
