import { expect, getActiveCar, openCompactMore, openServiceSection, test } from "./garage.ts";
import type { WarrantyListResponse } from "../../shared/types.ts";

test("гарантии на работу и запчасть делят чек и сохраняются после перезагрузки", async ({ page }) => {
  await page.route("https://telegram.org/**", (route) => route.abort());
  await page.goto("/");
  await page.getByRole("button", { name: "Открыть демогараж" }).click();
  const maintenance = page.getByRole("tab", { name: "Сервис", exact: true });
  await expect(maintenance).toBeVisible();
  await openServiceSection(page, "История");
  const { path } = await getActiveCar(page.request);
  const service = await page.request.post(`${path}/service-logs`, {
    data: { title: "Рулевая рейка", kind: "repair", doneDate: "2024-08-31", odometerKm: 42100 },
  });
  await expect(service).toBeOK();
  const { log } = await service.json();
  await openServiceSection(page, "История");
  const vault = page.getByRole("region", { name: "Гарантии", exact: true });
  await vault.getByRole("button", { name: "Добавить гарантию" }).click();
  await vault.getByRole("button", { name: /Рулевая рейка/ }).first().click();
  await vault.getByLabel("Срок, мес.").fill("6");
  await vault.getByLabel("Лимит, км").fill("10000");
  await expect(vault.getByLabel("Пробег в начале, км")).toHaveValue("42100");
  await vault.locator("input[type=file]").setInputFiles({
    name: "order.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4\nreceipt"),
  });
  await expect(vault.getByText("order.pdf")).toBeVisible();
  await vault.getByRole("button", { name: "Сохранить гарантию" }).press("Enter");
  const rack = vault.getByRole("button", { name: /Рулевая рейка/ });
  await expect(rack).toContainText(/28 фев 2025 или 52\s100\sкм/);
  await expect(rack).toContainText("Истекла");
  const repair = page.getByRole("region", { name: "История ремонтов и ТО" }).getByRole("button", { name: /Рулевая рейка/ });
  await expect(repair).toContainText("Файлы · 1");
  await expect(repair).toContainText("Гарантия истекла");
  await repair.click();
  const sheet = page.getByRole("dialog", { name: "Ремонт" });
  await sheet.getByRole("button", { name: "Добавить гарантию" }).click();
  await sheet.getByLabel("Запчасть или работа").fill("Установка");
  await sheet.getByLabel("Срок, мес.").fill("12");
  await sheet.getByRole("button", { name: "Сохранить гарантию" }).click();
  await expect(sheet.getByRole("button", { name: /Установка/ })).toBeVisible();
  await sheet.getByRole("button", { name: "Готово" }).click();
  await expect(repair).toContainText("Гарантии · 2");
  await page.reload();
  await openServiceSection(page, "История");
  await vault.getByLabel("Поиск по гарантиям").fill("рейка");
  await expect(vault.getByText("Установка")).toHaveCount(0);
  await rack.click();
  const fileUrl = await vault.getByRole("link", { name: "order.pdf", exact: true }).getAttribute("href");
  expect(await (await page.request.get(fileUrl!)).text()).toContain("receipt");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);
  await vault.getByRole("button", { name: "Удалить гарантию" }).click();
  await expect(vault.getByLabel("Запчасть или работа")).toBeDisabled();
  await expect(vault.getByRole("button", { name: "Сохранить гарантию" })).toHaveCount(0);
  await vault.getByRole("button", { name: "Да, удалить" }).click();
  await expect(rack).toHaveCount(0);
  await expect(vault.getByText("Установка")).toBeVisible();
  const list: WarrantyListResponse = await (await page.request.get(`${path}/warranties`)).json();
  expect(list.items.filter((item) => "serviceLogId" in item && item.serviceLogId === log.id)).toHaveLength(1);
  await expect(await page.request.get(fileUrl!)).toBeOK();
});

test("гарантия в расходе не дублируется при потере ответа", async ({ page }) => {
  await page.route("https://telegram.org/**", (route) => route.abort());
  await page.goto("/");
  await page.getByRole("button", { name: "Открыть демогараж" }).click();
  await expect(page.getByRole("tab", { name: "Авто" })).toBeVisible();
  const { car, path } = await getActiveCar(page.request);
  const created = await page.request.post(`${path}/expenses`, {
    data: { category: "service", amountKopecks: 500000, date: "2025-10-31", comment: "АКБ" },
  });
  await expect(created).toBeOK();
  const { id } = await created.json();
  try {
    await page.goto(`/?car=${car.id}&expense=${id}&tab=journal`);
    const sheet = page.getByRole("dialog", { name: "Изменить расход" });
    await expect(sheet).toBeVisible();
    await openCompactMore(page);
    await sheet.getByRole("button", { name: "Добавить гарантию" }).click();
    await expect(sheet.getByLabel("Запчасть или работа")).toHaveValue("АКБ");
    await sheet.getByLabel("Срок, мес.").fill("24");
    await page.route(`**${path}/warranties/*`, async (route) => {
      expect((await route.fetch()).status()).toBe(204);
      await route.abort("connectionreset");
    }, { times: 1 });
    await sheet.getByLabel("Срок, мес.").press("Enter");
    await expect(sheet.getByRole("alert")).toBeVisible();
    await sheet.getByRole("button", { name: "Сохранить гарантию" }).click();
    const row = sheet.getByRole("button", { name: /АКБ.*31 окт 2027/ });
    await expect(row).toBeVisible();
    await row.click();
    await sheet.getByLabel("Срок, мес.").fill("36");
    await sheet.getByRole("button", { name: "Сохранить гарантию" }).click();
    await expect(sheet.getByRole("button", { name: /АКБ.*31 окт 2028/ })).toBeVisible();
    const list: WarrantyListResponse = await (await page.request.get(`${path}/warranties`)).json();
    expect(list.items.filter((item) => "expenseId" in item && item.expenseId === id)).toHaveLength(1);
  } finally {
    await page.request.delete(`${path}/expenses/${id}`);
  }
});

test("review attached service documents before creating a warranty", async ({ page }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId: 784109129 } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  const service = await page.request.post(path + "/service-logs", {
    data: { title: "Стартер", kind: "repair", doneDate: "2024-08-31", odometerKm: 42100 },
  });
  await expect(service).toBeOK();
  const { log } = await service.json();
  await expect(await page.request.post(path + "/attachments", {
    multipart: {
      serviceLogId: String(log.id),
      file: { name: "order.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4\nreceipt") },
    },
  })).toBeOK();
  await page.goto("/");
  await openServiceSection(page, "История");
  const vault = page.getByRole("region", { name: "Гарантии", exact: true });
  await vault.getByRole("button", { name: "Добавить гарантию" }).click();
  await vault.getByRole("button", { name: /Записи с файлами без гарантии/ }).click();
  await expect(vault.getByRole("button", { name: "Показать все записи" })).toBeVisible();
  await vault.getByRole("button", { name: /Стартер/ }).click();
  await expect(vault.getByText("order.pdf")).toBeVisible();
  await vault.getByLabel("Срок, мес.").fill("36");
  await vault.getByRole("button", { name: "Сохранить гарантию" }).click();
  await expect(vault.getByRole("button", { name: /Стартер/ })).toBeVisible();
  await vault.getByRole("button", { name: "Добавить гарантию" }).click();
  await expect(vault.locator(".warranty-choices").getByRole("button", { name: /Стартер/ })).toBeVisible();
  await expect(vault.getByRole("button", { name: /Записи с файлами без гарантии/ })).toHaveCount(0);
});
