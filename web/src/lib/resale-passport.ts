import { t } from "./i18n.ts";
import type { CarPassport, ServiceBookResponse } from "@shared/types";
import { normalizeVin } from "./vin.ts";

export type RedactionGuaranteeId =
  | "prices"
  | "privateNotes"
  | "sourceFiles"
  | "plate"
  | "fullVin";

export interface RedactionGuarantee {
  id: RedactionGuaranteeId;
  title: string;
  description: string;
  always: boolean;
}

/** Guarantees enforced by the server before the public /v/#token dossier HTML is rendered. */
export const REDACTION_GUARANTEES: readonly RedactionGuarantee[] = [
  {
    id: "prices",
    title: t("resale-passport.prices"),
    description: t("resale-passport.hiddenByDefaultAndControlledByTheShare"),
    always: false,
  },
  {
    id: "privateNotes",
    title: t("resale-passport.privateNotesAndComments"),
    description: t("resale-passport.alwaysHiddenByTheServer"),
    always: true,
  },
  {
    id: "sourceFiles",
    title: t("resale-passport.originalFilesAndReceipts"),
    description: t("resale-passport.onlyTheCountAndEvidenceTypeAreShown"),
    always: true,
  },
  {
    id: "plate",
    title: t("resale-passport.licensePlate"),
    description: t("resale-passport.alwaysHiddenByTheServer2"),
    always: true,
  },
  {
    id: "fullVin",
    title: t("resale-passport.fullVIN"),
    description: t("resale-passport.maskedByTheServer"),
    always: true,
  },
];

export interface ResalePassportReadiness {
  hasVin: boolean;
  hasOwnershipDetails: boolean;
  totalWorks: number;
  verifiedWorks: number;
  odometerReadings: number;
  score: number;
  label: string;
}

export interface ResalePassportReadModel {
  readiness: ResalePassportReadiness;
  maskedVin: string | null;
  redactionGuarantees: RedactionGuarantee[];
}

export interface ResalePassportSources {
  report?: ServiceBookResponse | null;
  passport?: CarPassport | null;
}

const MAX_SCORE = 100;
const VIN_MASK = "••••••••••";

function readinessLabel(score: number): string {
  if (score >= 85) return t("resale-passport.readyToSell");
  if (score >= 60) return t("resale-passport.almostReady");
  if (score > 0) return t("resale-passport.inProgress");
  return t("resale-passport.emptyPassport");
}

function hasOwnershipDetails(passport?: CarPassport | null): boolean {
  const ownership = passport?.ownership;
  if (!ownership) return false;
  return Boolean(
    ownership.purchaseDate?.trim()
    || ownership.receivedDate?.trim()
    || ownership.purchasePriceKopecks !== null && ownership.purchasePriceKopecks !== undefined
    || ownership.initialOdometerKm !== null && ownership.initialOdometerKm !== undefined,
  );
}

function hasWorkEvidence(work: ServiceBookResponse["works"][number]): boolean {
  const kind = work.evidence ?? (work.attachments?.length ? "attachment" : "none");
  return kind !== "none";
}

export function buildResalePassportReadModel(
  { report, passport }: ResalePassportSources = {},
): ResalePassportReadModel {
  const vin = normalizeVin(passport?.vin || report?.car.vin || "");
  const works = report?.works ?? [];
  const totalWorks = works.length;
  const verifiedWorks = works.filter(hasWorkEvidence).length;
  const odometerReadings = report?.readings.length ?? 0;
  const hasOwnership = hasOwnershipDetails(passport);

  const score = Math.min(
    MAX_SCORE,
    (vin ? 25 : 0)
      + (hasOwnership ? 20 : 0)
      + (totalWorks > 0 ? 15 : 0)
      + (verifiedWorks > 0 ? 20 : 0)
      + (odometerReadings > 0 ? 20 : 0),
  );

  return {
    readiness: {
      hasVin: vin !== null,
      hasOwnershipDetails: hasOwnership,
      totalWorks,
      verifiedWorks,
      odometerReadings,
      score,
      label: readinessLabel(score),
    },
    maskedVin: vin ? `${vin.slice(0, 3)}${VIN_MASK}${vin.slice(13)}` : null,
    redactionGuarantees: REDACTION_GUARANTEES.map((item) => ({ ...item })),
  };
}
