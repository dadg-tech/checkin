import type { CarPassport, ServiceBookResponse } from "@shared/types";
import { isValidIsoDate } from "./date.ts";

type Work = {
  date: string | null;
  odometerKm: number | null;
  kind: "service" | "repair";
  evidence: ServiceBookResponse["works"][number]["evidence"];
};

function mileage(value: number | null) {
  return value !== null && Number.isSafeInteger(value) && value > 0 && value <= 9_999_999 ? value : null;
}

function date(value: string) {
  return typeof value === "string" && isValidIsoDate(value) ? value : null;
}

function workRow(work: ServiceBookResponse["works"][number]): Work | null {
  if (work.kind !== "service" && work.kind !== "repair") return null;
  return {
    date: date(work.doneDate)?.slice(0, 7) ?? null,
    kind: work.kind,
    odometerKm: mileage(work.odometerKm),
    evidence: work.evidence === "qr" || work.evidence === "receipt" || work.evidence === "attachment"
      ? work.evidence : "none",
  };
}

function annualMileage(report: ServiceBookResponse) {
  const annual = new Map<number, { year: number; min: number; max: number; count: number }>();
  for (const reading of report.readings) {
    const year = Number(date(reading.recordedDate)?.slice(0, 4));
    const km = mileage(reading.odometerKm);
    if (!year || !km) continue;
    const row = annual.get(year) ?? { year, min: km, max: km, count: 0 };
    row.min = Math.min(row.min, km);
    row.max = Math.max(row.max, km);
    row.count++;
    annual.set(year, row);
  }
  return Array.from(annual.values()).sort((a, b) => b.year - a.year);
}

// Never copy a car, work or reading into the buyer document, even with fields removed.
// New API properties stay private until added here explicitly.
export function resalePrint(report: ServiceBookResponse) {
  const works: Work[] = [];
  for (const work of report.works) {
    const row = workRow(work);
    if (row) works.push(row);
  }

  return {
    mode: "resale" as const,
    odometerKm: mileage(report.car.odometerKm),
    annual: annualMileage(report),
    works,
  };
}

export function ownerPrint(report: ServiceBookResponse, passport: CarPassport) {
  const works = report.works.flatMap(work => {
    const row = workRow(work);
    return row ? [{ ...row, date: date(work.doneDate), title: work.title, amountKopecks: work.amountKopecks }] : [];
  });
  return {
    odometerKm: mileage(report.car.odometerKm),
    annual: annualMileage(report),
    mode: "owner" as const,
    works,
    name: report.car.name,
    spec: report.car.spec,
    vin: passport.vin || report.car.vin,
    plate: passport.plate || report.car.plate,
    engine: passport.engine,
    color: passport.color,
    trim: passport.trim,
    purchaseDate: date(passport.ownership.purchaseDate),
    purchasePrice: passport.ownership.purchasePriceKopecks,
    initialKm: mileage(passport.ownership.initialOdometerKm),
  };
}

export type PassportPrint = ReturnType<typeof resalePrint> | ReturnType<typeof ownerPrint>;

export function workByYear(works: readonly Work[]) {
  const years = new Map<string, { year: string; service: number; repair: number; withEvidence: number }>();
  for (const work of works) {
    const year = work.date?.slice(0, 4) ?? "—";
    const row = years.get(year) ?? { year, service: 0, repair: 0, withEvidence: 0 };
    row[work.kind]++;
    if (work.evidence !== "none") row.withEvidence++;
    years.set(year, row);
  }
  return [...years.values()].sort((a, b) => b.year.localeCompare(a.year));
}
