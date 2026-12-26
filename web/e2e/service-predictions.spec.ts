import { expect, getActiveCar, openCarTab, openServiceSection, test } from "./garage.ts";

test("service history and mileage explain a prediction without changing the schedule", async ({ page }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  await page.addInitScript(() => localStorage.setItem("checkin.language", "en"));
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId: 784550101 } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  const now = Date.now();
  const day = (offset: number) => new Date(now + offset * 86400000).toISOString().slice(0, 10);
  const task = await page.request.post(path + "/maintenance", {
    data: { kind: "service", title: "Oil change", intervalMonths: 12, dueDate: day(-85) },
  });
  await expect(task).toBeOK();
  const { id } = await task.json();
  for (const [offset, odometerKm] of [[-85, 10000], [-55, 11500], [-25, 13000]] as const) {
    await expect(await page.request.post(`${path}/maintenance/${id}/complete`, {
      data: { doneDate: day(offset), odometerKm, nextDueDate: day(120) },
    })).toBeOK();
  }
  await expect(await page.request.post(path + "/expenses", {
    data: { category: "fuel", amountKopecks: 2000, odometerKm: 14300, date: day(-1) },
  })).toBeOK();
  await expect(await page.request.post(path + "/issues", {
    data: { title: "Rattle", severity: "high" },
  })).toBeOK();
  const schedule = () => page.request.get(path + "/maintenance").then(response => response.json());
  const before = await schedule();
  await page.goto("/?tab=maintenance");
  await openServiceSection(page, "Plan");
  const panel = page.getByRole("region", { name: "Service predictions" });
  await panel.getByRole("button", { name: /When to plan service/ }).click();
  const row = panel.getByRole("button", { name: /^Oil change/ });
  await expect(row).toContainText("3 services");
  await expect(row).toContainText("Median interval · 30 days");
  await expect(row).toContainText(/1[,\s]500\skm → 14[,\s]500\skm/);
  await expect(row).toContainText("Past service distances");
  await row.click();
  await expect(page.getByRole("dialog").getByLabel("Title", { exact: true })).toHaveValue("Oil change");
  await page.keyboard.press("Escape");
  await openCarTab(page);
  const health = page.getByRole("region", { name: "Health score", exact: true });
  await health.getByRole("button", { name: /Vehicle health/ }).click();
  await expect(health.getByRole("button", { name: /Rattle/ })).toContainText("If resolved · 100/100 (+35)");
  expect(await schedule()).toEqual(before);
});
