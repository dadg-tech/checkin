import {
  createWorkshopRequest,
  recordOwnerApproval,
  submitWorkshopEstimate,
  submitWorkshopInvoice,
  type EstimateLine,
  type HandoffConsent,
  type VehicleBriefInput,
} from "./workshop-handoff.ts";

/**
 * Purely fictional local fixtures for the 4.3 Kazan workshop handoff pilot.
 * No real user data, no live workshop credentials, and no external network calls.
 */

export const FICTIONAL_WORKSHOP_ID = "kazan-pilot-bmw-sto-01";
export const FICTIONAL_CAR_ID = 1;
export const FICTIONAL_OTHER_CAR_ID = 2;

export const FICTIONAL_CONSENT: HandoffConsent = {
  consentId: "consent-kzn-001",
  carId: FICTIONAL_CAR_ID,
  workshopId: FICTIONAL_WORKSHOP_ID,
  scope: ["symptoms", "selected_tasks", "vehicle_model_hint"],
  grantedAt: "2026-12-27T10:00:00Z",
  expiresAt: "2027-01-03T10:00:00Z",
  revoked: false,
};

export const FICTIONAL_VEHICLE_BRIEF: VehicleBriefInput = {
  carId: FICTIONAL_CAR_ID,
  modelHint: "BMW 320d G20 (B47)",
  vin: "WBA5V51000TEST001",
  plate: "A001AA116",
  symptoms: ["Front brake squeak on cold start"],
  selectedTasks: ["Engine oil & filter change", "Front brake pads inspection"],
  privateNotes: "Bought from previous owner in Kazan; do not share price",
  historicalPriceKopecks: 1_850_000,
};

export const FICTIONAL_ESTIMATE_LINES: readonly EstimateLine[] = [
  {
    lineId: "line-oil-labor",
    kind: "labor",
    title: "Engine oil & filter service",
    amountKopecks: 250_000, // 2,500.00 RUB
  },
  {
    lineId: "line-oil-parts",
    kind: "parts",
    title: "5W-30 LL-04 oil 5.5L + OEM filter",
    amountKopecks: 950_000, // 9,500.00 RUB
  },
  {
    lineId: "line-brake-pads",
    kind: "parts",
    title: "Front brake pads replacement",
    amountKopecks: 1_400_000, // 14,000.00 RUB
  },
];

export function buildFullFixtureFlow(carId = FICTIONAL_CAR_ID) {
  const consent = { ...FICTIONAL_CONSENT, carId };
  const req = createWorkshopRequest({
    requestId: "req-100",
    role: "owner",
    consent,
    brief: { ...FICTIONAL_VEHICLE_BRIEF, carId },
    nowIso: "2026-12-27T11:00:00Z",
  });
  const estimate = submitWorkshopEstimate({
    estimateId: "est-100",
    request: req,
    consent,
    workshopId: FICTIONAL_WORKSHOP_ID,
    revision: 1,
    lines: FICTIONAL_ESTIMATE_LINES,
    nowIso: "2026-12-27T12:00:00Z",
  });
  const approval = recordOwnerApproval({
    approvalId: "app-100",
    role: "owner",
    consent,
    estimate,
    expectedRevision: 1,
    decisions: {
      "line-oil-labor": "approved",
      "line-oil-parts": "approved",
      "line-brake-pads": "deferred",
    },
    nowIso: "2026-12-27T12:15:00Z",
  });
  const invoice = submitWorkshopInvoice({
    invoiceId: "inv-100",
    invoiceRef: "KZN-STO-2026-0042",
    consent,
    approval,
    carId,
    workshopId: FICTIONAL_WORKSHOP_ID,
    estimateId: estimate.estimateId,
    revision: 1,
    lines: [
      FICTIONAL_ESTIMATE_LINES[0]!,
      FICTIONAL_ESTIMATE_LINES[1]!,
      {
        lineId: "line-extra-washer",
        kind: "parts",
        title: "Drain plug crush washer",
        amountKopecks: 15_000,
      },
    ],
    nowIso: "2026-12-27T15:00:00Z",
  });
  return { consent, req, estimate, approval, invoice };
}
