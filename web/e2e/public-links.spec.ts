import { expect, test } from "./garage.ts";

const readers = [
  {
    locale: "ru-RU",
    language: "ru",
    retry: "Повторить",
    print: "Печать / PDF",
    ready: "Готово",
    original: "по исходной ссылке",
    unavailable: "недоступн",
  },
  {
    locale: "en-GB",
    language: "en",
    retry: "Try again",
    print: "Print / PDF",
    ready: "Ready",
    original: "follow the original link",
    unavailable: "unavailable",
  },
] as const;

for (const reader of readers) {
  test.describe(reader.locale, () => {
    test.use({ locale: reader.locale });

    for (const [entry, endpoint, tokenHeader] of [
      ["/v/", "dossier", "x-dossier-token"],
      ["/sto/", "sto-share", "x-sto-token"],
    ] as const) {
      test(`public ${endpoint} retries in place after a temporary failure`, async ({ page }) => {
        const token = "a".repeat(43);
        const requests: { url: URL; headers: Record<string, string> }[] = [];
        await page.addInitScript(() => {
          window.print = () => { document.documentElement.dataset.printCalled = "true"; };
        });
        await page.route(`**/api/v1/${endpoint}`, route => {
          const request = route.request();
          requests.push({ url: new URL(request.url()), headers: request.headers() });
          return requests.length === 1
            ? route.fulfill({ status: 503 })
            : route.fulfill({
              contentType: "text/html",
              body: `<html lang="${reader.language}"><style></style><h1>${reader.ready}</h1><button id="print">${reader.print}</button></html>`,
            });
        });
        await page.goto(entry + "#" + token);
        const retry = page.getByRole("button", { name: reader.retry });
        await expect(retry).toBeVisible();
        await expect(page.locator("html")).toHaveAttribute("lang", reader.language);
        expect(new URL(page.url()).hash).toBe("");
        await retry.press("Enter");
        await expect(page.getByRole("heading", { name: reader.ready })).toBeVisible();
        await expect(page.getByRole("heading", { name: reader.ready })).toBeFocused();
        await expect(page.locator("html")).toHaveAttribute("lang", reader.language);
        await page.getByRole("button", { name: reader.print }).click();
        await expect(page.locator("html")).toHaveAttribute("data-print-called", "true");
        expect(requests).toHaveLength(2);
        for (const request of requests) {
          expect(request.headers[tokenHeader]).toBe(token);
          expect(request.url.search).toBe("");
          expect(request.url.hash).toBe("");
        }
        await expect(retry).toBeHidden();
        await page.reload();
        await expect(page.getByRole("status")).toContainText(reader.original);
        await expect(retry).toBeHidden();
        expect(requests).toHaveLength(2);
        await page.goto("/");
        await page.goto(entry + "#invalid");
        await expect(page.getByRole("status")).toContainText(reader.unavailable);
        await expect(retry).toBeHidden();
        expect(requests).toHaveLength(2);
      });
    }
  });
}
