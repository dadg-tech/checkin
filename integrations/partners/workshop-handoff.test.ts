import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import {
  FICTIONAL_CAR_ID,
  FICTIONAL_CONSENT,
  FICTIONAL_ESTIMATE_LINES,
  FICTIONAL_OTHER_CAR_ID,
  FICTIONAL_VEHICLE_BRIEF,
  FICTIONAL_WORKSHOP_ID,
  buildFullFixtureFlow,
} from "./fixtures.ts";
import {
  ConfirmedHistoryStore,
  PilotError,
  buildCheckinServiceLogPayload,
  createWorkshopRequest,
  recordOwnerApproval,
  submitWorkshopEstimate,
  submitWorkshopInvoice,
} from "./workshop-handoff.ts";

describe("4.3 Kazan workshop handoff pilot", () => {
  it("redacts VIN, plate, private notes and historical prices by default", () => {
    const req = createWorkshopRequest({
      requestId: "req-001",
      role: "owner",
      consent: FICTIONAL_CONSENT,
      brief: FICTIONAL_VEHICLE_BRIEF,
      nowIso: "2026-12-27T11:00:00Z",
    });

    assert.equal(req.carId, FICTIONAL_CAR_ID);
    assert.equal(req.modelHint, "BMW 320d G20 (B47)");
    assert.equal(req.vin, undefined);
    assert.equal(req.plate, undefined);
    assert.equal("privateNotes" in req, false);
    assert.equal("historicalPriceKopecks" in req, false);
  });

  it("rejects invalid dates, expiration at equality, revoked consent, and non-owner roles", () => {
    assert.throws(
      () =>
        createWorkshopRequest({
          requestId: "req-bad-date",
          role: "owner",
          consent: FICTIONAL_CONSENT,
          brief: FICTIONAL_VEHICLE_BRIEF,
          nowIso: "not-a-date",
        }),
      (err: unknown) => err instanceof PilotError && err.code === "INVALID_DATE",
    );

    assert.throws(
      () =>
        createWorkshopRequest({
          requestId: "req-eq-expiry",
          role: "owner",
          consent: FICTIONAL_CONSENT,
          brief: FICTIONAL_VEHICLE_BRIEF,
          nowIso: FICTIONAL_CONSENT.expiresAt,
        }),
      (err: unknown) => err instanceof PilotError && err.code === "CONSENT_INACTIVE",
    );

    assert.throws(() => createWorkshopRequest({
      requestId: "req-revoked",
      role: "owner",
      consent: { ...FICTIONAL_CONSENT, revoked: true },
      brief: FICTIONAL_VEHICLE_BRIEF,
      nowIso: "2026-12-27T11:00:00Z",
    }), { code: "CONSENT_INACTIVE" });

    assert.throws(
      () =>
        createWorkshopRequest({
          requestId: "req-editor",
          role: "editor",
          consent: FICTIONAL_CONSENT,
          brief: FICTIONAL_VEHICLE_BRIEF,
          nowIso: "2026-12-27T11:00:00Z",
        }),
      (err: unknown) => err instanceof PilotError && err.code === "FORBIDDEN_ROLE",
    );
  });

  it("rejects unsafe amounts, overflowing sums, duplicate line IDs, and handoff mismatches", () => {
    const { req, estimate, approval } = buildFullFixtureFlow();

    assert.throws(
      () =>
        submitWorkshopEstimate({
          estimateId: "est-overflow",
          request: req,
          consent: FICTIONAL_CONSENT,
          workshopId: FICTIONAL_WORKSHOP_ID,
          revision: 1,
          lines: [
            { lineId: "a", kind: "labor", title: "A", amountKopecks: Number.MAX_SAFE_INTEGER },
            { lineId: "b", kind: "parts", title: "B", amountKopecks: 1 },
          ],
          nowIso: "2026-12-27T12:00:00Z",
        }),
      (err: unknown) => err instanceof PilotError && err.code === "INVALID_MONEY",
    );

    assert.throws(
      () =>
        submitWorkshopEstimate({
          estimateId: "est-dup",
          request: req,
          consent: FICTIONAL_CONSENT,
          workshopId: FICTIONAL_WORKSHOP_ID,
          revision: 1,
          lines: [
            { lineId: "dup", kind: "labor", title: "A", amountKopecks: 100 },
            { lineId: "dup", kind: "parts", title: "B", amountKopecks: 200 },
          ],
          nowIso: "2026-12-27T12:00:00Z",
        }),
      (err: unknown) => err instanceof PilotError && err.code === "DUPLICATE_LINE_ID",
    );

    assert.throws(
      () =>
        submitWorkshopEstimate({
          estimateId: "est-wrong-ws",
          request: req,
          consent: FICTIONAL_CONSENT,
          workshopId: "other-workshop",
          revision: 1,
          lines: FICTIONAL_ESTIMATE_LINES,
          nowIso: "2026-12-27T12:00:00Z",
        }),
      (err: unknown) => err instanceof PilotError && err.code === "HANDOFF_MISMATCH",
    );

    assert.throws(
      () =>
        recordOwnerApproval({
          approvalId: "app-wrong-rev",
          role: "owner",
          consent: FICTIONAL_CONSENT,
          estimate,
          expectedRevision: 2,
          decisions: {
            "line-oil-labor": "approved",
            "line-oil-parts": "approved",
            "line-brake-pads": "deferred",
          },
          nowIso: "2026-12-27T12:15:00Z",
        }),
      (err: unknown) => err instanceof PilotError && err.code === "HANDOFF_MISMATCH",
    );

    assert.throws(
      () =>
        submitWorkshopInvoice({
          invoiceId: "inv-wrong-car",
          invoiceRef: "KZN-STO-9999",
          consent: FICTIONAL_CONSENT,
          approval,
          carId: FICTIONAL_OTHER_CAR_ID,
          workshopId: FICTIONAL_WORKSHOP_ID,
          estimateId: estimate.estimateId,
          revision: 1,
          lines: [FICTIONAL_ESTIMATE_LINES[0]!],
          nowIso: "2026-12-27T15:00:00Z",
        }),
      (err: unknown) => err instanceof PilotError && err.code === "VEHICLE_MISMATCH",
    );
  });

  it("requires explicit acceptance of unapproved items, blocks changed payload replay, and blocks double-confirmation under different keys", (t) => {
    const { approval, invoice } = buildFullFixtureFlow();
    const store = new ConfirmedHistoryStore(":memory:");
    t.after(() => store.close());

    // Unapproved item blocks confirmation until explicitly accepted.
    assert.throws(
      () =>
        store.confirmAndExportHistory({
          exchangeId: "ex-unapproved",
          idempotencyKey: "idem-kzn-0042",
          role: "owner",
          carId: FICTIONAL_CAR_ID,
          consent: FICTIONAL_CONSENT,
          approval,
          invoice,
          nowIso: "2026-12-27T15:10:00Z",
        }),
      (err: unknown) => err instanceof PilotError && err.code === "UNAPPROVED_ITEMS_PRESENT",
    );

    // Explicit acceptance succeeds.
    const first = store.confirmAndExportHistory({
      exchangeId: "ex-100",
      idempotencyKey: "idem-kzn-0042",
      role: "owner",
      carId: FICTIONAL_CAR_ID,
      consent: FICTIONAL_CONSENT,
      approval,
      invoice,
      acceptUnapprovedLineIds: ["line-extra-washer"],
      nowIso: "2026-12-27T15:10:00Z",
    });
    assert.equal(first.replayed, false);
    assert.equal(store.countForCar(FICTIONAL_CAR_ID), 1);

    // Exact replay returns same record.
    const replay = store.confirmAndExportHistory({
      exchangeId: "ex-100-retry",
      idempotencyKey: "idem-kzn-0042",
      role: "owner",
      carId: FICTIONAL_CAR_ID,
      consent: FICTIONAL_CONSENT,
      approval,
      invoice,
      acceptUnapprovedLineIds: ["line-extra-washer"],
      nowIso: "2026-12-27T15:11:00Z",
    });
    assert.equal(replay.replayed, true);
    assert.equal(replay.exchangeId, "ex-100");

    // Changed business payload (e.g., line title changed) under same key is rejected.
    const mutatedLines = invoice.lines.map((l) =>
      l.lineId === "line-extra-washer" ? { ...l, title: "Tampered washer title" } : l,
    );
    assert.throws(
      () =>
        store.confirmAndExportHistory({
          exchangeId: "ex-100-mutated",
          idempotencyKey: "idem-kzn-0042",
          role: "owner",
          carId: FICTIONAL_CAR_ID,
          consent: FICTIONAL_CONSENT,
          approval,
          invoice: { ...invoice, lines: mutatedLines },
          acceptUnapprovedLineIds: ["line-extra-washer"],
          nowIso: "2026-12-27T15:12:00Z",
        }),
      (err: unknown) => err instanceof PilotError && err.code === "IDEMPOTENCY_CONFLICT",
    );

    // Confirming the same order under a different idempotency key is rejected.
    assert.throws(
      () =>
        store.confirmAndExportHistory({
          exchangeId: "ex-100-second-key",
          idempotencyKey: "idem-kzn-0042-different",
          role: "owner",
          carId: FICTIONAL_CAR_ID,
          consent: FICTIONAL_CONSENT,
          approval,
          invoice,
          acceptUnapprovedLineIds: ["line-extra-washer"],
          nowIso: "2026-12-27T15:13:00Z",
        }),
      (err: unknown) => err instanceof PilotError && err.code === "ORDER_ALREADY_CONFIRMED",
    );
  });

  it("rejects impossible dates, incomplete legacy approvals and consent for another workshop", (t) => {
    const { consent, invoice, approval } = buildFullFixtureFlow();
    const wrongWorkshop = { ...consent, workshopId: "another-workshop" };
    const invalidDate = "2026-11-31T10:00:00Z";
    const store = new ConfirmedHistoryStore(":memory:");
    t.after(() => store.close());
    const confirm = {
      exchangeId: "ex-consent",
      idempotencyKey: "idem-consent",
      role: "owner" as const,
      carId: invoice.carId,
      consent,
      approval,
      invoice,
      acceptUnapprovedLineIds: ["line-extra-washer"],
      nowIso: "2026-12-27T15:10:00Z",
    };
    assert.throws(
      () => submitWorkshopInvoice({ ...invoice, approval, consent, nowIso: invalidDate }),
      { code: "INVALID_DATE" },
    );
    assert.throws(
      () => submitWorkshopInvoice({ ...invoice, approval, consent: wrongWorkshop, nowIso: invoice.issuedAt }),
      { code: "HANDOFF_MISMATCH" },
    );
    assert.throws(
      () => store.confirmAndExportHistory({ ...confirm, consent: wrongWorkshop }),
      { code: "HANDOFF_MISMATCH" },
    );
    assert.throws(
      () => store.confirmAndExportHistory({ ...confirm, nowIso: "2026-12-27" }),
      { code: "INVALID_DATE" },
    );
    const legacyApproval = { ...approval };
    Reflect.deleteProperty(legacyApproval, "approvedLines");
    assert.throws(
      () => submitWorkshopInvoice({ ...invoice, approval: legacyApproval, consent, nowIso: invoice.issuedAt }),
      { code: "REAPPROVAL_REQUIRED" },
    );
    const payload = buildCheckinServiceLogPayload(store.confirmAndExportHistory(confirm));
    assert.equal(payload.expenseCategory, "service");
    assert.equal(payload.amountKopecks, 1_215_000);
  });
  it("keeps a confirmation reserved when a concurrent rejection overlaps an uncertain attempt", async (t) => {
    const dir = mkdtempSync(join(tmpdir(), "workshop-concurrency-"));
    const ledger = join(dir, "confirmations.sqlite");
    const firstStore = new ConfirmedHistoryStore(ledger);
    const secondStore = new ConfirmedHistoryStore(ledger);
    t.after(() => {
      firstStore.close();
      secondStore.close();
      rmSync(dir, { recursive: true, force: true });
    });
    const { approval, consent, invoice } = buildFullFixtureFlow();
    const confirmation = {
      exchangeId: "ex-concurrent",
      idempotencyKey: "concurrent",
      role: "owner" as const,
      carId: invoice.carId,
      consent,
      approval,
      invoice,
      acceptUnapprovedLineIds: invoice.unapprovedLineIds,
      nowIso: invoice.issuedAt,
    };
    const submission = { baseUrl: "http://127.0.0.1", sessionCookie: "fictional", confirmation };
    let loseResponse = () => {};
    const pending = new Promise<Response>((_resolve, reject) => {
      loseResponse = () => reject(new TypeError("response lost"));
    });
    t.mock.method(globalThis, "fetch", () => pending, { times: 1 });
    const first = firstStore.submitConfirmedHistoryToCheckin(submission);
    const firstFailure = assert.rejects(first, /response lost/);

    const validationError = () => Response.json({
      error: { code: "validation_error", field: "amountKopecks" },
    }, { status: 400 });
    t.mock.method(globalThis, "fetch", async () => validationError(), { times: 2 });
    await assert.rejects(secondStore.submitConfirmedHistoryToCheckin(submission), { status: 400 });
    const changed = {
      ...submission,
      confirmation: { ...confirmation, idempotencyKey: "different-key" },
    };
    await assert.rejects(secondStore.submitConfirmedHistoryToCheckin(changed), { code: "ORDER_ALREADY_CONFIRMED" });

    loseResponse();
    await firstFailure;
    await assert.rejects(secondStore.submitConfirmedHistoryToCheckin(submission), { status: 400 });
    await assert.rejects(secondStore.submitConfirmedHistoryToCheckin(changed), { code: "ORDER_ALREADY_CONFIRMED" });
  });

});
