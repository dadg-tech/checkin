import tailwindcss from "@tailwindcss/vite";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import babel from "@rolldown/plugin-babel";
import { VitePWA } from "vite-plugin-pwa";
import { compileRadarPacks } from "../scripts/radar-compiler.ts";
import { phosphorWeights } from "./scripts/phosphor.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const PWA_RADAR_ROUTE = "/assets/radar/";
const apiTarget = process.env.VITE_API_TARGET || "http://localhost:8080";

type RadarCompilation = ReturnType<typeof compileRadarPacks>;

function radarPacksPlugin(): Plugin {
  let compiled: RadarCompilation | undefined;
  let isBuild = false;

  function compile() {
    compiled ??= compileRadarPacks(repoRoot);
    return compiled;
  }

  return {
    name: "radar-packs",
    configResolved(config) {
      isBuild = config.command === "build";
    },
    resolveId(id) {
      if (id === "virtual:radar-manifest") return `\0virtual:radar-manifest`;
    },
    load(id) {
      if (id !== `\0virtual:radar-manifest`) return;
      const { manifest } = compile();
      return `export const radarManifest = ${JSON.stringify(manifest)};\n`;
    },
    buildStart() {
      if (!isBuild) return;
      const { packs } = compile();
      for (const entry of packs.values()) {
        this.emitFile({ type: "asset", fileName: entry.fileName, source: entry.json });
      }
    },
    configureServer(server) {
      const sharedDir = path.join(repoRoot, "shared");
      const radarDir = path.join(sharedDir, "radar");
      const bmwDir = path.join(sharedDir, "bmw");
      server.watcher.add(radarDir);
      server.watcher.add(bmwDir);
      const reload = (file: string) => {
        if (!file.startsWith(radarDir) && !file.startsWith(bmwDir)) return;
        if (!file.endsWith(".json")) return;
        compiled = undefined;
        const mod = server.moduleGraph.getModuleById(`\0virtual:radar-manifest`);
        if (mod) server.moduleGraph.invalidateModule(mod);
        server.ws.send({ type: "full-reload" });
      };
      server.watcher.on("all", (_event, file) => reload(file));
      server.middlewares.use((req, res, next) => {
        if (req.method !== "GET" && req.method !== "HEAD") return next();
        const pathname = (req.url ?? "/").split("?")[0] ?? "/";
        if (!pathname.startsWith(PWA_RADAR_ROUTE)) return next();
        try {
          const { packs } = compile();
          for (const entry of packs.values()) {
            const hashed = `${PWA_RADAR_ROUTE}${entry.pack.family}.${entry.hash}.json`;
            const plain = `${PWA_RADAR_ROUTE}${entry.pack.family}.json`;
            if (pathname !== hashed && pathname !== plain) continue;
            res.statusCode = 200;
            res.setHeader("Content-Type", "application/json; charset=utf-8");
            res.setHeader(
              "Cache-Control",
              pathname === hashed ? "public, max-age=31536000, immutable" : "no-cache",
            );
            res.end(req.method === "HEAD" ? undefined : entry.json);
            return;
          }
        } catch (error) {
          return next(error);
        }
        return next();
      });
    },
  };
}

// The entry opens the session gate and either the garage or the sign-in screen.
// Follow their static dependencies, without walking into optional screens.
const shell = new Set<string>();
const sharedUI = new Set<string>();
const startup = new Set<string>();
const localePreload = "registerSW.js";
const collectShell: Plugin = {
  name: "checkin-offline-shell",
  enforce: "post",
  apply: "build",
  buildStart() {
    this.emitFile({
      type: "asset", fileName: localePreload,
      source: `(() => {
        let lang = "ru";
        try { if (localStorage.getItem("checkin.language") === "en") lang = "en"; } catch {}
        for (const href of document.currentScript.dataset[lang].split(" ")) {
          const link = document.createElement("link");
          link.rel = "modulepreload";
          link.fetchPriority = "high";
          link.crossOrigin = "anonymous";
          link.href = href;
          document.head.append(link);
        }
        if ("serviceWorker" in navigator) {
          window.addEventListener("load", () => {
            navigator.serviceWorker.register("/sw.js?lang=" + lang, { scope: "/" })?.catch(() => {});
          });
        }
      })();`,
    });
  },
  buildEnd() {
    // Split out only the static modules also needed by Parts. Otherwise a
    // shared control can make Parts download the entire garage.
    sharedUI.clear();
    startup.clear();
    const parts = new Set<string>();
    const garage = new Set<string>();
    const visit = (id: string, graph: Set<string>) => {
      if (graph.has(id)) return;
      graph.add(id);
      this.getModuleInfo(id)?.importedIds.forEach(child => visit(child, graph));
    };
    for (const id of this.getModuleIds()) {
      if (id.endsWith("/src/main.tsx")) visit(id, startup);
      if (id.endsWith("/src/apps/parts/main.tsx")) visit(id, parts);
      if (id.endsWith("/src/App.tsx") || id.endsWith("/src/SessionGate.tsx")) visit(id, garage);
    }
    for (const id of parts) if (garage.has(id)) sharedUI.add(id);
  },
  // The renderer and the gate are always needed. Start their downloads from
  // HTML without making the session request wait for them to execute.
  transformIndexHtml(html, { bundle, path: htmlPath }) {
    if (!bundle) return;
    // A separate re-export facade must not add a round trip after runtime evaluation.
    const catalog = (lang: string) => Object.values(bundle).filter(chunk =>
      chunk.type === "chunk" && (chunk.facadeModuleId?.endsWith("/lib/locales/" + lang + ".ts") ||
        chunk.moduleIds.some(id => id.endsWith("/lib/locales/" + lang + ".json"))))
      .map(chunk => "/" + chunk.fileName).join(" ");
    const ru = catalog("ru"), en = catalog("en");
    if (!ru || !en) throw new Error("Missing language catalog");
    const language = {
      tag: "script", injectTo: "head-prepend" as const,
      attrs: { async: true, fetchpriority: "high", src: "/" + localePreload, "data-ru": ru, "data-en": en },
    };
    if (htmlPath !== "/index.html") return [language];
    const preload = new Set<string>();
    function visit(file: string) {
      const chunk = bundle?.[file];
      if (chunk?.type !== "chunk" || chunk.isEntry || preload.has(file)) return;
      preload.add(file);
      chunk.imports.forEach(visit);
    }
    const chunks = Object.values(bundle).filter(chunk => chunk.type === "chunk");
    // The shared renderer can lose its facade when Parts also imports it.
    const renderer = chunks.find(chunk => chunk.moduleIds.some(id => id.endsWith("/react-dom/client.js")));
    const gate = chunks.find(chunk => chunk.facadeModuleId?.endsWith("/src/SessionGate.tsx"));
    // Preload tiny dynamic facades as well to avoid a round trip before rendering.
    for (const chunk of chunks) {
      if (chunk.facadeModuleId?.endsWith("/src/App.tsx") || chunk.facadeModuleId?.endsWith("/react-dom/client.js")) visit(chunk.fileName);
    }
    if (renderer) visit(renderer.fileName);
    if (gate) visit(gate.fileName);
    // Fetch static garage assets alongside the renderer. SessionGate still
    // controls module execution and all account-scoped queries.
    const garage = chunks.find(chunk => chunk.moduleIds.some(id => id.endsWith("/src/App.tsx")));
    const styles = new Set<string>();
    if (garage) {
      visit(garage.fileName);
      for (const file of preload) {
        const chunk = bundle[file];
        if (chunk?.type === "chunk") chunk.viteMetadata?.importedCss.forEach(css => styles.add(css));
      }
    }
    // Vite already preloads the static imports of the main entry.
    for (const file of preload) if (html.includes('href="/' + file + '"')) preload.delete(file);
    for (const file of styles) if (html.includes('href="/' + file + '"')) styles.delete(file);
    const modules = [...preload].map(file => ({
      tag: "link",
      injectTo: file === garage?.fileName ? "head" as const : "body" as const,
      attrs: { rel: "modulepreload", crossorigin: true, fetchpriority: "low", href: "/" + file },
    }));
    return [language, ...modules, ...[...styles].map(file => ({
      tag: "link", injectTo: "body" as const,
      attrs: { rel: "preload", as: "style", crossorigin: true, fetchpriority: "low", href: "/" + file },
    }))];
  },
  generateBundle(_, bundle) {
    shell.clear();
    // Include the active catalog in the install transaction even on the first
    // uncontrolled navigation. Resolve URLs from this build, not a previous page.
    const catalogs = Object.fromEntries(Object.values(bundle).flatMap(chunk =>
      chunk.type === "chunk" && /^messages-(ru|en)$/.test(chunk.name)
        ? [[chunk.name.slice("messages-".length), "/" + chunk.fileName]] : []));
    if (!catalogs.ru || !catalogs.en) throw new Error("Missing offline language catalog");
    this.emitFile({
      type: "asset", fileName: "sw-language.js",
      source: `self.addEventListener("install", event => {
        const urls = ${JSON.stringify(catalogs)};
        const lang = new URL(self.location.href).searchParams.get("lang") === "en" ? "en" : "ru";
        event.waitUntil(caches.open("checkin-catalogs").then(async cache => {
          const request = new Request(urls[lang], { cache: "force-cache" });
          if (!await cache.match(request)) await cache.add(request);
        }));
      });`,
    });
    const telemetry = Object.values(bundle).find(chunk =>
      chunk.type === "chunk" && chunk.facadeModuleId?.endsWith("/src/infrastructure/web-vitals.ts"));
    function include(file: string) {
      const chunk = bundle[file];
      if (chunk?.type !== "chunk" || shell.has(file) || /^messages-(ru|en)$/.test(chunk.name)) return;
      shell.add(file);
      chunk.viteMetadata?.importedCss.forEach(css => shell.add(css));
      chunk.imports.forEach(include);
    }
    for (const chunk of Object.values(bundle)) {
      if (chunk.type !== "chunk" || !chunk.isEntry || chunk.name === "parts") continue;
      include(chunk.fileName);
      for (const file of chunk.dynamicImports) {
        if (file !== telemetry?.fileName) include(file);
      }
    }
    // The minimal offline garage opens these sheets without a network request.
    // Optional heavy screens (Admin, BankImport, PDF/OCR, ServiceMap) stay out.
    const offlineModules = [
      // Tiny re-export facades only. The catalogs themselves are cached on demand.
      "/src/lib/locales/ru.ts",
      "/src/lib/locales/en.ts",
      "/src/SessionGate.tsx",
      "/src/components/AuthScreen.tsx",
      "/src/App.tsx",
      "/src/lib/motion/features.tsx",
      "/src/lib/motion/layout.ts",
      "/node_modules/@number-flow/react/dist/index.mjs",
      "/src/app/CommandSearch.tsx",
      "/src/ui/Toast.tsx",
      "/src/ui/DatePicker.tsx",
      "/src/app/Workspace.tsx",
      "/src/mobile/MobileSheet.tsx",
      "/src/mobile/CarPicker.tsx",
      "/src/mobile/Home.tsx",
      "/src/mobile/WideSidebar.tsx",
      "/src/mobile/Composer.tsx",
      "/src/mobile/HomeReserve.tsx",
      "/src/app/WorkspaceToolsPanel.tsx",
      "/src/components/UserProfile.tsx",
      "/src/mobile/Expenses.tsx",
      "/src/mobile/Journal.tsx",
      "/src/mobile/Service.tsx",
      "/src/mobile/ServiceMenu.tsx",
      "/src/mobile/ServiceTools.tsx",
      "/src/mobile/Assistant.tsx",
      "/src/mobile/More.tsx",
      "/src/mobile/Road.tsx",
      "/src/mobile/Parking.tsx",
      "/src/features/expenses/ExpenseSheet.tsx",
      "/src/features/expenses/VoiceBatchSheet.tsx",
      "/src/features/expenses/ReceiptExpensesSheet.tsx",
      "/src/features/garage/CarSheet.tsx",
      "/src/components/CarPassportSection.tsx",
      "/src/components/WarrantyPanel.tsx",
      "/src/components/CarCheatSheet.tsx",
      "/src/components/DashboardMileageScan.tsx",
      // The tire section can enter the viewport immediately on a wide offline garage.
      "/src/components/TireSets.tsx",
      "/src/components/SymptomsSheet.tsx",
      "/src/features/maintenance/MaintenanceTab.tsx",
      "/src/components/MaintenanceRows.tsx",
      "/src/components/GaragePanel.tsx",
      "/src/components/MileageRadar.tsx",
      "/src/components/JournalTab.tsx",
      "/src/components/MonthlyReportPanel.tsx",
      "/src/components/RegionalSettings.tsx",
      "/src/components/BillingSection.tsx",
    ];
    for (const chunk of Object.values(bundle)) {
      if (chunk.type !== "chunk") continue;
      // A lazy component shared with a second entry can lose its facade.
      if (offlineModules.some(suffix => chunk.facadeModuleId?.endsWith(suffix) ||
          chunk.moduleIds.some(id => id.endsWith(suffix)))) include(chunk.fileName);
    }
  },
};

// Only prefixes used exclusively by the named component belong here.
// Shared labels (e.g. CsvPreview in Composer) must remain in the core catalog.
const lazyMessages = new Map([
  ["AdminPanel", "admin"], ["AdminSystem", "admin"], ["ProductAnalytics", "admin"],
  ["CsvImportSheet", "csv"], ["VehicleMigration", "csv"],
  ["McpAccessSection", "mcp"],
  ["PilotSheet", "pilot"], ["PilotForm", "pilot"], ["PilotConfirmation", "pilot"], ["PilotRequestCard", "pilot"],
  ["GaragePortfolioView", "portfolio"], ["InspectionsSheet", "inspections"],
  ["OwnershipCostView", "cost"], ["TcoSimulatorPanel", "cost"], ["OwnershipComparison", "cost"],
  ["Estimate", "estimate"], ["EstimateTender", "estimate"],
  ["RetrofitProjects", "retrofit"], ["RetrofitEditor", "retrofit"],
  ["BankImportSheet", "bank"], ["BMWGuide", "bmw"], ["WrappedSheet", "wrapped"],
]);

// Store each component prefix once per catalog. Keep the flat lookup keys used by t().
async function renderCatalog(file: string, section?: string) {
  const messages: Record<string, string> = JSON.parse(await readFile(file, "utf8"));
  const groups = new Map<string, [string, string][]>();
  for (const [key, value] of Object.entries(messages)) {
    const split = key.indexOf(".") + 1;
    const prefix = key.slice(0, split);
    if (lazyMessages.get(prefix.slice(0, -1)) !== section) continue;
    if (!groups.has(prefix)) groups.set(prefix, []);
    groups.get(prefix)!.push([key.slice(split), value]);
  }
  return `
    const messages = Object.create(null);
    for (const [prefix, entries] of ${JSON.stringify([...groups])}) {
      for (const [key, value] of entries) messages[prefix + key] = value;
    }
    export default messages;
  `;
}

const compactCatalogs: Plugin = {
  name: "checkin-compact-catalogs",
  apply: "build",
  enforce: "post",
  resolveId(id) {
    if (id.startsWith("virtual:messages-")) return "\0" + id.slice("virtual:".length);
  },
  load(id) {
    const match = id.match(/^\0messages-([a-z]+)(?:-(en|ru))?$/);
    if (!match) return;
    const [, section, lang] = match;
    if (lang) {
      const file = path.resolve(__dirname, "src/lib/locales", lang + ".json");
      this.addWatchFile(file);
      return renderCatalog(file, section);
    }
    return `
      import { addMessages, language } from "/src/lib/i18n.ts";
      const section = language === "en"
        ? await import("virtual:messages-${section}-en")
        : await import("virtual:messages-${section}-ru");
      addMessages(section.default);
    `;
  },
  transform(code, id) {
    if (/\/src\/lib\/locales\/(ru|en)\.json$/.test(id)) return renderCatalog(id);
    if (!id.endsWith(".tsx")) return;
    const section = lazyMessages.get(path.basename(id, ".tsx"));
    if (section) return `import "virtual:messages-${section}";\n${code}`;
  },
};

export default defineConfig({
  optimizeDeps: { include: ["react/compiler-runtime"] },
  plugins: [
    phosphorWeights(),
    react(),
    tailwindcss(),
    babel({
      include: /\/src\/(?!apps\/mcp-garage\/).*\.tsx?$/,
      exclude: /\.test\.tsx?$/,
      plugins: [fileURLToPath(import.meta.resolve("babel-plugin-react-compiler"))],
    }),
    compactCatalogs,
    collectShell,
    radarPacksPlugin(),
    VitePWA({
      registerType: "autoUpdate",
      injectRegister: false,
      includeAssets: ["favicon.svg", "icons/apple-touch-icon-180.png"],
      manifest: {
        name: "Чек-ин — личный гараж",
        short_name: "Чек-ин",
        description:
          "Личный гараж: расходы, заправки, пробег и история обслуживания",
        lang: "ru",
        id: "/",
        start_url: "/",
        scope: "/",
        display: "standalone",
        orientation: "portrait",
        background_color: "#FFFFFF",
        theme_color: "#FFFFFF",
        icons: [
          {
            src: "/icons/icon-192.png",
            sizes: "192x192",
            type: "image/png",
            purpose: "any",
          },
          {
            src: "/icons/icon-512.png",
            sizes: "512x512",
            type: "image/png",
            purpose: "any",
          },
          {
            src: "/icons/icon-maskable-512.png",
            sizes: "512x512",
            type: "image/png",
            purpose: "maskable",
          },
        ],
        shortcuts: [
          {
            name: "+ Заправка",
            short_name: "+ Fuel",
            description: "Новая заправка",
            url: "/?action=fuel",
            icons: [{ src: "/icons/icon-192.png", sizes: "192x192", type: "image/png" }],
          },
          {
            name: "+ Расход",
            short_name: "+ Expense",
            description: "Новый расход",
            url: "/?action=expense",
            icons: [{ src: "/icons/icon-192.png", sizes: "192x192", type: "image/png" }],
          },
          {
            name: "+ Пробег",
            short_name: "+ Mileage",
            description: "Новый пробег",
            url: "/?action=mileage",
            icons: [{ src: "/icons/icon-192.png", sizes: "192x192", type: "image/png" }],
          },
        ],
      },
      workbox: {
        globPatterns: ["**/*.{js,css,html,woff2}"],
        globIgnores: ["**/tesseract-core-*.js"],
        importScripts: ["/sw-push.js", "/sw-language.js"],
        manifestTransforms: [async entries => ({
          manifest: entries.filter(({ url }) =>
            url !== "parts/index.html" && !url.startsWith("assets/radar/") &&
            (!url.startsWith("assets/") || url.endsWith(".woff2") || shell.has(url))),
          warnings: [],
        })],
        navigateFallback: "/index.html",
        navigateFallbackDenylist: [/^\/(?:admin|api|cal|parts|sto|v)(?:\/|\?|$)/, /^\/checkin-(?:(?:fuel|watch)\.shortcut|odometer\.yaml|grok-bot\.zip)(?:\?|$)/],
        cleanupOutdatedCaches: true,
        clientsClaim: true,
        skipWaiting: true,
        runtimeCaching: [
          {
            urlPattern: ({ url }) => url.origin === self.location.origin && /^\/assets\/messages-(ru|en)-[\w-]+\.js$/.test(url.pathname),
            handler: "CacheFirst",
            options: {
              cacheName: "checkin-catalogs",
              expiration: { maxEntries: 4 },
            },
          },
          {
            urlPattern: ({ url }) => url.pathname.startsWith("/api/"),
            handler: "NetworkOnly",
          },
          {
            urlPattern: ({ url }) => url.pathname.startsWith("/cal/"),
            handler: "NetworkOnly",
          },
          {
            urlPattern: ({ url }) => url.origin === "https://telegram.org",
            handler: "NetworkOnly",
          },
          {
            urlPattern: ({ url }) => url.pathname.startsWith("/assets/radar/"),
            handler: "CacheFirst",
            options: {
              cacheName: "radar-packs-v1",
              expiration: { maxEntries: 12, maxAgeSeconds: 60 * 60 * 24 * 90 },
              cacheableResponse: { statuses: [0, 200] },
            },
          },
        ],
      },
    }),
  ],
  build: {
    rolldownOptions: {
      output: {
        // Empty re-export facades are distinct from the measured implementation chunks.
        chunkFileNames: chunk => !chunk.moduleIds.length && /^(App|SessionGate)$/.test(chunk.name)
          ? "assets/entry-[name]-[hash].js" : "assets/[name]-[hash].js",
        // Keep the two lazy catalogs independent of each other and of the runtime.
        codeSplitting: {
          groups: [
            { name: "messages-ru", test: /\/lib\/locales\/ru\.(json|ts)$/, priority: 5 },
            { name: "messages-en", test: /\/lib\/locales\/en\.(json|ts)$/, priority: 5 },
            { name: "runtime", test: /\/src\/lib\/(queries|telegram|i18n)\.ts$/, priority: 4, includeDependenciesRecursively: true },
            { name: "bootstrap", priority: 3, test: id => startup.has(id) && !id.endsWith(".css") && !id.endsWith("/src/main.tsx"), includeDependenciesRecursively: false },
            { name: "shared-ui", priority: 3, test: id => sharedUI.has(id), includeDependenciesRecursively: false },
            // Share the static garage dependencies as a single request. Keep
            // the renderer and sign-in graph independent of garage code.
            { name: "SessionGate", priority: 2, test: /\/src\/SessionGate\.tsx$/, includeDependenciesRecursively: true },
            { name: "App", test: /\/src\/App\.tsx$/, priority: 1, includeDependenciesRecursively: true },
          ],
        },
      },
      input: {
        main: path.resolve(__dirname, "index.html"),
        parts: path.resolve(__dirname, "parts/index.html"),
      },
    },
  },
  resolve: {
    alias: {
      "@shared": path.resolve(__dirname, "../shared"),
    },
  },
  server: {
    host: true,
    port: 5173,
    proxy: {
      "/assets/bmw-covers/": { target: apiTarget },
      "/v/": { target: apiTarget },
      "/cal/": { target: apiTarget },
      "/api": {
        target: apiTarget,
        changeOrigin: true,
      },
    },
  },
});
