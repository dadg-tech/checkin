# Check-in web design system

Use the same semantic tokens in the garage, legacy tools, sign-in, admin and Parts. Define them in [tokens.css](../web/src/styles/tokens.css). Check the compact dock below 768 px and the wide sidebar from 768 px. Keep the same actions reachable by keyboard in both layouts.

## Screen styles and loading

Use Tailwind v4 utilities with the shared tokens for spacing, layout and typography. Keep component selectors, compact overrides and interaction states together in the owning screen's stylesheet. A lazy stylesheet loads after the shell and stays loaded across tab changes. Scope its rules to the screen and check both first entry and return navigation.

Keep Recharts behind the lazy plot imports in ExpenseTrend and FuelTrend. Render the text summary while the chart loads. The Telegram WebApp bridge handles launch immediately. The SDK loads only inside a Telegram WebView and takes over supported controls after mounting.

## Surfaces and text

| Role | Tokens | Light | Dark |
| --- | --- | --- | --- |
| Page | `--bg` | #FFFFFF | #000000 |
| Card | `--surface-1` | #FAFBFD | #13171D |
| Sheet | `--surface-sheet` | #FFFFFF | #161B21 |
| Group and press | `--surface-2`, `--surface-3` | #EFF3F7, #E5EBF2 | #1C222A, #282F38 |
| Text | `--ink-1`, `--ink-2`, `--ink-3` | Near black to slate gray | Near white to slate gray |
| Navigation | `--brand` with `--on-accent` | #225783 with white | #A2D4FF with near-black |
| Active tab | `--brand` on `--brand-soft` | Deep blue on ice blue | Sky blue on navy |
| Vehicle panel | `--porcelain` on `--graphite` | #F4F8FD on #111B29 | #F4F8FD on #111B29 |
| Sign-in and primary actions | `--primary-action`, `--sky` | Graphite with porcelain | Sky blue with graphite |
| Inverted controls | `--accent` with `--on-accent` | #0A0A0A on the button, white label | #FAFAFA on the button, near-black label |

Use `--line` for hairlines, `--line-strong` for separators and `--focus-ring` for keyboard focus. Choose `--elev-0` for flat content, `--elev-1` for cards, `--elev-2` for floating controls and `--elev-3` for sheets. Dark cards use an edge for separation. Keep glass neutral with `--glass-fill`, `--glass-border` and `--glass-blur`. Provide an opaque surface under reduced transparency.

- Use the original BMW silhouette and checkmark from `/icons/icon-192.png` for the app mark. Keep the artwork in its original colors. Use blue for the active tab and controls. Keep the car preview next to the mileage and open the full image on demand. Pair danger, warning and success colors with a label or icon. Keep category swatches, totals and chart grids on their domain tokens.
- Keep swipes local to the vehicle card, expanded photo, journal rows, expense chart and dismissible overlays. Preserve vertical scrolling, accessible tap alternatives and keyboard controls. Previewing the chart must not change the selected reporting month.
- Use the local variable Manrope family for headings, text and amounts. The Cyrillic, Latin and ruble subsets share the same weight range and ship with the existing Manrope license.
- Use [Icon](../web/src/ui/Icon.tsx) for shared symbols. It combines Phosphor with the original vehicle and navigation artwork. Render navigation at 24 px. When introducing another weight, update the [build filter](../web/scripts/phosphor.ts) and its tests so the production icon matches development.
- Use the 4 px spacing scale, role-based text and radius tokens, tabular numerals for changing amounts and a minimum 44 px touch target. Test long translations and enlarged text.
- Avoid literal component colors, retired aliases and custom shadows. Run `npm run lint:colors` from `web/`. Preview proposed substitutions with `node scripts/migrate-tokens.ts --diff` and review each change before using `--write`.
- Keep print and exported share cards independent of screen appearance.

## Choosing a control

Start with [the shared UI components](../web/src/ui/). The [Tailwind entry point](../web/src/ui/theme.css) imports the [shared utilities](../web/src/styles/utilities.css). Use `@reference` to access those utilities from a lazy screen and `@apply` for stateful or scoped rules. Keep safe-area calculations, complex selectors and keyframes in the owning stylesheet. The utilities layer omits Preflight so global resets and existing form styles stay in effect. When replacing a selector, check whether an unlayered rule still overrides the utility. Run `npm run check:bundle` after a production build to catch uncompiled directives. The standalone MCP widget compiles its own utilities during `npm run build:mcp`.

| Interaction | Component | Ownership |
| --- | --- | --- |
| Navigate between panels | `Tabs` | Base UI manages focus, wrapping and keyboard navigation for the dock, sidebar and service sections. The router owns the primary panel. A long press opens quick actions without selecting the tab. |
| Choose one value | `ChoiceGroup`, `Select` or `Menu` | Use the group for short visible presets, the select for a field and the radio menu for appearance. |
| Change a setting | `ProfileSwitch`, `Checkbox`, `Disclosure` | Keep the label and control together. A pending preference update preserves the focused row. |
| Open a panel | `Sheet`, `Dialog`, `AlertDialog`, `Popover` | Vaul handles standard grip gestures. Use the shared use-gesture binding for interrupted entrances, resizing, top panels, custom drag regions and reduced motion. The workspace owns the viewport, navigation and dismissal order. Escape closes the innermost open control first. |
| Find an action | `CommandSearch` | cmdk handles keyboard selection. The application ranks results and scopes recent actions to the user and vehicle. |
| Pick a date | `DatePicker` | Load the segmented input and React Aria calendar together when the form opens. |
| Browse long histories | `VirtualRows` | Use stable record IDs. TanStack Virtual measures visible entries and keeps the focused opener mounted. Apply content visibility only to rows without a virtual index. |
| Confirm a save | `WorkspaceToast` | The car's feedback store owns undo and timeout state. Sonner displays one glass pill per workspace. Keep car data and actions outside its global history. |
| Display changing values | `AnimatedMoney`, `AnimatedOdometer`, `AnimatedClock` | Use [Number](../web/src/ui/Number.tsx) for rolling digits. Keep prose summaries and expired timers as plain text. |

Use `GlassSurface` on floating controls and sheets. The dock can add SVG refraction in Chromium. Check the blur fallback in WebKit and opaque surfaces with reduced transparency.

## Theme and browser chrome

The stored preference is light, dark or system. A missing preference selects light. System follows Telegram when available, then the OS. Use [useThemeEffect](../web/src/app/useAppEnvironment.ts) to keep the root, browser theme metadata and Telegram chrome synchronized. Explicit preferences set both theme-color entries. Browser system mode preserves their respective media colors.

## Motion

Use [the shared presets](../web/src/lib/motion/presets.ts) through the workspace motion provider. The provider waits two animation frames to load features. LazyMotion uses domAnimation for basic effects and loads domMax separately for shared layout indicators. Keep the static control functional before loading and on failure. Guest and Parts use CSS transitions.

| Preset | Use |
| --- | --- |
| `snappy` | Selected tab and segmented-control pills |
| `sheet` | Gesture release and snap-back, preserving velocity |
| `gentle` | Default transitions and animated amounts |
| `bouncy` | Brief icon, recording and success feedback |

Delegate pointer tracking and velocity to `@use-gesture/react`. Keep drag thresholds, edge protection and permission checks in the application. Motion Mini animates transitions between openers and portalled sheets. Before Motion loads, use the same frames through the Web Animations API.

Prefer transforms and opacity. The dock and sidebar use the same Motion layout ID for their selected pill. Keep the button and glyph mounted while Motion loads. Expense category pills use equal grid tracks, so keep their column count and gap in sync with the CSS. Avoid tweening dimensions or shadows. Use the duration tokens for press (100 ms), state (160 ms), tab (220 ms), entry (250 ms) and sheet (320 ms). Apply the theme to all surfaces and browser chrome at once. Only the toggle icon and selection indicator move.

Stagger only the first eight mounted rows. Do not replay on refetch. Expose the final formatted amount to assistive technology throughout a ticker animation. Preserve focus return, Escape, swipe dismissal and Telegram Back. Use selection haptics on tab change, light on record and success after a confirmed save.

### Reduced motion

Respect live changes to `prefers-reduced-motion`. Skip the feature import on reduced launch, use `MotionConfig reducedMotion="user"` and guard imperative animations with `prefersReducedMotion()`. CSS duration tokens become zero. Gate shimmer and entrances on `no-preference`. Switch themes immediately, keep navigation transforms at `none` and preserve gesture thresholds without moving the panel.

## Verification

Follow the [visual and performance checks](../web/PERFORMANCE.md#visual-check). Test normal and reduced motion, both themes, 320 px and 1440 px, and a real Telegram WebView before release. Check safe areas and browser chrome on an installed iOS PWA.
