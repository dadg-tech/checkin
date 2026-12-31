export type ComparePreset = "month_prev" | "month_yoy" | "quarter_prev" | "year_yoy" | "custom";

interface DateRangePair {
  from: string;
  to: string;
  compareFrom: string;
  compareTo: string;
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function lastDayOfMonth(year: number, monthIndex0: number): number {
  return new Date(Date.UTC(year, monthIndex0 + 1, 0)).getUTCDate();
}

function isoDateUtc(year: number, monthIndex0: number, day: number): string {
  const d = new Date(Date.UTC(year, monthIndex0, day));
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}

function monthDateRange(monthIso: string): { from: string; to: string } {
  const [yStr, mStr] = monthIso.split("-");
  const year = Number(yStr);
  const monthIdx = Number(mStr) - 1;
  const lastDay = lastDayOfMonth(year, monthIdx);
  return {
    from: isoDateUtc(year, monthIdx, 1),
    to: isoDateUtc(year, monthIdx, lastDay),
  };
}

// The same number of elapsed days must exist in both months.
export function monthComparisonRange(month: string, today: string) {
  const ranges = computePresetRanges("month_prev", month);
  if (month > today.slice(0, 7)) return null;
  if (ranges.to < today) return ranges;
  const compareTo = ranges.compareFrom.slice(0, 7) + today.slice(7);
  return compareTo <= ranges.compareTo ? { ...ranges, to: today, compareTo } : null;
}

export function computePresetRanges(preset: Exclude<ComparePreset, "custom">, monthIso: string): DateRangePair {
  const [yStr, mStr] = monthIso.split("-");
  const year = Number(yStr);
  const monthIdx = Number(mStr) - 1;

  switch (preset) {
    case "month_prev": {
      const cur = monthDateRange(monthIso);
      const prevStart = new Date(Date.UTC(year, monthIdx - 1, 1));
      const py = prevStart.getUTCFullYear();
      const pm = prevStart.getUTCMonth();
      return {
        from: cur.from,
        to: cur.to,
        compareFrom: isoDateUtc(py, pm, 1),
        compareTo: isoDateUtc(py, pm, lastDayOfMonth(py, pm)),
      };
    }
    case "month_yoy": {
      const cur = monthDateRange(monthIso);
      return {
        from: cur.from,
        to: cur.to,
        compareFrom: isoDateUtc(year - 1, monthIdx, 1),
        compareTo: isoDateUtc(year - 1, monthIdx, lastDayOfMonth(year - 1, monthIdx)),
      };
    }
    case "quarter_prev": {
      // 3-month window ending in monthIso vs the 3 months right before it
      const curStart = new Date(Date.UTC(year, monthIdx - 2, 1));
      const prevStart = new Date(Date.UTC(year, monthIdx - 5, 1));
      const prevEnd = new Date(Date.UTC(year, monthIdx - 3, 1));
      return {
        from: isoDateUtc(curStart.getUTCFullYear(), curStart.getUTCMonth(), 1),
        to: isoDateUtc(year, monthIdx, lastDayOfMonth(year, monthIdx)),
        compareFrom: isoDateUtc(prevStart.getUTCFullYear(), prevStart.getUTCMonth(), 1),
        compareTo: isoDateUtc(
          prevEnd.getUTCFullYear(),
          prevEnd.getUTCMonth(),
          lastDayOfMonth(prevEnd.getUTCFullYear(), prevEnd.getUTCMonth()),
        ),
      };
    }
    case "year_yoy": {
      return {
        from: `${year}-01-01`,
        to: `${year}-12-31`,
        compareFrom: `${year - 1}-01-01`,
        compareTo: `${year - 1}-12-31`,
      };
    }
  }
}
