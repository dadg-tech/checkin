import type { Page, Request } from "@playwright/test";
import { expect, getActiveCar, openProfile, test } from "./garage.ts";

const model = "LADA VESTA";
const vin = "XTAGFL110LY123456";
const plate = "А123ВС77";

async function syntheticSts(page: Page, columns = false) {
  return Buffer.from(await page.evaluate(async ({ model, vin, plate, columns }) => {
    const canvas = document.createElement("canvas");
    canvas.width = 1300;
    canvas.height = 880;
    const context = canvas.getContext("2d")!;
    context.fillStyle = "#ffe7ee";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.fillStyle = "#111";
    const fields = [
      ["Государственный регистрационный номер", plate],
      ["Идентификационный номер (VIN)", vin],
      ...(columns ? [["Марка", "LADA"], ["Модель", "VESTA"]] : [["Марка, модель", model]]),
      ["Год выпуска ТС", "2020"],
      ["Тип ТС", "Легковой"],
      ["Цвет", "белый"],
    ] as const;
    const title = "СВИДЕТЕЛЬСТВО О РЕГИСТРАЦИИ ТС";
    const font = columns ? "36px Arial" : "600 36px Manrope";
    await document.fonts.load(font, [title, ...fields.flat()].join(" "));
    context.font = font;
    context.fillText(title, 36, 75);
    for (const [index, [label, value]] of fields.entries()) {
      const y = 175 + 90 * index;
      context.fillText(columns ? label : `${label}: ${value}`, 36, y);
      if (columns) context.fillText(value, 795, y);
    }
    return canvas.toDataURL("image/png").split(",")[1]!;
  }, { model, vin, plate, columns }), "base64");
}

test("recognizes STS locally and sends only confirmed car fields", async ({ page, context }, testInfo) => {
  await context.route("https://telegram.org/**", (route) => route.abort());
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId: 806101 } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await page.goto("/");
  await page.getByRole("tab", { name: "Ещё", exact: true }).click();
  await page.getByRole("button", { name: /^Мои авто/ }).click();
  await page.getByRole("dialog", { name: "Автомобили", exact: true })
    .getByRole("button", { name: "Завершить настройку", exact: true }).click();
  const setup = page.getByRole("dialog");
  await setup.getByText("VIN и регистрация · необязательно", { exact: true }).click();
  const startScan = setup.getByRole("button", { name: "Заполнить по фото СТС" });
  await expect(startScan).toHaveAccessibleDescription(/никуда не отправляется/);
  const requests: Request[] = [];
  context.on("request", (request) => requests.push(request));

  const photo = await syntheticSts(page);
  const start = performance.now();
  await setup.getByLabel("Фото СТС", { exact: true }).setInputFiles({ name: "test-sts.png", mimeType: "image/png", buffer: photo });
  await expect(setup.getByLabel("Марка и модель из СТС")).toHaveValue(model, { timeout: 15_000 });
  testInfo.annotations.push({ type: "local-ocr-ms", description: String(Math.round(performance.now() - start)) });
  await expect(setup.getByLabel("VIN из СТС")).toHaveValue(vin);
  await expect(setup.getByLabel("Госномер из СТС")).toHaveValue(plate);
  await expect(setup.getByLabel("Марка и модель", { exact: true })).toBeEmpty();
  expect(await setup.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);

  await setup.getByLabel("Госномер из СТС").fill("А123ВС777");
  await setup.getByLabel("VIN из СТС").press("Enter");
  await expect(setup.getByRole("group", { name: "Проверьте данные из СТС" })).toBeVisible();
  await setup.getByRole("button", { name: "Подставить в форму" }).click();
  await expect(setup.getByLabel("Марка и модель", { exact: true })).toHaveValue(model);

  // Model and engine downloads, authenticated reads, and non-sensitive onboarding telemetry may run in the same window.
  const origin = new URL(page.url()).origin;
  expect(requests.filter((r) => {
    const url = new URL(r.url());
    const payload = decodeURIComponent(url.href) + "\n" + (r.postData() ?? "");
    if (["test-sts.png", vin, model, plate].some((value) => payload.includes(value))) return true;
    const isOnboardingEvent = r.method() === "POST" && url.origin === origin && url.pathname === "/api/v1/onboarding/events";
    return !isOnboardingEvent && (r.method() !== "GET" || url.origin !== origin || r.postData() !== null);
  }).map((r) => r.method())).toEqual([]);
  expect(requests.some((r) => r.url().includes(".traineddata"))).toBe(true);
  const saved = page.waitForRequest((r) => r.url().endsWith(`${path}/onboarding`) && r.method() === "PUT");
  await setup.getByRole("button", { name: "Сохранить и продолжить" }).click();
  expect((await saved).postDataJSON()).toEqual({ name: model, vin, plate: "А123ВС777" });
  await expect(setup.getByRole("heading", { name: "Машина настроена" })).toBeVisible();
  expect((await (await page.request.get(path)).json()).plate).toBe("А123ВС777");
});

test("garage keeps manual entry available after a failed file and allows retry", async ({ page }) => {
  await page.route("https://telegram.org/**", (route) => route.abort());
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId: 987654321 } })).toBeOK();
  await page.goto("/");
  const garage = await openProfile(page, "garage");
  await garage.getByLabel("Название новой машины").fill("Мой автомобиль");
  await garage.getByText("VIN и регистрация · необязательно", { exact: true }).click();
  await garage.getByLabel("Фото СТС", { exact: true }).setInputFiles({ name: "broken.png", mimeType: "image/png", buffer: Buffer.from("broken") });
  await expect(garage.getByRole("alert")).toContainText("Не удалось обработать фото");
  await expect(garage.getByRole("button", { name: "Добавить машину" })).toBeEnabled();
  await garage.getByLabel("Фото СТС", { exact: true }).setInputFiles({ name: "test-sts.png", mimeType: "image/png", buffer: await syntheticSts(page, true) });
  const recognizedModel = garage.getByLabel("Марка и модель из СТС");
  await expect(recognizedModel).toHaveValue(/VESTA$/, { timeout: 15_000 });
  await expect(garage.getByLabel("VIN из СТС")).toHaveValue(vin);
  await expect(garage.getByLabel("Госномер из СТС")).toHaveValue(plate);
  await recognizedModel.fill(model);
  await garage.getByRole("button", { name: "Подставить в форму" }).click();
  const created = page.waitForResponse((r) => r.url().endsWith("/api/v1/cars") && r.request().method() === "POST");
  await garage.getByRole("button", { name: "Добавить машину" }).click();
  const response = await created;
  expect(response.status()).toBe(201);
  expect(response.request().postDataJSON()).toEqual({ name: model, vin, plate });
  const path = `/api/v1/cars/${(await response.json()).car.id}`;
  try {
    expect((await (await page.request.get(path)).json()).plate).toBe(plate);
    const reopened = await openProfile(page, "garage");
    await reopened.getByText("VIN и регистрация · необязательно", { exact: true }).click();
    await expect(reopened.getByRole("button", { name: "Заполнить по фото СТС" })).toBeVisible();
  } finally {
    await expect(await page.request.post(path + "/archive")).toBeOK();
    await expect(await page.request.delete(path)).toBeOK();
  }
});
