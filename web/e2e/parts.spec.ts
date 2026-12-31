import type { CreateServiceLogResponse, InstalledPart } from "../../shared/types.ts";
import { expect, getActiveCar, openCarTab, test } from "./garage.ts";

test("из карты доступны артикулы, файлы и пробег сменивших друг друга комплектов", async ({ page }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  const telegramId = 783700000 + page.viewportSize()!.width;
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.put(path + "/onboarding", { data: { name: "BMW 320Li", odometerKm: 84000 } })).toBeOK();
  const response = await page.request.post(path + "/service-logs", { data: {
    kind: "repair", title: "Тормозная система", zones: ["brakes"], doneDate: "2024-01-17", odometerKm: 48100,
  } });
  await expect(response).toBeOK();
  const { log }: CreateServiceLogResponse = await response.json();

  const dialog = page.getByRole("dialog", { name: "Детали и артикулы" });
  async function openParts() {
    await page.goto("/");
    await openCarTab(page);
    await page.getByRole("group", { name: "Вид автомобиля" }).getByRole("button", { name: "Карта", exact: true }).click();
    await page.getByRole("group", { name: "Карта узлов BMW" }).getByRole("button", { name: "Тормоза", exact: true }).click();
    await page.getByRole("region", { name: "История по узлам" }).getByRole("button", { name: "Детали и артикулы" }).click();
    await expect(dialog.getByLabel("Узел автомобиля")).toHaveValue("brakes");
  }
  await openParts();
  const purchase = dialog.getByRole("button", { name: "Запланировать покупку" });
  await purchase.press("Enter");
  await expect(dialog.getByRole("heading", { name: "Подбор для новой позиции" })).toBeFocused();
  await dialog.getByRole("button", { name: "К позициям" }).press("Enter");
  await expect(purchase).toBeFocused();
  await dialog.getByRole("button", { name: "Записать установку" }).click();
  await dialog.getByLabel("Деталь и положение").fill("Суппорт");
  await page.keyboard.press("Escape");
  await page.getByRole("alertdialog").getByRole("button", { name: "Продолжить ввод" }).click();
  await expect(dialog.getByLabel("Деталь и положение")).toHaveValue("Суппорт");
  await dialog.getByRole("combobox", { name: "Сторона" }).selectOption("left");
  await dialog.getByRole("combobox", { name: "Ось" }).selectOption("front");
  await dialog.getByLabel("Выполненная работа").selectOption(String(log.id));
  await dialog.getByLabel("Артикул", { exact: true }).fill("ATE 100");
  await dialog.getByLabel("Цена детали").fill("4210,32");
  await dialog.getByLabel("Ссылка на товар").fill("https://shop.example/100");
  await dialog.getByRole("button", { name: "Сохранить деталь" }).click();
  await expect(dialog.getByRole("link", { name: /Купить снова/ })).toHaveAttribute("href", "https://shop.example/100");
  await dialog.getByRole("button", { name: "Гарантии и файлы" }).click();
  await dialog.locator("input[type=file]").first().setInputFiles({
    name: "parts.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4\nparts"),
  });
  await expect(dialog.getByText("parts.pdf", { exact: true })).toBeVisible();

  await dialog.getByRole("button", { name: "Следующая замена" }).click();
  await dialog.getByLabel("Выполненная работа").selectOption("new");
  await expect(dialog.getByLabel("Артикул", { exact: true })).toHaveValue("ATE 100");
  await dialog.getByLabel("Производитель").fill("Пример");
  await dialog.getByLabel("Артикул", { exact: true }).fill("00a-120");
  await dialog.getByRole("button", { name: "Перейти к визиту" }).click();
  const visit = page.getByRole("dialog", { name: "Визит на СТО" });
  await visit.getByLabel("Сумма платежа").fill("7000");
  await visit.getByLabel("Дата оплаты").fill("2025-03-16");
  await visit.getByRole("button", { name: "Сохранить", exact: true }).click();
  const side = visit.getByRole("combobox", { name: "Сторона" });
  const axle = visit.getByRole("combobox", { name: "Ось" });
  await expect(side).toHaveValue("left");
  await expect(axle).toHaveValue("front");
  await side.selectOption("right");
  await axle.selectOption("rear");
  await visit.getByLabel("Позиция из истории").selectOption({ index: 1 });
  await expect(side).toHaveValue("left");
  await expect(axle).toHaveValue("front");
  await expect(visit.getByLabel("Производитель")).toHaveValue("Пример");
  await expect(visit.getByLabel("Артикул", { exact: true })).toHaveValue("00a-120");
  await expect(visit.getByLabel("Ссылка на товар")).toHaveValue("");
  await visit.getByLabel("Ссылка на товар").fill("https://shop.example/old");
  await visit.getByLabel("Артикул", { exact: true }).fill("00a-121");
  await expect(visit.getByLabel("Ссылка на товар")).toHaveValue("");
  await visit.getByText("Деталь 1", { exact: true }).evaluate(el => el.parentElement?.scrollIntoView({ block: "start" }));
  expect(await visit.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await visit.getByLabel("Пробег при визите").fill("61200");
  await visit.getByRole("button", { name: "Подтвердить визит" }).click();
  await expect(visit.getByText("Визит проведён")).toBeVisible();

  await openParts();
  await expect(dialog).toContainText(/После установки 22\s?800\sкм/);
  await dialog.getByText(/Прошлые установки/).click();
  await expect(dialog.getByText(/До замены 13\s?100\sкм/)).toBeVisible();
  expect(await dialog.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  const items: { items: InstalledPart[] } = await (await page.request.get(path + "/parts")).json();
  expect(items.items.map(p => [p.sku, p.amountKopecks])).toEqual([["00a-121", null], ["ATE 100", 421032]]);
  expect(items.items[0]).toMatchObject({ name: "Суппорт", manufacturer: "Пример", side: "left", axle: "front", purchaseUrl: "" });
});
