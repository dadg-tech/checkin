import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import type { CreateServiceLogRequest } from "../../shared/types.ts";

export type ActorRole = "owner" | "editor" | "viewer";

export type ConsentField =
  | "symptoms"
  | "selected_tasks"
  | "vehicle_model_hint"
  | "vin"
  | "plate";

export interface HandoffConsent {
  consentId: string;
  carId: number;
  workshopId: string;
  scope: readonly ConsentField[];
  grantedAt: string;
  expiresAt: string;
  revoked: boolean;
}

export interface VehicleBriefInput {
  carId: number;
  modelHint: string;
  vin?: string;
  plate?: string;
  symptoms: readonly string[];
  selectedTasks: readonly string[];
  privateNotes?: string;
  historicalPriceKopecks?: number;
}

export interface WorkshopRequest {
  requestId: string;
  carId: number;
  workshopId: string;
  consentId: string;
  createdAt: string;
  modelHint?: string;
  vin?: string;
  plate?: string;
  symptoms: readonly string[];
  selectedTasks: readonly string[];
}

export interface EstimateLine {
  lineId: string;
  kind: "labor" | "parts";
  title: string;
  amountKopecks: number;
}

export interface WorkshopEstimate {
  estimateId: string;
  requestId: string;
  consentId: string;
  carId: number;
  workshopId: string;
  revision: number;
  lines: readonly EstimateLine[];
  totalKopecks: number;
  submittedAt: string;
}

export type LineDecision = "approved" | "deferred" | "rejected";

export interface OwnerApproval {
  approvalId: string;
  estimateId: string;
  consentId: string;
  carId: number;
  workshopId: string;
  revision: number;
  decisions: Readonly<Record<string, LineDecision>>;
  approvedLineIds: readonly string[];
  approvedLines: readonly EstimateLine[];
  deferredLineIds: readonly string[];
  approvedTotalKopecks: number;
  decidedAt: string;
}

export interface WorkshopInvoice {
  invoiceId: string;
  invoiceRef: string;
  estimateId: string;
  consentId: string;
  carId: number;
  workshopId: string;
  revision: number;
  lines: readonly EstimateLine[];
  finalTotalKopecks: number;
  varianceKopecks: number;
  unapprovedLineIds: readonly string[];
  issuedAt: string;
}

export interface ConfirmedHistoryExchange {
  exchangeId: string;
  idempotencyKey: string;
  carId: number;
  workshopId: string;
  consentId: string;
  estimateId: string;
  revision: number;
  externalOrderRef: string;
  completedTasks: readonly string[];
  deferredLineIds: readonly string[];
  acceptedUnapprovedLineIds: readonly string[];
  finalTotalKopecks: number;
  confirmedAt: string;
  replayed: boolean;
}

export type PilotErrorCode =
  | "FORBIDDEN_ROLE"
  | "CONSENT_INACTIVE"
  | "INVALID_DATE"
  | "VEHICLE_MISMATCH"
  | "HANDOFF_MISMATCH"
  | "INVALID_MONEY"
  | "DUPLICATE_LINE_ID"
  | "EMPTY_LINES"
  | "INVALID_IDEMPOTENCY_KEY"
  | "IDEMPOTENCY_CONFLICT"
  | "ORDER_ALREADY_CONFIRMED"
  | "REAPPROVAL_REQUIRED"
  | "UNAPPROVED_ITEMS_PRESENT"
  | "INCOMPLETE_DECISIONS";

export class PilotError extends Error {
  readonly code: PilotErrorCode;

  constructor(code: PilotErrorCode, message: string) {
    super(message);
    this.name = "PilotError";
    this.code = code;
  }
}

function assertOwner(role: ActorRole): void {
  if (role !== "owner") {
    throw new PilotError("FORBIDDEN_ROLE", `Action requires owner role, got ${role}`);
  }
}

function parseIsoDate(iso: string, label: string): number {
  const ms = Date.parse(iso);
  const utcTimestamp = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/;
  if (!utcTimestamp.test(iso) || !Number.isFinite(ms) ||
      new Date(ms).toISOString().replace(".000Z", "Z") !== iso.replace(".000Z", "Z")) {
    throw new PilotError("INVALID_DATE", `Invalid ISO date for ${label}: ${iso}`);
  }
  return ms;
}

function assertConsentActive(consent: HandoffConsent, nowIso: string): void {
  const grantedMs = parseIsoDate(consent.grantedAt, "consent.grantedAt");
  const expiresMs = parseIsoDate(consent.expiresAt, "consent.expiresAt");
  const nowMs = parseIsoDate(nowIso, "nowIso");

  if (expiresMs <= grantedMs) {
    throw new PilotError("INVALID_DATE", "consent.expiresAt must be after consent.grantedAt");
  }
  if (consent.revoked) {
    throw new PilotError("CONSENT_INACTIVE", "Workshop consent has been revoked");
  }
  if (nowMs < grantedMs) {
    throw new PilotError("CONSENT_INACTIVE", "Workshop consent is not yet active");
  }
  if (nowMs >= expiresMs) {
    throw new PilotError("CONSENT_INACTIVE", "Workshop consent has expired");
  }
}

function assertSafeKopecks(value: number, label: string): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new PilotError(
      "INVALID_MONEY",
      `${label} must be a non-negative safe integer in kopecks`,
    );
  }
}

function safeAddKopecks(a: number, b: number, label: string): number {
  const sum = a + b;
  if (!Number.isSafeInteger(sum)) {
    throw new PilotError("INVALID_MONEY", `${label} sum exceeds safe integer range`);
  }
  return sum;
}

function assertCarMatch(expectedCarId: number, actualCarId: number): void {
  if (!Number.isSafeInteger(actualCarId) || actualCarId <= 0 || expectedCarId !== actualCarId) {
    throw new PilotError(
      "VEHICLE_MISMATCH",
      `Vehicle isolation violation: expected ${expectedCarId}, got ${actualCarId}`,
    );
  }
}

function assertHandoffMatch(expected: string | number, actual: string | number, label: string): void {
  if (expected !== actual) {
    throw new PilotError("HANDOFF_MISMATCH", `${label} mismatch: expected ${expected}, got ${actual}`);
  }
}

function assertUniqueLines(lines: readonly EstimateLine[], label: string): number {
  if (lines.length === 0) {
    throw new PilotError("EMPTY_LINES", `${label} must contain at least one line`);
  }
  const seen = new Set<string>();
  let totalKopecks = 0;
  for (const line of lines) {
    if (line.lineId.trim() === "") {
      throw new PilotError("DUPLICATE_LINE_ID", `${label} contains an empty lineId`);
    }
    if (seen.has(line.lineId)) {
      throw new PilotError("DUPLICATE_LINE_ID", `${label} contains duplicate lineId: ${line.lineId}`);
    }
    seen.add(line.lineId);
    assertSafeKopecks(line.amountKopecks, `${label} line ${line.lineId}`);
    totalKopecks = safeAddKopecks(totalKopecks, line.amountKopecks, label);
  }
  return totalKopecks;
}

function assertIdempotencyKey(key: string): void {
  if (key === "" || [...key].length > 128) {
    throw new PilotError(
      "INVALID_IDEMPOTENCY_KEY",
      "Idempotency-Key must be nonblank and at most 128 characters",
    );
  }
}

export function createWorkshopRequest(params: {
  requestId: string;
  role: ActorRole;
  consent: HandoffConsent;
  brief: VehicleBriefInput;
  nowIso: string;
}): WorkshopRequest {
  assertOwner(params.role);
  assertConsentActive(params.consent, params.nowIso);
  assertCarMatch(params.consent.carId, params.brief.carId);

  const scopeSet = new Set<ConsentField>(params.consent.scope);

  // Private notes and historical prices are never exported to workshops.
  return {
    requestId: params.requestId,
    carId: params.brief.carId,
    workshopId: params.consent.workshopId,
    consentId: params.consent.consentId,
    createdAt: params.nowIso,
    ...(scopeSet.has("vehicle_model_hint") ? { modelHint: params.brief.modelHint } : {}),
    ...(scopeSet.has("vin") && params.brief.vin ? { vin: params.brief.vin } : {}),
    ...(scopeSet.has("plate") && params.brief.plate ? { plate: params.brief.plate } : {}),
    symptoms: scopeSet.has("symptoms") ? [...params.brief.symptoms] : [],
    selectedTasks: scopeSet.has("selected_tasks") ? [...params.brief.selectedTasks] : [],
  };
}

export function submitWorkshopEstimate(params: {
  estimateId: string;
  request: WorkshopRequest;
  consent: HandoffConsent;
  workshopId: string;
  revision: number;
  lines: readonly EstimateLine[];
  nowIso: string;
}): WorkshopEstimate {
  assertConsentActive(params.consent, params.nowIso);
  assertCarMatch(params.request.carId, params.consent.carId);
  assertHandoffMatch(params.request.consentId, params.consent.consentId, "consentId");
  assertHandoffMatch(params.request.workshopId, params.consent.workshopId, "consent.workshopId");
  assertHandoffMatch(params.request.workshopId, params.workshopId, "workshopId");
  if (!Number.isSafeInteger(params.revision) || params.revision < 1) {
    throw new PilotError("HANDOFF_MISMATCH", `revision must be a positive integer, got ${params.revision}`);
  }

  const totalKopecks = assertUniqueLines(params.lines, "estimate");

  return {
    estimateId: params.estimateId,
    requestId: params.request.requestId,
    consentId: params.request.consentId,
    carId: params.request.carId,
    workshopId: params.request.workshopId,
    revision: params.revision,
    lines: params.lines.map((line) => ({ ...line })),
    totalKopecks,
    submittedAt: params.nowIso,
  };
}

export function recordOwnerApproval(params: {
  approvalId: string;
  role: ActorRole;
  consent: HandoffConsent;
  estimate: WorkshopEstimate;
  expectedRevision: number;
  decisions: Readonly<Record<string, LineDecision>>;
  nowIso: string;
}): OwnerApproval {
  assertOwner(params.role);
  assertConsentActive(params.consent, params.nowIso);
  assertCarMatch(params.consent.carId, params.estimate.carId);
  assertHandoffMatch(params.consent.consentId, params.estimate.consentId, "consentId");
  assertHandoffMatch(params.consent.workshopId, params.estimate.workshopId, "workshopId");
  assertHandoffMatch(params.expectedRevision, params.estimate.revision, "revision");

  const approvedLines: EstimateLine[] = [];
  const deferredLineIds: string[] = [];
  let approvedTotalKopecks = 0;

  for (const line of params.estimate.lines) {
    const decision = params.decisions[line.lineId];
    if (!decision) {
      throw new PilotError(
        "INCOMPLETE_DECISIONS",
        `Missing explicit owner decision for line ${line.lineId}`,
      );
    }
    if (decision === "approved") {
      approvedLines.push({ ...line });
      approvedTotalKopecks = safeAddKopecks(
        approvedTotalKopecks,
        line.amountKopecks,
        "approvedTotal",
      );
    } else if (decision === "deferred") {
      deferredLineIds.push(line.lineId);
    }
  }

  return {
    approvalId: params.approvalId,
    estimateId: params.estimate.estimateId,
    consentId: params.estimate.consentId,
    carId: params.estimate.carId,
    workshopId: params.estimate.workshopId,
    revision: params.estimate.revision,
    decisions: { ...params.decisions },
    approvedLineIds: approvedLines.map((line) => line.lineId),
    approvedLines,
    deferredLineIds,
    approvedTotalKopecks,
    decidedAt: params.nowIso,
  };
}

export function submitWorkshopInvoice(params: {
  invoiceId: string;
  invoiceRef: string;
  consent: HandoffConsent;
  approval: OwnerApproval;
  carId: number;
  workshopId: string;
  estimateId: string;
  revision: number;
  lines: readonly EstimateLine[];
  nowIso: string;
}): WorkshopInvoice {
  assertConsentActive(params.consent, params.nowIso);
  assertCarMatch(params.approval.carId, params.carId);
  assertCarMatch(params.consent.carId, params.carId);
  assertHandoffMatch(params.approval.consentId, params.consent.consentId, "consentId");
  assertHandoffMatch(params.consent.workshopId, params.workshopId, "consent.workshopId");
  assertHandoffMatch(params.approval.workshopId, params.workshopId, "workshopId");
  assertHandoffMatch(params.approval.estimateId, params.estimateId, "estimateId");
  assertHandoffMatch(params.approval.revision, params.revision, "revision");

  const invoiceRef = params.invoiceRef.trim();
  if (invoiceRef === "") {
    throw new PilotError("HANDOFF_MISMATCH", "Invoice reference is required");
  }
  const finalTotalKopecks = assertUniqueLines(params.lines, "invoice");
  return {
    invoiceId: params.invoiceId,
    invoiceRef,
    estimateId: params.estimateId,
    consentId: params.approval.consentId,
    carId: params.carId,
    workshopId: params.workshopId,
    revision: params.revision,
    lines: params.lines.map((line) => ({ ...line })),
    finalTotalKopecks,
    varianceKopecks: finalTotalKopecks - params.approval.approvedTotalKopecks,
    unapprovedLineIds: linesRequiringAcceptance(params.approval, params.lines),
    issuedAt: params.nowIso,
  };
}

function linesRequiringAcceptance(approval: OwnerApproval, lines: readonly EstimateLine[]): string[] {
  if (!Array.isArray(approval.approvedLines)) {
    throw new PilotError("REAPPROVAL_REQUIRED", "Approval has no line details. Record explicit approval from the estimate again.");
  }
  const approvedLines = new Map(approval.approvedLines.map((line) => [line.lineId, line]));
  if (approvedLines.size !== approval.approvedLineIds.length ||
      approval.approvedLineIds.some((id) => !approvedLines.has(id))) {
    throw new PilotError("REAPPROVAL_REQUIRED", "Approval line details do not match. Record explicit approval from the estimate again.");
  }
  return lines.filter((line) => {
    const approved = approvedLines.get(line.lineId);
    return !approved || line.kind !== approved.kind || line.title !== approved.title ||
      line.amountKopecks !== approved.amountKopecks;
  }).map((line) => line.lineId);
}

function fingerprintLine({ lineId, kind, title, amountKopecks }: EstimateLine): EstimateLine {
  return { lineId, kind, title, amountKopecks };
}

type Confirmation = {
  exchangeId: string;
  idempotencyKey: string;
  role: ActorRole;
  carId: number;
  consent: HandoffConsent;
  approval: OwnerApproval;
  invoice: WorkshopInvoice;
  acceptUnapprovedLineIds?: readonly string[];
  nowIso: string;
};

export class ConfirmedHistoryStore {
  private readonly db: DatabaseSync;

  constructor(path: string) {
    this.db = new DatabaseSync(path);
    this.db.exec(`
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS confirmations (
        car_id INTEGER NOT NULL,
        request_key TEXT NOT NULL,
        order_key TEXT NOT NULL UNIQUE,
        fingerprint TEXT NOT NULL,
        record TEXT NOT NULL,
        active_attempts INTEGER NOT NULL DEFAULT 0,
        retain INTEGER NOT NULL DEFAULT 1,
        PRIMARY KEY (car_id, request_key)
      ) STRICT;
    `);
    this.transaction(() => {
      const columns = this.db.prepare("PRAGMA table_info(confirmations)").all();
      if (!columns.some((column) => column.name === "active_attempts")) {
        // Existing confirmations may already have reached Check-in.
        this.db.exec(`
          ALTER TABLE confirmations ADD COLUMN active_attempts INTEGER NOT NULL DEFAULT 0;
          ALTER TABLE confirmations ADD COLUMN retain INTEGER NOT NULL DEFAULT 1;
        `);
      }
    });
  }

  private transaction<T>(run: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = run();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  close(): void {
    this.db.close();
  }

  confirmAndExportHistory(params: Confirmation): ConfirmedHistoryExchange {
    return this.transaction(() => this.confirm(params));
  }

  private confirm(params: Confirmation): ConfirmedHistoryExchange {
    assertOwner(params.role);
    const requestKey = params.idempotencyKey.trim();
    assertIdempotencyKey(requestKey);
    assertConsentActive(params.consent, params.nowIso);
    assertCarMatch(params.carId, params.consent.carId);
    assertCarMatch(params.carId, params.approval.carId);
    assertCarMatch(params.carId, params.invoice.carId);
    assertHandoffMatch(params.consent.consentId, params.approval.consentId, "consentId");
    assertHandoffMatch(params.approval.consentId, params.invoice.consentId, "invoice.consentId");
    assertHandoffMatch(params.consent.workshopId, params.invoice.workshopId, "consent.workshopId");
    assertHandoffMatch(params.approval.workshopId, params.invoice.workshopId, "workshopId");
    assertHandoffMatch(params.approval.estimateId, params.invoice.estimateId, "estimateId");
    assertHandoffMatch(params.approval.revision, params.invoice.revision, "revision");

    const invoiceTotal = assertUniqueLines(params.invoice.lines, "invoice");
    if (invoiceTotal !== params.invoice.finalTotalKopecks) {
      throw new PilotError("INVALID_MONEY", "Invoice total does not match its lines");
    }
    const unapprovedLineIds = linesRequiringAcceptance(params.approval, params.invoice.lines);
    const acceptedSet = new Set(params.acceptUnapprovedLineIds ?? []);
    const missingUnapproved = unapprovedLineIds.filter((id) => !acceptedSet.has(id));
    if (missingUnapproved.length > 0) {
      throw new PilotError(
        "UNAPPROVED_ITEMS_PRESENT",
        `Invoice contains unapproved line(s) not explicitly accepted: ${missingUnapproved.join(", ")}`,
      );
    }

    const acceptedUnapprovedLineIds = unapprovedLineIds;
    const orderKey = workshopOrderKey(params.carId, params.invoice.workshopId, params.invoice.invoiceRef);
    const invoiceAndApproval = {
      carId: params.carId,
      workshopId: params.invoice.workshopId,
      consentId: params.invoice.consentId,
      estimateId: params.invoice.estimateId,
      revision: params.invoice.revision,
      invoiceId: params.invoice.invoiceId,
      invoiceRef: params.invoice.invoiceRef,
      issuedAt: params.invoice.issuedAt,
      finalTotalKopecks: params.invoice.finalTotalKopecks,
      lines: params.invoice.lines.map(fingerprintLine),
      approvalId: params.approval.approvalId,
      decidedAt: params.approval.decidedAt,
      approvedTotalKopecks: params.approval.approvedTotalKopecks,
      decisions: Object.entries(params.approval.decisions).sort(([left], [right]) => left.localeCompare(right)),
      approvedLineIds: params.approval.approvedLineIds,
      deferredLineIds: params.approval.deferredLineIds,
      acceptedUnapprovedLineIds,
    };
    const approvedLines = params.approval.approvedLines.map(fingerprintLine);
    const fingerprint = JSON.stringify({ ...invoiceAndApproval, approvedLines });

    const record: ConfirmedHistoryExchange = {
      exchangeId: params.exchangeId,
      idempotencyKey: requestKey,
      carId: params.carId,
      workshopId: params.invoice.workshopId,
      consentId: params.invoice.consentId,
      estimateId: params.invoice.estimateId,
      revision: params.invoice.revision,
      externalOrderRef: params.invoice.invoiceRef,
      completedTasks: params.invoice.lines.map((l) => l.title),
      deferredLineIds: [...params.approval.deferredLineIds],
      acceptedUnapprovedLineIds,
      finalTotalKopecks: params.invoice.finalTotalKopecks,
      confirmedAt: params.nowIso,
      replayed: false,
    };

    // Reserve both identities atomically before sending anything to Check-in.
    const write = this.db.prepare(`
      INSERT INTO confirmations (car_id, request_key, order_key, fingerprint, record, retain)
      VALUES (?, ?, ?, ?, ?, 0) ON CONFLICT DO NOTHING
    `).run(params.carId, requestKey, orderKey, fingerprint, JSON.stringify(record));
    if (write.changes === 1) return record;

    const existing = this.db.prepare(
      "SELECT fingerprint, record FROM confirmations WHERE car_id = ? AND request_key = ?",
    ).get(params.carId, requestKey);
    if (!existing) {
      throw new PilotError("ORDER_ALREADY_CONFIRMED", "Order already confirmed under a different key");
    }
    if (existing.fingerprint !== fingerprint) {
      const { approvedLines: savedLines, ...savedInvoiceAndApproval } = JSON.parse(String(existing.fingerprint)) as
        typeof invoiceAndApproval & { approvedLines?: readonly EstimateLine[] };
      // The earliest ledger format has no approval line snapshot.
      const sameApprovalLines = savedLines === undefined ||
        JSON.stringify(savedLines.map(fingerprintLine)) === JSON.stringify(approvedLines);
      if (!sameApprovalLines || JSON.stringify(savedInvoiceAndApproval) !== JSON.stringify(invoiceAndApproval)) {
        throw new PilotError("IDEMPOTENCY_CONFLICT", "Confirmation key already used with different business payload");
      }
      this.db.prepare(
        "UPDATE confirmations SET fingerprint = ? WHERE car_id = ? AND request_key = ?",
      ).run(fingerprint, params.carId, requestKey);
    }
    const original = JSON.parse(String(existing.record)) as ConfirmedHistoryExchange;
    return { ...original, replayed: true };
  }

  countForCar(carId: number): number {
    return Number(this.db.prepare(
      "SELECT count(*) AS count FROM confirmations WHERE car_id = ?",
    ).get(carId)?.count);
  }

  async submitConfirmedHistoryToCheckin(params: {
    baseUrl: string;
    sessionCookie: string;
    confirmation: Confirmation;
  }): Promise<CheckinSubmitResult> {
    const exchange = this.transaction(() => {
      const confirmed = this.confirm(params.confirmation);
      this.db.prepare(`
        UPDATE confirmations SET active_attempts = active_attempts + 1
        WHERE car_id = ? AND request_key = ?
      `).run(confirmed.carId, confirmed.idempotencyKey);
      return confirmed;
    });
    let rejectedBeforeWrite = false;
    try {
      const orderKey = workshopOrderKey(exchange.carId, exchange.workshopId, exchange.externalOrderRef);
      const idempotencyKey = `workshop-${createHash("sha256").update(orderKey).digest("hex")}`;
      const baseUrl = params.baseUrl.replace(/\/$/, "");
      const response = await fetch(`${baseUrl}/api/v1/cars/${exchange.carId}/service-logs`, {
        method: "POST",
        redirect: "error",
        headers: {
          "Content-Type": "application/json",
          "Cookie": params.sessionCookie,
          "Idempotency-Key": idempotencyKey,
        },
        body: JSON.stringify(buildCheckinServiceLogPayload(exchange)),
      });
      if (response.status !== 201 && response.status !== 200) {
        rejectedBeforeWrite = await definitivelyRejected(response);
        throw new CheckinHttpError(response.status);
      }
      return {
        status: response.status,
        created: response.status === 201,
        replayed: response.status === 200,
        body: await response.json() as unknown,
      };
    } finally {
      // Keep the reservation after any success, uncertain response, or unfinished attempt.
      this.transaction(() => {
        this.db.prepare(`
          UPDATE confirmations SET active_attempts = active_attempts - 1, retain = max(retain, ?)
          WHERE car_id = ? AND request_key = ?
        `).run(rejectedBeforeWrite ? 0 : 1, exchange.carId, exchange.idempotencyKey);
        this.db.prepare(`
          DELETE FROM confirmations
          WHERE car_id = ? AND request_key = ? AND active_attempts = 0 AND retain = 0
        `).run(exchange.carId, exchange.idempotencyKey);
      });
    }
  }
}

async function definitivelyRejected(response: Response): Promise<boolean> {
  const body = await response.json().catch(() => null) as {
    error?: { code?: string; field?: string };
  } | null;
  const error = body?.error;
  return (response.status === 400 && error?.code === "validation_error" &&
      !!error.field && error.field !== "Idempotency-Key") ||
    (response.status === 401 && error?.code === "unauthorized") ||
    (response.status === 403 && error?.code === "forbidden") ||
    (response.status === 404 && error?.code === "not_found");
}

function workshopOrderKey(carId: number, workshopId: string, invoiceRef: string): string {
  return JSON.stringify([carId, workshopId, invoiceRef]);
}

export function buildCheckinServiceLogPayload(
  exchange: ConfirmedHistoryExchange,
): CreateServiceLogRequest {
  const doneDate = exchange.confirmedAt.slice(0, 10);
  return {
    kind: "repair",
    title: exchange.completedTasks.join("; ").slice(0, 120),
    doneDate,
    amountKopecks: exchange.finalTotalKopecks,
    expenseCategory: "service",
    comment: `Workshop ref: ${exchange.externalOrderRef}`,
  };
}

export interface CheckinSubmitResult {
  status: number;
  created: boolean;
  replayed: boolean;
  body: unknown;
}

export class CheckinHttpError extends Error {
  readonly status: number;

  constructor(status: number) {
    super(`Check-in rejected service history import with HTTP ${status}`);
    this.name = "CheckinHttpError";
    this.status = status;
  }
}
