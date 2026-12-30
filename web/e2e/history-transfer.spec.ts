import { expect, getActiveCar, openServiceSection, test } from "./garage.ts";
import type { CarsResponse, ServiceBookResponse, ServiceBookLink, SessionResponse, TransferOfferListResponse } from "../../shared/types.ts";

for (const provider of ["dadgId", "localKey"] as const) test(`history copy returns to the offer after ${provider} sign-in`, async ({ page, request }) => {
  const token = "h".repeat(43);
  const signedIn = await (await request.post("/api/v1/auth/dev-login", {
    data: { telegramId: 783942000 + page.viewportSize()!.width + Number(provider === "dadgId") },
  })).json() as SessionResponse;
  let verified = false;
  const requests: string[] = [];
  page.on("request", request => requests.push(request.url()));
  await page.route("https://telegram.org/**", route => route.abort());
  await page.route("**/api/v1/auth/session", route => route.fulfill({
    json: verified ? signedIn : {
      authenticated: false, isAdmin: false, user: null,
      authModes: { telegramOidc: false, telegramMiniApp: false, devBypass: false, [provider]: true },
    } satisfies SessionResponse,
  }));
  await page.route("**/api/v1/history-transfers/preview", route => {
    expect(route.request().postDataJSON()).toEqual({ token });
    return route.fulfill({ json: verified ? { name: "Test car", records: [] } : { signIn: true } });
  });
  await page.route("**/api/v1/auth/dadg/login?transfer=1", route => {
    verified = true;
    return route.fulfill({ contentType: "text/html", body: '<script>location.replace("/?transfer=1")</script>' });
  });
  await page.route("**/api/v1/auth/local-login", route => {
    verified = true;
    return route.fulfill({ json: signedIn });
  });
  await page.goto("/#transfer=" + token);
  await expect(page.getByRole("button", { name: "Войти через Telegram" })).toHaveCount(0);
  if (provider === "dadgId") {
    await page.getByRole("button", { name: "Войти через DADG ID" }).click();
  } else {
    await page.getByLabel("Ключ входа").fill("fixture");
    await page.getByRole("button", { name: "Войти", exact: true }).click();
  }
  await expect(page.getByRole("button", { name: "Принять историю" })).toBeVisible();
  expect(requests.some(url => url.includes(token) || url.includes("/history-transfers/accept"))).toBe(false);
});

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
  await page.setExtraHTTPHeaders({ "Accept-Language": "ru-RU" });
  await page.goto(dossier.path);
  await expect(page.locator("html")).toHaveAttribute("lang", "ru");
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

test("владелец отзывает ссылку или передаёт автомобиль покупателю без личных данных по умолчанию", async ({ page, browser, baseURL }) => {
  const sellerId = 792883000 + page.viewportSize()!.width;
  await page.route("https://telegram.org/**", route => route.abort());
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId: sellerId } })).toBeOK();
  const { path, car } = await getActiveCar(page.request);
  await expect(await page.request.put(`${path}/onboarding`, {
    data: { name: "Volvo V60", spec: "B5", odometerKm: 68100, vin: "WBA3B11000A123456" },
  })).toBeOK();
  await expect(await page.request.post(`${path}/service-logs`, {
    data: { kind: "repair", title: "Замена рулевой рейки", doneDate: "2024-06-21", odometerKm: 67500,
      amountKopecks: 8712357, comment: "Личная заметка продавца" },
  })).toBeOK();

  await page.goto("/");
  await openServiceSection(page, "История");
  await page.getByRole("button", { name: /^Сервисная книжка/ }).click();
  const open = page.getByRole("button", { name: "Передать автомобиль", exact: true });
  await open.click();
  await expect(page.getByRole("button", { name: "Скопировать выбранные записи истории" })).toBeVisible();
  const scope = page.getByRole("group", { name: "Что передать" });
  await expect(scope.getByRole("checkbox", { checked: true })).toHaveCount(1);
  const historyScope = scope.getByRole("checkbox", { name: "История обслуживания и замеры пробега" });
  await expect(historyScope).toBeChecked();
  await historyScope.uncheck();
  await open.click();
  await open.click();
  await expect(historyScope).not.toBeChecked();
  await historyScope.check();
  const link = page.getByRole("textbox", { name: "Ссылка для передачи автомобиля" });
  const create = page.getByRole("button", { name: "Создать ссылку для передачи автомобиля" });
  async function createLink() {
    await create.click();
    await expect(link).toHaveValue(/\/#ownership-transfer=[a-zA-Z0-9_-]{43}$/);
    const url = new URL(await link.inputValue());
    expect(url.search).toBe("");
    return { url: url.href, token: new URLSearchParams(url.hash.slice(1)).get("ownership-transfer")! };
  }

  const revoked = await createLink();
  await open.click();
  await open.click();
  await expect(link).toHaveValue(revoked.url);
  await expect(page.getByText("Действует", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Отозвать предложение" }).click();
  await expect(link).toBeVisible();
  await page.getByRole("button", { name: "Подтвердить отзыв" }).click();
  await expect(page.getByText("Отозвано", { exact: true })).toBeVisible();
  await expect(link).toHaveCount(0);
  const active = await createLink();
  await expect(page.getByText(/Действует до /)).toHaveCount(2);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);
  await open.click();
  await expect(link).toBeHidden();
  await open.click();
  await expect(page.getByText("Действует", { exact: true })).toBeVisible();
  await expect(link).toHaveValue(active.url);

  const sellerPreview = await page.context().newPage();
  await sellerPreview.route("https://telegram.org/**", route => route.abort());
  await sellerPreview.goto(active.url);
  await sellerPreview.getByRole("button", { name: "Принять автомобиль", exact: true }).click();
  await sellerPreview.getByRole("button", { name: "Подтвердить приём автомобиля" }).click();
  await expect(sellerPreview.getByRole("alert")).toContainText("Это ваш автомобиль.");
  await sellerPreview.close();

  const buyer = await browser.newContext({ baseURL, serviceWorkers: "block", viewport: page.viewportSize()!, colorScheme: "dark" });
  try {
    const buyerPage = await buyer.newPage();
    await buyerPage.route("https://telegram.org/**", route => route.abort());
    const requestedURLs: string[] = [];
    buyerPage.on("request", request => requestedURLs.push(request.url()));
    await buyerPage.goto(revoked.url);
    await expect(buyerPage.getByRole("heading", { name: "Ссылка недоступна" })).toBeVisible();
    const transferPath = "/api/v1/transfer-offers";
    await buyerPage.route(`**${transferPath}/preview`, route => route.abort(), { times: 1 });
    await buyerPage.goto(active.url);
    await expect(buyerPage.getByRole("alert")).toContainText("Не удалось загрузить предпросмотр");
    await buyerPage.getByRole("button", { name: "Повторить", exact: true }).click();
    await expect(buyerPage.getByRole("heading", { name: "Volvo V60" })).toBeVisible();
    const included = buyerPage.getByRole("list", { name: "Передаётся вместе с автомобилем" });
    await expect(included.getByRole("listitem")).toHaveText(["История обслуживания и замеры пробега"]);
    await expect(buyerPage.getByText(/Индекс подтверждённости/)).toBeVisible();
    await expect(buyerPage.getByText(/Действует до /)).toBeVisible();
    expect(await buyerPage.content()).not.toMatch(/WBA3B11000A123456|Личная заметка продавца|8712357/);
    expect(await buyerPage.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);

    const accept = buyerPage.getByRole("button", { name: "Принять автомобиль", exact: true });
    await expect(accept).toHaveCount(0);
    await buyerPage.route("**/api/v1/auth/session", async route => {
      const response = await route.fetch();
      const session: SessionResponse = await response.json();
      await route.fulfill({ response, json: { ...session, authModes: { ...session.authModes, telegramOidc: true } } });
    });
    await buyerPage.route("**/api/v1/auth/telegram/login?transfer=1", async route => {
      await expect(await buyer.request.post("/api/v1/auth/dev-login", {
        data: { telegramId: sellerId + 10000, displayName: "Покупатель" },
      })).toBeOK();
      await route.fulfill({ contentType: "text/html", body: '<script>location.replace("/?transfer=1")</script>' });
    });
    await buyerPage.reload();
    await buyerPage.getByRole("button", { name: "Войти через Telegram" }).click();
    await expect(accept).toBeVisible();
    await expect(buyerPage).toHaveURL(/\/\?transfer=1$/);
    await buyer.setOffline(true);
    await expect(buyerPage.getByText("Подключитесь к интернету, чтобы продолжить.")).toBeVisible();
    await expect(accept).toBeDisabled();
    await buyer.setOffline(false);
    await accept.click();
    expect((await getActiveCar(page.request)).path).toBe(path);
    await expect(buyerPage.getByText("Получатель — Покупатель")).toBeVisible();
    // The server commits, but the response never arrives. Reloading recovers the same car.
    await buyerPage.route(`**${transferPath}/accept`, async route => {
      await expect(await route.fetch()).toBeOK();
      await route.abort();
    }, { times: 1 });
    const lost = buyerPage.waitForEvent("requestfailed", request => request.url().endsWith("/accept"));
    await buyerPage.getByRole("button", { name: "Подтвердить приём автомобиля" }).click();
    await lost;
    await buyerPage.reload();
    await expect(buyerPage).toHaveURL(/\/\?car=\d+$/);
    await expect(buyerPage.getByRole("tab", { name: "Сервис", exact: true })).toBeVisible();

    const received = await getActiveCar(buyer.request);
    expect(received.car).toMatchObject({ name: "Volvo V60", writesAllowed: true });
    const history: ServiceBookResponse = await (await buyer.request.get(`${received.path}/service-book`)).json();
    expect(history.works).toMatchObject([{ title: "Замена рулевой рейки", comment: "", amountKopecks: null, archived: true }]);
    const { cars }: CarsResponse = await (await page.request.get("/api/v1/cars")).json();
    expect(cars.find(option => option.id === car.id)?.archivedAt).toBeTruthy();
    const offers: TransferOfferListResponse = await (await page.request.get(`${path}/transfer-offers`)).json();
    expect(offers.offers.map(offer => offer.status)).toEqual(["accepted", "revoked"]);

    await buyerPage.goto(active.url);
    await expect(buyerPage.getByRole("heading", { name: "Ссылка недоступна" })).toBeVisible();
    await expect(accept).toHaveCount(0);
    const duplicate = await page.request.post(`${transferPath}/accept`, { data: { token: active.token } });
    expect(duplicate.status()).toBe(409);
    expect((await duplicate.json()).error.code).toBe("transfer_offer_unavailable");
    expect(requestedURLs.filter(url => url.includes(active.token) && !url.includes("#"))).toEqual([]);
  } finally {
    await buyer.close();
  }
});
