import { useQuery } from "@tanstack/react-query";
import type { AgreedEstimate, MaintenanceItem, MonthlySummaryResponse, Warranty } from "@shared/types";
import { useCarScope } from "./car-scope.ts";
import { currentMonthIso, daysBetweenIsoDates, formatDateRu, todayIso } from "./date.ts";
import { t } from "./i18n.ts";
import { formatKopecks } from "./money.ts";
import { useCarQuery, useEstimatesQuery, useMaintenanceQuery, useSummaryQuery, useWarrantiesQuery } from "./queries.ts";

export interface AssistantStarter {
  id: string;
  icon: string;
  label: string;
  prompt: string;
}

export interface AssistantStarterDocument {
  key: string;
  title: string;
  expiry: string | null;
}

export interface AssistantStarterInput {
  today: string;
  currency?: string;
  tasks?: readonly Pick<MaintenanceItem, "id" | "title" | "kind" | "status" | "dueDate">[];
  warranties?: readonly Pick<Warranty, "id" | "title" | "expired" | "dueSoon" | "endDate">[];
  estimates?: readonly Pick<AgreedEstimate, "id" | "text" | "createdAt">[];
  summary?: Pick<MonthlySummaryResponse, "entryCount" | "totalKopecks"> | null;
  documents?: readonly AssistantStarterDocument[];
  mileage?: { odometerKm: number; updatedAt: string | null } | null;
}

const MAX_STARTERS = 4;
const EXPIRY_WINDOW_DAYS = 60;

function shorten(value: string, max = 32): string {
  const text = value.replace(/\s+/g, " ").trim();
  return text.length > max ? text.slice(0, max - 1).trimEnd() + "…" : text;
}

function expiresSoon(today: string, date: string | null, days = EXPIRY_WINDOW_DAYS): boolean {
  if (!date) return false;
  const remaining = daysBetweenIsoDates(today, date);
  return remaining !== null && remaining <= days;
}

function statusRank(status: MaintenanceItem["status"]): number {
  return status === "overdue" ? 0 : status === "due_soon" ? 1 : 2;
}

function fallbackStarters(): AssistantStarter[] {
  return [
    { id: "maintenance", icon: "wrench", label: t("Assistant.whatMaintenanceIsDue"), prompt: t("Assistant.whatMaintenanceIsDue") },
    { id: "monthly", icon: "chart", label: t("Assistant.monthlyExpenses"), prompt: t("Assistant.monthlyExpenses") },
    { id: "mileage", icon: "gauge", label: t("Assistant.whatSMyMileage"), prompt: t("Assistant.whatSMyMileage") },
    { id: "yearly", icon: "receipt", label: t("Assistant.yearlyExpenses"), prompt: t("Assistant.yearlyExpenses") },
  ];
}

export function buildAssistantStarters(input: AssistantStarterInput): AssistantStarter[] {
  const starters: AssistantStarter[] = [];
  const seen = new Set<string>();
  function add(starter: AssistantStarter) {
    if (starters.length >= MAX_STARTERS || seen.has(starter.id)) return;
    seen.add(starter.id);
    starters.push(starter);
  }

  const year = Number(input.today.slice(0, 4));
  const tasks = [...(input.tasks ?? [])].sort((a, b) =>
    statusRank(a.status) - statusRank(b.status) ||
    (a.dueDate ?? "9999-12-31").localeCompare(b.dueDate ?? "9999-12-31") ||
    a.id - b.id);
  const serviceTask = tasks.find(task => task.kind === "service");
  if (serviceTask) {
    const title = shorten(serviceTask.title);
    if (serviceTask.status === "overdue") {
      add({
        id: "task:" + serviceTask.id, icon: "wrench",
        label: t("Assistant.starterOverdueLabel", { title }),
        prompt: t("Assistant.starterOverduePrompt", { title: serviceTask.title }),
      });
    } else if (serviceTask.status === "due_soon") {
      add({
        id: "task:" + serviceTask.id, icon: "wrench",
        label: t("Assistant.starterDueSoonLabel", { title }),
        prompt: t("Assistant.starterDueSoonPrompt", { title: serviceTask.title }),
      });
    } else {
      add({
        id: "task:" + serviceTask.id, icon: "wrench",
        label: t("Assistant.starterNextTaskLabel", { title }),
        prompt: t("Assistant.starterNextTaskPrompt", { title: serviceTask.title }),
      });
    }
  }

  const warranty = [...(input.warranties ?? [])]
    .filter(item => !item.expired && expiresSoon(input.today, item.endDate))
    .sort((a, b) => a.endDate.localeCompare(b.endDate) || a.id.localeCompare(b.id))[0];
  if (warranty) {
    add({
      id: "warranty:" + warranty.id, icon: "shield",
      label: t("Assistant.starterWarrantyLabel", { title: shorten(warranty.title) }),
      prompt: t("Assistant.starterWarrantyPrompt", { title: warranty.title, date: formatDateRu(warranty.endDate, year) }),
    });
  }

  const documents = [
    ...(input.documents ?? []),
    ...tasks.filter(task => task.kind === "document").map(task => ({ key: "task:" + task.id, title: task.title, expiry: task.dueDate })),
  ].filter(item => expiresSoon(input.today, item.expiry))
    .sort((a, b) => (a.expiry ?? "").localeCompare(b.expiry ?? ""));
  const document = documents[0];
  if (document?.expiry) {
    add({
      id: "document:" + document.key, icon: "doc",
      label: t("Assistant.starterDocumentLabel", { title: shorten(document.title) }),
      prompt: t("Assistant.starterDocumentPrompt", { title: document.title, date: formatDateRu(document.expiry, year) }),
    });
  }

  const estimate = [...(input.estimates ?? [])]
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id - a.id)
    .find(item => item.text.trim());
  if (estimate) {
    const firstLine = estimate.text.trim().split("\n")[0]?.trim() || t("Assistant.reviewEstimate");
    add({
      id: "estimate:" + estimate.id, icon: "receipt",
      label: t("Assistant.starterEstimateLabel", { title: shorten(firstLine) }),
      prompt: t("Assistant.reviewEstimate") + ":\n" + estimate.text.trim().slice(0, 1000),
    });
  }

  if (input.summary?.entryCount) {
    const amount = formatKopecks(input.summary.totalKopecks, { currency: input.currency });
    add({
      id: "monthly", icon: "chart",
      label: t("Assistant.starterSpendingLabel", { amount }),
      prompt: t("Assistant.monthlyExpenses"),
    });
  }

  if (input.mileage && (input.mileage.odometerKm > 0 || input.mileage.updatedAt)) {
    add({ id: "mileage", icon: "gauge", label: t("Assistant.whatSMyMileage"), prompt: t("Assistant.whatSMyMileage") });
  }

  for (const fallback of fallbackStarters()) add(fallback);
  return starters;
}

export function useAssistantStarters(): AssistantStarter[] {
  const { api, key, currency } = useCarScope();
  const today = todayIso();
  const maintenance = useMaintenanceQuery();
  const warranties = useWarrantiesQuery();
  const estimates = useEstimatesQuery();
  const summary = useSummaryQuery(currentMonthIso());
  const car = useCarQuery();
  const records = useQuery({
    queryKey: key(["mobile-records"]),
    queryFn: ({ signal }) => api.getMobileRecords(signal),
    staleTime: 60_000,
  });
  const documents: AssistantStarterDocument[] = [];
  if (records.data?.licenseExpiry) documents.push({ key: "license", title: t("Documents.driverSLicense"), expiry: records.data.licenseExpiry });
  if (records.data?.osagoExpiry) documents.push({ key: "osago", title: t("Documents.osago"), expiry: records.data.osagoExpiry });
  return buildAssistantStarters({
    today,
    currency,
    tasks: maintenance.data?.items,
    warranties: warranties.data?.items,
    estimates: estimates.data?.items,
    summary: summary.data ?? null,
    documents,
    mileage: car.data ? { odometerKm: car.data.odometerKm, updatedAt: car.data.odometerUpdatedAt } : null,
  });
}
