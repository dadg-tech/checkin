import { expect, getActiveCar, openCarTab, test } from "./garage.ts";

test.use({ serviceWorkers: "allow" });

test("шпаргалка по машине сохраняется, копируется и открывается из офлайн-кэша", { tag: "@smoke" }, async ({ browserName, page, context }) => {
  test.skip(browserName !== "chromium", "Проверяем установленный service worker в Chromium");
  await page.route("https://telegram.org/**", (route) => route.abort());
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);

  const telegramId = 789560000 + page.viewportSize()!.width;
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.put(`${path}/onboarding`, { data: { skip: true } })).toBeOK();
  await expect(await page.request.patch(path, {
    data: { name: "VW Tiguan", spec: "2.0 TSI", plate: "А 418 МР 777" },
  })).toBeOK();
  await expect(await page.request.put(`${path}/passport`, {
    data: { vin: "WVGZZZ5NZKW123456", engine: "B48B20", items: [] },
  })).toBeOK();
  await expect(await page.request.put(`${path}/tires/sets/summer`, {
    data: { model: "Michelin Primacy", size: "225/45 R17", purchaseDate: null, storageLocation: "" },
  })).toBeOK();
  await expect(await page.request.post(`${path}/tires/changeovers`, {
    data: { season: "summer", date: "2026-12-01", odometerKm: 84000 },
  })).toBeOK();

  await page.goto("/");
  await expect(page.getByRole("group", { name: "Быстрые действия" })).toBeVisible();
  await openCarTab(page);
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
  await page.waitForFunction(() => {
    const raw = localStorage.getItem("checkin:offline-envelope:v1");
    if (!raw) return false;
    try {
      const envelope = JSON.parse(raw);
      return envelope.car && envelope.cars?.length > 0;
    } catch {
      return false;
    }
  });

  const card = page.getByRole("region", { name: "Карточка автомобиля" });
  const openCheatSheet = async (opener: typeof card) => {
    await opener.getByRole("button", { name: "Шпаргалка", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Шпаргалка по машине" });
    await expect(dialog).toBeVisible();
    return dialog;
  };

  const dialog = await openCheatSheet(card);
  await expect(dialog.getByText("WVGZZZ5NZKW123456", { exact: true })).toBeVisible();
  await expect(dialog.getByText("B48B20", { exact: true })).toBeVisible();
  await expect(dialog.getByText(/225\/45 R17/).first()).toBeVisible();
  await expect(dialog.getByText("Пока пусто")).toBeVisible();

  await dialog.getByRole("button", { name: "Заполнить шпаргалку" }).click();
  await dialog.getByLabel("Масло ДВС").fill("VW 504 00, 4,8 л");
  await dialog.getByLabel("Давление, перед").fill("2.4 бар");
  await dialog.getByLabel("Дворник, водитель").fill("600 мм");
  await dialog.getByLabel("Пусковой ток (CCA), А").fill("680 А");
  await dialog.getByLabel("Тип АКБ").selectOption("agm");
  await dialog.getByLabel("Лампа ближнего света").fill("H7");
  await dialog.getByRole("button", { name: "Сохранить шпаргалку" }).click();
  await expect(dialog.getByRole("button", { name: "Изменить" })).toBeVisible();
  await expect(dialog.getByText("VW 504 00, 4,8 л", { exact: true })).toBeVisible();
  await expect(dialog.getByText("680 А", { exact: true })).toBeVisible();
  await expect(dialog.getByText("AGM", { exact: true })).toBeVisible();
  await expect(dialog.getByRole("heading", { name: "На АЗС" })).toBeVisible();
  await expect(dialog.getByRole("heading", { name: "На шиномонтаже" })).toBeVisible();
  await expect(dialog.getByRole("heading", { name: "В магазине" })).toBeVisible();

  await page.waitForFunction(() => {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key?.startsWith("checkin:cheat-sheet:v1:")) continue;
      try {
        const cached = JSON.parse(localStorage.getItem(key) ?? "");
        return cached.sheet?.fluids?.engineOil === "VW 504 00, 4,8 л" &&
          cached.context?.vin === "WVGZZZ5NZKW123456" &&
          cached.context?.activeTireSize === "225/45 R17";
      } catch {
        return false;
      }
    }
    return false;
  });

  const oilRow = dialog.getByRole("button", { name: /Масло ДВС: VW 504 00/ });
  await oilRow.click();
  await expect(dialog.getByText("Скопировано", { exact: true })).toBeVisible();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe("VW 504 00, 4,8 л");

  await context.setOffline(true);
  await page.evaluate(() => window.dispatchEvent(new Event("offline")));
  await expect(page.locator(".app-canvas")).toHaveAttribute("data-has-offline", "true");
  const shell = await page.goto("/");
  expect(shell?.ok()).toBe(true);
  await expect(page.getByRole("group", { name: "Быстрые действия" })).toBeVisible();
  await openCarTab(page);

  const offlineCard = page.getByRole("region", { name: "Карточка автомобиля" });
  const offlineDialog = await openCheatSheet(offlineCard);
  await expect(offlineDialog.getByText("Офлайн-копия", { exact: true })).toBeVisible();
  await expect(offlineDialog.getByText("WVGZZZ5NZKW123456", { exact: true })).toBeVisible();
  await expect(offlineDialog.getByText("B48B20", { exact: true })).toBeVisible();
  await expect(offlineDialog.getByText(/225\/45 R17/).first()).toBeVisible();
  await expect(offlineDialog.getByText("VW 504 00, 4,8 л", { exact: true })).toBeVisible();
  await expect(offlineDialog.getByText("2.4 бар", { exact: true })).toBeVisible();
  await expect(offlineDialog.getByText("680 А", { exact: true })).toBeVisible();
  await expect(offlineDialog.getByText("600 мм", { exact: true })).toBeVisible();
  await expect(offlineDialog.getByText("H7", { exact: true })).toBeVisible();
  await expect(offlineDialog.getByRole("button", { name: "Изменить" })).toHaveCount(0);

  const offlineOil = offlineDialog.getByRole("button", { name: /Масло ДВС: VW 504 00/ });
  await offlineOil.click();
  await expect(offlineDialog.getByText("Скопировано", { exact: true })).toBeVisible();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe("VW 504 00, 4,8 л");

  await offlineDialog.getByRole("button", { name: "Закрыть" }).click();
  await expect(offlineDialog).toBeHidden();
  await offlineCard.getByRole("button", { name: "VW Tiguan" }).click();
  const carSheet = page.getByRole("dialog", { name: "Автомобиль" });
  await expect(carSheet).toBeVisible();
  await carSheet.getByRole("button", { name: "Шпаргалка по машине" }).click();
  const fromCarSheet = page.getByRole("dialog", { name: "Шпаргалка по машине" });
  await expect(fromCarSheet).toBeVisible();
  await expect(fromCarSheet.getByText("VW 504 00, 4,8 л", { exact: true })).toBeVisible();
});

test("заполненная шпаргалка открывается офлайн при первом открытии без предварительного входа в лист", async ({ browserName, page, context }) => {
  test.skip(browserName !== "chromium", "Проверяем установленный service worker в Chromium");
  await page.route("https://telegram.org/**", (route) => route.abort());

  const telegramId = 789570000 + page.viewportSize()!.width;
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.put(`${path}/onboarding`, { data: { skip: true } })).toBeOK();
  await expect(await page.request.put(`${path}/cheat-sheet`, {
    data: { fluids: { engineOil: "0W-20 LL-17FE+" }, bulbs: { lowBeam: "D1S" } },
  })).toBeOK();

  await page.goto("/");
  await expect(page.getByRole("group", { name: "Быстрые действия" })).toBeVisible();
  await openCarTab(page);
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
  await page.waitForFunction(() => {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key?.startsWith("checkin:cheat-sheet:v1:")) continue;
      try {
        const cached = JSON.parse(localStorage.getItem(key) ?? "");
        return cached.sheet?.fluids?.engineOil === "0W-20 LL-17FE+";
      } catch {
        return false;
      }
    }
    return false;
  });

  await context.setOffline(true);
  await page.evaluate(() => window.dispatchEvent(new Event("offline")));
  const shell = await page.goto("/");
  expect(shell?.ok()).toBe(true);
  await expect(page.getByRole("group", { name: "Быстрые действия" })).toBeVisible();
  await openCarTab(page);

  const card = page.getByRole("region", { name: "Карточка автомобиля" });
  await card.getByRole("button", { name: "Шпаргалка", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Шпаргалка по машине" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText("Офлайн-копия", { exact: true })).toBeVisible();
  await expect(dialog.getByText("0W-20 LL-17FE+", { exact: true })).toBeVisible();
  await expect(dialog.getByText("D1S", { exact: true })).toBeVisible();
});
