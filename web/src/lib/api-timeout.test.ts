import assert from "node:assert/strict";
import test from "node:test";
import { api, ApiError, createCarApi, getErrorMessage, isConnectionError, setUnauthorizedHandler } from "./api.ts";

const car = createCarApi(7);

function isTimeout(error: unknown) {
  return isConnectionError(error) && getErrorMessage(error) === "Сервер отвечает слишком долго. Попробуйте повторить — введённые данные на месте.";
}

test("a timed-out expense is sent once and a manual retry uses the original key", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const requests: RequestInit[] = [];
  t.mock.method(globalThis, "fetch", (_url: string, init: RequestInit) => {
    requests.push(init);
    if (requests.length === 1) return new Promise<Response>(() => {});
    return Promise.resolve(Response.json({ id: 42 }));
  });
  const send = () => car.createExpense({ category: "wash", amountKopecks: 57_000 }, "same-draft");
  const first = send();
  t.mock.timers.tick(14_999);
  assert.equal(requests[0]?.signal?.aborted, false);
  t.mock.timers.tick(1);
  await assert.rejects(first, isTimeout);
  assert.equal(requests[0]?.signal?.aborted, true);
  assert.equal(requests.length, 1);
  assert.equal((await send()).id, 42);
  assert.deepEqual(requests.map((r) => new Headers(r.headers).get("Idempotency-Key")), ["same-draft", "same-draft"]);
  assert.equal(requests[1]?.body, requests[0]?.body);
});

for (const status of [200, 503]) {
  test(`the original deadline still applies when the ${status} body stalls after headers`, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const response = new Response(new ReadableStream(), { status });
    t.mock.method(globalThis, "fetch", () => {
      t.mock.timers.tick(14_000);
      return Promise.resolve(response);
    });
    const caller = new AbortController();
    const result = api.getCars(caller.signal);
    await Promise.resolve();
    assert.ok(response.bodyUsed);
    t.mock.timers.tick(1_000);
    await assert.rejects(result, isTimeout);
    assert.equal(caller.signal.aborted, false);
  });
}

test("caller cancellation is preserved before fetch and during a receipt body read", async (t) => {
  const response = new Response(new ReadableStream());
  const fetch = t.mock.method(globalThis, "fetch", () => Promise.resolve(response));
  const caller = new AbortController();
  const result = car.recognizeReceipt(new File(["photo"], "receipt.png"), caller.signal);
  await Promise.resolve();
  assert.ok(response.bodyUsed);
  caller.abort();
  const canceled = (error: unknown) => error === caller.signal.reason && !isConnectionError(error);
  await assert.rejects(result, canceled);
  await assert.rejects(api.getCars(caller.signal), canceled);
  assert.equal(fetch.mock.callCount(), 1);
});

test("OCR and file uploads have a bounded 45 second budget", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const signals: AbortSignal[] = [];
  t.mock.method(globalThis, "fetch", (_url: string, init: RequestInit) => {
    signals.push(init.signal!);
    return new Promise<Response>(() => {});
  });
  const file = new File(["photo"], "receipt.png");
  const ocr = car.recognizeReceipt(file, new AbortController().signal);
  const upload = car.uploadAttachment(file, { expenseId: 42 }, "receipt-42");
  t.mock.timers.tick(44_999);
  assert.deepEqual(signals.map((s) => s.aborted), [false, false]);
  t.mock.timers.tick(1);
  await Promise.all([assert.rejects(ocr, isTimeout), assert.rejects(upload, isTimeout)]);
});

test("completed requests release the caller and timer and preserve the HTTP error", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const caller = new AbortController();
  let unauthorized = 0;
  setUnauthorizedHandler(() => unauthorized++);
  t.after(() => setUnauthorizedHandler(null));
  const signals: AbortSignal[] = [];
  t.mock.method(globalThis, "fetch", (_url: string, init: RequestInit) => {
    signals.push(init.signal!);
    return Promise.resolve(Response.json({ error: { code: "unauthorized", message: "Войдите" } }, { status: 401 }));
  });
  const check = (error: unknown) => error instanceof ApiError && error.status === 401 && error.code === "unauthorized";
  await assert.rejects(api.getSession(caller.signal), check);
  await assert.rejects(api.getCars(caller.signal), check);
  assert.equal(unauthorized, 1);
  caller.abort();
  t.mock.timers.tick(45_000);
  assert.deepEqual(signals.map((s) => s.aborted), [false, false]);
});

test("an interrupted JSON success response leaves the expense eligible for a safe retry", async (t) => {
  t.mock.method(globalThis, "fetch", () => Promise.resolve(new Response('{"id":', { status: 201 })));
  await assert.rejects(car.createExpense({ category: "wash", amountKopecks: 56000 }, "same-key"), isConnectionError);
});

test("non-JSON HTTP errors return plain-language recovery copy without status codes", async (t) => {
  for (const status of [400, 403, 404, 409, 413, 429, 502]) {
    t.mock.method(globalThis, "fetch", () => Promise.resolve(new Response("<html>gateway</html>", { status })));
    await assert.rejects(car.createExpense({ category: "wash", amountKopecks: 56000 }, "plain-" + status), (error: unknown) => {
      const message = getErrorMessage(error);
      return error instanceof ApiError && !message.includes(String(status)) && !/Ошибка\s+\d/.test(message);
    });
  }
});
