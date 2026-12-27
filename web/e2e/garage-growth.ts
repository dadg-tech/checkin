// From web/ after npm run build. Local test account and temporary database only.
import assert from "node:assert/strict";
import { chromium } from "playwright";
import globalSetup from "./global-setup.ts";
import { withGarageServer } from "./garage.ts";

declare global {
  interface Window {
    queueElapsed?: number;
  }
}

const samples = 20;
function p95(values: number[]): number {
  assert.equal(values.length, samples);
  return values.toSorted((a, b) => a - b)[Math.ceil(samples * 0.95) - 1]!;
}

await globalSetup();
await withGarageServer(Number(process.env.CHECKIN_E2E_BASE_PORT ?? 18441), "garage", async ({ baseURL }) => {
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({
      baseURL, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true,
    });
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    assert.ok((await context.request.post("/api/v1/auth/dev-login", { data: { telegramId: 987654321 } })).ok());
    await page.goto("/");
    const wash = page.getByRole("group", { name: "Быстрые действия" }).getByRole("button", { name: "Мойка" });
    await wash.waitFor();
    await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
    const form = page.getByRole("dialog", { name: "Новый расход" });
    const amount = form.getByLabel(/Сумма в рублях/);
    const warm: number[] = [], queued: number[] = [];
    for (let i = 0; i < samples; i++) {
      await page.reload({ waitUntil: "domcontentloaded" });
      await wash.tap();
      await amount.waitFor();
      warm.push(await amount.evaluate(input => {
        if (!(input instanceof HTMLInputElement)) throw new Error("Amount is not editable");
        if (input.disabled || input.readOnly) throw new Error("Amount is not editable");
        return performance.now();
      }));
      await form.getByRole("button", { name: "Отмена", exact: true }).click();
      await form.waitFor({ state: "hidden" });
    }
    await context.setOffline(true);
    await page.evaluate(() => window.dispatchEvent(new Event("offline")));
    await page.locator('.app-canvas[data-has-offline="true"]').waitFor();
    for (let i = 1; i <= samples; i++) {
      await wash.tap();
      await amount.fill(String(800 + i));
      const save = form.getByRole("button", { name: "Сохранить", exact: true });
      await save.evaluate((button, count) => {
        button.addEventListener("click", () => {
          const start = performance.now();
          window.queueElapsed = undefined;
          const check = () => {
            const text = document.querySelector(".offline-banner")?.textContent;
            if (text?.includes("Ждёт отправки · " + count + ".")) {
              window.queueElapsed = performance.now() - start;
            } else requestAnimationFrame(check);
          };
          requestAnimationFrame(check);
        }, { once: true });
      }, i);
      await save.tap();
      await form.waitFor({ state: "hidden" });
      await page.waitForFunction(() => window.queueElapsed !== undefined);
      queued.push(await page.evaluate(() => window.queueElapsed!));
    }
    console.log({ samples, warmFormP95ms: p95(warm), offlineConfirmationP95ms: p95(queued) });
  } finally {
    await browser.close();
  }
});
