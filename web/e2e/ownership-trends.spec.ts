import { test as base, expect, type APIRequestContext, type Page } from "@playwright/test";
import type { CreateCarResponse } from "../../shared/types.ts";
import { chooseCostMode, getActiveCar, openAnalytics, withGarageServer } from "./garage.ts";

const basePort = Number(process.env.CHECKIN_TRENDS_E2E_PORT ?? 19739);
const test = base.extend({
  baseURL: async ({}, use, info) => {
    await withGarageServer(basePort + info.workerIndex, "admin", ({ baseURL }) => use(baseURL));
  },
});

const owner = 987654321;
const familyMember = 987654322;
const thresholdLabel = /Предупреждать о росте расходов на этот процент/;

async function signIn(request: APIRequestContext, telegramId: number) {
  await expect(await request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
}

async function seedCosts(request: APIRequestContext, path: string) {
  for (const date of ["2025-02-01", "2025-03-01", "2025-04-02"]) {
    await expect(await request.post(path + "/expenses", {
      data: { date, category: "fuel", amountKopecks: 100_000, comment: "Тестовая заправка" },
    })).toBeOK();
  }
}

async function seedMileage(request: APIRequestContext, path: string, complete: boolean) {
  const readings = [
    { recordedDate: "2025-02-01", odometerKm: 10_000 },
    { recordedDate: "2025-03-01", odometerKm: 11_000 },
    { recordedDate: complete ? "2025-04-01" : "2025-03-08", odometerKm: 11_500 },
  ];
  for (const data of readings) {
    await expect(await request.post(path + "/odometer", { data })).toBeOK();
  }
}

async function trends(page: Page) {
  await openAnalytics(page);
  await chooseCostMode(page, "ownership");
  const section = page.getByRole("region", { name: "Изменение расходов на автомобиль" });
  await expect(section.getByRole("spinbutton", { name: thresholdLabel })).toBeVisible();
  return section;
}

test("порог расходов сохраняется отдельно для машины и участника, а неполный пробег не вызывает предупреждение", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2025-04-28T12:00:00Z"));
  await page.route("https://telegram.org/**", route => route.abort());

  await signIn(page.request, owner);
  const first = await getActiveCar(page.request);
  await expect(await page.request.put(first.path + "/onboarding", {
    data: { name: "Тестовая Альфа", odometerKm: 10_000 },
  })).toBeOK();
  const created = await page.request.post("/api/v1/cars", { data: { name: "Тестовая Бета" } });
  await expect(created).toBeOK();
  const second: CreateCarResponse = await created.json();
  const secondPath = `/api/v1/cars/${second.car.id}`;
  await seedCosts(page.request, first.path);
  await seedMileage(page.request, first.path, true);
  await seedCosts(page.request, secondPath);
  await seedMileage(page.request, secondPath, false);

  const invite = await page.request.post(first.path + "/family/invites", {
    headers: { "Idempotency-Key": "ownership-trends-family" },
  });
  await expect(invite).toBeOK();
  const { url } = await invite.json();
  const code = /^fam_(.+)$/.exec(new URL(url).searchParams.get("start") ?? "")?.[1];
  expect(code).toBeTruthy();

  const firstURL = `/?car=${first.car.id}`;
  await page.goto(firstURL);
  let section = await trends(page);
  const threshold = section.getByRole("spinbutton", { name: thresholdLabel });
  await expect(threshold).toHaveValue("15");
  await expect(section.getByRole("status")).toContainText("Все расходы на километр");
  await threshold.fill("125");
  await expect(section.getByRole("status")).toHaveCount(0);
  await threshold.fill("-10");
  await expect(threshold).toHaveAttribute("aria-invalid", "true");
  await expect(section.getByRole("alert")).toContainText("125%");
  const bounds = await threshold.boundingBox();
  expect(bounds!.height).toBeGreaterThanOrEqual(44);
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(page.viewportSize()!.width);

  await page.reload();
  section = await trends(page);
  await expect(section.getByRole("spinbutton", { name: thresholdLabel })).toHaveValue("125");
  await expect(section.getByRole("status")).toHaveCount(0);

  await page.goto(`/?car=${second.car.id}`);
  section = await trends(page);
  await expect(section.getByRole("spinbutton", { name: thresholdLabel })).toHaveValue("15");
  for (const label of ["Все расходы на километр", "Топливо на километр"]) {
    await expect(section.getByText(label, { exact: true }).locator("..")).toHaveText(label + "—");
  }
  await expect(section.getByRole("status")).toHaveCount(0);

  await signIn(page.request, familyMember);
  await expect(await page.request.post("/api/v1/family/redeem", { data: { code } })).toBeOK();
  await page.goto(firstURL);
  section = await trends(page);
  await expect(section.getByRole("spinbutton", { name: thresholdLabel })).toHaveValue("15");
  await expect(section.getByRole("status")).toContainText("Все расходы на километр");

  await signIn(page.request, owner);
  await page.goto(firstURL);
  section = await trends(page);
  await expect(section.getByRole("spinbutton", { name: thresholdLabel })).toHaveValue("125");
});
