import { test as base, type Page } from "@playwright/test";
import { expect, getActiveCar, withGarageServer } from "./garage.ts";

const reportsPort = Number(process.env.CHECKIN_REPORTS_E2E_PORT ?? 19739);
const test = base.extend<{}, { reports: { baseURL: string } }>({
  reports: [
    async ({}, use, info) => {
      await withGarageServer(reportsPort + info.workerIndex * 2, "admin", use);
    },
    { scope: "worker" },
  ],
  baseURL: async ({ reports }, use) => {
    await use(reports.baseURL);
  },
});

function isoMonth(date: Date) {
  return date.toISOString().slice(0, 7);
}

function shiftMonth(month: string, delta: number) {
  const [year, raw] = month.split("-").map(Number);
  const date = new Date(Date.UTC(year!, raw! - 1 + delta, 1));
  return isoMonth(date);
}

function dateInMonth(month: string, day: number) {
  return month + "-" + String(day).padStart(2, "0");
}

async function login(request: Parameters<typeof getActiveCar>[0], telegramId: number, displayName: string) {
  const response = await request.post("/api/v1/auth/dev-login", { data: { telegramId, displayName } });
  await expect(response).toBeOK();
  return await response.json();
}

async function completedMonth(page: Page, path: string) {
  const response = await page.request.get(path + "/monthly-report");
  await expect(response).toBeOK();
  const report = await response.json() as { completedMonth: string };
  return report.completedMonth;
}

function recordReportMonths(page: Page) {
  const reports: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname.endsWith("/monthly-report")) reports.push(url.searchParams.get("month") ?? "");
  });
  return reports;
}

test("monthly report opens the authoritative complete month and keeps newer history while browsing", async ({ page }) => {
  await page.route("https://telegram.org/**", (route) => route.abort());
  await login(page.request, 910001, "Отчётный владелец");
  const { car, path } = await getActiveCar(page.request);
  const latest = await completedMonth(page, path);
  const older = shiftMonth(latest, -1);
  for (const [date, amount] of [[dateInMonth(older, 12), 150000], [dateInMonth(latest, 12), 250000]] as const) {
    await expect(await page.request.post(path + "/expenses", {
      data: { category: "wash", amountKopecks: amount, date },
    })).toBeOK();
  }
  await expect(await page.request.post(path + "/odometer", {
    data: { odometerKm: 10000, recordedDate: dateInMonth(latest, 10) },
  })).toBeOK();
  await expect(await page.request.post(path + "/odometer", {
    data: { odometerKm: 10050, recordedDate: dateInMonth(latest, 11) },
  })).toBeOK();

  const reports = recordReportMonths(page);
  await page.goto("/?car=" + car.id);
  await page.getByRole("tab", { name: /^(Расходы|Expenses)$/ }).click();
  const panel = page.locator(".monthly-report");
  await expect(panel).toBeVisible();
  const picker = panel.getByRole("combobox", { name: /История отчётов|Report history/ });
  await expect(picker).toHaveValue(latest);
  expect(reports[0]).toBe("");
  await expect(panel.getByText(/покрытие неполное: нужны|incomplete coverage: readings/).first()).toBeVisible();
  const cost = panel.locator(".monthly-report-metrics > div").nth(1);
  await expect(cost).toContainText("—");

  await picker.selectOption(older);
  await expect(page.locator(".monthly-report select")).toHaveValue(older);
  await expect(page.locator(".monthly-report select").locator('option[value="' + latest + '"]')).toHaveCount(1);
  await expect(page.locator(".monthly-report").getByText(/Предстоящие работы|Upcoming tasks/)).toHaveCount(0);
  expect(reports).toContain(older);
});

test("an empty month collapses the report and keeps older reports reachable", async ({ page }) => {
  await page.route("https://telegram.org/**", (route) => route.abort());
  await login(page.request, 910006, "Владелец без расходов");
  const { car, path } = await getActiveCar(page.request);
  const latest = await completedMonth(page, path);
  const older = shiftMonth(latest, -1);
  await expect(await page.request.post(path + "/expenses", {
    data: { category: "wash", amountKopecks: 150000, date: dateInMonth(older, 12) },
  })).toBeOK();
  await page.goto("/?car=" + car.id);
  await page.getByRole("tab", { name: "Расходы" }).click();
  const panel = page.locator(".monthly-report");
  await expect(panel.getByText("За этот месяц расходов нет", { exact: true })).toBeVisible();
  await expect(panel.locator(".monthly-report-summary, .monthly-report-metrics")).toHaveCount(0);
  expect(await page.locator(".m-chart").evaluate((chart) =>
    Boolean(chart.compareDocumentPosition(document.querySelector(".monthly-report")!) & Node.DOCUMENT_POSITION_FOLLOWING))).toBe(true);
  await panel.getByRole("combobox", { name: "История отчётов" }).selectOption(older);
  await expect(panel.locator(".monthly-report-total")).toContainText(/1\s500/);
});

async function assertAuthoritativeMonth(page: Page, telegramId: number, name: string, fixedNow: (completed: string) => Date, forbiddenMonth: (completed: string) => string) {
  await page.route("https://telegram.org/**", (route) => route.abort());
  await login(page.request, telegramId, name);
  const { car, path } = await getActiveCar(page.request);
  const completed = await completedMonth(page, path);
  await expect(await page.request.post(path + "/expenses", {
    data: { category: "wash", amountKopecks: 120000, date: dateInMonth(completed, 12) },
  })).toBeOK();
  await page.clock.setFixedTime(fixedNow(completed));
  const reports = recordReportMonths(page);
  await page.goto("/?car=" + car.id);
  await page.getByRole("tab", { name: /^(Расходы|Expenses)$/ }).click();
  const picker = page.locator(".monthly-report").getByRole("combobox", { name: /История отчётов|Report history/ });
  await expect(picker).toHaveValue(completed);
  expect(reports[0]).toBe("");
  expect(reports).not.toContain(forbiddenMonth(completed));
}

test("monthly report uses the Moscow completed month for a Tokyo browser at March 1 00:30", async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL, timezoneId: "Asia/Tokyo", viewport: { width: 1280, height: 800 } });
  try {
    const page = await context.newPage();
    await assertAuthoritativeMonth(
      page, 910004, "Токийский владелец",
      (completed) => new Date(shiftMonth(completed, 2) + "-01T00:30:00+09:00"),
      (completed) => shiftMonth(completed, 1),
    );
  } finally {
    await context.close();
  }
});

test("monthly report uses the Moscow completed month for a western browser before midnight", async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL, timezoneId: "America/Los_Angeles", viewport: { width: 1280, height: 800 } });
  try {
    const page = await context.newPage();
    await assertAuthoritativeMonth(
      page, 910005, "Западный владелец",
      (completed) => new Date(shiftMonth(completed, 1) + "-01T02:00:00Z"),
      (completed) => shiftMonth(completed, -1),
    );
  } finally {
    await context.close();
  }
});

test("recommendations keep owner actions only and editors read them", async ({ page, browser, baseURL }) => {
  await page.route("https://telegram.org/**", (route) => route.abort());
  await login(page.request, 910002, "Владелец рекомендаций");
  const { car, path } = await getActiveCar(page.request);
  const due = new Date();
  due.setUTCDate(due.getUTCDate() - 5);
  await expect(await page.request.post(path + "/maintenance", {
    data: { kind: "service", title: "Просроченная замена масла", dueDate: due.toISOString().slice(0, 10) },
  })).toBeOK();

  await page.goto("/?car=" + car.id);
  await page.getByRole("tab", { name: /^(Сервис|Service)$/ }).click();
  const ownerPanel = page.locator(".recommendations");
  await expect(ownerPanel).toBeVisible();
  await expect(ownerPanel.getByRole("button", { name: /^(Выполнено|Done)$/ })).toBeVisible();

  const inviteResponse = await page.request.post(path + "/family/invites", {
    headers: { "Idempotency-Key": "reports-e2e-family-" + car.id },
  });
  await expect(inviteResponse).toBeOK();
  const invite = await inviteResponse.json() as { url?: string };
  expect(invite.url).toContain("start=fam_");

  const editorContext = await browser.newContext({ baseURL });
  const editorPage = await editorContext.newPage();
  await editorPage.route("https://telegram.org/**", (route) => route.abort());
  await login(editorPage.request, 910003, "Редактор рекомендаций");
  await expect(await editorPage.request.post("/api/v1/family/redeem", { data: { code: invite.url } })).toBeOK();
  await editorPage.goto("/?car=" + car.id);
  await editorPage.getByRole("tab", { name: /^(Сервис|Service)$/ }).click();
  const editorPanel = editorPage.locator(".recommendations");
  await expect(editorPanel).toBeVisible();
  await expect(editorPanel.getByRole("button", { name: /^(Выполнено|Done|Напомнить позже|Remind later|Неактуально|Dismiss)$/ })).toHaveCount(0);
  await editorContext.close();
});
