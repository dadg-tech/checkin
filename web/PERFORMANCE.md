# Startup and Fuel-Entry Performance

## Re-running benchmarks

From `web/`, you need Node with TypeScript execution support, Go, and full Playwright Chromium. Run series sequentially on one idle machine. The script creates a fresh temporary DB and profile for each run pair, launches the local Go API with bot polling disabled, and needs no real tokens.

```sh
npm ci
npx playwright install chromium
npm run build
OUT=.e2e-bin/before node e2e/performance.ts
# After code changes
npm run build
OUT=.e2e-bin/after node e2e/performance.ts
node e2e/performance-report.ts .e2e-bin/before .e2e-bin/after
```

To compare prebuilt outputs, set `PERF_DIST` to the absolute path of the static bundle directory. Each series defaults to 8 pairs per mode (`RUNS` overrides pair count; `MODES=browser,pwa,telegram` controls selection and order). Raw request timings, frame intervals, and interaction durations are saved to `samples.json`. Capture diagnostics separately so trace/screenshot overhead does not skew timings:

```sh
SHOTS=1 TRACE=1 OUT=.e2e-bin/dark node e2e/performance.ts
SHOTS=1 THEME=light REDUCE=1 OUT=.e2e-bin/light node e2e/performance.ts
# Additional shared-bandwidth check, run separately per build
COLD_CDP=1 MODES=browser,telegram RUNS=4 OUT=.e2e-bin/cold node e2e/performance.ts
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

Run `node e2e/performance-report.ts --check .e2e-bin/before .e2e-bin/after` to enforce all six p75 budgets and compare total slow tab intervals per scenario. The gate requires at least eight pairs per mode with matching sample counts. A regular report also supports older samples without tab intervals. Keep diagnostic runs separate from gate runs.

## Phase 4 Tailwind verification

All 125 source stylesheets from `cbe00b5a` were migrated. Twenty-four partials moved into their owning stylesheets. The tree now has 102 Tailwind inputs including the new shared utilities. Vite emits 74 CSS assets, as before. The standalone widget compiles its own stylesheet.

| Minified CSS | Before migration | After migration |
| --- | ---: | ---: |
| App shell | 38,778 B | 39,189 B |
| Initial browser garage | 205,897 B | 210,886 B |
| All emitted stylesheets | 702,744 B | 723,499 B |

The bundle gate passed. Tailwind emits additional fallback rules for mixed colors. Sharing neutral alpha values, status colors and category tints reduced total CSS from about 730.5 kB in the intermediate build to 723.5 kB.

The timing gate **failed**. The table compares the same phase 4 baseline (`7fb140f3`) with the final migration build. Each mode used eight cold / repeat pairs. Times are p75 milliseconds. Slow intervals count frames over 25 ms during the Expenses transition.

| Mode | Garage | Amount field | Slow intervals |
| --- | ---: | ---: | ---: |
| Browser | 650.0 / 280.1 → 596.4 / 271.0 | 85.6 / 86.2 → 59.2 / 62.4 | 1 / 0 → 1 / 2 |
| PWA | 668.3 / 168.2 → 594.4 / 164.7 | 85.1 / 59.5 → 63.4 / 46.9 | 2 / 0 → 6 / 0 |
| Mini App | 775.1 / 320.7 → 657.4 / 320.5 | 88.0 / 79.0 → 59.8 / 59.3 | 0 / 1 → 0 / 4 |

The first migration run also missed the cold PWA amount target (60.9 ms) and the repeat Mini App garage target (376 ms). The second run passed all garage budgets. Cold PWA amount entry and slow intervals still block phase completion. The measurements do not isolate the cause of the frame delays.

## Phase 4 follow-up

Compared with `7fb140f3`, the garage loads the active page separately from the shell. Only wide layouts request the sidebar. The Expenses tab prepares the editor for synchronous focus on iOS. On a fresh compact entry the amount field paints first and the date and category controls follow during the entrance transition. Automatic Telegram login defers the sign-in form for up to 200 ms while the session resolves.

The unchanged performance gate passed. Each build ran eight cold / repeat pairs per mode on the Chromium harness described above. Times are p75 milliseconds. Slow intervals count frames over 25 ms when switching to Expenses.

| Mode | Garage | Amount field | Slow intervals |
| --- | ---: | ---: | ---: |
| Browser | 650.0 / 280.1 → 582.5 / 249.8 | 85.6 / 86.2 → 51.0 / 54.3 | 1 / 0 → 1 / 0 |
| PWA | 668.3 / 168.2 → 593.6 / 152.0 | 85.1 / 59.5 → 55.6 / 43.1 | 2 / 0 → 0 / 0 |
| Mini App | 775.1 / 320.7 → 644.2 / 290.9 | 88.0 / 79.0 → 51.6 / 54.5 | 0 / 1 → 0 / 0 |

Moving static layout rules to Tailwind introduced additional slow frames during repeat tab switches in an intermediate build. The monthly report now waits for the entrance animation to settle before mounting. Reduced motion bypasses the wait. The table reports the full series after that change.

Minified CSS sizes before compression

| Scope | Before | After |
| --- | ---: | ---: |
| App shell | 241,361 B | 38,778 B |
| Initial browser garage | 320,738 B | 205,897 B |
| All emitted stylesheets | 794,749 B | 702,744 B |

The garage count sums the unique CSS assets requested before the first tab interaction (request start before `ready + 450 ms`). All eight cold browser samples on each build gave the same totals. The shell budget is enforced by `npm run check:bundle` at strictly below 40,000 bytes. It excludes the theme, shared styles, and page chunks. The project still uses CSS for responsive rules, component states, animation, and layouts alongside Tailwind utilities.

## Phase 4 initial verification

Each cell compares phase 3 (`f83d9e82`) → phase 4, cold / repeat, with eight pairs per mode and build. Garage and amount field show p75 milliseconds. Slow intervals count frames over 25 ms during the Expenses tab transition.

| Mode | Garage | Amount field | Slow intervals |
| --- | ---: | ---: | ---: |
| Browser | 677.8 / 293.2 → 650.0 / 280.1 | 85.5 / 91.9 → 85.6 / 86.2 | 1 / 0 → 1 / 0 |
| PWA | 649.8 / 173.9 → 668.3 / 168.2 | 88.6 / 67.6 → 85.1 / 59.5 | 2 / 0 → 2 / 0 |
| Mini App | 806.8 / 337.6 → 775.1 / 320.7 | 90.2 / 86.8 → 88.0 / 79.0 | 3 / 0 → 0 / 1 |

The performance gate failed. All six amount field timings exceeded budget. Repeat browser startup missed by 0.1 ms and cold Mini App startup by 35.1 ms. One repeat Mini App transition exceeded 25 ms. Cold PWA startup slowed by 18.5 ms but stayed within budget.

The active core catalog shrank from 456,440 to 400,747 bytes in Russian and from 320,162 to 280,033 in English. Twelve feature catalogs now load separately per language, up from five. The passport, warranty panel and cost simulator load on demand.

Minified App CSS dropped from 289,361 to 241,361 bytes (38.58 kB gzip). The target of 40 kB before compression remains open. All emitted CSS together dropped from 828,847 to 794,749 bytes. The source tree still contains 127 stylesheets, including shared tokens and component styles.

## Phase 2 verification

The primary dock and rail now use Base UI tabs. Sheet state stays outside the memoized tab list. The layout module loads separately for shared Motion indicators. The production gzip sizes are 1,106 bytes for the entry, 10,948 for SessionGate and 122,765 for App.

Each cell compares phase 1 (`fb221b99`) → phase 2, with cold / repeat results per build. Each series used eight pairs per mode. The first two columns report p75 milliseconds. The last counts Expenses tab frame intervals over 25 ms.

| Mode | Garage | Amount field | Slow intervals |
| --- | ---: | ---: | ---: |
| Browser | 648.0 / 278.1 → 669.6 / 284.0 | 86.7 / 83.3 → 84.0 / 88.6 | 5 / 0 → 3 / 0 |
| PWA | 644.6 / 164.9 → 657.3 / 179.0 | 82.6 / 60.5 → 89.6 / 64.7 | 2 / 0 → 1 / 0 |
| Mini App | 794.1 / 315.7 → 817.0 / 327.7 | 83.1 / 80.3 → 90.0 / 85.6 | 2 / 0 → 1 / 0 |

The tab frame check passed in all six scenarios. The performance gate still fails. Amount entry exceeded budget across both builds in every scenario. Cold Mini App readiness exceeded 740 ms on both builds. Repeat browser readiness went from 278.1 to 284 ms against a 280 ms target. Keep the existing budgets for subsequent work.

## Phase 0 verification

The production build after the glass control changes passed all three gzip budgets. The entry uses 1,108 bytes, SessionGate 10,937 and App 126,707. WebKit and Chromium requested a single AVIF for the test BMW. The active catalog stayed available on the first offline reload for both languages.

Compared with the pre-migration build, the two initial catalogs previously used 845,172 uncompressed bytes in total. The Russian core and its import facade use 456,492 bytes, saving 388,680 bytes. The English pair uses 320,214 bytes. Including the rest of the migrated frontend, cold browser JavaScript under `/assets/` at p75 fell from 1,799,999 to 1,708,637 uncompressed bytes (548.2 to 523.4 kB compressed). The net reduction of 91,362 bytes falls short of the projected 370–496 kB for the entire startup payload.

The same harness ran eight cold and repeat pairs for each mode. The table shows p75 in milliseconds and total slow Expenses tab intervals, in cold / repeat order.

| Mode | Garage | Amount field | Slow intervals |
| --- | ---: | ---: | ---: |
| Browser | 643.5 / 274.1 | 87.1 / 89.7 | 3 / 1 |
| PWA | 648.9 / 168.5 | 86.2 / 63.9 | 5 / 0 |
| Mini App | 772.9 / 319.7 | 83.0 / 84.4 | 0 / 0 |

The performance gate still fails for amount entry in every scenario, Mini App cold readiness and slow tab intervals on both browser launches and cold PWA launch. The measurements below describe the earlier migration build.

## React UI migration

Each row compares the local production build immediately before the headless migration with the migrated build. Both include the earlier mobile UI changes. The harness collected eight cold and warm pairs per mode at 390 × 844 with 3× CPU throttling. Some local tests overlapped with sampling, so use these numbers as a diagnostic comparison. The acceptance thresholds above remain unchanged.

| Mode | Launch | Ready p75, ms | Amount p75, ms | Confirmation p75, ms | Journal p75, ms | Slow tab intervals |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Browser | cold | 655.2 → 666.2 | 63.3 → 93.8 | 27.6 → 58.7 | 401.9 → 420.6 | 1 → 5 |
| Browser | warm | 282.3 → 281.3 | 62.1 → 94.4 | 27.1 → 65.5 | 402.5 → 420.6 | 0 → 1 |
| PWA | cold | 594.6 → 649 | 65.1 → 92.8 | 26.2 → 56.2 | 398.3 → 416 | 0 → 4 |
| PWA | warm | 160.1 → 174.9 | 48 → 64.7 | 22 → 55 | 388.1 → 401.8 | 0 → 0 |
| Mini App | cold | 821.6 → 787 | 63.1 → 90.3 | 27 → 58 | 400 → 418 | 0 → 1 |
| Mini App | warm | 328.8 → 341.8 | 63.4 → 92 | 26.7 → 58.3 | 400.7 → 425.5 | 0 → 4 |

The cold browser fetched 548.2 → 523.2 kB of compressed JavaScript and 67.0 → 61.7 kB of compressed CSS before readiness. The three gzip budgets passed at 1,106 bytes for the entry, 10,935 for SessionGate and 126,621 for App. The main App stylesheet fell from 348,597 to 290,443 uncompressed bytes. The 40 kB target remains open.

The performance gate failed. In particular, opening the amount field exceeded its budget. The active language loads before translated module constants are evaluated. The core includes 6,465 messages per language and another 525 load with optional screens. The app now prepares Sonner while the sheet is open so the first saved expense can display confirmation without waiting for the initial notification import.

## Monochrome workspace

Each cell shows `dev` at `1a7127d` → Phase 6 at `96328dc` → optimized build. Each build ran eight cold and repeat pairs per mode on an Apple M4 Pro running macOS 27.3 with the same harness, 3× CPU throttle and proxy settings. Journal time starts when the save response ends. Slow intervals are totals across eight Expenses tab switches per row.

| Launch | Garage p75 (ms) | Amount p75 (ms) | Journal p75 (ms) | Tab intervals >25 ms |
| --- | ---: | ---: | ---: | ---: |
| Browser · cold | 1128.5 → 824.1 → 622.6 | 75.7 → 62.1 → 58.2 | 91.3 → 139.8 → 83.2 | 0 → 1 → 0 |
| Browser · repeat | 299.9 → 279.5 → 262.8 | 74.7 → 61.8 → 60.1 | 96.8 → 116.7 → 90.8 | 0 → 0 → 0 |
| PWA · cold | 1097.4 → 781.5 → 541.9 | 79.4 → 63.8 → 58.5 | 94.2 → 135.3 → 74.8 | 0 → 0 → 0 |
| PWA · repeat | 159.4 → 142.4 → 144.0 | 45.8 → 44.1 → 43.6 | 61.5 → 85.4 → 65.7 | 0 → 0 → 0 |
| Mini App · cold | 1408.4 → 799.5 → 709.3 | 70.3 → 61.2 → 60.4 | 91.2 → 111.3 → 78.9 | 0 → 0 → 0 |
| Mini App · repeat | 358.5 → 334.6 → 335.0 | 70.3 → 60.4 → 58.2 | 79.2 → 113.2 → 72.7 | 0 → 0 → 0 |

All six scenarios passed the existing gate. Cold readiness and journal latency improved beyond the larger IQR in every mode compared with `96328dc`. The journal also improved on repeat launches. The 4.2 ms difference from dev on repeat PWA journal navigation is within the measured spread. The cold PWA amount field has only 1.5 ms of headroom. A separate 4× CPU diagnostic recorded zero slow intervals on tab selection and sheet opening.

The main HTML preloads static garage assets while session verification runs. This also downloads garage code for signed-out visitors. The Parts entry uses shared modules without importing the garage or session gate. Compressed JavaScript requested before cold readiness fell from 558.5 to 552.1 KB. Success feedback uses CSS so it does not mount Motion components while the expense list refreshes. Templates load when expanded.

In a separate shared 5 Mbps comparison (four cold launches per mode), garage p75 fell from 1,504.3 to 1,390.4 ms in browser and from 1,575.7 to 1,500.8 ms in Mini App versus `96328dc`. These timings use the shared-link profile and are separate from the gate.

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
