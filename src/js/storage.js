'use strict';
/* =====================================================================
 * NutriLens AI — persistence, cloud sync, sanitizers, migrations & backups
 * ===================================================================== */

/* ── 3. Persistence & migrations ────────────────────────────────────── */

/** Thin localStorage wrapper. Every access is guarded because storage can be
 *  disabled (private mode, blocked site data) or full. */
/**
 * Where store keeps its strings. On GitHub Pages: localStorage. In the Claude build, localStorage may be missing or
 * emptied, so the strings live in memory, are mirrored to localStorage when it works, and every change is sent to the
 * viewer's private cloud store (see cloud); `load` puts a value back from the cloud without sending it again.
 */
const kv = (() => {
  if (!IS_CLAUDE) {
    return { get: k => localStorage.getItem(k), set: (k, v) => localStorage.setItem(k, v), del: k => localStorage.removeItem(k) };
  }
  const mem = new Map(), mirror = fn => { try { fn(); } catch { /* the cloud copy still holds it */ } };
  mirror(() => {
    for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k?.startsWith('nutrilens_')) mem.set(k, localStorage.getItem(k)); }
  });
  return {
    get: k => (mem.has(k) ? mem.get(k) : null),
    set(k, v) {
      v = String(v); const before = mem.has(k) ? mem.get(k) : null; if (before === v) return;
      mem.set(k, v); mirror(() => localStorage.setItem(k, v)); cloud.touch(k, before, v);
    },
    del(k) { if (!mem.has(k)) return; const before = mem.get(k); mem.delete(k); mirror(() => localStorage.removeItem(k)); cloud.touch(k, before, null); },
    load(k, v) {
      if (v === null) { mem.delete(k); mirror(() => localStorage.removeItem(k)); } else { mem.set(k, v); mirror(() => localStorage.setItem(k, v)); }
    }
  };
})();

const _dbCache = new Map();
function cachedRead(key, parse) {
  let raw = null;
  try { raw = kv.get(key); } catch { raw = null; }
  const hit = _dbCache.get(key);
  if (hit && hit.raw === raw) return hit.val;
  let parsed;
  try { parsed = raw === null ? null : JSON.parse(raw); } catch { parsed = null; }
  const val = parse(parsed);
  _dbCache.set(key, { raw, val });
  return val;
}
const store = {
  get(key, fallback) { try { const raw = kv.get(key); return raw === null ? fallback : JSON.parse(raw); } catch { return fallback; } },
  set(key, value) {
    try { kv.set(key, JSON.stringify(value)); _dbCache.delete(key); return true; }
    catch { toast(t('storageFail'), 'error'); return false; }
  },
  str(key, fallback = '') { try { return kv.get(key) ?? fallback; } catch { return fallback; } },
  setStr(key, value) { try { kv.set(key, value); _dbCache.delete(key); return true; } catch { return false; } },
  has(key) { try { return kv.get(key) !== null; } catch { return false; } },
  del(key) { try { kv.del(key); _dbCache.delete(key); } catch { /* storage unavailable: ignore */ } },
  /** Atomic multi-key write: snapshots prior values and rolls back every touched key on any QuotaExceededError. */
  transaction(entries) {
    const prev = new Map();
    for (const [k] of entries) {
      if (!prev.has(k)) {
        try { prev.set(k, kv.get(k)); } catch { prev.set(k, null); }
      }
    }
    try {
      for (const [k, v, raw] of entries) {
        if (v === undefined) kv.del(k);
        else kv.set(k, raw ? String(v) : JSON.stringify(v));
        _dbCache.delete(k);
      }
      return true;
    } catch {
      for (const [k, old] of prev) {
        try { if (old === null) kv.del(k); else kv.set(k, old); } catch { /* best-effort rollback */ }
        _dbCache.delete(k);
      }
      toast(t('storageFail'), 'error');
      return false;
    }
  }
};
lang = detectInitialLang();

/* Claude build populates these in js/cloud.js (omitted from standard GitHub Pages bundle). */
let mergeStampMap = a => (typeof a === 'string' && a ? a : '{}');
let cloud = {
  col: null, photoCol: null, failed: false, why: '', quiet: false,
  touch() {}, start: async () => 'ok', flush: async () => {}, refresh: async () => {}, clock: () => Date.now()
};
let cloudOverlay = { show() {}, hide() {}, ask: async () => 'offline' };

/* Sanitizers: everything read from storage or an imported file passes through these. */
const sanitizeItem = it => {
  const out = {
    name: String(it?.name ?? '').slice(0, 80), weight: Math.max(0, num(it?.weight)),
    cal: Math.max(0, num(it?.cal)), p: Math.max(0, num(it?.p)), c: Math.max(0, num(it?.c)), f: Math.max(0, num(it?.f))
  };
  if (Number.isInteger(it?.groupIdx) && it.groupIdx >= 0 && it.groupIdx < CONFIG.photos.maxPerMeal) out.groupIdx = it.groupIdx;
  if (typeof it?.groupLabel === 'string' && it.groupLabel.trim()) out.groupLabel = it.groupLabel.trim().slice(0, 40);
  const sp = num(it?.sharePct, NaN);
  if (Number.isFinite(sp) && sp >= 10 && sp <= 150 && Math.round(sp) !== 100) out.sharePct = Math.round(sp);
  return out;
};
const sanitizeMeal = m => {
  const rawId = m?.id !== null && m?.id !== undefined ? String(m.id) : '';
  return {
    id: isSafeKey(rawId) ? rawId : uid(),
    date: isValidDate(m?.date) ? m.date : todayStr(),
    time: isValidTime(m?.time) ? m.time : '12:00',
    name: String(m?.name ?? '').slice(0, 120),
    angleCount: clamp(Math.round(num(m?.angleCount, 1)), 0, CONFIG.photos.maxPerMeal),
    reasoning: String(m?.reasoning ?? '').slice(0, 2000),
    cal: Math.max(0, Math.round(num(m?.cal))), p: Math.max(0, Math.round(num(m?.p))),
    c: Math.max(0, Math.round(num(m?.c))), f: Math.max(0, Math.round(num(m?.f))),
    items: Array.isArray(m?.items) ? m.items.map(sanitizeItem) : [],
    favId: typeof m?.favId === 'string' && m.favId ? m.favId : undefined,
    photoId: typeof m?.photoId === 'string' && /^[\w-]{1,40}$/.test(m.photoId) ? m.photoId : undefined,   // key in photoStore
    source: m?.source === 'text' ? 'text' : undefined,  // analysed from a description only (no photo)
    demo: m?.demo === true ? true : undefined           // seeded demo record (see clearDemoData)
  };
};
const sanitizeFavorite = f => ({
  id: isSafeKey(f?.id) ? f.id : uid(),
  name: String(f?.name || '').slice(0, 60),
  cal: Math.max(0, num(f?.cal)), p: Math.max(0, num(f?.p)), c: Math.max(0, num(f?.c)), f: Math.max(0, num(f?.f)),
  reasoning: String(f?.reasoning || '').slice(0, 200), items: Array.isArray(f?.items) ? f.items.map(sanitizeItem) : undefined
});
const sanitizeGoalEntry = g => (isValidDate(g?.from) && num(g?.cal) > 0
  ? { from: g.from, cal: Math.round(num(g.cal)), p: Math.max(0, Math.round(num(g.p))),
    c: Math.max(0, Math.round(num(g.c))), f: Math.max(0, Math.round(num(g.f))),
    ...(g.demo === true ? { demo: true } : {}) } : null);
const sanitizeGoals = (g, fallback = DEMO_GOALS) => {
  const src = g && typeof g === 'object' && !Array.isArray(g) ? g : {};
  const rawCal = num(src.cal, NaN);
  return {
    cal: rawCal > 0 ? Math.round(rawCal) : fallback.cal,
    p: Math.max(0, Math.round(num(src.p, fallback.p))),
    c: Math.max(0, Math.round(num(src.c, fallback.c))),
    f: Math.max(0, Math.round(num(src.f, fallback.f)))
  };
};
function sanitizeOptionalBound(raw, bounds) {
  if (raw === null || raw === undefined || String(raw).trim() === '') return null;
  const v = num(raw, NaN);
  return Number.isFinite(v) && v >= bounds.min && v <= bounds.max ? round1(v) : null;
}
function sanitizeCustomGoals(cg) {
  if (!cg || typeof cg !== 'object' || Array.isArray(cg)) return null;
  const rawP = num(cg.p, NaN), rawC = num(cg.c, NaN), rawF = num(cg.f, NaN);
  if (![rawP, rawC, rawF].every(v => Number.isFinite(v) && v >= 0)) return null;
  const p = Math.round(clamp(rawP, 0, CUSTOM_GOAL_MAX.macro));
  const c = Math.round(clamp(rawC, 0, CUSTOM_GOAL_MAX.macro));
  const f = Math.round(clamp(rawF, 0, CUSTOM_GOAL_MAX.macro));
  const rawCal = num(cg.cal, NaN);
  const derived = Math.round(kcalFromMacros(p, c, f));
  const cal = Number.isFinite(rawCal) && rawCal > 0
    ? Math.round(clamp(rawCal, 1, CUSTOM_GOAL_MAX.cal))
    : Math.round(clamp(derived, 0, CUSTOM_GOAL_MAX.cal));
  return cal > 0 ? { cal, p, c, f } : null;
}
function deriveGoalMode(out) {
  const def = num(out?.deficit, 0), pk = num(out?.protein_g_kg, 0);
  if (def < 0) return 'gain';
  if (def === 0) return pk >= 1.8 ? 'recomp' : 'maintain';
  return def <= 5 && pk >= 1.8 ? 'recomp' : 'lose';
}
function sanitizeCalcProfile(p) {
  const src = p && typeof p === 'object' && !Array.isArray(p) ? p : {};
  const act = num(src.activity, NaN);
  const out = {
    gender: src.gender === 'female' ? 'female' : 'male',
    activity: ACTIVITY_LEVELS.some(a => a.factor === act) ? act : DEFAULT_CALC.activity
  };
  for (const sl of ALL_CALC_SLIDERS) out[sl.key] = clamp(num(src[sl.key], DEFAULT_CALC[sl.key]), sl.min, sl.max);
  out.bodyFatPct = sanitizeOptionalBound(src.bodyFatPct, CALC_OPT_BOUNDS.bodyFatPct);
  out.targetWeight = sanitizeOptionalBound(src.targetWeight, CALC_OPT_BOUNDS.targetWeight);
  out.customGoals = sanitizeCustomGoals(src.customGoals);
  const mode = GOAL_MODES.includes(src.goalMode) ? src.goalMode : deriveGoalMode(out);
  out.goalMode = mode === 'custom' && !out.customGoals ? deriveGoalMode(out) : mode;
  out.weekendFlex = src.weekendFlex === true;
  out.weekendBoostPct = clamp(Math.round(num(src.weekendBoostPct, WEEKEND_BOOST_BOUNDS.def)),
    WEEKEND_BOOST_BOUNDS.min, WEEKEND_BOOST_BOUNDS.max);
  out.adaptiveTdee = validAdaptiveTdee(src.adaptiveTdee);
  return out;
}
/** A reference needs a name and a size containing a number; anything else is dropped. */
const sanitizeScaleRef = r => {
  const name = String(r?.name ?? '').trim().slice(0, CONFIG.scaleRefs.nameMax);
  const size = String(r?.size ?? '').trim().slice(0, CONFIG.scaleRefs.sizeMax);
  return name && /\d/.test(size) ? { id: isSafeKey(r?.id) ? r.id : uid(), name, size } : null;
};
/** Places must be known SUGGEST_PLACES ids; restrictions are one line of text. */
const sanitizeSuggestPrefs = v => ({
  places: Array.isArray(v?.places) ? [...new Set(v.places.filter(id => Object.hasOwn(SUGGEST_PLACES, id)))] : [],
  diet: cleanText(v?.diet, CONFIG.suggest.dietMax)
});
const isValidWeightEntry = w => isValidDate(w?.date) && Number.isFinite(num(w?.weight, NaN));
const isValidWaistEntry = w => isValidDate(w?.date) && Number.isFinite(num(w?.cm, NaN))
  && num(w?.cm, NaN) >= CONFIG.waist.min && num(w?.cm, NaN) <= CONFIG.waist.max;
const JOB_STATUSES = new Set(['queued', 'running', 'done', 'error', 'cancelled', 'interrupted']);
const VALID_THUMB_RE = /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/i;
function sanitizeJob(j) {
  if (!j || typeof j !== 'object' || Array.isArray(j)) return null;
  let status = JOB_STATUSES.has(j.status) ? j.status : 'error';
  if (status === 'done' && !(j.result && typeof j.result === 'object' && Array.isArray(j.result.items))) status = 'error';
  const out = { ...j, status, images: Array.isArray(j.images) ? j.images : [] };
  if ('thumb' in out && !(typeof j.thumb === 'string' && VALID_THUMB_RE.test(j.thumb))) out.thumb = '';
  return out;
}

const MODEL_ID_RE = /^[a-zA-Z0-9._:-]{1,100}$/;
const normalizeModel = raw => {
  const id = String(raw ?? '').trim().replace(/^models\//i, '');
  return MODEL_ID_RE.test(id) ? id : CONFIG.gemini.defaultModel;
};

/** Per-API-key tier cache ({ hash, tier, freeFlash, checkedAt }) stored in STORAGE_KEYS.keyTier. */
const keyTierCache = {
  get(key = db.apiKey()) {
    if (IS_CLAUDE) return null;
    const hash = keyHash(key);
    if (!hash) return null;
    const v = store.get(STORAGE_KEYS.keyTier, null);
    if (!v || typeof v !== 'object' || v.hash !== hash) return null;
    const tier = ['paid', 'free', 'unknown'].includes(v.tier) ? v.tier : 'unknown';
    const freeFlash = typeof v.freeFlash === 'string' && MODEL_ID_RE.test(v.freeFlash) ? v.freeFlash : CONFIG.gemini.defaultModel;
    return { hash, tier, freeFlash, checkedAt: Number(v.checkedAt) || 0 };
  },
  set(key, { tier = 'unknown', freeFlash, checkedAt = Date.now() } = {}) {
    if (IS_CLAUDE) return null;
    const hash = keyHash(key);
    if (!hash) return null;
    const prev = this.get(key);
    const validTier = ['paid', 'free', 'unknown'].includes(tier) ? tier : 'unknown';
    const nextFree = typeof freeFlash === 'string' && MODEL_ID_RE.test(freeFlash)
      ? freeFlash : (prev?.freeFlash || CONFIG.gemini.defaultModel);
    const entry = { hash, tier: validTier, freeFlash: nextFree, checkedAt };
    store.set(STORAGE_KEYS.keyTier, entry);
    return entry;
  },
  clear() { store.del(STORAGE_KEYS.keyTier); }
};

/** Repository: the only place that knows how each collection is stored. */
const db = {
  meals: () => cachedRead(STORAGE_KEYS.meals, v => (Array.isArray(v) ? v.map(sanitizeMeal) : [])).map(m => ({ ...m })),
  saveMeals(list) {
    const ok = store.set(STORAGE_KEYS.meals, list);
    if (ok && IS_CLAUDE) photoHooks.scheduleCloudSync();   // the cloud keeps the photos of logged meals
    return ok;
  },
  addMeal(meal) { const all = db.meals(); all.push(meal); return db.saveMeals(all); },
  updateMeal: meal => db.saveMeals(db.meals().map(m => (m.id === meal.id ? meal : m))),
  deleteMeal: id => db.saveMeals(db.meals().filter(m => m.id !== id)),

  weights: () => cachedRead(STORAGE_KEYS.weights, v => (Array.isArray(v) ? v : [])
    .filter(isValidWeightEntry)
    .map(w => ({ date: w.date, weight: num(w.weight), ...(w.demo === true ? { demo: true } : {}) }))
    .sort((a, b) => a.date.localeCompare(b.date))).map(w => ({ ...w })),
  saveWeights: list => store.set(STORAGE_KEYS.weights, list),
  upsertWeight(date, weight) {
    const list = db.weights(), idx = list.findIndex(w => w.date === date);
    if (idx >= 0) list[idx] = { date, weight }; else list.push({ date, weight });   // a real entry replaces a demo one
    return db.saveWeights(list);
  },

  waists: () => cachedRead(STORAGE_KEYS.waists, v => (Array.isArray(v) ? v : [])
    .filter(isValidWaistEntry)
    .map(w => ({ date: w.date, cm: round1(num(w.cm)) }))
    .sort((a, b) => a.date.localeCompare(b.date))).map(w => ({ ...w })),
  saveWaists: list => store.set(STORAGE_KEYS.waists, list),
  upsertWaist(date, cm) {
    const list = db.waists(), idx = list.findIndex(w => w.date === date);
    if (idx >= 0) list[idx] = { date, cm: round1(cm) }; else list.push({ date, cm: round1(cm) });
    return db.saveWaists(list);
  },
  deleteWaist: date => db.saveWaists(db.waists().filter(w => w.date !== date)),

  /** Current goals: what the calculator shows and today is measured against. */
  goals: () => ({ ...cachedRead(STORAGE_KEYS.goals, v => sanitizeGoals(v || {})) }),
  goalHistory: () => cachedRead(STORAGE_KEYS.goalHistory, v => (Array.isArray(v)
    ? v.map(sanitizeGoalEntry).filter(Boolean).sort((a, b) => a.from.localeCompare(b.from)) : [])).map(g => ({ ...g })),
  /** The goals that applied on `date` (with optional weekend flexibility), so a later change never rewrites past days. */
  goalsFor: date => goalsForWeekday(goalsOn(db.goalHistory(), date) || db.goals(), date, db.calcProfile()),
  /** Sets new goals, in force from `from` (default today) until the next change. */
  saveGoals(goals, from = todayStr()) {
    db.saveGoalHistory(withGoalChange(db.goalHistory(), goals, from));
    return store.set(STORAGE_KEYS.goals, goals);
  },
  saveGoalHistory: list => store.set(STORAGE_KEYS.goalHistory, list),
  /** Replaces the whole history with one set of goals, in force from `from` (first visit, "clear all", old backups). */
  resetGoals(goals, from = todayStr(), { demo = false } = {}) {
    db.saveGoalHistory([{ from, ...goals, ...(demo ? { demo: true } : {}) }]);
    return store.set(STORAGE_KEYS.goals, goals);
  },
  /** Earliest date with a meal or weight, or today: goals of unknown age are taken to apply from there. */
  firstRecordedDate: () => [...db.meals(), ...db.weights()].map(r => r.date).sort()[0] || todayStr(),
  calcProfile: () => {
    const p = cachedRead(STORAGE_KEYS.calc, v => sanitizeCalcProfile(v || {}));
    return { ...p, ...(p.customGoals ? { customGoals: { ...p.customGoals } } : {}) };
  },
  saveCalcProfile: profile => store.set(STORAGE_KEYS.calc, profile),
  clearRecalcSnooze() {
    const rem = store.get(STORAGE_KEYS.reminders, null);
    if (!rem || typeof rem !== 'object' || !('recalcSnoozedAt' in rem)) return;
    const next = { ...rem };
    delete next.recalcSnoozedAt;
    store.set(STORAGE_KEYS.reminders, next);
  },

  favs: () => cachedRead(STORAGE_KEYS.favs, v => (Array.isArray(v) ? v.map(sanitizeFavorite).filter(f => f.name) : [...DEFAULT_FAVORITES]))
    .map(f => ({ ...f })),
  saveFavs: list => store.set(STORAGE_KEYS.favs, list),

  scaleRefs: () => cachedRead(STORAGE_KEYS.scaleRefs, v => (Array.isArray(v) ? v.map(sanitizeScaleRef).filter(Boolean) : [])).map(r => ({ ...r })),
  saveScaleRefs: list => store.set(STORAGE_KEYS.scaleRefs, list),
  scaleRefsOn: () => cachedRead(STORAGE_KEYS.scaleRefsOn, v => (Array.isArray(v) ? v.filter(id => typeof id === 'string') : [])).slice(),
  saveScaleRefsOn: ids => store.set(STORAGE_KEYS.scaleRefsOn, ids),

  jobs: () => {
    const v = store.get(STORAGE_KEYS.jobs, []);
    return Array.isArray(v) ? v.map(sanitizeJob).filter(Boolean) : [];
  },
  saveJobs: list => store.set(STORAGE_KEYS.jobs, list),
  clearJobs: () => store.del(STORAGE_KEYS.jobs),

  /** The Claude build needs no key: a fixed stand-in keeps every "is a key set?" check true. */
  apiKey: () => (IS_CLAUDE ? 'claude' : store.str(STORAGE_KEYS.apiKey).trim()),
  rawApiKey: () => store.str(STORAGE_KEYS.apiKey),
  saveApiKey: key => store.setStr(STORAGE_KEYS.apiKey, key),
  hasModelSetting: () => store.has(STORAGE_KEYS.model),
  saveModel: model => store.setStr(IS_CLAUDE ? STORAGE_KEYS.claudeModel : STORAGE_KEYS.model, model),
  clearApiKey: () => { store.del(STORAGE_KEYS.apiKey); store.del(STORAGE_KEYS.model); },
  /** User's model preference: 'auto' (default when unset) or a concrete pinned model ID. */
  modelSetting: () => {
    if (IS_CLAUDE) return claudeAI.validModel(store.str(STORAGE_KEYS.claudeModel));
    const raw = store.str(STORAGE_KEYS.model).trim();
    if (!raw || raw === AUTO_MODEL) return AUTO_MODEL;
    return normalizeModel(raw);
  },
  /** Concrete model ID for callers that need a single model (validation, suggestions, backward compat). */
  model: () => {
    if (IS_CLAUDE) return claudeAI.validModel(store.str(STORAGE_KEYS.claudeModel));
    if (!isAutoModel()) return db.modelSetting();
    const cached = keyTierCache.get();
    if (cached?.tier === 'paid') return CONFIG.gemini.autoRoutes.paidNoLabel.model;
    return cached?.freeFlash || CONFIG.gemini.defaultModel;
  },
  /** Precise is the default (validation: ~89% vs ~77% kcal accuracy); only an explicit choice selects standard. */
  analysisMode: () => (store.str(STORAGE_KEYS.analysisMode) === 'standard' ? 'standard' : 'precise'),
  saveAnalysisMode: mode => store.setStr(STORAGE_KEYS.analysisMode, mode === 'standard' ? 'standard' : 'precise'),
  theme: (fallback = 'light') => store.str(STORAGE_KEYS.theme, fallback),
  saveTheme: th => store.setStr(STORAGE_KEYS.theme, th),
  saveLang: l => store.setStr(STORAGE_KEYS.lang, l),
  setCleared: on => (on ? store.setStr(STORAGE_KEYS.cleared, 'true') : store.del(STORAGE_KEYS.cleared)),
  hasCalcProfile: () => store.has(STORAGE_KEYS.calc),
  lastBackup: () => store.str(STORAGE_KEYS.lastBackup),
  photoRetention: () => (store.str(STORAGE_KEYS.photoRetention) === 'forever' ? 'forever' : 'days'),
  savePhotoRetention: v => store.setStr(STORAGE_KEYS.photoRetention, v === 'forever' ? 'forever' : 'days'),
  hasHint: key => store.has(key),
  markHint: key => store.setStr(key, '1'),
  reminders: () => { const v = store.get(STORAGE_KEYS.reminders, {}); return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; },
  patchReminders: patch => store.set(STORAGE_KEYS.reminders, { ...db.reminders(), ...patch }),
  clearReminders: () => store.del(STORAGE_KEYS.reminders),
  draft: () => store.get(STORAGE_KEYS.draft, null),
  saveDraft: data => store.set(STORAGE_KEYS.draft, data),
  clearDraft: () => store.del(STORAGE_KEYS.draft),
  onboarding: () => store.get(STORAGE_KEYS.onboarding, {}),
  saveOnboarding: data => store.set(STORAGE_KEYS.onboarding, data),
  suggestPrefs: () => sanitizeSuggestPrefs(store.get(STORAGE_KEYS.suggestPrefs, {})),
  saveSuggestPrefs: patch => store.set(STORAGE_KEYS.suggestPrefs, { ...db.suggestPrefs(), ...patch }),
  suggestCache: () => store.get(STORAGE_KEYS.suggestCache, null),
  saveSuggestCache: data => store.set(STORAGE_KEYS.suggestCache, data),
  clearSuggestData: () => { store.del(STORAGE_KEYS.suggestPrefs); store.del(STORAGE_KEYS.suggestCache); },
  validationCases: () => { const v = store.get(STORAGE_KEYS.validation, []); return Array.isArray(v) ? v : []; },
  saveValidationCases: list => store.set(STORAGE_KEYS.validation, list),
  clearValidation: () => store.del(STORAGE_KEYS.validation),
  searchOff: () => store.str(STORAGE_KEYS.searchOff),
  saveSearchOff: raw => store.setStr(STORAGE_KEYS.searchOff, raw),
  clearSearchOff: () => store.del(STORAGE_KEYS.searchOff),
  modelCooldown: () => store.get(STORAGE_KEYS.modelCooldown, null),
  saveModelCooldown: data => store.set(STORAGE_KEYS.modelCooldown, data),
  clearModelCooldown: () => store.del(STORAGE_KEYS.modelCooldown),
  perfLog: () => perfLog.all(),
  recordPerf: record => perfLog.push(record)
};
const isAutoModel = () => !IS_CLAUDE && db.modelSetting() === AUTO_MODEL;

/** Local-only diagnostics, one record per analysis (upsert merges retries on the same job id). Never contains key/photos/notes. */
const perfLog = {
  all: () => { const v = store.get(STORAGE_KEYS.perfLog, []); return Array.isArray(v) ? v : []; },
  push(record) {
    if (!IS_CLAUDE) apiUsage.record(record);
    store.set(STORAGE_KEYS.perfLog, [...perfLog.all(), record].slice(-CONFIG.perfLog.maxRecords));
  },
  upsert(record) {
    const hasBillable = runs => Array.isArray(runs) && runs.some(r => r && typeof r.model === 'string' && r.model && r.result !== 'aborted');
    const list = perfLog.all();
    const idx = record?.id ? list.findIndex(r => r?.id === record.id) : -1;
    if (idx < 0) {
      const runs = Array.isArray(record?.runs) ? record.runs : [];
      const nextRec = { ...record, foldedRunCount: runs.length, opCounted: hasBillable(runs) };
      if (!IS_CLAUDE) apiUsage.record(nextRec);
      store.set(STORAGE_KEYS.perfLog, [...list, nextRec].slice(-CONFIG.perfLog.maxRecords));
      return;
    }
    const prev = list[idx];
    const prevRuns = Array.isArray(prev?.runs) ? prev.runs : [];
    const newRuns = Array.isArray(record?.runs) ? record.runs : [];
    const prevFolded = Number.isInteger(prev?.foldedRunCount) ? prev.foldedRunCount : prevRuns.length;
    const prevOpCounted = typeof prev?.opCounted === 'boolean' ? prev.opCounted : hasBillable(prevRuns);
    const mergedRuns = [...prevRuns, ...newRuns];
    const merged = {
      ...prev, ...record,
      runs: mergedRuns,
      totalMs: num(prev?.totalMs, 0) + num(record?.totalMs, 0),
      foldedRunCount: mergedRuns.length,
      opCounted: prevOpCounted || hasBillable(newRuns)
    };
    if (!IS_CLAUDE) apiUsage.record(merged, { fromRunIdx: prevFolded, countOp: !prevOpCounted });
    list[idx] = merged;
    store.set(STORAGE_KEYS.perfLog, list.slice(-CONFIG.perfLog.maxRecords));
  },
  clear: () => store.del(STORAGE_KEYS.perfLog)
};

/** Local-only 6-month daily API usage & cost ledger, auto-seeded once from existing perfLog records. */
const apiUsage = {
  get() {
    if (IS_CLAUDE) return { v: 1, seeded: true, byDate: {} };
    const saved = store.get(STORAGE_KEYS.apiUsage, null);
    if (saved && typeof saved === 'object' && !Array.isArray(saved)
      && saved.byDate && typeof saved.byDate === 'object' && !Array.isArray(saved.byDate)) return saved;
    let ledger = { v: 1, seeded: true, byDate: {} };
    if (typeof foldPerfIntoUsage === 'function') {
      const existing = perfLog.all();
      if (existing.length) {
        for (const rec of existing) ledger = foldPerfIntoUsage(ledger, rec);
        store.set(STORAGE_KEYS.apiUsage, ledger);
      }
    }
    return ledger;
  },
  record(rec, opts = {}) {
    if (IS_CLAUDE || typeof foldPerfIntoUsage !== 'function') return;
    const next = foldPerfIntoUsage(this.get(), rec, CONFIG.gemini.usageRetentionDays, todayStr(), opts);
    store.set(STORAGE_KEYS.apiUsage, next);
  },
  clear() {
    store.set(STORAGE_KEYS.apiUsage, { v: 1, seeded: true, byDate: {} });
  }
};

/** Local-only daily cached USD->TWD exchange rate ({ date, rate, sourceDate, fetchedAt }). */
const fxCache = {
  get() {
    if (IS_CLAUDE) return null;
    const raw = store.get(STORAGE_KEYS.fxRate, null);
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const rate = Number(raw.rate);
    if (!Number.isFinite(rate) || rate < 10 || rate > 100) return null;
    return {
      date: typeof raw.date === 'string' && DATE_RE.test(raw.date) ? raw.date : null,
      rate,
      sourceDate: typeof raw.sourceDate === 'string' && DATE_RE.test(raw.sourceDate) ? raw.sourceDate : null,
      fetchedAt: Number(raw.fetchedAt) || 0
    };
  },
  set(entry) {
    store.set(STORAGE_KEYS.fxRate, entry);
    return entry;
  },
  clear() { store.del(STORAGE_KEYS.fxRate); }
};

/**
 * Ordered data migrations, applied once per browser. Append new entries at the
 * end and never edit shipped ones; the stored schema version is the number of
 * migrations already applied. A migration may return a notice { key, vars }.
 */
const MIGRATIONS = [
  // 1: (retired) moved users off gemini-3.8-flash while it was not the default. It is the
  //    default again and per-model timeouts handle its stalls, so this is now a no-op;
  //    the slot stays so the stored schema version keeps its meaning.
  () => null,
  // 2: favorites were matched to meals by name; give each favorite an id and link existing meals by name once.
  () => {
    const favs = store.get(STORAGE_KEYS.favs, null);
    if (!Array.isArray(favs)) return null;                    // still using DEFAULT_FAVORITES, which have ids
    favs.forEach(f => { f.id ||= uid(); });
    store.set(STORAGE_KEYS.favs, favs);
    const meals = store.get(STORAGE_KEYS.meals, null);
    if (Array.isArray(meals)) store.set(STORAGE_KEYS.meals, linkMealsToFavoritesByName(meals, favs));
    return null;
  },
  // 3: goals were one global setting; start a history so later changes leave past days as they were.
  //    Past goals were never recorded, so the current ones apply from the first recorded day.
  () => {
    const goals = store.get(STORAGE_KEYS.goals, null);
    if (!goals || store.has(STORAGE_KEYS.goalHistory)) return null;
    const rawM = store.get(STORAGE_KEYS.meals, []), rawW = store.get(STORAGE_KEYS.weights, []);
    const dates = [...(Array.isArray(rawM) ? rawM : []), ...(Array.isArray(rawW) ? rawW : [])].map(r => r?.date).filter(d => DATE_RE.test(d));
    const from = dates.length ? dates.sort()[0] : todayStr();
    store.set(STORAGE_KEYS.goalHistory, [{ from, ...goals }]);
    return null;
  }
];
function runMigrations() {
  const applied = Math.max(0, Math.floor(num(store.str(STORAGE_KEYS.schemaVersion, '0'))));
  const notices = MIGRATIONS.slice(applied).map(migrate => migrate()).filter(Boolean);
  store.setStr(STORAGE_KEYS.schemaVersion, String(MIGRATIONS.length));
  return notices;
}

/* ── Demo data, seeding, job persistence & backup I/O ───────────────── */
/* 10.11 Demo data & top banner
 * Seeded demo meals/weights carry `demo: true`, and demo favorites keep their fixed
 * DEFAULT_FAVORITES ids, so all three can be removed precisely without touching anything
 * the user logged while exploring. Meals the user quick-logged from a demo favorite stay
 * (they are real records); only their link to the removed favorite is dropped. */
const DEMO_FAV_IDS = new Set(DEFAULT_FAVORITES.map(f => f.id));
const hasDemoData = () => db.meals().some(m => m.demo) || db.weights().some(w => w.demo);
const isSameGoals = (a, b) => !!a && !!b && ['cal', 'p', 'c', 'f'].every(k => a[k] === b[k]);
const isDemoProfile = p => ['gender', 'weight', 'height', 'age', 'activity', 'deficit', 'protein_g_kg', 'fat_pct']
  .every(k => p[k] === DEMO_CALC[k]) && p.bodyFatPct === null && p.targetWeight === null
  && p.goalMode !== 'custom' && !p.weekendFlex && p.adaptiveTdee === null;
function clearDemoData() {
  const hadDemo = hasDemoData();
  db.saveMeals(db.meals().filter(m => !m.demo).map(m => DEMO_FAV_IDS.has(m.favId) ? { ...m, favId: undefined } : m));
  db.saveWeights(db.weights().filter(w => !w.demo));
  db.saveFavs(db.favs().filter(f => !DEMO_FAV_IDS.has(f.id)));
  const history = db.goalHistory(), prof = db.calcProfile();
  const kept = history.filter((g, idx) => {
    if (g.demo) return false;
    if (hadDemo && idx === 0 && isSameGoals(g, DEMO_GOALS) && (history.length > 1 || isDemoProfile(prof))) return false;
    return true;
  });
  if (kept.length !== history.length) db.saveGoalHistory(kept);
}

/**
 * Adds the demo records next to whatever is already stored — it never replaces real data.
 * Previous demo records are replaced, demo weights skip dates that already have a real
 * weight, and missing built-in favorites are added. `withProfile` (first visit only) also
 * sets the demo goals and calculator profile.
 */
function seedDemo({ withProfile = false } = {}) {
  const today = todayStr();
  const rawW = store.get(STORAGE_KEYS.weights, []);
  const realWeights = (Array.isArray(rawW) ? rawW : []).filter(w => isValidWeightEntry(w) && !w.demo);
  const taken = new Set(realWeights.map(w => w.date));
  const demoWeights = [[10, 73.5], [8, 73.1], [6, 72.8], [4, 72.5], [2, 72.2], [0, 72.0]]
    .map(([daysAgo, weight]) => ({ date: shiftDate(today, -daysAgo), weight, demo: true })).filter(w => !taken.has(w.date));
  db.saveWeights([...realWeights, ...demoWeights]);
  db.saveMeals([...db.meals().filter(m => !m.demo),
    {
      id: uid(), demo: true, date: today, time: '08:20', name: '全麥酪梨水波蛋吐司＋拿鐵', angleCount: 2,
      reasoning: '全麥吐司 65g、水波蛋 50g、酪梨 45g、拿鐵 240ml。', cal: 459, p: 21, c: 42, f: 23,
      items: [
        { name: '厚切全麥吐司', weight: 65, cal: 166, p: 6, c: 31, f: 2 },
        { name: '水波蛋與酪梨切片', weight: 95, cal: 179, p: 7, c: 4, f: 15 },
        { name: '無糖鮮奶拿鐵', weight: 240, cal: 114, p: 8, c: 7, f: 6 }
      ]
    },
    {
      id: uid(), demo: true, date: shiftDate(today, -1), time: '12:30', name: '舒肥迷迭香雞胸餐盒（佐紫米飯）', angleCount: 2,
      reasoning: '紫米飯 160g、舒肥雞胸肉 130g、綠花椰與時蔬 150g。', cal: 579, p: 43, c: 68, f: 15,
      items: [
        { name: '舒肥迷迭香雞胸肉', weight: 130, cal: 207, p: 36, c: 0, f: 7 },
        { name: '紫米五穀飯', weight: 160, cal: 262, p: 5, c: 56, f: 2 },
        { name: '時令溫野菜', weight: 150, cal: 110, p: 2, c: 12, f: 6 }
      ]
    }
  ]);
  const favs = db.favs(), favIds = new Set(favs.map(f => f.id));
  db.saveFavs([...favs, ...DEFAULT_FAVORITES.filter(f => !favIds.has(f.id))]);
  if (withProfile) { db.saveCalcProfile(DEMO_CALC); db.resetGoals(DEMO_GOALS, today, { demo: true }); }
}
/** First visit gets demo data; later visits only backfill missing goals. */
function initData({ unknownUser = false } = {}) {
  restoreJobs();
  runMigrations().forEach(n => setTimeout(() => toast(t(n.key, n.vars)), 900));
  const firstVisit = !store.has(STORAGE_KEYS.weights) && !store.has(STORAGE_KEYS.meals);
  const isNewUser = firstVisit && store.str(STORAGE_KEYS.cleared) !== 'true' && !unknownUser;
  // Existing users (any stored data) never see the onboarding; new users get demo data plus the welcome screen.
  if (!store.has(STORAGE_KEYS.onboarding) && !unknownUser) onboarding.save({ status: isNewUser ? 'new' : 'done', step: 0 });
  if (isNewUser) seedDemo({ withProfile: true });
  else if (!store.has(STORAGE_KEYS.goals)) db.resetGoals(goalsFromMacros(computeMacros(db.calcProfile())), db.firstRecordedDate());
  // The current goals may have been changed by a version without goal history (e.g. the site was
  // opened in an older cached copy): record that change from today so today uses the current goals.
  else {
    const history = db.goalHistory(), cur = db.goals(), active = goalsOn(history, todayStr());
    if (!active || !isSameGoals(active, cur)) db.saveGoalHistory(withGoalChange(history, cur, todayStr()));
  }
}

function persistJobs() {
  for (const j of state.jobs) if (j.status === 'done' && j.images.length > 1) j.images = j.images.slice(0, 1);   // keep one preview in memory
  while (state.jobs.length > CONFIG.jobs.maxStored) {                     // drop the oldest finished job, never a running or queued one
    const i = state.jobs.findIndex(j => j.status !== 'running' && j.status !== 'queued');
    if (i < 0) break;
    state.jobs.splice(i, 1);
  }
  // Keep full-size Base64 images out of localStorage (originals live in IndexedDB photoStore) to prevent quota deadlocks.
  const slim = state.jobs.map(({ images, thumb, liveStatus: _ls, groups, ...meta }) => ({
    ...meta,
    images: [],
    ...(Array.isArray(groups) ? {
      groups: groups.map(({ result, ...g }) => (meta.status === 'done' ? g : { ...g, ...(result ? { result } : {}) }))
    } : {}),
    ...(typeof thumb === 'string' && thumb.length <= 12_000 ? { thumb } : {})
  }));
  return db.saveJobs(slim);
}
function restoreJobs() {
  state.jobs = db.jobs().map(j => (j.status === 'running'
    ? { ...j, status: 'interrupted', error: t('jobInterrupted'),
      autoResumePending: !IS_CLAUDE && (j.autoResumeCount || 0) < CONFIG.jobs.maxAutoResumes }
    : j));
}

function exportCSV() {
  const rows = [['Date', 'Time', 'Meal', 'Angles', 'Calories(kcal)', 'Protein(g)', 'Carbs(g)', 'Fat(g)', 'Items'],
    ...db.meals().map(m => [m.date, m.time, m.name, m.angleCount, m.cal, m.p, m.c, m.f, m.items.map(i => `${i.name}(${Math.round(i.weight)}g)`).join('; ')])];
  download(new Blob(['\ufeff' + rows.map(r => r.map(csvCell).join(',')).join('\n')], { type: 'text/csv;charset=utf-8;' }), `NutriLens_${todayStr()}.csv`)
    .then(ok => { if (ok) toast(t('csvDone')); });
}

/** The backup file: every record, plus the photos of logged meals still on this device ({ id, date, images }). */
async function exportJSON() {
  if (exportJSON.busy) return toast(t('backupPreparing', { i: 0, n: 0 }));
  exportJSON.busy = true;
  try {
    const started = Date.now(), meals = db.meals();
    const ids = meals.filter(m => !m.demo).map(m => m.photoId);
    toast(t('backupPreparing', { i: 0, n: new Set(ids.filter(Boolean)).size }));    // answer the tap at once
    const data = {
      goals: db.goals(), goalHistory: db.goalHistory(), calcProfile: db.calcProfile(), weights: db.weights(), waists: db.waists(), meals,
      favorites: db.favs(), scaleRefs: db.scaleRefs(), scaleRefsOn: db.scaleRefsOn(), suggestPrefs: suggestPrefs(), exportedAt: new Date().toISOString(),
      photos: await photoHooks.exportFor(ids, (i, n) => toast(t('backupPreparing', { i, n })))
    };
    const jsonText = data.photos.length ? JSON.stringify(data) : JSON.stringify(data, null, 2);
    const save = () => download(new Blob([jsonText], { type: 'application/json' }), `NutriLens_Backup_${todayStr()}.json`)
      .then(ok => {                // only a file that was really handed over counts as a backup
        if (!ok) return;
        store.setStr(STORAGE_KEYS.lastBackup, todayStr());
        toast(t('backupDone')); renderBanner(); renderBackupStatus();
      });
    // The Claude build's save asks the viewer itself. On the plain site, reading many photos can outlast the tap's
    // permission to download (iOS allows about a second): then a second tap, on a notice that stays until it is used.
    if (IS_CLAUDE || Date.now() - started < 800) await save();
    else toast(t('backupReady'), 'success', { label: t('backupSave'), run: save, sticky: true });
  } finally { exportJSON.busy = false; }
}
const IMPORT_KEYS = ['goals', 'goalHistory', 'calcProfile', 'weights', 'waists', 'meals', 'favorites', 'scaleRefs', 'suggestPrefs', 'photos'];
/** Restores a backup made by exportJSON. Each section is optional and sanitized. */
function importJSON(file, onDone = null) {
  if (!file) return;
  const reader = new FileReader();
  reader.onload = e => {
    try {
      const d = JSON.parse(e.target.result);
      if (typeof d !== 'object' || d === null || Array.isArray(d) || !IMPORT_KEYS.some(k => Object.hasOwn(d, k))) {
        throw new Error('invalid backup');
      }
      const writes = [];
      let pendingGoals = null;
      const history = Array.isArray(d.goalHistory)
        ? d.goalHistory.map(sanitizeGoalEntry).filter(Boolean).sort((a, b) => a.from.localeCompare(b.from)) : [];
      if (d.goals && typeof d.goals === 'object' && !Array.isArray(d.goals)) {
        const rawCal = num(d.goals.cal, NaN);
        if (rawCal > 0) {
          const goals = {
            cal: Math.round(rawCal), p: Math.max(0, Math.round(num(d.goals.p))),
            c: Math.max(0, Math.round(num(d.goals.c))), f: Math.max(0, Math.round(num(d.goals.f)))
          };
          if (history.length) { writes.push([STORAGE_KEYS.goals, goals], [STORAGE_KEYS.goalHistory, history]); }
          else pendingGoals = goals;                                    // backup made before goal history: set after the meals
        }
      } else if (history.length) {
        const latest = history.at(-1);
        writes.push(
          [STORAGE_KEYS.goalHistory, history],
          [STORAGE_KEYS.goals, { cal: latest.cal, p: latest.p, c: latest.c, f: latest.f }]
        );
      }
      if (d.calcProfile && typeof d.calcProfile === 'object' && !Array.isArray(d.calcProfile)) {
        writes.push([STORAGE_KEYS.calc, sanitizeCalcProfile(d.calcProfile)]);
      }
      const nextWeights = Array.isArray(d.weights)
        ? d.weights.filter(w => w && typeof w === 'object')
          .map(w => ({ date: w.date, weight: num(w.weight) }))
          .filter(w => isValidDate(w.date) && w.weight >= CONFIG.weight.min && w.weight <= CONFIG.weight.max)
        : null;
      if (nextWeights) writes.push([STORAGE_KEYS.weights, nextWeights]);
      if (Array.isArray(d.waists)) {
        writes.push([STORAGE_KEYS.waists, d.waists.filter(isValidWaistEntry).map(w => ({ date: w.date, cm: round1(num(w.cm)) }))]);
      }
      const nextFavs = Array.isArray(d.favorites) ? d.favorites.map(sanitizeFavorite).filter(f => f.name) : null;
      if (nextFavs) writes.push([STORAGE_KEYS.favs, nextFavs]);
      if (d.suggestPrefs && typeof d.suggestPrefs === 'object' && !Array.isArray(d.suggestPrefs)) {
        writes.push([STORAGE_KEYS.suggestPrefs, sanitizeSuggestPrefs(d.suggestPrefs)]);
      }
      if (Array.isArray(d.scaleRefs)) {
        writes.push(
          [STORAGE_KEYS.scaleRefs, d.scaleRefs.map(sanitizeScaleRef).filter(Boolean).slice(0, CONFIG.scaleRefs.max)],
          [STORAGE_KEYS.scaleRefsOn, Array.isArray(d.scaleRefsOn) ? d.scaleRefsOn.filter(id => typeof id === 'string') : []]
        );
      }
      let nextMeals = null;
      if (Array.isArray(d.meals)) {
        const meals = d.meals.map(sanitizeMeal);
        // Backups made before favorites had ids: re-link by name, as migration 2 does.
        const legacy = Array.isArray(d.favorites) && d.favorites.some(f => !f?.id);
        nextMeals = legacy ? linkMealsToFavoritesByName(meals, nextFavs || db.favs()) : meals;
        writes.push([STORAGE_KEYS.meals, nextMeals]);
      }
      if (pendingGoals) {
        const earliest = [...(nextMeals ?? db.meals()), ...(nextWeights ?? db.weights())].map(r => r.date).sort()[0] || todayStr();
        writes.push(
          [STORAGE_KEYS.goalHistory, [{ from: earliest, ...pendingGoals }]],
          [STORAGE_KEYS.goals, pendingGoals]
        );
      }
      writes.push([STORAGE_KEYS.lastBackup, todayStr(), true]);         // what is stored now is also in that file
      if (!store.transaction(writes)) return;                           // rolled back; storageFail toast stays visible
      if (nextMeals && IS_CLAUDE) photoHooks.scheduleCloudSync();
      if (Array.isArray(d.photos)) photoHooks.importList(d.photos);     // backups since 2026-11-18 carry the meal photos
      clearToasts({ keepAction: false });
      modal.close(); toast(t('importOk')); renderAll(); onDone?.();
    } catch { toast(t('importBad'), 'error'); }
  };
  reader.readAsText(file);
}
async function copyDiagnostics() {
  const records = perfLog.all(); if (!records.length) return toast(t('logEmpty'), 'error');
  const text = JSON.stringify([...records].reverse(), null, 2);     // newest first: survives a truncated paste
  try { await navigator.clipboard.writeText(text); toast(t('logCopied', { n: records.length })); }
  catch { download(new Blob([text], { type: 'application/json' }), `NutriLens_diag_${todayStr()}.json`).then(ok => ok && toast(t('logDownloaded'))); }
}
/** Formatted JSON of the single newest perfLog entry, or null when empty. */
function formatLatestDiagnostic() {
  const latest = db.perfLog().at(-1);
  return latest ? JSON.stringify(latest, null, 2) : null;
}
/** Copies only the single latest diagnostic entry to clipboard (falls back to JSON download). */
async function copyLatestDiagnostic() {
  const text = formatLatestDiagnostic(); if (!text) return toast(t('logEmpty'), 'error');
  try { await navigator.clipboard.writeText(text); toast(t('logLatestCopied')); }
  catch {
    download(new Blob([text], { type: 'application/json' }), `NutriLens_diag_latest_${todayStr()}.json`)
      .then(ok => ok && toast(t('logDownloaded')));
  }
}
