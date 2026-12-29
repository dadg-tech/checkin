import type { Expense } from "@shared/types";
import { todayIso } from "./date.ts";
import { buildExpensesCsv, buildExpensesXlsxAsync, type ExpenseExportFormat } from "./expenses-export.ts";

export async function downloadExpensesExport(
  load: (signal: AbortSignal) => Promise<{ items: Expense[] }>,
  format: ExpenseExportFormat,
): Promise<void> {
  const { items } = await load(new AbortController().signal);
  const xlsx = format === "xlsx";
  const payload = xlsx ? await buildExpensesXlsxAsync(items) : buildExpensesCsv(items);
  const blob = new Blob([payload as BlobPart], {
    type: xlsx
      ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
      : "text/csv;charset=utf-8",
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `checkin-expenses-${todayIso()}.${xlsx ? "xlsx" : "csv"}`;
  link.rel = "noopener";
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
