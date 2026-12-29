'use strict';
/* =====================================================================
 * NutriLens AI — meal suggestions UI, diet preferences & signature cache
 * ===================================================================== */

/* 10.14 Meal suggestions (#suggestModal): options for the meals left today, proposed by the model for targets the
 * app computes (mealTargets); users can photograph what they eat or load an option into #analysisResultBox via suggest-log. */
const suggestPrefs = () => sanitizeSuggestPrefs(store.get(STORAGE_KEYS.suggestPrefs, {}));
const saveSuggestPrefs = patch => store.set(STORAGE_KEYS.suggestPrefs, { ...suggestPrefs(), ...patch });
const mealsOn = date => db.meals().filter(m => m.date === date);
/** Effective day for suggestions: in 00:00–03:59 with no meals logged on the new day yet, use yesterday if it has meals. */
function suggestContextDate(nowMin = minutesOf(nowTime())) {
  const today = todayStr();
  if (nowMin < 240 && !mealsOn(today).length) {
    const prev = shiftDate(today, -1);
    if (mealsOn(prev).length) return prev;
  }
  return today;
}
/** Remaining budget for suggestions; caps an empty new calendar day's single 00:00–03:59 night slot sensibly. */
function leftForSuggest(nowMin = minutesOf(nowTime()), slots = null) {
  const today = todayStr(), date = suggestContextDate(nowMin);
  const goals = db.goalsFor(date), meals = mealsOn(date), eaten = sumNutrients(meals);
  const left = { cal: goals.cal - eaten.cal, p: goals.p - eaten.p, c: goals.c - eaten.c, f: goals.f - eaten.f };
  const onlyNight = !slots || (slots.length === 1 && slots[0] === 'night');
  if (nowMin < 240 && date === today && !meals.length && onlyNight && left.cal > 0) {
    const night = MEAL_SLOTS.find(s => s.id === 'night');
    const cap = Math.min(left.cal, Math.max(night.minKcal, Math.round(goals.cal * 0.2)));
    if (cap < left.cal) {
      const k = cap / left.cal;
      return { cal: cap, p: Math.round(left.p * k), c: Math.round(left.c * k), f: Math.round(left.f * k) };
    }
  }
  return left;
}
/** Builds goal direction + recent 3-day intake gap context for Suggest v7 prompts and cache signatures. */
function suggestGoalContext(ctxDate = suggestContextDate()) {
  const prof = db.calcProfile(), goals = db.goalsFor(ctxDate);
  const recentGap = recentIntakeGap(db.meals(), d => db.goalsFor(d), ctxDate, 3);
  return {
    goalMode: prof.goalMode, deficit: prof.deficit,
    weekendFlex: !!prof.weekendFlex, flexTag: goals.flexTag || '', recentGap
  };
}
/** Full signature of suggestion inputs: date, day phase, language, goals, goal context, meals and preferences. */
function suggestCacheSig(nowMin = minutesOf(nowTime())) {
  const date = suggestContextDate(nowMin), g = db.goalsFor(date);
  const ctx = suggestGoalContext(date), rg = ctx.recentGap;
  const meals = mealsOn(date).map(m => `${m.id}:${m.cal}:${m.p}:${m.c}:${m.f}`).join(',');
  const prefs = suggestPrefs(), places = [...prefs.places].sort().join(',');
  const phase = nowMin < 240 ? 'late' : 'day';
  const ctxSig = `${ctx.goalMode}:${ctx.deficit}:${ctx.flexTag}:${rg.loggedDays}:${rg.avgCalGap}:${rg.avgProteinGap}`;
  return [todayStr(), date, phase, lang, `${g.cal}:${g.p}:${g.c}:${g.f}`, ctxSig, meals, `${places}|${prefs.diet}`].join('|');
}
const VALID_SLOTS = new Set(MEAL_SLOTS.map(s => s.id));
/** Today's last result, kept until meals, goals, language or suggestion preferences change. */
const cachedSuggestion = () => {
  const c = store.get(STORAGE_KEYS.suggestCache, null);
  if (!(c?.v === CONFIG.suggest.promptVersion && c.date === todayStr() && c.sig === suggestCacheSig())) return null;
  const slots = Array.isArray(c.slots) ? [...new Set(c.slots.filter(id => VALID_SLOTS.has(id)))] : [];
  const res = c.result && typeof c.result === 'object' ? c.result : null;
  const meals = Array.isArray(res?.meals) ? res.meals.filter(m => m && VALID_SLOTS.has(m.slot) && Array.isArray(m.options)) : [];
  return { ...c, slots: slots.length ? slots : null, result: res && meals.length ? { ...res, meals } : null };
};

function openSuggest() {
  if (!state.suggest?.busy) {                        // a running request keeps its state when the dialog is reopened
    const cache = cachedSuggestion(), now = nowTime(), nowMin = minutesOf(now);
    const ctxMeals = mealsOn(suggestContextDate(nowMin));
    let slots = cache?.slots || defaultSlots(now, ctxMeals.map(m => m.time));
    if (!slots.length && leftForSuggest(nowMin).cal > 0) {
      slots = [nowMin < 240 || nowMin >= 1200 ? 'night' : nowMin < 600 ? 'breakfast' : nowMin < 900 ? 'lunch' : 'dinner'];
    }
    state.suggest = { slots,
      result: cache?.result || null, avoid: cache?.avoid || [], busy: false, correcting: false, error: '', ctrl: null };
    $('#suggestNote').value = cache?.note || '';
  }
  $('#dietPrefs').value = suggestPrefs().diet;
  renderSuggest(); modal.open('suggestModal');
}

const SUGGEST_CHIP_CLASS = {
  on: 'bg-emerald-600 border-emerald-600 text-white',
  off: 'bg-white dark:bg-night-panel border-slate-200 dark:border-night-border text-slate-700 dark:text-slate-200 '
    + 'hover:border-emerald-400 hover:bg-slate-50 dark:hover:bg-night-hover transition-colors'
};
const suggestChip = (action, id, label, on, sub = '') => `
  <button type="button" data-action="${action}" data-id="${id}" aria-pressed="${on}"
    class="inline-flex items-center gap-1 px-3 py-2 rounded-full border text-sm ${SUGGEST_CHIP_CLASS[on ? 'on' : 'off']}">
    ${on ? icon('check') : ''}${label}${sub ? `<span class="text-xs ${on ? 'text-emerald-100' : 'text-slate-500 dark:text-slate-400'}">${sub}</span>` : ''}
  </button>`;

function renderSuggest() {
  const s = state.suggest; if (!s || !$('#suggestLeft')) return;
  const now = nowTime(), nowMin = minutesOf(now), ctxDate = suggestContextDate(nowMin);
  const left = leftForSuggest(nowMin, s.slots), plan = mealTargets(left, s.slots);
  const meals = mealsOn(ctxDate), goals = db.goalsFor(ctxDate);
  const leftEl = $('#suggestLeft');
  if (left.cal > 0) {
    const raw = t('suggestLeft', { cal: fmtNum(left.cal), p: Math.max(0, left.p), c: Math.max(0, left.c), f: Math.max(0, left.f) });
    const sep = raw.includes('・') ? '・' : ' · ';
    leftEl.innerHTML = raw.split(sep).map(part => `<span class="whitespace-nowrap">${esc(part)}</span>`).join(`${sep}<wbr>`);
  } else {
    leftEl.textContent = t('suggestOver', { n: fmtNum(-left.cal) });
  }
  const hint = $('#suggestHint');
  hint.classList.toggle('hidden', !looksUnderLogged(now, goals.cal - left.cal, goals.cal, meals.length));
  hint.textContent = t('suggestFewLogged');
  const target = id => plan.meals.find(m => m.slot === id);
  $('#suggestSlots').innerHTML = MEAL_SLOTS.map(sl => {
    const m = target(sl.id);
    const sub = !m ? '' : ` · ${plan.mode === 'normal' ? t('aboutKcal', { n: fmtNum(m.cal) }) : t('suggestLight')}`;
    return suggestChip('suggest-slot', sl.id, t('slot_' + sl.id), !!m, sub);
  }).join('');
  const prefs = suggestPrefs();
  $('#suggestPlaces').innerHTML = Object.keys(SUGGEST_PLACES)
    .map(id => suggestChip('suggest-place', id, t('place_' + id), prefs.places.includes(id))).join('');
  $('#dietPrefsSummary').textContent = prefs.diet || t('dietPrefsNone');
  const run = $('#suggestRunBtn');
  run.disabled = s.busy || !s.slots.length;
  run.querySelector('span').textContent = !s.slots.length ? t('suggestPickSlot') : s.result ? t('suggestRerun') : t('suggestRun');
  $('#suggestResult').innerHTML = suggestResultHtml(s);
}

function suggestResultHtml(s) {
  if (s.busy) {
    return `<div class="flex items-center justify-between gap-3 panel p-3 text-sm">
      <span class="inline-flex items-center gap-2">
        ${icon('loader', 'animate-spin text-emerald-600 dark:text-emerald-400')}${t(s.correcting ? 'suggestCorrecting' : 'suggestBusy')}
      </span>
      <button type="button" data-action="suggest-cancel" class="btn btn-soft text-xs px-3 py-2">${t('suggestCancel')}</button></div>`;
  }
  if (s.error === 'noKey') {
    return `<div class="panel p-3 text-sm space-y-2"><p>${t('suggestNoKey')}</p>
      <button type="button" data-action="suggest-set-key" class="btn btn-primary text-sm px-4 py-2">${t('suggestSetKey')}</button></div>`;
  }
  if (s.error) return `<p class="panel p-3 text-sm text-rose-700 dark:text-rose-300">${esc(s.error)}</p>`;
  if (!s.result) return '';
  const { meals, tip, plan } = s.result;
  return `${meals.map(m => suggestMealHtml(m, plan.meals.find(x => x.slot === m.slot))).join('')}
    ${tip ? `<p class="text-sm text-emerald-800 dark:text-emerald-300">${esc(tip)}</p>` : ''}
    <div class="flex items-center justify-between gap-3 pt-1">
      <p class="text-xs text-slate-500 dark:text-slate-400">${t('suggestPhotoNote')}</p>
      <button type="button" data-action="suggest-more" class="btn btn-soft text-sm px-4 py-2 shrink-0">
        ${icon('refresh')}${t('suggestMore')}</button>
    </div>`;
}
function suggestMealHtml(meal, target) {
  return `<section class="space-y-2">
    <h4 class="text-sm font-bold flex flex-wrap items-baseline gap-x-2">${esc(t('slot_' + meal.slot))}
      ${target ? `<span class="text-xs font-normal text-slate-500 dark:text-slate-400">${t('suggestTarget', { ...target, cal: fmtNum(target.cal) })}</span>` : ''}</h4>
    ${meal.options.map((o, idx) => suggestOptionHtml(o, target, meal.slot, idx)).join('')}
  </section>`;
}
/** "白飯 大半碗（約 120 g）"; measured table values and published product values are marked, so the user sees where
 *  the numbers came from (the rest are the model's estimates). */
const SUGGEST_SOURCE_LABEL = { table: 'suggestMeasured', published: 'suggestPublished' };
const suggestFoodLine = x => {
  const g = `<span class="text-slate-500 dark:text-slate-400 whitespace-nowrap">${t('suggestGrams', { g: x.grams })}</span>`;
  const src = SUGGEST_SOURCE_LABEL[x.source]
    ? `<span class="ml-1 text-xs text-emerald-700 dark:text-emerald-400 whitespace-nowrap">${t(SUGGEST_SOURCE_LABEL[x.source])}</span>`
    : '';
  return `<li>${esc(x.name)} ${esc(x.portion)}${g}${src}</li>`;
};
const PLACE_TAG_CLASS = 'shrink-0 text-xs px-2 py-0.5 rounded-full bg-slate-100 dark:bg-night-hover text-slate-600 dark:text-slate-300';
/** One option: foods with portions, its macros, target fit, and one-tap log into #analysisResultBox. */
function suggestOptionHtml(o, target, slot = '', optIdx = 0) {
  const diff = target ? o.cal - target.cal : 0, near = !target || Math.abs(diff) <= target.cal * CONFIG.suggest.nearWithin;
  const diffText = near ? t('suggestNear') : t(diff > 0 ? 'suggestMoreKcal' : 'suggestLessKcal', { n: fmtNum(Math.abs(diff)) });
  // Calories can fit while the meal still misses on protein or is heavy in fat: say so too.
  const warnings = !target ? [] : [
    optionGap(o, target).protein > CONFIG.suggest.proteinShortAbove ? t('suggestLowProtein', { n: target.p - o.p }) : '',
    target.f > 0 && o.f > target.f * (1 + CONFIG.suggest.fatOverAbove) ? t('suggestHighFat', { n: o.f - target.f }) : ''].filter(Boolean);
  return `<article class="panel p-3 space-y-1.5">
    <div class="flex items-start justify-between gap-2">
      <h5 class="font-bold text-sm">${esc(o.title)}</h5>
      ${o.place ? `<span class="${PLACE_TAG_CLASS}">${esc(o.place)}</span>` : ''}
    </div>
    <ul class="text-sm text-slate-700 dark:text-slate-200 list-disc pl-5">${o.foods.map(suggestFoodLine).join('')}</ul>
    <div class="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
      <span class="font-bold tabular-nums">${fmtNum(o.cal)} kcal · P ${o.p} g · C ${o.c} g · F ${o.f} g</span>
      <span class="${near ? 'text-emerald-700 dark:text-emerald-400' : 'text-amber-700 dark:text-amber-400'}">${diffText}</span>
      ${warnings.map(w => `<span class="text-amber-700 dark:text-amber-400">${w}</span>`).join('')}
    </div>
    <div class="flex flex-wrap items-center justify-between gap-2 pt-1">
      ${o.why ? `<p class="text-xs text-slate-500 dark:text-slate-400 text-pretty flex-1 min-w-0">${esc(o.why)}</p>` : '<span></span>'}
      <button type="button" data-action="suggest-log" data-slot="${esc(slot)}" data-opt="${optIdx}"
        class="btn btn-soft text-xs px-3 py-1.5 shrink-0">${icon('plus')}<span data-i18n="suggestLogBtn">${t('suggestLogBtn')}</span></button>
    </div>
  </article>`;
}

/** One-tap loads a suggested option's verified items into #analysisResultBox on Today view for quick portion tweaks & Save. */
function logSuggestedOption(slot, optIdx, el = null) {
  const meal = state.suggest?.result?.meals?.find(m => m.slot === slot);
  const opt = meal?.options?.[optIdx];
  if (!opt) return false;
  if (state.analysis?.dirty && el) return confirmTwice(el, 'discardEdits', () => logSuggestedOption(slot, optIdx));
  const rawItems = Array.isArray(opt.items) && opt.items.length
    ? opt.items
    : (Array.isArray(opt.foods) ? opt.foods.map(f => ({
      name: f.name, weight: f.grams, cal: f.cal, p: f.p, c: f.c, f: f.f
    })) : []);
  if (!rawItems.length) return false;
  const now = nowTime(), ctxDate = suggestContextDate(minutesOf(now));
  const time = slotOf(now) === slot ? now : (SLOT_DEFAULT_TIME[slot] || now);
  if (typeof abortRefine === 'function') abortRefine();
  if (typeof clearFoodSearch === 'function') clearFoodSearch('analysis');
  const refineInp = $('#refineInput'); if (refineInp) refineInp.value = '';
  const editItems = rawItems.map(it => toEditableItem(it.src ? { ...it, src: { ...it.src, fromSuggest: true } } : it));
  const reasoning = opt.why || t('suggestLogReasoning', { slot: t('slot_' + slot) });
  state.analysis = {
    name: String(opt.title || '').slice(0, 120),
    reasoning, summary: reasoning,
    angleCount: 0, refCount: 0, modelUsed: '', meta: null, totalMs: 0,
    isDemo: false, precise: Array.isArray(opt.items) && opt.items.length > 0, fromSuggest: true,
    jobId: null, date: ctxDate, time, mealType: slot, dirty: false, refining: false,
    images: [], slots: [], note: '', refs: [], hasNutritionLabel: false,
    baseItems: editItems.map(it => ({ ...it, d: { ...it.d } })),
    items: editItems,
    source: 'text'
  };
  modal.close();
  if (state.tab !== 'today') switchTab('today');
  if (typeof setSelectedDate === 'function' && selectedDate() !== ctxDate) setSelectedDate(ctxDate);
  setPortion(100);
  confirmTwice.reset();
  renderAnalysis();
  toast(t('suggestLoaded', { name: opt.title }));
  $('#analysisResultBox')?.scrollIntoView?.({ behavior: scrollBehavior(), block: 'start' });
  return true;
}

/** `more`: "換一批" — the same inputs, excluding everything suggested so far today. */
async function runSuggest({ more = false } = {}) {
  const s = state.suggest; if (!s || s.busy || !s.slots.length) return;
  const key = db.apiKey();
  if (!key) { s.error = 'noKey'; renderSuggest(); return; }
  if (!IS_CLAUDE && typeof isOffline === 'function' && isOffline()) { s.error = t('suggestOffline'); renderSuggest(); return; }
  const now = nowTime(), nowMin = minutesOf(now), ctxDate = suggestContextDate(nowMin);
  const reqDate = todayStr(), reqSig = suggestCacheSig(nowMin), reqSlots = [...s.slots];
  const left = leftForSuggest(nowMin, reqSlots), plan = mealTargets(left, reqSlots), prefs = suggestPrefs();
  const note = cleanText($('#suggestNote')?.value || '', CONFIG.suggest.noteMax), avoid = more ? s.avoid : [];
  const prompt = buildSuggestPrompt({ lang, now, left, plan, note, avoid, diet: prefs.diet,
    places: prefs.places.map(id => SUGGEST_PLACES[id]), eaten: [...new Set(mealsOn(ctxDate).map(m => m.name))].slice(0, 12),
    favorites: db.favs().slice(0, CONFIG.suggest.maxFavorites), goalContext: suggestGoalContext(ctxDate) });
  const ctrl = new AbortController();
  let timer = null, outerTimeoutMs = CONFIG.gemini.timeoutMs;
  Object.assign(s, { busy: true, correcting: false, error: '', ctrl }); renderSuggest();
  // Diagnostics like an analysis (no note or restriction text): which models answered, searches, errors.
  const rec = { id: uid().slice(0, 8), at: new Date().toISOString(), mode: 'api', analysisMode: 'suggest', model: db.model(), lang,
    promptVersion: CONFIG.suggest.promptVersion, slots: reqSlots, runs: [], outcome: 'unknown', ua: navigator.userAgent };
  let arrived = false;
  try {
    const baseRoute = await resolveJobRoute(key, {}, { signal: ctrl.signal });
    const route = resolveSuggestRoute(baseRoute);
    rec.model = route.model;
    rec.route = route.routeKind;
    const routeTimeout = route.timeoutMs || CONFIG.gemini.modelTimeoutMs;
    outerTimeoutMs = Math.max(CONFIG.gemini.timeoutMs, routeTimeout * 2 + 15_000);
    timer = armTimeout(() => ctrl.abort('TIMEOUT'), outerTimeoutMs);
    const ask = (text, r = route) => gemini.generateWithFallback({
      key, model: r.model, parts: [{ text }], system: prompt.system, signal: ctrl.signal, task: SUGGEST_TASK, rec,
      backups: r.backups, thinkingLevel: r.thinkingLevel, timeoutMs: r.timeoutMs,
      autoMode: !!r.auto, freeModel: r.freeModel
    });
    const first = await ask(prompt.user);
    if (suggestCacheSig() !== reqSig) { rec.outcome = 'stale'; return; }
    let result = { ...parseSuggestions(first.parsed, plan), plan };
    if (!result.meals.length) throw new Error(t('suggestEmpty'));
    // The model sized the portions by eye; the app's numbers may show some options far from the target. Ask once to
    // resize those, and keep whichever answer is closer overall.
    const misses = suggestMisses(result, plan);
    if (misses.length) {
      s.correcting = true; renderSuggest();
      try {
        const round2Route = !IS_CLAUDE && first.modelUsed && first.modelUsed !== route.model
          ? {
            ...route, model: first.modelUsed,
            thinkingLevel: isPaidOnlyModel(first.modelUsed) ? route.thinkingLevel : null,
            timeoutMs: modelTimeoutFor(first.modelUsed),
            backups: route.backups.filter(m => m !== first.modelUsed && (isPaidOnlyModel(first.modelUsed) || !isPaidOnlyModel(m)))
          }
          : route;
        const second = await ask(suggestCorrection(prompt.user, first.parsed, misses), round2Route);
        const fixed = { ...parseSuggestions(second.parsed, plan), plan };
        if (fixed.meals.length === result.meals.length && suggestGap(fixed, plan) < suggestGap(result, plan)) result = fixed;
      } catch (err) {
        if (ctrl.signal.aborted) throw err;                  // otherwise the first answer is still worth showing
      }
    }
    if (suggestCacheSig() !== reqSig) { rec.outcome = 'stale'; return; }
    s.result = result;
    s.avoid = [...avoid, ...result.meals.flatMap(m => m.options.map(o => o.title))].slice(-CONFIG.suggest.maxAvoid);
    store.set(STORAGE_KEYS.suggestCache,
      { v: CONFIG.suggest.promptVersion, date: reqDate, sig: reqSig, slots: reqSlots, note, result, avoid: s.avoid });
    arrived = true; rec.outcome = 'ok';
  } catch (err) {
    const reason = ctrl.signal.reason;
    rec.outcome = reason === 'TIMEOUT' ? 'timeout' : ctrl.signal.aborted ? 'cancelled' : 'error';
    rec.error = String(err.message || err).slice(0, 300);
    s.error = reason === 'TIMEOUT' ? t('analysisTimeout', { n: outerTimeoutMs / 1000 }) : ctrl.signal.aborted ? '' : friendlyError(err);
  } finally {
    clearTimeout(timer); Object.assign(s, { busy: false, correcting: false, ctrl: null }); renderSuggest();
    perfLog.push(rec);
    // The form fills the screen on a phone: bring the new options into view.
    if (arrived && modal.isOpen('suggestModal')) $('#suggestResult')?.scrollIntoView?.({ behavior: scrollBehavior(), block: 'start' });
  }
}
function toggleSuggestSlot(id) {
  const s = state.suggest; if (!s || s.busy) return;
  s.slots = s.slots.includes(id) ? s.slots.filter(x => x !== id) : MEAL_SLOTS.map(m => m.id).filter(x => x === id || s.slots.includes(x));
  renderSuggest();
}
function toggleSuggestPlace(id) {
  if (state.suggest?.busy) return;
  const places = suggestPrefs().places;
  saveSuggestPrefs({ places: places.includes(id) ? places.filter(x => x !== id) : [...places, id] });
  renderSuggest();
}
