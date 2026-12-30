import type { Browser, Page } from "@playwright/test";
import type { CreateCarResponse, Expense, ParkingSession, ParkingStateResponse, SavedPlaceHistoryResponse, SavedPlacesResponse, SessionResponse } from "../../shared/types.ts";
import { expect, expenseAmount, expenseSave, getActiveCar, openProfile, test } from "./garage.ts";

const fixedTime = new Date("2026-12-27T12:00:00Z");
const seededPlace = {
  id: "11111111-1111-4111-8111-111111111111",
  name: "Сохранённая заправка",
  category: "fuel",
  address: "Ленина, 1",
  note: "",
  latitude: 55.75123,
  longitude: 37.61857,
  favorite: false,
  expenseIds: [],
  serviceLogIds: [],
  createdAt: 1000,
  updatedAt: 1000,
};

async function openRoad(page: Page) {
  if (await page.locator(".road-places").isVisible().catch(() => false)) return;
  await page.getByRole("tab", { name: /^(Ещё|More)$/ }).click();
  await page.locator(".more-road").click();
  await expect(page.locator(".road-places")).toBeVisible();
}

test("saved places distinguish a failed first load from unavailable updates to cached places", async ({ page }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  await expect(await page.request.post("/api/v1/auth/dev-login", {
    data: { telegramId: 749734000 + page.viewportSize()!.width },
  })).toBeOK();
  const { path } = await getActiveCar(page.request);
  let available = false;
  await page.route("**" + path + "/saved-places", route => available
    ? route.fulfill({ json: { places: [seededPlace], updatedAt: 1000 } })
    : route.fulfill({ status: 503, json: { error: { code: "unavailable", message: "Unavailable" } } }));
  await page.goto("/");
  await openRoad(page);
  const places = page.locator(".road-places");
  await expect(places).toContainText("Не удалось загрузить сохранённые места.");
  await expect(places).not.toContainText("Пока нет сохранённых мест");
  available = true;
  await places.getByRole("button", { name: "Повторить" }).click();
  await expect(places.locator(".saved-place-row")).toContainText(seededPlace.name);
  await expect(places).not.toContainText("Не удалось загрузить");
  available = false;
  await page.reload();
  await openRoad(page);
  await expect(places).toContainText("Не удалось обновить места. Показаны данные с этого устройства.");
  await expect(places.locator(".saved-place-row")).toContainText(seededPlace.name);
});

async function addPlace(page: Page, name: string, latitude: string, longitude: string, category?: "Заправка" | "Сервис" | "Парковка") {
  const section = page.locator(".road-places");
  await section.locator(".auto-section-title").getByRole("button", { name: "Добавить место" }).click();
  const editor = page.getByRole("dialog", { name: "Новое место" });
  await expect(editor).toBeVisible();
  await editor.getByLabel("Название").fill(name);
  if (category) {
    const categories = editor.getByRole("group", { name: "Категория" });
    const choice = categories.getByRole("button", { name: category, exact: true });
    await choice.click();
    await expect(choice).toHaveAttribute("aria-pressed", "true");
    await expect(categories.getByRole("button", { pressed: true })).toHaveCount(1);
  }
  await editor.locator("summary", { hasText: "Указать на карте" }).click();
  await editor.getByLabel("Широта").fill(latitude);
  await editor.getByLabel("Долгота").fill(longitude);
  await editor.getByRole("button", { name: "Сохранить место" }).click();
  const detail = page.getByRole("dialog", { name });
  await expect(detail).toBeVisible();
  await detail.getByRole("button", { name: "Закрыть" }).click();
  await expect(detail).toBeHidden();
}

function apiPlace(id: string, name: string, latitude = 55.75, longitude = 37.61) {
  return {
    id, name, category: "fuel", address: "", note: "", latitude, longitude,
    favorite: false, expenseIds: [], serviceLogIds: [], createdAt: 1000, updatedAt: 1000,
  };
}

async function serverPlaceNames(page: Page, path: string) {
  const response = await page.request.get(`${path}/saved-places`);
  return ((await response.json()) as SavedPlacesResponse).places.map(place => place.name).sort();
}

async function deletePlace(page: Page, name: string) {
  const section = page.locator(".road-places");
  await section.locator(".saved-place-row").filter({ hasText: name }).locator(".saved-place-open").click();
  const detail = page.getByRole("dialog", { name });
  await detail.getByRole("button", { name: "Удалить метку" }).click();
  await detail.getByRole("button", { name: "Удалить", exact: true }).click();
  await expect(detail).toBeHidden();
}

async function editPlace(page: Page, name: string, nextName: string) {
  const section = page.locator(".road-places");
  await section.locator(".saved-place-row").filter({ hasText: name }).locator(".saved-place-open").click();
  const detail = page.getByRole("dialog", { name });
  await detail.getByRole("button", { name: "Изменить", exact: true }).click();
  const editor = page.getByRole("dialog", { name: "Изменить место" });
  await expect(editor).toBeVisible();
  await editor.getByLabel("Название").fill(nextName);
  await editor.getByRole("button", { name: "Сохранить место" }).click();
  const updated = page.getByRole("dialog", { name: nextName });
  await expect(updated).toBeVisible();
  await updated.getByRole("button", { name: "Закрыть" }).click();
  await expect(updated).toBeHidden();
}

async function openSecondDevice(browser: Browser, baseURL: string | undefined, telegramId: number) {
  const context = await browser.newContext({ baseURL });
  const page = await context.newPage();
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
  return { context, page };
}

async function holdSavedPlacesPut(page: Page, ordinal = 1) {
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let startedResolve: () => void = () => undefined;
  const started = new Promise<void>((resolve) => { startedResolve = resolve; });
  let puts = 0;
  await page.route("**/saved-places", async (route) => {
    if (route.request().method() === "PUT" && ++puts === ordinal) {
      startedResolve();
      await gate;
    }
    await route.continue().catch(() => undefined);
  });
  return { started, release, unroute: () => page.unroute("**/saved-places") };
}

async function seedExpense(page: Page, path: string, comment: string) {
  const created = await page.request.post(`${path}/expenses`, {
    data: { category: "fuel", amountKopecks: 250000, liters: 40, odometerKm: 80500, date: "2026-05-12", comment },
  });
  expect(created.status()).toBe(201);
  return await created.json() as Expense;
}

test("сохранённое место работает без геолокации: история, цена, маршрут и удаление метки", async ({ page }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  await page.route("https://tile.openstreetmap.org/**", route => route.abort());
  await page.clock.setFixedTime(fixedTime);
  const tileRequests: string[] = [];
  page.on("request", request => {
    if (request.url().startsWith("https://tile.openstreetmap.org/")) tileRequests.push(request.url());
  });
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "geolocation", {
      configurable: true,
      value: { getCurrentPosition(_success: PositionCallback, error?: PositionErrorCallback) {
        error?.({ code: 1, message: "denied" } as GeolocationPositionError);
      } },
    });
  });
  const telegramId = 745950000 + page.viewportSize()!.width;
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  const expense = await seedExpense(page, path, "Лукойл АИ-95");
  await page.goto("/");
  await openRoad(page);
  const section = page.locator(".road-places");
  await expect(section).toContainText("Сохранённые места");
  expect(tileRequests).toEqual([]);
  await section.locator(".auto-section-title").getByRole("button", { name: "Добавить место" }).click();
  const editor = page.getByRole("dialog", { name: "Новое место" });
  await editor.getByLabel("Название").fill("Лукойл на Ленина");
  await editor.getByLabel("Адрес").fill("Ленина, 1");
  await editor.getByLabel("В избранном").check();
  expect(tileRequests).toEqual([]);
  await editor.locator("summary", { hasText: "Указать на карте" }).click();
  await editor.getByRole("button", { name: "Геоточка" }).click();
  await expect(editor.getByRole("alert")).toContainText("Разрешите доступ к геопозиции");
  await editor.getByLabel("Широта").fill("55,75123");
  await editor.getByLabel("Долгота").fill("37,61857");
  await expect(editor.locator(".saved-map-controls")).toHaveCount(0);
  const beforeEditorMap = tileRequests.length;
  await editor.getByRole("button", { name: "Показать карту" }).click();
  await expect.poll(() => tileRequests.length).toBeGreaterThan(beforeEditorMap);
  await expect(editor.locator(".saved-map-controls")).toBeVisible();
  await editor.getByRole("button", { name: "Сохранить место" }).click();

  const detail = page.getByRole("dialog", { name: "Лукойл на Ленина" });
  await expect(detail).toBeVisible();
  await expect(detail).toContainText("Связанных визитов пока нет");
  const suggestions = detail.locator(".saved-place-records-section").filter({ hasText: "Возможные совпадения" });
  await expect(suggestions).toContainText("Лукойл АИ-95");
  await suggestions.getByRole("button", { name: "Связать", exact: true }).click();
  await expect(detail).toContainText(/Последний визит:\s*12 мая/);
  await expect(detail).toContainText(/62,50\s*₽\/л/);
  await expect(detail).toContainText("Не текущая цена");
  await expect(detail.getByRole("link", { name: "Маршрут в Яндекс Картах" }))
    .toHaveAttribute("href", /yandex\.ru\/maps\/\?rtext=~55\.75123,37\.61857&rtt=auto/);
  await expect(detail.getByRole("link", { name: "Открыть в 2ГИС" }))
    .toHaveAttribute("href", "https://2gis.ru/geo/37.61857,55.75123");
  await detail.getByRole("button", { name: "Закрыть" }).click();
  await expect(detail).toBeHidden();

  const row = section.locator(".saved-place-row").filter({ hasText: "Лукойл на Ленина" });
  await expect(row).toBeVisible();
  await expect(row).toContainText(/62,50\s*₽\/л · запись от 12 мая/);
  await expect(section.locator('img[src*="tile.openstreetmap.org"]')).toHaveCount(0);
  const beforeListMap = tileRequests.length;
  await section.locator(".saved-places-map").getByRole("button", { name: "Показать карту" }).click();
  await expect.poll(() => tileRequests.length).toBeGreaterThan(beforeListMap);
  await section.getByRole("button", { name: "Сервис", exact: true }).click();
  await expect(section).toContainText("Нет мест по выбранным фильтрам.");
  await section.getByRole("button", { name: "Все", exact: true }).click();
  await section.getByRole("button", { name: "Избранные", exact: true }).click();
  await expect(row).toBeVisible();

  await row.locator(".saved-place-open").click();
  const removeDetail = page.getByRole("dialog", { name: "Лукойл на Ленина" });
  await removeDetail.getByRole("button", { name: "Удалить метку" }).click();
  await expect(removeDetail).toContainText("Расходы и записи сервиса останутся в истории");
  await removeDetail.getByRole("button", { name: "Удалить", exact: true }).click();
  await expect(removeDetail).toBeHidden();
  await expect(section).toContainText("Пока нет сохранённых мест");
  const stillThere = await page.request.get(`${path}/expenses/${expense.id}`);
  expect(stillThere.status()).toBe(200);
  expect((await stillThere.json()).amountKopecks).toBe(250000);
});

test("совпадение можно скрыть, а связанные с другой меткой записи исключаются", async ({ page }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  await page.clock.setFixedTime(fixedTime);
  const telegramId = 745957000 + page.viewportSize()!.width;
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  const linked = await seedExpense(page, path, "Лукойл АИ-95");
  const uncertain = { ...linked, id: linked.id + 1000, comment: "Лукойл АИ-98" };
  const first = { ...apiPlace("11111111-1111-4111-8111-111111111111", "Лукойл на Ленина"), expenseIds: [linked.id] };
  const second = apiPlace("22222222-2222-4222-8222-222222222222", "Лукойл на Мира", 55.76, 37.62);
  await expect(await page.request.put(`${path}/saved-places`, { data: { places: [first, second] } })).toBeOK();
  const history: SavedPlaceHistoryResponse = { expenses: [linked, uncertain], serviceLogs: [] };
  await page.route(`**${path}/saved-places/history`, route => route.fulfill({ json: history }));
  await page.goto("/");
  await openRoad(page);

  const openPin = async (name: string) => {
    await page.locator(".saved-place-row").filter({ hasText: name }).locator(".saved-place-open").click();
    return page.getByRole("dialog", { name });
  };
  const detail = await openPin(second.name);
  const suggestions = detail.locator(".saved-place-records-section").filter({ hasText: "Возможные совпадения" });
  await expect(suggestions).toContainText("Лукойл АИ-98");
  await expect(suggestions).not.toContainText("Лукойл АИ-95");
  await expect(detail.getByLabel("Связать существующую запись").locator("option")).toHaveCount(2);
  await suggestions.getByRole("button", { name: "Скрыть", exact: true }).click();
  await expect(suggestions).toHaveCount(0);
  await expect.poll(async () => {
    const response = await page.request.get(`${path}/saved-places`);
    const saved: SavedPlacesResponse = await response.json();
    return saved.places.find(place => place.id === second.id)?.dismissedExpenseIds;
  }).toEqual([uncertain.id]);

  await page.reload();
  await openRoad(page);
  const reloaded = await openPin(second.name);
  await expect(reloaded).toContainText("Нет подходящих записей для связи");
  await reloaded.getByRole("button", { name: "Закрыть" }).click();
  await expect(reloaded).toBeHidden();
  const other = await openPin(first.name);
  await expect(other.locator(".saved-place-records-section").filter({ hasText: "Возможные совпадения" })).toContainText("Лукойл АИ-98");
});

test("история saved places обновляется после правки и удаления связанного расхода", async ({ page }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  await page.route("https://tile.openstreetmap.org/**", route => route.abort());
  await page.clock.setFixedTime(fixedTime);
  const expenseReads: string[] = [];
  const historyReads: string[] = [];
  page.on("request", request => {
    if (request.method() === "GET" && new URL(request.url()).pathname.endsWith("/expenses")) expenseReads.push(request.url());
    if (request.method() === "GET" && new URL(request.url()).pathname.endsWith("/saved-places/history")) historyReads.push(request.url());
  });
  const telegramId = 745955000 + page.viewportSize()!.width;
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  const expense = await seedExpense(page, path, "Лукойл АИ-95");
  await page.goto("/");
  await openRoad(page);
  await addPlace(page, "Лукойл на Ленина", "55.75123", "37.61857");
  const section = page.locator(".road-places");
  const row = section.locator(".saved-place-row").filter({ hasText: "Лукойл на Ленина" });
  await row.locator(".saved-place-open").click();
  const detail = page.getByRole("dialog", { name: "Лукойл на Ленина" });
  const suggestions = detail.locator(".saved-place-records-section").filter({ hasText: "Возможные совпадения" });
  await suggestions.getByRole("button", { name: "Связать", exact: true }).click();
  await expect(detail).toContainText(/62,50\s*₽\/л/);
  await detail.getByRole("button", { name: /Лукойл АИ-95/ }).click();
  const expenseView = page.getByRole("dialog").filter({ has: page.getByRole("button", { name: "Изменить расход" }) });
  await expenseView.getByRole("button", { name: "Изменить расход" }).click();
  const edit = page.getByRole("dialog", { name: "Изменить расход" });
  await expect(edit).toBeVisible();
  await expenseAmount(page).fill("3000");
  await expenseSave(page).click();
  await expect(edit).toBeHidden();
  await openRoad(page);
  await row.locator(".saved-place-open").click();
  const updated = page.getByRole("dialog", { name: "Лукойл на Ленина" });
  await expect(updated).toContainText(/75,00\s*₽\/л/);
  await updated.getByRole("button", { name: /Лукойл АИ-95/ }).click();
  const expenseView2 = page.getByRole("dialog").filter({ has: page.getByRole("button", { name: "Удалить расход" }) });
  await expenseView2.getByRole("button", { name: "Удалить расход" }).click();
  await page.locator("[data-confirm-delete] [data-delete-expense]").click();
  await expect(expenseView2).toBeHidden();
  await openRoad(page);
  await row.locator(".saved-place-open").click();
  const afterDelete = page.getByRole("dialog", { name: "Лукойл на Ленина" });
  await expect(afterDelete).toContainText("Связанных визитов пока нет");
  await expect(afterDelete).not.toContainText("75,00");
  expect((await page.request.get(`${path}/expenses/${expense.id}`)).status()).toBe(404);
  expect(expenseReads.length).toBeGreaterThan(0);
  expect(historyReads.length).toBeGreaterThan(0);
  expect(expenseReads.some(url => url.includes("/expenses/export/all"))).toBe(false);
});

test("тайлы карты запрашиваются только после явного согласия в списке и редакторе", async ({ page }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  await page.route("https://tile.openstreetmap.org/**", route => route.abort());
  await page.clock.setFixedTime(fixedTime);
  const tileRequests: string[] = [];
  page.on("request", request => {
    if (request.url().startsWith("https://tile.openstreetmap.org/")) tileRequests.push(request.url());
  });
  const telegramId = 745965000 + page.viewportSize()!.width;
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.put(`${path}/saved-places`, { data: { places: [seededPlace] } })).toBeOK();
  await page.goto("/");
  await openRoad(page);
  const section = page.locator(".road-places");
  await expect(section).toContainText("Сохранённая заправка");
  expect(tileRequests).toEqual([]);
  await expect(section.locator('img[src*="tile.openstreetmap.org"]')).toHaveCount(0);
  await section.locator(".saved-places-map").getByRole("button", { name: "Показать карту" }).click();
  await expect.poll(() => tileRequests.length).toBeGreaterThan(0);
  await page.reload();
  await openRoad(page);
  const afterReload = tileRequests.length;
  expect(await section.locator('img[src*="tile.openstreetmap.org"]').count()).toBe(0);
  await section.locator(".auto-section-title").getByRole("button", { name: "Добавить место" }).click();
  const editor = page.getByRole("dialog", { name: "Новое место" });
  await expect(editor).toBeVisible();
  await expect(editor.getByRole("button", { name: "Отмена" })).toHaveCount(0);
  await expect(editor.getByRole("button", { name: "Закрыть" })).toBeVisible();
  expect(tileRequests.length).toBe(afterReload);
  await editor.locator("summary", { hasText: "Указать на карте" }).click();
  await expect(editor.locator('img[src*="tile.openstreetmap.org"]')).toHaveCount(0);
  await editor.getByRole("button", { name: "Показать карту" }).click();
  await expect.poll(() => tileRequests.length).toBeGreaterThan(afterReload);
  await editor.getByLabel("Название").fill("Ручная точка");
  await editor.getByRole("button", { name: "Сохранить место" }).click();
  await expect(editor.getByLabel("Адрес")).toBeFocused();
  await expect(editor.locator(".saved-place-address [role=alert]")).toHaveText("Введите адрес или отметьте место на карте");
  const picker = editor.getByRole("button", { name: "Карта для выбора точки места" });
  await picker.press("Enter");
  const start = await editor.getByLabel("Долгота").inputValue();
  expect(start).not.toBe("");
  await picker.press("ArrowRight");
  await picker.press("Space");
  expect(Number(await editor.getByLabel("Долгота").inputValue())).toBeGreaterThan(Number(start));
  await expect(editor.getByRole("status").filter({ hasText: "Точка выбрана" })).toHaveCount(1);
  await editor.getByLabel("Широта").fill("55.76");
  await editor.getByLabel("Долгота").fill("37.62");
  await editor.getByRole("button", { name: "Сохранить место" }).click();
  await expect(page.getByRole("dialog", { name: "Ручная точка" })).toBeVisible();
});

test("метки переживают выход и вход, но не видны другой машине и аккаунту", async ({ page }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  await page.route("https://tile.openstreetmap.org/**", route => route.abort());
  await page.clock.setFixedTime(fixedTime);
  const telegramId = 987654334;
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
  const first = await getActiveCar(page.request);
  const session: SessionResponse = await (await page.request.get("/api/v1/auth/session")).json();
  const userId = session.user!.id;
  const create = await page.request.post("/api/v1/cars", { data: { name: "Вторая машина" } });
  await expect(create).toBeOK();
  const { car: second } = await create.json() as CreateCarResponse;
  await page.goto("/");
  await openRoad(page);
  await addPlace(page, "Частная заправка", "55.75123", "37.61857");
  const section = page.locator(".road-places");
  await expect(section).toContainText("Частная заправка");
  const firstKey = `checkin:saved-places:${userId}:${first.car.id}`;
  await expect.poll(async () => {
    const response = await page.request.get(`${first.path}/saved-places`);
    return (await response.json() as SavedPlacesResponse).places.map(place => place.name);
  }).toEqual(["Частная заправка"]);
  expect(await page.evaluate(key => localStorage.getItem(key), firstKey)).not.toBeNull();

  const profile = await openProfile(page);
  await profile.getByRole("button", { name: "Выйти", exact: true }).click();
  await expect(page.getByRole("button", { name: "Открыть демогараж" })).toBeVisible();
  expect(await page.evaluate(key => localStorage.getItem(key), firstKey)).toBeNull();
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
  await page.goto("/");
  await openRoad(page);
  await expect(section).toContainText("Частная заправка");

  await page.getByRole("tab", { name: "Ещё", exact: true }).click();
  await page.getByRole("button", { name: /^Мои авто/ }).click();
  const picker = page.getByRole("dialog", { name: "Автомобили", exact: true });
  await picker.getByRole("button", { name: second.name }).click();
  await openRoad(page);
  await expect(section).toContainText("Пока нет сохранённых мест");
  await expect(section).not.toContainText("Частная заправка");

  const secondAccountId = 745975000 + page.viewportSize()!.width;
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId: secondAccountId } })).toBeOK();
  await page.goto("/");
  await expect.poll(() => page.evaluate(key => localStorage.getItem(key), firstKey)).toBeNull();
  await openRoad(page);
  await expect(section).toContainText("Пока нет сохранённых мест");
  await expect(section).not.toContainText("Частная заправка");
});

const offlineTest = test.extend({ serviceWorkers: "allow" });

offlineTest("офлайн-изменение места сохраняется на устройстве и отправляется после reconnect", async ({ page, context }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  await page.route("https://tile.openstreetmap.org/**", route => route.abort());
  await page.clock.setFixedTime(fixedTime);
  const telegramId = 745985000 + page.viewportSize()!.width;
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
  const { path, car } = await getActiveCar(page.request);
  const session: SessionResponse = await (await page.request.get("/api/v1/auth/session")).json();
  await page.goto("/");
  await openRoad(page);
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
  await context.setOffline(true);
  await addPlace(page, "Офлайн-парковка", "55.76", "37.62", "Парковка");
  const section = page.locator(".road-places");
  await expect(section).toContainText("Офлайн-парковка");
  const pendingKey = `checkin:saved-places:${session.user!.id}:${car.id}:pending`;
  expect(await page.evaluate(key => localStorage.getItem(key), pendingKey)).not.toBeNull();
  const profile = await openProfile(page);
  await profile.getByRole("button", { name: "Выйти", exact: true }).click();
  await expect(profile.getByRole("alert")).toContainText("неотправленные записи");
  await profile.getByRole("button", { name: "Отменить выход" }).click();
  await page.keyboard.press("Escape");
  await context.setOffline(false);
  await expect.poll(async () => {
    const response = await page.request.get(`${path}/saved-places`);
    return (await response.json() as SavedPlacesResponse).places.map(place => place.name);
  }).toEqual(["Офлайн-парковка"]);
  await expect.poll(() => page.evaluate(key => localStorage.getItem(key), pendingKey)).toBeNull();
  await page.reload();
  await openRoad(page);
  await expect(page.locator(".road-places")).toContainText("Офлайн-парковка");
});

async function rejectSavedPlaceEnqueues(page: Page) {
  await page.evaluate(() => {
    const add = IDBObjectStore.prototype.add;
    IDBObjectStore.prototype.add = function (value, key) {
      if (value?.payload?.kind === "savedPlaces" && localStorage.getItem("test:reject-place-enqueue")) {
        throw new DOMException("Storage unavailable", "QuotaExceededError");
      }
      return add.call(this, value, key);
    };
    localStorage.setItem("test:reject-place-enqueue", "true");
  });
}

test("a rejected place enqueue preserves the earlier offline edit and lets the editor retry", async ({ page, context }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  await page.clock.setFixedTime(fixedTime);
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId: 745986001 } })).toBeOK();
  const { path, car } = await getActiveCar(page.request);
  const session: SessionResponse = await (await page.request.get("/api/v1/auth/session")).json();
  const pendingKey = `checkin:saved-places:${session.user!.id}:${car.id}:pending`;
  await page.goto("/");
  await openRoad(page);
  await context.setOffline(true);
  await addPlace(page, "Первая метка", "55.76", "37.62");
  const pending = await page.evaluate(key => localStorage.getItem(key), pendingKey);
  expect(pending).not.toBeNull();

  await rejectSavedPlaceEnqueues(page);
  const section = page.locator(".road-places");
  await section.locator(".auto-section-title").getByRole("button", { name: "Добавить место" }).click();
  const editor = page.getByRole("dialog", { name: "Новое место" });
  await editor.getByLabel("Название").fill("Вторая метка");
  await editor.locator("summary", { hasText: "Указать на карте" }).click();
  await editor.getByLabel("Широта").fill("55.77");
  await editor.getByLabel("Долгота").fill("37.63");
  const submit = editor.getByRole("button", { name: "Сохранить место" });
  await submit.click();
  await expect(editor.getByRole("alert")).toContainText("Браузер не смог сохранить место");
  await expect(editor.getByLabel("Название")).toHaveValue("Вторая метка");
  await expect(section.locator(".saved-place-row")).toHaveCount(1);
  expect(await page.evaluate(key => localStorage.getItem(key), pendingKey)).toEqual(pending);

  await page.evaluate(() => localStorage.removeItem("test:reject-place-enqueue"));
  await submit.click();
  const detail = page.getByRole("dialog", { name: "Вторая метка" });
  await expect(detail).toBeVisible();
  await context.setOffline(false);
  await expect.poll(() => serverPlaceNames(page, path)).toEqual(["Вторая метка", "Первая метка"]);
  await expect.poll(() => page.evaluate(key => localStorage.getItem(key), pendingKey)).toBeNull();
});

test("a rejected legacy place import keeps the local copy and can be retried", async ({ page }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId: 745986002 } })).toBeOK();
  const { path, car } = await getActiveCar(page.request);
  const session: SessionResponse = await (await page.request.get("/api/v1/auth/session")).json();
  const cacheKey = `checkin:saved-places:${session.user!.id}:${car.id}`;
  await page.goto("/");
  await page.evaluate(({ key, place }) => localStorage.setItem(key, JSON.stringify([place])), { key: cacheKey, place: seededPlace });
  await rejectSavedPlaceEnqueues(page);
  await openRoad(page);
  const section = page.locator(".road-places");
  await expect(section.getByRole("alert")).toContainText("Браузер не смог сохранить место");
  await expect(section.locator(".saved-place-row")).toContainText(seededPlace.name);
  expect(await page.evaluate(key => localStorage.getItem(key), `${cacheKey}:pending`)).toBeNull();

  await page.evaluate(() => localStorage.removeItem("test:reject-place-enqueue"));
  await section.getByRole("button", { name: "Повторить" }).click();
  await expect.poll(() => serverPlaceNames(page, path)).toEqual([seededPlace.name]);
  await expect(section.getByRole("alert")).toHaveCount(0);
  await expect.poll(() => page.evaluate(key => localStorage.getItem(key), `${cacheKey}:pending`)).toBeNull();
});

test("в режиме только чтения места видны, но их нельзя менять", async ({ page }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  await page.route("https://tile.openstreetmap.org/**", route => route.abort());
  await page.clock.setFixedTime(fixedTime);
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId: 745990000 + page.viewportSize()!.width } })).toBeOK();
  await page.goto("/");
  await openRoad(page);
  await addPlace(page, "Парковка у дома", "55.76", "37.62");
  await page.route("**/api/v1/auth/session", async route => {
    const session: SessionResponse = await (await route.fetch()).json();
    await route.fulfill({ json: {
      ...session,
      access: {
        status: "read_only", role: "read_only", source: "none", read_only: true,
        subscribe_url: "https://t.me/tribute/app?startapp=test", tier: "read_only", checkedAt: null,
      },
    } satisfies SessionResponse });
  });
  await page.reload();
  await openRoad(page);
  const section = page.locator(".road-places");
  await expect(section).toContainText("Парковка у дома");
  await expect(section.getByRole("button", { name: "Добавить место" })).toHaveCount(0);
  await section.locator(".saved-place-open").filter({ hasText: "Парковка у дома" }).click();
  const detail = page.getByRole("dialog", { name: "Парковка у дома" });
  await expect(detail).toBeVisible();
  await expect(detail.getByRole("button", { name: "Изменить" })).toHaveCount(0);
  await expect(detail.getByRole("button", { name: "Удалить метку" })).toHaveCount(0);
  await expect(detail.getByRole("link", { name: "Маршрут в Яндекс Картах" })).toBeVisible();
});

test("координаты активной парковки сохраняются, а ручная метка сбрасывает город, зону и тариф", async ({ page }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  await page.route("https://tile.openstreetmap.org/**", route => route.abort());
  await page.clock.setFixedTime(fixedTime);
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId: 745995000 + page.viewportSize()!.width } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  const started = await page.request.post(`${path}/parking`, {
    data: { spotNote: "P2 у входа", cityCode: "msk", zoneCode: "1001", latitude: 55.751, longitude: 37.618, hourlyRateKopecks: 15000 },
  });
  expect(started.status()).toBe(201);
  const session: ParkingSession = await started.json();
  await page.goto("/");
  await openRoad(page);
  await page.locator('[data-action="parking"]').click();
  const parking = page.getByRole("dialog", { name: "Парковка" });
  await expect(parking).toBeVisible();
  await parking.locator("summary", { hasText: "Место, фото и оплата парковки" }).click();
  await parking.getByRole("button", { name: "Сохранить место парковки" }).click();
  await expect(parking.getByLabel("Название")).toHaveValue("P2 у входа");
  await parking.getByRole("button", { name: "Сохранить место", exact: true }).click();
  await expect(parking).toContainText("Эта парковка уже сохранена.");
  await parking.getByRole("button", { name: "Закрыть" }).click();
  await expect(parking).toBeHidden();
  await openRoad(page);
  await addPlace(page, "Ручная парковка", "55.76", "37.62", "Парковка");
  const section = page.locator(".road-places");
  await expect(section).toContainText("P2 у входа");
  await expect(section).toContainText("Ручная парковка");
  await expect.poll(async () => {
    const response = await page.request.get(`${path}/saved-places`);
    return (await response.json() as SavedPlacesResponse).places.length;
  }).toBe(2);

  await expect(await page.request.post(`${path}/parking/${session.id}/finish`, { data: {} })).toBeOK();
  await page.goto("/");
  await openRoad(page);
  await page.locator('[data-action="parking"]').click();
  const startParking = page.getByRole("dialog", { name: "Парковка" });
  await expect(startParking).toBeVisible();
  await startParking.locator("summary", { hasText: "Фото, координаты и тариф" }).click();
  const savedGroup = startParking.getByRole("group", { name: "Взять сохранённую парковку" });
  await savedGroup.getByRole("button", { name: "P2 у входа" }).click();
  await expect(startParking.getByLabel("Где машина?")).toHaveValue("P2 у входа");
  await expect(startParking.getByLabel("Зона")).toHaveValue("1001");
  await expect(startParking.getByLabel("Город")).toHaveValue("msk");
  await expect(startParking.getByRole("textbox", { name: "Тариф, ₽/ч" })).toHaveValue("150");
  await savedGroup.getByRole("button", { name: "Ручная парковка" }).click();
  await expect(startParking.getByLabel("Где машина?")).toHaveValue("Ручная парковка");
  await expect(startParking.getByLabel("Зона")).toHaveValue("");
  await expect(startParking.getByLabel("Город")).toHaveValue("");
  await expect(startParking.getByRole("textbox", { name: "Тариф, ₽/ч" })).toHaveValue("");
  await expect(startParking).toContainText("55.76000, 37.62000");
  await startParking.getByRole("button", { name: "Я припарковался" }).click();
  await expect(startParking).toBeHidden();
  const state: ParkingStateResponse = await (await page.request.get(`${path}/parking`)).json();
  expect(state.active).toMatchObject({
    spotNote: "Ручная парковка", cityCode: "", zoneCode: "", latitude: 55.76, longitude: 37.62, hourlyRateKopecks: null,
  });
});

test("устаревший офлайн-повтор сохраняет чужие изменения и показывает конфликт", async ({ page, context, browser, baseURL }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  await page.route("https://tile.openstreetmap.org/**", route => route.abort());
  await page.clock.setFixedTime(fixedTime);
  const telegramId = 745999000 + page.viewportSize()!.width;
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  const p1 = apiPlace("11111111-1111-4111-8111-111111111111", "Стартовая точка");
  const p2 = apiPlace("22222222-2222-4222-8222-222222222222", "Точка с телефона", 55.76, 37.62);
  await expect(await page.request.put(`${path}/saved-places`, { data: { places: [p1] } })).toBeOK();
  await page.goto("/");
  await openRoad(page);
  const section = page.locator(".road-places");
  await expect(section).toContainText("Стартовая точка");
  const sortedNames = (names: string[]) => [...names].sort();
  const serverNames = async () => {
    const response = await page.request.get(`${path}/saved-places`);
    return sortedNames((await response.json() as SavedPlacesResponse).places.map(place => place.name));
  };

  await context.setOffline(true);
  const deviceB = await browser.newContext({ baseURL });
  try {
    const pageB = await deviceB.newPage();
    await expect(await pageB.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
    const deviceBState = await (await pageB.request.get(`${path}/saved-places`)).json() as SavedPlacesResponse;
    await expect(await pageB.request.put(`${path}/saved-places`, {
      data: { places: [...deviceBState.places, p2], basePlaces: deviceBState.places },
    })).toBeOK();
    const withPhone = await (await pageB.request.get(`${path}/saved-places`)).json() as SavedPlacesResponse;
    await expect(await pageB.request.put(`${path}/saved-places`, {
      data: { places: withPhone.places.filter(place => place.id !== p1.id), basePlaces: withPhone.places },
    })).toBeOK();

    await addPlace(page, "Офлайн-точка", "55.77", "37.63");
    await expect(section).toContainText("Офлайн-точка");
    await context.setOffline(false);
    await expect.poll(serverNames).toEqual(sortedNames(["Точка с телефона", "Офлайн-точка"]));
    await expect(section).toContainText("Точка с телефона");
    await expect(section).toContainText("Офлайн-точка");
    await expect(section).not.toContainText("Стартовая точка");
    await expect(section.locator(".saved-place-conflict")).toHaveCount(0);

    await context.setOffline(true);
    const phoneRow = section.locator(".saved-place-row").filter({ hasText: "Точка с телефона" });
    await phoneRow.locator(".saved-place-open").click();
    const phoneDetail = page.getByRole("dialog", { name: "Точка с телефона" });
    await phoneDetail.getByRole("button", { name: "Удалить метку" }).click();
    await phoneDetail.getByRole("button", { name: "Удалить", exact: true }).click();
    await expect(phoneDetail).toBeHidden();

    const currentB = await (await pageB.request.get(`${path}/saved-places`)).json() as SavedPlacesResponse;
    const editedP2 = {
      ...currentB.places.find(place => place.id === p2.id)!,
      name: "Точка с телефона — правка",
      updatedAt: 9000,
    };
    await expect(await pageB.request.put(`${path}/saved-places`, {
      data: { places: currentB.places.map(place => place.id === p2.id ? editedP2 : place), basePlaces: currentB.places },
    })).toBeOK();

    await context.setOffline(false);
    await expect.poll(serverNames).toEqual(sortedNames(["Точка с телефона — правка", "Офлайн-точка"]));
    const conflict = page.locator(".road-places .saved-place-conflict");
    await expect(conflict).toBeVisible();
    await expect(conflict).toContainText("Конфликт сохранения");
    await expect(conflict).toContainText("Точка с телефона");
    await conflict.getByRole("button", { name: "Оставить мои" }).click();
    await expect.poll(serverNames).toEqual(["Офлайн-точка"]);
    await expect(conflict).toHaveCount(0);
    await expect(section).not.toContainText("Точка с телефона");
    await expect(section).toContainText("Офлайн-точка");
  } finally {
    await deviceB.close();
  }
});

test("последовательные офлайн-добавление и удаление не возвращают метку и сохраняют чужие изменения", async ({ page, context, browser, baseURL }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  await page.route("https://tile.openstreetmap.org/**", route => route.abort());
  await page.clock.setFixedTime(fixedTime);
  const telegramId = 746001000 + page.viewportSize()!.width;
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.put(`${path}/saved-places`, { data: { places: [] } })).toBeOK();
  await page.goto("/");
  await openRoad(page);
  const section = page.locator(".road-places");
  await expect(section).toContainText("Пока нет сохранённых мест");

  await context.setOffline(true);
  await addPlace(page, "Исчезающая точка", "55.77", "37.63");
  await expect(section).toContainText("Исчезающая точка");
  await editPlace(page, "Исчезающая точка", "Исчезающая точка — правка");
  await deletePlace(page, "Исчезающая точка — правка");
  await expect(section).not.toContainText("Исчезающая точка");

  const deviceB = await openSecondDevice(browser, baseURL, telegramId);
  const upload = await holdSavedPlacesPut(page, 2);
  try {
    const remote = apiPlace("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", "Точка с другого устройства", 55.78, 37.64);
    await expect(await deviceB.page.request.put(`${path}/saved-places`, { data: { places: [remote], basePlaces: [] } })).toBeOK();

    await context.setOffline(false);
    await upload.started;
    await expect(section).toContainText("Пока нет сохранённых мест");
    await expect(section.getByRole("button", { name: /Исчезающая точка/ })).toHaveCount(0);
    upload.release();
    await expect.poll(() => serverPlaceNames(page, path)).toEqual(["Точка с другого устройства"]);
    await expect(section).toContainText("Точка с другого устройства");
    await expect(section).not.toContainText("Исчезающая точка");
    await expect(section.locator(".saved-place-conflict")).toHaveCount(0);
  } finally {
    upload.release();
    await upload.unroute().catch(() => undefined);
    await deviceB.context.close();
  }
});

test("последовательные офлайн-добавление и правка сохраняют чужие изменения во время начатой отправки", async ({ page, context, browser, baseURL }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  await page.route("https://tile.openstreetmap.org/**", route => route.abort());
  await page.clock.setFixedTime(fixedTime);
  const telegramId = 746006000 + page.viewportSize()!.width;
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.put(`${path}/saved-places`, { data: { places: [] } })).toBeOK();
  await page.goto("/");
  await openRoad(page);
  const section = page.locator(".road-places");
  await expect(section).toContainText("Пока нет сохранённых мест");
  const upload = await holdSavedPlacesPut(page);
  const deviceB = await openSecondDevice(browser, baseURL, telegramId);
  try {
    await context.setOffline(true);
    await addPlace(page, "Офлайн-правка", "55.77", "37.63");
    await expect(section).toContainText("Офлайн-правка");

    await context.setOffline(false);
    await upload.started;
    await editPlace(page, "Офлайн-правка", "Офлайн-правка — изменено");
    const remote = apiPlace("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", "Чужая точка во время отправки", 55.78, 37.64);
    await expect(await deviceB.page.request.put(`${path}/saved-places`, { data: { places: [remote], basePlaces: [] } })).toBeOK();

    upload.release();
    await expect.poll(() => serverPlaceNames(page, path)).toEqual(
      ["Офлайн-правка — изменено", "Чужая точка во время отправки"].sort(),
    );
    await expect(section).toContainText("Офлайн-правка — изменено");
    await expect(section).toContainText("Чужая точка во время отправки");
    await expect(section.locator(".saved-place-conflict")).toHaveCount(0);
  } finally {
    upload.release();
    await upload.unroute().catch(() => undefined);
    await deviceB.context.close();
  }
});

test("последовательные офлайн-добавление и удаление во время начатой отправки сохраняют чужие изменения", async ({ page, context, browser, baseURL }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  await page.route("https://tile.openstreetmap.org/**", route => route.abort());
  await page.clock.setFixedTime(fixedTime);
  const telegramId = 746011000 + page.viewportSize()!.width;
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.put(`${path}/saved-places`, { data: { places: [] } })).toBeOK();
  await page.goto("/");
  await openRoad(page);
  const section = page.locator(".road-places");
  await expect(section).toContainText("Пока нет сохранённых мест");
  const upload = await holdSavedPlacesPut(page);
  const deviceB = await openSecondDevice(browser, baseURL, telegramId);
  try {
    await context.setOffline(true);
    await addPlace(page, "Удаляемая при отправке", "55.77", "37.63");
    await expect(section).toContainText("Удаляемая при отправке");

    await context.setOffline(false);
    await upload.started;
    await deletePlace(page, "Удаляемая при отправке");
    await expect(section).not.toContainText("Удаляемая при отправке");
    const remote = apiPlace("cccccccc-cccc-4ccc-8ccc-cccccccccccc", "Чужая точка после удаления", 55.78, 37.64);
    await expect(await deviceB.page.request.put(`${path}/saved-places`, { data: { places: [remote], basePlaces: [] } })).toBeOK();

    upload.release();
    await expect.poll(() => serverPlaceNames(page, path)).toEqual(["Чужая точка после удаления"]);
    await expect(section).toContainText("Чужая точка после удаления");
    await expect(section).not.toContainText("Удаляемая при отправке");
    await expect(section.locator(".saved-place-conflict")).toHaveCount(0);
  } finally {
    upload.release();
    await upload.unroute().catch(() => undefined);
    await deviceB.context.close();
  }
});

test("an address-only place persists without requesting tiles or routing to a placeholder", async ({ page }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  const tiles: string[] = [];
  await page.route("https://tile.openstreetmap.org/**", route => {
    tiles.push(route.request().url());
    return route.abort();
  });
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId: 745998000 + page.viewportSize()!.width } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await page.goto("/");
  await openRoad(page);
  const section = page.locator(".road-places");
  await expect(section.locator(".saved-places-filters")).toHaveCount(0);
  await section.getByRole("button", { name: "Добавить место" }).click();
  const editor = page.getByRole("dialog", { name: "Новое место" });
  await expect(editor.getByLabel("Широта")).toBeHidden();
  await editor.getByLabel("Название").fill("Сервис у парка");
  await editor.getByLabel("Адрес").fill("Лесная, 5");
  await editor.getByRole("button", { name: "Сохранить место" }).click();
  const detail = page.getByRole("dialog", { name: "Сервис у парка" });
  await expect(detail).toContainText("Лесная, 5");
  await expect(detail.getByRole("link")).toHaveCount(0);
  await expect.poll(async () => {
    const response = await page.request.get(`${path}/saved-places`);
    return (await response.json() as SavedPlacesResponse).places[0];
  }).toMatchObject({ address: "Лесная, 5", latitude: null, longitude: null });
  await page.reload();
  await openRoad(page);
  await expect(section.locator(".saved-places-filters")).toBeVisible();
  await expect(section.locator(".saved-place-open")).toHaveCount(1);
  await expect(section.locator(".saved-place-open")).toContainText("Лесная, 5");
  await expect(section.locator(".saved-places-map")).toHaveCount(0);
  expect(tiles).toEqual([]);
});
