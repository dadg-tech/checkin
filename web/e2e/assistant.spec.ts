import { expect, test } from "./garage.ts";

test("assistant example fills an editable draft and history starts with the sent question", async ({ page, browserName }) => {
  test.skip(page.viewportSize()!.width >= 768, "Compact assistant only");
  await page.route("https://telegram.org/**", route => route.abort());
  const telegramId = 749491000 + page.viewportSize()!.width;
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
  await page.goto("/");
  await page.locator("#tab-assistant").tap();
  const input = page.locator("#chat-input");
  const example = page.getByRole("button", { name: "Когда меняли свечи?", exact: true });
  await example.tap();
  await expect(input).toBeFocused();
  await expect(input).toHaveCSS("box-shadow", "none");
  await expect(input).toHaveValue("Когда меняли свечи?");
  await expect(example).toBeHidden();
  await expect(page.locator(".bubble.user")).toHaveCount(0);
  await page.keyboard.press(browserName === "webkit" ? "Alt+Tab" : "Tab");
  const send = page.locator(".ask-form .send-btn");
  await expect(send).toBeFocused();
  await expect(send).not.toHaveCSS("box-shadow", "none");
  await input.fill("Когда меняли колодки?");

  const history = page.locator(".assistant-history-sheet");
  await page.locator("[data-chat-history]").tap();
  const first = history.getByRole("button", { name: "Задать первый вопрос" });
  await expect(history.locator(".panel-body button")).toHaveCount(1);
  await expect(history.locator(".mobile-empty")).toContainText("при перезагрузке, закрытии страницы или выходе из аккаунта");
  expect((await first.boundingBox())!.y).toBeLessThan((await history.locator(".mobile-empty").boundingBox())!.y);
  await first.tap();
  await expect(input).toBeFocused();
  await expect(input).toHaveValue("Когда меняли колодки?");
  await send.tap();
  await expect(page.locator(".bubble.user")).toHaveText("Когда меняли колодки?");
  await page.locator("[data-chat-history]").tap();
  await expect(history.locator(".ask-current span")).toHaveText("Когда меняли колодки?");
  await expect(history.locator(".ask-current small")).toHaveText("Сейчас");
  await expect(first).toBeHidden();
});
