import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { it } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import type { Expense, ServiceLog, ServiceLogListResponse } from "../../shared/types.ts";
import { buildFullFixtureFlow } from "./fixtures.ts";
import { CheckinHttpError, ConfirmedHistoryStore, submitWorkshopInvoice } from "./workshop-handoff.ts";
import type { CheckinSubmitResult } from "./workshop-handoff.ts";

type Submission = Parameters<ConfirmedHistoryStore["submitConfirmedHistoryToCheckin"]>[0];

it("imports one workshop invoice into authenticated Check-in service history across adapter processes", {
  timeout: 20_000,
}, async (t) => {
  const binary = process.env.CHECKIN_TEST_SERVER;
  assert.ok(binary, "Set CHECKIN_TEST_SERVER to an absolute path to the locally built Go server");
  const dir = await mkdtemp(join(tmpdir(), "checkin-workshop-"));
  const baseUrl = await startServer(binary, dir, t);
  const sessionCookie = await login(baseUrl, 810001);
  const foreignCookie = await login(baseUrl, 810002);
  const carId = await garageCarId(baseUrl, sessionCookie);
  const otherCarId = await garageCarId(baseUrl, foreignCookie);
  assert.ok(Number.isSafeInteger(carId) && carId > 0 && otherCarId !== carId);

  const { consent, approval, invoice } = buildFullFixtureFlow(carId);
  const revisedInvoice = submitWorkshopInvoice({
    ...invoice,
    approval,
    consent,
    nowIso: invoice.issuedAt,
    lines: invoice.lines.map((line) => line.lineId === "line-oil-labor"
      ? { ...line, amountKopecks: 350_000 }
      : line.lineId === "line-oil-parts" ? { ...line, title: "Replacement oil and filter" } : line),
  });
  assert.deepEqual(revisedInvoice.unapprovedLineIds, ["line-oil-labor", "line-oil-parts", "line-extra-washer"]);
  const confirmation = {
    exchangeId: "workshop-proof",
    idempotencyKey: "workshop-confirm-0042",
    role: "owner" as const,
    carId,
    consent,
    approval,
    invoice: revisedInvoice,
    acceptUnapprovedLineIds: revisedInvoice.unapprovedLineIds,
    nowIso: "2026-12-27T15:10:00Z",
  };
  const submission = { baseUrl, sessionCookie, confirmation };
  const ledger = join(dir, "confirmations.sqlite");
  const store = new ConfirmedHistoryStore(ledger);
  let created: CheckinSubmitResult;
  try {
    await assert.rejects(store.submitConfirmedHistoryToCheckin({ ...submission, sessionCookie: "" }),
      (err) => err instanceof CheckinHttpError && err.status === 401);
    await assert.rejects(store.submitConfirmedHistoryToCheckin({ ...submission, sessionCookie: foreignCookie }),
      (err) => err instanceof CheckinHttpError && err.status === 404);
    for (const id of ["line-oil-labor", "line-oil-parts"]) {
      await assert.rejects(store.submitConfirmedHistoryToCheckin({
        ...submission,
        confirmation: {
          ...confirmation,
          acceptUnapprovedLineIds: confirmation.acceptUnapprovedLineIds.filter((lineId) => lineId !== id),
        },
      }), { code: "UNAPPROVED_ITEMS_PRESENT" });
    }
    await assert.rejects(store.submitConfirmedHistoryToCheckin({
      ...submission,
      confirmation: { ...confirmation, consent: { ...consent, revoked: true } },
    }), { code: "CONSENT_INACTIVE" });

    const invalidInvoice = {
      ...revisedInvoice,
      lines: revisedInvoice.lines.map((line) => ({ ...line, amountKopecks: 0 })),
      finalTotalKopecks: 0,
    };
    for (const key of ["first-rejected-key", confirmation.idempotencyKey]) {
      await assert.rejects(store.submitConfirmedHistoryToCheckin({
        ...submission,
        confirmation: { ...confirmation, idempotencyKey: key, invoice: invalidInvoice },
      }), (err) => err instanceof CheckinHttpError && err.status === 400);
      assert.equal(store.countForCar(carId), 0);
    }
  } finally {
    store.close();
  }

  const corrected = submitFromFreshProcess(ledger, submission);
  assert.equal(corrected.status, 201);
  created = corrected as CheckinSubmitResult;

  const reorderedLines = approval.approvedLines.map(({ lineId, kind, title, amountKopecks }) => ({
    title, amountKopecks, kind, lineId,
  }));
  const retry = {
    ...submission,
    confirmation: {
      ...confirmation,
      approval: { ...approval, approvedLines: reorderedLines },
      exchangeId: "retry",
      nowIso: "2026-12-28T15:10:00Z",
    },
  };
  const assertReplay = () => {
    const replay = submitFromFreshProcess(ledger, retry);
    assert.equal(replay.status, 200);
    assert.deepEqual(replay.body, created.body);
  };
  assertReplay();

  const stored = new DatabaseSync(ledger);
  const fingerprint = JSON.parse(String(stored.prepare("SELECT fingerprint FROM confirmations").get()?.fingerprint));
  stored.prepare("UPDATE confirmations SET fingerprint = ?")
    .run(JSON.stringify({ ...fingerprint, approvedLines: reorderedLines }));
  stored.close();
  assertReplay();

  const legacy = new DatabaseSync(ledger);
  delete fingerprint.approvedLines;
  legacy.prepare("UPDATE confirmations SET fingerprint = ?").run(JSON.stringify(fingerprint));
  legacy.exec("ALTER TABLE confirmations DROP COLUMN active_attempts; ALTER TABLE confirmations DROP COLUMN retain;");
  legacy.close();

  const legacyApproval = { ...approval };
  Reflect.deleteProperty(legacyApproval, "approvedLines");
  assert.equal(submitFromFreshProcess(ledger, {
    ...retry,
    confirmation: { ...retry.confirmation, approval: legacyApproval },
  }).code, "REAPPROVAL_REQUIRED");
  assert.equal(submitFromFreshProcess(ledger, {
    ...retry,
    confirmation: { ...retry.confirmation, consent: { ...consent, revoked: true } },
  }).code, "CONSENT_INACTIVE");
  assertReplay();

  const changes = [
    { change: { idempotencyKey: "new-key" }, code: "ORDER_ALREADY_CONFIRMED" },
    { change: { approval: { ...approval, approvalId: "new-approval" } }, code: "IDEMPOTENCY_CONFLICT" },
    { change: { approval: { ...approval, approvedTotalKopecks: 1_190_000 } }, code: "IDEMPOTENCY_CONFLICT" },
    {
      change: {
        approval: {
          ...approval,
          approvedLines: approval.approvedLines.map((line) => ({ ...line, title: "Different approved work" })),
        },
      },
      code: "IDEMPOTENCY_CONFLICT",
    },
    {
      change: {
        invoice: {
          ...revisedInvoice,
          lines: revisedInvoice.lines.map((line) => line.lineId === "line-extra-washer"
            ? { ...line, title: "Changed washer", amountKopecks: 20_000 }
            : line),
          finalTotalKopecks: 1_320_000,
          varianceKopecks: 120_000,
        },
      },
      code: "IDEMPOTENCY_CONFLICT",
    },
  ];
  for (const { change, code } of changes) {
    assert.equal(submitFromFreshProcess(ledger, {
      ...retry,
      confirmation: { ...retry.confirmation, ...change },
    }).code, code);
  }

  const carUrl = `${baseUrl}/api/v1/cars/${carId}`;
  const headers = { Cookie: sessionCookie };
  const history = await readJson<ServiceLogListResponse>(await fetch(`${carUrl}/service-logs`, { headers }));
  const expenses = await readJson<{ items: Expense[] }>(await fetch(`${carUrl}/expenses/export/all`, { headers }));
  const write = created.body as { log: ServiceLog; expense: Expense };
  assert.equal(history.items.length, 1);
  assert.equal(expenses.items.length, 1);
  const log = history.items[0]!;
  const expense = expenses.items[0]!;
  assert.equal(log.id, write.log.id);
  assert.equal(expense.id, write.expense.id);
  assert.equal(log.expenseId, expense.id);
  assert.equal(log.kind, "repair");
  assert.equal(log.doneDate, "2026-12-27");
  assert.equal(log.title, "Engine oil & filter service; Replacement oil and filter; Drain plug crush washer");
  assert.equal(log.comment, "Workshop ref: KZN-STO-2026-0042");
  assert.equal(log.amountKopecks, 1_315_000);
  assert.equal(expense.category, "service");
  assert.equal(expense.amountKopecks, 1_315_000);
  t.diagnostic(`Go rejected unauthorized requests with HTTP 401/404 and invalid invoices with 400. Correction after reopening returned 201 and replay returned 200. Car ${carId}: one service log ${log.id}, one linked expense ${expense.id}, ${expense.amountKopecks} kopecks. Reordered and migrated reservations replayed the original response. Missing approval details and revoked consent blocked replay.`);
});

async function startServer(binary: string, dir: string, t: import("node:test").TestContext): Promise<string> {
  const socket = createServer().listen(0, "127.0.0.1");
  await once(socket, "listening");
  const address = socket.address();
  assert.ok(address && typeof address !== "string");
  await new Promise<void>((resolve) => socket.close(() => resolve()));

  const baseUrl = `http://127.0.0.1:${address.port}`;
  const server = spawn(binary, ["serve"], {
    cwd: dir,
    env: {
      ADDR: `127.0.0.1:${address.port}`,
      DATA_DIR: join(dir, "garage"),
      DEV_ALLOW_BYPASS: "1",
      COOKIE_SECURE: "0",
    },
    stdio: ["ignore", "ignore", "pipe"],
  });
  let log = "";
  server.stderr.on("data", (chunk) => { log += String(chunk); });
  const closed = once(server, "close");
  // Observe a failed spawn immediately while the readiness loop exits.
  void closed.catch(() => {});
  t.after(async () => {
    server.kill();
    try {
      await closed;
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
  for (let attempt = 0; attempt < 100 && server.exitCode === null && server.pid; attempt++) {
    const health = await fetch(`${baseUrl}/api/v1/health`).catch(() => null);
    if (health?.ok) return baseUrl;
    await delay(50);
  }
  throw new Error(`Check-in did not become ready: ${log}`);
}

async function login(baseUrl: string, telegramId: number): Promise<string> {
  const response = await fetch(`${baseUrl}/api/v1/auth/dev-login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ telegramId, displayName: "Fictional workshop pilot" }),
  });
  await readJson(response);
  const cookies = response.headers.getSetCookie();
  assert.ok(cookies.length > 0);
  return cookies.map((cookie) => cookie.split(";")[0]).join("; ");
}

async function garageCarId(baseUrl: string, cookie: string): Promise<number> {
  const response = await fetch(`${baseUrl}/api/v1/cars`, { headers: { Cookie: cookie } });
  const body = await readJson<{ cars: { id: number }[] }>(response);
  assert.equal(body.cars.length, 1);
  return body.cars[0]!.id;
}

async function readJson<T>(response: Response, status = 200): Promise<T> {
  const body = await response.text();
  assert.equal(response.status, status, `${response.url}: ${body}`);
  return JSON.parse(body) as T;
}

function submitFromFreshProcess(ledger: string, submission: Submission): Partial<CheckinSubmitResult> & { code?: string } {
  const script = `
    import { readFileSync } from "node:fs";
    import { ConfirmedHistoryStore, PilotError } from ${JSON.stringify(new URL("./workshop-handoff.ts", import.meta.url).href)};
    const { ledger, submission } = JSON.parse(readFileSync(0, "utf8"));
    const store = new ConfirmedHistoryStore(ledger);
    try {
      console.log(JSON.stringify(await store.submitConfirmedHistoryToCheckin(submission)));
    } catch (error) {
      if (!(error instanceof PilotError)) throw error;
      console.log(JSON.stringify({ code: error.code }));
    } finally {
      store.close();
    }
  `;
  const child = spawnSync(process.execPath, ["--input-type=module", "--eval", script], {
    input: JSON.stringify({ ledger, submission }),
    encoding: "utf8",
    timeout: 5_000,
  });
  assert.ifError(child.error);
  assert.equal(child.status, 0, child.stderr);
  return JSON.parse(child.stdout);
}
