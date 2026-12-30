import { chooseCostMode, expect, getActiveCar, openAnalytics, openCarTab, test } from "./garage.ts";

test("OOUX vehicle hub: hero overview, non-BMW adaptive subsystem hub, unified TCO + LCCA reserve, and Digital Product Passport", async ({ page, request }) => {
  await page.clock.setFixedTime(new Date("2026-06-15T12:00:00Z"));
  await page.route("https://telegram.org/**", (route) => route.abort());
  const telegramId = 789410000 + page.viewportSize()!.width;
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.put(`${path}/onboarding`, { data: { skip: true } })).toBeOK();
  await expect(await page.request.patch(path, {
    data: { name: "Kia Sportage", spec: "2.0 AWD", plate: "В 777 ОР 77" },
  })).toBeOK();
  await expect(await page.request.put(`${path}/passport`, {
    data: { vin: "U5YPH81ADKL123456", items: [] },
  })).toBeOK();

  // Stale odometer (> 30 days old) + planned maintenance + open issue + completed work + unassigned expense
  await expect(await page.request.post(`${path}/odometer`, {
    data: { odometerKm: 64000, recordedDate: "2026-04-01" },
  })).toBeOK();
  await expect(await page.request.post(`${path}/maintenance`, {
    data: {
      kind: "service",
      title: "Замена масла ДВС",
      intervalKm: 10000,
      lastDoneOdometerKm: 55000,
      dueDate: "2026-08-10",
      expectedAmountKopecks: 1200000,
      zones: ["engine"],
    },
  })).toBeOK();
  await expect(await page.request.post(`${path}/issues`, {
    data: { title: "Скрип задних колодок", severity: "medium", zones: ["brakes"] },
  })).toBeOK();
  await expect(await page.request.post(`${path}/service-logs`, {
    data: {
      kind: "repair",
      title: "Замена передних колодок",
      doneDate: "2026-05-10",
      odometerKm: 63500,
      amountKopecks: 950000,
      comment: "Секретная заметка владельца",
      zones: ["brakes"],
    },
  })).toBeOK();
  await expect(await page.request.post(`${path}/expenses`, {
    data: {
      category: "service",
      amountKopecks: 450000,
      date: "2026-06-05",
      comment: "Диагностика ходовой",
    },
  })).toBeOK();

  const lazyRequests: string[] = [];
  const bmwRequests: string[] = [];
  page.on("request", (req) => {
    if (/\/service-map$|BmwXray-/.test(req.url())) lazyRequests.push(req.url());
    if (/BmwXray-|bmw-g30-/.test(req.url())) bmwRequests.push(req.url());
  });

  // Pillar 1: Car Hero Overview — stale odometer 1-tap refresh, next event, 8-subsystem summary with distinct no_data, zero extra overview requests
  await page.goto("/");
  const home = page.getByRole("tabpanel", { name: "Авто", exact: true });
  await expect(home.getByRole("button", { name: /^Пробег/ })).toBeVisible();
  expect(lazyRequests).toEqual([]);
  await openCarTab(page);
  const card = page.getByRole("region", { name: "Карточка автомобиля" });
  await expect(card.getByText(/Цифровая модель по вашим записям/)).toBeVisible();
  await expect(card.getByRole("button", { name: "Обновить пробег", exact: true })).toBeVisible();
  await expect(card.getByRole("button", { name: /Скрип задних колодок/ })).toBeVisible();

  const subsystems = card.getByRole("group", { name: "Узлы автомобиля" });
  await expect(subsystems.getByRole("button")).toHaveCount(8);
  await expect(subsystems.getByRole("button", { name: /Тормоза/ })).toHaveAttribute("data-status", "urgent");
  await expect(subsystems.getByRole("button", { name: /Колёса/ })).toHaveAttribute("data-status", "no_data");
  expect(lazyRequests).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);

  // 1-tap stale-odometer refresh unlocks HealthIndex score + expandable factor breakdown
  await card.getByRole("button", { name: "Обновить пробег", exact: true }).click();
  const carDialog = page.getByRole("dialog", { name: "Автомобиль" });
  await carDialog.getByLabel("Текущий пробег в километрах").fill("64500");
  await carDialog.getByRole("button", { name: "Обновить", exact: true }).click();
  await carDialog.getByRole("button", { name: page.viewportSize()!.width < 768 ? "Закрыть без сохранения" : "Готово", exact: true }).click();
  await expect(carDialog).toBeHidden();

  const healthBtn = card.getByRole("button", { name: /Индекс здоровья/ });
  await expect(healthBtn).toContainText("65/100");
  await healthBtn.click();
  await expect(healthBtn).toHaveAttribute("aria-expanded", "true");
  await expect(card.getByText("−15")).toBeVisible();
  await expect(card.getByText("−20")).toBeVisible();

  // Pillar 2: Tapping subsystem on Hero opens non-BMW adaptive List-Detail hub (no 3D/BMW assets) with summary + quick triage
  await subsystems.getByRole("button", { name: /Тормоза/ }).click();
  const map = card.getByRole("region", { name: "История по узлам" });
  const diagram = map.getByRole("group", { name: "Карта систем автомобиля" });
  await expect(diagram.getByRole("button", { name: "Тормоза" })).toHaveAttribute("aria-pressed", "true");
  await map.getByRole("button", { name: "Все узлы списком" }).click();
  await expect(map.getByRole("group", { name: "Список узлов" })).toBeVisible();
  await expect(map.getByRole("button", { name: "3D-рентген" })).toHaveCount(0);
  await expect(map.getByRole("heading", { name: "Тормоза", exact: true })).toBeVisible();
  const summary = map.getByRole("region", { name: "Сводка по узлу Тормоза" });
  await expect(summary).toContainText("Замена передних колодок");
  await expect(summary).toContainText("Открытая проблема");
  await expect(map.getByRole("article", { name: "Скрип задних колодок" })).toBeVisible();
  await expect(map.getByRole("button", { name: /Без узла/ })).toBeVisible();
  expect(bmwRequests).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);

  // Pillar 3: Unified Cost Screen (Realized TCO + 3/6/12-month LCCA Reserve)
  await openAnalytics(page);
  await chooseCostMode(page, "ownership");
  await expect(page.getByText("Стоимость владения за месяц", { exact: true })).toBeVisible();
  await expect(page.getByText(/Резерв на плановое ТО/)).toBeVisible();
  const horizon = page.getByRole("group", { name: "Период резерва ТО" });
  await expect(horizon.getByRole("button", { name: "3 мес" })).toBeVisible();
  await horizon.getByRole("button", { name: "12 мес" }).click();
  await expect(horizon.getByRole("button", { name: "12 мес" })).toHaveAttribute("aria-pressed", "true");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);

  // Pillar 4: Unified Resale Screen (Digital Product Passport + server-side redaction)
  await openCarTab(page);
  await card.getByRole("button", { name: "Открыть паспорт автомобиля" }).click();
  await expect(page.getByRole("heading", { name: "Сервисная книжка" })).toBeVisible();
  await expect(page.getByText(/Серверная защита приватности/)).toBeVisible();
  await expect(page.getByText("U5Y••••••••••3456")).toBeVisible();
  await expect(page.getByRole("region", { name: "Паспорт машины" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Передать автомобиль", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Скопировать выбранные записи истории" })).toBeVisible();

  await page.getByRole("button", { name: "Поделиться ссылкой на досье" }).click();
  const dossierUrl = await page.getByRole("textbox", { name: "Ссылка на досье" }).inputValue();
  const token = new URL(dossierUrl).hash.slice(1);
  const dossierRes = await request.get("/api/v1/dossier", { headers: { "X-Dossier-Token": token } });
  await expect(dossierRes).toBeOK();
  const dossierHtml = await dossierRes.text();
  expect(dossierHtml).toContain("Замена передних колодок");
  expect(dossierHtml).toContain("U5Y••••••••••3456");
  expect(dossierHtml).not.toContain("U5YPH81ADKL123456");
  expect(dossierHtml).not.toContain("В 777 ОР 77");
  expect(dossierHtml).not.toContain("Секретная заметка владельца");
  expect(dossierHtml).not.toContain("₽");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);
});
