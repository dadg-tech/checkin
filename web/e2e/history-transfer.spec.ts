import { expect, getActiveCar, test } from "./garage.ts";
import type { CarsResponse, ServiceBookResponse, ServiceBookLink, SessionResponse } from "../../shared/types.ts";

for (const admitted of [false, true]) test(`после входа через Telegram секрет остаётся во вкладке (${admitted ? "действующий аккаунт" : "гость"})`, async ({ page, request }) => {
  const token = "a".repeat(43);
  const existing = admitted
    ? await (await request.post("/api/v1/auth/dev-login", { data: { telegramId: 783920711 } })).json() as SessionResponse
    : null;
  if (existing) expect(existing.authenticated).toBe(true);
  let verified = false;
  const requests: string[] = [];
  const previews: unknown[] = [];
  page.on("request", request => requests.push(request.url()));
  await page.route("https://telegram.org/**", route => route.abort());
  await page.route("**/api/v1/auth/session", route => route.fulfill({
    json: {
      authenticated: verified && admitted, isAdmin: false,
      user: verified ? existing?.user ?? null : null, transferPending: verified && !admitted,
      authModes: { telegramOidc: true, telegramMiniApp: true, devBypass: false },
    } satisfies SessionResponse,
  }));
  await page.route("**/api/v1/history-transfers/preview", route => {
    previews.push(route.request().postDataJSON());
    return route.fulfill({ json: { name: "BMW 320i" } });
  });
  await page.route("**/api/v1/auth/telegram/login?transfer=1", route => {
    verified = true;
    return route.fulfill({ contentType: "text/html", body: '<script>location.replace("/?transfer=1")</script>' });
  });
  await page.goto("/#transfer=" + token);
  await page.getByRole("button", { name: "Войти через Telegram" }).click();
  await expect(page.getByRole("button", { name: "Принять историю" })).toBeVisible();
  await expect(page).toHaveURL(/\/\?transfer=1$/);
  expect(previews).toEqual([{ token }, { token }]);
  expect(requests.some(url => url.includes(token) || url.includes("/history-transfers/accept"))).toBe(false);
  await page.getByRole("button", { name: admitted ? "Перейти в гараж" : "Закрыть" }).click();
  await expect(page).toHaveURL(/\/$/);
  await page.goto("/?transfer=1");
  if (admitted) expect(previews).toHaveLength(2);
  else await expect(page.getByRole("heading", { name: "Ссылка недоступна" })).toBeVisible();
});

test("покупатель открывает досье без входа и принимает историю только после подтверждения", async ({ page, request }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  const sellerId = 783920000 + page.viewportSize()!.width;
  await expect(await request.post("/api/v1/auth/dev-login", { data: { telegramId: sellerId } })).toBeOK();
  const { path } = await getActiveCar(request);
  await expect(await request.put(`${path}/onboarding`, {
    data: { name: "BMW 320i", spec: "F30", vin: "WBA3B11000A123456", odometerKm: 92100 },
  })).toBeOK();
  const work = await request.post(`${path}/service-logs`, {
    data: {
      kind: "repair", title: "Замена рулевой рейки", doneDate: "2024-06-21", odometerKm: 67500,
      amountKopecks: 8712357, comment: "Мои личные заметки",
    },
  });
  await expect(work).toBeOK();
  const { log } = await work.json();
  await expect(await request.put(`${path}/warranties/${crypto.randomUUID()}`, {
    data: { serviceLogId: log.id, title: "Рулевая рейка", startDate: "2024-06-21", months: 120, startKm: 67500, distanceKm: 80000 },
  })).toBeOK();
  await expect(await request.put(`${path}/tires/sets/winter`, {
    data: { model: "Hakkapeliitta", size: "225/45 R18", purchaseDate: "2024-01-15", storageLocation: "Улица Лесная" },
  })).toBeOK();

  const book = `${path}/service-book`;
  const dossier: ServiceBookLink = await (await request.post(`${book}/share`)).json();
  const transfer: ServiceBookLink = await (await request.post(`${book}/transfer`)).json();
  await page.goto(dossier.path);
  await expect(page.getByRole("heading", { name: "BMW 320i" })).toBeVisible();
  await expect(page.getByText(/своевременные записи внесены в один день/)).toBeVisible();
  await expect(page.getByText("Замена рулевой рейки")).toBeVisible();
  await expect(page.getByText("Рулевая рейка", { exact: true })).toBeVisible();
  await expect(page.getByText("Hakkapeliitta")).toBeVisible();
  await expect(page.getByRole("img", { name: /Пробег с/ })).toBeVisible();
  expect(await page.content()).not.toMatch(/8712357|Мои личные заметки|Улица Лесная|WBA3B11000A123456/);
  await page.getByText("Все замеры", { exact: false }).click();
  await expect(page.getByRole("table")).toContainText("Из архива владельца");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);

  // Exercise the real guest confirmation page with a separate browser session.
  await page.goto(transfer.path);
  await expect(page.getByRole("heading", { name: "BMW 320i" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Принять историю" })).toHaveCount(0);
  await page.route("**/api/v1/auth/dev-login", route => route.continue({
    postData: JSON.stringify({ telegramId: sellerId + 10000, displayName: "Покупатель" }),
    headers: { ...route.request().headers(), "content-type": "application/json" },
  }));
  await page.getByRole("button", { name: "Локальный вход (dev)" }).click();
  const confirm = page.getByRole("button", { name: "Принять историю" });
  await expect(confirm).toBeVisible();
  expect((await getActiveCar(request)).path).toBe(path);
  await confirm.click();
  await expect(page).toHaveURL(/\/\?car=\d+$/);
  await expect(page.getByRole("tab", { name: "Сервис", exact: true })).toBeVisible();
  const buyer = await getActiveCar(page.request);
  expect(buyer.car).toMatchObject({ name: "BMW 320i", onboardingPending: false, writesAllowed: true });
  const history: ServiceBookResponse = await (await page.request.get(`${buyer.path}/service-book`)).json();
  expect(history.works).toMatchObject([{ title: "Замена рулевой рейки", comment: "", amountKopecks: null, archived: true }]);
  expect(history.car.vin).toBe("");
  expect(history.readings).toHaveLength(2);
  const { cars }: CarsResponse = await (await request.get("/api/v1/cars")).json();
  expect(cars).toHaveLength(1);
  expect(cars[0]?.archivedAt).toBeTruthy();
  expect((await request.get("/api/v1/dossier", { headers: { "X-Dossier-Token": dossier.path.split("#")[1]! } })).status()).toBe(404);
  await page.goto(transfer.path);
  await expect(page.getByRole("heading", { name: "Ссылка недоступна" })).toBeVisible();
  await expect(confirm).toHaveCount(0);
});
