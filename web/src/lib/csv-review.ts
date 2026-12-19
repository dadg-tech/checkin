import type { CsvConfirmation, CsvPreviewResponse } from "@shared/types";

// The server classifies rows. Only the user's choices can change the ready total.
export function csvSelection(preview: CsvPreviewResponse, decisions: CsvConfirmation["decisions"]) {
  const months = new Set(preview.reconciledMonths);
  let count = preview.ready;
  let amount = preview.totalKopecks;
  let pending = 0;
  for (const row of preview.rows) {
    if (row.status !== "possible" || !row.values) continue;
    const decision = decisions[row.row];
    if (!decision) pending++;
    if (decision === "include") {
      count++;
      amount += row.values.amountKopecks;
      if (row.reconciled) months.add(row.values.date.slice(0, 7));
    }
  }
  return { count, amount, pending, months: [...months].sort() };
}
