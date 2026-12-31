import { expect, getActiveCar, installTelegramBackButton, test } from "./garage.ts";

test.beforeEach(async ({ page }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  const compact = page.viewportSize()!.width < 768;
  if (compact) {
    await installTelegramBackButton(page);
    const telegramId = 749873000 + page.viewportSize()!.width;
    await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
    const { path } = await getActiveCar(page.request);
    await expect(await page.request.post(path + "/expenses", {
      data: { date: "2026-01-01", category: "wash", amountKopecks: 65000 },
    })).toBeOK();
  }
  await page.goto("/");
  if (!compact) await page.getByRole("button", { name: "Открыть демогараж" }).click();
  await expect(page.getByRole("tab", { name: "Авто" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Новая запись", exact: true })).toBeInViewport();
});

test("удержание не сдвигает карандаш, действия видны и доступны с клавиатуры", async ({ page }) => {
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
  await expect(menu.getByRole("menuitem")).toHaveCount(compact ? 4 : 3);
  const places: [string, number, number][] = compact
    ? [["Снять чек", -125, 0], ["Голосовая диктовка", -108, -62], ["Прикрепить чек или PDF", -62, -108], ["Поиск по приложению", 0, -125]]
    : [["Снять чек", -96, 0], ["Голосовая диктовка", -68, -68], ["Прикрепить чек или PDF", 0, -96]];
  for (const [name, dx, dy] of places) {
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

test("holding the plus on the phone home screen opens search, other sections keep three sources", async ({ page }) => {
  test.skip(page.viewportSize()!.width >= 768, "Compact workspace only");
  const add = page.getByRole("button", { name: "Новая запись", exact: true });
  const search = page.getByRole("dialog", { name: "Поиск по приложению" });
  const box = (await add.boundingBox())!;
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await expect(page.getByRole("menu")).toBeVisible();
  await page.mouse.move(x, y - 125, { steps: 5 });
  await expect(page.locator('.record-menu [data-source="search"]')).toHaveClass("target");
  await page.mouse.up();
  await expect(search.getByRole("combobox")).toBeFocused();
  await expect(page.getByRole("menu")).toBeHidden();
  await page.keyboard.press("Escape");
  await expect(search).toBeHidden();
  await page.getByRole("tab", { name: "Расходы", exact: true }).click();
  await page.locator(".tab-plus").press("ArrowUp");
  await expect(page.getByRole("menuitem")).toHaveCount(3);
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

test("при крупном тексте действия записи и уровень бака остаются доступны", async ({ page }) => {
  await page.getByRole("button", { name: "Новая запись", exact: true }).click();
  const editor = page.getByRole("dialog", { name: "Новая запись" });
  const category = editor.getByRole("combobox", { name: "Выбрать категорию" });
  for (const percent of [150, 200]) {
    await page.evaluate(value => { document.documentElement.style.fontSize = value + "%"; }, percent);
    for (const action of [editor.getByRole("button", { name: /Снять чек/ }),
      editor.getByRole("button", { name: /Прикрепить фото или PDF/ }), category,
      editor.getByRole("button", { name: /Продиктовать/ })]) {
      await action.click({ trial: true });
      expect(await action.evaluate(element => {
        const box = element.getBoundingClientRect();
        return box.left >= 0 && box.right <= innerWidth && element.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
      })).toBe(true);
    }
    expect(await editor.locator("header").evaluate(header => {
      const [cancel, title, next] = [...header.children].map(node => node.getBoundingClientRect());
      if (!cancel || !title || !next) return false;
      return title.bottom <= Math.min(cancel.top, next.top) || (cancel.right <= title.left && title.right <= next.left);
    })).toBe(true);
  }
  await category.selectOption("fuel");
  const tank = page.getByRole("dialog", { name: "Проверка" }).locator("select[name=tank]");
  for (const value of ["partial", "full", "unknown"]) {
    await tank.selectOption(value);
    await expect(tank).toHaveValue(value);
    expect(await tank.evaluate(node => {
      const ctx = document.createElement("canvas").getContext("2d")!;
      const style = getComputedStyle(node);
      ctx.font = style.fontSize + " " + style.fontFamily;
      return ctx.measureText((node as HTMLSelectElement).selectedOptions[0]!.text).width + 20 <= node.clientWidth;
    })).toBe(true);
  }
});

test("возврат с проверки и прерванная диктовка сохраняют введённый текст", async ({ page }) => {
  await page.evaluate(() => {
    class LocalSpeech extends EventTarget {
      static async available() { return "available"; }
      onstart?: () => void;
      onresult?: (event: { results: { 0: { transcript: string }; isFinal: boolean }[] }) => void;
      start() {
        this.onstart?.();
        this.onresult?.({ results: [
          { 0: { transcript: "650" }, isFinal: true },
          { 0: { transcript: "рублей" }, isFinal: false },
        ] });
      }
      abort() { document.body.dataset.speechStopped = "true"; }
    }
    Object.defineProperty(LocalSpeech.prototype, "processLocally", { value: true, writable: true });
    Object.defineProperty(window, "SpeechRecognition", { value: LocalSpeech });
  });
  await page.getByRole("button", { name: "Новая запись", exact: true }).click();
  const editor = page.getByRole("dialog", { name: "Новая запись" });
  const text = editor.getByRole("textbox", { name: "Текст записи" });
  await text.fill("Мойка");
  await expect(editor.getByRole("button", { name: "Камера · Снять чек", exact: true })).toBeVisible();
  await expect(editor.getByRole("button", { name: "Файл · Прикрепить фото или PDF", exact: true })).toBeVisible();
  await editor.getByRole("button", { name: "Голос · Продиктовать", exact: true }).click();
  await expect(page.getByRole("region", { name: "Распознанный текст" })).toContainText("650 рублей");
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", { value: true, configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
    Reflect.deleteProperty(document, "hidden");
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect(page.locator("body")).toHaveAttribute("data-speech-stopped", "true");
  await expect(text).toHaveValue("Мойка 650 рублей");
  await editor.getByRole("button", { name: "Далее", exact: true }).click();
  const review = page.getByRole("dialog", { name: "Проверка" });
  await expect(review.getByRole("spinbutton")).toHaveValue("650");
  if (page.viewportSize()!.width < 768) await page.evaluate(() => window.dispatchEvent(new Event("telegram-back")));
  else await page.keyboard.press("Escape");
  await expect(text).toHaveValue("Мойка 650 рублей");
  await expect(review).toHaveCount(0);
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
  const compact = page.viewportSize()!.width < 768;
  await page.mouse.move(x - (compact ? 108 : 68), y + (compact ? -62 : 68), { steps: 5 });
  await page.mouse.up();
  const voice = page.getByRole("dialog", { name: "Новая запись" });
  await expect(voice.getByText(/Нет доступа к микрофону/)).toBeVisible();
  await voice.getByRole("textbox").fill("Мойка 650 рублей");
  await expect(voice.getByRole("textbox")).toHaveValue("Мойка 650 рублей");
  await expect(page.getByRole("dialog", { name: "Новый расход" })).toHaveCount(0);
});
