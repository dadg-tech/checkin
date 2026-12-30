import { useId } from "react";
import { Bar, BarChart, type BarShapeProps, Line, LineChart, Rectangle, ReferenceLine, ResponsiveContainer, XAxis, YAxis } from "recharts";
import type { MonthlyExpensePoint } from "@shared/types";
import type { YoYMonthPair } from "../lib/yoy-trend.ts";

export function ExpenseBars({ months, previous, maximum, selected }: {
  months: MonthlyExpensePoint[];
  previous?: YoYMonthPair[];
  maximum: number;
  selected?: string;
}) {
  const stripes = useId();
  const data = months.map((item, index) => ({
    current: Math.abs(item.totalKopecks),
    previous: Math.abs(previous?.[index]?.previousKopecks ?? 0),
  }));
  const shape = (past: boolean) => ({ x, y, width, height, index }: BarShapeProps) => {
    const item = months[index]!;
    const pair = previous?.[index];
    const negative = (past ? pair?.previousKopecks ?? 0 : item.totalKopecks) < 0;
    const fill = negative ? `url(#${stripes})` : past ? "var(--line-strong)"
      : item.month === selected ? "var(--ink-1)" : "color-mix(in srgb, var(--ink-1) 32%, var(--surface-2))";
    return <Rectangle x={x} y={y} width={width} height={height} fill={fill}
      className={past ? "expenses-yoy-previous" : "expenses-trend-bar"}
      opacity={past || pair?.inProgress ? 0.65 : 1} radius={[width / 2, width / 2, 2, 2]} />;
  };
  return <ResponsiveContainer width="100%" height="100%">
    <BarChart data={data} accessibilityLayer={false} margin={{ top: 0, left: 0, right: 0, bottom: 0 }}
      barCategoryGap={previous ? "14%" : "19%"} barGap={3} maxBarSize={previous ? 26 : 44}>
      <defs>
        <pattern id={stripes} width={8} height={8} patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <rect width={8} height={8} fill="var(--danger)" opacity={0.18} />
          <rect width={4} height={8} fill="var(--danger)" opacity={0.45} />
        </pattern>
      </defs>
      <YAxis hide domain={[0, maximum || 1]} />
      <Bar dataKey="current" isAnimationActive={false} shape={shape(false)} />
      {previous && <Bar dataKey="previous" isAnimationActive={false} shape={shape(true)} />}
    </BarChart>
  </ResponsiveContainer>;
}

export function FuelLine({ points, min, max, selected }: {
  points: { date: string; value: number | null; expenseId: number }[];
  min: number;
  max: number;
  selected: number;
}) {
  const data = points.map(point => ({ ...point, time: Date.parse(point.date) }));
  const grid = min === max ? [min] : [min, (min + max) / 2, max];
  return <ResponsiveContainer width="100%" height={112}>
    <LineChart data={data} accessibilityLayer={false} margin={{ top: 8, left: 8, right: 8, bottom: 8 }}>
      <XAxis hide type="number" dataKey="time" domain={["dataMin", "dataMax"]} />
      <YAxis hide domain={min === max ? [min - 1, max + 1] : [min, max]} />
      {grid.map(y => <ReferenceLine key={y} y={y} stroke="var(--line-strong)" />)}
      <Line dataKey="value" stroke="var(--ink-1)" strokeWidth={2} isAnimationActive={false} connectNulls={false}
        dot={({ cx, cy, payload }) => <circle key={payload.expenseId} cx={cx} cy={cy} fill="var(--ink-1)"
          r={payload.value == null ? 0 : payload.expenseId === selected ? 4 : 2.5} />} />
    </LineChart>
  </ResponsiveContainer>;
}
