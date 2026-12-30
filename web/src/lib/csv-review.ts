import type { CsvConfirmation, CsvPreviewResponse } from "@shared/types";

export function retainedCsvDecisions(previous: CsvPreviewResponse, next: CsvPreviewResponse, decisions: CsvConfirmation["decisions"]) {
  const retained: CsvConfirmation["decisions"] = {};
  if (previous.carId !== next.carId) return retained;
  const rows = new Map(previous.rows.map(row => [row.row, row]));
  for (const row of next.rows) {
    const decision = decisions[row.row];
    if (row.status !== "possible" || !decision) continue;
    // The server can change the match, the differences, or reconciliation for the same file row.
    if (JSON.stringify(rows.get(row.row)) === JSON.stringify(row)) retained[row.row] = decision;
  }
  return retained;
}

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
