import { expect, test } from "./garage.ts";

test("compact search keeps its heading and input in place as results change and scroll", async ({ page }) => {
  test.skip(page.viewportSize()!.width >= 768, "Compact search only");
  await page.route("https://telegram.org/**", route => route.abort());
  const telegramId = 747537000 + page.viewportSize()!.width;
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
  await page.setViewportSize({ width: 393, height: 852 });
  await page.goto("/");
  await page.getByRole("button", { name: "Поиск по приложению" }).click();
  const dialog = page.getByRole("dialog", { name: "Поиск по приложению" });
  const input = dialog.getByRole("combobox");
  const results = dialog.getByRole("listbox");
  const positions = async () => Promise.all([dialog.getByRole("heading", { level: 2 }), input].map(async element =>
    Math.round((await element.boundingBox())!.y)));
  await expect(input).toBeFocused();
  await expect(results.getByRole("option").first()).toBeInViewport();
  await input.click();
  const original = await positions();
  for (const height of [852, 480]) {
    await page.setViewportSize({ width: 393, height });
    await input.fill("авто");
    await expect(results.getByRole("option", { name: "Сменить автомобиль" })).toBeInViewport({ ratio: 1 });
    await expect(results.getByRole("option", { name: "Открыть гараж" })).toBeInViewport({ ratio: 1 });
    await expect.poll(positions).toEqual(original);
    await input.clear();
    const last = results.getByRole("option").last();
    await last.scrollIntoViewIfNeeded();
    await expect(last).toBeInViewport({ ratio: 1 });
    expect(await results.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
    expect(await positions()).toEqual(original);
    await expect(input).toBeFocused();
  }
});
