# NutriLens AI — Product Specification (`PRODUCT.md`)

## 1. Product Vision & Core Job-to-Be-Done
**NutriLens AI** is a privacy-first, single-file mobile-first PWA for Taiwanese daily meal nutrition tracking.
Users snap photos of meals (including multi-angle shots, nutrition facts labels, or multi-course banquets stored locally before submitting), speak or type brief notes, and receive transparent, table-backed calorie and macronutrient estimates (P / C / F) plus adaptive weight and goal tracking.

## 2. Target Audience & Context
- **Primary users**: Health-conscious individuals and strength/fitness trainees in Taiwan eating real-world Taiwanese food (便當／自助餐, 夜市, 手搖飲, 早餐店, 超商, 火鍋, 麵食, home cooking).
- **Primary device**: Mobile portrait (`390×844` iOS Safari & Android Chrome installed as a Home Screen PWA), with responsive desktop support (`1280×800`).
- **Languages**: Traditional Chinese (`zh-TW`, reference language) and English (`en-US`), with full key-for-key parity.

## 3. Core Architectural Invariants
1. **Zero-bundler single-file deployment**:
   - `src/scripts.json` is the canonical ordered module list loaded in dev (`src/index.html`) and inlined by `src/build.mjs` into two targets:
     - **Standard GitHub Pages PWA** (`src/dist/index.html` + `sw.js` + `manifest.webmanifest` + `icons/` + `images/`, synced to repo root; strict `< 900 KB` bundle gate).
     - **Claude Artifact** (`node build.mjs --claude` → `src/dist-claude/index.html`, omitting CSP, manifest, and Service Worker).
2. **Local-first privacy (BYOK)**:
   - On the Standard build, the user's Gemini API key, meal history, photos (IndexedDB `nutrilens_photos`), drafts, and diagnostics stay strictly on-device (`localStorage` + IndexedDB). No third-party analytics or backend proxy.
3. **Transparent, deterministic nutrition science**:
   - **Precise mode (default)**: Combines Gemini vision with **332** measured Taiwanese/Japanese/USDA as-served food rows (`js/foods.js`) and the deterministic **Fat Ledger v9.2** (`js/fat.js`: A ingredient, B topping, C cooking oil from MEXT 表 13/14, D soup/sauce).
   - **Nutrition facts labels win**: Label-tagged photos stay at `1280 px` (and `MEDIA_RESOLUTION_ULTRA_HIGH` on Gemini 3/4), lock net weights, preserve printed `labelKcal` within `0.70–1.08×` Atwater, and never distort protein or multi-package isolation.
   - **Scientific goal setting**: Mifflin-St Jeor / Katch-McArdle (when body fat % is provided, with FFM-calibrated protein targets), EWMA weight trend, optional independent waist (cm) tracking, weekend calorie flexibility (weekly total conserved), and Adaptive TDEE.
4. **Resilient mobile capture & offline queueing**:
   - **Smart Capture Tray**: WebRTC burst camera (with spirit-level crosshair) or multi-select photo library saves shots to IndexedDB immediately so users can photograph multi-course meals across app restarts, group dishes one-handed, mark nutrition labels per photo, set shared-dish percentages, and submit atomically.
   - **Offline PWA**: Service Worker (`nutrilens-v19`) caches app shell, static assets, and `LXGW WenKai TC` webfont; offline submissions queue in IndexedDB + `localStorage` and auto-flush when back online.

## 4. Non-Goals (Intentional Boundaries)
- No user accounts, cloud SaaS backend, or subscription paywall on the Standard PWA build.
- No social feed, gamified streaks, guilt-inducing red alarms, or unsolicited diet shaming.
- No frontend framework migration (React/Vue/Vite/TS) that compromises single-file inline portability or the zero-dependency Node test harness.
