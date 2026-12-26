import { expect, installTelegramBackButton, test } from "./garage.ts";

test.beforeEach(async ({ page }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  if (page.viewportSize()!.width < 768) await installTelegramBackButton(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Локальный вход (dev)" }).click();
  await expect(page.getByRole("tab", { name: "Авто" })).toBeVisible();
});

test("удержание не сдвигает карандаш, три источника видны и доступны с клавиатуры", async ({ page }) => {
  const add = page.getByRole("button", { name: "Новая запись", exact: true });
  const menu = page.getByRole("menu");
  const compact = page.viewportSize()!.width < 768;
  const box = (await add.boundingBox())!;
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await expect(menu).toBeVisible();
  await page.mouse.up();
  await menu.evaluate(async el => { await Promise.all(el.getAnimations({ subtree: true }).map(a => a.finished)); });
  expect(await add.boundingBox()).toEqual(box);
  await expect(menu.getByRole("menuitem")).toHaveCount(3);
  for (const [name, dx, dy] of [["Снять чек", -96, 0], ["Голосовая диктовка", -68, -68], ["Прикрепить чек или PDF", 0, -96]] as const) {
    const item = (await menu.getByRole("menuitem", { name }).boundingBox())!;
    expect(Math.abs(item.x + item.width / 2 - x - dx)).toBeLessThan(2);
    expect(Math.abs(item.y + item.height / 2 - y - (compact ? dy : -dy))).toBeLessThan(2);
  }
  if (compact) await page.evaluate(() => window.dispatchEvent(new Event("telegram-back")));
  else await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await add.press("ArrowUp");
  await expect(menu).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(add).toBeFocused();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  if (compact) await add.tap(); else await add.click();
  await expect(page.getByRole("dialog", { name: "Новая запись" })).toBeVisible();
});

test("камера и документ открывают разные пикеры, отмена не создаёт расход", async ({ page }) => {
  const add = page.getByRole("button", { name: "Новая запись", exact: true });
  for (const name of ["Снять чек", "Прикрепить чек или PDF"]) {
    await add.press("ArrowUp");
    const picker = page.waitForEvent("filechooser");
    await page.getByRole("menuitem", { name }).click();
    const chooser = await picker;
    if (name === "Снять чек") {
      expect(await chooser.element().getAttribute("capture")).toBe("environment");
      await chooser.setFiles([]);
      const composer = page.getByRole("dialog", { name: "Новая запись" });
      await expect(composer.getByRole("button", { name: "Далее" })).toBeDisabled();
      await composer.getByRole("button", { name: "Отмена" }).click();
    } else {
      expect(await chooser.element().getAttribute("accept")).toContain("pdf");
      await chooser.setFiles("public/icons/icon-192.png");
      const form = page.getByRole("dialog", { name: "Новая запись" });
      await expect(form.getByRole("button", { name: "Убрать вложение" })).toBeVisible();
    }
    await expect(page.getByRole("menu")).toBeHidden();
  }
});

test("диагональ одним жестом открывает только диктовку, при недоступном микрофоне можно печатать", async ({ page }) => {
  const add = page.getByRole("button", { name: "Новая запись", exact: true });
  await page.route("**/voice/status", route => route.fulfill({ json: { audioAvailable: true, aiParserAvailable: false } }));
  await page.evaluate(() => {
    // Exercise the recorder fallback independently of installed on-device speech models.
    Object.defineProperties(window, { SpeechRecognition: { value: undefined }, webkitSpeechRecognition: { value: undefined } });
    navigator.mediaDevices.getUserMedia = async () => { throw new DOMException("Permission denied", "NotAllowedError"); };
  });
  const box = (await add.boundingBox())!;
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await expect(page.getByRole("menu")).toBeVisible();
  await page.mouse.move(x - 68, y + (page.viewportSize()!.width < 768 ? -68 : 68), { steps: 5 });
  await page.mouse.up();
  const voice = page.getByRole("dialog", { name: "Новая запись" });
  await expect(voice.getByText(/Нет доступа к микрофону/)).toBeVisible();
  await voice.getByRole("textbox").fill("Мойка 650 рублей");
  await expect(voice.getByRole("textbox")).toHaveValue("Мойка 650 рублей");
  await expect(page.getByRole("dialog", { name: "Новый расход" })).toHaveCount(0);
});
