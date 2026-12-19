import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const dirs = process.argv.slice(2);
assert(dirs.length === 1 || dirs.length === 2, "Pass one or two directories with samples.json");
const samples = dirs.map(dir => {
  const rows = JSON.parse(readFileSync(dir + "/samples.json", "utf8"));
  assert(rows.length, "No samples in " + dir);
  for (const row of rows) {
    row.summaryEnd = row.resources.find(([path]) => path.endsWith("/summary"))?.[2];
    assert(row.summaryEnd > 0 && row.summaryEnd < row.save, "Missing initial summary");
    if (row.state !== "cold") continue;
    for (const ext of ["js", "css"]) {
      row[ext + "KB"] = row.resources
        .filter(([path, start]) => start < row.ready && path.startsWith("/assets/") && path.endsWith("." + ext))
        .reduce((sum, resource) => sum + resource[3], 0) / 1000;
    }
  }
  return rows;
});
const metrics = ["fcp", "ready", "summaryEnd", "lcp", "form", "recent", "journal", "tab", "interaction", "frameP95", "slowFrames", "controlled", "jsKB", "cssKB"];
function stats(rows, metric) {
  const values = rows.map(row => row[metric]).sort((a, b) => a - b);
  assert(values.every(Number.isFinite), metric);
  const quantile = p => values[Math.ceil(values.length * p) - 1];
  const p75 = quantile(.75);
  return { p75, iqr: p75 - quantile(.25) };
}

const label = row => row.mode + "/" + row.state;
if (samples.length === 2) {
  assert.deepEqual(samples[0].map(label).sort(), samples[1].map(label).sort(), "Mismatched scenarios or run counts");
}
const round = n => Math.round(n * 10) / 10;
for (const key of new Set(samples[0].map(label))) {
  const groups = samples.map(rows => rows.filter(row => label(row) === key));
  const n = groups[0].length;
  console.log(key, "n =", n);
  const rows = {};
  for (const metric of metrics) {
    if (groups[0][0][metric] == null) continue;
    const [a, b] = groups.map(group => stats(group, metric));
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
}
