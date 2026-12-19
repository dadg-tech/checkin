import type { FuelHistoryResponse } from "@shared/types";

type Interval = FuelHistoryResponse["consumption"][number];

export interface FuelAlert {
  interval: Interval & { litersPer100Km: number };
  reference: number;
  sampleSize: number;
  changePercent: number;
}

// The API folds partial fills into complete intervals. A null reading breaks
// the chain. Never try to reconstruct it from prices or a page of expenses.
export function fuelAlerts(intervals: readonly Interval[]): FuelAlert[] {
  const alerts: FuelAlert[] = [];
  const samples: { end: number; tenths: number }[] = [];
  let first = 0;
  let sumTenths = 0;
  for (const interval of intervals) {
    const end = Date.parse(interval.date);
    const rate = interval.litersPer100Km;
    const previous = samples.at(-1);
    const valid = Number.isFinite(end) && rate !== null && Number.isFinite(rate) && rate > 0;
    if (!valid || (previous && (end < previous.end ||
        (interval.startDate && Date.parse(interval.startDate) !== previous.end)))) {
      samples.length = 0;
      first = 0;
      sumTenths = 0;
    }
    if (!valid) continue;
    const cutoff = end - 90 * 86_400_000;
    while (first < samples.length && samples[first]!.end < cutoff) {
      sumTenths -= samples[first++]!.tenths;
    }
    const sampleSize = samples.length - first;
    if (sampleSize >= 3) {
      const reference = Math.round(sumTenths / sampleSize) / 10;
      // Compare tenths to keep the strict 15% boundary stable.
      const difference = Math.abs(Math.round(rate * 10) - Math.round(reference * 10));
      if (reference > 0 && difference * 100 > Math.round(reference * 10) * 15) {
        alerts.push({
          interval: { ...interval, litersPer100Km: rate },
          reference, sampleSize, changePercent: Math.round(100 * (rate / reference - 1)),
        });
      }
    }
    const tenths = Math.round(rate * 10);
    samples.push({ end, tenths });
    sumTenths += tenths;
  }
  return alerts;
}
