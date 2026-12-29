import type { CarIssue, MaintenanceItem, ServiceMapResponse, Symptom, Warranty } from "@shared/types";
import { todayIso } from "./date.ts";
import { buildMasterBrief } from "./master-brief.ts";
import { findRecurrences } from "./recurrence.ts";
import { normalizeVisitSelection, type VisitDraftSelection } from "./visit-draft.ts";

export interface VisitBriefInput {
  draft: VisitDraftSelection & { symptoms: string; questions: string };
  car: { name: string; spec?: string; plate?: string; odometerKm?: number | null };
  vin?: string;
  symptoms: readonly Pick<Symptom, "id" | "note" | "date" | "odometerKm">[];
  tasks: readonly Pick<MaintenanceItem, "id" | "title" | "dueDate" | "dueOdometerKm">[];
  warranties: readonly Warranty[];
  map?: Pick<ServiceMapResponse, "logs" | "assignments">;
  issues?: readonly CarIssue[];
  today?: string;
}

export function activeWarrantyContext(
  warranties: readonly Warranty[], today: string, odometerKm?: number | null,
) {
  return warranties
    .filter(warranty => !warranty.expired && warranty.startDate <= today && warranty.endDate >= today &&
      (warranty.endKm == null || odometerKm == null || odometerKm < warranty.endKm))
    .sort((left, right) => left.endDate.localeCompare(right.endDate))
    .map(({ title, endDate, endKm }) => ({ title, endDate, endKm }));
}

// Build the visit's workshop brief from selected records only. Maintenance
// notes and structured amounts stay out; master-brief also strips prices, emails, phones,
// plates and VINs from free text.
export function buildVisitBrief(input: VisitBriefInput): string {
  const today = input.today ?? todayIso();
  const selection = normalizeVisitSelection(input.draft);
  const selectedSymptomIds = new Set(selection.selectedSymptomIds);
  const selectedTaskIds = new Set(selection.selectedTaskIds);
  const odometerKm = input.car.odometerKm && input.car.odometerKm > 0 ? input.car.odometerKm : null;
  const selectedSymptoms = input.symptoms
    .filter(symptom => selectedSymptomIds.has(symptom.id) && symptom.note.trim())
    .sort((left, right) => right.date.localeCompare(left.date) || right.id - left.id);
  const manualNote = input.draft.symptoms.trim();
  const symptoms = [
    ...(manualNote ? [{ note: manualNote, date: today, odometerKm }] : []),
    ...selectedSymptoms
      .filter(symptom => symptom.note.trim() !== manualNote)
      .map(({ note, date, odometerKm: symptomKm }) => ({ note, date, odometerKm: symptomKm })),
  ];
  const tasks = input.tasks
    .filter(task => selectedTaskIds.has(task.id) && task.title.trim())
    .map(({ title, dueDate, dueOdometerKm }) => ({ title, dueDate, dueOdometerKm }));
  const assignments = new Map((input.map?.assignments ?? []).map(entry => [`${entry.target}:${entry.id}`, entry.zones]));
  const logs = (input.map?.logs ?? []).map(log => ({
    ...log,
    zones: assignments.get(`log:${log.id}`),
    expenseId: log.expenseId ?? log.receipt?.expenseId ?? null,
  }));
  const recurrences = selectedSymptoms.map(symptom => ({
    symptomNote: symptom.note,
    matches: findRecurrences({
      subject: symptom.note,
      date: symptom.date,
      odometerKm: symptom.odometerKm,
      zones: assignments.get(`symptom:${symptom.id}`),
      today,
      currentOdometerKm: odometerKm,
    }, logs, input.issues ?? [], input.warranties),
  }));
  return buildMasterBrief({
    carName: input.car.name,
    carSpec: input.car.spec,
    vin: input.vin,
    plate: input.car.plate,
    odometerKm,
    symptoms,
    questions: input.draft.questions,
    tasks,
    warranties: activeWarrantyContext(input.warranties, today, odometerKm),
    recurrences,
    parts: [],
  });
}
