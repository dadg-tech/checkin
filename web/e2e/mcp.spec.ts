import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { unzipSync } from "fflate";
import type { CreateMcpTokenResponse, SessionResponse } from "../../shared/types.ts";
import { closeProfile, expect, getActiveCar, openProfile, openVehicleView, test } from "./garage.ts";

async function openMcpSettings(page: Page) {
  const settings = await openProfile(page, "mcp");
  await settings.getByRole("button", { name: "Помощники в чате" }).click();
  return settings;
}

test("в режиме просмотра можно отключить интеграции, но нельзя выдать новые токены", async ({ page }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId: 840000021 } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.post("/api/v1/settings/mcp-tokens", { data: { name: "Assistant", scopes: ["read"] } })).toBeOK();
  await expect(await page.request.post(path + "/automation-tokens", { data: { name: "iOS", scope: "fuel" } })).toBeOK();
  await page.route("**/api/v1/auth/session", async route => {
    const session: SessionResponse = await (await route.fetch()).json();
    await route.fulfill({ json: {
      ...session,
      access: { status: "read_only", role: "read_only", source: "none", read_only: true, tier: "read_only", checkedAt: null },
    } satisfies SessionResponse });
  });
  await page.goto("/");
  const profile = await openMcpSettings(page);
  await expect(profile.getByRole("button", { name: /Создать ключ|Создать токен/ })).toHaveCount(0);
  await profile.getByRole("button", { name: "Отключить «Assistant»" }).click();
  await profile.getByRole("button", { name: "Подтвердить отключение" }).click();
  await expect(profile.getByText("Доступ для «Assistant» отключён")).toBeVisible();
  await closeProfile(page);
  const shortcuts = await openProfile(page, "shortcuts");
  await shortcuts.getByRole("button", { name: "Быстрые команды и умный дом" }).click();
  await expect(shortcuts.getByRole("button", { name: /Создать ключ|Создать токен/ })).toHaveCount(0);
  await shortcuts.getByRole("button", { name: "Отключить «iOS»" }).click();
  await shortcuts.getByRole("button", { name: "Подтвердить отключение" }).click();
  await expect(shortcuts.getByText("Подключение «iOS» отключено")).toBeVisible();
});

test("владелец выпускает токен, пишет через MCP и отзывает доступ", { tag: "@smoke" }, async ({ page, request, baseURL }, testInfo) => {
  await page.route("https://telegram.org/**", (route) => route.abort());
  await page.goto("/");
  await page.getByRole("button", { name: "Открыть демогараж" }).click();
  const settings = await openMcpSettings(page);
  const endpoint = new URL("/api/v1/mcp", baseURL).href;
  await expect(settings.getByText("Активных подключений пока нет.")).toBeVisible();
  const picker = settings.getByRole("group", { name: "Выберите помощника" });
  await expect(picker.getByRole("button")).toHaveText(["ChatGPT", "Grok Bot", "ГигаЧат"]);
  await expect(picker.getByRole("button", { name: "ChatGPT" })).toHaveAttribute("aria-pressed", "true");
  await expect(settings.getByRole("button", { name: "Создать ключ" })).toBeHidden();
  await expect(settings.getByText("Адрес гаража", { exact: true })).toBeHidden();
  const link = settings.getByRole("link", { name: "Открыть в ChatGPT" });
  const chat = new URL((await link.getAttribute("href"))!);
  expect(chat.origin).toBe("https://chatgpt.com");
  expect(chat.searchParams.get("q")).toContain("Check-in");
  expect(chat.searchParams.get("q")).not.toMatch(/Bearer|ckr_|cku_|localhost|127\.0\.0\.1/);
  await settings.getByText("Если чат открылся без сообщения").click();
  await expect(settings.getByRole("textbox", { name: "Сообщение для помощника" })).toHaveValue(chat.searchParams.get("q")!);
  await settings.getByRole("button", { name: "Обновить статус" }).click();
  await expect(settings.getByText(/Подключений ChatGPT пока нет/)).toBeVisible();
  await expect(settings.getByRole("link", { name: /Подключить гараж через Telegram/ })).toHaveAttribute("href", "https://sites.example/");
  await picker.getByRole("button", { name: "Grok Bot" }).click();
  await expect(settings.getByRole("link", { name: "Открыть в Grok Bot" })).toHaveAttribute("href", /^https:\/\/grok\.com\/\?q=/);
  await settings.getByText("Настроить вручную").click();
  const plugin = settings.getByRole("link", { name: /Скачать плагин Grok Bot/ });
  await expect(plugin).toBeVisible();
  await expect(settings.getByRole("button", { name: "Создать ключ" })).toBeHidden();
  if (testInfo.project.name === "desktop-1280") {
    const archive = await request.get((await plugin.getAttribute("href"))!);
    expect(archive.headers()["content-disposition"]).toContain("checkin-grok-bot.zip");
    const files = unzipSync(await archive.body());
    const expected = {
      ".cursor-plugin/plugin.json": "../integrations/checkin/grok-bot/.cursor-plugin/plugin.json",
      "mcp.json": "../integrations/checkin/grok-bot/mcp.json",
      "skills/checkin/SKILL.md": "../integrations/checkin/SKILL.md",
      "assets/checkin.svg": "../integrations/checkin/grok-bot/assets/checkin.svg",
    };
    expect(Object.keys(files).sort()).toEqual(Object.keys(expected).sort());
    for (const [name, path] of Object.entries(expected)) {
      expect(Buffer.from(files[name]!)).toEqual(readFileSync(path));
    }
    const manifest = JSON.parse(Buffer.from(files[".cursor-plugin/plugin.json"]!).toString());
    expect(manifest.variables.required).toEqual(["CHECKIN_MCP_URL"]);
    const config = JSON.parse(Buffer.from(files["mcp.json"]!).toString());
    // biome-ignore lint/suspicious/noTemplateCurlyInString: literal placeholder written to the generated config
    expect(config.mcpServers.checkin).toEqual({ url: "${CHECKIN_MCP_URL}" });
  }
  await picker.getByRole("button", { name: "ГигаЧат" }).click();
  await expect(settings.getByRole("link", { name: "Скопировать и открыть ГигаЧат" })).toHaveAttribute("href", "https://giga.chat/");
  await settings.getByText("Настроить вручную").click();
  await expect(settings.getByText(/В GigaAgent/)).toBeVisible();
  await expect(settings.getByRole("checkbox", { name: /История и расходы/ })).toBeChecked();
  await expect(settings.getByRole("checkbox")).toHaveCount(1);
  await expect(settings.getByRole("textbox", { name: "Адрес гаража" })).toHaveValue(endpoint);

  const rights = settings.getByRole("group", { name: "Что разрешить" });
  const write = rights.getByRole("checkbox", { name: /Добавление записей/ });
  const read = rights.getByRole("checkbox", { name: /История и расходы/ });
  const issue = settings.getByRole("button", { name: "Создать ключ" });
  await rights.getByText("Добавление и изменение записей").click();
  await expect(write).not.toBeChecked();
  await expect(read).toBeChecked();
  await expect(rights.getByRole("checkbox", { name: /^Паспорт и VIN/ })).toHaveCount(0);
  await rights.getByText("Машины, паспорт и VIN").click();
  await expect(rights.getByRole("checkbox")).toHaveCount(12);
  await expect(rights.getByRole("checkbox", { name: /^Паспорт и VIN/ })).not.toBeChecked();
  await expect(rights.getByRole("checkbox", { name: /Управление делами/ })).not.toBeChecked();
  await expect(rights.getByRole("checkbox", { name: /Изменение и удаление расходов/ })).not.toBeChecked();
  await expect(rights.getByRole("checkbox", { name: /Карточка и обложка/ })).not.toBeChecked();
  await read.uncheck();
  await expect(issue).toBeDisabled();
  await expect(rights.getByText("Выберите хотя бы одно право.")).toBeVisible();
  await read.check();
  await expect(issue).toBeEnabled();
  await expect(write).not.toBeChecked();
  await write.check();

  const clientName = "Клиент для гаража";
  const nameField = settings.getByRole("textbox", { name: "Название подключения" });
  await nameField.fill("   ");
  await issue.click();
  await expect(settings.getByRole("alert")).toHaveText("Введите название подключения.");
  await nameField.fill(clientName);
  const issuedResponse = page.waitForResponse((response) =>
    response.url().endsWith("/settings/mcp-tokens") && response.request().method() === "POST",
  );
  await issue.click();
  const issued = await issuedResponse;
  expect(issued.status()).toBe(201);
  const { token, item }: CreateMcpTokenResponse = await issued.json();
  expect(item.scopes.toSorted()).toEqual(["read", "write"]);
  await expect(read).toBeChecked();
  await expect(write).not.toBeChecked();
  const tokenField = settings.getByRole("textbox", { name: "Ключ для ГигаЧата" });
  await expect(tokenField).toHaveValue(token);
  if (testInfo.project.name === "chromium-320") {
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    await settings.getByRole("button", { name: "Копировать: Ключ для ГигаЧата" }).click();
    await expect(settings.getByText("Скопировано", { exact: true })).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(token);
  }

  const headers = {
    Authorization: `Bearer ${token}`,
    Accept: "application/json, text/event-stream",
    "MCP-Protocol-Version": "2025-11-25",
  };
  const post = (data: Record<string, unknown>) => request.post(endpoint, { headers, data: { jsonrpc: "2.0", ...data } });
  const init = await post({
    id: 1,
    method: "initialize",
    params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "garage-test", version: "1" } },
  });
  expect(init.ok()).toBe(true);
  expect((await init.json()).result.capabilities.tools).toBeDefined();
  expect((await post({ method: "notifications/initialized" })).status()).toBe(202);

  const tools = await post({ id: 5, method: "tools/list", params: {} });
  const names = (await tools.json()).result.tools.map((tool: { name: string }) => tool.name);
  expect(names).toContain("get_service_history");
  expect(names).toContain("add_odometer_reading");
  expect(names).not.toContain("get_car_passport");
  expect(names).not.toContain("complete_maintenance");
  expect(names).not.toContain("delete_expense");
  expect(names).not.toContain("initialize_garage");
  expect(names).not.toContain("archive_car");

  const params = {
    name: "add_odometer_reading",
    arguments: { idempotencyKey: "playwright-mcp-reading", recordedDate: "2020-12-08", odometerKm: 85031 },
  };
  const added = await post({ id: 2, method: "tools/call", params });
  const receipt = (await added.json()).result.structuredContent;
  expect(receipt).toEqual({ created: true, id: expect.any(Number) });
  const retried = await post({ id: 3, method: "tools/call", params });
  expect((await retried.json()).result.structuredContent).toEqual({ created: false, id: receipt.id });
  const { path } = await getActiveCar(page.request);
  const readings = await page.request.get(`${path}/odometer`);
  expect((await readings.json()).items).toMatchObject([{ id: receipt.id, odometerKm: 85031 }]);

  await closeProfile(page);
  await expect(settings).toBeHidden();
  const reopened = await openMcpSettings(page);
  await expect(reopened.getByText(clientName, { exact: true })).toBeVisible();
  await expect(reopened.getByText("Добавление записей · История и расходы", { exact: true })).toBeVisible();
  await expect(reopened.getByText(/Последнее использование/)).toBeVisible();
  await expect(reopened.getByRole("textbox", { name: "Ключ для ГигаЧата" })).toHaveCount(0);
  expect(await reopened.getByRole("region", { name: "Помощники" }).evaluate(
    (region) => region.scrollWidth <= region.clientWidth,
  )).toBe(true);
  await reopened.getByRole("button", { name: `Отключить «${clientName}»` }).click();
  await expect(reopened.getByRole("button", { name: "Отмена", exact: true })).toBeFocused();
  await reopened.getByRole("button", { name: "Подтвердить отключение" }).click();
  await expect(reopened.getByText(clientName, { exact: true })).toBeHidden();
  const revoked = await post({ id: 4, method: "tools/call", params });
  expect(revoked.status()).toBe(401);
});

test("помощник настраивает стартовую карточку после отдельного разрешения", async ({ page, request }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId: 987654324 } })).toBeOK();
  const { car, path } = await getActiveCar(page.request);
  await page.goto("/");
  const settings = await openMcpSettings(page);
  await settings.getByRole("button", { name: "ГигаЧат" }).click();
  await settings.getByText("Настроить вручную").click();
  await settings.getByText("Машины, паспорт и VIN").click();
  const manageCars = settings.getByRole("checkbox", { name: /Машины в гараже/ });
  await expect(manageCars).not.toBeChecked();
  await manageCars.check();
  await settings.getByRole("textbox", { name: "Название подключения" }).fill("Настройка гаража");
  const issuing = page.waitForResponse(response => response.url().endsWith("/settings/mcp-tokens") && response.request().method() === "POST");
  await settings.getByRole("button", { name: "Создать ключ" }).click();
  const issued = await issuing;
  expect(issued.status()).toBe(201);
  const { token, item }: CreateMcpTokenResponse = await issued.json();
  expect(item.scopes.toSorted()).toEqual(["manage_cars", "read"]);

  const setup = await request.post("/api/v1/mcp", {
    headers: { Authorization: `Bearer ${token}`, Accept: "application/json, text/event-stream", "MCP-Protocol-Version": "2025-11-25" },
    data: {
      jsonrpc: "2.0", id: 1, method: "tools/call",
      params: { name: "initialize_garage", arguments: { carId: car.id, name: "BMW 320Li", odometerKm: 23100 } },
    },
  });
  await expect(setup).toBeOK();
  expect((await setup.json()).result.isError).toBeFalsy();
  expect(await (await page.request.get(path)).json()).toMatchObject({ id: car.id, name: "BMW 320Li", odometerKm: 23100 });
  const garage = await page.request.get("/api/v1/cars");
  expect((await garage.json()).cars).toMatchObject([{ id: car.id, onboardingPending: false }]);
});

test("отключение MCP везде сразу закрывает доступ всем помощникам", async ({ page, request }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId: 840_000_031 + page.viewportSize()!.width } })).toBeOK();
  const tokens: string[] = [];
  for (const name of ["Первый", "Второй"]) {
    const issued = await page.request.post("/api/v1/settings/mcp-tokens", { data: { name, scopes: ["read"] } });
    await expect(issued).toBeOK();
    tokens.push((await issued.json()).token);
  }
  const statuses = () => Promise.all(tokens.map(async token => (await request.post("/api/v1/mcp", {
    headers: { Authorization: `Bearer ${token}`, Accept: "application/json, text/event-stream" },
    data: { jsonrpc: "2.0", id: 1, method: "ping" },
  })).status()));
  expect(await statuses()).toEqual([200, 200]);
  await page.goto("/");
  const settings = await openMcpSettings(page);
  const opener = settings.getByRole("button", { name: "Отключить MCP везде" });
  await opener.click();
  await settings.getByRole("button", { name: "Отмена", exact: true }).click();
  await expect(opener).toBeFocused();
  expect(await statuses()).toEqual([200, 200]);
  await opener.click();
  await settings.getByRole("button", { name: "Отключить всех", exact: true }).click();
  await expect(settings.getByRole("status").filter({ hasText: "Все помощники отключены" })).toBeVisible();
  await expect(settings.getByRole("listitem")).toHaveCount(0);
  await expect(opener).toHaveCount(0);
  expect(await statuses()).toEqual([401, 401]);
  await expect(await page.request.get("/api/v1/cars")).toBeOK();
});

test("предупреждение о токене видно только в последние семь дней", async ({ page }) => {
  await page.route("https://telegram.org/**", (route) => route.abort());
  const now = Date.now();
  await page.route("**/settings/mcp-tokens", (route) => route.fulfill({
    json: { items: [7, 8].map(days => ({
      id: days, name: `Клиент ${days}`, createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + days * 86_400_000).toISOString(), scopes: ["edit_expenses"],
    })) },
  }));
  await page.goto("/");
  await page.getByRole("button", { name: "Открыть демогараж" }).click();
  const settings = await openMcpSettings(page);
  const soon = settings.getByRole("listitem").filter({ hasText: "Клиент 7" });
  await expect(soon.getByText(/Срок истекает/)).toBeVisible();
  await expect(soon.getByText("Изменение и удаление расходов")).toBeVisible();
  await expect(settings.getByText(/Срок истекает/)).toHaveCount(1);
});

test("Помощник заполняет карточку и ставит согласованную студийную обложку", async ({ page, request, baseURL }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId: 987654323 } })).toBeOK();
  const { car, path } = await getActiveCar(page.request);
  const issued = await page.request.post("/api/v1/settings/mcp-tokens", { data: { name: "ChatGPT", scopes: ["read", "edit_car"] } });
  const { token }: CreateMcpTokenResponse = await issued.json();
  async function call(name: string, args: object) {
    const response = await request.post("/api/v1/mcp", {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json, text/event-stream", "MCP-Protocol-Version": "2025-11-25" },
      data: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } },
    });
    await expect(response).toBeOK();
    const { result } = await response.json();
    expect(result.isError).toBeFalsy();
    return result.structuredContent;
  }
  await call("update_car", { carId: car.id, name: "Мой седан", spec: "2022", idempotencyKey: "profile" });
  const style = await call("get_car_cover_style", {});
  // The test server advertises a public origin but listens on loopback.
  expect(style.referenceUrl).toBe("https://garage.example/bmw-g30-studio.webp");
  const reference = await request.get(new URL(style.referenceUrl).pathname);
  expect(reference.headers()["content-type"]).toBe("image/webp");
  const file = await reference.body();
  const ticket = await call("prepare_car_cover_upload", {
    carId: car.id, sha256: createHash("sha256").update(file).digest("hex"), idempotencyKey: "cover",
  });
  expect(ticket.uploadUrl).toBe("https://garage.example/api/v1/mcp/cover");
  const upload = await request.post(new URL(ticket.uploadUrl).pathname, {
    headers: { Authorization: `Bearer ${ticket.uploadToken}` }, data: file,
  });
  await expect(upload).toBeOK();
  const saved = await (await page.request.get(path)).json();
  expect(saved).toMatchObject({ name: "Мой седан", spec: "2022", studioCover: true, photoStyle: "studio", coverSource: "custom" });
  const downloadURL = new URL(saved.photoUrl, baseURL);
  downloadURL.searchParams.set("download", "1");
  const download = await page.request.get(downloadURL.href);
  await expect(download).toBeOK();
  expect(download.headers()["content-type"]).toBe("image/png");
  expect(download.headers()["content-disposition"]).toContain("car.png");
  const alphaMatches = await page.evaluate(async ([source, stored]) => {
    async function pixels(url: string) {
      const image = new Image();
      image.src = url;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      const context = canvas.getContext("2d")!;
      context.drawImage(image, 0, 0);
      return context.getImageData(0, 0, canvas.width, canvas.height);
    }
    const before = await pixels(source);
    const after = await pixels(stored);
    // WebKit rounds some alpha values by one level when decoding WebP and PNG.
    return before.width === after.width && before.height === after.height &&
      before.data.every((value, index) => index % 4 !== 3 || Math.abs(value - after.data[index]!) <= 1);
  }, [`data:image/webp;base64,${file.toString("base64")}`, `data:image/png;base64,${(await download.body()).toString("base64")}`] as const);
  expect(alphaMatches).toBe(true);

  await page.goto("/");
  const hero = await openVehicleView(page);
  await expect(hero.locator(".studio-frame img")).toHaveAttribute("src", saved.photoPreviewUrl);
  await expect(hero.locator(".studio-frame img")).toHaveJSProperty("naturalWidth", 1080);
  await expect(hero.locator(".studio-floor")).toBeVisible();
  await expect(hero.locator(".studio-lights")).toHaveCount(0);
  await expect(hero.getByRole("button", { name: "Подсветка фар на изображении" })).toHaveCount(0);

  await expect(await page.request.patch(path, {
    data: {
      studioLights: [
        { x: 104, y: 288, rx: 72, ry: 58 },
        { x: 418, y: 292, rx: 84, ry: 60 },
      ],
    },
  })).toBeOK();
  await page.reload();
  await openVehicleView(page);
  await expect(hero.locator(".studio-lights")).toBeVisible();
  await expect(hero.getByRole("button", { name: "Подсветка фар на изображении" })).toBeVisible();
});


test("assistant settings retain connections when refresh fails and while offline", async ({ page }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId: 840000031 } })).toBeOK();
  let failed = false;
  await page.route("**/api/v1/settings/mcp-tokens", route => failed ? route.fulfill({
    status: 503, json: { error: { code: "unavailable", message: "Unavailable" } },
  }) : route.fulfill({
    json: { items: [{ id: 1, name: "Assistant", scopes: ["read"],
      createdAt: "2026-12-01T00:00:00Z", expiresAt: "2099-12-01T00:00:00Z" }] },
  }));
  await page.goto("/");
  const settings = await openMcpSettings(page);
  const connection = settings.getByRole("listitem").filter({ hasText: "Assistant" });
  const refresh = settings.getByRole("button", { name: "Обновить статус" });
  await expect(connection).toBeVisible();
  failed = true;
  await refresh.click();
  await expect(settings.getByRole("alert")).toContainText("Показаны подключения на момент последней проверки");
  await expect(connection).toBeVisible();
  await page.context().setOffline(true);
  await expect(refresh).toBeDisabled();
  await expect(settings.getByText(/Нет интернета. Показаны подключения/)).toBeVisible();
  await expect(connection.getByRole("button", { name: /Отключить/ })).toBeDisabled();
  failed = false;
  await page.context().setOffline(false);
  await expect(refresh).toBeEnabled();
  await expect(settings.getByRole("alert")).toHaveCount(0);
  await expect(connection).toBeVisible();
});
