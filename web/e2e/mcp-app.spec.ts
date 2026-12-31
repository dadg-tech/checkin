import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test, type FrameLocator, type Page } from "@playwright/test";

test.use({ locale: "ru-RU" });

const previewOrigin = "https://garage.example";
const appHTML = readFileSync(
  fileURLToPath(new URL("../../server/internal/garagemcp/garage.html", import.meta.url)),
  "utf8",
).replace("__ATTACHMENT_ORIGIN__", previewOrigin)
  .replace("__ATTACHMENT_CSP__", previewOrigin + "/api/v1/mcp/attachments/preview/");

type ToolCall = { name: string; arguments: Record<string, unknown> };
type HostReply =
  | { isError?: boolean; structuredContent?: unknown; content?: { type: string; text: string }[] }
  | { error: string }
  | null;

type MountOptions = {
  locale?: string;
  toolInput?: Record<string, unknown>;
  toolOutput?: unknown;
  toolMetadata?: Record<string, unknown>;
  toolName?: string;
  isError?: boolean;
  onCall?: (call: ToolCall, index: number) => HostReply | Promise<HostReply>;
};

function appFrame(page: Page): FrameLocator {
  return page.frameLocator("#app");
}

async function mountMcpApp(page: Page, options: MountOptions) {
  const calls: ToolCall[] = [];
  await page.exposeFunction("__mcpAppHostCall", async (call: ToolCall) => {
    calls.push(call);
    if (!options.onCall) return { structuredContent: {} };
    return await options.onCall(call, calls.length - 1);
  });
  await page.setContent(
    '<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1" /></head><body style="margin:0"><iframe id="app" sandbox="allow-scripts" style="width:100%;height:700px;border:0"></iframe></body></html>',
  );
  await page.evaluate(
    ({ html, locale, toolInput, toolOutput, toolMetadata, toolName, isError }) => {
      const frame = document.getElementById("app") as HTMLIFrameElement;
      window.addEventListener("message", async (event: MessageEvent) => {
        const msg = event.data;
        if (
          event.source !== frame.contentWindow ||
          !msg ||
          typeof msg !== "object" ||
          msg.jsonrpc !== "2.0"
        )
          return;
        if (msg.method === "ui/initialize") {
          frame.contentWindow!.postMessage(
            {
              jsonrpc: "2.0",
              id: msg.id,
              result: {
                protocolVersion: msg.params?.protocolVersion,
                hostContext: { theme: "dark", locale },
              },
            },
            "*",
          );
          return;
        }
        if (msg.method === "ui/notifications/initialized") {
          frame.contentWindow!.postMessage(
            {
              jsonrpc: "2.0",
              method: "ui/notifications/tool-input",
              params: { arguments: toolInput || {}, ...(toolName ? { name: toolName } : {}) },
            },
            "*",
          );
          frame.contentWindow!.postMessage(
            {
              jsonrpc: "2.0",
              method: "ui/notifications/tool-result",
              params: isError
                ? {
                    isError: true,
                    content: [{ type: "text", text: String(toolOutput || "error") }],
                  }
                : { isError: false, structuredContent: toolOutput, _meta: toolMetadata, content: [] },
            },
            "*",
          );
          return;
        }
        if (msg.method === "tools/call") {
          const reply = await (window as unknown as {
            __mcpAppHostCall: (call: unknown) => Promise<HostReply>;
          }).__mcpAppHostCall({
            name: msg.params?.name,
            arguments: msg.params?.arguments,
          });
          if (!reply) return;
          if ("error" in reply) {
            frame.contentWindow!.postMessage(
              { jsonrpc: "2.0", id: msg.id, error: { code: -32000, message: reply.error } },
              "*",
            );
          } else {
            frame.contentWindow!.postMessage(
              { jsonrpc: "2.0", id: msg.id, result: reply },
              "*",
            );
          }
        }
      });
      frame.srcdoc = html;
    },
    {
      html: appHTML,
      locale: options.locale,
      toolInput: options.toolInput,
      toolOutput: options.toolOutput,
      toolMetadata: options.toolMetadata,
      toolName: options.toolName,
      isError: options.isError,
    },
  );
  return { calls };
}

function field(app: FrameLocator, label: string) {
  return app.locator("label.field").filter({ hasText: label }).locator("input, select, textarea").first();
}

async function openFirstDetails(app: FrameLocator) {
  await app.locator("details summary").first().click();
}

function importPreview() {
  return {
    importId: 7,
    carId: 999,
    status: "preview",
    total: 4,
    ready: 1,
    possible: 1,
    duplicates: 1,
    invalid: 1,
    readyKopecks: "125050",
    possibleKopecks: "30000",
    totalKopecks: "155050",
    expiresAt: "2026-12-31T10:00:00Z",
    rows: [
      {
        row: 1,
        status: "ready",
        date: "2026-01-02",
        category: "fuel",
        amountKopecks: "125050",
        litersMl: 42500,
        isFullTank: true,
        comment: 'Заправка <img src=x onerror="window.__xss=1">',
      },
      {
        row: 2,
        status: "possible",
        date: "2026-01-03",
        category: "wash",
        amountKopecks: "30000",
        matchReason: "sameDateAndAmount",
        matchExpenseId: 55,
      },
      {
        row: 3,
        status: "duplicate",
        date: "2026-01-04",
        category: "service",
        amountKopecks: "450000",
        matchReason: "sameFields",
        matchRow: 1,
      },
      {
        row: 4,
        status: "invalid",
        date: "2026-01-05",
        category: "other",
        amountKopecks: "100",
        error: { field: "date", message: "<b>bad date</b>" },
      },
    ],
  };
}

function committedImport() {
  return {
    importId: 7,
    carId: 42,
    status: "committed",
    createdAt: "2026-01-06T10:00:00Z",
    expiresAt: "2026-01-06T10:30:00Z",
    committedAt: "2026-01-06T10:05:00Z",
    total: 4,
    ready: 1,
    possible: 1,
    duplicates: 1,
    invalid: 1,
    created: 1,
    skipped: 2,
    duplicate: 0,
    error: 1,
    createdKopecks: "125050",
    rolledBack: 0,
    replayed: false,
    rows: [
      { row: 1, status: "created", date: "2026-01-02", category: "fuel", amountKopecks: "125050", expenseId: 501 },
      { row: 2, status: "skipped", date: "2026-01-03", category: "wash", amountKopecks: "30000" },
      { row: 3, status: "skipped", date: "2026-01-04", category: "service", amountKopecks: "450000" },
      { row: 4, status: "error", date: "2026-01-05", category: "other", error: { field: "date", message: "invalid" } },
    ],
  };
}

test("empty maintenance plan explains how to add the first job", async ({ page }) => {
  await mountMcpApp(page, {
    toolName: "get_maintenance",
    toolInput: { carId: 5 },
    toolOutput: { odometerKm: 45000, items: [], hasMore: false },
  });
  const app = appFrame(page);
  await expect(app.getByRole("heading", { name: "Предстоящих ТО пока нет" })).toBeVisible();
  await expect(app.getByText(/Добавьте работу в разделе «Сервис»/)).toBeVisible();
});

test("MCP Apps: предпросмотр импорта, подтверждение, идемпотентный повтор и откат", async ({ page }) => {
  let commitAttempts = 0;
  const { calls } = await mountMcpApp(page, {
    toolInput: { carId: 42 },
    toolName: "preview_import_expenses",
    toolOutput: importPreview(),
    onCall(call) {
      if (call.name === "commit_import_expenses") {
        commitAttempts++;
        if (commitAttempts === 1)
          return { isError: true, content: [{ type: "text", text: "Временная ошибка импорта" }] };
        return { structuredContent: committedImport() };
      }
      if (call.name === "get_import_status") return { structuredContent: committedImport() };
      if (call.name === "rollback_import") {
        return {
          structuredContent: {
            ...committedImport(),
            status: "rolled_back",
            rolledBack: 1,
            created: 0,
            replayed: false,
          },
        };
      }
      return { error: "unexpected " + call.name };
    },
  });
  const app = appFrame(page);
  await expect(app.getByRole("heading", { name: "Импорт расходов" })).toBeVisible();
  await expect(app.getByText("Строка 1", { exact: true })).toBeVisible();
  await expect(app.locator(".badge.possible")).toHaveText("Возможный дубль");
  await expect(app.locator(".badge.duplicate")).toHaveText("Дубль");
  await expect(app.locator(".badge.invalid")).toHaveText("Ошибка");
  await expect(app.getByText('Заправка <img src=x onerror="window.__xss=1">')).toBeVisible();
  await expect(app.getByText("<b>bad date</b>")).toBeVisible();
  await expect(app.getByText("Совпадение: совпадают дата и сумма, расход #55")).toBeVisible();
  await expect(app.locator("img")).toHaveCount(0);
  const frame = page.frames().find((f) => f !== page.mainFrame());
  expect(await frame!.evaluate(() => (window as unknown as { __xss?: number }).__xss)).toBeUndefined();
  expect(
    await frame!.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
  ).toBe(true);

  const skipReady = app.getByRole("checkbox", { name: "Пропустить строку 1" });
  const skipPossible = app.getByRole("checkbox", { name: "Пропустить строку 2" });
  const blockedRow = app.getByRole("checkbox", { name: "Строка 4 не будет импортирована" });
  await expect(skipReady).not.toBeChecked();
  await expect(skipPossible).toBeChecked();
  await expect(blockedRow).toBeChecked();
  await expect(blockedRow).toBeDisabled();
  await expect(app.getByRole("button", { name: "Отмена", exact: true })).toHaveCount(0);

  await app.getByRole("button", { name: "Подтвердить импорт…" }).click();
  await expect(app.getByRole("heading", { name: "Импортировать расходы?" })).toBeVisible();
  await expect(app.getByRole("button", { name: "Да, импортировать 1" })).toBeFocused();
  await expect(
    app.locator(".card.confirm .summary-row").filter({ hasText: "К записи" }).locator("dd"),
  ).toHaveText("1");
  expect(calls).toHaveLength(0);
  await app.locator(".card.confirm").getByRole("button", { name: "Отмена", exact: true }).click();

  await expect(app.getByRole("button", { name: "Подтвердить импорт…" })).toBeEnabled();
  await app.getByRole("button", { name: "Подтвердить импорт…" }).click();
  await app.getByRole("button", { name: "Да, импортировать 1" }).click();
  await expect(app.getByRole("alert")).toHaveText("Временная ошибка импорта");
  expect(calls).toHaveLength(1);
  expect(calls[0]!.name).toBe("commit_import_expenses");
  expect(calls[0]!.arguments).toMatchObject({
    carId: 42,
    importId: 7,
    skipRows: [2, 3],
  });
  expect(typeof calls[0]!.arguments.idempotencyKey).toBe("string");
  expect((calls[0]!.arguments.idempotencyKey as string).length).toBeLessThanOrEqual(128);
  expect((calls[0]!.arguments.idempotencyKey as string).length).toBeGreaterThan(5);

  await app.getByRole("button", { name: "Повторить" }).click();
  await expect(app.getByRole("heading", { name: "Импорт выполнен" })).toBeVisible();
  expect(calls).toHaveLength(2);
  expect(calls[1]!.name).toBe("commit_import_expenses");
  expect(calls[1]!.arguments).toEqual(calls[0]!.arguments);
  await expect(app.getByText(/Создано: 1/)).toBeVisible();
  await expect(app.getByText(/дублей: 0/)).toBeVisible();
  await expect(app.getByRole("checkbox", { name: "Пропустить строку 1" })).toBeDisabled();
  await expect(app.getByRole("button", { name: "Подтвердить импорт…" })).toBeDisabled();

  await app.getByRole("button", { name: "Статус импорта" }).click();
  await expect(app.getByRole("heading", { name: "Импорт выполнен" })).toBeVisible();
  await expect.poll(() => calls[2]).toEqual({
    name: "get_import_status",
    arguments: expect.objectContaining({ carId: 42, importId: 7 }),
  });
  await expect(app.getByRole("button", { name: "← Назад" })).toBeVisible();
  await app.getByRole("button", { name: "← Назад" }).click();

  await app.getByRole("button", { name: "Откатить импорт…" }).click();
  await expect(app.getByRole("heading", { name: "Откатить импорт #7?" })).toBeVisible();
  await expect(app.getByRole("button", { name: "Да, откатить" })).toBeVisible();
  expect(calls).toHaveLength(3);
  await app.getByRole("button", { name: "Да, откатить" }).click();
  await expect(app.getByRole("heading", { name: "Импорт отменён" })).toBeVisible();
  expect(calls).toHaveLength(4);
  expect(calls[3]!.name).toBe("rollback_import");
  expect(calls[3]!.arguments).toMatchObject({ carId: 42, importId: 7 });
  expect(calls[3]!.arguments.idempotencyKey).not.toBe(calls[0]!.arguments.idempotencyKey);
});

test("MCP Apps: можно выбрать вторую строку пары вместо первой", async ({ page }) => {
  const { calls } = await mountMcpApp(page, {
    toolInput: { carId: 42 },
    toolName: "preview_import_expenses",
    toolOutput: importPreview(),
    onCall: () => ({ structuredContent: committedImport() }),
  });
  const app = appFrame(page);
  await app.getByRole("checkbox", { name: "Пропустить строку 1" }).check();
  const duplicate = app.getByRole("checkbox", { name: "Пропустить строку 3" });
  await expect(duplicate).toBeChecked();
  await duplicate.uncheck();
  await app.getByRole("button", { name: "Подтвердить импорт…" }).click();
  expect(calls).toHaveLength(0);
  await app.getByRole("button", { name: "Да, импортировать 1" }).click();
  await expect(app.getByRole("heading", { name: "Импорт выполнен" })).toBeVisible();
  expect(calls[0]!.arguments.skipRows).toEqual([1, 2]);
});

test("MCP Apps: чек загружается по закрытой ссылке из метаданных", async ({ page }) => {
  const preview = previewOrigin + "/api/v1/mcp/attachments/preview/cap_fakeSample";
  await page.route(preview, route => route.fulfill({
    contentType: "image/png",
    body: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=", "base64"),
  }));
  await mountMcpApp(page, {
    toolInput: { carId: 42 },
    toolName: "get_attachments",
    toolMetadata: { attachmentPreviews: { "5": preview } },
    toolOutput: { items: [{ id: 5, originalName: "сервис.png", contentType: "image/png", sizeBytes: 69 }] },
  });
  const app = appFrame(page);
  const image = app.getByRole("img", { name: "Предпросмотр сервис.png" });
  await expect(image).toHaveAttribute("referrerpolicy", "no-referrer");
  await expect(image).toHaveJSProperty("naturalWidth", 1);
  await expect(app.getByText(/cap_fakeSample/)).toHaveCount(0);
});

test("MCP Apps: у выписки без точной даты и состояния бака можно уточнить оба поля", async ({ page }) => {
  const { calls } = await mountMcpApp(page, {
    toolInput: { carId: 5 },
    toolName: "get_expenses",
    toolOutput: { items: [{
      id: 21, category: "fuel", amountKopecks: "125050", date: "2026-01-01", datePrecision: "month",
      isFullTank: false, tankStatus: "unknown", source: "sber",
    }] },
    onCall: () => ({ structuredContent: { id: 21, created: true } }),
  });
  const app = appFrame(page);
  await openFirstDetails(app);
  await expect(app.getByText(/неизвестно, полный ли бак/)).toBeVisible();
  await expect(app.getByText(/01\.01\.2026/)).toHaveCount(0);
  await app.getByRole("button", { name: "Исправить" }).click();
  await expect(field(app, "Месяц или точная дата")).toHaveValue("2026-01");
  await expect(field(app, "Заправка")).toHaveValue("unknown");
  await field(app, "Месяц или точная дата").fill("2026-01-11");
  await field(app, "Заправка").selectOption("partial");
  await app.getByRole("button", { name: "Проверить изменения" }).click();
  await app.getByRole("button", { name: "Сохранить изменения" }).click();
  await expect.poll(() => calls.length).toBe(1);
  expect(calls[0]!.arguments).toMatchObject({ date: "2026-01-11", datePrecision: "day", tankStatus: "partial" });
});

test("MCP Apps: a late attachments response cannot replace History or add a Back step", async ({ page }) => {
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  await mountMcpApp(page, {
    locale: "en-GB", toolInput: { carId: 5 }, toolName: "get_expenses",
    toolOutput: { items: [{ id: 10, date: "2026-12-03", category: "fuel", amountKopecks: "125050", source: "manual" }] },
    onCall: async call => {
      if (call.name === "get_attachments") {
        await pending;
        return { structuredContent: { items: [], lateAttachments: true } };
      }
      return { structuredContent: { recordType: "expense", recordId: 10, items: [] } };
    },
  });
  const app = appFrame(page);
  await openFirstDetails(app);
  const attachments = app.getByRole("button", { name: "Attachments" });
  const history = app.getByRole("button", { name: "History", exact: true });
  await attachments.click();
  await expect(attachments).toBeDisabled();
  await history.click();
  const heading = app.getByRole("heading", { name: "Change history" });
  await expect(heading).toBeFocused();
  await app.locator("html").evaluate(element => {
    window.addEventListener("message", event => {
      if (event.data?.result?.structuredContent?.lateAttachments) element.setAttribute("data-replied", "");
    });
  });
  release();
  await expect(app.locator("html")).toHaveAttribute("data-replied");
  await expect(heading).toBeFocused();
  await app.getByRole("button", { name: "← Back" }).click();
  await expect(history).toBeFocused();
  await expect(attachments).toBeEnabled();
  await expect(app.getByRole("button", { name: "← Back" })).toHaveCount(0);
});

test("MCP Apps: Back restores the open record and its attachments action", async ({ page }) => {
  const { calls } = await mountMcpApp(page, {
    locale: "en-GB", toolInput: { carId: 5 }, toolName: "get_expenses",
    toolOutput: { items: [10, 11].map(id => ({
      id, date: "2026-12-03", category: "fuel", amountKopecks: "125050", source: "manual",
    })) },
    onCall: () => ({ structuredContent: { items: [] } }),
  });
  const app = appFrame(page);
  const row = app.locator("details").nth(1);
  await row.locator("summary").press("Enter");
  const attachments = row.getByRole("button", { name: "Attachments" });
  await attachments.press("Enter");
  await expect(app.getByRole("heading", { name: "Attachments and receipts" })).toBeFocused();
  await app.getByRole("button", { name: "← Back" }).press("Enter");
  await expect(row).toHaveAttribute("open");
  await expect(attachments).toBeFocused();
  expect(calls).toEqual([{ name: "get_attachments", arguments: { carId: 5, expenseId: 11 } }]);
});

test("MCP Apps: host locale and a reversible expense preview preserve the original user text", async ({ page }) => {
  const { calls } = await mountMcpApp(page, {
    locale: "en-GB", toolInput: { carId: 5 }, toolName: "get_expenses",
    toolOutput: { items: [{
      id: 12, date: "2026-12-03", category: "fuel", amountKopecks: "125050",
      comment: "Мой комментарий", source: "manual",
    }] },
  });
  const app = appFrame(page);
  await expect(app.locator("html")).toHaveAttribute("lang", "en");
  await expect(app.locator("#car-chip")).toHaveText("Car #5");
  await expect(app.locator("summary").first()).toContainText("1,250.50 ₽");
  await expect(app.locator("summary").first()).toContainText("03 Dec 2026");
  await openFirstDetails(app);
  const edit = app.getByRole("button", { name: "Edit", exact: true });
  await edit.press("Enter");
  await expect(app.getByRole("heading", { name: "Edit expense" })).toBeFocused();
  await app.getByRole("button", { name: "Discard changes" }).press("Enter");
  await expect(edit).toBeFocused();
  await edit.press("Enter");
  const comment = field(app, "Comment");
  await expect(comment).toHaveValue("Мой комментарий");
  await comment.fill("АИ-95");
  await app.getByRole("button", { name: "Review changes" }).click();
  await expect(app.getByRole("button", { name: "Save changes" })).toBeFocused();
  await page.evaluate(() => {
    const frame = document.querySelector("iframe")!;
    frame.contentWindow!.postMessage({
      jsonrpc: "2.0", method: "ui/notifications/host-context-changed", params: { locale: "ru-RU" },
    }, "*");
  });
  await app.getByRole("button", { name: "Back to editing" }).click();
  await expect(comment).toHaveValue("АИ-95");
  await app.getByRole("button", { name: "Discard changes" }).click();
  await expect(comment).toHaveCount(0);
  expect(calls).toHaveLength(0);
});

test.describe("MCP Apps browser language", () => {
  test.use({ locale: "en-US" });
  test("falls back to the browser when the host does not provide a supported locale", async ({ page }) => {
    await mountMcpApp(page, {
      locale: "es", toolInput: { carId: 7 },
      toolOutput: { totalKopecks: "345678", month: "2026-04", byCategory: [
        { category: "tires", totalKopecks: "345678" },
      ] },
    });
    const app = appFrame(page);
    await expect(app.locator("html")).toHaveAttribute("lang", "en");
    await expect(app.locator(".bar-row")).toContainText("Tires");
    await expect(app.getByRole("heading")).toHaveText("3,456.78 ₽");
    await expect(app.locator("#view")).toContainText("April 2026");
    await expect(app.locator("body")).not.toContainText(/[а-яё]/i);
  });
});

test("MCP Apps: формы исправления расхода, обслуживания и пробега подтверждают изменения", async ({
  page,
}) => {
  let attempts = 0;
  const { calls } = await mountMcpApp(page, {
    toolInput: { carId: 5 },
    toolName: "get_expenses",
    toolOutput: {
      items: [
        {
          id: 11,
          date: "2026-01-02",
          category: "fuel",
          amountKopecks: "125050",
          litersMl: 42500,
          isFullTank: false,
          odometerKm: 85000,
          comment: '<img src=x onerror="window.__xss=1"> старый комментарий',
          source: "manual",
          attachmentCount: 1,
        },
      ],
      hasMore: false,
    },
    onCall(call) {
      if (call.name === "update_expense") {
        attempts++;
        if (attempts === 1)
          return { isError: true, content: [{ type: "text", text: "Попробуйте ещё раз" }] };
        return { structuredContent: { id: 11, created: true } };
      }
      return { error: "unexpected " + call.name };
    },
  });
  const app = appFrame(page);
  await expect(app.getByRole("heading", { name: "Расходы" })).toBeVisible();
  await expect(app.locator("img")).toHaveCount(0);
  await openFirstDetails(app);
  await expect(app.getByText('<img src=x onerror="window.__xss=1"> старый комментарий')).toBeVisible();
  await app.getByRole("button", { name: "Исправить" }).click();
  await field(app, "Сумма, ₽").fill("1300");
  await field(app, "Комментарий").fill("Новый комментарий");
  await app.getByRole("button", { name: "Проверить изменения" }).click();
  await expect(app.getByRole("heading", { name: "Подтвердить изменение расхода" })).toBeVisible();
  expect(calls).toHaveLength(0);
  await app.getByRole("button", { name: "Сохранить изменения" }).click();
  await expect(app.getByRole("alert")).toHaveText("Попробуйте ещё раз");
  await expect(app.getByRole("button", { name: "Повторить" })).toBeFocused();
  expect(calls).toHaveLength(1);
  expect(calls[0]!.arguments).toMatchObject({
    carId: 5,
    expenseId: 11,
    amountRubles: "1300.00",
    comment: "Новый комментарий",
  });
  expect(calls[0]!.arguments).not.toHaveProperty("date");
  expect(calls[0]!.arguments).not.toHaveProperty("category");
  expect(calls[0]!.arguments).not.toHaveProperty("odometerKm");
  await app.getByRole("button", { name: "Повторить" }).click();
  await expect(app.getByRole("heading", { name: "Расход обновлён" })).toBeVisible();
  expect(calls).toHaveLength(2);
  expect(calls[1]!.arguments).toEqual(calls[0]!.arguments);
});

test("MCP Apps: update_service_log и add_odometer_reading отправляют только изменения", async ({
  page,
  context,
}) => {
  const selected = await mountMcpApp(page, {
    toolInput: { carId: 5 },
    toolName: "get_service_history",
    toolOutput: {
      items: [
        {
          id: 31,
          kind: "service",
          title: "Замена масла",
          doneDate: "2026-02-01",
          odometerKm: 90000,
          amountKopecks: "500000",
          comment: "старый комментарий",
        },
      ],
      hasMore: true,
    },
    onCall(call) {
      if (call.name === "update_service_log")
        return { structuredContent: { id: 31, created: true } };
      return { error: "unexpected " + call.name };
    },
  });
  const app = appFrame(page);
  await expect(app.getByRole("heading", { name: "История обслуживания" })).toBeVisible();
  await openFirstDetails(app);
  await app.getByRole("button", { name: "Исправить" }).click();
  await field(app, "Название").fill("Замена масла и фильтра");
  await field(app, "Пробег, км").fill("90100");
  await app.getByRole("button", { name: "Проверить изменения" }).click();
  await expect(app.getByRole("heading", { name: "Подтвердить изменение записи" })).toBeVisible();
  expect(selected.calls).toHaveLength(0);
  await app.getByRole("button", { name: "Сохранить изменения" }).click();
  await expect(app.getByRole("heading", { name: "Запись обновлена" })).toBeVisible();
  expect(selected.calls).toHaveLength(1);
  expect(selected.calls[0]!.arguments).toMatchObject({
    carId: 5,
    serviceLogId: 31,
    title: "Замена масла и фильтра",
    odometerKm: 90100,
  });
  expect(selected.calls[0]!.arguments).not.toHaveProperty("amountKopecks");
  expect(selected.calls[0]!.arguments).not.toHaveProperty("comment");
  expect(selected.calls[0]!.arguments).not.toHaveProperty("kind");
  expect(selected.calls[0]!.arguments).not.toHaveProperty("doneDate");

  const odometerPage = await context.newPage();
  let releaseReading!: () => void;
  const waitingForHost = new Promise<void>(resolve => { releaseReading = resolve; });
  const odometer = await mountMcpApp(odometerPage, {
    toolInput: { carId: 5 },
    toolName: "get_car",
    toolOutput: {
      id: 5,
      name: "BMW 320Li",
      spec: "2022",
      odometerKm: 85000,
      odometerUpdatedAt: "2026-01-01T10:00:00Z",
      archivedAt: null,
    },
    async onCall(call) {
      if (call.name === "add_odometer_reading") {
        await waitingForHost;
        return { structuredContent: { id: 77, created: true } };
      }
      return { error: "unexpected " + call.name };
    },
  });
  const car = appFrame(odometerPage);
  await expect(car.getByRole("heading", { name: "BMW 320Li" })).toBeVisible();
  await expect(car.getByText("Состояние записи")).toBeVisible();
  await car.getByRole("button", { name: "Добавить пробег" }).click();
  await field(car, "Пробег, км").fill("85100");
  await car.getByRole("button", { name: "Проверить", exact: true }).click();
  await expect(car.getByRole("heading", { name: "Подтвердить показание пробега" })).toBeVisible();
  expect(odometer.calls).toHaveLength(0);
  await car.getByRole("button", { name: "Записать пробег" }).click();
  await expect(car.getByText("Отправляем…")).toBeVisible();
  await expect(field(car, "Пробег, км")).toBeDisabled();
  await expect(car.getByRole("button", { name: "Проверить", exact: true })).toBeDisabled();
  await expect(car.getByRole("button", { name: "Добавить пробег" })).toBeDisabled();
  releaseReading();
  await expect(car.getByRole("heading", { name: "Пробег записан" })).toBeVisible();
  await expect(field(car, "Пробег, км")).toBeEnabled();
  expect(odometer.calls).toHaveLength(1);
  expect(odometer.calls[0]!.arguments).toMatchObject({
    carId: 5,
    odometerKm: 85100,
  });
  expect(odometer.calls[0]!.arguments.recordedDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  await odometerPage.close();
});

test("MCP Apps: отказ в записи возвращает к заполненной форме без повтора", async ({ page }) => {
  const { calls } = await mountMcpApp(page, {
    toolName: "get_car",
    toolInput: { carId: 5 },
    toolOutput: { id: 5, name: "Test car", odometerKm: 85000 },
    onCall: () => ({ isError: true, content: [{ type: "text", text: "READ_ONLY" }] }),
  });
  const app = appFrame(page);
  await app.getByRole("button", { name: "Добавить пробег" }).click();
  await field(app, "Пробег, км").fill("85123");
  await app.getByRole("button", { name: "Проверить", exact: true }).click();
  await app.getByRole("button", { name: "Записать пробег" }).press("Enter");
  await expect(app.getByRole("alert")).toContainText("Нет прав на запись");
  await expect(app.getByRole("button", { name: "Повторить" })).toHaveCount(0);
  const back = app.getByRole("button", { name: "Вернуться", exact: true });
  await expect(back).toBeFocused();
  await back.press("Enter");
  await expect(field(app, "Пробег, км")).toHaveValue("85123");
  expect(calls).toHaveLength(1);
});

test("MCP Apps: паспорт, вложения и история изменений безопасно экранируют данные", async ({
  page,
  context,
}) => {
  await mountMcpApp(page, {
    toolInput: { carId: 5 },
    toolName: "get_car_passport",
    toolOutput: {
      vin: "WBA5R1C0XLFH12345",
      plate: "А123ВС77",
      engine: "B48B20",
      engineNumber: '<img src=x onerror="window.__xss=1">',
      trim: "M Sport",
      color: "Синий",
      productionDate: "2022-03-01",
      country: "Германия",
      ownership: {
        purchaseDate: "2022-05-01",
        purchasePriceKopecks: "25000000",
        initialOdometerKm: 12000,
        receivedDate: "2022-05-02",
      },
      insurancePolicies: [
        {
          id: 1,
          company: "Ингосстрах",
          policyNumber: "POL-1",
          kind: "osago",
          startDate: "2026-01-01",
          endDate: "2026-12-31",
          premiumKopecks: "4500000",
          notes: "<script>window.__xss=2</script>",
        },
      ],
      items: [{ key: "Доп. ключ", value: "Есть" }],
    },
  });
  const app = appFrame(page);
  await expect(app.getByRole("heading", { name: "Паспорт автомобиля" })).toBeVisible();
  await expect(app.getByText("WBA5R1C0XLFH12345")).toBeVisible();
  await expect(app.getByText("А123ВС77")).toBeVisible();
  await expect(app.getByText('<img src=x onerror="window.__xss=1">')).toBeVisible();
  await expect(app.getByText("Ингосстрах")).toBeVisible();
  await expect(app.getByText("<script>window.__xss=2</script>")).toBeVisible();
  await expect(app.getByText("Доп. ключ")).toBeVisible();
  await expect(app.getByText(/250[\s\u00a0\u202f]*000[\s\u00a0\u202f]*₽/)).toBeVisible();
  await expect(app.locator("img")).toHaveCount(0);
  let frame = page.frames().find((f) => f !== page.mainFrame());
  expect(await frame!.evaluate(() => (window as unknown as { __xss?: number }).__xss)).toBeUndefined();

  const attachmentsPage = await context.newPage();
  await mountMcpApp(attachmentsPage, {
    toolInput: { carId: 5 },
    toolName: "get_attachments",
    toolOutput: {
      items: [
        {
          id: 3,
          targetType: "expense",
          targetId: 11,
          expenseId: 11,
          originalName: '<img src=x onerror="window.__xss=3">чек.pdf',
          contentType: "application/pdf",
          sizeBytes: 2048,
          createdAt: "2026-01-02T10:00:00Z",
          previewUrl: "https://example.invalid/private-preview",
        },
      ],
      hasMore: false,
    },
  });
  const attachments = appFrame(attachmentsPage);
  await expect(attachments.getByRole("heading", { name: "Вложения и чеки" })).toBeVisible();
  await expect(attachments.getByText('<img src=x onerror="window.__xss=3">чек.pdf')).toBeVisible();
  await expect(attachments.getByText("PDF", { exact: true })).toBeVisible();
  await expect(attachments.getByText("2,0 КБ")).toBeVisible();
  await expect(attachments.getByText("#11", { exact: true })).toBeVisible();
  await expect(attachments.locator("img")).toHaveCount(0);
  await expect(attachments.locator("a")).toHaveCount(0);
  await expect(attachments.getByText(/example\.invalid/)).toHaveCount(0);

  const deniedPage = await context.newPage();
  await mountMcpApp(deniedPage, {
    toolInput: { carId: 5 },
    toolName: "get_car_passport",
    isError: true,
    toolOutput: "passport consent required",
  });
  await expect(appFrame(deniedPage).getByText(/нужно разрешение passport/)).toBeVisible();
  await attachmentsPage.close();
  await deniedPage.close();

  const historyPage = await context.newPage();
  await mountMcpApp(historyPage, {
    toolInput: { carId: 5 },
    toolName: "get_record_history",
    toolOutput: {
      recordType: "expense",
      recordId: 11,
      deleted: false,
      items: [
        {
          id: 1,
          action: "update",
          actor: { displayName: "Алексей" },
          at: "2026-01-03T12:00:00Z",
          changes: [{ field: "amountKopecks", old: "125050", new: "130000" }],
        },
      ],
    },
  });
  const history = appFrame(historyPage);
  await expect(history.getByRole("heading", { name: "История изменений" })).toBeVisible();
  await expect(history.getByText("Алексей")).toBeVisible();
  await expect(history.getByText(/1[\s\u00a0\u202f]*250,50[\s\u00a0\u202f]*₽\s*→\s*1[\s\u00a0\u202f]*300[\s\u00a0\u202f]*₽/)).toBeVisible();
  await historyPage.close();
});

test("MCP Apps: стоимость владения, таймлайн и отчёт интерактивны", async ({ page, context }) => {
  let costCalls = 0;
  const cost = await mountMcpApp(page, {
    toolInput: { carId: 8 },
    toolName: "get_ownership_cost",
    toolOutput: {
      period: "all",
      month: "2026-12",
      currency: "RUB",
      trackingStartedOn: "2024-01-01",
      cashTotalKopecks: "5000000",
      entryCount: 12,
      ownershipCost: {
        from: "2024-01-01",
        through: "2026-12-15",
        days: 1080,
        distanceKm: 45000,
        fuelWashKopecks: "2000000",
        parkingKopecks: "0",
        otherKopecks: "500000",
        runningKopecks: "2500000",
        maintenanceKopecks: "3000000",
        serviceKopecks: "1500000",
        insuranceKopecks: "1000000",
        tiresKopecks: "500000",
        tireSets: 2,
        tireMileageMissing: false,
        marketChangeKopecks: null,
        totalKopecks: "5500000",
        costPerKmKopecks: "122",
        costPerDayKopecks: "5093",
      },
      marketChange: null,
      marketIncluded: false,
    },
    onCall(call) {
      if (call.name === "get_ownership_cost") {
        costCalls++;
        return {
          structuredContent: {
            period: "year",
            month: "2026-12",
            currency: "RUB",
            cashTotalKopecks: "1200000",
            entryCount: 4,
            ownershipCost: {
              from: "2026-01-01",
              through: "2026-12-15",
              days: 349,
              distanceKm: 12000,
              fuelWashKopecks: "700000",
              parkingKopecks: "0",
              otherKopecks: "100000",
              runningKopecks: "800000",
              maintenanceKopecks: "400000",
              serviceKopecks: "250000",
              insuranceKopecks: "100000",
              tiresKopecks: "50000",
              tireSets: 1,
              tireMileageMissing: false,
              marketChangeKopecks: null,
              totalKopecks: "1200000",
              costPerKmKopecks: "100",
              costPerDayKopecks: "3438",
            },
            marketChange: null,
            marketIncluded: false,
          },
        };
      }
      return { error: "unexpected " + call.name };
    },
  });
  const app = appFrame(page);
  await expect(app.getByRole("heading", { name: "Стоимость владения" })).toBeVisible();
  await expect(app.getByText(/55[\s\u00a0\u202f]*000[\s\u00a0\u202f]*₽/)).toBeVisible();
  await expect(app.getByText("Топливо и мойка")).toBeVisible();
  await expect(app.getByText("1,22 ₽/км")).toBeVisible();
  await app.getByRole("button", { name: "Год", exact: true }).click();
  await expect(app.getByText(/12[\s\u00a0\u202f]*000[\s\u00a0\u202f]*₽/).first()).toBeVisible();
  expect(costCalls).toBe(1);
  expect(cost.calls[0]).toEqual({
    name: "get_ownership_cost",
    arguments: expect.objectContaining({ carId: 8, period: "year" }),
  });

  const timelinePage = await context.newPage();
  const timeline = await mountMcpApp(timelinePage, {
    toolInput: { carId: 8 },
    toolName: "get_car_timeline",
    toolOutput: {
      year: "2026",
      availableYears: ["2026", "2025"],
      total: 5,
      limit: 2,
      offset: 0,
      hasMore: true,
      items: [
        {
          type: "expense",
          id: 101,
          date: "2026-11-02",
          title: "Топливо",
          category: "fuel",
          amountKopecks: "125050",
          odometerKm: 45000,
          comment: '<img src=x onerror="window.__xss=4">',
          source: "manual",
        },
        {
          type: "service",
          id: 201,
          date: "2026-10-01",
          title: "Плановое ТО",
          kind: "service",
          amountKopecks: "500000",
          expenseId: 102,
        },
      ],
    },
    onCall(call) {
      if (call.name === "get_car_timeline") {
        if (call.arguments.year === "2025") {
          return {
            structuredContent: {
              year: "2025",
              availableYears: ["2026", "2025"],
              total: 1,
              limit: 2,
              offset: 0,
              hasMore: false,
              items: [{ type: "reading", id: 1, date: "2025-05-01", odometerKm: 40123, source: "manual" }],
            },
          };
        }
        return {
          structuredContent: {
            year: "2026",
            availableYears: ["2026", "2025"],
            total: 5,
            limit: 2,
            offset: 2,
            hasMore: false,
            items: [
              { type: "reading", id: 301, date: "2026-09-01", odometerKm: 44900, source: "manual" },
              { type: "issue", id: 401, date: "2026-08-01", title: "Стук подвески", status: "open", severity: "high" },
              { type: "tire_changeover", id: 501, date: "2026-04-01", season: "winter", odometerKm: 40000 },
            ],
          },
        };
      }
      if (call.name === "get_attachments") {
        return {
          structuredContent: {
            items: [
              {
                id: 4,
                targetType: "expense",
                targetId: 101,
                expenseId: 101,
                originalName: "чек-ноябрь.pdf",
                contentType: "application/pdf",
                sizeBytes: 4096,
                createdAt: "2026-11-02T12:00:00Z",
              },
            ],
            hasMore: false,
          },
        };
      }
      return { error: "unexpected " + call.name };
    },
  });
  const tl = appFrame(timelinePage);
  await expect(tl.getByRole("heading", { name: "Хронология событий" })).toBeVisible();
  await expect(tl.getByRole("button", { name: "2026" })).toHaveAttribute("aria-pressed", "true");
  await expect(tl.getByText("Топливо", { exact: true })).toBeVisible();
  await expect(tl.getByText("Плановое ТО")).toBeVisible();
  await expect(tl.getByText('<img src=x onerror="window.__xss=4">')).toBeVisible();
  await expect(tl.locator("img")).toHaveCount(0);
  await tl.getByRole("button", { name: "Пробег" }).click();
  await expect(tl.getByText("Событий нет.")).toBeVisible();
  await tl.getByRole("button", { name: "Все", exact: true }).click();
  await tl.getByRole("button", { name: "Показать ещё" }).click();
  await expect(tl.getByText("Стук подвески")).toBeVisible();
  await expect(tl.getByText("Показано 5 из 5")).toBeVisible();
  expect(timeline.calls[0]).toEqual({
    name: "get_car_timeline",
    arguments: expect.objectContaining({ carId: 8, year: "2026", limit: 2, offset: 2 }),
  });
  const attachmentsButton = tl.locator(".card").filter({ hasText: "Топливо" }).getByRole("button", { name: "Вложения" });
  await attachmentsButton.press("Enter");
  await expect(tl.getByRole("heading", { name: "Вложения и чеки" })).toBeFocused();
  await expect(tl.getByText("чек-ноябрь.pdf")).toBeVisible();
  expect(timeline.calls[1]).toEqual({
    name: "get_attachments",
    arguments: expect.objectContaining({ carId: 8, expenseId: 101 }),
  });
  await tl.getByRole("button", { name: "← Назад" }).click();
  await expect(tl.getByRole("heading", { name: "Хронология событий" })).toBeVisible();
  await expect(attachmentsButton).toBeFocused();
  await tl.getByRole("button", { name: "2025" }).click();
  await expect(tl.getByRole("button", { name: "2025" })).toHaveAttribute("aria-pressed", "true");
  await expect(tl.getByText(/40[\s\u00a0\u202f]*123[\s\u00a0\u202f]*км/)).toBeVisible();
  expect(timeline.calls[2]).toMatchObject({ name: "get_car_timeline", arguments: { carId: 8, year: "2025", offset: 0 } });
  await timelinePage.close();

  const reportPage = await context.newPage();
  const reportCalls = await mountMcpApp(reportPage, {
    toolInput: { carId: 8 },
    toolName: "get_ownership_report",
    toolOutput: {
      asOf: "2026-12-15",
      currency: "RUB",
      car: { id: 8, name: "BMW 320Li", spec: "2022", odometerKm: 45000, odometerUpdatedAt: "2026-12-01", archivedAt: null },
      period: "all",
      month: "2026-12",
      cash: {
        totalKopecks: "5000000",
        entryCount: 12,
        fuelCount: 6,
        serviceVisitCount: 2,
        totalLiters: 240,
        distanceKm: 45000,
        costPerKmKopecks: "122",
        costPerDayKopecks: "5093",
      },
      ownershipCost: {
        from: "2024-01-01",
        through: "2026-12-15",
        days: 1080,
        distanceKm: 45000,
        fuelWashKopecks: "2000000",
        parkingKopecks: "0",
        otherKopecks: "500000",
        runningKopecks: "2500000",
        maintenanceKopecks: "3000000",
        serviceKopecks: "1500000",
        insuranceKopecks: "1000000",
        tiresKopecks: "500000",
        tireSets: 2,
        tireMileageMissing: false,
        marketChangeKopecks: "600000",
        totalKopecks: "6100000",
        costPerKmKopecks: "136",
        costPerDayKopecks: "5648",
      },
      market: {
        model: { brand: "BMW", name: "3 серия" },
        year: 2022,
        months: [{ month: "2026-11", priceKopecks: "250000000" }],
        updatedAt: "2026-12-01T00:00:00Z",
        stale: false,
        sourceUrl: "https://example.invalid/source",
      },
      depreciation: {
        amountKopecks: "600000",
        fromMonth: "2026-10",
        throughMonth: "2026-11",
        startPriceKopecks: "256000000",
        endPriceKopecks: "250000000",
        projected: false,
      },
      marketIncluded: true,
      overdueCount: 1,
      dueSoonCount: 2,
      maintenance: { items: [{ id: 1, title: "Масло ДВС", status: "overdue", dueDate: "2026-11-01", dueOdometerKm: 50000 }], hasMore: false },
      openIssueCount: 1,
      openIssues: { items: [{ id: 2, title: "Скрип тормозов", severity: "medium", status: "open", reportedDate: "2026-11-20", description: "При торможении" }], hasMore: false },
      activeWarranties: 1,
      expiredWarranties: 0,
      recentWorks: {
        items: [{ id: 201, title: "Замена масла", doneDate: "2026-10-01", odometerKm: 44000, amountKopecks: "500000", comment: "Оригинал" }],
        hasMore: false,
      },
    },
    onCall(call) {
      if (call.name === "get_attachments") {
        return {
          structuredContent: {
            items: [
              {
                id: 6,
                targetType: "service_log",
                targetId: 201,
                serviceLogId: 201,
                originalName: "заказ-наряд.pdf",
                contentType: "application/pdf",
                sizeBytes: 3072,
                createdAt: "2026-10-01T12:00:00Z",
              },
            ],
            hasMore: false,
          },
        };
      }
      if (call.name === "get_car_timeline") {
        return {
          structuredContent: {
            year: "2026",
            availableYears: ["2026"],
            total: 0,
            limit: 50,
            offset: 0,
            hasMore: false,
            items: [],
          },
        };
      }
      return { error: "unexpected " + call.name };
    },
  });
  const report = appFrame(reportPage);
  await expect(report.getByRole("heading", { name: "Отчёт к продаже" })).toBeVisible();
  await expect(report.getByText("BMW 320Li")).toBeVisible();
  await expect(report.getByRole("button", { name: "2026" })).toHaveCount(0);
  await report.getByRole("button", { name: "Обслуживание" }).click();
  await expect(report.getByText("Замена масла")).toBeVisible();
  await report.getByText("Замена масла").click();
  await report.getByRole("button", { name: "Вложения" }).click();
  await expect(report.getByRole("heading", { name: "Вложения и чеки" })).toBeVisible();
  await expect(report.getByText("заказ-наряд.pdf")).toBeVisible();
  expect(reportCalls.calls[0]!.arguments).toMatchObject({ carId: 8, serviceLogId: 201 });
  await report.getByRole("button", { name: "← Назад" }).click();
  await report.getByRole("button", { name: "Рынок" }).click();
  await expect(report.getByText("Изменение рынка (учтено в стоимости)")).toBeVisible();
  await expect(report.getByText("Рыночная оценка")).toBeVisible();
  await report.getByRole("button", { name: "Обзор" }).click();
  await report.getByRole("button", { name: "Открыть хронологию" }).click();
  await expect(report.getByRole("heading", { name: "Хронология событий" })).toBeVisible();
  expect(reportCalls.calls[1]).toEqual({
    name: "get_car_timeline",
    arguments: expect.objectContaining({ carId: 8 }),
  });
  await reportPage.close();
});

test("MCP Apps: health, forecasts, comparison and depreciation render dashboard views", async ({
  context,
}) => {
  const healthPage = await context.newPage();
  await mountMcpApp(healthPage, {
    toolInput: { carId: 8 },
    toolName: "get_vehicle_health",
    toolOutput: {
      car: { id: 8, name: "BMW 320Li", spec: "2022", odometerKm: 45000, odometerUpdatedAt: "2026-12-01", archivedAt: null },
      overdueCount: 1,
      dueSoonCount: 2,
      okCount: 3,
      maintenance: { items: [{ id: 1, title: "Масло ДВС", status: "overdue", dueDate: "2026-11-01", dueOdometerKm: 50000 }], hasMore: false },
      openIssueCount: 1,
      resolvedIssueCount: 2,
      highSeverityOpenCount: 0,
      openIssues: { items: [{ id: 2, title: "Скрип тормозов", severity: "medium", status: "open", reportedDate: "2026-11-20" }], hasMore: false },
      activeWarranties: 1,
      expiredWarranties: 0,
    },
  });
  const health = appFrame(healthPage);
  await expect(health.getByRole("heading", { name: "BMW 320Li" })).toBeVisible();
  await expect(health.getByText("Просрочено ТО")).toBeVisible();
  await expect(health.getByText("Масло ДВС")).toBeVisible();
  await health.getByRole("button", { name: "Проблемы" }).click();
  await expect(health.getByText("Скрип тормозов")).toBeVisible();
  await healthPage.close();

  const forecastPage = await context.newPage();
  await mountMcpApp(forecastPage, {
    toolInput: { carId: 8 },
    toolName: "get_expense_forecast",
    toolOutput: {
      month: "2026-12",
      currency: "RUB",
      monthlyNorm: { regularKopecks: "3000000", reserveKopecks: "500000", oneOffKopecks: "0", totalKopecks: "3500000", historyMonths: 6, reason: null },
      forecast: {
        asOf: "2026-12-15",
        until: "2027-03-15",
        entries: [{ itemId: 1, title: "Масло ДВС", date: "2027-01-10", amountKopecks: "500000", source: "maintenance", reason: "dueDate" }],
        totalKopecks: "500000",
        monthlyReserveKopecks: "166667",
        unknownCount: 0,
        missingTarget: [],
        unscheduled: [],
        calendarOnly: [],
        incomplete: false,
      },
      months: [{ month: "2026-12", recurringBaseKopecks: "3000000", plannedKopecks: "0", totalKopecks: "3000000", unknownCount: 0 }],
    },
  });
  const forecast = appFrame(forecastPage);
  await expect(forecast.getByRole("heading", { name: "Прогноз расходов" })).toBeVisible();
  await expect(forecast.getByText(/35[\s\u00a0\u202f]*000[\s\u00a0\u202f]*₽/)).toBeVisible();
  await forecast.getByRole("button", { name: "3 месяца" }).click();
  await expect(forecast.getByText("Помесячный прогноз")).toBeVisible();
  await forecast.getByRole("button", { name: "Работы" }).click();
  await expect(forecast.getByText("Ближайшие работы")).toBeVisible();
  await expect(forecast.getByText("Масло ДВС")).toBeVisible();
  await forecastPage.close();

  const comparePage = await context.newPage();
  await mountMcpApp(comparePage, {
    toolInput: {},
    toolName: "compare_ownership",
    toolOutput: {
      period: "all",
      month: "2026-12",
      currency: "RUB",
      hasMore: false,
      items: [
        {
          car: { id: 8, name: "BMW 320Li", spec: "2022", odometerKm: 45000 },
          ownershipCost: {
            from: "2024-01-01",
            through: "2026-12-15",
            days: 1080,
            distanceKm: 45000,
            runningKopecks: "2500000",
            maintenanceKopecks: "3000000",
            totalKopecks: "5500000",
            costPerKmKopecks: "122",
            costPerDayKopecks: "5093",
          },
          marketChange: null,
          marketIncluded: false,
        },
      ],
    },
  });
  const compare = appFrame(comparePage);
  await expect(compare.getByRole("heading", { name: "Сравнение стоимости владения" })).toBeVisible();
  await expect(compare.locator("strong").filter({ hasText: "BMW 320Li" })).toBeVisible();
  await comparePage.close();

  const depreciationPage = await context.newPage();
  await mountMcpApp(depreciationPage, {
    toolInput: { carId: 8 },
    toolName: "get_depreciation",
    toolOutput: {
      period: "year",
      month: "2026-12",
      currency: "RUB",
      from: "2026-01-01",
      through: "2026-12-15",
      days: 349,
      distanceKm: 12000,
      market: { model: { brand: "BMW", name: "3 серия" }, year: 2022, months: [{ month: "2026-11", priceKopecks: "250000000" }], updatedAt: "2026-12-01T00:00:00Z", stale: false },
      depreciation: { amountKopecks: "600000", fromMonth: "2026-10", throughMonth: "2026-11", startPriceKopecks: "256000000", endPriceKopecks: "250000000", projected: false },
      reason: "",
    },
  });
  const depreciation = appFrame(depreciationPage);
  await expect(depreciation.getByRole("heading", { name: "Амортизация" })).toBeVisible();
  await expect(depreciation.getByText("Изменение рынка")).toBeVisible();
  await expect(depreciation.getByText(/6[\s\u00a0\u202f]*000[\s\u00a0\u202f]*₽/)).toBeVisible();
  await depreciationPage.close();
});

test("MCP Apps: legacy window.openai поддерживает theme, toolInput и callTool", async ({ page }) => {
  const calls: ToolCall[] = [];
  await page.exposeFunction("__legacyAppCall", async (call: ToolCall) => {
    calls.push(call);
    if (call.name === "add_odometer_reading")
      return { content: [], structuredContent: { id: 9, created: true }, isError: false };
    return { content: [], structuredContent: {}, isError: false };
  });
  await page.addInitScript(() => {
    const host = {
      theme: "dark",
      toolInput: { carId: 5 },
      toolOutput: {
        id: 5,
        name: "Legacy BMW",
        spec: "320i",
        odometerKm: 120000,
        odometerUpdatedAt: "2026-01-01T10:00:00Z",
        archivedAt: null,
      },
      async callTool(name: string, args: Record<string, unknown>) {
        return await (window as unknown as {
          __legacyAppCall: (call: unknown) => Promise<unknown>;
        }).__legacyAppCall({ name, arguments: args });
      },
    };
    (window as unknown as { openai: unknown }).openai = host;
  });
  await page.route("http://mcp-app.test/", (route) =>
    route.fulfill({ contentType: "text/html; charset=utf-8", body: appHTML }),
  );
  await page.goto("http://mcp-app.test/");
  await expect(page.getByRole("heading", { name: "Legacy BMW" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.style.colorScheme)).toBe("dark");
  await page.evaluate(() => {
    const host = (window as unknown as {
      openai: { toolOutput: unknown; toolInput: unknown; theme: string };
    }).openai;
    host.toolOutput = {
      id: 5,
      name: "Updated BMW",
      spec: "320i",
      odometerKm: 120000,
      odometerUpdatedAt: "2026-01-01T10:00:00Z",
      archivedAt: null,
    };
    host.theme = "light";
    window.dispatchEvent(new Event("openai:set_globals"));
  });
  await expect(page.getByRole("heading", { name: "Updated BMW" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.style.colorScheme)).toBe("light");
  await page.getByRole("button", { name: "Добавить пробег" }).click();
  await page.locator("label.field").filter({ hasText: "Пробег, км" }).locator("input").fill("120500");
  await page.getByRole("button", { name: "Проверить", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Подтвердить показание пробега" })).toBeVisible();
  expect(calls).toHaveLength(0);
  await page.getByRole("button", { name: "Записать пробег" }).click();
  await expect(page.getByRole("heading", { name: "Пробег записан" })).toBeVisible();
  expect(calls).toHaveLength(1);
  expect(calls[0]!.arguments).toMatchObject({ carId: 5, odometerKm: 120500 });
});

test("MCP Apps: существующие представления гаража сохранены", async ({ context }) => {
  const summaryPage = await context.newPage();
  await mountMcpApp(summaryPage, {
    toolInput: { carId: 5 },
    toolName: "get_summary",
    toolOutput: {
      period: "month",
      month: "2026-12",
      totalKopecks: "5000000",
      entryCount: 12,
      fuelCount: 4,
      totalLiters: 120,
      distanceKm: 1000,
      costPerKmKopecks: "5000",
      byCategory: [{ category: "fuel", totalKopecks: "3000000", count: 4, sharePercent: 60 }],
    },
  });
  const summary = appFrame(summaryPage);
  await expect(summary.getByRole("heading", { name: /50[\s\u00a0\u202f]*000[\s\u00a0\u202f]*₽/ })).toBeVisible();
  await expect(summary.getByText("Топливо", { exact: true })).toBeVisible();
  await expect(summary.locator(".bar-row")).toHaveCount(1);
  await expect(summary.locator(".bar-fill")).toHaveAttribute("style", /width: 60%/);
  await expect(summary.locator("meter")).toHaveCount(0);
  await summary.getByRole("button", { name: "Показатели" }).click();
  await expect(summary.getByText(/1[\s\u00a0\u202f]*000[\s\u00a0\u202f]*км/)).toBeVisible();
  await summaryPage.close();

  const analyticsPage = await context.newPage();
  await mountMcpApp(analyticsPage, {
    toolInput: { carId: 5 },
    toolName: "get_period_analytics",
    toolOutput: {
      months: [{ month: "2026-11", totalKopecks: "1000000", entryCount: 2 }],
      current: { totalKopecks: "2000000", from: "2026-12-01", to: "2026-12-31", entryCount: 3 },
      previous: { totalKopecks: "1500000", from: "2026-11-01", to: "2026-11-30", entryCount: 2 },
      deltaKopecks: "500000",
      deltaPercent: 33,
      categoryFilter: null,
      byCategory: [
        { category: "service", currentKopecks: "1200000", previousKopecks: "1000000", deltaKopecks: "200000", previousCount: 1, currentCount: 2 },
      ],
    },
  });
  const analytics = appFrame(analyticsPage);
  await expect(analytics.getByRole("heading", { name: /20[\s\u00a0\u202f]*000[\s\u00a0\u202f]*₽/ })).toBeVisible();
  await expect(analytics.locator(".bar-row")).toContainText(/60%.*ранее.*10\s*000/);
  await expect(analytics.locator(".bar-fill")).toHaveAttribute("style", /width: 60%/);
  await analytics.getByRole("button", { name: "12 месяцев" }).click();
  await expect(analytics.getByText(/ноябрь 2026/i)).toBeVisible();
  await analytics.getByRole("button", { name: "Сравнение" }).click();
  await expect(analytics.getByText("Текущий период")).toBeVisible();
  await analyticsPage.close();

  const maintenancePage = await context.newPage();
  await mountMcpApp(maintenancePage, {
    toolInput: { carId: 5 },
    toolName: "get_maintenance",
    toolOutput: {
      odometerKm: 45000,
      odometerUpdatedAt: "2026-12-01",
      items: [{ id: 1, title: "Масло ДВС", status: "overdue", dueDate: "2026-11-01", dueOdometerKm: 50000 }],
      hasMore: false,
    },
  });
  const maintenance = appFrame(maintenancePage);
  await expect(maintenance.getByRole("heading", { name: "Предстоящие ТО" })).toBeVisible();
  await expect(maintenance.getByText("Масло ДВС")).toBeVisible();
  await maintenancePage.close();

  const visitPage = await context.newPage();
  await mountMcpApp(visitPage, {
    toolInput: { carId: 5 },
    toolName: "prepare_service_visit",
    toolOutput: {
      name: "BMW 320Li",
      odometerKm: 45000,
      odometerUpdatedAt: "2026-12-01",
      maintenance: {
        items: [{ id: 1, title: "Масло ДВС", status: "due_soon", dueDate: "2026-12-20", dueOdometerKm: 50000 }],
        hasMore: false,
      },
      openIssues: {
        items: [{ id: 2, title: "Скрип тормозов", severity: "medium", status: "open", reportedDate: "2026-12-01" }],
        hasMore: false,
      },
    },
  });
  const visit = appFrame(visitPage);
  await expect(visit.getByRole("heading", { name: "Перед визитом в сервис" })).toBeVisible();
  await expect(visit.getByText("Масло ДВС")).toBeVisible();
  await expect(visit.getByText("Скрип тормозов")).toBeVisible();
  await visitPage.close();

  const bmwPage = await context.newPage();
  await mountMcpApp(bmwPage, {
    toolInput: {},
    toolName: "search_bmw",
    toolOutput: {
      items: [{ chassis: "G28", model: "320Li", engine: "B48", drive: "RWD", market: "CN", gearbox: "AT" }],
      hasMore: false,
    },
  });
  const bmw = appFrame(bmwPage);
  await expect(bmw.getByRole("heading", { name: "Справочник BMW" })).toBeVisible();
  await expect(bmw.getByText("G28 · 320Li")).toBeVisible();
  await bmwPage.close();
});
