import type { MaintenanceItem, OdometerReading, ServiceCompletion } from "@shared/types";
import { daysBetweenIsoDates, isValidIsoDate } from "./date.ts";
import { mileageRate } from "./forecast.ts";

type Task = Pick<MaintenanceItem, "id" | "kind" | "dueDate" | "dueOdometerKm" |
  "status" | "lastDoneDate" | "lastDoneOdometerKm" | "intervalMonths" | "intervalKm">;

function shiftDays(day: string, count: number) {
  const date = new Date(day + "T00:00:00Z");
  date.setUTCDate(date.getUTCDate() + count);
  const result = date.toISOString().slice(0, 10);
  return isValidIsoDate(result) ? result : null;
}

// Keep the same daily maxima and 90-day window as the cost forecast. A
// short, stale or decreasing series cannot support a service projection.
function usageRate(readings: OdometerReading[], today: string) {
  const daily = new Map<string, number>();
  for (const { recordedDate, odometerKm } of readings) {
    const age = daysBetweenIsoDates(recordedDate, today);
    if (age == null || age < 0 || !Number.isSafeInteger(odometerKm) || odometerKm < 0) return null;
    if (age <= 90) daily.set(recordedDate, Math.max(daily.get(recordedDate) ?? 0, odometerKm));
  }
  const days = [...daily.keys()].sort();
  const latest = days.at(-1);
  if (!latest || daysBetweenIsoDates(latest, today)! >= 30 ||
    days.some((day, i) => i > 0 && daily.get(day)! < daily.get(days[i - 1]!)!)) return null;
  const rate = mileageRate(readings, today);
  return rate && rate.days >= 14 ? { ...rate, latest } : null;
}

function median(values: number[]) {
  values.sort((a, b) => a - b);
  const middle = Math.floor(values.length / 2);
  return Math.round((values[middle]! + values[Math.floor((values.length - 1) / 2)]!) / 2);
}

function intervals(task: Task, records: ServiceCompletion[], today: string) {
  const byDay = new Map<string, number | null>();
  for (const { doneDate, odometerKm } of records) {
    if (!isValidIsoDate(doneDate) || doneDate > today) continue;
    const previous = byDay.get(doneDate) ?? null;
    byDay.set(doneDate, odometerKm == null || (previous != null && previous >= odometerKm) ? previous : odometerKm);
  }
  const dates = [...byDay.keys()].sort().slice(-7);
  const last = dates.at(-1);
  // A newer manual completion supersedes this series. Never add a manual
  // entry to the log sample or silently use a previous odometer baseline.
  if (!last || dates.length < 3 || (task.lastDoneDate && task.lastDoneDate > last)) return null;
  const days: number[] = [];
  const distances: number[] = [];
  for (let i = 1; i < dates.length; i++) {
    const from = dates[i - 1]!;
    const to = dates[i]!;
    days.push(daysBetweenIsoDates(from, to)!);
    const a = byDay.get(from);
    const b = byDay.get(to);
    if (a != null && b != null && a >= 0 && b > a) distances.push(b - a);
  }
  const lastKm = byDay.get(last);
  const typicalKm = distances.length === days.length ? median(distances) : null;
  const typicalDays = median(days);
  const targetKm = typicalKm != null && lastKm != null &&
    (task.lastDoneDate !== last || task.lastDoneOdometerKm == null || task.lastDoneOdometerKm === lastKm)
    ? lastKm + typicalKm : null;
  return { count: dates.length, last, lastKm, typicalDays, typicalKm, targetKm, date: shiftDays(last, typicalDays) };
}

export function servicePredictions<T extends Task>(
  tasks: T[], completions: ServiceCompletion[], readings: OdometerReading[], today: string,
) {
  const rate = usageRate(readings, today);
  const byTask = new Map<number, ServiceCompletion[]>();
  for (const completion of completions) {
    const records = byTask.get(completion.maintenanceItemId) ?? [];
    records.push(completion);
    byTask.set(completion.maintenanceItemId, records);
  }

  function project(target: number | null) {
    if (!rate || target == null) return null;
    const days = Math.ceil((target - rate.currentKm) * rate.days / rate.km);
    if (days > 366) return null;
    return shiftDays(rate.latest, Math.max(days, 0));
  }

  const rows = tasks.flatMap(task => {
    if (task.kind !== "service") return [];
    const records = byTask.get(task.id) ?? [];
    const history = intervals(task, records, today);
    if (!history && !task.dueDate && !task.intervalMonths && !task.intervalKm && task.dueOdometerKm == null) return [];
    const historyDate = history && rate && history.last <= rate.latest &&
      history.lastKm != null && history.lastKm <= rate.currentKm ? project(history.targetKm) : null;
    const candidates = [
      { basis: "overdue", date: task.status === "overdue" ? today : null },
      { basis: "plan", date: task.dueDate },
      { basis: "plannedMileage", date: project(task.dueOdometerKm) },
      { basis: "historyMileage", date: historyDate },
      { basis: "historyTime", date: history?.date ?? null },
    ] as const;
    const first = candidates.filter(candidate => candidate.date && isValidIsoDate(candidate.date))
      .sort((a, b) => a.date!.localeCompare(b.date!))[0];
    return [{ task, history, date: first?.date ?? null, basis: first?.basis ?? null }];
  });
  rows.sort((a, b) => (a.date ?? "9999-12-31").localeCompare(b.date ?? "9999-12-31") || a.task.id - b.task.id);
  return { rate, rows };
}
