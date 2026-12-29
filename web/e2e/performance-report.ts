import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

type ResourceTuple = [path: string, start: number, end: number, size: number];
type SampleRow = {
  mode: string;
  state: "cold" | "warm";
  resources: ResourceTuple[];
  summaryEnd?: number;
  save: number;
  ready: number;
  tabSlowFrames: number;
  [metric: string]: number | string | ResourceTuple[] | undefined;
};

const check = process.argv.includes("--check");
const dirs = process.argv.slice(2).filter(arg => arg !== "--check");
const limits: Record<string, readonly [number, number]> = {
  "browser/cold": [700, 65], "browser/warm": [280, 65],
  "pwa/cold": [670, 60], "pwa/warm": [180, 50],
  "telegram/cold": [740, 65], "telegram/warm": [340, 65],
};
assert(dirs.length === 1 || dirs.length === 2, "Pass one or two directories with samples.json");
const samples = dirs.map(dir => {
  const parsed: unknown = JSON.parse(readFileSync(dir + "/samples.json", "utf8"));
  const rows = parsed as SampleRow[];
  assert(rows.length, "No samples in " + dir);
  for (const row of rows) {
    const summaryEnd = row.resources.find(([path]) => path.endsWith("/summary"))?.[2];
    row.summaryEnd = summaryEnd;
    assert(summaryEnd !== undefined && summaryEnd > 0 && summaryEnd < row.save, "Missing initial summary");
    if (row.state !== "cold") continue;
    for (const ext of ["js", "css"]) {
      row[ext + "KB"] = row.resources
        .filter(([path, start]) => start < row.ready && path.startsWith("/assets/") && path.endsWith("." + ext))
        .reduce((sum, resource) => sum + resource[3], 0) / 1000;
    }
  }
  return rows;
});
const metrics = ["fcp", "ready", "summaryEnd", "lcp", "form", "recent", "journal", "tab", "interaction", "frameP95", "slowFrames", "tabSlowFrames", "controlled", "jsKB", "cssKB"] as const;
function metricValue(row: SampleRow, metric: string): number {
  const value = row[metric];
  return typeof value === "number" ? value : Number.NaN;
}
function stats(rows: SampleRow[], metric: string): { p75: number; iqr: number } {
  const values = rows.map(row => metricValue(row, metric)).sort((a, b) => a - b);
  assert(values.every(Number.isFinite), metric);
  const quantile = (p: number): number => values[Math.ceil(values.length * p) - 1]!;
  const p75 = quantile(.75);
  return { p75, iqr: p75 - quantile(.25) };
}

const label = (row: SampleRow): string => row.mode + "/" + row.state;
if (check) {
  assert.equal(samples.length, 2, "Pass baseline and candidate directories to --check");
  assert.deepEqual([...new Set(samples[0]!.map(label))].sort(), Object.keys(limits).sort(), "Incomplete benchmark matrix");
}
if (samples.length === 2) {
  assert.deepEqual(samples[0]!.map(label).sort(), samples[1]!.map(label).sort(), "Mismatched scenarios or run counts");
}
const round = (n: number): number => Math.round(n * 10) / 10;
type MetricSummary = {
  p75: number;
  IQR: number;
  next?: number;
  nextIQR?: number;
  gain?: number;
  outsideSpread?: boolean;
};
for (const key of new Set(samples[0]!.map(label))) {
  const groups = samples.map(rows => rows.filter(row => label(row) === key));
  const n = groups[0]!.length;
  console.log(key, "n =", n);
  const rows: Record<string, MetricSummary> = {};
  for (const metric of metrics) {
    if (groups.some(group => group[0]?.[metric] == null)) continue;
    const a = stats(groups[0]!, metric);
    const b = groups[1] ? stats(groups[1], metric) : undefined;
    rows[metric] = { p75: round(a.p75), IQR: round(a.iqr) };
    if (b) {
      const gain = a.p75 - b.p75;
      Object.assign(rows[metric], {
        next: round(b.p75), nextIQR: round(b.iqr), gain: round(gain),
        outsideSpread: Math.abs(gain) > Math.max(a.iqr, b.iqr, 1),
      });
    }
  }
  console.table(rows);
  if (check) {
    const baseline = groups[0]!;
    const candidate = groups[1]!;
    assert(n >= 8, "Use at least eight pairs per mode");
    const [ready, form] = limits[key]!;
    const slow = (group: SampleRow[]): number => group.reduce((total, row) => total + row.tabSlowFrames, 0);
    assert(groups.every(group => Number.isFinite(slow(group))), "Re-run both builds with tab frame tracking");
    for (const [metric, value, limit] of [
      ["ready p75 (ms)", stats(candidate, "ready").p75, ready],
      ["form p75 (ms)", stats(candidate, "form").p75, form],
      ["tab intervals over 25 ms", slow(candidate), slow(baseline)],
    ] as [string, number, number][]) {
      if (value <= limit) continue;
      console.error(key, metric, round(value), "exceeds", limit);
      process.exitCode = 1;
    }
  }
}
