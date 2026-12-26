import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const check = process.argv.includes("--check");
const dirs = process.argv.slice(2).filter(arg => arg !== "--check");
const limits = {
  "browser/cold": [700, 65], "browser/warm": [280, 65],
  "pwa/cold": [670, 60], "pwa/warm": [180, 50],
  "telegram/cold": [740, 65], "telegram/warm": [340, 65],
};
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
const metrics = ["fcp", "ready", "summaryEnd", "lcp", "form", "recent", "journal", "tab", "interaction", "frameP95", "slowFrames", "tabSlowFrames", "controlled", "jsKB", "cssKB"];
function stats(rows, metric) {
  const values = rows.map(row => row[metric]).sort((a, b) => a - b);
  assert(values.every(Number.isFinite), metric);
  const quantile = p => values[Math.ceil(values.length * p) - 1];
  const p75 = quantile(.75);
  return { p75, iqr: p75 - quantile(.25) };
}

const label = row => row.mode + "/" + row.state;
if (check) {
  assert.equal(samples.length, 2, "Pass baseline and candidate directories to --check");
  assert.deepEqual([...new Set(samples[0].map(label))].sort(), Object.keys(limits).sort(), "Incomplete benchmark matrix");
}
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
    if (groups.some(group => group[0][metric] == null)) continue;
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
  if (check) {
    const [baseline, candidate] = groups;
    assert(n >= 8, "Use at least eight pairs per mode");
    const [ready, form] = limits[key];
    const slow = group => group.reduce((total, row) => total + row.tabSlowFrames, 0);
    assert(groups.every(group => Number.isFinite(slow(group))), "Re-run both builds with tab frame tracking");
    for (const [metric, value, limit] of [
      ["ready p75 (ms)", stats(candidate, "ready").p75, ready],
      ["form p75 (ms)", stats(candidate, "form").p75, form],
      ["tab intervals over 25 ms", slow(candidate), slow(baseline)],
    ]) {
      if (value <= limit) continue;
      console.error(key, metric, round(value), "exceeds", limit);
      process.exitCode = 1;
    }
  }
}
