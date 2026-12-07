# NutriLens AI

Photograph a meal, let Gemini (or Claude in the artifact build) estimate its nutrition, and track daily goals and weight.
Each user on the GitHub Pages build brings their own Gemini API key (stored only in their browser).

## Project layout

NutriLens uses a **zero-bundler single-file inline architecture**: `scripts.json` is the single source of truth for the
16 ordered classic scripts loaded by `index.html` during development and inlined verbatim into `dist/index.html` by `build.mjs`.
Non-photos modules never reference `photos.*` or `photoStore.*` directly; they communicate exclusively through the
`photoHooks` / `registerPhotoHooks(...)` lifecycle bridge defined in `js/config.js`.

| Path | Purpose |
|---|---|
| `index.html` | Markup, head meta, CSP template markers, Tailwind component classes |
| `scripts.json` | Canonical ordered list of the 16 `js/*.js` modules (enforced by `build.mjs` and `checks.test.mjs`) |
| `css/app.css` | Plain CSS that Tailwind utilities do not cover (CJK typography, celadon dark surfaces, SVG chart theme variables, swipe-toast transitions, `content-visibility: auto`) |
| `theme.js` | Celadon glaze & warm porcelain palette (`slate` ink, `emerald` celadon accent, toned `rose`/`amber`/`sky` for P/C/F, semantic `night` dark tokens) and handwritten font `LXGW WenKai TC` |
| `manifest.webmanifest` | PWA manifest (celadon `#EDF1EE` / `#3F6E5E`) copied to standard `dist/` only |
| `images/`, `icons/` | Key-guide screenshots, favicon, flat celadon `icon.svg`, and home-screen icons |
| `build.mjs`, `tailwind.config.js` | Production bundler with required-replacement assertions, `</style` & `</script` escape guards, and `--claude` artifact mode |
| `tools/` | `gen_foods.py` builds `js/foods.js` from `tools/foodref/foodref.json` |

### JavaScript modules (`scripts.json` load order)

| # | File | Responsibility |
|---|---|---|
| 1 | `js/i18n.js` | Bilingual UI strings (`zh` / `en`), one key per line |
| 2 | `js/foods.js` | **332** as-served cooked-food & topping composition rows (generated; every row cites 衛福部 TFND / HPA, 日本食品標準成分表 八訂, or USDA; organized into 8 semantic buckets via `groupedFoodKeys()`) |
| 3 | `js/fat.js` | Pure fat ledger (《NutriLens_脂肪帳本規格》 v9.2): cooking oil absorption (八訂 表 13 / 14), note parsing (`湯沒喝完`, `在家煮沒放油`, `去皮`, 1-char core & `REMOVE` oil guards), context, dish & topping rules, soup oil |
| 4 | `js/config.js` | App constants, `STORAGE_KEYS`, `CONFIG`, `AUTO_MODEL`, pure utilities (`sha256Hex`, `keyHash`, `csvCell`, `fmtNum`), `t()`, and `photoHooks` / `registerPhotoHooks` |
| 5 | `js/storage.js` | `localStorage` wrapper, Claude cloud sync, sanitizers, `db` repository, `keyTierCache`, ordered data migrations (`nutrilens_schema_version` = 3), demo seeding, and JSON/CSV backup I/O |
| 6 | `js/domain.js` | Pure nutrition math (BMR/TDEE/macros, `clampMacrosPer100` non-negative & `<= 100.0` ceiling, `goalsOn`, `sumNutrients`, `movingAverage`, `mealTargets`, `dayStatus`) |
| 7 | `js/precise.js` | Prompt builders (Standard **v8**, Precise **v15**, Suggestions **v6**) with byte-identical `zh`/`en` Implicit Context Caching prefixes, JSON schemas (incl. per-item `labelKcal`), `FOOD_TABLE` matching (`findFoodFor`), and decomposed `combinePrecise` helpers (`resolveItemWeight`, `resolveFoodAndMethod`, `resolveOilAndCoating`, `applyConventionsAndLedger`) |
| 8 | `js/ai.js` | Gemini & Claude clients, Paid/Free tier auto-detection (`probePaidTier`, `pickLatestFreeFlash`, `resolveAnalysisRoute`), Gemini 4 `temperature` omission, interleaved per-slot `buildImageParts` + `MEDIA_RESOLUTION_ULTRA_HIGH` (with HTTP 400 strip fallback), thinking-level fallback, per-key Google Search backoff, `parseJsonText` thought-part filtering, image compression (`downscaleImage`), and 3-stage analysis / suggestion pipelines |
| 9 | `js/chart.js` | Zero-dependency inline SVG weight trend chart (Fritsch-Carlson monotone cubic spline, 7-day moving average, CSS-variable light/dark theming, mouse/touch/keyboard crosshair & tooltip) |
| 10 | `js/ui.js` | Shared `state`, accessible swipe-to-dismiss toasts (touch & mouse drag, timer pause, preserved Undo action), focus-trapping `dialogA11y` / `modal`, `dirtyGuard`, and `confirmTwice` |
| 11 | `js/views.js` | View renderers: dashboard calorie & macro bars, celadon plate rims, meal timeline, favorites bar, scale reference chips, history table, reminder banners, and job queue cards |
| 12 | `js/onboarding.js` | First-run 3-step onboarding flow and illustrated API key setup guide |
| 13 | `js/validation.js` | Multi-mode accuracy validation (`資料管理 → 準確度驗證`) with slot preservation, `#valHasLabel` 1280 px upgrade, re-entrancy guard, and CSV export |
| 14 | `js/suggest.js` | Meal suggestion dialog (`「建議吃什麼」`), place/diet preferences, `resolveJobRoute` routing with round-2 model reuse, and signature-keyed daily cache |
| 15 | `js/app.js` | Orchestration, photo upload & label resolution upgrade (retaining 1280 px label copies in IDB for Retry), CRUD, API & tier settings UI, URL `?date=&tab=` sync, `ACTIONS` table, event delegation, and boot |
| 16 | `js/photos.js` | IndexedDB meal photo store (`nutrilens_photos`), full-screen swipe/zoom photo viewer, 1080 px Canvas share image renderer; registers into `photoHooks` and `ACTIONS` |

## Develop

Open `src/index.html` in a browser (or serve `src/` via a local HTTP server). Tailwind runs from its Play CDN and CSP
remains commented out in source so no build is needed while editing.

## Build and deploy

`src/` is the single source of truth; the repository root holds the built GitHub Pages site. Never hand-edit root build outputs.

- **GitHub Pages (standard build)**:
  ```bash
  cd src && node build.mjs
  ```
  Requires Node.js 18+ (uses a local standalone Tailwind CLI v3.4.17 if present in `src/`, otherwise `npx --yes tailwindcss@3.4.17`).
  Activates the strict `<meta http-equiv="Content-Security-Policy">`, compiles & minifies Tailwind CSS, validates `</style`
  and `</script` escape safety, enforces exact `scripts.json` order, and outputs `src/dist/`.
  Copy **the contents of `src/dist/`** (`index.html`, `manifest.webmanifest`, `images/`, `icons/`) to the repository root.
- **Claude Artifact build**:
  ```bash
  cd src && node build.mjs --claude
  ```
  Outputs `src/dist-claude/index.html` with `<script>window.NUTRILENS_PROVIDER = 'claude';</script>` injected before `</head>`,
  and omits CSP and `manifest.webmanifest` so it runs cleanly inside the Claude artifact runtime on the viewer's own account.

`dist/index.html` is completely self-contained (zero external JS CDNs; CSS and all 16 scripts are inlined), so a browser
never mixes a new page with cached old scripts.

## Tests

All tests live in `src/tests/` and are not part of the built site.

| Command | What it checks |
|---|---|
| `node --test "src/tests/*.test.mjs"` | Full Node.js 18+ test suite (no install required): pure domain & fat ledger (`unit.test.mjs`, `fat.test.mjs`), v14 & v15 accuracy regressions (`v14.test.mjs`, `v15.test.mjs`), inline SVG weight chart (`chart.test.mjs`), nutrition-label & Gemini tier auto-routing (`routing.test.mjs`), IndexedDB photos & sharing (`photos.test.mjs`), Claude artifact runtime (`claude.test.mjs`), module decoupling & hardened `build.mjs` assertions (`arch.test.mjs`), and static + root-bundle sync checks (`checks.test.mjs`). |
| `cd src && node tests/lint.mjs` | ESLint over all 16 scripts from `scripts.json` concatenated in shared global scope. Needs `npm i eslint globals` and `NODE_PATH` pointing at that `node_modules`. |
| `cd src && node build.mjs && node tests/e2e/smoke.mjs` | End-to-end tests on the built standard page (`dist/index.html`) in Chromium with mocked Gemini responses (requires Playwright). |
| `cd src && node build.mjs --claude && node tests/e2e/claude-smoke.mjs` | End-to-end tests on the built Claude artifact page (`dist-claude/index.html`). |

`src/tests/load.mjs` evaluates each script in `src/scripts.json` sequentially with `vm.runInContext(code, ctx, { filename })`
to mirror real browser multi-`<script>` execution semantics. Any top-level binding is accessible via `app.get('name')`;
compare cross-realm objects with `plain(...)` (`JSON.parse(JSON.stringify(...))`).

## Analysis modes & smart model routing

- **Precise (default)** — prompt **v15**, up to 3 requests. The model identifies foods, cooking method and portion
  (from container, area and thickness); composition comes from `js/foods.js` (**332** as-served foods and toppings in
  8 semantic buckets via `groupedFoodKeys()`, citing 衛福部 TFND / HPA, 日本食品標準成分表 八訂, and USDA) when food and
  method match (`findFoodFor` handles units, Chinese numerals, drink sweetness, cooking prefixes, plain-veg stir-fry
  fallback, and liquid-whey / skinless `meat_fat` negative guards), otherwise from the model;
  oil is added from measured absorption rates only when the value excludes it (`#29` guard without an upper cliff,
  flagging `oilAnomaly` on huge excess). All three prompts place `replyLangLine` at the tail so the static rules +
  catalog prefix stays byte-identical across `zh` and `en` for Gemini Implicit Context Caching.
  - **Stage 2 weight cross-checks & `<locked_scale_anchors>`**: uses a 2:1 weighted average with `gemini-4-hydrogen`
    (`low` thinking, `paidWeightModels`) when Stage 1 runs on a paid Gemini 4 model, or the outlier-filtered median of
    the main estimate and two Flash-Lite re-estimates for free Flash. Stage 2 skips when there are no photos or every
    item is `fromLabel: true`; on mixed meals it evaluates ONLY unlabeled items while passing `fromLabel` items in
    `<locked_scale_anchors>` as real-world scale references and remapping votes back to original indices. Single items
    cap at 3000 g (`weightCapped`), and large Stage 2 peer disagreements (`>= 2.0×`, including `> 3×` rejected outliers)
    flag `weightDisagreed` + `uncertain` with localized UI warnings.
  - **Multi-package `labelKcal`, high-fiber preservation & `scaleToPackage`**: visible nutrition labels set
    `fromLabel: true` and per-item `labelKcal` (direct `每 100 公克 / 每 100 毫升` read, `4P+4C+9F` self-check, `kJ / 4.184`).
    `resolveLabelKcal` preserves printed calories within `0.70–1.08×` Atwater without distorting net weight or protein
    (linearly scaled on portion edits) and flags mismatches outside that band. `scaleToPackage` skips `fromLabel` items
    entirely (isolating multi-package photos via `packageKcal = 0`) and scales only composite packaged `model`/`published`/
    `convention` items (preserving proportional `fatRange`, coatings, and toppings) within a 0.5–1.8 factor guard.
- **Fat ledger (precise v15, `js/fat.js` + `js/precise.js`, spec 《NutriLens_脂肪帳本規格》 v9.2)** — every gram of fat is
  filed as food (A), topping (B), cooking oil (C) or soup / sauce (D) and displayed beneath the total with a plausible fat range.
  Cooking oil uses measured uptake per 100 g AS SERVED from 日本食品標準成分表 八訂 表 13 (C column) / 表 14 (`OIL_STATS`).
  User notes (`沒放油` / `在家煮沒放油` / `少油` / `乾煎` / `去皮` / `湯沒喝完` vs `湯沒喝` / `半糖`), dining context,
  `DISH_RULES`, `TOPPING_RULES`, `COUNT_EGG` (overridden by explicit note grams), and floating soup oil (`soupOil`,
  capped at 35% of served weight with 85%/95% mass-balance ceilings in `nutrientsAt`) are applied deterministically in code.
- **Standard** — prompt **v8**, 1 request (`NUTRITION_TASK` enables Google Search and enforces the non-minimal thinking floor).
- **Gemini 4 API modernization, slots & photo compression (`CONFIG.image`)** — Gemini 4 and 3.6+ omit deprecated `temperature`
  while 2.5–3.5 retain `0.2`. `buildImageParts` interleaves accurate per-slot labels (preserving original slot indices when
  slot 1 is deleted) and attaches per-part `MEDIA_RESOLUTION_ULTRA_HIGH` on Gemini 3/4 label/slot-2 images (with automatic
  HTTP 400 strip-and-retry fallback; never sent to Gemini 2.5 or Claude). `parseJsonText` skips `thought: true` parts and
  diagnoses `MAX_TOKENS`/`SAFETY`. General meal photos are sent at **1024 px** (JPEG 0.85); slot 3 and photos with
  「圖中有營養成分標示」 (`#hasNutritionLabel`) are sent at **1280 px** and retained at 1280 px in job snapshots so Retry
  across reload keeps full label legibility.
- **Nutrition Facts Label Checkbox & Gemini Tier Auto-Routing** — once a photo is uploaded, `#hasNutritionLabel` appears
  under the photo strip. Checking it upgrades all uploaded photos to 1280 px, appends explicit nutrition-label reading
  guidance to the prompt, and guides Paid-tier routing. When the model setting (`STORAGE_KEYS.model`) is empty or `'auto'`:
  - The app probes the user's Gemini API key once against `gemini-4-neon` (cached in `nutrilens_key_tier_v1` keyed by a
    12-char SHA-256 hash of the key, never included in JSON backups; users can also trigger manual re-detection in API settings).
  - **Paid tier + label checked**: routes to **`gemini-4-hydrogen`** with `thinkingLevel: 'high'` (120 s timeout), falling
    back to `gemini-4-neon` then free Flash backups.
  - **Paid tier + no label**: routes to **`gemini-4-neon`** with `thinkingLevel: 'medium'` (120 s timeout), falling back
    to free Flash backups.
  - **Free tier (or unknown)**: dynamically selects the highest-version stable non-lite `>= 3.x` Flash model from the
    key's model catalog (`pickLatestFreeFlash`, defaulting to `gemini-3.8-flash`) with standard fallback models.
  - **User-pinned model priority**: selecting any concrete model (or entering a custom model ID) always takes precedence
    and is never overridden by auto-routing.
  - **Claude Artifact build**: uses the Claude runtime (`window.NUTRILENS_PROVIDER = 'claude'`) and skips Gemini tier
    probing and API key setup entirely.
- **Shared guides & tools** — `DRINK_GUIDE` (measured 700 ml drink sugars), `METHOD_GUIDE`, `PORTION_GUIDE`,
  proactive Google Search `PUBLISHED_GUIDE`, and per-key Google Search backoff (`nutrilens_search_off_until_v1` storing
  `{ hash, until }`, resilient against routine RPM 429 bursts and preserving paid tier on search-only 403/429). User
  references and notes are wrapped in `<scale_references>` / `<user_note>` with angle brackets neutralized (`promptData`).
- **Accuracy test** (`資料管理 → 準確度驗證`) compares modes against known values (labels or weighed meals).

## Weight trend chart

`js/chart.js` renders a **zero-dependency inline SVG weight trend chart** (no Chart.js or external CDN required):
- Smooth **Fritsch-Carlson monotone cubic Hermite spline** (prevents overshoot and keeps consecutive equal weights flat)
  paired with a **7-day moving average** curve computed on the full history before range slicing (`7 / 14 / All`).
- Graceful handling of empty, single-point, and constant-weight degenerate series (symmetric `±0.5 kg` Y-axis bounds).
- Automatic light/dark celadon theming via CSS custom properties (`--chart-*`), plus interactive mouse, touch, and keyboard
  (`ArrowLeft` / `ArrowRight`) crosshair & tooltip inspection.

## Swipe-to-dismiss toasts

`js/ui.js` provides accessible toast notifications (`role="status"` / `role="alert"`):
- **Touch and mouse drag-to-dismiss**: drag left, right, or up past the distance/velocity threshold (`TOAST_SWIPE`) to
  dismiss with GPU transform motion (or instant dismissal under `prefers-reduced-motion`); drags below the threshold
  spring back cleanly.
- **Non-blocking Undo & timer guards**: auto-dismiss timers pause on hover, focus, or active drag; tapping/clicking the
  Undo or close button never triggers accidental drag capture; routine status toasts preserve any active Undo toast.

## Goal history, reminders, scale references & meal suggestions

- **Goal history** (`nutrilens_goal_history_v1`): `[{ from, cal, p, c, f }]` applies changes forward from the date set,
  keeping historical days aligned with their original targets (`db.goalsFor(date)`).
- **Reminders**: prompts to back up after 14 days (`nutrilens_last_backup_v1`) and to recalculate goals when weight
  changes by ≥ 2 kg; snoozes live in `nutrilens_reminders_v1`.
- **Scale references** (`nutrilens_scale_refs_v1` / `nutrilens_scale_refs_on_v1`): user-measured objects (chopsticks,
  bowl, table pattern) ticked under photos and backed up in JSON.
- **Meal suggestions (`「建議吃什麼」`)**: prompt **v6** (`js/suggest.js` + `js/precise.js`, aligned with grouped
  `FOOD_TABLE`, `DRINK_GUIDE`, USDA, and `滷排骨` → `deepfry_light`). Routes via `resolveJobRoute` (with 2-call outer
  timeout and round-2 winning-model reuse), picks remaining meal slots (`defaultSlots`), splits remaining daily macros
  (`mealTargets`), computes returned food macros through `combinePrecise`, runs one self-correction pass when off by
  > 15% kcal or > 20% protein short, and caches today's result in `nutrilens_suggest_cache_v1` until meals change.

## Meal photos and sharing

- Analysis photos live in IndexedDB (`nutrilens_photos`), keyed by `photoId`, and never leave the device (except optional
  user-initiated JSON backup export or Claude artifact cloud photo sync).
- Photos older than 90 days (and orphaned photos) are pruned at startup unless retention is set to `forever`.
- Share cards render on a 1080 px Canvas (`js/photos.js`) in the celadon visual language and hand off to `navigator.share`
  or file download.

## Conventions

- 2-space indentation, double quotes in HTML, single quotes in JS, max line length 160 chars (prompt text and schemas excepted).
- Clickable elements declare `data-action="name"`; handlers live in `ACTIONS` (`js/app.js`) and feature extensions (`js/photos.js`
  via `Object.assign(ACTIONS, ...)`).
- UI text uses `data-i18n` / `-placeholder` / `-title` / `-aria-label` backed by `js/i18n.js` with full zh/en parity.
- Every `<button>` declares an explicit `type`.
- Tailwind class names must appear as complete literal strings so `build.mjs` compiles them.
