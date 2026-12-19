import { readFile } from "node:fs/promises";
import { loginWithCar } from "./fixtures/seed-car.ts";
import { expect, test } from "./garage.ts";

test("итоги машины за месяц и год можно скачать и отправить без личных полей", async ({ page }, testInfo) => {
  await page.clock.setFixedTime(new Date("2024-02-22T12:00:00Z"));
  await page.route("https://telegram.org/**", (route) => route.abort());
  await page.addInitScript(() => {
    window.Telegram = { WebApp: {
      initData: "", version: "8.0", platform: "ios", ready() {}, expand() {},
      openTelegramLink(url) { document.documentElement.dataset.telegram = url; },
    } };
    Object.defineProperties(navigator, {
      canShare: { value: ({ files }: ShareData) => files?.[0]?.type === "image/png" },
      share: { value: async ({ files }: ShareData) => {
        const file = files![0]!;
        const bytes = await file.arrayBuffer();
        const hash = await crypto.subtle.digest("SHA-256", bytes);
        document.documentElement.dataset.shared = Array.from(new Uint8Array(hash)).join(",");
      } },
    });
  });
  const path = await loginWithCar(page.request, 805201);
  await expect(await page.request.patch(path, { data: { name: "BMW", plate: "А123БВ77" } })).toBeOK();
  for (const data of [
    { category: "wash", date: "2024-01-05", amountKopecks: 90000, comment: "Личный адрес" },
    { category: "fuel", date: "2024-02-01", amountKopecks: 250050, liters: 42.5, odometerKm: 50000 },
    { category: "service", date: "2024-02-22", amountKopecks: 100000, odometerKm: 68420 },
  ]) {
    await expect(await page.request.post(`${path}/expenses`, { data })).toBeOK();
  }
  await page.goto("/?campaign=private#secret");
  await page.getByRole("tab", { name: "Расходы", exact: true }).click();
  await page.getByRole("button", { name: "Аналитика", exact: true }).click();
  const open = page.getByRole("button", { name: /Карточка итогов/ });
  const sheet = page.getByRole("dialog", { name: "Итоги" });
  const image = sheet.getByRole("img");
  await open.press("Enter");
  await expect(image).toHaveAccessibleName(/BMW · Февраль 2024.*0 моек.*3\s500,50/);
  await page.keyboard.press("Escape");
  await expect(open).toBeFocused();

  const periods = page.getByRole("group", { name: "Период сводки" });
  await periods.getByRole("button", { name: "Год", exact: true }).click();
  await open.click();
  await expect(image).toHaveAccessibleName(/BMW в 2024 году.*18\s420\sкм.*1 мойка.*1 визит.*4\s400,50/);
  if (testInfo.project.use.reducedMotion === "reduce") {
    await expect(sheet.getByRole("button", { name: "Воспроизвести анимацию" })).toBeVisible();
  } else {
    const stop = sheet.getByRole("button", { name: "Остановить анимацию" });
    await stop.click();
  }
  expect(await sheet.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
  await expect(image.getByText("2024 год")).toBeInViewport({ ratio: 1 });

  const download = page.waitForEvent("download");
  await sheet.getByRole("link", { name: "Скачать PNG" }).click();
  const png = await download;
  expect(png.suggestedFilename()).toBe("checkin-2024.png");
  const bytes = await readFile(await png.path());
  expect(bytes.subarray(1, 4).toString()).toBe("PNG");
  expect([bytes.readUInt32BE(16), bytes.readUInt32BE(20)]).toEqual([1080, 1350]);
  await sheet.getByRole("button", { name: "Поделиться карточкой" }).click();
  const root = page.locator("html");
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  await expect(root).toHaveAttribute("data-shared", Array.from(new Uint8Array(hash)).join(","));

  await sheet.getByRole("link", { name: /текст в Telegram/ }).click();
  const link = new URL((await root.getAttribute("data-telegram"))!);
  expect(link.origin + link.pathname).toBe("https://t.me/share/url");
  expect(link.searchParams.get("url")).toBe(new URL("/", page.url()).href);
  expect(link.searchParams.get("text")).toBe(await image.getAttribute("aria-label"));
  expect(link.searchParams.get("text")).not.toMatch(/А123БВ77|Личный адрес|private|secret/);
  await sheet.getByRole("button", { name: "Закрыть" }).click();
  await periods.getByRole("button", { name: "Всё время" }).click();
  await expect(open).toHaveCount(0);
});

test("при недоступном PNG остаётся текст, пустой месяц нельзя отправить", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2024-02-22T12:00:00Z"));
  await page.route("https://telegram.org/**", (route) => route.abort());
  await page.addInitScript(() => {
    HTMLCanvasElement.prototype.toBlob = (callback) => callback(null);
  });
  const path = await loginWithCar(page.request, 805202);
  await expect(await page.request.post(`${path}/service-logs`, {
    data: { kind: "repair", title: "Работа по гарантии", doneDate: "2024-02-10" },
  })).toBeOK();
  await page.goto("/");
  await page.getByRole("tab", { name: "Расходы", exact: true }).click();
  await page.getByRole("button", { name: "Аналитика", exact: true }).click();
  const open = page.getByRole("button", { name: /Карточка итогов/ });
  await open.click();
  const sheet = page.getByRole("dialog", { name: "Итоги" });
  await expect(sheet.getByRole("alert")).toContainText("Не удалось создать изображение");
  await expect(sheet).toContainText("1 визит в сервис");
  await expect(sheet).not.toContainText("экватора");
  await expect(sheet.getByRole("link", { name: /текст в Telegram/ })).toHaveAttribute("href", /^https:\/\/t\.me\/share\/url\?/);
  await expect(sheet.getByRole("link", { name: "Скачать PNG" })).toHaveCount(0);
  await sheet.getByRole("button", { name: "Закрыть" }).click();
  await page.getByRole("button", { name: "Предыдущий месяц" }).click();
  await expect(page.getByRole("region", { name: "Категории", exact: true })).toContainText("За месяц нет расходов");
  await expect(open).toHaveCount(0);
});

test("экспорт использует фото машины, а скрытие убирает его из файла", async ({ page }, testInfo) => {
  await page.route("https://telegram.org/**", (route) => route.abort());
  const path = await loginWithCar(page.request, 805203);
  const marker = await page.evaluate(() => {
    const canvas = Object.assign(document.createElement("canvas"), { width: 150, height: 300 });
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "#00ccff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = "#ff00dd";
    ctx.fillRect(0, 0, canvas.width, 100);
    return canvas.toDataURL().split(",")[1]!;
  });
  await expect(await page.request.post(`${path}/photo`, {
    multipart: { file: { name: "private.png", mimeType: "image/png", buffer: Buffer.from(marker, "base64") } },
  })).toBeOK();
  await expect(await page.request.patch(path, { data: { photoFocalY: 0 } })).toBeOK();
  await expect(await page.request.post(`${path}/expenses`, { data: { category: "wash", amountKopecks: 25000 } })).toBeOK();
  await page.goto("/");
  const photo = page.locator(".hero-cover img.car-hero-img");
  await expect(photo).toHaveCSS("object-fit", "cover");
  await expect(photo).toHaveCSS("object-position", "50% 0%");
  await page.getByRole("tab", { name: "Расходы", exact: true }).click();
  await page.getByRole("button", { name: "Аналитика", exact: true }).click();
  await page.getByRole("button", { name: /Карточка итогов/ }).click();
  const sheet = page.getByRole("dialog", { name: "Итоги" });
  const exportedPixel = () => sheet.getByRole("link", { name: "Скачать PNG" }).evaluate(async (link: HTMLAnchorElement) => {
    const image = new Image();
    image.src = link.href;
    await image.decode();
    const ctx = document.createElement("canvas").getContext("2d")!;
    ctx.drawImage(image, -540, -300);
    return Array.from(ctx.getImageData(0, 0, 1, 1).data);
  });
  // WebKit may round one color channel by a level during the PNG round trip.
  const isPhotoMarker = (pixel: number[]) =>
    [0, 204, 255, 255].every((channel, i) => Math.abs(pixel[i]! - channel) <= 1);
  expect(isPhotoMarker(await exportedPixel())).toBe(true);
  await sheet.getByRole("button", { name: "Без фото" }).click();
  expect(isPhotoMarker(await exportedPixel())).toBe(false);
  if (await page.evaluate(() => !!window.MediaRecorder?.isTypeSupported && !!HTMLCanvasElement.prototype.captureStream &&
    ["video/mp4", "video/webm"].some((mime) => MediaRecorder.isTypeSupported(mime)))) {
    await sheet.getByRole("button", { name: "Создать видео" }).click();
    const video = sheet.getByRole("link", { name: "Скачать видео" });
    await expect(video).toBeVisible({ timeout: 20000 });
    const save = page.waitForEvent("download");
    await video.click();
    const clip = await save;
    expect(clip.suggestedFilename()).toMatch(/\.(mp4|webm)$/);
    await clip.saveAs(testInfo.outputPath(clip.suggestedFilename()));
    await sheet.getByRole("button", { name: "Вернуться к PNG" }).click();
    expect(isPhotoMarker(await exportedPixel())).toBe(false);
  }
  await sheet.getByRole("button", { name: "С фото", exact: true }).click();
  expect(isPhotoMarker(await exportedPixel())).toBe(true);
});
