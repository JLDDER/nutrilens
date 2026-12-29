# NutriLens AI (`src/`)

Photograph a meal, let Gemini (or Claude in the artifact build) estimate its nutrition, and track daily goals, weight, and waist measurements.
Each user on the GitHub Pages build brings their own Gemini API key (stored only in their browser).
See [`../PRODUCT.md`](../PRODUCT.md) for product invariants and [`../DESIGN.md`](../DESIGN.md) for the Celadon Plate design system.

## Project layout

NutriLens uses a **zero-bundler single-file inline architecture**: `scripts.json` is the single source of truth for the
ordered classic scripts loaded by `index.html` during development and inlined verbatim into `dist/index.html` by `build.mjs`
(23 scripts in the Standard GitHub Pages PWA build; 25 scripts in `--claude`, which includes Claude-only `js/i18n-claude.js` and `js/cloud.js`).
- Non-photos modules communicate with `js/photos.js` exclusively through the `photoHooks` / `registerPhotoHooks(...)` bridge in `js/config.js`.
- Feature and UI modules access persistence exclusively through typed `db.*` accessors in `js/storage.js` (never raw `store.*`, enforced by `arch.test.mjs`).
- Feature modules self-register their click/input/change/submit/modal handlers into shared UI registries (`ACTIONS`, `MODAL_OPENERS`, `INPUT_HANDLERS`, `CHANGE_HANDLERS`, `SUBMIT_HANDLERS`, `modal.onClose`) defined in `js/ui.js`.

| Path | Purpose |
|---|---|
| `index.html` | Markup, head meta, CSP template markers, Tailwind `@layer components` utilities |
| `scripts.json` | Canonical ordered list of all `js/*.js` modules (enforced against disk and `index.html` by `build.mjs` and `checks.test.mjs`) |
| `css/app.css` | Plain CSS that Tailwind utilities do not cover (CJK typography, celadon dark surfaces, SVG chart theme variables, swipe-toast transitions, `content-visibility: auto`) |
| `theme.js` | Celadon glaze & warm porcelain palette (`slate` ink, `emerald` celadon accent, toned `rose`/`amber`/`sky` for P/C/F, semantic `night` dark tokens) and `LXGW WenKai TC` font family |
| `manifest.webmanifest` | PWA manifest (celadon `#EDF1EE` / `#3F6E5E`, separate `any` + `maskable` icons) copied to standard `dist/` only |
| `sw.js` | Minimal PWA Service Worker (`nutrilens-v19`): network-first HTML shell, SWR static assets, bounded SWR cache for Google Fonts (`LXGW WenKai TC`), pass-through for Gemini/FX APIs |
| `images/`, `icons/` | Key-guide screenshots, favicon, flat celadon `icon.svg`, and home-screen icons |
| `build.mjs`, `tailwind.config.js` | Production bundler with Tailwind + esbuild minification, template whitespace compaction, `</style` & `</script` escape guards, and `--claude` artifact mode |
| `tools/` | `gen_foods.py` builds compact tuple-hydrated `js/foods.js` from `tools/foodref/foodref.json` |

### JavaScript modules (`scripts.json` load order)

| # | File | Build Target | Responsibility |
|---|---|---|---|
| 1 | `js/i18n.js` | Both | Bilingual UI strings (`zh` / `en`), one key per line |
| 2 | `js/i18n-claude.js` | `--claude` | Claude artifact-specific UI strings merged into `I18N` |
| 3 | `js/foods.js` | Both | **332** as-served cooked-food & topping rows (compact tuple format + 6-prefix hydrator; cites 衛福部 TFND / HPA, 日本食品標準成分表 八訂, USDA) |
| 4 | `js/config.js` | Both | `MODEL_CATALOG` (declarative model pricing, timeouts, paid flags, thinking floors), `STORAGE_KEYS`, `CONFIG`, `AUTO_MODEL`, shared math (`round1`, `median`), `fmtSep()`, `fmtShortDate()`, `t()`, `photoHooks` |
| 5 | `js/fat.js` | Both | Pure fat ledger (《NutriLens_脂肪帳本規格》 v9.2): cooking oil absorption (八訂 表 13 / 14), note parsing, context, dish & topping rules, soup oil |
| 6 | `js/domain.js` | Both | Pure nutrition & goal math (Mifflin-St Jeor / Katch-McArdle, EWMA trend, Adaptive TDEE, weekend flexibility, `clampMacrosPer100`, `goalsOn`, `mealTargets`, `dayStatus`) |
| 7 | `js/storage.js` | Both | `localStorage` wrapper with write-through `_dbCache`, sanitizers, `db` repository, `keyTierCache`, 6-month API usage & daily FX cache, ordered migrations (`nutrilens_schema_version`), JSON/CSV backup I/O |
| 8 | `js/precise.js` | Both | Prompt builders (Standard **v8**, Precise **v15**, Refine, Suggestions **v6**) with byte-identical `zh`/`en` Implicit Context Caching prefixes, `FOOD_TABLE` search & matching, and decomposed `combinePrecise` helpers |
| 9 | `js/ai.js` | Both | Gemini & Claude clients, Paid/Free tier detection, `MODEL_CATALOG`-driven timeouts & thinking floors, interleaved per-slot `buildImageParts` + `MEDIA_RESOLUTION_ULTRA_HIGH`, per-key Google Search backoff, image compression (`encodeImage` / `downscaleImage`), and 3-stage analysis / suggestion pipelines |
| 10 | `js/chart.js` | Both | Zero-dependency inline SVG weight trend chart (Fritsch-Carlson monotone cubic spline, 7-day moving average, CSS-variable light/dark theming, crosshair & tooltip) |
| 11 | `js/ui.js` | Both | Shared `state`, UI handler registries (`ACTIONS`, `MODAL_OPENERS`, `INPUT_HANDLERS`, `CHANGE_HANDLERS`, `SUBMIT_HANDLERS`), swipe-to-dismiss toasts, `dialogA11y` / `modal`, `overlayBack`, `dirtyGuard`, `confirmTwice` |
| 12 | `js/views.js` | Both | Core view renderers: dashboard calorie & macro bars, celadon plate strip, meal timeline with swipe-left actions, favorites & recent meals, history & weekly summary, reminder banners, job cards, and API Cost & Free-Quota mini dashboard |
| 13 | `js/onboarding.js` | Both | First-run 4-step onboarding flow (key, goals, capture guide, PWA home-screen tips) and illustrated API key guide |
| 14 | `js/validation.js` | Both | Multi-mode accuracy validation (`資料管理 → 進階 → 準確度驗證`) with dynamic `resolveWeightPlan` call-count estimation, `#valHasLabel` 1280 px upgrade, and CSV export |
| 15 | `js/suggest.js` | Both | Meal suggestion dialog (`「建議吃什麼」`), place/diet preferences, `resolveJobRoute` routing with round-2 model reuse, and daily signature cache |
| 16 | `js/capture.js` | Both | Local-first Smart Capture Tray: IndexedDB draft persistence, one-handed Pick Pool & course grouping, per-photo nutrition label toggle, shared-dish scaling, Option A capture chooser, and atomic draft submission |
| 17 | `js/camera.js` | Both | WebRTC burst camera (`getUserMedia`) with spirit-level crosshair, iOS motion permission sync, session-isolated shutter pipeline, and system-camera fallback |
| 18 | `js/jobs.js` | Both | Analysis job queue commit (`enqueuePreparedJob`), offline queueing & auto-flush, Screen Wake Lock, bounded auto-resume, and multi-course batch execution |
| 19 | `js/voice.js` | Both | Voice-to-log microphone capture (opus webm priority, generation guard, Gemini audio transcription) |
| 20 | `js/editor.js` | Both | Unified food item row editor (`#analysisResultBox` + `#mealModal`), inline 332-item `FOOD_TABLE` combobox search, conversational AI Refine, banquet compact accordion, and COW-Undo meal merging |
| 21 | `js/goals-ui.js` | Both | Scientific goal calculator UI, adaptive TDEE panel, daily weight & independent optional waist (cm) logging, and weight trend chart wiring |
| 22 | `js/app.js` | Both | Shell orchestration, CRUD, API & tier settings UI, URL `?date=&tab=` sync, long-press favorites & swipe-left timeline wiring, event delegation, and boot |
| 23 | `js/photos.js` | Both | IndexedDB meal & draft photo store (`nutrilens_photos`), full-screen swipe/zoom photo viewer (`photoModal`), photo retention pruning; registers into `photoHooks` |
| 24 | `js/share.js` | Both | 1080 px Canvas meal & daily share card renderer in the Celadon Plate visual language with Web Share API / download handoff |
| 25 | `js/cloud.js` | `--claude` | Claude artifact cloud persistence & photo sync adapter (stripped from standard GitHub Pages builds) |

## Develop

Open `src/index.html` in a browser (or serve `src/` via a local HTTP server). Tailwind runs from its Play CDN and CSP
remains commented out in source so no build is needed while editing.

## Build and deploy

`src/` is the single source of truth; the repository root holds the built GitHub Pages site. Never hand-edit root build outputs.

- **GitHub Pages (standard build)**:
  ```bash
  cd src && node build.mjs
  ```
  Requires Node.js 18+ (uses a local standalone Tailwind CLI v3.4.17 if present in `src/`, otherwise `npx --yes tailwindcss@3.4.17`, and `esbuild` minification).
  Activates the strict `<meta http-equiv="Content-Security-Policy">`, compiles & minifies Tailwind CSS, validates `</style`
  and `</script` escape safety, strips Claude-only modules, enforces exact `scripts.json` order, and outputs `src/dist/`.
  Sync **the contents of `src/dist/`** (`index.html`, `sw.js`, `manifest.webmanifest`, `images/`, `icons/`) to the repository root.
- **Claude Artifact build**:
  ```bash
  cd src && node build.mjs --claude
  ```
  Outputs `src/dist-claude/index.html` with `<script>window.NUTRILENS_PROVIDER = 'claude';</script>` injected before `</head>`,
  inlines `js/i18n-claude.js` + `js/cloud.js`, and omits CSP, `manifest.webmanifest`, and `sw.js`.

`dist/index.html` is completely self-contained (zero external JS CDNs; CSS and all standard scripts are inlined), so a browser
never mixes a new page with cached old scripts.

## Tests

All tests live in `src/tests/` and are not part of the built site. Shared DOM / classList / tolerance helpers live in `src/tests/dom-fixture.mjs`.

| Command | What it checks |
|---|---|
| `node --test "src/tests/*.test.mjs"` | Full Node.js 18+ test suite (no install required): domain & goals (`domain.test.mjs`, `fat.test.mjs`), storage / security / SW / FX (`storage.test.mjs`), local capture & camera (`capture.test.mjs`), meal editor / refine / search (`editor.test.mjs`), UI / toast / a11y (`ui.test.mjs`), v14/v15/v19 regressions (`v14.test.mjs`, `v15.test.mjs`, `v19.test.mjs`), inline SVG weight chart (`chart.test.mjs`), Gemini routing (`routing.test.mjs`), IndexedDB photos (`photos.test.mjs`), Claude artifact runtime (`claude.test.mjs`), DAG / storage encapsulation / dual-target build (`arch.test.mjs`), and static + root-bundle parity (`checks.test.mjs`). |
| `NODE_PATH=<node_modules> node src/tests/lint.mjs` | ESLint over all scripts from `scripts.json` concatenated in shared global scope (also run in `.github/workflows/ci.yml`). |
| `cd src && node build.mjs && node tests/e2e/smoke.mjs` | End-to-end tests on the built standard page (`dist/index.html`) in Chromium with mocked Gemini responses (requires Playwright). |
| `cd src && node build.mjs --claude && node tests/e2e/claude-smoke.mjs` | End-to-end tests on the built Claude artifact page (`dist-claude/index.html`). |

`src/tests/load.mjs` evaluates each script in `src/scripts.json` sequentially with `vm.runInContext(code, ctx, { filename })`
to mirror real browser multi-`<script>` execution semantics. Any top-level binding is accessible via `app.get('name')`;
compare cross-realm objects with `plain(...)` (`JSON.parse(JSON.stringify(...))`).

## Analysis modes & smart model routing

- **Precise (default)** — prompt **v15**, 2–3 requests. Combines vision estimates with `js/foods.js` (**332** as-served rows in 8 semantic buckets via memoized `groupedFoodKeys()`) and the deterministic **Fat Ledger v9.2** (`js/fat.js`: A ingredient, B topping, C cooking oil from MEXT 表 13/14, D soup/sauce).
  - **Stage 2 weight cross-checks & `<locked_scale_anchors>`**: paid Gemini 4 routes use 1× `gemini-4-hydrogen` (`low` thinking, 2:1 weighting); free auto routes cascade to the next model; pinned non-G4 models use 2× parallel Flash-Lite. Skips when all items are `fromLabel: true`.
  - **Per-photo nutrition labels**: any photo tagged as a nutrition label in `#photoQuickModal` stays at **1280 px** (and `MEDIA_RESOLUTION_ULTRA_HIGH` on Gemini 3/4), locks net weights, and preserves printed `labelKcal` within `0.70–1.08×` Atwater. Non-label food photos compress to **1024 px** on submit.
  - **Conversational Refine**: `serializeRefineItem` forwards `basePer100`, `fromLabel`, `published`, `labelKcal`, and `photoCues` (`oilSheen`, `separatedOil`, `soupOil`, `bowlDiameterCm`, `storePackaging`, `diningSetting`) so untouched items stay verbatim.
- **Declarative `MODEL_CATALOG`** (`js/config.js`): single source of truth for model options, token pricing (including `gemini-4-carbon`, `gemini-4-argon`, `gemini-3.1-pro`), timeouts, paid-only flags, and thinking-level floors.
- **Auto-routing (`STORAGE_KEYS.model` = `'auto'`)**: probes the user's Gemini API key once (cached per SHA-256 key hash in `nutrilens_key_tier_v1`), routing Paid+Label → `gemini-4-hydrogen` (`high`), Paid → `gemini-4-neon` (`medium`), Free → latest stable non-lite Flash (`gemini-3.8-flash`). User-pinned models always take precedence.

## Conventions

- 2-space indentation, double quotes in HTML, single quotes in JS, max line length 160 chars (prompt text and schemas excepted).
- Clickable elements declare `data-action="name"`; feature modules self-register handlers into `ACTIONS`, `MODAL_OPENERS`, `INPUT_HANDLERS`, `CHANGE_HANDLERS`, `SUBMIT_HANDLERS`, and `modal.onClose`.
- UI text uses `data-i18n` / `-placeholder` / `-title` / `-aria-label` backed by `js/i18n.js` with full zh/en parity (zero UI emojis, zero `!`/`！`).
- Every `<button>` declares an explicit `type`, and mobile touch targets meet `>= 44×44 px`.
- Tailwind class names must appear as complete literal strings so `build.mjs` compiles them.
