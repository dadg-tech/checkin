import { expect, getActiveCar, test } from "./garage.ts";

for (const [role, label, account] of [
  ["fuel_only", "Только топливо", 749725000],
  ["viewer", "Наблюдатель", 749728000],
  ["editor", "Семейный редактор", 749731000],
] as const) {
  test(`${role} sees permitted mileage, Road and Service actions alongside the history`, async ({ page }) => {
    await page.route("https://telegram.org/**", route => route.abort());
    await page.clock.setFixedTime(new Date("2026-12-12T12:00:00Z"));
    await expect(await page.request.post("/api/v1/auth/dev-login", {
      data: { telegramId: account + page.viewportSize()!.width },
    })).toBeOK();
    const { path } = await getActiveCar(page.request);
    await expect(await page.request.put(path + "/onboarding", { data: { name: "BMW 530i", odometerKm: 84312 } })).toBeOK();
    await expect(await page.request.post(path + "/expenses", {
      data: { category: "fuel", date: "2026-12-12", amountKopecks: 52000, odometerKm: 84315, liters: 12 },
    })).toBeOK();
    for (const endpoint of ["/api/v1/cars", "/api/v1/auth/session", path]) {
      await page.route(`**${endpoint}`, async route => {
        const response = await route.fetch();
        const body = await response.json();
        for (const car of endpoint === path ? [body] : body.cars ?? []) {
          car.accessRole = role;
          car.writesAllowed = role !== "viewer";
        }
        await route.fulfill({ response, json: body });
      });
    }
    await page.goto("/");
    await page.locator(".auto-mileage").click();
    const mileage = page.getByRole("dialog").filter({ has: page.locator("#car-odo-input") });
    await expect(mileage.locator(".car-settings-identity")).toContainText(label);
    if (role === "fuel_only") await expect(mileage).toContainText("Пробег можно указать при записи заправки");
    await expect(mileage.locator(".odo-history-row").filter({ hasText: /84\s?315/ })).toBeVisible();
    await expect(mileage.locator("#car-odo-input")).toBeEditable({ editable: role === "editor" });
    await expect(mileage.locator(".odo-save-btn")).toHaveCount(role === "editor" ? 1 : 0);
    await expect(mileage.getByRole("button", { name: "Фото приборной панели" })).toHaveCount(role === "editor" ? 1 : 0);
    await page.keyboard.press("Escape");
    await expect(mileage).toBeHidden();
    const quick = page.locator(".home-quick-carousel");
    await expect(quick.getByRole("button", { name: "Топливо" })).toHaveCount(role !== "viewer" ? 1 : 0);
    await expect(quick.getByRole("button", { name: "Парковка" })).toHaveCount(role === "editor" ? 1 : 0);
    await page.getByRole("tab", { name: "Ещё", exact: true }).click();
    await page.locator(".more-road").click();
    const places = page.locator(".road-places");
    await expect(places).toBeVisible();
    await expect(places.getByRole("button", { name: "Добавить место" })).toHaveCount(role !== "viewer" ? 1 : 0);
    await expect(page.locator("[data-trip-new]")).toHaveCount(role === "editor" ? 1 : 0);
    await expect(page.locator('[data-action="parking"]')).toHaveCount(role === "editor" ? 1 : 0);
    await page.locator("#tab-maintenance").click();
    if (role !== "editor") {
      await expect(page.getByText("В режиме просмотра план обслуживания нельзя изменить.")).toBeVisible();
      await expect(page.locator("[data-service-pencil], [data-plan-add]")).toHaveCount(0);
    }
    await page.locator("#svc-tab-diag").click();
    if (role !== "editor") {
      await expect(page.locator(".service-task-tools .btn-primary")).toHaveCount(0);
    }
    await page.getByRole("button", { name: "Инструменты сервиса" }).click();
    await page.getByRole("button", { name: "Чек-листы осмотра" }).click();
    const inspections = page.getByRole("dialog", { name: "Осмотры", exact: true });
    await expect(inspections.getByRole("heading", { name: "История осмотров" })).toBeVisible();
    await expect(inspections.getByRole("button", { name: "+ Новый" })).toHaveCount(0);
  });
}
