# NutriLens AI — Design System (`DESIGN.md`)

## 1. Visual Direction: Celadon Plate (青瓷餐盤)
NutriLens AI adopts a calm, tactile **celadon glaze & warm porcelain** visual language designed to feel like a quiet dining journal rather than a clinical tracker or generic SaaS dashboard.
- **No AI slop**: Zero purple/indigo neon gradients, zero glowing blobs, zero UI emojis (all iconography uses the inline stroke SVG sprite `#i-*`), zero `!`/`！` exclamation marks in UI copy, zero `animate-pulse` or `transition-all`.
- **Single-source theme tokens**: [`src/theme.js`](src/theme.js) is the canonical palette & font definition shared by Tailwind (`src/tailwind.config.js`), plain CSS (`src/css/app.css`), inline SVG charts (`src/js/chart.js`), and 1080 px Canvas share cards (`src/js/share.js`).

## 2. Color Palette
All hex values in CSS, JS, and Canvas must match `src/theme.js`:

| Role | Tailwind Token | Light Hex | Dark Hex | Usage |
| :--- | :--- | :---: | :---: | :--- |
| Page Ground | `slate-50` / `night-base` | `#EDF1EE` | `#121A17` | App canvas & PWA theme/background |
| Card Surface | `white` / `night-card` | `#FFFFFF` | `#1A2420` | Primary `.card` & `.modal-panel` surfaces |
| Subtle Panel | `slate-50` / `night-panel` | `#EDF1EE` | `#212D28` | Secondary `.panel` & input surfaces |
| Track / Border | `slate-200` / `night-border` | `#D0DAD4` | `#2E3C36` | Dividers, slider tracks, card hairlines |
| Primary Ink | `slate-900` / `slate-100` | `#1E2B27` | `#E1E8E3` | Headings, values, primary copy |
| Muted Ink | `slate-500` / `night-muted` | `#5B6C65` | `#9AABA3` | Captions, placeholders (WCAG AA `>= 4.5:1`) |
| Celadon Accent | `emerald-600` / `emerald-400` | `#3F6E5E` | `#76AE98` | Primary accent, active highlights, focus rings (`#33594C` / `#76AE98`) |
| Protein Ink | `rose-600` / `rose-300` | `#9C4330` | `#DD917A` | Terracotta brick — Protein (P) & destructive actions |
| Carbs / Warn Ink | `amber-700` / `amber-400` | `#80571B` | `#D2A23F` | Warm ochre — Carbs (C) & gentle cautions |
| Fat Ink | `sky-600` / `sky-300` | `#33678B` | `#86AECF` | Muted indigo-blue — Fat (F); dark mode MUST use `sky-300` (`>= 4.5:1`) |

## 3. Typography & CJK Craft
- **Font family**: `'LXGW WenKai TC', 'PingFang TC', 'Noto Sans TC', system-ui, sans-serif` everywhere (including `.mono`, paired with `font-variant-numeric: tabular-nums` and `font-synthesis: none`). Cached offline by `src/sw.js`.
- **Weights**: Regular (`400`) and Bold (`700`) only — never `font-extrabold` or Canvas `800`.
- **Text wrapping**: `h1–h4` use `text-wrap: balance`; body paragraphs use `text-wrap: pretty`; body sets `line-height: 1.6` and `line-break: strict`.
- **Minimum font size**: Body & labels `>= 12px` (`text-xs`); never `text-[10px]`. Mobile form controls stay `>= 16px` (`text-base sm:text-sm`, enforced by `@media (pointer: coarse)`) to prevent iOS Safari focus zoom.
- **Localized separators & punctuation**:
  - Use `fmtSep()` (`'・'` in `zh`, `' · '` in `en`) for localized prose separators; reserve spaced ASCII `' · '` for pure Latin/numeric tokens (`gemini-4-neon · medium`, `P 30 g · C 50 g · F 15 g`).
  - Use `fmtShortDate()` (`MM/DD` in `zh-TW`, `Oct 31` in `en-US`).
  - Placeholders end with `…` (e.g., `備註（例：飲料沒喝、飯在下層）…`).

## 4. Layout, Components & Modals
- **Surface depth cap**: Maximum **2 nested bordered surfaces** (`card` → inner item/tile). Never wrap bordered buttons inside a second bordered card inside `.card` or `.modal-panel`.
- **Component classes** (`@layer components` in `src/index.html`):
  - `.card`, `.panel`, `.field`, `.btn`, `.btn-primary`, `.btn-outline`, `.btn-soft`, `.icon-btn`
  - `.modal`, `.modal-panel`, `.modal-header`, `.modal-footer` (sticky bottom with `env(safe-area-inset-bottom)`)
  - `.tab-btn`, `.range-btn`, `.seg-pill`, `.toggle-pill` — state transitions MUST toggle `aria-pressed` / `aria-selected` rather than overwriting `className` in JS.
  - `.focus-ring` / `.focus-ring-panel` — standardized keyboard focus rings.
- **Progressive disclosure**: Secondary settings (goal calculator advanced options, API model override, QA/developer diagnostics in `dataPanel-advanced`) stay tucked behind `<details>` disclosures with `chev transition-transform`.

## 5. Interaction, Motion & Accessibility (WCAG 2.1 AA)
- **Touch targets**: Every interactive button, icon button, pill, and checkbox label MUST be `>= 44×44 px` on mobile (`min-h-[44px] sm:min-h-[36px]` or `w-11 h-11 sm:w-9 sm:h-9`).
- **Pointer/gesture parity (WCAG 2.5.1)**: Every swipe or long-press action MUST have a visible single-tap equivalent on touch devices (e.g., `.meal-swipe-more` visible on mobile, `favorites` edit button in Data modal, `#photoZoomBtn` + keyboard `Enter`/`Space` on `#photoImg`).
- **Dialogs & Back stack**: Every dialog/overlay (`modal`, `onboarding`, `keyGuide`, `cloudOverlay`) uses `dialogA11y` focus trapping, `aria-modal="true"`, `aria-labelledby`, Escape dismissal, Android Back `overlayBack` stack, and `scrollLock`.
- **Motion hygiene**: Animate only GPU-composited properties (`transform`, `opacity`, `colors`); never `transition-all`, bare `transition`, width-animated progress bars (use `transform: scaleX(...)`), or permanent `will-change: transform`. Respect `prefers-reduced-motion: reduce`.
