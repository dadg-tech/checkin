import type { ExpenseTemplate } from "@shared/types";

function compareTemplates(a: ExpenseTemplate, b: ExpenseTemplate): number {
  const aHasAmount = a.amountKopecks != null && a.amountKopecks > 0;
  const bHasAmount = b.amountKopecks != null && b.amountKopecks > 0;
  if (aHasAmount !== bHasAmount) return aHasAmount ? -1 : 1;
  if (b.useCount !== a.useCount) return b.useCount - a.useCount;
  const aLastUsed = a.lastUsedAt ?? "";
  const bLastUsed = b.lastUsedAt ?? "";
  if (aLastUsed !== bLastUsed) return aLastUsed < bLastUsed ? 1 : -1;
  return a.id - b.id;
}

export function selectQuickTemplates(templates: ExpenseTemplate[], max = 4): ExpenseTemplate[] {
  return [...templates].sort(compareTemplates).slice(0, Math.max(0, max));
}
