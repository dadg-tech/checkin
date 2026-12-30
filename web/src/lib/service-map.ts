import { t } from "./i18n.ts";
import type {
  CarIssue, CarResponse, Expense, MaintenanceItem, ServiceMapLog, ServiceMapResponse, ServiceZone, SubsystemStatus, Symptom,
  Warranty, ZoneAssignment,
} from "@shared/types";
import { bmwTypeCode } from "./vin.ts";

export const zoneNames: Record<ServiceZone, string> = {
  engine: t("service-map.engine"),
  transmission: t("service-map.transmission"),
  front: t("service-map.frontSuspension"),
  rear: t("service-map.rearSuspension"),
  brakes: t("service-map.brakes"),
  wheels: t("service-map.wheels"),
  body: t("service-map.body"),
  electrical: t("service-map.electrical"),
};

export const zoneIds = Object.keys(zoneNames) as ServiceZone[];
export const zoneStatus = { issue: t("Events.openIssue"), soon: t("service-map.serviceDueSoon"), urgent: t("service-map.needsAttention") };

const plural = new Intl.PluralRules("ru");

export function recordCount(count: number) {
  if (!count) return t("service-map.noRecords");
  const form = plural.select(count);
  return t(`${count} ${form === "one" ? "запись" : form === "few" ? "записи" : "записей"}`, `${count} ${count === 1 ? "entry" : "entries"}`);
}

export type ZoneViewProps = {
  selected: ServiceZone;
  onSelect: (zone: ServiceZone) => void;
  stats: Record<ServiceZone, { count: number; status: "none" | keyof typeof zoneStatus }>;
};

export type ZoneSummaryStatus = ZoneViewProps["stats"][ServiceZone]["status"] | SubsystemStatus;

export interface ZoneSummary {
  status: Exclude<ZoneSummaryStatus, "none">;
  lastWork: (ZoneEntry & Work) | null;
  nextAction: (ZoneEntry & FollowUp) | null;
  spendKopecks: number | null;
  recordCount: number;
}

export type ZoneSheetState =
  | { kind: "assign"; assignment: ZoneAssignment; title: string }
  | { kind: "repair"; zone: ServiceZone; odometerKm: number; idempotencyKey: string };

export function isBmw(car: Pick<CarResponse, "name" | "spec">, vin = "") {
  return /(?:^|[^\p{L}\p{N}])(?:bmw|бмв)(?=$|[^\p{L}]|[ixmz]\d)/iu.test(car.name + " " + car.spec) ||
    bmwTypeCode(vin) !== null;
}

export type Work = {
  date: string;
  odometerKm: number | null;
  amountKopecks: number | null;
  warranties: Warranty[];
} & ({ target: "log"; log: ServiceMapLog } | { target: "expense"; expense: Expense });

export type FollowUp =
  | { target: "maintenance"; item: MaintenanceItem }
  | { target: "issue"; issue: CarIssue }
  | { target: "symptom"; symptom: Symptom };

export type ZoneEntry = ZoneAssignment & { title: string } & (Work | FollowUp);

function isWork(row: ZoneEntry): row is ZoneEntry & Work {
  return row.target === "log" || row.target === "expense";
}

export function buildServiceMap(
  map: ServiceMapResponse, items: MaintenanceItem[], issues: CarIssue[], symptoms: Symptom[], warranties: Warranty[],
) {
  const assignments = new Map(map.assignments.map(({ target, id, zones }) => [target + id, zones]));
  const coverage = new Map<string, Warranty[]>();
  for (const warranty of warranties) {
    const key = "expenseId" in warranty ? "expense" + warranty.expenseId : "log" + warranty.serviceLogId;
    const group = coverage.get(key) ?? [];
    group.push(warranty);
    coverage.set(key, group);
  }

  const work: (ZoneEntry & Work)[] = [];
  for (const log of map.logs) {
    const expenseId = log.receipt?.expenseId ?? log.expenseId;
    work.push({
      target: "log", id: log.id, title: log.title, log, zones: assignments.get("log" + log.id) ?? [],
      date: log.doneDate, odometerKm: log.odometerKm, amountKopecks: log.amountKopecks,
      warranties: [...(coverage.get("log" + log.id) ?? []), ...(coverage.get("expense" + expenseId) ?? [])],
    });
  }
  for (const expense of map.expenses) {
    work.push({
      target: "expense", id: expense.id, title: expense.comment || t("service-map.maintenanceAndRepairs"), expense,
      zones: assignments.get("expense" + expense.id) ?? [], date: expense.date,
      odometerKm: expense.odometerKm, amountKopecks: expense.amountKopecks,
      warranties: coverage.get("expense" + expense.id) ?? [],
    });
  }
  work.sort((a, b) => b.date.localeCompare(a.date) || b.id - a.id);

  const followUps: (ZoneEntry & FollowUp)[] = [];
  for (const issue of issues) {
    if (issue.status === "open") followUps.push({
      target: "issue", id: issue.id, title: issue.title, issue, zones: assignments.get("issue" + issue.id) ?? [],
    });
  }
  for (const item of items) {
    if (item.kind === "service") followUps.push({
      target: "maintenance", id: item.id, title: item.title, item, zones: assignments.get("maintenance" + item.id) ?? [],
    });
  }
  for (const symptom of symptoms) {
    followUps.push({
      target: "symptom", id: symptom.id, title: symptom.note || t("service-map.audioRecording"), symptom,
      zones: assignments.get("symptom" + symptom.id) ?? [],
    });
  }

  const entries = [...followUps, ...work];
  const byZone = {} as Record<ServiceZone, ZoneEntry[]>;
  const stats = {} as ZoneViewProps["stats"];
  for (const zone of zoneIds) {
    const rows = entries.filter((row) => row.zones.includes(zone));
    const urgent = rows.some((row) => (row.target === "issue" && row.issue.severity === "high") ||
      (row.target === "maintenance" && row.item.status === "overdue"));
    const issue = rows.some((row) => row.target === "issue");
    const soon = rows.some((row) => row.target === "maintenance" && row.item.status === "due_soon");
    byZone[zone] = rows;
    stats[zone] = { count: rows.length, status: urgent ? "urgent" : issue ? "issue" : soon ? "soon" : "none" };
  }
  const visit = [
    ...followUps.filter((entry) => entry.target !== "maintenance" || entry.item.status !== "ok"),
    ...work.filter((entry) => entry.warranties.some((w) => !w.expired)),
  ];
  return { byZone, stats, visit, unassigned: entries.filter((entry) => !entry.zones.length) };
}

export function zoneTotal(entries: ZoneEntry[]) {
  let total: number | null = null;
  for (const row of entries) {
    if (!isWork(row) || row.zones.length !== 1 || row.amountKopecks === null) continue;
    if (row.target === "log" && row.log.expenseId === null && !row.log.receipt) continue;
    total = (total ?? 0) + row.amountKopecks;
  }
  return total;
}

export function distanceSince(current: number, recorded: number | null) {
  return recorded !== null && recorded > 0 && current >= recorded ? current - recorded : null;
}

function followUpRank(entry: ZoneEntry & FollowUp) {
  if (entry.target === "issue") return { high: 0, medium: 1, low: 2 }[entry.issue.severity];
  if (entry.target === "maintenance") {
    if (entry.item.status === "overdue") return 3;
    if (entry.item.status === "due_soon") return 4;
    return entry.item.dueDate !== null || entry.item.dueOdometerKm !== null ? 5 : 6;
  }
  return 7;
}

function compareFollowUps(a: ZoneEntry & FollowUp, b: ZoneEntry & FollowUp) {
  const rank = followUpRank(a) - followUpRank(b);
  if (rank !== 0) return rank;
  if (a.target === "maintenance" && b.target === "maintenance") {
    const aDays = a.item.daysRemaining ?? Number.POSITIVE_INFINITY;
    const bDays = b.item.daysRemaining ?? Number.POSITIVE_INFINITY;
    if (aDays !== bDays) return aDays === Number.POSITIVE_INFINITY ? 1 : bDays === Number.POSITIVE_INFINITY ? -1 : aDays - bDays;
    const aKm = a.item.kmRemaining ?? Number.POSITIVE_INFINITY;
    const bKm = b.item.kmRemaining ?? Number.POSITIVE_INFINITY;
    if (aKm !== bKm) return aKm === Number.POSITIVE_INFINITY ? 1 : bKm === Number.POSITIVE_INFINITY ? -1 : aKm - bKm;
    return a.id - b.id;
  }
  if (a.target === "issue" && b.target === "issue") {
    return a.issue.reportedDate.localeCompare(b.issue.reportedDate) || a.id - b.id;
  }
  if (a.target === "symptom" && b.target === "symptom") {
    return b.symptom.date.localeCompare(a.symptom.date) || b.id - a.id;
  }
  return a.target.localeCompare(b.target) || a.id - b.id;
}

export function zoneSummary(entries: ZoneEntry[], status: ZoneSummaryStatus): ZoneSummary {
  if (entries.length === 0) {
    // Unobserved subsystems are never presented as healthy.
    return { status: "no_data", lastWork: null, nextAction: null, spendKopecks: null, recordCount: 0 };
  }
  const resolved = status === "none" || status === "no_data" ? "ok" : status;
  let lastWork: (ZoneEntry & Work) | null = null;
  const followUps: (ZoneEntry & FollowUp)[] = [];
  for (const entry of entries) {
    if (isWork(entry)) {
      if (!lastWork || entry.date.localeCompare(lastWork.date) > 0 ||
        (entry.date === lastWork.date && entry.id > lastWork.id)) {
        lastWork = entry;
      }
    } else {
      followUps.push(entry);
    }
  }
  const nextAction = followUps.sort(compareFollowUps)[0] ?? null;
  return {
    status: resolved,
    lastWork,
    nextAction,
    spendKopecks: zoneTotal(entries),
    recordCount: entries.length,
  };
}
