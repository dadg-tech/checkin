---
name: Check-in
description: Car-first digital twin and self-hosted smart garage with graphite showroom framing, porcelain data clarity, and optical glass chrome.
colors:
  bavarian-steel: "#225783"
  bavarian-steel-deep: "#163d60"
  sky-instrument: "#a2d4ff"
  cobalt-signal: "#0064d7"
  bavarian-wash: "#e0efff"
  bavarian-wash-dark: "#1b334b"
  graphite-showroom: "#111b29"
  porcelain-ice: "#f4f8fd"
  canvas-light: "#ffffff"
  canvas-dark: "#000000"
  surface-alabaster: "#fafbfd"
  surface-mist: "#eff3f7"
  surface-frost: "#e5ebf2"
  surface-carbon: "#13171d"
  surface-slate: "#1c222a"
  surface-graphite: "#282f38"
  surface-sheet-dark: "#161b21"
  ink-obsidian: "#0a0a0a"
  ink-steel: "#49596a"
  ink-muted: "#5b6773"
  ink-snow: "#fafafa"
  ink-silver: "#b6bfcb"
  ink-ash: "#98a4b4"
  signal-danger: "#c8231b"
  signal-danger-dark: "#ff6b63"
  signal-success: "#14783a"
  signal-success-dark: "#4ade80"
  signal-warning: "#a35200"
  signal-warning-dark: "#fbbf24"
  cat-service: "#69558f"
  cat-wash: "#266a61"
  cat-parking: "#965023"
  cat-insurance: "#595f36"
  cat-tires: "#923b55"
typography:
  display:
    fontFamily: "-apple-system, BlinkMacSystemFont, system-ui, Manrope, sans-serif"
    fontSize: "2.125rem"
    fontWeight: 700
    lineHeight: 1.16
    letterSpacing: "-0.024em"
    fontFeature: "'tnum' 1"
  heading:
    fontFamily: "-apple-system, BlinkMacSystemFont, system-ui, Manrope, sans-serif"
    fontSize: "1.75rem"
    fontWeight: 700
    lineHeight: 1.16
    letterSpacing: "-0.024em"
  title:
    fontFamily: "-apple-system, BlinkMacSystemFont, system-ui, Manrope, sans-serif"
    fontSize: "1.25rem"
    fontWeight: 620
    lineHeight: 1.16
    letterSpacing: "-0.024em"
  body:
    fontFamily: "-apple-system, BlinkMacSystemFont, system-ui, Manrope, sans-serif"
    fontSize: "1rem"
    fontWeight: 400
    lineHeight: 1.4
  row:
    fontFamily: "-apple-system, BlinkMacSystemFont, system-ui, Manrope, sans-serif"
    fontSize: "0.9375rem"
    fontWeight: 550
    lineHeight: 1.4
  label:
    fontFamily: "-apple-system, BlinkMacSystemFont, system-ui, Manrope, sans-serif"
    fontSize: "0.875rem"
    fontWeight: 550
    lineHeight: 1.4
  meta:
    fontFamily: "-apple-system, BlinkMacSystemFont, system-ui, Manrope, sans-serif"
    fontSize: "0.8125rem"
    fontWeight: 500
    lineHeight: 1.35
  caption:
    fontFamily: "-apple-system, BlinkMacSystemFont, system-ui, Manrope, sans-serif"
    fontSize: "0.75rem"
    fontWeight: 500
    lineHeight: 1.35
rounded:
  xs: "8px"
  selection: "9px"
  small: "12px"
  control: "16px"
  group: "20px"
  card: "24px"
  xl: "28px"
  sheet: "30px"
  pill: "999px"
spacing:
  space-1: "4px"
  space-2: "8px"
  space-3: "12px"
  space-4: "16px"
  space-5: "20px"
  space-6: "24px"
  space-7: "28px"
  space-8: "32px"
  tap-size: "44px"
components:
  button-primary:
    backgroundColor: "{colors.graphite-showroom}"
    textColor: "{colors.porcelain-ice}"
    typography: "{typography.label}"
    rounded: "{rounded.control}"
    padding: "12px 20px"
    height: "44px"
  button-primary-dark:
    backgroundColor: "{colors.sky-instrument}"
    textColor: "{colors.graphite-showroom}"
    typography: "{typography.label}"
    rounded: "{rounded.control}"
    padding: "12px 20px"
    height: "44px"
  button-accent:
    backgroundColor: "{colors.ink-obsidian}"
    textColor: "{colors.canvas-light}"
    typography: "{typography.label}"
    rounded: "{rounded.pill}"
    padding: "10px 18px"
    height: "44px"
  button-glass:
    backgroundColor: "{colors.surface-alabaster}"
    textColor: "{colors.ink-obsidian}"
    typography: "{typography.label}"
    rounded: "{rounded.pill}"
    padding: "10px 16px"
    height: "44px"
  input-field:
    backgroundColor: "{colors.surface-mist}"
    textColor: "{colors.ink-obsidian}"
    typography: "{typography.body}"
    rounded: "{rounded.small}"
    padding: "10px 14px"
    height: "44px"
  choice-pill:
    backgroundColor: "{colors.surface-alabaster}"
    textColor: "{colors.ink-obsidian}"
    typography: "{typography.meta}"
    rounded: "{rounded.selection}"
    padding: "8px 12px"
  card-grouped:
    backgroundColor: "{colors.surface-alabaster}"
    textColor: "{colors.ink-obsidian}"
    rounded: "{rounded.group}"
    padding: "16px"
  card-showroom:
    backgroundColor: "{colors.graphite-showroom}"
    textColor: "{colors.porcelain-ice}"
    rounded: "{rounded.card}"
    padding: "20px"
  nav-dock:
    backgroundColor: "{colors.surface-alabaster}"
    textColor: "{colors.bavarian-steel}"
    rounded: "{rounded.pill}"
    padding: "6px"
---

# Design System: Check-in

## Overview

**Creative North Star: "The Private Showroom"**

Check-in treats a personal vehicle like an engineered instrument in a quiet, private showroom. The vehicle panel sits on a deep graphite stage while every financial ledger, odometer reading, and service schedule breathes on crisp porcelain-white or true-black surfaces. Nothing competes with the car or the numbers: chrome recedes into translucent optical glass, accents stay disciplined to automotive steel blue, and every screen earns its pixels through immediate utility.

The interface adapts fluently between a thumb-first compact layout (below 768 px, tailored for mobile PWA and Telegram Mini App) and a calm wide workspace (from 768 px upward). Rather than mimicking flashy automotive gauges or neon dashboards, Check-in relies on native-feeling spring physics, tabular numerals, and crisp hairline separation so daily expense logging feels instantaneous and twelve-month ownership analysis reads like a precision ledger.

We explicitly reject neon or cyberpunk dashboards, decorative novelty speedometers, heavy muddy drop shadows in dark mode, and loud gradients layered over data.

**Key Characteristics:**
- **Graphite Showroom Stage:** Vehicle identity lives on deep graphite (`#111b29`) with porcelain-ice typography (`#f4f8fd`), anchoring the garage in both light and dark themes.
- **Porcelain & Obsidian Clarity:** Pure white (`#ffffff`) and true black (`#000000`) canvases paired with cool blue-gray neutral steps keep numbers effortlessly scannable.
- **Restrained Optical Glass:** Translucent floating docks, buttons, and sheets carry specular top highlights with automatic opaque fallbacks under reduced transparency.
- **Native-Grade Tactility:** 44 px minimum touch targets, damped spring motion, and full keyboard reachability across compact and wide layouts.

## Colors

A cool, engineering-grade neutral palette anchored by a single steel-blue navigation accent, a permanent graphite vehicle showcase, and muted domain swatches for expense categories.

### Primary
- **Bavarian Steel Blue** (`#225783`, hover `#163d60`, soft wash `#e0efff`): Active navigation, links, focus rings, and fuel category swatch in light mode (`--brand`, `--brand-hover`, `--brand-soft`).
- **Sky Instrument Blue** (`#a2d4ff`, hover `#c3e5ff`, soft wash `#1b334b`): Active navigation, links, and primary action fill in dark mode (`--brand`, `--sky`).
- **Cobalt Signal** (`#0064d7` light / `#64adff` dark): Compact mobile layout navigation accent (`data-layout="compact"`), tuned for iOS/Telegram Mini App clarity.

### Neutral
- **Graphite Showroom** (`#111b29`) & **Porcelain Ice** (`#f4f8fd`): Permanent vehicle showcase panel and primary sign-in/action surface in light mode (`--graphite`, `--porcelain`).
- **Light Surfaces:** Pure white canvas (`#ffffff`, `--bg`), alabaster card (`#fafbfd`, `--surface-1`), mist group track (`#eff3f7`, `--surface-2`), frost press state (`#e5ebf2`, `--surface-3`), and compact iOS grouped backdrop (`#f2f2f7`, `--grouped-bg`).
- **Dark Surfaces:** True black canvas (`#000000`, `--bg`), carbon card (`#13171d`, `--surface-1`), slate group (`#1c222a`, `--surface-2`), graphite press state (`#282f38`, `--surface-3`), and elevated sheet (`#161b21`, `--surface-sheet`).
- **Ink Hierarchy:** Obsidian (`#0a0a0a`) / Snow (`#fafafa`) for primary values (`--ink-1`); Steel (`#49596a`) / Silver (`#b6bfcb`) for secondary labels (`--ink-2`); Muted (`#5b6773`) / Ash (`#98a4b4`) for captions and metadata (`--ink-3`).
- **Inverted Accent Controls:** Obsidian (`#0a0a0a`) with white ink in light mode; Snow (`#fafafa`) with obsidian ink in dark mode (`--accent`, `--on-accent`), used for inverted totals and high-contrast buttons.
- **Hairlines:** Cool slate alpha dividers (`rgb(38 59 82 / 0.12)` light, `rgb(200 222 255 / 0.115)` dark) for `--line`, stepping up to `0.21–0.22` alpha for `--line-strong`.

### Semantic & Domain
- **Signal Danger** (`#c8231b` light / `#ff6b63` dark, soft `#fdecea` / `#381816`): Overdue maintenance, destructive confirmations, and sync failures — always paired with a label or icon.
- **Signal Success** (`#14783a` light / `#4ade80` dark, soft `#e7f6ec` / `#10321d`): Completed services, synced queue states, and healthy status indicators.
- **Signal Warning** (`#a35200` light / `#fbbf24` dark, soft `#fff3e0` / `#35260d`): Upcoming service thresholds, expiring documents, and pending offline items.
- **Category Swatches:** Muted domain colors for charts and ledger tags — Service (`#69558f` / `#c1b2e9`), Wash (`#266a61` / `#87c8bd`), Parking (`#965023` / `#e8b287`), Insurance (`#595f36` / `#c1c48d`), Tires (`#923b55` / `#e599ac`), Fuel (`--brand`), plus Document Shield (`#00857c` / `#54d6c5`) and License (`#6851ce` / `#b3a2ff`).

### Named Rules
**The Showroom Anchor Rule.** Keep the vehicle showcase panel on Graphite Showroom (`#111b29`) with Porcelain Ice (`#f4f8fd`) ink across both light and dark themes so the car remains the calm visual anchor of the garage.

**The No-Literal-Color Rule.** Never hardcode hex or RGB values inside component stylesheets; bind exclusively to semantic tokens in `web/src/styles/tokens.css` and verify with `npm run lint:colors`.

## Typography

**Display / Body / Label-Mono Fonts:** System UI paired with local variable **Manrope** (`-apple-system, BlinkMacSystemFont, system-ui, Manrope, sans-serif`, weight axis 200–800, bundled Latin, Cyrillic, and Ruble subsets with `font-optical-sizing: auto` and `font-kerning: normal`). The pairing delivers crisp native legibility on iOS/macOS while keeping geometric clarity for Russian and English amounts and headings.

### Hierarchy
- **Display** (`700`, `2.125rem` / 34px, `1.16` line-height, `-0.024em` tracking, tabular numerals): Primary odometer totals, hero vehicle KPIs, and top-level monetary summaries (`--text-display`).
- **Heading** (`700`, `1.75rem` / 28px, `1.16` line-height, `-0.024em` tracking): Screen titles and major report headings (`--text-heading`).
- **Title** (`620`, `1.25rem` / 20px, `1.16` line-height, `-0.024em` tracking): Sheet headers, section headers, and card titles (`--text-title`).
- **Body** (`400`, `1rem` / 16px, `1.4` line-height): Prose copy, notes, and form inputs — never below `16px` on `<input>`, `<textarea>`, or `<select>` to prevent iOS Safari auto-zoom (`--text-body`).
- **Row** (`550`, `0.9375rem` / 15px, `1.4` line-height): Grouped list rows, ledger entries, and navigation items (`--text-row`).
- **Label** (`550`, `0.875rem` / 14px, `1.4` line-height): Buttons, field labels, and tab triggers (`--text-label`).
- **Meta & Caption** (`500`, `0.8125rem` / 13px and `0.75rem` / 12px, `1.35` line-height): Timestamps, badges, secondary helper lines, and chart axis labels (`--text-meta`, `--text-caption`).

### Named Rules
**The Tabular Money Rule.** Every changing monetary amount, odometer figure, and timer must use tabular numerals (`font-variant-numeric: tabular-nums`) and `Number` rolling digits where live updates occur, while prose summaries stay plain text.

## Layout

Check-in uses a strict 4 px spatial rhythm (`--space-1` through `--space-8`, from 4 px to 32 px) and a single adaptive breakpoint at **768 px**:

- **Compact Layout (`< 768 px`):** Centered mobile viewport (`max-width: 520px`, with `0.5px` side hairline between `560 px` and `767 px`), `16 px` horizontal page gutter (`12 px` at `<= 360 px`), full safe-area awareness for notches and Telegram Mini App chrome (`--safe-top`, `--safe-bottom`, `--safe-left`, `--safe-right`), and a floating glass bottom dock.
- **Wide Layout (`>= 768 px`):** Persistent left sidebar (`WideSidebar`) paired with a scrollable main stage capped at `1180 px` (`--content-max`). Every action reachable in the compact dock must remain keyboard-reachable in the wide sidebar.
- **Touch & Density:** Every interactive control meets a minimum `44 px` touch target (`--tap-size: 44px`). Long histories use `VirtualRows` (TanStack Virtual) with stable record IDs rather than unbounded DOM lists.
- **Recess Depth:** When a modal sheet opens on mobile, `.app-canvas` subtly scales down (`scale(0.985) translateY(4px)`) with a `16 px` corner radius to signal spatial hierarchy.

## Elevation & Depth

Depth is atmospheric and restrained in light mode, and strictly architectural in dark mode.

- **Light Mode:** Soft, cool-tinted multi-layer shadows lift cards, floating controls, and sheets off the pure white canvas.
- **Dark Mode:** Drop shadows are replaced by crisp `1 px` cool-blue hairline borders (`0 0 0 1px var(--line)`) so dark cards stay sharp without muddy halos.
- **Optical Glass:** Floating docks, glass buttons, and translucent sheets use `GlassSurface` (`blur(22px) saturate(190%) brightness(1.04)` in light mode; `blur(24px) saturate(155%) brightness(0.97)` in dark mode) with an inset top specular edge (`--glass-specular`) and a `1 px` gradient rim mask. Under `prefers-reduced-transparency: reduce`, `prefers-contrast: more`, or `forced-colors: active`, glass automatically falls back to an opaque `--surface-sheet` with `--line-strong`.

**Shadow Vocabulary:**
- **Flat (`--elev-0`):** `none` — inline sections, grouped rows inside cards, and reduced-transparency fallbacks.
- **Low Card (`--elev-1`):** `0 1px 2px rgb(0 0 0 / 0.04), 0 4px 16px -8px rgb(0 0 0 / 0.08)` (dark: `0 0 0 1px var(--line)`) — resting cards and glass buttons.
- **Floating Control (`--elev-2`):** `0 2px 6px rgb(0 0 0 / 0.05), 0 12px 32px -12px rgb(0 0 0 / 0.14)` (dark: `0 0 0 1px var(--line), 0 16px 40px -12px rgb(0 0 0 / 0.8)`) — bottom dock, popovers, toasts, and update notices.
- **Sheet (`--elev-3`):** `0 -8px 40px -8px rgb(0 0 0 / 0.18)` (dark: `0 0 0 1px var(--line)`) — bottom drawers and modal sheets.
- **Showroom Cover (`--elev-cover`):** `0 20px 58px -24px rgb(26 48 76 / 0.31), 0 2px 5px rgb(26 48 76 / 0.05)` (dark: `0 0 0 1px var(--line)`) — hero vehicle panel.
- **Focus Ring (`--focus-ring`):** `0 0 0 2px var(--bg), 0 0 0 4px var(--brand)` — double-ring keyboard focus indicator on all interactive controls.

### Named Rules
**The Crisp Dark Edge Rule.** In dark mode, separate cards and sheets with a `1 px` cool hairline (`var(--line)`) instead of heavy drop shadows, reserving blur shadows strictly for floating overlays (`--elev-2`).

## Shapes

Generous, nested curvature scales smoothly from inner selection pills to outer drawers so concentric radii align naturally:

- **Inner micro-elements:** `8 px` (`--radius-xs`) for small badges and swatches; `9 px` (`--selection-radius`) for active segmented-control pills nested inside a track.
- **Inputs & small containers:** `12 px` (`--radius-small` / `--radius-sm`) for text fields, inline notices, and compact buttons.
- **Standard controls:** `16 px` (`--control-radius` / `--radius-md`) for primary buttons, queue rows, and recessed canvas corners.
- **Grouped cards & sections:** `20 px` (`--radius-group` / `--radius-lg`) for grouped lists and standard content cards.
- **Hero & Showroom panels:** `24 px` (`--card-radius`) for the vehicle showroom card; `28 px` (`--radius-xl`) for large feature surfaces.
- **Sheets & Pills:** `30 px` (`--radius-sheet`) for bottom drawer top corners; `999 px` (`--radius-pill`) for floating docks, glass pills, and inverted action buttons.

Borders stay razor-thin (`0.5 px` to `1 px` using `--line` or `--line-strong`). Never combine thick borders with drop shadows.

## Components

Built on headless accessible primitives (`@base-ui/react`, `vaul`, `cmdk`, `react-aria-components`, `sonner`) styled through `web/src/ui/`. Shared icons come from `web/src/ui/Icon.tsx` (Phosphor + custom vehicle artwork, `24 px` in navigation, stroke `2` wide / `1.8` compact).

### Primary Showroom Button
Confident, architectural primary action anchored to the showroom palette.
- **Shape & Size:** `16 px` radius (`--control-radius`), minimum `44 px` height, `12px 20px` padding.
- **Color Roles:** Graphite Showroom (`#111b29`) fill with Porcelain Ice (`#f4f8fd`) ink in light mode; Sky Instrument Blue (`#a2d4ff`) fill with Graphite Showroom ink in dark mode.
- **States:** Smooth hover darken/brighten, tactile press scale (`0.96` in `100 ms`), `--focus-ring` on `:focus-visible`, reduced opacity when disabled.

### Inverted Accent Button
High-contrast pill for quick-add and primary ledger actions.
- **Shape & Size:** Full pill (`999 px`), minimum `44 px` height, `10px 18px` padding.
- **Color Roles:** `--accent` (`#0a0a0a` light / `#fafafa` dark) with `--on-accent` text.
- **States:** Hover shifts to `--action-hover` (`#262626` light / `#e5e5e5` dark), `--focus-ring` on keyboard focus.

### Glass Button & Floating Dock
Translucent optical chrome that floats over scrolling vehicle content without blocking context.
- **Shape & Size:** Full pill (`999 px`), `44 px` touch targets, `6 px` dock padding, active tab highlighted by `--dock-indicator` and `--brand` ink.
- **Material & States:** `GlassSurface` fill, specular top highlight, radial press sheen at pointer coordinates (`--press-x`, `--press-y`), `scale(0.96)` on active press; long-press opens quick actions without switching tabs.

### Text Input & DatePicker
Clean, zoom-safe form fields engineered for fast one-handed entry.
- **Shape & Size:** `12 px` radius (`--radius-small`), minimum `44 px` height, `10px 14px` padding, font size clamped to `max(16px, var(--text-body))` to prevent iOS Safari zoom.
- **Color Roles:** `--surface-2` fill, `--ink-1` text, `--ink-3` placeholder, `1 px` `--line` border.
- **States:** Focus transitions border to `--brand` with `--focus-ring`; error state uses `--danger` border paired with explicit text message.

### Segmented Choice Group
Compact single-choice control for presets, filters, and appearance modes.
- **Shape & Size:** Outer track in `--selection-track` (`--surface-2`), active pill in `--selection-fill` (`--surface-1` / `#38383a` compact dark) with `9 px` radius (`--selection-radius`) and subtle `--control-shadow`.
- **States:** Keyboard arrow navigation via Base UI, `--focus-ring` on focus-visible.

### Grouped List Card
iOS-inspired grouped rows for settings, ledger items, and service schedules.
- **Shape & Size:** `20 px` outer radius (`--radius-group`), `16 px` internal padding, `0.5 px` `--line` row separators.
- **Color Roles:** `--surface-1` (`#fafbfd` / `#13171d`) in wide layout; `--grouped-row` (`#ffffff` / `#1c1c1e`) over `--grouped-bg` (`#f2f2f7` / `#000000`) in compact layout.
- **States:** Interactive rows shift to `--surface-2` on hover and `--surface-3` on active press; chevron shifts `+3px` on press.

### Vehicle Showroom Panel (Signature Component)
The permanent hero card showcasing the active car, photo preview, current odometer, and health status.
- **Shape & Size:** `24 px` radius (`--card-radius`), `20 px` padding, `--elev-cover` shadow.
- **Color Roles:** Always `--graphite` (`#111b29`) background, `--porcelain` (`#f4f8fd`) primary ink, `--showroom-label` (`#bfd0e1`) secondary labels, `--showroom-line` dividers, and `--showroom-alert` (`#ffc783`) for attention cues.

### Bottom Sheet & Workspace Toast
Interruptible gesture drawers (Vaul + `@use-gesture/react`) and single-pill confirmation toasts (Sonner).
- **Sheet:** `30 px` top radius (`--radius-sheet`), `--surface-sheet` background, `--elev-3` shadow, `--scrim-dialog` backdrop, Escape closes innermost layer first, keyboard-aware bottom safe area (`--sheet-safe-bottom`).
- **Toast:** Single glass pill per workspace with undo action owned by the car feedback store.

## Do's and Don'ts

### Do:
- **Do** bind every surface, text, border, and category color to semantic CSS variables in `web/src/styles/tokens.css` and verify with `npm run lint:colors`.
- **Do** enforce a minimum `44 px` touch target (`--tap-size`) and `16 px` minimum font size on form inputs across mobile and Telegram Mini App viewports.
- **Do** pair every status color (`--danger`, `--warning`, `--success`) with a text label or icon so state is never conveyed by color alone.
- **Do** use tabular numerals (`tabular-nums`) for all monetary totals, fuel volumes, and odometer values.
- **Do** provide opaque `--surface-sheet` fallbacks for `GlassSurface` under `prefers-reduced-transparency: reduce` and zero-duration transitions under `prefers-reduced-motion: reduce`.
- **Do** keep the original BMW silhouette and checkmark app mark (`/icons/icon-192.png`) in its original colors.

### Don't:
- **Don't** introduce neon accents, cyberpunk dark dashboards, or decorative novelty speedometers/gauges.
- **Don't** use heavy muddy drop shadows in dark mode; use `0 0 0 1px var(--line)` hairline separation instead.
- **Don't** layer loud gradients over financial data, charts, or ledger rows.
- **Don't** hardcode literal hex/RGB colors or custom ad-hoc `box-shadow` values in component stylesheets.
- **Don't** break vertical scrolling with horizontal swipes or hide critical actions without accessible tap and keyboard equivalents.
- **Don't** couple print layouts or exported share cards to live screen dark/light theme overrides.
