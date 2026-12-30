import { expect, test as base, type APIRequestContext, type Page } from "@playwright/test";
import type { AdminSummary, AdminUsersResponse, CreateCarResponse, CreateExpenseRequest, SessionResponse } from "../../shared/types.ts";
import { getActiveCar, installTelegramBackButton, openProfile, withGarageServer } from "./garage.ts";

const basePort = Number(process.env.CHECKIN_ADMIN_E2E_PORT ?? 18739);
const adminTest = base.extend({
  page: async ({ page }, use) => {
    if (page.viewportSize()?.width === 320) await page.setViewportSize({ width: 360, height: 800 });
    await page.route("https://telegram.org/**", (route) => route.abort());
    await use(page);
  },
});

const test = adminTest.extend<{}, { admin: { baseURL: string } }>({
  admin: [
    async ({}, use, info) => {
      await withGarageServer(basePort + info.workerIndex * 2, "admin", use);
    },
    { scope: "worker" },
  ],
  baseURL: async ({ admin }, use) => {
    await use(admin.baseURL);
  },
});

// Tests that assert global totals or mutate server-wide reports need a fresh database.
const isolatedTest = adminTest.extend({
  baseURL: async ({}, use, info) => {
    await withGarageServer(basePort + info.workerIndex * 2 + 1, "admin", ({ baseURL }) => use(baseURL));
  },
});

async function capture(page: Page, _name: string) {
  const overflow = await page.locator("html, .ios-sheet, .sheet-body, .admin-page, .admin-nav, .admin-panel, .admin-view:not([hidden]), .admin-list, .product-analytics").evaluateAll((els) =>
    els.filter((el) => el.scrollWidth > el.clientWidth).map((el) => el.className || el.tagName));
  expect(overflow).toEqual([]);
}

async function openAdmin(page: Page) {
  await login(page.request, 987654321, "Владелец");
  await page.goto("/admin");
  const panel = page.getByRole("region", { name: "Управление бетой" });
  await expect(panel).toBeVisible();
  await expect(page).toHaveURL(/\/admin$/);
  await expect(page.getByRole("tab", { name: "Авто" })).toHaveCount(0);
  return panel;
}

async function openAdminFromProfile(page: Page) {
  await login(page.request, 987654321, "Владелец");
  await page.goto("/");
  const profile = await openProfile(page, "security");
  await profile.getByRole("button", { name: "Управление бетой" }).click();
  const panel = page.getByRole("region", { name: "Управление бетой" });
  await expect(panel).toBeVisible();
  await expect(page).toHaveURL(/\/admin$/);
  await expect(profile).toHaveCount(0);
  await expect(page.getByRole("tab", { name: "Авто" })).toHaveCount(0);
  return panel;
}

async function login(request: APIRequestContext, telegramId: number, displayName: string) {
  const response = await request.post("/api/v1/auth/dev-login", { data: { telegramId, displayName } });
  await expect(response).toBeOK();
  return await response.json() as SessionResponse;
}

async function seedMembers(request: APIRequestContext, prefix = "", firstId = 600000001) {
  await Promise.all(Array.from({ length: 20 }, (_, i) =>
    login(request, firstId + i, `${prefix}Участник ${i + 1}`),
  ));
  // Create this row after the batch so the pagination test sees it on the first page.
  await login(request, firstId + 20, prefix + "ОченьДлинноеИмяПользователяБезПробелов_BMW_G30_Club_2026");
  // Each login writes a cookie. Authenticate the member used by the test last.
  return login(request, firstId + 21, prefix + "Дмитрий Кириллица");
}

test("large admin counts stay under their labels at 320px with enlarged text", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 680 });
  await page.route("**/api/v1/admin/summary", async route => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json(),
      users: 1023, clubMembers: 513, invitedGuests: 421, readOnlyUsers: 89 } });
  });
  const panel = await openAdmin(page);
  const summary = panel.locator(".admin-stats");
  await expect(summary.locator("dd")).toHaveText(["1023", "513", "421", "89"]);
  for (const scale of [140, 200]) {
    await page.evaluate(value => { document.documentElement.style.fontSize = value + "%"; }, scale);
    await capture(page, `admin-summary-${scale}`);
    await expect(panel.getByRole("button", { name: "В гараж" })).toBeInViewport({ ratio: 1 });
    await expect(panel.getByRole("button", { name: "Обновить" })).toBeInViewport({ ratio: 1 });
    const overflow = await summary.locator("dt, dd").evaluateAll(nodes => nodes.filter(node => {
      const bounds = node.getBoundingClientRect();
      return node.scrollWidth > node.clientWidth || bounds.left < 0 || bounds.right > innerWidth;
    }).map(node => node.textContent));
    expect(overflow, `Summary overflow at ${scale}%`).toEqual([]);
    const cells = await summary.locator("dd").evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().toJSON()));
    for (const [index, cell] of cells.entries()) {
      const previous = cells[index - 1];
      if (previous) expect(cell.top > previous.bottom || cell.left > previous.right).toBe(true);
    }
  }
});

test("админка из встроенного гаража открывается отдельным документом", async ({ page, context }) => {
  await login(page.request, 987654321, "Владелец");
  await page.route("**/embedded-garage", (route) => route.fulfill({
    contentType: "text/html",
    body: '<!doctype html><iframe src="/" title="Garage" width="330" height="700"></iframe>',
  }));
  await page.goto("/embedded-garage");
  const garage = page.frameLocator('iframe[title="Garage"]');
  await garage.getByRole("button", { name: "Профиль и настройки", exact: true }).press("Enter");
  await garage.getByRole("button", { name: "Вход и сессии", exact: true }).press("Enter");
  const profile = garage.getByRole("dialog", { name: "Вход и сессии", exact: true });
  await expect(profile.getByText("Администратор", { exact: true })).toBeVisible();
  const opened = context.waitForEvent("page");
  await profile.getByRole("button", { name: "Управление бетой" }).press("Enter");
  const admin = await opened;
  await expect(admin).toHaveURL(/\/admin$/);
  await expect(admin.getByRole("region", { name: "Управление бетой" })).toBeVisible();
  await expect(garage.getByRole("region", { name: "Управление бетой" })).toHaveCount(0);
});

isolatedTest("участники, поиск, страницы и изменение прав в действующей сессии", { tag: "@smoke" }, async ({ page, request }) => {
  const before = await seedMembers(request);
  expect(before.access?.status).toBe("invited_guest");
  const panel = await openAdminFromProfile(page);
  const rows = panel.getByRole("listitem");
  const search = panel.getByLabel("Имя или Telegram ID");
  const more = panel.getByRole("button", { name: "Показать ещё" });
  await expect(rows).toHaveCount(20);
  await expect(panel.getByText(/ОченьДлинноеИмя/)).toBeVisible();
  await capture(page, "members");
  await more.click();
  await expect(rows).toHaveCount(24);
  await expect(more).toHaveCount(0);
  const pinned = rows.filter({ hasText: "ID 987654322" });
  await expect(pinned).toContainText("Постоянный доступ (сервер)");
  await expect(pinned).toContainText("Постоянный доступ закреплён на сервере");
  await panel.getByRole("link", { name: "Приглашения", exact: true }).click();
  await expect(panel.getByText("Приглашений пока нет")).toBeVisible();
  await panel.getByRole("link", { name: "Участники", exact: true }).click();
  await expect(rows).toHaveCount(24);

  await search.fill("несуществующий");
  await expect(panel.getByText("Участники не найдены")).toBeVisible();
  await expect(search).toBeFocused();
  await capture(page, "empty");
  await search.fill("дмитрий");
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText("Дмитрий Кириллица");
  await expect(rows).toContainText("Приглашение");
  await rows.getByRole("button", { name: "Выдать доступ", exact: true }).click();
  await rows.getByLabel("Заметка (необязательно)").fill("Доступ для участника клуба");
  await capture(page, "whitelist");
  const confirm = rows.getByRole("button", { name: "Подтвердить" });
  await confirm.click();
  await expect(rows).toContainText("Постоянный доступ");
  await expect(rows).toContainText("Доступ для участника клуба");
  async function checkSession(status: string, carLimit: number) {
    const session: SessionResponse = await (await request.get("/api/v1/auth/session")).json();
    expect(session.user?.id).toBe(before.user?.id);
    expect(session.access?.status).toBe(status);
    expect(session.user?.carLimit).toBe(carLimit);
  }
  await checkSession("club_member", 5);

  const remove = rows.getByRole("button", { name: "Убрать доступ" });
  await remove.click();
  await rows.getByRole("button", { name: "Отмена" }).click();
  await expect(remove).toBeFocused();
  await remove.click();
  await confirm.click();
  await expect(rows).toContainText("Гость");
  await expect(rows).toContainText("Доступ для участника клуба");
  await checkSession("invited_guest", 1);

  await search.fill("987654322");
  await expect(pinned).toBeVisible();
  await panel.getByRole("button", { name: "Очистить поиск" }).click();
  await expect(search).toBeFocused();
  await expect(search).toHaveValue("");
  await expect(rows).toHaveCount(24);
});

test("при повторной догрузке после 503 сохраняется первая страница без дублей", async ({ page, request }) => {
  await seedMembers(request, "Догрузка ", 601000001);
  const panel = await openAdmin(page);
  await panel.getByLabel("Имя или Telegram ID").fill("Догрузка");
  const rows = panel.getByRole("listitem");
  await expect(rows).toHaveCount(20);
  await expect(rows.filter({ hasText: "Догрузка" })).toHaveCount(20);
  let unblock!: () => void;
  const release = new Promise<void>((resolve) => { unblock = resolve; });
  let attempts = 0;
  await page.route("**/api/v1/admin/users?*offset=20", async (route) => {
    if (++attempts > 2) return route.continue();
    await release;
    return route.fulfill({ status: 503, json: { error: { code: "unavailable", message: "Unavailable" } } });
  });
  await panel.getByRole("button", { name: "Показать ещё" }).click();
  try {
    await expect(panel.getByRole("button", { name: "Загружаем…" })).toBeDisabled();
  } finally { unblock(); }
  for (let i = 0; i < 2; i++) {
    await expect(panel.getByRole("alert")).toContainText("Сервер временно не отвечает");
    await expect(rows).toHaveCount(20);
    const retry = panel.getByRole("button", { name: "Повторить" });
    await retry.scrollIntoViewIfNeeded();
    if (!i) await capture(page, "retry");
    await retry.click();
  }
  await expect(rows).toHaveCount(22);
  expect(new Set(await rows.allTextContents()).size).toBe(22);
  await expect(panel.getByRole("alert")).toHaveCount(0);
  await expect(rows.nth(20)).toBeFocused();
  expect(attempts).toBe(3);
});

isolatedTest("ручной доступ не выдаёт приглашений, владелец может отозвать ссылку", async ({ page, request }) => {
  const member = await login(request, 700000001, "Клубный Автор");
  const panel = await openAdmin(page);
  const grant = await page.request.put(`/api/v1/admin/users/${member.user!.id}/whitelist`, {
    data: { whitelisted: true },
  });
  expect(grant.status()).toBe(204);
  const issue = (key: string) => request.post("/api/v1/invites", { headers: { "Idempotency-Key": key } });
  expect((await issue("e2e-k1")).status()).toBe(409);
  expect(await (await request.get("/api/v1/invites")).json()).toMatchObject({ remaining: 0, quota: 0 });

  await panel.getByRole("link", { name: "Приглашения", exact: true }).click();
  await panel.getByRole("button", { name: "Создать приглашение", exact: true }).click();
  await expect(panel.getByRole("button", { name: "Скопировать ссылку" })).toBeVisible();
  await expect(panel.getByRole("link", { name: "Поделиться в Telegram" })).toHaveAttribute("href", /^https:\/\/t.me\/share/);
  await page.context().setOffline(true);
  const createInvite = panel.getByRole("button", { name: "Создать приглашение", exact: true });
  await expect(createInvite).toBeDisabled();
  await expect(createInvite).toHaveAccessibleDescription("Подключитесь к интернету, чтобы создать приглашение.");
  await expect(panel.getByRole("button", { name: "Скопировать ссылку" })).toBeEnabled();
  await page.context().setOffline(false);
  await expect(createInvite).toBeEnabled();
  const row = panel.getByRole("listitem").first();
  await row.getByRole("button", { name: "Отозвать", exact: true }).click();
  await expect(row).toContainText("Отзыв не возвращает приглашение");
  await row.getByRole("button", { name: "Подтвердить" }).click();
  await expect(row).toContainText("Отозвано");
  await expect(row.locator("time")).toHaveCount(2);
  await capture(page, "invites");
  expect(await (await page.request.get("/api/v1/invites")).json()).toMatchObject({
    remaining: null, quota: null, invites: [{ revokedAt: expect.any(String) }],
  });
});

isolatedTest("аналитика по сохранённому расходу, выбор дня и переключение разделов", async ({ page }) => {
  const panel = await openAdmin(page);
  const { path } = await getActiveCar(page.request);
  const expense = await page.request.post(`${path}/expenses`, {
    data: { category: "fuel", amountKopecks: 250000, comment: "АИ-100" } satisfies CreateExpenseRequest,
  });
  expect(expense.status()).toBe(201);
  const analyticsTab = panel.getByRole("link", { name: "Аналитика", exact: true });
  await analyticsTab.click();
  const report = panel.getByRole("region", { name: "Продуктовая аналитика" });
  const metric = (name: string) => report.locator(".analytics-metric", { hasText: name }).locator("strong");
  await expect(metric("Активные пользователи")).toHaveText("1");
  await expect(metric("Полезные действия")).toHaveText("1");
  await expect(report.getByText(/Дельты к прошлому периоду скрыты/)).toBeVisible();
  const toggle = report.getByRole("button", { name: /^Фильтры/ });
  if (page.viewportSize()!.width <= 600) {
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(metric("Активные пользователи")).toBeInViewport();
  }
  await capture(page, "analytics");
  const day = report.getByLabel("День на графике");
  for (const days of [7, 90]) {
    const preset = report.getByRole("button", { name: `${days} дней` });
    await preset.click();
    await expect(preset).toHaveAttribute("aria-pressed", "true");
    await expect(day.locator("option")).toHaveCount(days);
  }
  const actions = report.getByRole("button", { name: "Действия", exact: true });
  await actions.click();
  await expect(actions).toHaveAttribute("aria-pressed", "true");
  await expect(report.getByText(/Активных:.*Действий: 1/)).toBeVisible();
  const canvas = report.locator(".analytics-chart-canvas");
  await canvas.click({ position: { x: 2, y: 30 } });
  const firstDay = await day.locator("option").first().getAttribute("value");
  await expect(day).toHaveValue(firstDay!);
  await expect(report.getByText(/Активных:.*Действий: 0/)).toBeVisible();
  await day.selectOption({ index: 42 });
  const selected = await day.inputValue();
  const box = await report.locator(".analytics-chart-dot-html").boundingBox();
  expect(box!.width).toBeGreaterThan(0);
  expect(box!.width).toBeCloseTo(box!.height, 1);
  await canvas.evaluate((el) => el.scrollIntoView({ block: "center" }));
  await capture(page, "chart-90");
  await panel.getByRole("link", { name: "Участники", exact: true }).click();
  await analyticsTab.click();
  await expect(day).toHaveValue(selected);
  await expect(actions).toHaveAttribute("aria-pressed", "true");
  if (await toggle.getAttribute("aria-expanded") === "false") await toggle.click();
  const users = report.getByLabel("Пользователи", { exact: true });
  const channel = report.getByLabel("Канал", { exact: true });
  await channel.selectOption("web");
  await users.selectOption("returning");
  const presetResponse = page.waitForResponse(response => {
    const url = new URL(response.url());
    return url.pathname === "/api/v1/admin/analytics" &&
      url.searchParams.get("segment") === "all" && url.searchParams.get("source") === "all";
  });
  await report.getByRole("button", { name: "7 дней" }).click();
  await presetResponse;
  await expect(day.locator("option")).toHaveCount(7);
  await expect(users).toHaveValue("returning");
  await expect(channel).toHaveValue("web");
  await expect(report.getByText(/Для группы «Зарегистрированы раньше»/)).toHaveCount(0);
  await report.getByRole("button", { name: "Применить" }).click();
  await expect(report.getByText(/Для группы «Зарегистрированы раньше» когорты по дате регистрации не строятся/)).toBeVisible();
  await users.selectOption("all");
  await report.getByRole("button", { name: "Применить" }).click();
  await expect(report.getByText(/Для группы «Зарегистрированы раньше»/)).toHaveCount(0);
});

test("семейный доступ: ссылка открывает только выбранную машину до подтверждения исключения", async ({ page, browser, baseURL }) => {
  await login(page.request, 987654321, "Владелец");
  const first = await getActiveCar(page.request);
  const created = await page.request.post("/api/v1/cars", { data: { name: "Семейная BMW" } });
  await expect(created).toBeOK();
  const { car }: CreateCarResponse = await created.json();
  await page.goto("/");
  const profile = await openProfile(page, "family");
  await expect(profile.getByRole("button", { name: /Семейный доступ/ })).toHaveAttribute("aria-expanded", "true");
  const picker = profile.getByLabel("Машина для приглашения");
  await expect(picker).toHaveValue(String(first.car.id));
  const sharing = profile.getByRole("region", { name: "Открыть доступ к машине" });
  const role = sharing.getByLabel("Роль по приглашению");
  await expect(role).toHaveValue("viewer");
  await role.selectOption("editor");
  await picker.selectOption({ label: car.name });
  await expect(role).toHaveValue("viewer");
  await role.selectOption("fuel_only");
  const toggle = profile.getByRole("button", { name: /Семейный доступ/ });
  await toggle.click();
  await toggle.click();
  await expect(role).toHaveValue("viewer");
  await expect(role).toHaveAccessibleDescription("Может просматривать автомобиль и его записи.");
  await expect(sharing).not.toContainText("смогут записывать");
  await expect(profile.getByRole("form", { name: "Принять приглашение" })).toBeVisible();
  await role.selectOption("editor");
  await page.route("**/api/v1/family", route => route.fulfill({
    status: 503, json: { error: { code: "unavailable", message: "Unavailable" } },
  }), { times: 1 });
  await profile.getByRole("button", { name: "Ссылка для семьи", exact: true }).click();

  const invite = profile.getByRole("list", { name: "Приглашения в семью" }).getByRole("listitem");
  await expect(invite).toContainText(car.name);
  await expect(invite).toContainText("Редактор");
  await expect(role).toHaveValue("viewer");
  const urlEl = invite.locator(".family-invite-url");
  await expect(urlEl).toBeVisible();
  const fullInviteUrl = (await urlEl.textContent())!.trim();
  expect(fullInviteUrl).toContain("https://t.me/checkin_test_bot?start=fam_");
  await expect(profile.getByRole("button", { name: "Скопировать", exact: true })).toBeVisible();
  await expect(profile.getByRole("link", { name: "Поделиться в Telegram" })).toBeVisible();

  const retryList = profile.getByRole("button", { name: "Повторить", exact: true });
  await expect(retryList).toBeVisible();
  await expect(profile.getByRole("button", { name: "Ссылка для семьи", exact: true })).toBeDisabled();
  await retryList.click();
  await expect(retryList).toBeHidden();
  await expect(urlEl).toHaveText(fullInviteUrl);
  await capture(page, "family");
  const revoke = profile.getByRole("button", { name: /Отозвать приглашение/ });
  await revoke.click();
  await profile.getByRole("button", { name: "Отмена", exact: true }).click();
  await expect(revoke).toBeFocused();
  await page.context().setOffline(true);
  await expect(revoke).toBeDisabled();
  await expect(profile.getByRole("button", { name: "Ссылка для семьи" })).toBeDisabled();
  await expect(profile.getByRole("button", { name: "Создать приглашение" })).toHaveCount(0);
  await page.context().setOffline(false);
  await expect(revoke).toBeEnabled();

  const spouseCtx = await browser.newContext({ baseURL });
  const spousePage = await spouseCtx.newPage();
  await spousePage.route("https://telegram.org/**", (route) => route.abort());
  const spouse = await login(spousePage.request, 700000099, "Супруга Редактор");
  await spousePage.goto("/");
  const spouseProfile = await openProfile(spousePage, "family");
  await expect(spouseProfile.getByRole("button", { name: /Семейный доступ/ })).toHaveAttribute("aria-expanded", "true");
  await spouseProfile.getByLabel("Ссылка или код семейного приглашения").fill(fullInviteUrl);
  await spouseProfile.getByRole("button", { name: "Принять", exact: true }).click();
  await expect(spouseProfile.getByLabel("Ссылка или код семейного приглашения")).toHaveValue("");
  await expect(spouseProfile.getByLabel("Машина для приглашения").locator("option"))
    .toHaveText(spouse.cars!.map((own) => own.name));
  const accepted = spouseProfile.getByRole("status").filter({ hasText: "Приглашение принято." });
  await expect(accepted).toContainText(car.name);
  await expect(accepted).toContainText("Редактор");
  await accepted.getByRole("button", { name: `Открыть «${car.name}»` }).click();
  await expect(spouseProfile).toBeHidden();
  await expect(spousePage.locator(".auto-id")).toContainText(car.name);
  const spouseGarage = await openProfile(spousePage, "garage");
  const active = spouseGarage.getByRole("list", { name: "Активные машины" });
  await expect(active.getByRole("listitem")).toHaveCount(2);
  await expect(active).toContainText(car.name);
  expect((await spousePage.request.get(first.path)).status()).toBe(404);

  await page.reload();
  const reloadedProfile = await openProfile(page, "family");
  await expect(reloadedProfile.getByRole("button", { name: /Семейный доступ/ })).toHaveAttribute("aria-expanded", "true");
  const memberItem = reloadedProfile.getByRole("list", { name: "Участники семьи" }).getByRole("listitem").filter({ hasText: "Супруга Редактор" });
  await expect(memberItem).toContainText(car.name);
  await expect(memberItem.getByRole("combobox")).toHaveValue("editor");
  await expect(reloadedProfile.getByLabel("Роль по приглашению")).toHaveValue("viewer");
  const pickerRole = memberItem.getByRole("combobox");
  const applyRole = memberItem.getByRole("button", { name: "Применить роль" });
  const roleRequests: string[] = [];
  page.on("request", request => {
    if (request.method() === "PATCH" && request.url().endsWith(`/cars/${car.id}/family/members/${spouse.user!.id}`)) {
      roleRequests.push(request.postDataJSON().role);
    }
  });
  await pickerRole.selectOption("viewer");
  await applyRole.click();
  await expect(applyRole).toBeHidden();
  await expect(pickerRole).toHaveValue("viewer");
  await pickerRole.selectOption("editor");
  await expect(pickerRole).toHaveAccessibleDescription("Может добавлять записи, редактировать свои записи и назначать задачи.");
  await expect(memberItem).toContainText("Сейчас — Наблюдатель.");
  await memberItem.getByRole("button", { name: "Отмена", exact: true }).click();
  await expect(pickerRole).toHaveValue("viewer");
  expect(roleRequests).toEqual(["viewer"]);
  await pickerRole.selectOption("editor");
  await applyRole.click();
  await expect(applyRole).toBeHidden();
  await expect(pickerRole).toHaveValue("editor");
  expect(roleRequests).toEqual(["viewer", "editor"]);
  await memberItem.getByRole("button", { name: /Исключить/ }).click();
  await memberItem.getByRole("button", { name: "Отмена", exact: true }).click();
  await expect(await spousePage.request.get(`/api/v1/cars/${car.id}`)).toBeOK();
  await memberItem.getByRole("button", { name: /Исключить/ }).click();
  await memberItem.getByRole("button", { name: "Подтвердить", exact: true }).click();
  await expect(memberItem).toHaveCount(0);
  expect((await spousePage.request.get(`/api/v1/cars/${car.id}`)).status()).toBe(404);
  await spouseCtx.close();
  await reloadedProfile.getByRole("button", { name: "Ссылка для семьи" }).click();
  await expect(invite).toContainText("Наблюдатель");
  await revoke.click();
  await reloadedProfile.getByRole("button", { name: "Подтвердить", exact: true }).click();
  await expect(revoke).toHaveCount(0);
  await expect(reloadedProfile.getByRole("button", { name: /Семейный доступ/ })).toContainText("Занято 0 из 3 мест");
});

isolatedTest("конфликты 409 остаются в обновлённых строках, поиск сохраняется", async ({ page, request }) => {
  const guest = await login(request, 800000001, "Тест Конфликт");
  const panel = await openAdmin(page);
  const search = panel.getByLabel("Имя или Telegram ID");
  await search.fill("Тест Конфликт");
  const rows = panel.getByRole("listitem");
  await expect(rows).toHaveCount(1);

  let locked = false;
  let redeemed = false;
  await page.route("**/api/v1/admin/summary", async (route) => {
    const response = await route.fetch();
    const json: AdminSummary = await response.json();
    if (locked) { json.clubMembers++; json.invitedGuests--; }
    if (redeemed) { json.activeInvites--; json.redeemedInvites++; }
    await route.fulfill({ response, json });
  });
  await page.route("**/api/v1/admin/users/*/whitelist", (route) => {
    locked = true;
    return route.fulfill({ status: 409, json: {
      error: { code: "whitelist_locked", message: "Этот аккаунт закреплён в настройках сервера." },
    } });
  });
  await page.route("**/api/v1/admin/users?*", async (route) => {
    const response = await route.fetch();
    const json: AdminUsersResponse = await response.json();
    if (locked) {
      for (const user of json.users) {
        if (user.id === guest.user!.id) Object.assign(user, {
          whitelistLocked: true, whitelisted: true, accessStatus: "club_member", accessSource: "whitelist",
        });
      }
    }
    await route.fulfill({ response, json });
  });
  await rows.getByRole("button", { name: "Выдать доступ", exact: true }).click();
  await rows.getByRole("button", { name: "Подтвердить" }).click();
  await expect(rows).toContainText("Постоянный доступ закреплён на сервере");
  await expect(rows.getByRole("alert")).toContainText("Этот аккаунт закреплён в настройках сервера.");
  await expect(rows).toBeFocused();
  await expect(panel.locator(".admin-stats dd")).toHaveText(["3", "3", "0", "0"]);
  await capture(page, "whitelist-conflict");

  await panel.getByRole("link", { name: "Приглашения", exact: true }).click();
  await panel.getByRole("button", { name: "Создать приглашение", exact: true }).click();
  await expect(rows).toContainText("Активно");
  await page.route("**/api/v1/admin/invites/*", (route) => {
    redeemed = true;
    return route.fulfill({ status: 409, json: {
      error: { code: "invite_redeemed", message: "По этому приглашению уже вступили в бету." },
    } });
  });
  await page.route("**/api/v1/admin/invites?*", async (route) => {
    const response = await route.fetch();
    const json = await response.json();
    if (redeemed) Object.assign(json.invites[0], {
      redeemedAt: new Date().toISOString(), redeemedBy: { telegramId: 999111, displayName: "Успевший Гость" },
    });
    await route.fulfill({ response, json });
  });
  await rows.getByRole("button", { name: "Отозвать", exact: true }).click();
  await rows.getByRole("button", { name: "Подтвердить" }).click();
  await expect(rows).toContainText("Принято");
  await expect(rows.locator("time")).toHaveCount(2);
  await expect(rows.getByRole("alert")).toContainText("По этому приглашению уже вступили в бету.");
  await expect(rows).toBeFocused();
  await expect(panel.getByRole("button", { name: "Скопировать ссылку" })).toHaveCount(0);
  await expect(panel.locator(".admin-stats dd")).toHaveText(["0", "1", "0"]);
  await capture(page, "invite-conflict");
  await rows.getByRole("button", { name: "Скрыть ошибку" }).click();
  await expect(rows.getByRole("alert")).toHaveCount(0);

  await panel.getByRole("link", { name: "Участники", exact: true }).click();
  await expect(search).toHaveValue("Тест Конфликт");
  await expect(rows.getByRole("alert")).toBeVisible();
  await rows.getByRole("button", { name: "Скрыть ошибку" }).click();
  await expect(rows.getByRole("alert")).toHaveCount(0);
});

test("при смене периода 503 сохраняет предыдущий отчёт, повтор загружает новый", async ({ page }) => {
  const panel = await openAdmin(page);
  await panel.getByRole("link", { name: "Аналитика", exact: true }).click();
  const options = panel.getByLabel("День на графике").locator("option");
  await expect(options).toHaveCount(30);
  await page.route("**/api/v1/admin/analytics?*", (route) => route.fulfill({
    status: 503, json: { error: { code: "unavailable", message: "Unavailable" } },
  }), { times: 1 });
  await panel.getByRole("button", { name: "7 дней", exact: true }).click();
  await expect(panel.getByRole("alert")).toContainText("Сервер временно не отвечает");
  await expect(panel.getByRole("alert")).toContainText("предыдущий отчёт");
  await expect(options).toHaveCount(30);
  await panel.getByRole("button", { name: "Повторить" }).click();
  await expect(options).toHaveCount(7);
  await expect(panel.getByRole("alert")).toHaveCount(0);
});

test("офлайн блокирует изменения во всех разделах, онлайн обновляет данные", async ({ page, request }) => {
  const panel = await openAdmin(page);
  await expect(panel.getByRole("listitem").first()).toBeVisible();
  await panel.getByRole("link", { name: "Аналитика", exact: true }).click();
  await expect(panel.getByText("Полезные действия")).toBeVisible();
  await page.context().setOffline(true);
  await expect(panel.getByText("Для управления бетой нужен интернет.")).toBeVisible();
  await expect(panel.getByRole("status")).toHaveCount(1);
  await expect(panel.getByRole("button", { name: "7 дней", exact: true })).toBeDisabled();
  await capture(page, "offline");
  await panel.getByRole("link", { name: "Приглашения", exact: true }).click();
  await expect(panel.getByRole("button", { name: "Создать приглашение" })).toBeDisabled();
  await expect(panel.getByRole("alert")).toHaveCount(0);
  await panel.getByRole("link", { name: "Участники", exact: true }).click();
  await login(request, 888000001, "Появился в офлайне");
  await expect(panel.getByText("Появился в офлайне")).toHaveCount(0);
  await page.context().setOffline(false);
  await expect(panel.getByText("Появился в офлайне")).toBeVisible();
  await expect(panel.getByRole("alert")).toHaveCount(0);
});

test("у разделов свои адреса, история сохраняет поиск, из любой глубины можно вернуться в гараж", async ({ page }) => {
  const panel = await openAdmin(page);
  const title = panel.getByRole("heading", { name: "Участники", level: 1 });
  await expect(title).toBeFocused();
  const nav = panel.getByRole("navigation", { name: "Разделы управления" });
  await expect(nav.getByRole("link", { name: "Участники" })).toHaveAttribute("aria-current", "page");
  const search = panel.getByLabel("Имя или Telegram ID");
  await search.fill("987654322");
  await expect(panel.getByRole("listitem")).toHaveCount(1);
  await nav.getByRole("link", { name: "Приглашения" }).click();
  await expect(page).toHaveURL(/\/admin\/invites$/);
  await expect(panel.getByText("Приглашений пока нет")).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(/\/admin$/);
  await expect(search).toHaveValue("987654322");
  await page.goForward();
  await expect(nav.getByRole("link", { name: "Приглашения" })).toHaveAttribute("aria-current", "page");
  await nav.getByRole("link", { name: "Аналитика" }).click();
  await expect(page).toHaveURL(/\/admin\/analytics$/);
  await page.reload();
  await expect(panel.getByText("Полезные действия")).toBeVisible();
  await panel.getByRole("button", { name: "В гараж" }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole("button", { name: "Профиль и настройки", exact: true })).toBeFocused();
});

test("прямой вход в аналитику после авторизации не загружает список участников", async ({ page }) => {
  const requests: string[] = [];
  page.on("request", (req) => {
    if (req.url().includes("/api/v1/admin/")) requests.push(new URL(req.url()).pathname);
  });
  await page.goto("/admin/analytics");
  await expect(page.getByRole("region", { name: "Управление бетой" })).toHaveCount(0);
  await page.getByRole("button", { name: "Локальный вход (dev)" }).click();
  await expect(page.getByText("Полезные действия")).toBeVisible();
  expect([...new Set(requests)]).toEqual(["/api/v1/admin/analytics"]);
  await page.getByRole("button", { name: "В гараж" }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole("button", { name: "Профиль и настройки", exact: true })).toBeFocused();
});

test("участнику клуба недоступны кнопка профиля, прямые ссылки и административные запросы", async ({ page }) => {
  const member = await login(page.request, 987654322, "Участник из whitelist");
  expect(member.access?.status).toBe("club_member");
  expect(member.isAdmin).toBeFalsy();
  const requests: string[] = [];
  page.on("request", (req) => {
    if (req.url().includes("/api/v1/admin/")) requests.push(req.url());
  });
  for (const path of ["/admin", "/admin/invites", "/admin/analytics", "/admin/ops"]) {
    await page.goto(path);
    await expect(page.getByRole("heading", { name: "Раздел доступен только администраторам" })).toBeVisible();
    expect(new URL(page.url()).pathname).toBe(path);
    await expect(page.getByRole("navigation", { name: "Разделы управления" })).toHaveCount(0);
    await page.getByRole("button", { name: "В гараж" }).click();
    await expect(page).toHaveURL(/\/$/);
    const profile = await openProfile(page);
    await expect(profile.getByRole("button", { name: "Управление бетой" })).toHaveCount(0);
    await expect(profile.getByText("Администратор", { exact: true })).toHaveCount(0);
    await expect(page.getByRole("navigation", { name: "Разделы управления" })).toHaveCount(0);
  }
  expect(requests).toEqual([]);
  const denied = await page.request.get("/api/v1/admin/users");
  expect(denied.status()).toBe(403);
  expect((await denied.json()).error.code).toBe("admin_required");
});

test("an unattended admin page locks on the server deadline without a new request", async ({ page }) => {
  await page.route("**/api/v1/admin/**", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, headers: { ...response.headers(), "x-checkin-admin-seconds": "2" } });
  });
  const panel = await openAdmin(page);
  await expect(panel.getByRole("listitem").first()).toBeVisible();
  await expect(page.getByRole("heading", { name: "Подтвердите вход в раздел управления" })).toBeVisible();
  await expect(panel).toHaveCount(0);
  await page.getByRole("button", { name: "В гараж" }).click();
  await expect(page.getByRole("button", { name: "Профиль и настройки", exact: true })).toBeVisible();
});

test("admin expiry hides private data and keeps the garage open", async ({ page }) => {
  await page.route("**/api/v1/auth/session", async (route) => {
    const response = await route.fetch();
    const session: SessionResponse = await response.json();
    await route.fulfill({ response, json: {
      ...session, dadgLinked: true, authModes: { ...session.authModes, dadgId: true },
    } });
  });
  const panel = await openAdmin(page);
  await expect(panel.getByRole("listitem").first()).toBeVisible();
  await page.route("**/api/v1/admin/**", (route) => route.fulfill({
    status: 403, json: { error: { code: "reauth_required", message: "Sign in again" } },
  }));
  await panel.getByRole("button", { name: "Обновить" }).click();
  const signIn = page.getByRole("link", { name: /DADG ID/ });
  await expect(signIn).toBeVisible();
  const url = new URL(await signIn.getAttribute("href") ?? "", page.url());
  expect(url.pathname).toBe("/api/v1/auth/dadg/login");
  expect(url.searchParams.get("reauth")).toBe("1");
  expect(url.searchParams.get("return_to")).toBe("/admin");
  await expect(panel).toHaveCount(0);
  await page.getByRole("button", { name: "В гараж" }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole("button", { name: "Профиль и настройки", exact: true })).toBeVisible();
});

test("после смены аккаунта ответ 403 закрывает админку и убирает данные из профиля", async ({ page }) => {
  const panel = await openAdmin(page);
  await expect(panel.getByRole("listitem").first()).toBeVisible();
  await login(page.request, 987654322, "Другой аккаунт");
  const denied = page.waitForResponse(response =>
    response.status() === 403 && new URL(response.url()).pathname.startsWith("/api/v1/admin/"));
  await panel.getByRole("button", { name: "Обновить" }).click();
  const response = await denied;
  expect((await response.json()).error.code).toBe("admin_required");
  await expect(page.getByRole("heading", { name: "Раздел доступен только администраторам" })).toBeVisible();
  await expect(page).toHaveURL(/\/admin$/);
  await expect(panel).toHaveCount(0);
  await expect(page.locator(".admin-page, .admin-detail")).toHaveCount(0);
  await page.getByRole("button", { name: "В гараж" }).click();
  await expect(page).toHaveURL(/\/$/);
  const profile = await openProfile(page);
  await expect(profile).toContainText("987654322");
  await expect(profile).not.toContainText("987654321");
  await expect(profile.getByText("Администратор", { exact: true })).toHaveCount(0);
  await expect(profile.getByRole("button", { name: "Управление бетой" })).toHaveCount(0);
});

test("кнопка Telegram возвращает на предыдущий раздел, затем в гараж, в том числе по прямой ссылке", async ({ page }) => {
  await installTelegramBackButton(page);
  const back = () => page.evaluate(() => window.dispatchEvent(new Event("telegram-back")));
  const visible = () => page.evaluate(() => window.Telegram?.WebApp?.BackButton?.isVisible);
  const panel = await openAdmin(page);
  await panel.getByRole("link", { name: "Приглашения" }).click();
  await expect(page).toHaveURL(/\/admin\/invites$/);
  await expect.poll(visible).toBe(true);
  await back();
  await expect(page).toHaveURL(/\/admin$/);
  await expect(panel.getByRole("listitem").first()).toBeVisible();
  await capture(page, "telegram");
  await back();
  await expect(page).toHaveURL(/\/$/);
  await expect.poll(visible).toBe(false);
  await page.goto("/admin/analytics");
  await expect(panel.getByText("Полезные действия")).toBeVisible();
  await expect.poll(visible).toBe(true);
  await back();
  await expect(page).toHaveURL(/\/$/);
  await expect.poll(visible).toBe(false);
});

test("заметка из 200 символов сохраняется один раз, во время запроса ввод заблокирован", async ({ page, request }) => {
  await login(request, 654000007, "Участник клуба");
  await page.addInitScript(() => localStorage.setItem("checkin_theme_pref", "light"));
  const panel = await openAdmin(page);
  await panel.getByLabel("Имя или Telegram ID").fill("654000007");
  const row = panel.getByRole("listitem").filter({ hasText: "654000007" });
  await row.getByRole("button", { name: "Выдать доступ", exact: true }).click();
  const field = row.getByLabel("Заметка (необязательно)");
  const note = "🚗" + "Проверка".repeat(24) + "1234567";
  await field.fill(note + "лишнее");
  await expect(field).toHaveValue(note);
  await expect(row.getByText("200 из 200")).toBeVisible();
  let unblock!: () => void;
  const release = new Promise<void>((resolve) => { unblock = resolve; });
  let attempts = 0;
  await page.route("**/api/v1/admin/users/*/whitelist", async (route) => {
    attempts++;
    await release;
    await route.continue();
  });
  await row.getByRole("button", { name: "Подтвердить" }).click();
  try {
    await expect(row.getByRole("button", { name: "Сохраняем…" })).toBeDisabled();
    await expect(row.getByRole("button", { name: "Отмена" })).toBeDisabled();
    await expect(field).not.toBeEditable();
    await expect(row).toBeFocused();
  } finally { unblock(); }
  await expect(row.getByText(note, { exact: true })).toBeVisible();
  await expect(row.getByRole("button", { name: "Убрать доступ" })).toBeVisible();
  await capture(page, "note-light");
  expect(attempts).toBe(1);
});

isolatedTest("вторая страница приглашений сохраняет предыдущие ссылки, прокрутку и действия", async ({ page }) => {
  const panel = await openAdmin(page);
  for (let i = 0; i < 21; i++) {
    const created = await page.request.post("/api/v1/invites", { headers: { "Idempotency-Key": "page-" + i } });
    expect(created.status()).toBe(201);
  }
  await panel.getByRole("link", { name: "Приглашения" }).click();
  const items = panel.getByRole("listitem");
  await expect(items).toHaveCount(20);
  await expect(panel.getByText("Приглашения без ограничений")).toBeVisible();
  await panel.getByRole("button", { name: "Показать ещё" }).click();
  await expect(items).toHaveCount(21);
  const last = items.last();
  await expect(last).toBeFocused();
  const titles = await items.locator("strong").allTextContents();
  expect(new Set(titles).size).toBe(21);
  await panel.getByRole("link", { name: "Участники" }).click();
  await panel.getByRole("link", { name: "Приглашения" }).click();
  await expect(items).toHaveCount(21);
  await expect(last).toBeInViewport();
  await last.getByRole("button", { name: "Отозвать" }).click();
  await last.getByRole("button", { name: "Подтвердить" }).click();
  await expect(last).toContainText("Отозвано");
  await expect(items).toHaveCount(21);
  await expect(panel.locator(".admin-stats dd")).toHaveText(["20", "0", "1"]);
});

isolatedTest("система показывает только административные данные, переживает сбой и устаревание замера", async ({ page }) => {
  await login(page.request, 987654321, "Владелец");
  const requests = new Set<string>();
  page.on("request", req => {
    const path = new URL(req.url()).pathname;
    if (path.startsWith("/api/v1/admin/")) requests.add(path);
  });
  if (page.viewportSize()?.width === 360) await page.setViewportSize({ width: 320, height: 700 });
  await page.goto("/admin/ops");
  await expect(page.getByRole("link", { name: "Система" })).toHaveAttribute("aria-current", "page");
  await expect(page.getByText(/Нет данных VPS/)).toBeVisible();
  await expect(page.getByText("Открытых ошибок нет.")).toBeVisible();
  expect([...requests].sort()).toEqual(["/api/v1/admin/errors", "/api/v1/admin/ops"]);
  let age = 0;
  await page.route("**/api/v1/admin/ops", async route => {
    const response = await route.fetch();
    const data = await response.json();
    const at = Math.floor(Date.parse(data.checkedAt) / 1000);
    await route.fulfill({ json: { ...data, sqlite: { ...data.sqlite, journalMode: "postgres" }, host: {
      checkedAt: at - age, backupAt: at - 1000, backupOK: true, supportOK: true, monitorOK: true,
      diskPercent: 28, memoryPercent: 42, loadPerCore: 0.31, activeAlerts: 0, pendingAlerts: 0,
      history: Array.from({ length: 12 }, (_, i) => ({ at: at - age - (11-i)*300, requests: 150+i*100, errors: i })),
    } } });
  });
  await page.route("**/api/v1/admin/errors?*", route => route.fulfill({ status: 503, json: {} }));
  const captured = page.waitForResponse(r => {
    if (!r.url().endsWith("/api/v1/client-errors") || !r.ok()) return false;
    const body = r.request().postData();
    if (body === null) return false;
    try {
      const payload: unknown = JSON.parse(body);
      return typeof payload === "object" && payload !== null && "kind" in payload && payload.kind === "api_5xx";
    } catch {
      return false;
    }
  });
  await page.reload();
  await captured;
  await expect(page.getByText("База PostgreSQL")).toBeVisible();
  await expect(page.getByText(/Журнал WAL/)).toHaveCount(0);
  await expect(page.getByText("Подтверждена")).toBeVisible();
  await expect(page.getByText(/Не удалось загрузить ошибки/)).toBeVisible();
  await page.locator(".sys-traffic summary").click();
  await expect(page.getByText("1250 запросов · 5xx 11")).toBeVisible();
  await capture(page, "ops");
  await page.unroute("**/api/v1/admin/errors?*");
  age = 901;
  await page.getByRole("button", { name: "Обновить" }).click();
  await expect(page.getByText("Данные устарели")).toBeVisible();
  await expect(page.getByText("Подтверждена")).toHaveCount(0);
  await page.getByText(/#1 · api_5xx/).click();
  await expect(page.getByText(/Впервые .*последний раз/)).toBeVisible();
  await page.getByRole("link", { name: "Участники" }).click();
  await expect(page.locator(".admin-system")).toHaveCount(0);
});

for (const theme of ["light", "dark"] as const) {
  test("admin panels respect the saved " + theme + " theme", async ({ page }) => {
    await page.addInitScript(pref => localStorage.setItem("checkin_theme_pref", pref), theme);
    await page.emulateMedia({ colorScheme: theme === "light" ? "dark" : "light", reducedMotion: "reduce" });
    await openAdmin(page);
    await expect(page.locator(".admin-page")).toHaveCSS("background-color", theme === "dark" ? "rgb(0, 0, 0)" : "rgb(255, 255, 255)");
    await page.locator('.admin-nav a[href="/admin/ops"]').click();
    await expect(page.locator(".sys-card").first()).toBeVisible();
    await capture(page, "system");
  });
}
