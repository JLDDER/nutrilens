'use strict';
/* =====================================================================
 * NutriLens AI — configuration, shared constants, utilities, i18n & hooks
 * ===================================================================== */

/* ── 1. Config & constants ──────────────────────────────────────────── */

/** Which AI answers: 'gemini' (the GitHub Pages site, with the user's own key) or 'claude' (the Claude artifact build,
 *  where build.mjs --claude sets window.NUTRILENS_PROVIDER before the scripts run). */
const IS_CLAUDE = globalThis.NUTRILENS_PROVIDER === 'claude';
/** A page-side timer for a request; none in the Claude build, whose platform ends over-long calls itself. */
const armTimeout = (fn, ms) => (IS_CLAUDE ? null : setTimeout(fn, ms));

/** localStorage keys. Changing a key requires a migration (see MIGRATIONS). */
const STORAGE_KEYS = {
  meals: 'nutrilens_meals_v1',
  weights: 'nutrilens_weights_v1',
  waists: 'nutrilens_waists_v1',             // [{ date: 'YYYY-MM-DD', cm }]: optional independent waist tracking
  goals: 'nutrilens_goals_v1',              // current daily goals (also the latest goal-history entry)
  goalHistory: 'nutrilens_goal_history_v1',  // [{ from: 'YYYY-MM-DD', cal, p, c, f }]: the goals in force from each date
  calc: 'nutrilens_calc_profile_v1',
  favs: 'nutrilens_favorites_v1',
  jobs: 'nutrilens_jobs_v1',
  perfLog: 'nutrilens_perf_log_v1',
  apiKey: 'nutrilens_apikey_v1',
  model: 'nutrilens_apimodel_v1',
  keyTier: 'nutrilens_key_tier_v1',         // { hash, tier, freeFlash, checkedAt }: Gemini paid/free tier cache (never backed up)
  claudeModel: 'nutrilens_claude_model_v1', // Claude build: 'tier:default' or a Claude model id
  theme: 'nutrilens_theme_v1',             // also read by the inline theme script in <head>
  lang: 'nutrilens_lang_v1',
  cleared: 'nutrilens_cleared_flag_v1',    // set after "clear all" so demo data is not re-seeded
  schemaVersion: 'nutrilens_schema_version',
  legacyModelMigrated: 'nutrilens_model_migrated_v2',
  onboarding: 'nutrilens_onboarding_v1',     // { status: 'new'|'setup'|'exploring'|'done', step }
  hintResult: 'nutrilens_hint_result_v1',    // first-result tip dismissed
  hintSwipe: 'nutrilens_hint_swipe_v1',      // one-time meal card swipe-left peek shown
  analysisMode: 'nutrilens_analysis_mode_v1', // 'standard' | 'precise'
  validation: 'nutrilens_validation_v1',     // accuracy-test results (no photos)
  photoRetention: 'nutrilens_photo_retention_v1', // 'days' (delete after CONFIG.photos.retentionDays) | 'forever'
  photoCloud: 'nutrilens_photo_cloud_v1',     // Claude build: ids of meal photos kept in the cloud (one small top view each)
  lastBackup: 'nutrilens_last_backup_v1',    // YYYY-MM-DD of the last JSON backup (or restore)
  reminders: 'nutrilens_reminders_v1',       // { backupSnoozedUntil, recalcSnoozedAt, adaptiveCheckinAt }: reminder snooze & check-in dates
  scaleRefs: 'nutrilens_scale_refs_v1',      // [{ id, name, size }]: objects the user measured, ticked in photos for scale
  scaleRefsOn: 'nutrilens_scale_refs_on_v1', // ids ticked in the photo area; kept between meals (same table, same chopsticks)
  suggestPrefs: 'nutrilens_suggest_prefs_v1', // { places: [SUGGEST_PLACES id], diet: 'restrictions' } for meal suggestions
  suggestCache: 'nutrilens_suggest_cache_v1', // today's last suggestion: { v, date, sig, slots, note, result, avoid }
  searchOff: 'nutrilens_search_off_until_v1', // { hash, until } JSON (or legacy ms timestamp): Google Search off until then
  modelCooldown: 'nutrilens_model_cooldown_v1', // { hash, until: { [model]: ms } }: per-key short-term circuit breaker
  apiUsage: 'nutrilens_api_usage_v1',          // { v, seeded, byDate }: 6-month local daily API usage & cost ledger
  fxRate: 'nutrilens_fx_usd_twd_v1',           // { date, rate, sourceDate, fetchedAt }: cached daily USD->TWD rate
  draft: 'nutrilens_draft_v1'                  // local-only multi-photo draft metadata (images live in photoStore draft-*)
};

const AUTO_MODEL = 'auto';

/** Single source of truth for Gemini model options, paid-only status, per-model timeouts, thinking family and USD/1M pricing. */
const MODEL_CATALOG = [
  { id: 'gemini-4-hydrogen', option: true, paidOnly: false, timeoutMs: 120_000, thinking: 'level4', price: { in: 1.5, out: 7.5, cached: 0.15 } },
  { id: 'gemini-4-neon', option: true, paidOnly: true, timeoutMs: 120_000, thinking: 'level4', price: { in: 3.0, out: 15.0, cached: 0.3 } },
  { id: 'gemini-4-carbon', option: false, paidOnly: true, timeoutMs: 120_000, thinking: 'level4', price: { in: 3.0, out: 15.0, cached: 0.3 } },
  { id: 'gemini-4-argon', option: false, paidOnly: true, timeoutMs: 120_000, thinking: 'level4', price: { in: 3.0, out: 15.0, cached: 0.3 } },
  { id: 'gemini-3.8-flash', option: true, paidOnly: false, timeoutMs: 30_000, thinking: 'level4', price: { in: 0.75, out: 3.75, cached: 0.075 } },
  { id: 'gemini-3.6-flash', option: true, paidOnly: false, timeoutMs: 30_000, thinking: 'level3', price: { in: 0.75, out: 3.75, cached: 0.075 } },
  { id: 'gemini-3.5-flash-lite', option: true, paidOnly: false, timeoutMs: 30_000, thinking: 'level3', price: { in: 0.3, out: 2.5, cached: 0.03 } },
  { id: 'gemini-3.1-flash-lite', option: true, paidOnly: false, timeoutMs: 30_000, thinking: 'level3', price: { in: 0.3, out: 2.5, cached: 0.03 } },
  { id: 'gemini-3.1-pro', option: false, paidOnly: true, timeoutMs: 120_000, thinking: 'level4', price: { in: 2.0, out: 12.0, cached: 0.2 } },
  { id: 'gemini-3-flash-preview', option: true, paidOnly: false, timeoutMs: 30_000, thinking: 'level3', price: { in: 0.5, out: 3.0, cached: 0.05 } },
  { id: 'gemini-2.5-flash-lite', option: true, paidOnly: false, timeoutMs: 30_000, thinking: 'budget0', price: { in: 0.1, out: 0.4, cached: 0.01 } },
  { id: 'gemini-2.5-flash', option: true, paidOnly: false, timeoutMs: 30_000, thinking: 'budget0', price: { in: 0.3, out: 2.5, cached: 0.03 } }
];
const MODEL_CATALOG_MAP = new Map(MODEL_CATALOG.map(m => [m.id, m]));
const modelCatalogEntry = id => MODEL_CATALOG_MAP.get(String(id || '').trim().toLowerCase()) || null;

const CONFIG = {
  gemini: {
    apiBase: 'https://generativelanguage.googleapis.com/v1beta',
    /** Most accurate free-tier model (20 requests/day); the backups below cover quota
     *  and peak-hour stalls. If the API answers 404, use "Verify & load models". */
    defaultModel: 'gemini-3.8-flash',
    /** Automatic tier-based routing when STORAGE_KEYS.model is empty or 'auto'. */
    autoRoutes: {
      probeModel: 'gemini-4-neon',
      paidWithLabel: { model: 'gemini-4-hydrogen', thinkingLevel: 'low', timeoutMs: 120_000 },
      paidNoLabel: { model: 'gemini-4-hydrogen', thinkingLevel: 'medium', timeoutMs: 120_000 },
      freeWithLabel: { model: 'gemini-3.8-flash', thinkingLevel: 'low', timeoutMs: 30_000 },
      freeNoLabel: { model: 'gemini-4-hydrogen', thinkingLevel: 'medium', timeoutMs: 50_000 },
      suggest: { model: 'gemini-3.5-flash-lite', thinkingLevel: 'low', timeoutMs: 30_000 },
      voice: { model: 'gemini-3.5-flash-lite', thinkingLevel: 'low', timeoutMs: 15_000 },
      freeFlashPattern: /^gemini-(\d+(?:\.\d+)?)-flash$/
    },
    /** Shown in the model picker even before the key has been verified (derived from MODEL_CATALOG). */
    modelOptions: MODEL_CATALOG.filter(m => m.option).map(m => m.id),
    /** Tried in order ONLY after the selected model fails (429 / 5xx / network / no answer
     *  within modelTimeoutMs). A request answered in time costs exactly one request. */
    backupModels: ['gemini-3.6-flash', 'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite'],
    temperature: 0.2,
    /** Gemini 4 and 3.6+ deprecate temperature; omit it on matching models while 2.5–3.5 retain 0.2. */
    omitTemperatureRe: /^gemini-(?:4|3\.[6-9])/i,
    /** Models that support per-part mediaResolution (e.g. ULTRA_HIGH for nutrition facts labels). */
    mediaResModelsRe: /^gemini-[34]/i,
    /** Bump when the prompt or schema changes; stored in each diagnostics record. */
    promptVersion: 8,
    /** Per model: at peak hours a model may hang instead of answering 503, so after this
     *  long its request is cancelled and the next model is tried (a cancelled request may
     *  still count against that model's quota on Google's side). */
    modelTimeoutMs: 30_000,
    /** Safety net for the whole job: 4 models × 30 s plus a small margin. */
    timeoutMs: 125_000,
    /** Timeout for verifying the API key and listing available models. */
    listModelsTimeoutMs: 15_000,
    /** Timeout for the minimal paid-tier probe against gemini-4-neon. */
    probeTimeoutMs: 10_000,
    /** A fetch that fails after this long is a dropped connection rather than a
     *  CORS/CSP block, so retrying with ?key= would only waste more time. */
    stallMs: 5_000,
    /** After a key could not use Google Search (free keys often cannot), it is not offered again for this long. */
    searchOffHours: 12,
    /** Auto-mode per-model circuit breaker cooldowns (ms): busy = 5xx/timeout, quota = 429, dailyQuota = PerDay 429. */
    cooldown: { busyMs: 10 * 60_000, quotaMs: 15 * 60_000, dailyQuotaMs: 60 * 60_000 },
    /** Paid-tier list prices (USD per 1M tokens: input, output incl. thoughts, cached input; derived from MODEL_CATALOG). */
    pricing: Object.fromEntries(MODEL_CATALOG.map(m => [m.id, m.price])),
    /** Open-source zero-key daily USD->TWD FX endpoint (Frankfurter v2) with offline fallback. */
    fx: { url: 'https://api.frankfurter.dev/v2/rate/USD/TWD', fallbackTwd: 32, timeoutMs: 4_000 },
    /** Local daily usage ledger retention window (days). */
    usageRetentionDays: 180
  },
  /** The Claude artifact build (build.mjs --claude): the viewer's own Claude account answers through the artifact
   *  runtime's `sample`, so there is no key, no fallback chain and no page-side timeout (the platform ends long calls). */
  claude: {
    /** 'tier:<t>' asks for a model tier; anything else is a Claude API model id, which falls back to its tier. */
    defaultModel: 'tier:default',
    modelOptions: [['tier:default', 'claudeModelDefault'], ['claude-opus-5-5', 'Claude Opus 5.5'], ['claude-sonnet-5-5', 'Claude Sonnet 5.5']],
    /** The two re-estimates stay on the default tier whichever model the main analysis uses (the owner wants accuracy). */
    weightModels: ['tier:default', 'tier:default'],
    /** A running analysis past this many seconds gets a note that it is taking longer than usual. */
    slowSeconds: 90
  },
  /** Precise mode: main analysis, then weight re-estimate (Hydrogen low 2:1 for paid;
   *  cascading 3.8->3.6->Lite 2:1 for free auto; dual Flash-Lite for pinned 3.x). */
  precise: {
    weightModels: ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite'],
    weightTimeoutMs: 30_000,
    paidWeightModels: ['gemini-4-hydrogen'],
    paidWeightTimeoutMs: 45_000,
    freeWeightTimeoutMs: 25_000,
    promptVersion: 15,
    /** A re-estimate outside main ÷ 3 … main × 3 is treated as a misread and ignored. */
    maxWeightRatio: 3,
    /** A printed package total only rescales the package's own estimated items when it needs a factor in this range;
     *  further off, the model has most likely read a per-100 g or per-piece value, or missed a part of the product. */
    packageScale: { min: 0.5, max: 1.8 }
  },
  /** Photos are sent at maxDim (1024 px preserves watch/ruler edges, oil sheen and marbling). The third slot (scale
   *  reference or nutrition label) is sent at labelMaxDim so small print stays legible (1.5 g vs 15 g, 每份 vs 每 100 公克). */
  image: { maxDim: 1024, jpegQuality: 0.85, labelSlot: 2, labelMaxDim: 1280, labelJpegQuality: 0.85,
    labelMediaResolution: 'MEDIA_RESOLUTION_ULTRA_HIGH' },
  /** Voice-to-Log audio recording guardrails (max duration, max recorded blob bytes, API timeout). */
  voice: { maxSeconds: 30, maxBytes: 2 * 1024 * 1024, timeoutMs: 30_000 },
  /** Meal photos are kept in IndexedDB; by default those older than retentionDays are deleted at startup. */
  photos: {
    dbName: 'nutrilens_photos', retentionDays: 90, cloudPx: 512,
    maxPerMeal: 12, maxGroupPhotos: 3, maxDraftPool: 24,
    draftThumbDim: 240, draftThumbQuality: 0.65, cacheMaxImages: 45
  },
  /** Share images: 1080 px wide; maxPixels keeps long day images under mobile canvas limits. */
  share: { maxPixels: 16_000_000, maxItems: 6, jpegQuality: 0.9 },
  jobs: { maxStored: 6, maxAutoResumes: 1, autoResumeMaxAgeMs: 15 * 60_000 },
  perfLog: { maxRecords: 50 },
  weight: { min: 25, max: 250 },
  waist: { min: 40, max: 200 },
  /** Reminder banners: back up after this many days; recalculate goals after this weight change; "Later" waits this long. */
  reminders: { backupDays: 14, backupSnoozeDays: 7, recalcKg: 2 },
  /** Measured scale references (see PORTION_GUIDE): list size and text lengths. */
  scaleRefs: { max: 12, nameMax: 30, sizeMax: 30 },
  /** Meal suggestions: options per meal, text limits, favorites offered to the model, titles kept for "換一批". */
  suggest: { optionsPerMeal: 3, noteMax: 100, dietMax: 200, maxFavorites: 10, maxAvoid: 30, promptVersion: 7,
    /** "Close to target" within nearWithin; flagged when protein is short or fat over by these shares; sent back for a fix
     *  when calories are off by more than correctAbove or protein is short by more than proteinShortAbove. */
    nearWithin: 0.1, fatOverAbove: 0.3, correctAbove: 0.15, proteinShortAbove: 0.2 },
  ui: {
    onTargetToleranceKcal: 120,
    toastMs: 2600,
    undoToastMs: 7000,
    confirmWindowMs: 4000,
  }
};

/** Meals for suggestions: [from, to) in minutes from midnight (宵夜 runs to 04:00 the next day), usual share of the
 *  day's food (a common 25/35/30/10 split) and the least a proper meal of that kind holds. */
const MEAL_SLOTS = [
  { id: 'breakfast', from: 240, to: 630, share: 25, minKcal: 250 },
  { id: 'lunch', from: 630, to: 900, share: 35, minKcal: 350 },
  { id: 'dinner', from: 900, to: 1260, share: 30, minKcal: 350 },
  { id: 'night', from: 1260, to: 1680, share: 10, minKcal: 150 }
];
const SLOT_DEFAULT_TIME = { breakfast: '08:30', lunch: '12:30', dinner: '18:30', night: '22:00' };
const ADAPTIVE_TDEE_BOUNDS = { min: 800, max: 6000 };
const WEEKEND_BOOST_BOUNDS = { min: 5, max: 20, def: 12 };
/** Protein / carbohydrate / fat share of kcal for a light meal when the day's budget is (almost) used. */
const LIGHT_MEAL_SPLIT = [0.3, 0.45, 0.25];
/** Places offered for suggestions (multi-select); the value is what the model reads. */
const SUGGEST_PLACES = {
  bento: '便當店／自助餐', convenience: '便利商店（7-11、全家等）', breakfast: '早餐店', noodles: '麵店／小吃', healthy: '健康餐盒',
  fastfood: '速食店', asian: '日式／韓式餐廳', hotpot: '火鍋', home: '自己煮'
};

const DEFAULT_CALC = {
  gender: 'male', weight: 70, height: 170, age: 30, activity: 1.55, deficit: 20, protein_g_kg: 1.8, fat_pct: 22,
  bodyFatPct: null, targetWeight: null, goalMode: 'lose', customGoals: null,
  weekendFlex: false, weekendBoostPct: WEEKEND_BOOST_BOUNDS.def, adaptiveTdee: null
};
const DEMO_CALC = {
  gender: 'male', weight: 72, height: 172, age: 28, activity: 1.55, deficit: 20, protein_g_kg: 1.8, fat_pct: 22,
  bodyFatPct: null, targetWeight: null, goalMode: 'lose', customGoals: null,
  weekendFlex: false, weekendBoostPct: WEEKEND_BOOST_BOUNDS.def, adaptiveTdee: null
};
/** Built-in favorites have fixed ids so meals quick-logged from them stay linked. */
const DEFAULT_FAVORITES = [
  { id: 'fav-default-1', name: '無糖豆漿＋茶葉蛋2顆', cal: 305, p: 26, c: 12, f: 17, reasoning: '400 ml 無糖高纖豆漿搭配兩顆超商茶葉蛋' },
  { id: 'fav-default-2', name: '舒肥雞胸肉健康便當', cal: 536, p: 42, c: 65, f: 12, reasoning: '標準舒肥雞胸 120 g、紫米飯 150 g、水煮時蔬 150 g' },
  { id: 'fav-default-3', name: '乳清蛋白飲＋一根香蕉', cal: 246, p: 27, c: 30, f: 2, reasoning: '一份分離乳清蛋白粉泡水＋中型香蕉一根（110 g）' }
];
/** Fixed output of the offline demo engine (used when no API key is set). */
const DEMO_ANALYSIS_ITEMS = {
  zh: [
    { name: '酥炸大排骨', weight: 135, cal: 358, p: 26, c: 14, f: 22 }, { name: '白飯', weight: 180, cal: 323, p: 5.6, c: 74, f: 0.5 },
    { name: '滷蛋', weight: 55, cal: 82, p: 7, c: 1, f: 5.5 }, { name: '清炒時蔬', weight: 125, cal: 76, p: 2.5, c: 7, f: 4.2 },
    { name: '玉米粒', weight: 55, cal: 62, p: 1.8, c: 12, f: 0.8 }
  ],
  en: [
    { name: 'Deep-Fried Pork Chop', weight: 135, cal: 358, p: 26, c: 14, f: 22 }, { name: 'Steamed White Rice', weight: 180, cal: 323, p: 5.6, c: 74, f: 0.5 },
    { name: 'Braised Egg', weight: 55, cal: 82, p: 7, c: 1, f: 5.5 }, { name: 'Stir-Fried Greens', weight: 125, cal: 76, p: 2.5, c: 7, f: 4.2 },
    { name: 'Sweet Corn', weight: 55, cal: 62, p: 1.8, c: 12, f: 0.8 }
  ]
};

/**
 * Cooking methods the model votes with (precise mode and suggestions). The oil itself is not here: js/fat.js refines
 * each method by food (subMethod: stirfry_veg / stirfry_cut, panfry_lean / _skin_fatty / _starch / _tofu, …) and takes
 * the measured uptake from 日本食品標準成分表 八訂 表 13 / 表 14 (OIL_STATS, computed from the food numbers).
 */
const COOK_METHODS = {
  plain: 'steamed, boiled, blanched, raw, grilled, braised without oil',
  stirfry: '快炒, 清炒', panfry: '香煎, 鐵板', deepfry_plain: 'deep-fried, no coating',
  deepfry_light: 'thin coating: 唐揚, 鹽酥雞', deepfry_breaded: 'crumb or thick coating: 炸排骨, 雞排', deepfry_batter: 'wet batter: 天婦羅'
};
const FOOD_TYPES = ['veg', 'meat', 'mixed', 'starch', 'other'];

/* UI tables: adding a row here adds it to the page; no template changes needed. */
const CALC_SLIDERS = {
  body: [
    { key: 'weight', min: CONFIG.weight.min, max: CONFIG.weight.max, step: 0.5, unit: 'kg', label: 'calcWeight' },
    { key: 'height', min: 130, max: 220, step: 1, unit: 'cm', label: 'calcHeight' },
    { key: 'age', min: 18, max: 90, step: 1, unit: 'unitYrs', label: 'calcAge' }
  ],
  strategy: [
    { key: 'deficit', min: -15, max: 25, step: 1, unit: '%', label: 'calcDeficit', hint: 'hintDeficit' },
    { key: 'protein_g_kg', min: 1.2, max: 2.2, step: 0.1, unit: 'g/kg', label: 'calcProteinRatio', hint: 'hintProtein' },
    { key: 'fat_pct', min: 20, max: 40, step: 1, unit: '%', label: 'calcFatRatio', hint: 'hintFat', wide: true }
  ]
};
const ALL_CALC_SLIDERS = [...CALC_SLIDERS.body, ...CALC_SLIDERS.strategy];
/** Bounds for optional calculator inputs (body fat % and target weight). */
const CALC_OPT_BOUNDS = {
  bodyFatPct: { min: 5, max: 60, step: 0.5 },
  targetWeight: { min: CONFIG.weight.min, max: CONFIG.weight.max, step: 0.5 }
};
const CUSTOM_GOAL_MAX = { cal: 10000, macro: 1500 };
const GOAL_MODES = ['lose', 'maintain', 'gain', 'recomp', 'custom'];
const CALC_UI_MODES = [
  { id: 'recommended', label: 'calcModeRecommended' },
  { id: 'custom', label: 'calcModeCustom' }
];
const ACTIVITY_LEVELS = [
  { factor: 1.2, label: 'act1' }, { factor: 1.375, label: 'act2' }, { factor: 1.55, label: 'act3' },
  { factor: 1.725, label: 'act4' }, { factor: 1.9, label: 'act5' }
];
/** Dashboard macro bars. `id` is used in element ids (#totalP, #barP, …). */
const MACROS = [
  { id: 'P', field: 'p', dot: 'bg-rose-500', bar: 'bg-rose-500', label: 'macroProtein' },
  { id: 'C', field: 'c', dot: 'bg-amber-500', bar: 'bg-amber-500', label: 'macroCarbs' },
  { id: 'F', field: 'f', dot: 'bg-sky-500', bar: 'bg-sky-500', label: 'macroFat' }
];
/** Meal periods by hour, [from, to). Anything else is "late night". */
const MEAL_PERIODS = [
  { from: 5, to: 11, label: 'periodBreakfast', tone: 'amber' },
  { from: 11, to: 14, label: 'periodLunch', tone: 'emerald' },
  { from: 14, to: 17, label: 'periodSnack', tone: 'rose' },
  { from: 17, to: 21, label: 'periodDinner', tone: 'sky' }
];
const LATE_PERIOD = { label: 'periodLate', tone: 'slate' };

const TONE_CLASSES = {
  emerald: 'bg-emerald-100 dark:bg-emerald-950/80 text-emerald-600 dark:text-emerald-400',
  sky: 'bg-sky-100 dark:bg-sky-950/80 text-sky-600 dark:text-sky-400',
  amber: 'bg-amber-100 dark:bg-amber-950/80 text-amber-600 dark:text-amber-400'
};
const PERIOD_CLASSES = {
  amber: 'bg-amber-100 dark:bg-amber-950/70 text-amber-800 dark:text-amber-300',
  emerald: 'bg-emerald-100 dark:bg-emerald-950/70 text-emerald-800 dark:text-emerald-300',
  rose: 'bg-rose-100 dark:bg-rose-950/70 text-rose-800 dark:text-rose-300',
  sky: 'bg-sky-100 dark:bg-sky-950/70 text-sky-800 dark:text-sky-300',
  slate: 'bg-slate-200 dark:bg-night-track text-slate-700 dark:text-slate-300'
};
/** Status pills, keyed by dayStatus(); shared by the dashboard badge and the history table.
 *  Colors: emerald = fine, amber = over the calorie target, sky = under, slate = neutral.
 *  Red is reserved for errors and destructive actions (and protein's own color). */
const DAY_STATUS_CLASSES = {
  weightOnly: 'bg-slate-100 dark:bg-night-track text-slate-600 dark:text-slate-400 px-2 py-0.5 rounded text-xs',
  onTarget: 'bg-emerald-100 dark:bg-emerald-950/70 text-emerald-800 dark:text-emerald-300 px-2 py-0.5 rounded text-xs font-bold',
  over: 'bg-amber-100 dark:bg-amber-950/70 text-amber-800 dark:text-amber-300 px-2 py-0.5 rounded text-xs font-bold',
  under: 'bg-sky-100 dark:bg-sky-950/70 text-sky-800 dark:text-sky-300 px-2 py-0.5 rounded text-xs font-bold'
};

/**
 * @typedef {{ name: string, weight: number, cal: number, p: number, c: number, f: number }} FoodItem
 * @typedef {{ id: string, date: string, time: string, name: string, angleCount: number, reasoning: string,
 *             cal: number, p: number, c: number, f: number, items: FoodItem[], favId?: string, photoId?: string,
 *             source?: 'text' }} Meal
 *   `photoId` = key of the meal's photos in IndexedDB (js/photos.js). How it was logged: angleCount > 0 = photos,
 *   source 'text' = a description only, otherwise (angleCount 0) a favorite.
 * @typedef {{ id: string, name: string, cal: number, p: number, c: number, f: number, reasoning?: string, items?: FoodItem[] }} Favorite
 *   A meal template. Meals created from it carry `favId`, which drives the ★ and "apply to" options.
 * @typedef {'queued'|'running'|'done'|'error'|'cancelled'|'interrupted'} JobStatus
 * @typedef {{ id: string, date: string, time: string, note: string, images: string[], imageInfo: object[],
 *             refs?: string[], lang: string, status: JobStatus, startedAt: number, model?: string, error?: string|null,
 *             result?: object }} AnalysisJob
 *   `refs` = the measured references ticked for this photo, as sent to the model ("筷子 長 22.5 cm").
 * @typedef {{ id: string, name: string, size: string }} ScaleRef  An object the user measured; size is free text with a number.
 */

/* ── 2. Utilities ───────────────────────────────────────────────────── */
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
/** Quotes a CSV cell and prefixes spreadsheet formula triggers (= + - @ \t \r) so they cannot execute. */
const csvCell = v => {
  let s = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
};
/** One line of user or model text: whitespace collapsed, trimmed, capped. */
const cleanText = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const num = (v, fallback = 0) => { const n = parseFloat(v); return Number.isFinite(n) ? n : fallback; };
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const round1 = n => Math.round(n * 10) / 10;
const median = list => { const s = [...list].sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const NUM_FMT = new Intl.NumberFormat('en-US');
const fmtNum = n => NUM_FMT.format(Number(n));
const prefersReducedMotion = () => !!globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
const scrollBehavior = () => (prefersReducedMotion() ? 'auto' : 'smooth');
const pad2 = n => String(n).padStart(2, '0');
const isOffline = () => typeof navigator !== 'undefined' && navigator.onLine === false;
const formatVoiceTimer = ms => {
  const sec = Math.max(0, Math.floor(num(ms) / 1000));
  return `${Math.floor(sec / 60)}:${pad2(sec % 60)}`;
};
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^\d{2}:\d{2}$/;
const fmtDate = d => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
/** Parses YYYY-MM-DD in the local time zone (new Date('YYYY-MM-DD') would be UTC). */
const parseDate = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const isValidDate = s => typeof s === 'string' && DATE_RE.test(s) && fmtDate(parseDate(s)) === s;
const isValidTime = s => {
  if (typeof s !== 'string' || !TIME_RE.test(s)) return false;
  const h = Number(s.slice(0, 2)), m = Number(s.slice(3, 5));
  return h >= 0 && h <= 23 && m >= 0 && m <= 59;
};
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const isSafeKey = s => typeof s === 'string' && s.length > 0 && !UNSAFE_KEYS.has(s);
/** JSON with object keys sorted at every level, so equal content always yields identical text. */
const canonicalJson = v => JSON.stringify(v, (k, x) => (x && typeof x === 'object' && !Array.isArray(x)
  ? Object.fromEntries(Object.keys(x).sort().map(key => [key, x[key]])) : x));
const shiftDate = (s, days) => { const d = parseDate(s); d.setDate(d.getDate() + days); return fmtDate(d); };
/** Whole days from date a to date b (YYYY-MM-DD). */
const daysBetween = (a, b) => Math.round((parseDate(b) - parseDate(a)) / 864e5);
const todayStr = () => fmtDate(new Date());
const nowTime = () => { const d = new Date(); return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`; };
const uid = () => {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    return [...crypto.getRandomValues(new Uint8Array(8))].map(b => b.toString(16).padStart(2, '0')).join('');
  }
  return Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
};
const SHA256_K = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
];
/** Synchronous FIPS 180-4 SHA-256 hex digest (works on file://, insecure origins and Node). Pure. */
function sha256Hex(input) {
  const bytes = new TextEncoder().encode(String(input ?? ''));
  const bitLen = bytes.length * 8;
  const total = Math.ceil((bytes.length + 9) / 64) * 64;
  const buf = new Uint8Array(total);
  buf.set(bytes);
  buf[bytes.length] = 0x80;
  const dv = new DataView(buf.buffer);
  dv.setUint32(total - 8, Math.floor(bitLen / 0x100000000), false);
  dv.setUint32(total - 4, bitLen >>> 0, false);
  const h = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
  const w = new Uint32Array(64);
  const ror = (x, n) => (x >>> n) | (x << (32 - n));
  for (let off = 0; off < total; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = dv.getUint32(off + i * 4, false);
    for (let i = 16; i < 64; i++) {
      const s0 = ror(w[i - 15], 7) ^ ror(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = ror(w[i - 2], 17) ^ ror(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, k] = h;
    for (let i = 0; i < 64; i++) {
      const S1 = ror(e, 6) ^ ror(e, 11) ^ ror(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (k + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = ror(a, 2) ^ ror(a, 13) ^ ror(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      k = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    const v = [a, b, c, d, e, f, g, k];
    for (let i = 0; i < 8; i++) h[i] = (h[i] + v[i]) >>> 0;
  }
  return h.map(x => x.toString(16).padStart(8, '0')).join('');
}
/** First 12 hex characters of the API key's SHA-256 digest, used to bind cached key-tier metadata. */
const keyHash = key => { const s = String(key ?? '').trim(); return s ? sha256Hex(s).slice(0, 12) : ''; };

const icon = (name, cls = '') => `<svg class="icon ${cls}" aria-hidden="true"><use href="#i-${name}"/></svg>`;
/** Offers a file to the viewer. Resolves true when it was handed over (always on the plain site), false otherwise. */
function download(blob, filename) {
  if (IS_CLAUDE) {                 // the artifact frame refuses downloads: the runtime's `downloads` asks the viewer to save
    return Promise.resolve(globalThis.claude?.use?.('downloads')).then(d => {
      if (!d) throw { code: 'unavailable' };
      return d.save({ filename, data: blob });
    }).then(r => r?.status === 'saved' || r?.status === 'delivered')
      .catch(e => { if (e?.code !== 'declined') toast(t('downloadFail'), 'error'); return false; });
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = filename; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  return Promise.resolve(true);
}

/** Axis ticks and tooltips: one decimal. */
const kg1 = v => `${Number(v).toFixed(1)} kg`;

/**
 * Keeps only what a number may contain: digits, one decimal point and (if allowed) a leading minus.
 * Full-width digits and the Chinese full stop from IME keyboards are converted first.
 */
function sanitizeNumericText(text, allowNegative = false) {
  let s = String(text).replace(/[０-９]/g, d => String.fromCharCode(d.charCodeAt(0) - 0xFEE0)).replace(/[．。，,]/g, '.').replace(/[－—–]/g, '-');
  const negative = allowNegative && s.trim().startsWith('-');
  s = s.replace(/[^\d.]/g, '');
  const dot = s.indexOf('.');
  if (dot >= 0) s = s.slice(0, dot + 1) + s.slice(dot + 1).replace(/\./g, '');
  return (negative ? '-' : '') + s;
}

/** Resolves after `ms`, or rejects with AbortError when `signal` aborts first. */
const abortableDelay = (ms, signal) => new Promise((resolve, reject) => {
  if (signal?.aborted) return reject(new DOMException('Aborted', 'AbortError'));
  const onAbort = () => { clearTimeout(id); reject(new DOMException('Aborted', 'AbortError')); };
  const id = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve(); }, ms);
  signal?.addEventListener('abort', onAbort, { once: true });
});

/* ── 4. I18N ────────────────────────────────────────────────────────── */
/* The I18N table lives in js/i18n.js (loaded first). */
function detectInitialLang(nav = typeof navigator !== 'undefined' ? navigator : null) {
  const saved = typeof store !== 'undefined' ? store.str(STORAGE_KEYS.lang) : '';
  if (saved === 'en' || saved === 'zh') return saved;
  const langs = Array.isArray(nav?.languages) && nav.languages.length
    ? nav.languages
    : (nav?.language ? [nav.language] : []);
  if (!langs.length) return 'zh';
  const first = langs.find(l => /^(zh|en)\b/i.test(String(l)));
  return first ? (/^zh/i.test(String(first)) ? 'zh' : 'en') : 'en';
}
let lang = 'zh';
/** Translates `key`, replacing {name} placeholders from `vars`. Falls back to zh, then the key itself. */
function t(key, vars) {
  let s = I18N[lang]?.[key] ?? I18N.zh[key] ?? key;
  if (vars) for (const [k, v] of Object.entries(vars)) s = s.replaceAll(`{${k}}`, () => String(v));
  return s;
}

/** Localized middot separator: fullwidth ・ for zh, spaced · for en. */
const fmtSep = () => (lang === 'zh' ? '・' : ' · ');
const SHORT_DATE_FMT = {
  zh: new Intl.DateTimeFormat('zh-TW', { month: '2-digit', day: '2-digit' }),
  en: new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' })
};
/** Localized compact month/day label (e.g. 12/28 or Dec 28) via Intl.DateTimeFormat. */
function fmtShortDate(dateStr) {
  if (!isValidDate(dateStr)) return String(dateStr || '');
  return (SHORT_DATE_FMT[lang] || SHORT_DATE_FMT.zh).format(parseDate(dateStr));
}

/* ── Photo lifecycle hooks (populated by js/photos.js via registerPhotoHooks) ── */
const PHOTO_HOOK_DEFAULTS = {
  saveForJob: () => Promise.resolve(true),
  getForJob: () => Promise.resolve([]),
  loadPhotos: () => Promise.resolve([]),
  putDraftPhoto: () => Promise.resolve(false),
  getDraftPhoto: () => Promise.resolve(null),
  getDraftPhotos: () => Promise.resolve(new Map()),
  deleteDraftPhotos: () => Promise.resolve(),
  listDraftPhotoIds: () => Promise.resolve([]),
  appendToMeal: () => Promise.resolve(null),
  removeById: () => Promise.resolve(),
  decorate: () => Promise.resolve(),
  prune: () => Promise.resolve(),
  exportFor: () => Promise.resolve([]),
  importList: () => Promise.resolve(),
  scheduleCloudSync: () => {},
  clear: () => Promise.resolve(),
  renderSettings: () => Promise.resolve(),
  renderViewer: () => {},
  viewerMealId: () => null
};
const photoHooks = { ...PHOTO_HOOK_DEFAULTS };
/** Registers lifecycle hooks from photos.js (or test doubles); missing keys retain safe no-op defaults. */
function registerPhotoHooks(hooks) {
  if (!hooks || typeof hooks !== 'object') return;
  for (const key of Object.keys(PHOTO_HOOK_DEFAULTS)) {
    if (typeof hooks[key] === 'function') {
      photoHooks[key] = (...args) => (typeof hooks[key] === 'function' ? hooks[key](...args) : PHOTO_HOOK_DEFAULTS[key](...args));
    }
  }
}
