import type { CreateServiceLogResponse, InstalledPart, PartCandidate } from "../../shared/types.ts";
import { expect, getActiveCar, openCarTab, test } from "./garage.ts";

test("карта → позиция → выбор → личный план → выполненная работа", async ({ page }) => {
  const vin = "WBA3B11000A123456";
  const observed: string[] = [];
  page.on("console", event => observed.push(event.text()));
  page.on("request", request => observed.push(request.url()));
  await page.route("https://telegram.org/**", route => route.abort());
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", { value: {
      writeText: async (value: string) => { document.body.dataset.copied = value; },
    } });
  });
  const telegramId = 783710000 + page.viewportSize()!.width;
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.put(path + "/onboarding", { data: { name: "BMW 320i", vin, odometerKm: 84000 } })).toBeOK();
  async function repair(title: string, doneDate: string, odometerKm?: number) {
    const response = await page.request.post(path + "/service-logs", { data: {
      kind: "repair", zones: ["brakes"], title, doneDate, odometerKm,
    } });
    await expect(response).toBeOK();
    return ((await response.json()) as CreateServiceLogResponse).log.id;
  }
  const first = await repair("Замена дисков", "2024-01-17", 48100);
  const next = await repair("Обслуживание тормозов", "2025-03-16", 61200);
  const last = await repair("Ремонт тормозов", "2026-03-21", 84000);
  const disk = { zone: "brakes", name: "Диск", axle: "front", side: "left", manufacturer: "Alto", sku: "00a-10 / B" };
  for (const [index, item] of [
    { ...disk, sku: "007-X", serviceLogId: first },
    { ...disk, serviceLogId: next },
    { ...disk, side: "right", sku: "RIGHT-1", serviceLogId: next },
  ].entries()) {
    await expect(await page.request.put(path + "/parts/12345678-1234-4321-8123-123456789ab" + index, {
      data: { ...item, purchaseUrl: "", amountKopecks: null },
    })).toBeOK();
  }
  const dialog = page.getByRole("dialog", { name: "Детали и артикулы" });
  const left = dialog.getByRole("article").filter({ hasText: "слева" });
  const button = (name: string) => dialog.getByRole("button", { name, exact: true });
  const capture = async (_name: string) => {
    expect(await dialog.locator(".sheet-body").evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  };
  // Hold the initial empty list until the owner has saved from history.
  let releasePlan!: () => void;
  const delayedPlan = new Promise<void>(resolve => { releasePlan = resolve; });
  await page.route("**" + path + "/parts-plan", async route => {
    await delayedPlan;
    await route.fulfill({ json: { items: [] } });
  }, { times: 1 });
  await page.goto("/");
  await openCarTab(page);
  await page.getByRole("group", { name: "Вид автомобиля" }).getByRole("button", { name: "Карта", exact: true }).click();
  await page.getByRole("group", { name: "Карта узлов BMW" }).getByRole("button", { name: "Тормоза", exact: true }).click();
  await page.getByRole("region", { name: "История по узлам" }).getByRole("button", { name: "Детали и артикулы" }).click();
  await expect(dialog.getByLabel("Узел автомобиля")).toHaveValue("brakes");
  await expect(dialog.getByRole("article")).toHaveCount(2);
  await expect(left).toContainText("00a-10 / B");
  await capture("positions");
  await left.getByRole("button", { name: "Подобрать деталь" }).click();
  const history = dialog.getByRole("region", { name: "Ставили на эту машину" });
  await expect(history.getByRole("article")).toHaveCount(2);
  await expect(dialog).toContainText("BMW 320i · Тормоза");
  await expect(dialog).not.toContainText("RIGHT-1");
  await expect(history).toContainText(/До замены 13\s?100\sкм/);
  await expect(history).toContainText(/После установки 22\s?800\sкм/);
  await expect(dialog.getByText("Источник не подключён")).toHaveCount(0);
  await expect(dialog.getByRole("searchbox")).toHaveCount(0);
  await expect(dialog.getByRole("link", { name: "Открыть каталог Autodoc ↗" }))
    .toHaveAttribute("href", "https://www.autodoc.ru/catalogs/original");
  await capture("fitment");
  await history.getByRole("article").first().evaluate(el => el.scrollIntoView({ block: "start" }));
  await capture("history");
  const latest = history.getByRole("article").first();
  await expect(latest.getByRole("link", { name: "Autodoc ↗" }))
    .toHaveAttribute("href", "https://www.autodoc.ru/price?article=00a-10+%2F+B&brand=Alto");
  await latest.getByRole("button", { name: "Скопировать артикул" }).click();
  await expect(page.locator("body")).toHaveAttribute("data-copied", disk.sku);
  await latest.getByRole("button", { name: "В план покупки" }).click();
  await expect(dialog).toContainText("Деталь в плане покупки");
  releasePlan();
  await expect(dialog).toContainText("Совместимость не проверена");
  await capture("plan");
  await expect(button("К подбору")).toBeHidden();
  await dialog.getByText("Действия с вариантом", { exact: true }).click();
  await button("К подбору").click();
  await expect(button("Уже в плане")).toBeDisabled();
  await button("Добавить вручную").click();
  await dialog.getByLabel("Артикул", { exact: true }).fill(disk.sku);
  await dialog.getByLabel("Производитель").fill("Boreal");
  await expect(history.getByRole("article")).toHaveCount(2);
  await expect(dialog.locator("form").getByRole("link", { name: "Autodoc ↗" }))
    .toHaveAttribute("href", "https://www.autodoc.ru/price?article=00a-10+%2F+B&brand=Boreal");
  await button("Сохранить в план").click();
  const position = dialog.getByRole("article");
  const variants = position.locator(".part-plan-variant");
  await expect(position).toHaveCount(1);
  await expect(variants).toHaveCount(2);
  const plan: { items: PartCandidate[] } = await (await page.request.get(path + "/parts-plan")).json();
  expect(plan.items.map(p => [p.manufacturer, p.sku])).toEqual([["Boreal", disk.sku], ["Alto", disk.sku]]);
  expect((await (await page.request.get(path + "/parts")).json()).items).toHaveLength(3);
  await page.reload();
  await openCarTab(page);
  await page.getByRole("button", { name: "Детали и артикулы" }).first().click();
  await button("План покупки · 2").click();
  await variants.filter({ hasText: "Boreal" }).getByText("Действия с вариантом", { exact: true }).click();
  await variants.filter({ hasText: "Boreal" }).getByRole("button", { name: "Убрать из плана" }).click();
  await button("Да, убрать").click();
  await expect(variants).toHaveCount(1);
  await expect(variants).toContainText("Alto");
  await button("Привязать к работе").click();
  await expect(dialog.getByLabel("Производитель")).toHaveValue("Alto");
  await expect(dialog.getByLabel("Артикул", { exact: true })).toHaveValue(disk.sku);
  await dialog.getByLabel("Выполненная работа").selectOption(String(last));
  await dialog.getByLabel("Выполненная работа").evaluate(el => el.scrollIntoView({ block: "center" }));
  await capture("install");
  await button("Сохранить деталь").click();
  await expect(left).toContainText(/После установки 0\sкм/);
  const saved: { items: InstalledPart[] } = await (await page.request.get(path + "/parts")).json();
  expect(saved.items).toHaveLength(4);
  expect(saved.items[0]).toMatchObject({ ...disk, serviceLogId: last, amountKopecks: null });
  expect(await (await page.request.get(path + "/summary?month=2026-03")).json()).toMatchObject({ entryCount: 0, totalKopecks: 0 });
  await left.getByRole("button", { name: "Подобрать деталь" }).click();
  await history.getByRole("button", { name: /Работа «Замена дисков»/ }).click();
  await expect(page.getByRole("dialog", { name: "Ремонт" })).toContainText("Замена дисков");
  expect(observed.join("\n")).not.toContain(vin);
});

test("подбор с нуля и повтор после потери ответа сохраняют один вариант без установки", async ({ page }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  const telegramId = 783720000 + page.viewportSize()!.width;
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.put(path + "/onboarding", { data: { name: "BMW 320i" } })).toBeOK();
  await page.goto("/");
  await openCarTab(page);
  await page.getByRole("button", { name: "Детали и артикулы" }).click();
  const dialog = page.getByRole("dialog", { name: "Детали и артикулы" });
  await dialog.getByRole("button", { name: "План покупки", exact: true }).click();
  await dialog.getByRole("button", { name: "Запланировать покупку" }).click();
  await dialog.getByRole("combobox", { name: "Узел", exact: true }).selectOption("front");
  await dialog.getByLabel("Деталь и положение").fill("Рычаг");
  await dialog.getByRole("combobox", { name: "Сторона" }).selectOption("right");
  await expect(dialog.getByRole("combobox", { name: "Ось" }).locator("option[value=rear]")).toBeDisabled();
  await dialog.getByRole("button", { name: "Подобрать деталь" }).click();
  await expect(dialog).toContainText("Установок для этой позиции пока нет");
  await dialog.getByRole("button", { name: "Добавить вручную" }).click();
  await dialog.getByLabel("Артикул", { exact: true }).fill("001-X");
  await dialog.getByLabel("Ссылка на товар").fill("https://shop.example/001-X");
  await page.route("**" + path + "/parts-plan/*", async route => {
    expect((await route.fetch()).status()).toBe(204);
    await route.abort();
  }, { times: 1 });
  const save = dialog.getByRole("button", { name: "Сохранить в план" });
  await save.click();
  await expect(dialog.getByRole("alert")).toBeVisible();
  await save.click();
  await expect(dialog.getByRole("article")).toHaveCount(1);
  await expect(dialog).toContainText("Рычаг · справа");
  await expect(dialog.getByRole("link", { name: "К товару" })).toHaveAttribute("href", "https://shop.example/001-X");
  expect(await (await page.request.get(path + "/parts")).json()).toEqual({ items: [] });
});
