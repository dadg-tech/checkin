import { readFile } from "node:fs/promises";
import { expect, getActiveCar, openServiceSection, test } from "./garage.ts";

// Half a second of 8-bit mono PCM so both the authenticated player and the
// downloaded document can be checked without an external fixture or codec.
function recording() {
  const data = Buffer.alloc(4044, 128);
  data.write("RIFF", 0);
  data.writeUInt32LE(data.length - 8, 4);
  data.write("WAVEfmt ", 8);
  data.writeUInt32LE(16, 16);
  data.writeUInt16LE(1, 20);
  data.writeUInt16LE(1, 22);
  data.writeUInt32LE(8000, 24);
  data.writeUInt32LE(8000, 28);
  data.writeUInt16LE(1, 32);
  data.writeUInt16LE(8, 34);
  data.write("data", 36);
  data.writeUInt32LE(data.length - 44, 40);
  return { name: "sound.wav", mimeType: "audio/wav", buffer: data };
}

test("дневник из Telegram, запись звука и автономная сводка для СТО", async ({ page, browser, browserName }) => {
  await page.route("https://telegram.org/**", (route) => route.abort());
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId: 743210052 } })).toBeOK();
  const { path, car } = await getActiveCar(page.request);
  await expect(await page.request.post(`${path}/odometer`, { data: { odometerKm: 84720 } })).toBeOK();
  await page.goto(`/?tab=maintenance&symptoms=1&car=${car.id}`);
  const sheet = page.getByRole("dialog");
  await expect(sheet).toHaveAccessibleName("Симптомы");
  const note = "Стук на холодную при 2–3 тыс. оборотов";
  await sheet.getByRole("button", { name: "Добавить запись" }).click();
  const save = sheet.getByRole("button", { name: "Сохранить" });
  await expect(save).toBeDisabled();
  await sheet.getByLabel("Что происходит и когда").fill(note);
  const picker = sheet.getByLabel("Фото, аудио или видео");
  await expect(picker).toHaveAccessibleName("Фото, аудио или видео до 10 МБ · необязательно");
  await expect(sheet).not.toContainText("Фото или запись необязательны.");
  // WebKit uses Option+Tab to include non-text controls in keyboard navigation.
  await page.keyboard.press(browserName === "webkit" ? "Alt+Tab" : "Tab");
  await expect(picker).toBeFocused();
  await picker.setInputFiles(recording());
  await expect(sheet.getByText("sound.wav")).toBeVisible();
  await sheet.getByRole("button", { name: "Убрать файл" }).click();
  await expect(picker).toBeFocused();
  await expect(sheet.getByText("sound.wav")).toHaveCount(0);
  await picker.setInputFiles(recording());
  await save.click();
  await expect(sheet.getByText(note)).toBeVisible();
  await expect(sheet.getByRole("article")).toContainText("84 720 км");
  expect(await sheet.locator(".sheet-body").evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  const audio = sheet.locator("audio");
  await audio.evaluate((el: HTMLAudioElement) => el.load());
  await expect.poll(() => audio.evaluate((el: HTMLAudioElement) => el.duration)).toBeCloseTo(0.5);
  await sheet.getByRole("button", { name: "+ Запись" }).click();
  await sheet.getByLabel("Что происходит и когда").fill("Щелчки <справа> & вибрация");
  await save.click();
  await expect(sheet.getByRole("article")).toHaveCount(2);
  const download = page.waitForEvent("download");
  await sheet.getByRole("link", { name: "Скачать сводку для СТО" }).click();
  const file = await download;
  expect(file.suggestedFilename()).toBe("checkin-sto.html");
  const html = await readFile(await file.path(), "utf8");
  expect(html).not.toContain("/api/");
  const offline = await browser.newPage({ offline: true });
  await offline.setContent(html);
  await expect(offline.getByRole("article")).toHaveCount(2);
  await expect(offline.getByText(note)).toBeVisible();
  await expect(offline.getByText("Щелчки <справа> & вибрация")).toBeVisible();
  const embedded = offline.locator("audio");
  await embedded.evaluate((el: HTMLAudioElement) => el.load());
  await expect.poll(() => embedded.evaluate((el: HTMLAudioElement) => el.duration)).toBeCloseTo(0.5);
  await offline.close();

  await page.keyboard.press("Escape");
  await openServiceSection(page, "Проблемы");
  const open = page.getByRole("button", { name: /Дневник симптомов/ });
  await open.press("Enter");
  const entry = sheet.getByRole("article").filter({ hasText: note });
  await entry.getByRole("button", { name: /Удалить запись/ }).click();
  await entry.getByRole("button", { name: "Удалить", exact: true }).click();
  await expect(sheet.getByRole("article")).toHaveCount(1);
  await expect(sheet.locator("audio")).toHaveCount(0);
  await sheet.getByRole("button", { name: "Закрыть" }).click();
  await expect(open).toBeFocused();
});

test("после потери ответа дневник показывает сохранённую запись и предупреждает о правках", async ({ page }) => {
  await page.route("https://telegram.org/**", (route) => route.abort());
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId: 743210053 } })).toBeOK();
  const { path, car } = await getActiveCar(page.request);
  await page.goto(`/?tab=maintenance&symptoms=1&car=${car.id}`);
  const sheet = page.getByRole("dialog");
  await sheet.getByRole("button", { name: "Добавить запись" }).click();
  const field = sheet.getByLabel("Что происходит и когда");
  const save = sheet.getByRole("button", { name: "Сохранить" });
  await field.fill("Гул на повороте");
  await sheet.getByLabel("Фото, аудио или видео").setInputFiles(recording());
  // Let the browser send the original file. Replaying a multipart request
  // through route.fetch() drops the file bytes in WebKit.
  await page.evaluate((endpoint) => {
    const original = window.fetch;
    window.fetch = async (input, options) => {
      const response = await original(input, options);
      if (options?.method === "POST" && new URL(response.url).pathname === endpoint && response.status === 201) {
        window.fetch = original;
        throw new TypeError("Connection reset");
      }
      return response;
    };
  }, `${path}/symptoms`);
  await save.click();
  await expect(sheet.getByRole("alert")).toContainText("Нет связи с сервером");
  await field.fill("Гул на левом повороте");
  await sheet.getByRole("button", { name: "Повторить исходную запись" }).click();
  await expect(sheet.getByRole("alert")).toContainText("Предыдущая запись уже сохранена");
  await expect(field).toHaveValue("Гул на левом повороте");
  await expect(sheet.getByRole("button", { name: "Сохранить отдельной записью" })).toBeVisible();
  await sheet.getByRole("button", { name: "Отмена" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Не сохранять" }).click();
  await expect(sheet.getByRole("article")).toHaveCount(1);
  await expect(sheet.getByRole("article")).toContainText("Гул на повороте");
  await expect(sheet.locator("audio")).toHaveCount(1);
});
