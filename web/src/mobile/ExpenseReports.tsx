import type { MonthlySummaryResponse } from "@shared/types";
import { useState } from "react";
import { getErrorMessage } from "../lib/api.ts";
import { displayCarName } from "../lib/car-name.ts";
import { useCarScope } from "../lib/car-scope.ts";
import type { ExpenseExportFormat } from "../lib/expenses-export.ts";
import { t } from "../lib/i18n.ts";
import { buildWrapped } from "../lib/wrapped.ts";
import { moneyMonth } from "./MoneyData.ts";
import { useMobile } from "./context.ts";
import { Glyph } from "./ui.tsx";

export function RecapButton({ summary, closeAnnual }: { summary: MonthlySummaryResponse; closeAnnual?: () => void }) {
  const { car, sheets } = useMobile();
  const card = buildWrapped(displayCarName(car.name), closeAnnual ? "year" : "month", summary);
  if (!card) return null;
  const period = closeAnnual ? summary.month.slice(0, 4) : moneyMonth(summary.month, "heading");
  return <button type="button" className="link inline-flex items-center gap-1 min-h-tap text-start wrap-anywhere"
    aria-haspopup="dialog" onClick={() => {
      closeAnnual?.();
      sheets.handleOpenWrapped(card);
    }}>
    <Glyph name="layers" className="sm" />
    <span>{t("Expenses.periodCard")} · {period}</span>
  </button>;
}

export function ExpenseDownloads() {
  const { api } = useCarScope();
  const { isOnline } = useMobile();
  const [pending, setPending] = useState<ExpenseExportFormat | null>(null);
  const [error, setError] = useState("");
  async function download(format: ExpenseExportFormat) {
    setPending(format);
    setError("");
    try {
      const { downloadExpensesExport } = await import("../lib/expense-export-download.ts");
      await downloadExpensesExport(signal => api.getAllExpenses(signal), format);
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setPending(null);
    }
  }
  return <div className="flex flex-wrap items-center gap-x-3 py-2" role="group" aria-label={t("ExpensesTab.downloadAllExpenses2")}>
    <span className="text-label text-secondary">{t("ExpensesTab.downloadAllExpenses2")}</span>
    {(["xlsx", "csv"] as const).map(format => <button key={format} type="button" className="link min-h-tap min-w-tap"
      aria-label={format === "xlsx" ? t("ExpensesTab.downloadAllExpensesAsExcel2") : t("ExpensesTab.downloadAllExpensesAsCSV2")}
      disabled={pending !== null || !isOnline} onClick={() => void download(format)}>
      {format === "xlsx" ? "Excel" : "CSV"}{pending === format && "…"}
    </button>)}
    {!isOnline && <p role="status" className="basis-full text-caption text-secondary">{t("Expenses.downloadOffline")}</p>}
    {error && <p role="alert" className="basis-full wrap-anywhere">{error}</p>}
  </div>;
}
