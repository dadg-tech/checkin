// Run from web/ against a production build. No real accounts or external API calls.
import assert from "node:assert/strict";
import { runPerformance } from "./perf/runner.ts";

const runs = Number(process.env.RUNS ?? (process.env.SHOTS || process.env.TRACE ? 1 : 8));
assert(Number.isInteger(runs) && runs > 0);
const out = process.env.OUT ?? "test-results/performance";
const port = Number(process.env.CHECKIN_E2E_BASE_PORT ?? 18390);
const origin = `http://127.0.0.1:${port + 1}/`;
const sharedLink = process.env.COLD_CDP === "1";

await runPerformance({ runs, out, port, origin, sharedLink });
