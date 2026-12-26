# Startup and Fuel-Entry Performance

## Re-running benchmarks

From `web/`, you need Node with TypeScript execution support, Go, and full Playwright Chromium. Run series sequentially on one idle machine. The script creates a fresh temporary DB and profile for each run pair, launches the local Go API with bot polling disabled, and needs no real tokens.

```sh
npm ci
npx playwright install chromium
npm run build
OUT=.e2e-bin/before node e2e/performance.mjs
# After code changes
npm run build
OUT=.e2e-bin/after node e2e/performance.mjs
node e2e/performance-report.mjs .e2e-bin/before .e2e-bin/after
```

To compare prebuilt outputs, set `PERF_DIST` to the absolute path of the static bundle directory. Each series defaults to 8 pairs per mode (`RUNS` overrides pair count; `MODES=browser,pwa,telegram` controls selection and order). Raw request timings, frame intervals, and interaction durations are saved to `samples.json`. Capture diagnostics separately so trace/screenshot overhead does not skew timings:

```sh
SHOTS=1 TRACE=1 OUT=.e2e-bin/dark node e2e/performance.mjs
SHOTS=1 THEME=light REDUCE=1 OUT=.e2e-bin/light node e2e/performance.mjs
# Additional shared-bandwidth check, run separately per build
COLD_CDP=1 MODES=browser,telegram RUNS=4 OUT=.e2e-bin/cold node e2e/performance.mjs
```

## Test conditions and boundaries

- Reference commit `bf1ff24`, Apple M4 Pro, macOS 27.2.1, Chrome for Testing 159.0.8154.6, 390 × 844, DPR 2, touch input, 3× CPU throttling. A local proxy adds 50 ms latency per response and 5 Mbps transfer time; static text is gzip-compressed. Parallel responses do not share bandwidth, which makes comparisons repeatable but can overstate parallel-load gains.
- One BMW 320Li at 65,000 km with 24 expenses in the current UTC month. After each save, the 4,321 ₽ test entry is deleted via API.
- Cold launch runs with no static cache or active service worker. For PWA, Chromium installs the app via CDP, clears site data, and launches via `PWA.launch` (setting `navigator.standalone` in headless mode when `display-mode: standalone` is absent). Repeat launch opens a new page/window after worker activation with the same data. Timing starts at navigation, excluding OS process/window startup.
- Mini App receives a fresh test-signed `initData` in the URL on every open; the server verifies the signature even on repeat launches with a cookie. The external Telegram SDK is excluded from the network profile (fragment-reading path is used). Native Telegram startup, mobile keyboard, and WebView overhead are not measured.
- FCP includes the initial HTML shell. Screen readiness is the first frame where the Expenses tab passes visibility and hit testing. First summary response end (`summaryEnd`) is measured from navigation separately from paint. Form latency runs from `pointerdown` to a visible, editable amount input, after which the script types the amount.
- Post-POST timings start at `responseEnd`, tracking the save confirmation and the visible journal row after tapping the journal link. The confirmation alone does not establish persistence.
- LCP is captured before first interaction. For the short flow, the report shows max Event Timing interaction duration (16 ms threshold) — a lab estimate for tested actions. [Field Web Vitals targets](https://web.dev/articles/vitals) for public web are LCP ≤ 2,500 ms and INP ≤ 200 ms at p75 (real-user visits are required to confirm).
- Frames are measured via `requestAnimationFrame` intervals and count of intervals >25 ms. Screenshots are compared at identical stages and settings; animations are not altered.
- Report columns: `ready` (screen ready), `form` (input ready), `recent` and `journal` (entry visible), `tab` (journal transition), `controlled` (upper bound on service worker control, checked post-action), `jsKB`/`cssKB` (compressed `/assets/` resources requested before `ready`).

## Acceptance criteria

p75 uses index `ceil(0.75 × N)` in the sorted series. A gain must exceed the larger of the two IQRs (`p75 − p25`) and 1 ms (with 8 pairs, this guards against noise rather than proving statistical significance for field users).

p75 targets (ms) fixed after baseline runs, shown as `cold / repeat`:

| Mode | Garage | Amount field |
| --- | ---: | ---: |
| Browser | 700 / 280 | 65 / 65 |
| PWA | 670 / 180 | 60 / 50 |
| Mini App | 740 / 340 | 65 / 65 |

Use the same harness for both builds. The Expenses tab has its own 350 ms sample window before opening the amount sheet. `tabSlowFrames` counts frame intervals over 25 ms overlapping that window. The older `tab` metric measures the subsequent journal navigation.

Run `node e2e/performance-report.mjs --check .e2e-bin/before .e2e-bin/after` to enforce all six p75 budgets and compare total slow tab intervals per scenario. The gate requires at least eight pairs per mode with matching sample counts. A regular report also supports older samples without tab intervals. Keep diagnostic runs separate from gate runs.

## Monochrome workspace

Each cell shows `dev` at `1a7127d` → initial Phase 6 draft at `5472d9d` → optimized workspace. Each build ran eight cold and repeat pairs per mode on an Apple M4 Pro running macOS 27.3 with the same harness, 3× CPU throttle and proxy settings. Journal time starts when the save response ends. Slow intervals are totals across eight Expenses tab switches per row.

| Launch | Garage p75 (ms) | Amount p75 (ms) | Journal p75 (ms) | Tab intervals >25 ms |
| --- | ---: | ---: | ---: | ---: |
| Browser · cold | 1128.5 → 857.6 → 824.1 | 75.7 → 108.9 → 62.1 | 91.3 → 152.4 → 139.8 | 0 → 4 → 1 |
| Browser · repeat | 299.9 → 295.9 → 279.5 | 74.7 → 103.3 → 61.8 | 96.8 → 151.6 → 116.7 | 0 → 1 → 0 |
| PWA · cold | 1097.4 → 789.6 → 781.5 | 79.4 → 99.5 → 63.8 | 94.2 → 152.7 → 135.3 | 0 → 4 → 0 |
| PWA · repeat | 159.4 → 157.4 → 142.4 | 45.8 → 52.2 → 44.1 | 61.5 → 110.0 → 85.4 | 0 → 0 → 0 |
| Mini App · cold | 1408.4 → 794.5 → 799.5 | 70.3 → 90.1 → 61.2 | 91.2 → 140.0 → 111.3 | 0 → 5 → 0 |
| Mini App · repeat | 358.5 → 355.1 → 334.6 | 70.3 → 90.2 → 60.4 | 79.2 → 146.7 → 113.2 | 0 → 0 → 0 |

The dock is available while garage content fades in. Compact selection indicators move by known grid distances. Expense entry defers optional fields until expanded and keeps them mounted while collapsed. The journal slides in as one panel with a short stagger after the first operation, avoiding layout measurements for every day and operation.

Amount entry improved beyond the larger IQR in all six scenarios compared with the draft. Journal p75 improved beyond that spread in four scenarios and remains slower than dev in all six. A separate 4× CPU diagnostic observed no intervals over 25 ms during tab selection or sheet opening.

The release gate still fails. All repeat launches passed. Cold garage readiness exceeded its target in each mode, cold PWA entry took 63.8 ms against 60 ms, and one cold browser tab interval took 33 ms against a baseline of zero slow intervals. The preceding 48-launch run before the journal change had zero slow intervals.

The entry module grew from 1,158 to 1,357 gzip bytes. The previous App and Workspace chunks totaled 125,427 bytes. The combined garage chunk is 124,198 bytes. The deferred Motion features chunk adds 58,312 bytes when requested. These figures exclude transitive imports. The two message catalogs download in parallel with the runtime.

## Historical trace findings

Previously, the session request waited for the entire garage entry bundle to download and execute; in Mini App, signed launch verification preceded car loading. Now the entry chunk is 27.6 KB gzip: session check runs in parallel with React and login-screen loading; after auth, the selected car loads in parallel with garage code; opening overview fetches the current month's summary in parallel. Query keys include user and car (and period for summary). Signed launch, consent, and history transfer are still checked before reading the car.

An intermediate build won on the main profile but regressed on shared bandwidth due to delayed React fetch and icon contention. Verified with `COLD_CDP=1` (shared 5 Mbps page throttle + 50 ms proxy delay; cold launch only since page throttling excludes worker traffic). In the final build, HTML preloads shared modules and defers service-worker registration until after document parse.

| Shared-bandwidth cold launch (4 runs) | FCP p75 (ms) | Garage p75 (ms) | Garage IQR (ms) | Summary end p75 (ms) | Journal p75 (ms) |
| --- | ---: | ---: | ---: | ---: | ---: |
| Browser | 248 → 216 | 825.7 → 797.9 | 15.2 → 9.8 | 790.9 → 490.7 | 171.5 → 105 |
| Mini App | 244 → 216 | 870.5 → 728.7 | 14.6 → 5 | 847.8 → 629.3 | 171.9 → 106.2 |

## Reference-profile results

Table shows p75 in ms before → after.

| Launch | FCP | Ready | Summary end | Amount field | Journal | Recent |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Browser · cold | 200 → 164 | 785.2 → 527.7 | 748.4 → 393.1 | 64.9 → 58.4 | 175.7 → 122.6 | 23 → 22.7 |
| Browser · repeat | 52 → 44 | 321.5 → 222.2 | 279.5 → 172.5 | 67.5 → 55.1 | 172.8 → 123.3 | 24.3 → 21.7 |
| PWA · cold | 172 → 148 | 735.6 → 510 | 703.5 → 369.8 | 59.4 → 54.8 | 174.4 → 122.2 | 20.3 → 21.8 |
| PWA · repeat | 36 → 36 | 189.7 → 155.7 | 172 → 136.1 | 42.9 → 37.7 | 125.5 → 92.3 | 16.1 → 15.8 |
| Mini App · cold | 192 → 168 | 821.7 → 487.5 | 788.7 → 453.5 | 58.1 → 54.8 | 174.7 → 123.3 | 21.3 → 21.2 |
| Mini App · repeat | 60 → 52 | 378.7 → 299.7 | 342.3 → 261.3 | 63.8 → 54.2 | 175.2 → 124.2 | 22.3 → 21 |

- Across all 6 garage modes, garage readiness improved by 34–334.2 ms and journal appearance by 33.2–53.1 ms, each exceeding the larger IQR. Amount-field targets passed everywhere; form speedup exceeded IQR on both PWA runs and repeat browser/Mini App runs. «Последние операции» stayed within noise.
- Guest cold-launch JS dropped from 254.7 to 160.3 KB gzip and CSS from 31.3 to 15.7 KB. Garage JS rose from 233.8 to 239.4 KB and CSS from 23.4 to 25.5 KB. Initial precache shrank from 105 files (2,330 KiB) to 25 files (1,012 KiB). The offline test verifies reconnect-screen rendering and zero API entries in Cache Storage.
- Previously, click handling focused the input before expanding extra fields; focusing after draft setup preserved synchronous typing and removed a second layout pass. Journal code prefetches while the user fills the form, and entering the journal while the full list loads displays confirmed entries from the current month's summary (filters and category totals wait for the full response).

## Visual check

The [design system](../docs/design-system.md) covers theme and motion behavior. From `web/`, build the app and run the same browser matrix as CI.

```sh
npm ci
npm run build
npx playwright install --with-deps chromium webkit
npx playwright test interface.spec motion.spec legacy-theme.spec --workers=2
```

The interface suite uses fixed seed data, a fixed clock, reduced motion and bundled Manrope for 17 comparisons under `e2e/visual/interface.spec.ts/mvp/`. Layout checks also exercise platform fonts. Chromium covers the 320 px and desktop projects plus extra viewport sizes. WebKit covers 390 px. Both themes include the assistant at 390 px, expense entry at 375 px, service planning at 430 px and the garage at 1440 px.

For intentional changes, regenerate on Linux with the Playwright version locked in `package-lock.json`, then repeat on macOS. Linux produces the default baselines. macOS uses the `-darwin` suffix because font rasterization differs. Inspect the diff at the affected sizes, including the keyboard, dock, sidebar and focused fields. Keep the 1.5% tolerance fixed. Re-run without update flags before committing.

```sh
npx playwright test interface.spec --update-snapshots=all --workers=2
npx playwright test interface.spec --workers=2
```

The parent directory also contains historical platform variants and README images. Refresh matching default and Linux copies from the reviewed Linux captures. Darwin variants come from macOS. The test runner compares the files under `mvp/`. To update the existing copies after reviewing both sets, run the following from `web/`.

```sh
(
  cd e2e/visual/interface.spec.ts || exit 1
  for image in *.png; do
    case "$image" in
      *-linux.png) cp "mvp/${image%-linux.png}.png" "$image" ;;
      *) cp "mvp/$image" "$image" ;;
    esac
  done
)
```

Motion checks cover tab indicator placement, the first six frames of reduced navigation, explicit browser chrome colors, sheet release and focus return. Check native Telegram Back and safe areas, iOS standalone status bars and physical keyboard behavior separately.
