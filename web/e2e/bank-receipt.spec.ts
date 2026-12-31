import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Page } from "@playwright/test";
import type { BankItem, Expense } from "../../shared/types.ts";
import { expect, expenseAmount, getActiveCar, installTelegramBackButton, openCompactMore, openExpense, openQuickActions, test } from "./garage.ts";

const receipt = fileURLToPath(new URL("../../server/internal/receipts/testdata/qr_receipt.jpg", import.meta.url));
const purchase: BankItem = {
  bank: "sber", date: "2026-12-10", time: "17:34", amountKopecks: 123456,
  merchant: "Автомойка", category: "wash", fingerprint: "1".repeat(64),
};

async function openGarage(page: Page, telegramId: number) {
  await page.route("https://telegram.org/**", (route) => route.abort());
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
  return getActiveCar(page.request);
}

async function importPurchase(page: Page, path: string, item: BankItem) {
  await expect(await page.request.post(path + "/bank-imports", {
    headers: { "Idempotency-Key": item.bank }, data: { items: [item] },
  })).toBeOK();
}

async function receiptInput(page: Page) {
  await openExpense(page);
  await openCompactMore(page);
  return page.getByLabel("Выбрать файл", { exact: true });
}

async function expenses(page: Page, path: string): Promise<Expense[]> {
  const res = await page.request.get(path + "/expenses?month=2026-12");
  await expect(res).toBeOK();
  return (await res.json()).items;
}

test("чек прикрепляется к одной банковской покупке без дубля и без изменения записи", async ({ page }) => {
  const { path } = await openGarage(page, 743290011);
  await importPurchase(page, path, purchase);
  const expense = (await expenses(page, path))[0]!;
  await importPurchase(page, path, {
    ...purchase, bank: "notice", fingerprint: "2".repeat(64), linkExpenseId: expense.id,
  });
  const writes: string[] = [];
  page.on("request", (req) => {
    const url = new URL(req.url()).pathname;
    if (req.method() !== "GET" && !url.endsWith("/analytics/events")) writes.push(url);
  });
  await page.goto("/");
  await openQuickActions(page);
  await page.getByRole("button", { name: "Чек / Наряд" }).click();
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Кассовый чек" }).click();
  await (await chooser).setFiles(receipt);
  const match = page.getByRole("dialog", { name: "Похожий расход" });
  await expect(match.getByText(/Автомойка/)).toBeVisible();
  await expect(match.getByRole("button", { name: "Прикрепить чек и открыть" })).toHaveCount(1);
  expect(await match.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await match.getByRole("button", { name: "Прикрепить чек и открыть" }).click();
  const edit = page.getByRole("dialog", { name: "Изменить расход" });
  await openCompactMore(page);
  await expect(edit.getByLabel("Комментарий", { exact: true })).toHaveValue(expense.comment);
  await expect(edit.getByRole("button", { name: "Мойка", exact: true })).toHaveAttribute("aria-pressed", "true");
  const thumbnail = edit.getByRole("button", { name: "Открыть qr_receipt.jpg" }).first();
  await thumbnail.press("Enter");
  const preview = page.getByRole("dialog", { name: "qr_receipt.jpg" });
  const close = preview.getByRole("button", { name: "Закрыть" });
  const original = preview.getByRole("link", { name: "Скачать оригинал" });
  await expect(close).toBeFocused();
  await expect.poll(() => preview.getByRole("img").evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);
  await expect(original).toBeInViewport();
  await page.keyboard.press("Tab");
  await expect(original).toBeFocused();
  const download = page.waitForEvent("download");
  await original.press("Enter");
  const downloaded = await download;
  expect(downloaded.suggestedFilename()).toBe("qr_receipt.jpg");
  const attachment = await page.request.get((await original.getAttribute("href"))!);
  await expect(attachment).toBeOK();
  const bytes = readFileSync((await downloaded.path())!);
  expect(bytes).toEqual(await attachment.body());
  const exifMarker = Buffer.from("Exif\0\0");
  expect(readFileSync(receipt).includes(exifMarker)).toBe(true);
  expect(bytes.includes(exifMarker)).toBe(false);
  await page.keyboard.press("Escape");
  await expect(preview).toHaveCount(0);
  await expect(thumbnail).toBeFocused();
  expect(writes.filter((url) => url.startsWith(path))).toEqual([path + "/receipts/recognize", path + "/attachments"]);
  expect(await expenses(page, path)).toEqual([{ ...expense, attachmentCount: 1 }]);
});

test("кнопка назад закрывает просмотр чека и возвращает к записи", async ({ page }) => {
  await installTelegramBackButton(page);
  await page.route("https://telegram.org/**", (route) => route.abort());
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId: 743290015 } })).toBeOK();
  const { car, path } = await getActiveCar(page.request);
  const created = await page.request.post(`${path}/expenses`, {
    data: { date: "2026-12-10", amountKopecks: 100000, category: "wash", comment: "Мойка с чеком" },
  });
  await expect(created).toBeOK();
  const expense: Expense = await created.json();
  try {
    await expect(await page.request.post(`${path}/attachments`, {
      multipart: {
        expenseId: String(expense.id),
        file: { name: "qr_receipt.jpg", mimeType: "image/jpeg", buffer: readFileSync(receipt) },
      },
    })).toBeOK();
    await page.goto(`/?car=${car.id}&expense=${expense.id}&tab=journal`);
    const edit = page.getByRole("dialog", { name: "Изменить расход" });
    await expect(edit).toBeVisible();
    await openCompactMore(page);
    const thumbnail = edit.getByRole("button", { name: "Открыть qr_receipt.jpg" });
    const preview = page.getByRole("dialog", { name: "qr_receipt.jpg" });
    await thumbnail.press("Enter");
    await expect(preview).toBeVisible();
    await page.goBack();
    await expect(preview).toHaveCount(0);
    await expect(edit).toBeVisible();
    await expect(thumbnail).toBeFocused();

    await thumbnail.click();
    await expect(preview).toBeVisible();
    expect(await page.evaluate(() => window.Telegram?.WebApp?.BackButton?.isVisible)).toBe(true);
    await page.evaluate(() => window.dispatchEvent(new Event("telegram-back")));
    await expect(preview).toHaveCount(0);
    await expect(edit).toBeVisible();
    expect(await page.evaluate(() => window.Telegram?.WebApp?.BackButton?.isVisible)).toBe(true);
    await page.evaluate(() => window.dispatchEvent(new Event("telegram-back")));
    await expect(edit).toBeHidden();
  } finally {
    await page.request.delete(`${path}/expenses/${expense.id}`);
  }
});

test("при совпадении по итогу чека можно продолжить разбор отдельной покупки", async ({ page }) => {
  const { path } = await openGarage(page, 743290012);
  await importPurchase(page, path, purchase);
  await page.route("**/receipts/recognize", (route) => route.fulfill({ json: {
    date: purchase.date, amountKopecks: purchase.amountKopecks,
    items: [{ name: "Бензин", amountKopecks: 100000, category: "fuel" }, { name: "Кофе", amountKopecks: 23456, personal: true }],
  } }));
  await page.goto("/");
  await (await receiptInput(page)).setInputFiles(receipt);
  await page.getByRole("button", { name: "Продолжить с новым расходом" }).click();
  const split = page.getByRole("dialog", { name: "Разбор чека" });
  await expect(split.getByLabel("Учесть Бензин")).toBeChecked();
  await expect(split.getByLabel("Учесть Кофе")).not.toBeChecked();
  await expect(split.getByLabel("Дата расхода")).toHaveValue(purchase.date);
  expect(await expenses(page, path)).toMatchObject([{ attachmentCount: 0 }]);
  await split.getByRole("button", { name: "Сохранить" }).click();
  await expect(split).toBeHidden();
  await expect.poll(() => expenses(page, path)).toMatchObject([
    { comment: "Бензин", attachmentCount: 1, amountKopecks: 100000 },
    { comment: "Автомойка", attachmentCount: 0, amountKopecks: 123456 },
  ]);
});

test("PDF-выписка в поле чека остаётся на устройстве даже после переименования", async ({ page }) => {
  await openGarage(page, 743290013);
  const uploaded: string[] = [];
  page.on("request", (req) => {
    if (req.method() === "POST" && /\/(receipts\/recognize|estimates\/recognize|attachments|expenses)$/.test(req.url())) uploaded.push(req.url());
  });
  await page.goto("/");
  const statement = {
    name: "document.jpg", mimeType: "image/jpeg",
    buffer: readFileSync(new URL("./fixtures/bank-sber-debit.pdf", import.meta.url)),
  };
  await openQuickActions(page);
  await page.getByRole("button", { name: "Чек / Наряд" }).click();
  await page.getByLabel("Сумма платежа").fill("35000");
  await page.getByLabel("Файл заказ-наряда").setInputFiles(statement);
  await expect(page.getByText(/Это банковская выписка/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Убрать файл" })).toHaveCount(0);
  await page.getByRole("button", { name: "Закрыть", exact: true }).click();
  const discard = page.getByRole("alertdialog", { name: "Закрыть без сохранения?" });
  await discard.getByRole("button", { name: "Не сохранять" }).click();
  await expect(discard).toBeHidden();
  await (await receiptInput(page)).setInputFiles(statement);
  const form = page.getByRole("dialog", { name: "Новый расход" });
  await expect(form.getByText(/Это банковская выписка/)).toBeVisible();
  await expect(form.getByRole("button", { name: "Удалить", exact: true })).toHaveCount(0);
  await expect(expenseAmount(page)).toHaveValue("");
  expect(uploaded).toEqual([]);
});

test("сканер QR находит расход без банковской ссылки и сохраняет черновик при изменении записи", async ({ page }) => {
  const { path } = await openGarage(page, 743290014);
  const original = await page.request.post(path + "/expenses", { data: {
    date: purchase.date, amountKopecks: purchase.amountKopecks, category: "fuel", comment: "АЗС из чата",
  } });
  await expect(original).toBeOK();
  const { id }: Expense = await original.json();
  await page.addInitScript(() => {
    window.Telegram = {
      WebApp: {
        initData: "", version: "8.0", platform: "ios", ready() {}, expand() {},
        isVersionAtLeast: () => true,
        showScanQrPopup(_params, callback) {
          callback("t=20261210T1734&s=1234.56&fn=1234567890123456&i=42&fp=1234567890&n=1");
        },
      },
    };
  });
  await page.goto("/");
  const form = await openExpense(page);
  await openCompactMore(page);
  const note = form.getByLabel("Комментарий", { exact: true });
  await note.fill("Мой черновик");
  await form.getByRole("button", { name: "Сканировать QR чека" }).click();
  const match = page.getByRole("dialog", { name: "Похожий расход" });
  await expect(match.getByText(/АЗС из чата/)).toBeVisible();
  await expect(await page.request.patch(`${path}/expenses/${id}`, { data: { amountKopecks: 111111 } })).toBeOK();
  await match.getByRole("button", { name: "Открыть запись" }).click();
  await expect(match.getByRole("alert")).toContainText("Запись изменилась");
  await match.getByRole("button", { name: "Продолжить с новым расходом" }).click();
  await expect(note).toHaveValue("Мой черновик");
  await expect(expenseAmount(page)).toHaveValue("1234.56");
  expect(await expenses(page, path)).toMatchObject([{ amountKopecks: 111111, attachmentCount: 0 }]);
});
