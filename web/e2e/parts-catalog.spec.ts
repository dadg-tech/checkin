import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import type { CatalogEntry } from "../src/lib/parts-catalog.ts";

const original: CatalogEntry = {
  kind: "original", manufacturer: "Пример", sku: "OEM-001", source: "Тестовый каталог", asOf: "2025-01-11",
  fitment: {
    zone: "brakes", name: "Диск", axle: "front", side: "left", model: "A1", trim: "Standard",
    from: "2020-01-01", until: "2022-12-31", options: { ABS: true }, checks: [],
  },
};
const entries: CatalogEntry[] = [
  original,
  { ...original, kind: "analog", manufacturer: "Маяк", fitment: { ...original.fitment, options: { OPT: true } } },
  { ...original, kind: "analog", manufacturer: "Вектор", fitment: { ...original.fitment, side: "right" } },
];

test("смена машины убирает результаты каталога, сбой и поздний ответ сохраняют только текущую историю", async ({ page }) => {
  // Inject the adapter in a test-only entry point, without bundling it into the app.
  const { build } = await import("vite");
  const input = fileURLToPath(new URL("./fixtures/part-fitment.tsx", import.meta.url));
  const output = await build({ configFile: false, logLevel: "error", build: { write: false, rolldownOptions: { input } } });
  if (!("output" in output)) throw new Error("Expected one build");
  const script = output.output.find(file => file.type === "chunk" && file.isEntry);
  if (script?.type !== "chunk") throw new Error("Expected an entry script");

  const vin = "WBA12345678901234";
  const observed: string[] = [];
  page.on("console", event => observed.push(event.text()));
  page.on("pageerror", error => observed.push(error.message));
  page.on("request", request => observed.push(request.url(), request.postData() ?? ""));
  const origin = "https://fitment.test/";
  // Resolve the locale imports relative to the emitted entry, including its assets directory.
  await page.route(origin, route => route.fulfill({
    contentType: "text/html", body: `<main></main><script type="module" src="/${script.fileName}"></script>`,
  }));
  for (const chunk of output.output) {
    if (chunk.type === "chunk") {
      await page.route(origin + chunk.fileName, route => route.fulfill({ contentType: "text/javascript", body: chunk.code }));
    }
  }
  let release!: () => void;
  const delayed = new Promise<void>(resolve => { release = resolve; });
  let calls = 0;
  await page.route(origin + "catalog", async route => {
    if (++calls === 1) return route.fulfill({ json: entries });
    if (calls === 2) {
      await delayed;
      return route.fulfill({ json: [{ ...original, sku: "LATE-002" }] });
    }
    return route.fulfill({ status: 503, json: { message: "Internal failure " + vin } });
  });
  await page.goto(origin);
  const main = page.getByRole("main");
  const change = page.getByRole("button", { name: "Сменить машину" });
  const card = (brand: string) => main.getByRole("article").filter({ hasText: brand + " · OEM-001" });
  await expect(card("Пример")).toContainText("Совместимость подтверждена");
  await expect(card("Пример").getByRole("button", { name: "В план покупки" })).toBeEnabled();
  await expect(card("Маяк")).toContainText("Совместимость не проверена");
  await expect(card("Маяк")).toContainText("Опция OPT");
  await expect(card("Вектор")).toContainText("Конфликт · Сторона");
  await expect(card("Вектор").getByRole("button", { name: "В план покупки" })).toHaveCount(0);
  await expect(main).toContainText("HISTORY-1");

  await change.click();
  await expect(main).toContainText("HISTORY-2");
  await expect(main).not.toContainText(/OEM-001|HISTORY-1/);
  await expect.poll(() => calls).toBe(2);
  await change.click();
  await expect(main).toContainText(/каталог временно недоступен/i);
  release();
  await expect(page.locator("body")).toHaveAttribute("data-late-response", "true");
  await expect(main).toContainText("HISTORY-3");
  await expect(main).not.toContainText(/LATE-002|HISTORY-[12]|OEM-001/);
  await expect(main).not.toContainText(vin);
  await main.getByLabel("Артикул", { exact: true }).fill(vin);
  await expect(main).toContainText("Удалите VIN");
  expect(calls).toBe(3);
  expect(observed.join("\n")).not.toContain(vin);
});
