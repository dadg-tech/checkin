import type { ForecastEntry, MonthlyPlanItem } from "@shared/types";

export function reportTasks(items: MonthlyPlanItem[], entries: ForecastEntry[]) {
  const remaining = [...entries];
  const planned = items.map(item => {
    // A maintenance item may recur several times in the three-month forecast.
    const index = remaining.findIndex(entry => item.targetType === "maintenance" && item.targetId
      ? entry.itemId === item.targetId
      : item.estimated && entry.source === "estimated" && item.date === entry.date && item.title === entry.title);
    const forecast = index < 0 ? undefined : remaining.splice(index, 1)[0];
    return { item, forecast };
  });
  return { planned, forecast: remaining.slice(0, 4) };
}
