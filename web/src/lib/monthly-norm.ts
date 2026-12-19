import { getCategoryMeta } from "./categories.ts";
import { currentMonthIso, formatMonthRu } from "./date.ts";
import { formatKopecks, formatWrappableKopecks } from "./money.ts";
import type { SummarySnapshot } from "./queries.ts";

type Month = Pick<SummarySnapshot, "month" | "monthlyNorm" | "totalKopecks" | "overviewTotalKopecks">;

export function monthlyComparison(summary: Month) {
  const norm = summary.monthlyNorm;
  if (!norm || norm.totalKopecks <= 0) return null;
  const spent = summary.overviewTotalKopecks ?? summary.totalKopecks;
  // The overview patches the total immediately, but category totals and the
  // reason still refer to the previous snapshot until the refresh completes.
  if (summary.overviewTotalKopecks == null && spent > norm.totalKopecks && norm.reason) {
    const { category, totalKopecks } = norm.reason;
    const label = category === "service" ? "ТО" : getCategoryMeta(category).label;
    return `Выше обычного · ${label} ${formatKopecks(totalKopecks)}`;
  }
  const month = formatMonthRu(summary.month).split(" ")[0];
  return `${month} ${formatKopecks(spent).replace(/\s(?:₽|[A-Z]{3})$/, "")} из ~${formatKopecks(norm.totalKopecks)}`;
}

export function monthlyPace(summary: Month | undefined, now = new Date()) {
  const norm = summary?.monthlyNorm;
  if (!summary || summary.month !== currentMonthIso(now) || !norm || norm.totalKopecks <= 0) return null;
  const spent = summary.overviewTotalKopecks ?? summary.totalKopecks;
  const regularSpent = Math.max(0, spent - norm.oneOffKopecks);
  const days = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  return {
    norm: formatWrappableKopecks(norm.totalKopecks),
    regular: formatWrappableKopecks(norm.regularKopecks),
    reserve: formatWrappableKopecks(norm.reserveKopecks),
    oneOff: formatWrappableKopecks(norm.oneOffKopecks),
    spentPercent: regularSpent >= norm.totalKopecks
      ? 100
      : Number(BigInt(regularSpent) * 10_000n / BigInt(norm.totalKopecks)) / 100,
    todayPercent: now.getDate() / days * 100,
    over: regularSpent > norm.totalKopecks,
  };
}
