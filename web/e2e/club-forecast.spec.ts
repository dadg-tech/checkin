import type { APIRequestContext } from "@playwright/test";
import { currentMonthIso, shiftMonth } from "../src/lib/date.ts";
import { expect, getActiveCar, test, withOwnerRequest } from "./garage.ts";

test("прогноз BMW Club по пробегу доступен без передачи своих показаний", async ({ page, baseURL }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  const variant = "G28/320LI/B48";
  const reportedDate = shiftMonth(currentMonthIso(), -1) + "-01";
  const enroll = async (request: APIRequestContext, id: number, odometerKm: number) => {
    const telegramId = 783100000 + page.viewportSize()!.width * 10 + id;
    await expect(await request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
    const { path } = await getActiveCar(request);
    await expect(await request.put(path + "/onboarding", { data: { name: "BMW 320Li", odometerKm } })).toBeOK();
    await expect(await request.put(path + "/bmw-club", { data: { consent: true, variant } })).toBeOK();
    return path;
  };
  await Promise.all(Array.from({ length: 10 }, (_, index) => withOwnerRequest(baseURL!, async (request) => {
    const i = index + 1;
    const path = await enroll(request, i, 95000);
    await expect(await request.post(path + "/issues", {
      data: { title: "При осмотре", reportedDate, reportedOdometerKm: 93000 + i, zones: ["front"] },
    })).toBeOK();
    await expect(await request.put(path + "/bmw-club/issue-mileage", { data: { consent: true, variant } })).toBeOK();
  })));
  const car = await enroll(page.request, 11, 84720);
  await page.goto("/");
  await page.getByRole("tab", { name: "Авто", exact: true }).click();
  await page.getByRole("button", { name: "BMW Club", exact: true }).click();
  const forecast = page.getByRole("region", { name: "Прогноз по пробегу" });
  await expect(forecast).toContainText(/Сейчас.*80\s000.*89\s999.*Недостаточно данных/);
  await expect(forecast).toContainText(/Через 5\s280.*90\s000.*99\s999.*Передняя подвеска.*10\+ владельцев/);
  await expect(forecast).toContainText("исключены из прогноза");
  await forecast.getByText("Помочь клубу с прогнозом").click();
  await forecast.getByRole("button", { name: "Разрешить учёт моих показаний" }).click();
  await expect(forecast).toContainText("Вы разрешили");
  await forecast.getByRole("button", { name: "Исключить мои пробеги" }).click();
  await expect(forecast).toContainText("исключены из прогноза");
  const report = await (await page.request.get(car + "/bmw-club")).json();
  expect(report.shareIssueMileage).toBeUndefined();
  expect(report.variant).toBe(variant);
  await forecast.getByText("Как устроен прогноз").click();
  expect(await forecast.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
});
