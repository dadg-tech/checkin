# Check-in web design system

Use the same semantic tokens in the garage, legacy tools, sign-in, admin and Parts. Define them in [tokens.css](../web/src/styles/tokens.css). Check the compact dock below 768 px and the wide sidebar from 768 px. Keep the same actions reachable by keyboard in both layouts.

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
- Keep swipes local to the vehicle card, expanded photo and expense chart. Preserve vertical scrolling, accessible tap alternatives and keyboard controls. Previewing the chart must not change the selected reporting month.
- Use the local variable Manrope family for headings, text and amounts. The Cyrillic, Latin and ruble subsets share the same weight range and ship with the existing Manrope license.
- Draw shared icons on a 24-unit grid. Render navigation at 24 px with a 2 px stroke. Keep small controls simple and use a single tint for details.
- Use the 4 px spacing scale, role-based text and radius tokens, tabular numerals for changing amounts and a minimum 44 px touch target. Test long translations and enlarged text.
- Avoid literal component colors, retired aliases and custom shadows. Run `npm run lint:colors` from `web/`. Preview proposed substitutions with `node scripts/migrate-tokens.mjs --diff` and review each change before using `--write`.
- Keep print and exported share cards independent of screen appearance.

## Theme and browser chrome

The stored preference is light, dark or system. A missing preference selects light. System follows Telegram when available, then the OS. Use [useThemeEffect](../web/src/app/useAppEnvironment.ts) to keep the root, browser theme metadata and Telegram chrome synchronized. Explicit preferences set both theme-color entries. Browser system mode preserves their respective media colors.

## Motion

Use [the shared presets](../web/src/lib/motion/presets.ts) through the workspace motion provider. The provider waits two animation frames to load features. Keep the static control functional before loading and on failure. Guest and Parts use CSS transitions.

| Preset | Use |
| --- | --- |
| `snappy` | Selected tab and segmented-control pills |
| `sheet` | Gesture release and snap-back, preserving velocity |
| `gentle` | Default transitions and animated amounts |
| `bouncy` | Brief icon, recording and success feedback |

Prefer transforms and opacity. Use a shared layout ID for sidebar selection. The compact dock and expense categories use equal grid tracks, so their pills translate by whole cells without reading layout. Keep the column count and gap in sync with the CSS. Avoid tweening dimensions or shadows. Use the duration tokens for press (100 ms), state (160 ms), tab (220 ms), entry (250 ms) and sheet (320 ms). Apply the theme to all surfaces and browser chrome at once. Only the toggle icon and selection indicator move.

Stagger only the first eight mounted rows. Do not replay on refetch. Expose the final formatted amount to assistive technology throughout a ticker animation. Preserve focus return, Escape, swipe dismissal and Telegram Back. Use selection haptics on tab change, light on record and success after a confirmed save.

### Reduced motion

Respect live changes to `prefers-reduced-motion`. Skip the feature import on reduced launch, use `MotionConfig reducedMotion="user"` and guard imperative animations with `prefersReducedMotion()`. CSS duration tokens become zero. Gate shimmer and entrances on `no-preference`. Switch themes immediately, keep navigation transforms at `none` and preserve gesture thresholds without moving the panel.

## Verification

Follow the [visual and performance checks](../web/PERFORMANCE.md#visual-check). Test normal and reduced motion, both themes, 320 px and 1440 px, and a real Telegram WebView before release. Check safe areas and browser chrome on an installed iOS PWA.
