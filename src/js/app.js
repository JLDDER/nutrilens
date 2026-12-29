'use strict';
/* =====================================================================
 * NutriLens AI — application orchestration, CRUD, event wiring & boot
 * ---------------------------------------------------------------------
 * Zero-bundler architecture: src/scripts.json defines the 19 ordered
 * scripts loaded by index.html and inlined into dist/index.html by
 * build.mjs. Non-photos modules communicate with photos.js exclusively
 * through photoHooks / registerPhotoHooks(...) defined in config.js.
 * ===================================================================== */

/* ── 10. Features ───────────────────────────────────────────────────── */

/* 10.0 Clock: the page may stay open for hours or past midnight.
 * - The selected date follows today until the user picks another date.
 * - The meal-time field follows the clock until the user edits it; it resets after each log. */
const mealTime = {
  auto: true,
  current: () => (mealTime.auto ? nowTime() : $('#mealTimeInput').value || nowTime()),
  refresh() {
    const el = $('#mealTimeInput');
    if (!mealTime.auto || !el || document.activeElement === el) return;
    const next = nowTime();
    if (el.value !== next) el.value = next;
  },
  reset() { mealTime.auto = true; mealTime.refresh(); }
};
function setSelectedDate(date) {
  const next = isValidDate(date) ? date : todayStr();
  const input = $('#selectedDate');
  if (input) input.value = next;
  state.followToday = next === todayStr();
  syncUrlState();
  renderAll();
}
/** Runs every few seconds: elapsed counters, auto meal time, midnight rollover. */
function clockTick() {
  tickJobTimers();
  mealTime.refresh();
  if (state.followToday && selectedDate() !== todayStr()) setSelectedDate(todayStr());
}

/* 10.1 Theme & language */
const THEME_COLORS = { light: '#EDF1EE', dark: '#121A17' };
function applyTheme(theme, notify = false) {
  state.theme = theme === 'dark' ? 'dark' : 'light';
  const isDark = state.theme === 'dark';
  const scheme = isDark ? 'dark' : 'light dark';
  store.setStr(STORAGE_KEYS.theme, state.theme);
  document.documentElement.classList.toggle('dark', isDark);
  if (document.documentElement.style) document.documentElement.style.colorScheme = scheme;
  $$('meta[name="color-scheme"]').forEach(m => m.setAttribute('content', scheme));
  $$('meta[name="theme-color"]').forEach(m => {
    m.removeAttribute?.('media');
    m.setAttribute('content', THEME_COLORS[state.theme]);
  });
  renderThemeIcon();
  if (notify) toast(t(isDark ? 'toastDark' : 'toastLight'));
}
function applyLanguage(next) {
  lang = next === 'en' ? 'en' : 'zh';
  store.setStr(STORAGE_KEYS.lang, lang);
  applyI18n(); renderAll(); renderAnalysis(); renderCalc();
  renderFavManage(); renderRefManage(); renderUploadSlots(); renderJobs(); renderSuggest(); renderVoiceButton();
  if (modal.isOpen('apiModal')) { fillModelSelect([], modalModel()); renderTierStatus(); }
  if (modal.isOpen('photoQuickModal') && typeof renderQuickPhotoModal === 'function') renderQuickPhotoModal();
  if (modal.isOpen('photoModal')) photoHooks.renderViewer();
  if (!$('#onboarding').classList.contains('hidden')) {
    const step = $('#obBack').dataset.step;
    showOnboardingStep(step === 'welcome' ? 'welcome' : Number(step));
  }
  if (keyGuideOpen()) openKeyGuide();
  if (state.editing) { const meal = db.meals().find(m => m.id === state.editing.mealId); if (meal) renderEditScope(meal); renderMealEditor(); }
}

/* 10.2–10.3b live in js/jobs.js and js/voice.js */

let refineCtrl = null;
function abortRefine() {
  if (!refineCtrl) return;
  refineCtrl.abort('USER');
  refineCtrl = null;
  if (state.analysis) { state.analysis.refining = false; renderRefineState(); }
}
const FOOD_SEARCH_IDS = {
  analysis: { inp: '#resFoodSearch', box: '#resFoodResults', empty: '#resFoodEmpty' },
  edit: { inp: '#editFoodSearch', box: '#editFoodResults', empty: '#editFoodEmpty' }
};
function isFoodSearchOpen(scope) {
  const cfg = FOOD_SEARCH_IDS[scope]; if (!cfg) return false;
  const box = $(cfg.box), empty = $(cfg.empty);
  return (!!box && !box.classList.contains('hidden')) || (!!empty && !empty.classList.contains('hidden'));
}
function clearFoodSearch(scope, { restoreFocus = false } = {}) {
  const cfg = FOOD_SEARCH_IDS[scope]; if (!cfg) return;
  const inp = $(cfg.inp), box = $(cfg.box), empty = $(cfg.empty);
  const inList = restoreFocus && !!box?.contains?.(document.activeElement);
  if (inp) {
    inp.value = '';
    inp.setAttribute?.('aria-expanded', 'false');
    inp.removeAttribute?.('aria-activedescendant');
  }
  if (box) { box.innerHTML = ''; box.classList.add('hidden'); }
  if (empty) { empty.textContent = ''; empty.classList.add('hidden'); }
  if (inList) inp?.focus?.();
}

/** Loads a finished job into the editor; saving uses the job's own date and time.
 *  Unsaved edits of another result are only replaced after a second click. */
function openJobResult(id, el, { scroll = true } = {}) {
  const job = findJob(id); if (!job?.result) return;
  clearToasts({ keepAction: true });
  const current = state.analysis;
  if (current?.dirty && current.jobId !== id && el) return confirmTwice(el, 'discardEdits', () => openJobResult(id));
  abortRefine();
  clearFoodSearch('analysis');
  const refineInp = $('#refineInput'); if (refineInp) refineInp.value = '';
  const r = job.result;
  const noPhoto = !(job.images?.length || r.angleCount > 0 || job.imageInfo?.length);
  const items = r.items.map(it => toEditableItem(noPhoto && it.src ? { ...it, src: { ...it.src, noPhoto: true } } : it));
  state.analysis = {
    name: r.name, reasoning: r.reasoning, summary: r.reasoning,
    angleCount: r.angleCount, refCount: r.refCount || 0, modelUsed: r.modelUsed, meta: r.meta, totalMs: r.totalMs,
    isDemo: r.isDemo, precise: !!r.precise,
    jobId: job.id, date: job.date, time: job.time, mealType: slotOf(job.time), dirty: false, refining: false,
    images: Array.isArray(job.images) ? [...job.images] : [],
    slots: Array.isArray(job.slots) ? [...job.slots] : (job.images || []).map((_, i) => i),
    labelFlags: Array.isArray(job.labelFlags) ? [...job.labelFlags] : null,
    photoCaptions: Array.isArray(job.photoCaptions) ? [...job.photoCaptions] : null,
    note: job.note || '', refs: Array.isArray(job.refs) ? [...job.refs] : [],
    hasNutritionLabel: Boolean(job.hasNutritionLabel),
    baseItems: items.map(it => ({ ...it, d: { ...it.d } })), items,
    photoId: (job.imageInfo?.length || job.images.length) ? job.id : undefined,     // photos were kept under the job id
    source: r.angleCount === 0 ? 'text' : undefined
  };
  state.analysisExpandedIdx = items.length >= 6
    ? items.findIndex(it => Boolean(it.src?.uncertain || it.src?.weightDisagreed))
    : -1;
  setPortion(100);
  confirmTwice.reset();
  renderAnalysis();
  renderJobs();
  if (scroll) $('#analysisResultBox')?.scrollIntoView?.({ behavior: scrollBehavior(), block: 'start' });
}

/* 10.4 Analysis editor */
function setPortion(percent) {
  state.portion = percent / 100;
  const sl = $('#portionSlider'), pctEl = $('#portionPctText');
  if (sl) {
    sl.value = percent;
    const min = num(sl.min, 10), max = num(sl.max, 200);
    const pct = max > min ? clamp(((percent - min) / (max - min)) * 100, 0, 100) : 0;
    sl.style?.setProperty?.('--progress', `${pct}%`);
  }
  if (pctEl) pctEl.textContent = percent + '%';
  $$('[data-action="portion"]').forEach(b => {
    const on = Number(b.dataset.pct) === percent;
    b.classList.toggle('btn-primary', on); b.classList.toggle('btn-soft', !on); b.setAttribute('aria-pressed', String(on));
  });
}
/** Portion changed (quick button or slider): the gram fields show the eaten amount. */
function applyPortion(percent) {
  setPortion(percent);
  if (state.analysis) state.analysis.dirty = true;
  $$('#resTableBody > [data-idx]').forEach(tr => {               // cards only (buttons also carry data-idx)
    const it = state.analysis?.items[Number(tr.dataset.idx)];
    const wEl = it ? $('[data-item="weight"]', tr) : null;
    if (wEl) wEl.value = Math.round(effectiveWeight(it, state.portion));
  });
  renderAnalysisTotals();
}
const onPortionInput = el => applyPortion(Number(el.value));
function onItemInput(el) {
  const rowEl = el.closest('[data-idx]');
  const it = state.analysis?.items[Number(rowEl?.dataset.idx)]; if (!it) return;
  state.analysis.dirty = true;
  if (el.dataset.item === 'name') {
    it.name = el.value;
    const sumName = $('[data-compact-name]', rowEl);
    if (sumName) sumName.textContent = el.value;
    return;
  }
  const v = num(el.value, NaN), field = el.dataset.item;
  if (!Number.isFinite(v) || v < 0) return;
  if (field === 'weight') {
    it.weight = v / state.portion;                             // 0 g zeroes weight/macros while preserving density `d`
    it.flat = null;
    renderAnalysisTotals();
    return;
  }
  // A nutrient edit sets that item's per-gram density at the eaten weight (or flat override at 0 g).
  // Editing P/C/F recomputes kcal (4/4/9) like the saved-meal editor; a typed kcal is kept as override.
  const w = effectiveWeight(it, state.portion);
  it.macroEdited = true;
  if (!(w > 0)) {
    const pScale = state.portion > 0 ? state.portion : 1;
    const base = it.flat ? { ...it.flat } : { cal: 0, p: 0, c: 0, f: 0 };
    base[field] = v / pScale;
    if (field !== 'cal') base.cal = kcalFromMacros(base.p, base.c, base.f);
    it.flat = base;
    renderAnalysisTotals();
    return;
  }
  it.d = { ...it.d, [field]: v / w };
  if (field !== 'cal') {
    const n = itemNutrients(it, state.portion);
    it.d.cal = kcalFromMacros(n.p, n.c, n.f) / w;
  }
  renderAnalysisTotals();
}
function toggleAnalysisRow(idx) {
  if (!state.analysis || !Number.isInteger(idx) || idx < 0 || idx >= state.analysis.items.length) return;
  state.analysisExpandedIdx = state.analysisExpandedIdx === idx ? -1 : idx;
  renderAnalysis();
  $(`#resTableBody [data-action="toggle-analysis-row"][data-idx="${idx}"]`)?.focus?.();
}
function addAnalysisItem() {
  if (!state.analysis) return;
  const weight = state.portion > 0 ? 100 / state.portion : 100;
  state.analysis.items.push(toEditableItem({ name: t('newItem'), weight, cal: 0, p: 0, c: 0, f: 0 }));
  state.analysis.dirty = true;
  if (state.analysis.items.length >= 6) state.analysisExpandedIdx = state.analysis.items.length - 1;
  renderAnalysis();
  $('#resTableBody > [data-idx]:last-child [data-item="name"]')?.select?.();
}
const cloneEditRow = row => ({ ...row, d: row.d ? { ...row.d } : null });
const scaleEditRow = (row, factor) => {
  if (factor === 1) return cloneEditRow(row);
  if (row.weight > 0) return rescaleEditRow(row, Math.max(1, Math.round(row.weight * factor)));
  return { ...roundItem({ ...row, cal: row.cal * factor, p: row.p * factor, c: row.c * factor, f: row.f * factor }), d: null };
};
const editBaseFactor = ed => {
  const s = ed?.scalePct ?? ed?.portionPct;
  return s > 0 ? 100 / s : 1;
};
/** Canonical draft snapshot of #mealModal for baseline-aware dirtyGuard tracking. Pure. */
function editDraftSnapshot(ed) {
  if (!ed) return null;
  return {
    name: $('#editMealName')?.value || '',
    ...(ed.favId ? {} : { date: $('#editMealDate')?.value || '', time: $('#editMealTime')?.value || '' }),
    items: ed.items.map(i => [i.name, i.weight, i.cal, i.p, i.c, i.f])
  };
}
const syncEditDirty = () => { if (state.editing) dirtyGuard.syncBaseline('mealModal', editDraftSnapshot(state.editing)); };
/** Inserts an authoritative FOOD_TABLE row (100 g baseline with linear weight-scaling density) into analysis or mealModal. */
function pickFoodRow(scope, key) {
  const row = findFood(key); if (!row) return;
  const cal = kcalFromMacros(row.p, row.c, row.f);
  if (scope === 'edit') {
    const ed = state.editing; if (!ed) return;
    const item = toEditRow({ name: row.key, weight: 100, cal, p: row.p, c: row.c, f: row.f });
    ed.items.push(item);
    if (Array.isArray(ed.baseItems)) ed.baseItems.push(scaleEditRow(item, editBaseFactor(ed)));
    if (ed.items.length >= 6) state.editExpandedIdx = ed.items.length - 1;
    syncEditDirty();
    clearFoodSearch('edit');
    renderMealEditor();
    $('#editItemsBody > [data-idx]:last-child [data-edit="weight"]')?.select?.();
    return;
  }
  const a = state.analysis; if (!a) return;
  const factor = state.portion > 0 ? 1 / state.portion : 1;
  const src = {
    kind: 'table', key: row.key, srcName: row.srcName, method: 'plain',
    basePer100: { p: row.p, c: row.c, f: row.f },
    asCooked: !!row.asCooked, oilIncluded: !!row.asCooked, wholeDish: !!row.asCooked, oilG: 0
  };
  a.items.push(toEditableItem({
    name: row.key, weight: 100 * factor, cal: cal * factor,
    p: row.p * factor, c: row.c * factor, f: row.f * factor, src
  }));
  a.dirty = true;
  if (a.items.length >= 6) state.analysisExpandedIdx = a.items.length - 1;
  clearFoodSearch('analysis');
  renderAnalysis();
  $('#resTableBody > [data-idx]:last-child [data-item="weight"]')?.select?.();
}
/** Multiplies one item's weight and macros by `mult` (0.5x / 1.5x) while keeping per-gram density consistent. */
function scaleItem(scope, idx, mult) {
  if (!Number.isFinite(mult) || !(mult > 0)) return;
  if (scope === 'edit') {
    const ed = state.editing, item = ed?.items?.[idx]; if (!item) return;
    ed.items[idx] = scaleEditRow(item, mult);
    if (Array.isArray(ed.baseItems) && ed.baseItems[idx]) ed.baseItems[idx] = scaleEditRow(ed.items[idx], editBaseFactor(ed));
    ed.portionPct = null;
    syncEditDirty();
    renderMealEditor();
    $(`#editItemsBody [data-action="scale-item"][data-scope="edit"][data-idx="${idx}"][data-mult="${mult}"]`)?.focus?.();
    return;
  }
  const it = state.analysis?.items?.[idx]; if (!it) return;
  const minBase = state.portion > 0 ? 1 / state.portion : 1;
  if (it.weight > 0) it.weight = Math.max(minBase, it.weight * mult);
  else if (it.flat) it.flat = { cal: it.flat.cal * mult, p: it.flat.p * mult, c: it.flat.c * mult, f: it.flat.f * mult };
  state.analysis.dirty = true;
  const tr = $(`#resTableBody > [data-idx="${idx}"]`);
  const wEl = tr ? $('[data-item="weight"]', tr) : null;
  if (wEl) wEl.value = Math.round(effectiveWeight(it, state.portion));
  renderAnalysisTotals();
}
/** Ensures full multi-angle photos are loaded for a post-scan refinement request (text-only for >4-photo feasts). */
async function loadRefineImages(a) {
  const expectedPhotos = Math.max(Array.isArray(a.slots) ? a.slots.length : 0, a.angleCount || 0);
  if (expectedPhotos > 4) return [];
  let images = Array.isArray(a.images) && a.images.length ? a.images : [];
  if (a.jobId && (!images.length || images.length < expectedPhotos)) {
    const stored = await photoHooks.getForJob(a.jobId).catch(() => []);
    if (Array.isArray(stored) && stored.length > images.length) { images = [...stored]; a.images = images; }
  }
  return images.length > 4 ? [] : images;
}

/** Builds the ai.refineAnalysis input payload from current scaled analysis items. */
function buildRefineInput(a, instruction, images, signal) {
  const currentItems = a.items.map(it => {
    const n = itemNutrients(it, state.portion);
    return { ...it, weight: Math.round(effectiveWeight(it, state.portion)), cal: n.cal, p: n.p, c: n.c, f: n.f };
  });
  const nameEl = $('#resMealName');
  const currentName = ((nameEl ? nameEl.value : '') || a.name || '').trim();
  return {
    currentName, currentItems, instruction, note: a.note || '', refs: a.refs || [],
    hasNutritionLabel: Boolean(a.hasNutritionLabel), labelFlags: a.labelFlags || null,
    images, slots: a.slots, jobId: a.jobId, replyLang: lang, signal
  };
}

/** Applies a completed refinement response to the active analysis state and refreshes the UI. */
function applyRefineResult(a, res, currentName, noPhoto, inp) {
  const nextItems = res.items.map(it => toEditableItem(noPhoto && it.src ? { ...it, src: { ...it.src, noPhoto: true } } : it));
  Object.assign(a, {
    name: res.name || currentName,
    reasoning: res.reasoning || a.reasoning,
    summary: res.summary || res.reasoning || a.summary || '',
    baseItems: nextItems.map(it => ({ ...it, d: { ...it.d } })),
    items: nextItems,
    modelUsed: res.modelUsed || a.modelUsed,
    meta: res.meta || a.meta,
    totalMs: res.totalMs || a.totalMs,
    isDemo: false, precise: true, dirty: true, refining: false
  });
  state.analysisExpandedIdx = -1;
  setPortion(100);
  if (inp) inp.value = '';
  clearFoodSearch('analysis');
  renderAnalysis();
  toast(t('refineDone'));
}

/** Runs single-call post-scan conversational refinement on the open #analysisResultBox meal. */
async function runRefineAnalysis() {
  const a = state.analysis; if (!a || a.refining) return;
  const inp = $('#refineInput');
  const instruction = cleanText(inp?.value || '', 300);
  if (!instruction) { toast(t('refineNeedText'), 'error'); inp?.focus?.(); return; }
  if (!db.apiKey()) { toast(t('refineNeedKey'), 'error'); return; }
  abortRefine();
  const ctrl = new AbortController();
  refineCtrl = ctrl;
  a.refining = true;
  renderRefineState();
  try {
    const images = await loadRefineImages(a);
    if (ctrl.signal.aborted || state.analysis !== a) return;
    const payload = buildRefineInput(a, instruction, images, ctrl.signal);
    const res = await ai.refineAnalysis(payload);
    if (ctrl.signal.aborted || state.analysis !== a) return;
    applyRefineResult(a, res, payload.currentName, !images.length, inp);
  } catch (err) {
    if (err?.name !== 'AbortError' && !ctrl.signal.aborted) toast(friendlyError(err), 'error');
  } finally {
    if (refineCtrl === ctrl) refineCtrl = null;
    if (state.analysis === a) { a.refining = false; renderRefineState(); }
  }
}
function discardAnalysis(el) {
  if (!state.analysis) return;
  const run = () => {
    const jobId = state.analysis?.jobId;
    abortRefine();
    clearFoodSearch('analysis');
    const inp = $('#refineInput'); if (inp) inp.value = '';
    state.analysis = null;
    state.analysisExpandedIdx = -1;
    if (jobId && findJob(jobId)) dismissJob(jobId);
    else renderJobs();
    renderAnalysis();
    toast(t('analysisDiscarded'));
  };
  if (state.analysis.dirty && el) return confirmTwice(el, 'discardEdits', run);
  run();
}
function removeAnalysisItem(idx) {
  if (!state.analysis) return;
  state.analysis.items.splice(idx, 1);
  if (state.analysisExpandedIdx === idx) state.analysisExpandedIdx = -1;
  else if (state.analysisExpandedIdx > idx) state.analysisExpandedIdx--;
  state.analysis.dirty = true;
  renderAnalysis();
}

function finishClearedAnalysis(a) {
  store.setStr(STORAGE_KEYS.hintResult, '1');
  if (a.jobId && findJob(a.jobId)) dismissJob(a.jobId);
  abortRefine();
  clearFoodSearch('analysis');
  const inp = $('#refineInput'); if (inp) inp.value = '';
  confirmTwice.reset();
  state.analysis = null;
  state.analysisExpandedIdx = -1;
  renderAnalysis();
}

function saveAnalysisAsMeal() {
  if (mergingMeal) return;
  const a = state.analysis; if (!a) return;
  const validItems = a.items.filter(it => String(it.name || '').trim());
  if (!validItems.length) return toast(t('mealNeedItem'), 'error');
  const meal = mealFromAnalysis({ ...a, items: validItems }, {
    portion: state.portion,
    name: $('#resMealName').value.trim() || a.name,
    date: a.date || selectedDate(),
    time: a.time || mealTime.current(),
    reasoning: a.isDemo ? t('demoReasoning') : a.reasoning
  });
  if (!db.addMeal(meal)) {
    // Storage may be full (e.g. legacy jobs): free nutrilens_jobs_v1 by pruning finished jobs and retry once.
    state.jobs = state.jobs.filter(j => j.status === 'running' || j.status === 'queued');
    store.del(STORAGE_KEYS.jobs);
    if (state.jobs.length) persistJobs();
    renderJobs();
    if (!db.addMeal(meal)) return;
  }
  finishClearedAnalysis(a);
  const switched = meal.date !== selectedDate();
  if (switched) setSelectedDate(meal.date);
  else renderAll();
  toast(switched ? t('mealSavedDate', { d: meal.date.slice(5).replace('-', '/') }) : t('mealSaved'));
}

let mergingMeal = false;
function setSaveMergeBusy(busy) {
  $$('[data-action="save-meal"], #mergeMealBtn').forEach(b => { b.disabled = busy; });
}
async function mergeAnalysisIntoExisting(el) {
  const a = state.analysis; if (!a || mergingMeal) return;
  const validItems = a.items.filter(it => String(it.name || '').trim());
  if (!validItems.length) return toast(t('mealNeedItem'), 'error');
  const date = a.date || selectedDate(), time = a.time || mealTime.current();
  const initialMeals = db.meals();
  const targetId = el?.dataset?.targetId;
  const initialTarget = (targetId ? initialMeals.find(m => m.id === targetId && !m.demo) : null)
    || findMergeableMeal(initialMeals, date, time);
  if (!initialTarget) return saveAnalysisAsMeal();
  mergingMeal = true;
  setSaveMergeBusy(true);
  let newPhotoId = null;
  try {
    const editedName = $('#resMealName')?.value.trim() || a.name;
    const savedPortion = state.portion;
    const addition = mealFromAnalysis({ ...a, items: validItems }, {
      portion: savedPortion, name: editedName, date, time,
      reasoning: a.isDemo ? t('demoReasoning') : a.reasoning
    });
    const expectedPhotos = Math.max(Array.isArray(a.slots) ? a.slots.length : 0, a.angleCount || 0);
    let addImgs = Array.isArray(a.images) && a.images.length ? [...a.images] : [];
    if (a.jobId && a.photoId && (!addImgs.length || addImgs.length < expectedPhotos)) {
      const stored = await photoHooks.getForJob(a.jobId).catch(() => []);
      if (Array.isArray(stored) && stored.length > addImgs.length) addImgs = [...stored];
    }
    let photoRes = null;
    if (addImgs.length) {
      const addCaps = Array.isArray(a.photoCaptions) && a.photoCaptions.length === addImgs.length
        ? a.photoCaptions : addImgs.map(() => addition.name.slice(0, 24));
      photoRes = await photoHooks.appendToMeal(initialTarget.photoId || null, addImgs, {
        date: initialTarget.date, captions: addCaps
      }).catch(() => null);
      if (photoRes?.photoId && photoRes.photoId !== initialTarget.photoId) newPhotoId = photoRes.photoId;
    }
    // Re-verify live state after await so concurrent edits, deletions, or switched results are never clobbered.
    const latestMeals = db.meals();
    const freshTarget = latestMeals.find(m => m.id === initialTarget.id && !m.demo);
    if (state.analysis !== a || !freshTarget || freshTarget.photoId !== initialTarget.photoId) {
      if (newPhotoId) photoHooks.removeById(newPhotoId);
      return;
    }
    const merged = sanitizeMeal(mergeAnalysisIntoMeal(freshTarget, addition, { lang }));
    if (photoRes?.photoId) {
      merged.photoId = photoRes.photoId;
      if (photoRes.count) merged.angleCount = Math.min(CONFIG.photos.maxPerMeal, Math.max(merged.angleCount, photoRes.count));
    }
    const mergedSnap = canonicalJson(merged);
    if (!db.saveMeals(latestMeals.map(m => (m.id === freshTarget.id ? merged : m)))) {
      if (newPhotoId) photoHooks.removeById(newPhotoId);
      return;
    }
    const analysisSnap = { ...a, name: editedName, images: addImgs };
    const createdPhotoId = newPhotoId;
    finishClearedAnalysis(a);
    renderAll();
    toast(t('resMergedToast', { name: freshTarget.name }), 'success', {
      label: t('undo'),
      run: () => {
        const cur = db.meals();
        const idx = cur.findIndex(m => m.id === freshTarget.id);
        if (idx < 0 || canonicalJson(cur[idx]) !== mergedSnap) return;
        cur[idx] = freshTarget;
        if (!db.saveMeals(cur)) return;
        if (createdPhotoId) photoHooks.removeById(createdPhotoId);
        if (!state.analysis) {
          state.analysis = analysisSnap;
          setPortion(Math.round(savedPortion * 100));
          renderAnalysis();
        }
        renderAll();
        toast(t('resMergeUndone'));
      }
    });
  } finally {
    mergingMeal = false;
    setSaveMergeBusy(false);
  }
}

/* 10.5 Meals & favorites (meals link to the favorite they came from via favId) */
/** Removes a favorite and unlinks every meal that pointed to it, with Undo. */
function deleteFavorite(fav, message) {
  const linked = db.meals().filter(m => m.favId === fav.id).map(m => m.id);
  const undo = undoable().track('favs', [fav.id]).track('meals', linked);
  db.saveFavs(db.favs().filter(f => f.id !== fav.id));
  db.saveMeals(db.meals().map(m => (m.favId === fav.id ? { ...m, favId: undefined } : m)));
  renderAll(); renderFavManage();
  undo.commit(message);
}
function deleteMealFromEditor() {
  const ed = state.editing; if (!ed) return;
  if (ed.favId) {
    const fav = db.favs().find(f => f.id === ed.favId);
    dirtyGuard.clear('mealModal');
    modal.close();
    if (fav) deleteFavorite(fav, t('favDeleted', { name: fav.name }));
    return;
  }
  if (!ed.mealId) return;
  dirtyGuard.clear('mealModal');
  modal.close();
  deleteMeal(ed.mealId);
}
function deleteMeal(id) {
  const undo = undoable().track('meals', [id]);
  db.deleteMeal(id); renderAll();
  undo.commit(t('mealDeleted'));
}
function toggleFavoriteForMeal(mealId) {
  const meals = db.meals(), meal = meals.find(m => m.id === mealId); if (!meal) return;
  const favs = db.favs(), linked = meal.favId && favs.find(f => f.id === meal.favId);
  if (linked) return deleteFavorite(linked, t('favRemovedUndo', { name: linked.name }));   // ★ off = remove the template
  const fav = { ...favoriteFromMeal(meal), id: uid() };
  db.saveFavs([...favs, fav]);
  db.saveMeals(meals.map(m => (m.id === meal.id ? { ...m, favId: fav.id } : m)));
  toast(t('favSaved', { name: meal.name }));
  renderAll();
}
function quickLogFavorite(idx) {
  const fav = db.favs()[idx]; if (!fav) return;
  const mult = state.favHalf ? 0.5 : 1;
  const meal = mealFromFavorite(fav, selectedDate(), mealTime.current(), mult);
  const undo = undoable().track('meals', [meal.id]);              // tracked as "did not exist" → Undo removes it
  if (!db.addMeal(meal)) return;
  if (state.favHalf) state.favHalf = false;
  mealTime.reset(); renderAll();
  // A second tap on the same chip is often a mis-tap: say so, next to the Undo button
  const n = db.meals().filter(m => m.favId === fav.id && m.date === meal.date).length;
  undo.commit(n > 1 ? t('quickLoggedNth', { name: meal.name, n }) : t('quickLogged', { name: meal.name }));
}
/** Logs a recent non-favorite meal onto the selected date at the current meal time, with Undo. */
function quickLogRecent(mealId) {
  const meal = db.meals().find(m => m.id === mealId); if (!meal) return;
  const copy = mealCopy(meal, selectedDate(), mealTime.current());
  const undo = undoable().track('meals', [copy.id]);
  if (!db.addMeal(copy)) return;
  mealTime.reset(); renderAll();
  undo.commit(t('quickLogged', { name: copy.name }));
}
/** Copies yesterday's non-demo meals onto the selected date with fresh unique IDs and single-action Undo. */
function copyYesterdayMeals() {
  const target = selectedDate(), all = db.meals();
  const source = yesterdayMealsFor(all, target);
  if (!source.length) return;
  const copied = source.map(m => ({
    ...mealCopy(m, target, m.time),
    items: Array.isArray(m.items) ? m.items.map(it => ({ ...it })) : []
  }));
  const undo = undoable().track('meals', copied.map(m => m.id));
  if (!db.saveMeals([...all, ...copied])) return;
  renderAll();
  undo.commit(t(copied.length === 1 ? 'copiedYesterdayOne' : 'copiedYesterday', { n: copied.length }));
}
/** "Log again today": the same meal, today at the current time, with Undo. */
function logMealAgain(mealId) {
  const meal = db.meals().find(m => m.id === mealId); if (!meal) return;
  const copy = mealCopy(meal, todayStr(), nowTime());
  const undo = undoable().track('meals', [copy.id]);
  if (!db.addMeal(copy)) return;
  renderAll();
  undo.commit(t('loggedAgain', { name: meal.name, time: copy.time }));
}
function removeFavorite(idx) {
  const fav = db.favs()[idx]; if (!fav) return;
  deleteFavorite(fav, t('favDeleted', { name: fav.name }));
}
function setFavFormOpen(open, { focus = false } = {}) {
  const form = $('#favForm'), btn = $('#favFormToggleBtn');
  if (form) form.classList.toggle('hidden', !open);
  btn?.setAttribute('aria-expanded', String(Boolean(open)));
  setFieldError($('#newFavName'), $('#favError'), '');
  if (open && focus) $('#newFavName')?.focus?.();
}
function addFavoriteFromForm() {
  const nameEl = $('#newFavName'), errEl = $('#favError');
  const name = (nameEl?.value || '').trim();
  if (!name) {
    const msg = t('favNeedName');
    setFieldError(nameEl, errEl, msg);
    toast(msg, 'error');
    nameEl?.focus?.();
    return;
  }
  setFieldError(nameEl, errEl, '');
  const calEl = $('#newFavCal'), pEl = $('#newFavP'), cEl = $('#newFavC'), fEl = $('#newFavF');
  db.saveFavs([...db.favs(), favoriteFromForm(name, calEl?.value, pEl?.value, cEl?.value, fEl?.value)]);
  nameEl.value = '';
  if (calEl) calEl.value = '500';
  if (pEl) pEl.value = '30';
  if (cEl) cEl.value = '';
  if (fEl) fEl.value = '';
  setFavFormOpen(false);
  renderFavManage(); renderFavorites(); toast(t('favAdded'));
}

/* 10.5b Scale references: objects the user measured once (chopsticks, a table pattern), ticked under the photos
 * and sent with them, so the model measures portions against a known size (see PORTION_GUIDE). */
function addScaleRef(name, size) {
  const ref = sanitizeScaleRef({ name, size });
  if (!ref) { toast(t('refInvalid'), 'error'); return false; }
  const refs = db.scaleRefs();
  if (refs.length >= CONFIG.scaleRefs.max || !db.saveScaleRefs([...refs, ref])) return false;
  renderRefManage(); renderRefRow(); toast(t('refAdded', { name: ref.name }));
  return true;
}
function addRefFromForm() {
  const nameEl = $('#newRefName'), sizeEl = $('#newRefSize'), errEl = $('#refError');
  const nameOk = !!nameEl?.value.trim(), sizeOk = /\d/.test(sizeEl?.value.trim() || '');
  if (!nameOk || !sizeOk) {
    const msg = t('refInvalid');
    setFieldError(nameEl, errEl, nameOk ? '' : msg);
    setFieldError(sizeEl, errEl, sizeOk ? '' : msg);
    if (errEl) { errEl.textContent = msg; errEl.classList?.remove('hidden'); }
    toast(msg, 'error');
    (!nameOk ? nameEl : sizeEl)?.focus?.();
    return;
  }
  setFieldError(nameEl, errEl, '');
  setFieldError(sizeEl, errEl, '');
  if (addScaleRef(nameEl.value, sizeEl.value)) { nameEl.value = ''; sizeEl.value = ''; }
}
function addRefPreset(idx) { const p = SCALE_REF_PRESETS[idx]; if (p) addScaleRef(t(p.name), t(p.size)); }
function removeScaleRef(id) {
  const ref = db.scaleRefs().find(r => r.id === id); if (!ref) return;
  db.saveScaleRefs(db.scaleRefs().filter(r => r.id !== id));
  db.saveScaleRefsOn(db.scaleRefsOn().filter(x => x !== id));
  renderRefManage(); renderRefRow(); toast(t('refDeleted', { name: ref.name }));
}
/** Ticking is remembered for the next meal: most meals are photographed on the same table. */
function toggleScaleRef(id) {
  const on = db.scaleRefsOn();
  db.saveScaleRefsOn(on.includes(id) ? on.filter(x => x !== id) : [...on, id]);
  renderRefRow();
}
function openRefManager() {
  MODAL_OPENERS.dataModal('dataModal', { tab: 'favs' });
  requestAnimationFrame(() => $('#refPanel')?.scrollIntoView?.({ block: 'start' }));
}

/* 10.6 Saved-meal editor (#mealModal)
 * Works on copies of the items (see toEditRow); nothing is stored until "Save". */
/** Items to edit; a record without an item list becomes one item holding its totals. */
const editableItems = r => (r.items?.length ? r.items : [{ name: r.name, weight: 0, cal: r.cal, p: r.p, c: r.c, f: r.f }]).map(toEditRow);
/** The same editor serves saved meals and favorites; a favorite has no date, time or scope. */
function setEditorMode(isFavorite) {
  $('#mealModalTitleText').dataset.i18n = isFavorite ? 'favModalTitle' : 'mealModalTitle';
  $('#mealEditHintText').dataset.i18n = isFavorite ? 'favEditHint' : 'mealEditHint';
  $('#mealModalTitleText').textContent = t($('#mealModalTitleText').dataset.i18n);
  $('#mealEditHintText').textContent = t($('#mealEditHintText').dataset.i18n);
  const delLbl = $('#mealEditDeleteLabel');
  if (delLbl) {
    delLbl.dataset.i18n = isFavorite ? 'deleteThisFav' : 'deleteThisMeal';
    delLbl.textContent = t(delLbl.dataset.i18n);
  }
  const nameWrap = $('#editMealNameWrap');
  if (nameWrap) {
    nameWrap.classList.toggle('sm:col-span-4', isFavorite);
    nameWrap.classList.toggle('sm:col-span-2', !isFavorite);
  }
  $$('#mealModal [data-meal-only]').forEach(el => el.classList.toggle('hidden', isFavorite));
}
function openMealEditor(mealId) {
  const meal = db.meals().find(m => m.id === mealId); if (!meal) return;
  const items = editableItems(meal);
  state.editing = { mealId, items, baseItems: items.map(cloneEditRow), portionPct: 100, scalePct: 100 };
  state.editExpandedIdx = -1;
  setEditorMode(false);
  clearFoodSearch('edit');
  $('#editMealName').value = meal.name; $('#editMealDate').value = meal.date; $('#editMealTime').value = meal.time;
  renderEditScope(meal);
  renderMealEditor();
  dirtyGuard.reset('mealModal', editDraftSnapshot(state.editing));
  modal.open('mealModal');
}
/** Edits a favorite from Today (long-press) or dataModal; closing returns to dataModal only when opened from there. */
function openFavoriteEditor(idx, { returnToDataModal } = {}) {
  const fav = db.favs()[idx]; if (!fav) return;
  const fromData = returnToDataModal ?? modal.isOpen('dataModal');
  if (modal.isOpen('dataModal')) modal.close({ restoreFocus: false });
  const items = editableItems(fav);
  state.editing = {
    favId: fav.id, favIdx: idx, returnToDataModal: fromData,
    items, baseItems: items.map(cloneEditRow), portionPct: 100, scalePct: 100
  };
  state.editExpandedIdx = -1;
  setEditorMode(true);
  clearFoodSearch('edit');
  $('#editMealName').value = fav.name;
  $('#editScopeWrap').classList.add('hidden');
  renderMealEditor();
  dirtyGuard.reset('mealModal', editDraftSnapshot(state.editing));
  modal.open('mealModal');
}
/** Scales all items in #mealModal relative to the initial baseItems snapshot (¼ / ½ / ¾ / 100%). */
function applyEditPortionPreset(pct) {
  const ed = state.editing; if (!ed || !Number.isFinite(pct) || !(pct > 0)) return;
  if (!Array.isArray(ed.baseItems) || ed.baseItems.length !== ed.items.length) ed.baseItems = ed.items.map(cloneEditRow);
  const factor = pct / 100;
  ed.items = ed.baseItems.map(b => scaleEditRow(b, factor));
  ed.scalePct = pct;
  ed.portionPct = pct;
  syncEditDirty();
  renderMealEditor();
}
/** What an edit may also touch: the linked favorite and other records that are still identical copies. */
function editScopeTargets(meal) {
  const fav = meal.favId ? db.favs().find(f => f.id === meal.favId) : null;
  const sig = mealSignature(meal);
  const twins = db.meals().filter(m => m.id !== meal.id && mealSignature(m) === sig);
  return { fav, twins };
}
/** Saving changes this record only, unless the user ticks one of the optional boxes
 *  (shown only when they apply): also the linked favorite / also identical records. */
function renderEditScope(meal) {
  const { fav, twins } = editScopeTargets(meal);
  $('#scopeFav').checked = false; $('#scopeTwins').checked = false;
  $('#scopeFavRow').classList.toggle('hidden', !fav);
  $('#scopeTwinsRow').classList.toggle('hidden', !twins.length);
  if (fav) $('#scopeFavText').textContent = t('scopeFav', { name: fav.name });
  if (twins.length) $('#scopeTwinsText').textContent = t('scopeTwins', { n: twins.length, range: dateRangeLabel(twins) });
  $('#editScopeWrap').classList.toggle('hidden', !fav && !twins.length);
}

function toggleEditRow(idx) {
  if (!state.editing || !Number.isInteger(idx) || idx < 0 || idx >= state.editing.items.length) return;
  state.editExpandedIdx = state.editExpandedIdx === idx ? -1 : idx;
  renderMealEditor();
  $(`#editItemsBody [data-action="toggle-edit-row"][data-idx="${idx}"]`)?.focus?.();
}
function onEditInput(el) {
  const tr = el.closest('[data-idx]'), i = Number(tr?.dataset.idx), ed = state.editing, item = ed?.items[i]; if (!item) return;
  const field = el.dataset.edit;
  if (field === 'name') {
    item.name = el.value;
    if (ed.baseItems?.[i]) ed.baseItems[i].name = el.value;
    const sumName = $('[data-compact-name]', tr);
    if (sumName) sumName.textContent = el.value;
    syncEditDirty();
    return;
  }
  const v = num(el.value, NaN); if (!Number.isFinite(v) || v < 0) return;
  let row;
  if (field === 'weight') {
    row = rescaleEditRow(item, Math.round(v));
    ed.items[i] = row;
    EDIT_FIELDS.forEach(f => { const inp = $(`[data-edit="${f}"]`, tr); if (inp) inp.value = row[f]; });
  } else {
    row = setEditRowValue(item, field, v);
    ed.items[i] = row;
    if (field !== 'cal') { const cEl = $('[data-edit="cal"]', tr); if (cEl) cEl.value = row.cal; }
  }
  if (Array.isArray(ed.baseItems) && ed.baseItems[i]) {
    ed.baseItems[i] = scaleEditRow(row, editBaseFactor(ed));
  }
  if (ed.portionPct !== 100) { ed.portionPct = null; renderEditPortionButtons(); }
  syncEditDirty();
  renderMealEditorTotals();
}
function addEditItem() {
  const row = toEditRow({ name: t('newItem'), weight: 100, cal: 0, p: 0, c: 0, f: 0 });
  state.editing.items.push(row);
  if (Array.isArray(state.editing.baseItems)) {
    state.editing.baseItems.push(scaleEditRow(row, editBaseFactor(state.editing)));
  }
  if (state.editing.items.length >= 6) state.editExpandedIdx = state.editing.items.length - 1;
  syncEditDirty();
  renderMealEditor();
  $('#editItemsBody > [data-idx]:last-child [data-edit="name"]')?.select();
}
function removeEditItem(idx) {
  state.editing.items.splice(idx, 1);
  state.editing.baseItems?.splice(idx, 1);
  if (state.editExpandedIdx === idx) state.editExpandedIdx = -1;
  else if (state.editExpandedIdx > idx) state.editExpandedIdx--;
  syncEditDirty();
  renderMealEditor();
}
/**
 * Saves the edit to this record, plus — when ticked — the linked favorite and/or the records
 * still identical to this one before the edit (each keeps its own date/time).
 * The toast offers Undo, which restores exactly the records and favorite that were changed.
 */
function saveMealEdit() {
  const ed = state.editing; if (!ed) return;
  if (ed.favId) return saveFavoriteEdit(ed);
  const meals = db.meals(), original = meals.find(m => m.id === ed.mealId); if (!original) return modal.close();
  const items = ed.items.filter(it => String(it.name).trim());
  if (!items.length) return toast(t('mealNeedItem'), 'error');
  const { fav, twins } = editScopeTargets(original);
  const updateFav = !!fav && $('#scopeFav').checked, updateTwins = twins.length > 0 && $('#scopeTwins').checked;

  const updated = withEditedItems(original, { name: $('#editMealName').value.trim(), time: $('#editMealTime').value, date: $('#editMealDate').value, items });
  const moved = updated.date !== original.date;
  const changed = [updated, ...(updateTwins ? twins.map(m => withEditedItems(m, { name: updated.name, time: m.time, items: updated.items })) : [])];
  const undo = undoable().track('meals', changed.map(m => m.id));
  if (updateFav) undo.track('favs', [fav.id]);
  const byId = new Map(changed.map(m => [m.id, m]));
  if (!db.saveMeals(meals.map(m => byId.get(m.id) || m))) return;
  if (updateFav) db.saveFavs(db.favs().map(f => (f.id === fav.id ? { ...favoriteFromMeal(updated), id: fav.id } : f)));
  modal.close(); renderAll();
  undo.commit(moved ? t('mealMoved', { name: updated.name, d: updated.date.slice(5).replace('-', '/') })
    : changed.length > 1 ? t('mealsUpdatedN', { n: changed.length }) : t('mealUpdated', { name: updated.name }));
}
/** A favorite keeps its id, so meals already linked to it keep their ★; their own values do not change. */
function saveFavoriteEdit(ed) {
  const fav = db.favs().find(f => f.id === ed.favId); if (!fav) return modal.close();
  const items = ed.items.filter(it => String(it.name).trim());
  if (!items.length) return toast(t('mealNeedItem'), 'error');
  const edited = withEditedItems({ ...fav, items: [] }, { name: $('#editMealName').value.trim(), items });
  const undo = undoable().track('favs', [fav.id]);
  db.saveFavs(db.favs().map(f => (f.id === fav.id ? { ...favoriteFromMeal(edited), id: fav.id } : f)));
  modal.close(); renderAll();
  undo.commit(t('favUpdated', { name: edited.name }));
}

/* 10.7 Weight & goals (the calculator edits state.calcDraft; only "Apply" stores it) */
/** Validates and stores a weight; returns the rounded kg, or false when invalid. */
function saveWeight(rawValue, date = selectedDate()) {
  const v = parseFloat(rawValue);
  if (!Number.isFinite(v) || v < CONFIG.weight.min || v > CONFIG.weight.max) { toast(t('weightInvalid'), 'error'); return false; }
  const kg = round1(v);
  if (!db.upsertWeight(date, kg)) return false;
  clearToasts({ keepAction: false });
  return kg;
}
/** Empty field + placeholder = confirm the latest weight again for this date. */
function logWeightFromForm() {
  const input = $('#dailyWeightInput'), errEl = $('#weightError');
  const kg = saveWeight(input.value || input.placeholder);
  if (!kg) {
    setFieldError(input, errEl, t('weightInvalid'));
    input?.focus?.();
    return;
  }
  setFieldError(input, errEl, '');
  if (input) { input.value = kg; input.blur?.(); }
  // The calculator profile keeps the weight the goals were computed from (recalcReminder compares with it);
  // the goal modal pre-fills the latest logged weight instead.
  toast(t('weightLogged', { d: selectedDate() === todayStr() ? t('today') : selectedDate().slice(5).replace('-', '/'), w: kg })); renderAll();
}
/** Removes the weight recorded on the selected date, with Undo. */
function deleteWeightForDate(date = selectedDate()) {
  const list = db.weights(), entry = list.find(w => w.date === date); if (!entry) return;
  if (!db.saveWeights(list.filter(w => w.date !== date))) return;
  renderAll();
  toast(t('weightDeleted', { d: date.slice(5).replace('-', '/') }), 'success', { label: t('undo'), run: () => {
    if (!db.weights().some(w => w.date === date)) db.saveWeights([...db.weights(), entry].sort((a, b) => a.date.localeCompare(b.date)));
    renderAll(); toast(t('undone'));
  } });
}
function saveWaist(rawValue, date = selectedDate()) {
  const v = parseFloat(rawValue);
  if (!Number.isFinite(v) || v < CONFIG.waist.min || v > CONFIG.waist.max) { toast(t('waistInvalid'), 'error'); return false; }
  const cm = round1(v);
  if (!db.upsertWaist(date, cm)) return false;
  clearToasts({ keepAction: false });
  return cm;
}
function logWaistFromForm() {
  const input = $('#dailyWaistInput'), errEl = $('#waistError');
  const cm = saveWaist(input.value || input.placeholder);
  if (!cm) { setFieldError(input, errEl, t('waistInvalid')); input?.focus?.(); return; }
  setFieldError(input, errEl, '');
  if (input) { input.value = cm; input.blur?.(); }
  toast(t('waistLogged', { d: selectedDate() === todayStr() ? t('today') : selectedDate().slice(5).replace('-', '/'), cm }));
  renderWeight();
}
function deleteWaistForDate(date = selectedDate()) {
  const list = db.waists(), entry = list.find(w => w.date === date); if (!entry) return;
  db.deleteWaist(date);
  renderWeight();
  toast(t('waistDeleted', { d: date.slice(5).replace('-', '/') }), 'success', { label: t('undo'), run: () => {
    if (!db.waists().some(w => w.date === date)) db.upsertWaist(entry.date, entry.cm);
    renderWeight(); toast(t('undone'));
  } });
}
function calcDraftSnapshot(d) {
  const s = sanitizeCalcProfile(d);
  return {
    ...s,
    customGoals: s.goalMode === 'custom' ? s.customGoals : null,
    weekendBoostPct: s.weekendFlex ? s.weekendBoostPct : DEFAULT_CALC.weekendBoostPct
  };
}
const FORMULA_TDEE_KEYS = new Set(['activity', 'gender', 'age', 'height']);
function setCalcDraftField(key, next) {
  const d = state.calcDraft;
  if (d[key] === next) return false;
  d[key] = next;
  if (FORMULA_TDEE_KEYS.has(key) && d.adaptiveTdee !== null && d.adaptiveTdee !== undefined) d.adaptiveTdee = null;
  return true;
}
function openGoalModal() {
  const latest = db.weights().filter(w => !w.demo).at(-1);
  const saved = db.calcProfile();
  const draft = {
    ...saved,
    customGoals: saved.customGoals ? { ...saved.customGoals } : null,
    ...(latest ? { weight: latest.weight } : {})
  };
  // Profiles saved before a range changed (e.g. deficit 30 % when the maximum is now 25 %) are brought into range
  ALL_CALC_SLIDERS.forEach(sl => { draft[sl.key] = clamp(num(draft[sl.key], DEFAULT_CALC[sl.key]), sl.min, sl.max); });
  if (draft.goalMode !== 'custom') draft.goalMode = deriveGoalMode(draft);
  state.calcDraft = draft;
  const adv = $('#calcAdvanced'); if (adv) adv.open = false;
  dirtyGuard.reset('goalModal', calcDraftSnapshot(draft));
  modal.open('goalModal'); renderCalc();
}
function syncModeFromSliders(d) {
  if (d.goalMode === 'custom') return;
  d.goalMode = deriveGoalMode(d);
}
function applyCalcMode(mode) {
  if (mode !== 'recommended' && mode !== 'custom') return;
  const d = state.calcDraft;
  if (mode === 'custom') {
    if (!d.customGoals) d.customGoals = goalsFromMacros(computeMacros({ ...d, goalMode: deriveGoalMode(d) }));
    d.goalMode = 'custom';
  } else {
    d.goalMode = deriveGoalMode(d);
  }
  dirtyGuard.syncBaseline('goalModal', calcDraftSnapshot(d));
  renderCalc();
}
/** Typing: a value inside the range applies immediately; outside it is only marked (red border)
 *  so the user can keep typing — e.g. "1" on the way to "175" must not jump to 130. */
function onCalcInput(el) {
  const key = el.dataset.calc;
  if (key === 'activity') {
    setCalcDraftField('activity', num(el.value, DEFAULT_CALC.activity));
    dirtyGuard.syncBaseline('goalModal', calcDraftSnapshot(state.calcDraft));
    return renderCalc();
  }
  const cfg = ALL_CALC_SLIDERS.find(s => s.key === key), v = num(el.value, NaN); if (!cfg) return;
  const valid = Number.isFinite(v) && v >= cfg.min && v <= cfg.max;
  const isInvalid = el.type === 'text' && !valid;
  el.classList.toggle('invalid', isInvalid);
  if (isInvalid) el.setAttribute('aria-invalid', 'true'); else el.removeAttribute('aria-invalid');
  if (valid || el.type === 'range') {
    setCalcDraftField(key, valid ? v : clamp(v, cfg.min, cfg.max));
    if (key === 'deficit' || key === 'protein_g_kg') syncModeFromSliders(state.calcDraft);
    dirtyGuard.syncBaseline('goalModal', calcDraftSnapshot(state.calcDraft));
    renderCalc();
  }
}
/** Leaving a typed field (blur / Enter) commits it: out-of-range values snap to the nearest limit. */
function onCalcCommit(el) {
  const cfg = ALL_CALC_SLIDERS.find(s => s.key === el.dataset.calc), v = num(el.value, NaN); if (!cfg) return;
  if (Number.isFinite(v)) setCalcDraftField(cfg.key, clamp(v, cfg.min, cfg.max));
  if (cfg.key === 'deficit' || cfg.key === 'protein_g_kg') syncModeFromSliders(state.calcDraft);
  el.classList.remove('invalid'); el.removeAttribute('aria-invalid'); el.value = state.calcDraft[cfg.key];
  dirtyGuard.syncBaseline('goalModal', calcDraftSnapshot(state.calcDraft));
  renderCalc();
}
function onCalcOptInput(el) {
  const key = el.dataset.calcOpt, cfg = CALC_OPT_BOUNDS[key]; if (!cfg) return;
  const raw = el.value.trim();
  if (!raw) {
    setCalcDraftField(key, null);
    el.classList.remove('invalid'); el.removeAttribute('aria-invalid');
    dirtyGuard.syncBaseline('goalModal', calcDraftSnapshot(state.calcDraft));
    return renderCalc();
  }
  const v = num(raw, NaN), valid = Number.isFinite(v) && v >= cfg.min && v <= cfg.max;
  el.classList.toggle('invalid', !valid);
  if (!valid) el.setAttribute('aria-invalid', 'true'); else el.removeAttribute('aria-invalid');
  if (valid) {
    setCalcDraftField(key, round1(v));
    dirtyGuard.syncBaseline('goalModal', calcDraftSnapshot(state.calcDraft));
    renderCalc();
  }
}
function onCalcOptCommit(el) {
  const key = el.dataset.calcOpt, cfg = CALC_OPT_BOUNDS[key]; if (!cfg) return;
  const raw = el.value.trim(), v = num(raw, NaN);
  if (!raw) setCalcDraftField(key, null);
  else if (Number.isFinite(v) && v >= cfg.min && v <= cfg.max) setCalcDraftField(key, round1(v));
  else toast(t('calcOptRange', { min: cfg.min, max: cfg.max }), 'error');
  el.classList.remove('invalid'); el.removeAttribute('aria-invalid');
  el.value = state.calcDraft[key] === null || state.calcDraft[key] === undefined ? '' : String(state.calcDraft[key]);
  dirtyGuard.syncBaseline('goalModal', calcDraftSnapshot(state.calcDraft));
  renderCalc();
}
function onCalcCustomInput(el) {
  const field = el.dataset.calcCustom;
  if (!['cal', 'p', 'c', 'f'].includes(field)) return;
  const d = state.calcDraft;
  const base = d.customGoals || goalsFromMacros(computeMacros({ ...d, goalMode: 'lose' }));
  const v = num(el.value, NaN), max = field === 'cal' ? CUSTOM_GOAL_MAX.cal : CUSTOM_GOAL_MAX.macro;
  const valid = Number.isFinite(v) && v >= 0 && v <= max;
  el.classList.toggle('invalid', !valid);
  if (!valid) el.setAttribute('aria-invalid', 'true'); else el.removeAttribute('aria-invalid');
  if (!valid) return;
  const cg = { ...base, [field]: Math.round(v) };
  if (field === 'cal') cg.c = Math.max(0, Math.round((cg.cal - cg.p * KCAL_PER_G.p - cg.f * KCAL_PER_G.f) / KCAL_PER_G.c));
  else cg.cal = Math.min(CUSTOM_GOAL_MAX.cal, Math.round(kcalFromMacros(cg.p, cg.c, cg.f)));
  d.customGoals = cg;
  dirtyGuard.syncBaseline('goalModal', calcDraftSnapshot(d));
  renderCalc();
}
function onCalcCustomCommit(el) {
  const field = el.dataset.calcCustom;
  if (!['cal', 'p', 'c', 'f'].includes(field)) return;
  const d = state.calcDraft;
  const cg = d.customGoals || goalsFromMacros(computeMacros({ ...d, goalMode: 'lose' }));
  const v = num(el.value, NaN), max = field === 'cal' ? CUSTOM_GOAL_MAX.cal : CUSTOM_GOAL_MAX.macro;
  if (Number.isFinite(v)) {
    const next = { ...cg, [field]: Math.round(clamp(v, 0, max)) };
    if (field === 'cal') next.c = Math.max(0, Math.round((next.cal - next.p * KCAL_PER_G.p - next.f * KCAL_PER_G.f) / KCAL_PER_G.c));
    else next.cal = Math.min(CUSTOM_GOAL_MAX.cal, Math.round(kcalFromMacros(next.p, next.c, next.f)));
    d.customGoals = next;
  }
  el.classList.remove('invalid'); el.removeAttribute('aria-invalid');
  el.value = (d.customGoals || cg)[field];
  dirtyGuard.syncBaseline('goalModal', calcDraftSnapshot(d));
  renderCalc();
}
function stepCalc(key, dir) {
  const cfg = ALL_CALC_SLIDERS.find(s => s.key === key); if (!cfg) return;
  const decimals = String(cfg.step).split('.')[1]?.length ?? 0;
  setCalcDraftField(key, Number(clamp(state.calcDraft[key] + dir * cfg.step, cfg.min, cfg.max).toFixed(decimals)));
  if (key === 'deficit' || key === 'protein_g_kg') syncModeFromSliders(state.calcDraft);
  const numEl = $('#calc-num-' + key);
  numEl.classList.remove('invalid'); numEl.removeAttribute('aria-invalid');
  dirtyGuard.syncBaseline('goalModal', calcDraftSnapshot(state.calcDraft));
  renderCalc(); numEl.value = state.calcDraft[key];
}
function applyGoals() {
  const draft = state.calcDraft, r = computeMacros(draft);
  if (r.overflow || r.target <= 0) {
    toast(t(r.overflow ? 'calcOverflowBlock' : 'calcTargetPositive'), 'error');
    if (r.overflow) $('#calcWarn')?.scrollIntoView?.({ behavior: scrollBehavior(), block: 'nearest' });
    return false;
  }
  const goals = goalsFromMacros(r);
  const latestReal = db.weights().filter(w => !w.demo).at(-1);
  db.saveGoals(goals);
  db.saveCalcProfile(sanitizeCalcProfile(draft));
  db.clearRecalcSnooze();
  if (typeof onboarding !== 'undefined' && onboarding?.form) onboarding.form.autoFatApplied = false;
  // Record weight to today (matching goal effective date) only when it changed from the latest real weigh-in.
  if (draft.goalMode !== 'custom' && $('#syncWeightOnSaveGoal')?.checked && draft.weight !== latestReal?.weight) {
    saveWeight(draft.weight, todayStr());
  }
  modal.close(); toast(t('goalApplied', { ...goals, cal: fmtNum(goals.cal) })); renderAll();
  return true;
}
function resetCalc() {
  state.calcDraft = { ...DEFAULT_CALC };
  const adv = $('#calcAdvanced'); if (adv) adv.open = false;
  dirtyGuard.syncBaseline('goalModal', calcDraftSnapshot(state.calcDraft));
  renderCalc(); toast(t('calcResetOk'));
}
function resetCalcAdaptive() {
  state.calcDraft.adaptiveTdee = null;
  dirtyGuard.syncBaseline('goalModal', calcDraftSnapshot(state.calcDraft));
  renderCalc(); toast(t('calcAdaptiveResetOk'));
}
function setCalcWeekendFlex(on) {
  state.calcDraft.weekendFlex = !!on;
  dirtyGuard.syncBaseline('goalModal', calcDraftSnapshot(state.calcDraft));
  renderCalc();
}
function setCalcWeekendBoost(pct) {
  state.calcDraft.weekendBoostPct = clamp(Math.round(num(pct, WEEKEND_BOOST_BOUNDS.def)),
    WEEKEND_BOOST_BOUNDS.min, WEEKEND_BOOST_BOUNDS.max);
  dirtyGuard.syncBaseline('goalModal', calcDraftSnapshot(state.calcDraft));
  renderCalc();
}
function applyAdaptiveTdee() {
  const today = todayStr(), prof = db.calcProfile();
  const res = estimateAdaptiveTdee(db.meals(), db.weights(), prof, today);
  if (res.status !== 'ready' || !res.needsAdjustment) return false;
  const nextProf = sanitizeCalcProfile({ ...prof, adaptiveTdee: res.recommendedTdee });
  const nextMacros = computeMacros(nextProf);
  if (nextMacros.overflow || nextMacros.target <= 0) return false;
  const nextGoals = goalsFromMacros(nextMacros);
  db.saveCalcProfile(nextProf);
  db.saveGoals(nextGoals, today);
  db.clearRecalcSnooze();
  const rem = store.get(STORAGE_KEYS.reminders, {});
  store.set(STORAGE_KEYS.reminders, { ...rem, adaptiveCheckinAt: today });
  toast(t('adaptiveApplied', { tdee: fmtNum(res.recommendedTdee), cal: fmtNum(nextGoals.cal) }));
  renderAll();
  return true;
}
function dismissAdaptiveTdee() {
  const rem = store.get(STORAGE_KEYS.reminders, {});
  store.set(STORAGE_KEYS.reminders, { ...rem, adaptiveCheckinAt: todayStr() });
  toast(t('adaptiveDismissed'));
  renderAll();
}

/* 10.8 Data management */
function clearAll() {
  store.setStr(STORAGE_KEYS.cleared, 'true');
  db.saveMeals([]); db.saveWeights([]); db.saveWaists([]); db.saveFavs([]);
  db.saveScaleRefs([]); db.saveScaleRefsOn([]);
  store.del(STORAGE_KEYS.suggestPrefs); store.del(STORAGE_KEYS.suggestCache); store.del(STORAGE_KEYS.validation);
  store.del(STORAGE_KEYS.reminders);
  apiUsage.clear(); fxCache.clear(); modelCooldown.reset(); perfLog.clear();
  db.saveCalcProfile({ ...DEFAULT_CALC });
  db.resetGoals(goalsFromMacros(computeMacros(DEFAULT_CALC)));
  liveJobs.forEach(ctrl => ctrl.abort('USER'));
  state.jobs = []; persistJobs(); renderJobs();
  if (typeof clearLocalDraft === 'function') clearLocalDraft({ deletePhotos: false });
  photoHooks.clear();
  cancelVoiceRecording();
  abortRefine();
  clearFoodSearch('analysis');
  const refineInp = $('#refineInput'); if (refineInp) refineInp.value = '';
  state.analysis = null; renderAnalysis();
  state.suggest?.ctrl?.abort?.('USER');
  state.suggest = null;
  validation.ctrl?.abort?.('USER');
  validation.images = [null, null, null]; validation.infos = [null, null, null];
  validation.files = [null, null, null]; validation.hasNutritionLabel = false;
  const weightInput = $('#dailyWeightInput'); if (weightInput) weightInput.value = '';
  const waistInput = $('#dailyWaistInput'); if (waistInput) waistInput.value = '';
  clearToasts({ keepAction: false });
  modal.close(); toast(t('cleared')); renderAll();
  renderRefRow();
  if ($('#refList')) renderRefManage();
  if ($('#favManageList')) renderFavManage();
}
/** Additive: real records stay; the demo can be removed again with "Remove demo data". */
function restoreDemo() {
  store.del(STORAGE_KEYS.cleared);
  clearToasts({ keepAction: false });
  seedDemo(); modal.close(); toast(t('demoReloaded')); renderAll();
}

/* 10.9 API settings */
const CUSTOM_MODEL = '__custom__';
const apiDraftSnapshot = () => ({
  key: IS_CLAUDE ? '' : ($('#apiKeyInput')?.value || '').trim(),
  model: $('#apiModelSelect')?.value || '',
  custom: IS_CLAUDE ? '' : ($('#customModelInput')?.value || '').trim(),
  mode: $('#analysisModeSelect')?.value || 'standard'
});
const syncApiDirty = () => { if (modal.isOpen('apiModal')) dirtyGuard.syncBaseline('apiModal', apiDraftSnapshot()); };
const TIER_BADGE_CLASSES = {
  paid: 'inline-flex items-center px-2 py-0.5 rounded-full font-bold border bg-emerald-50 dark:bg-emerald-950/60 '
    + 'text-emerald-700 dark:text-emerald-300 border-emerald-200/60 dark:border-emerald-800/50',
  free: 'inline-flex items-center px-2 py-0.5 rounded-full font-bold border bg-sky-50 dark:bg-sky-950/60 '
    + 'text-sky-700 dark:text-sky-300 border-sky-200/60 dark:border-sky-800/50',
  unknown: 'inline-flex items-center px-2 py-0.5 rounded-full font-bold border bg-slate-100 dark:bg-night-track '
    + 'text-slate-600 dark:text-slate-300 border-slate-200 dark:border-night-border'
};
const modalModelTagText = val => (IS_CLAUDE ? claudeAI.label(val) : (val === AUTO_MODEL ? t('modelAutoTag') : val));
function modalModel() {
  const sel = $('#apiModelSelect');
  if (IS_CLAUDE) return claudeAI.validModel(sel.value);
  if (sel.value === AUTO_MODEL) return AUTO_MODEL;
  return normalizeModel(sel.value === CUSTOM_MODEL ? $('#customModelInput').value : sel.value);
}
function renderTierStatus({ detecting = false } = {}) {
  const box = $('#apiTierBox'), badge = $('#apiTierBadge'), desc = $('#apiTierDesc');
  if (!box || !badge || !desc) return;
  box.classList.toggle('hidden', IS_CLAUDE);
  if (IS_CLAUDE) return;
  const keyInput = $('#apiKeyInput');
  const key = (keyInput ? keyInput.value : store.str(STORAGE_KEYS.apiKey)).trim();
  const cached = key ? keyTierCache.get(key) : null;
  const tier = detecting ? 'unknown' : (cached?.tier || 'unknown');
  const freeFlash = cached?.freeFlash || CONFIG.gemini.defaultModel;
  const badgeKey = detecting ? 'tierDetecting' : tier === 'paid' ? 'tierPaidBadge' : tier === 'free' ? 'tierFreeBadge' : 'tierUnknownBadge';
  badge.className = TIER_BADGE_CLASSES[tier] || TIER_BADGE_CLASSES.unknown;
  badge.textContent = t(badgeKey);
  const selected = $('#apiModelSelect')?.value ? modalModel() : db.modelSetting();
  if (detecting) desc.textContent = t('tierDetecting');
  else if (selected !== AUTO_MODEL) desc.textContent = t('tierPinnedDesc', { m: selected });
  else if (tier === 'paid') desc.textContent = t('tierPaidDesc');
  else if (tier === 'free') desc.textContent = t('tierFreeDesc', { m: freeFlash });
  else desc.textContent = t('tierUnknownDesc', { m: freeFlash });
}
function fillModelSelect(models, current) {
  const sel = $('#apiModelSelect');
  if (IS_CLAUDE) {
    sel.innerHTML = CONFIG.claude.modelOptions.map(([id]) => `<option value="${esc(id)}">${esc(claudeAI.label(id))}</option>`).join('');
    sel.value = claudeAI.validModel(current);
    $('#currentModelTag').textContent = claudeAI.label(sel.value);
    return;
  }
  const options = new Map(CONFIG.gemini.modelOptions.map(id => [id, id]));
  models.forEach(m => options.set(m.id, m.displayName && m.displayName !== m.id ? `${m.id} — ${m.displayName}` : m.id));
  const star = id => (id === CONFIG.gemini.defaultModel ? ` (${t('recommended')})` : '');
  sel.innerHTML = `<option value="${AUTO_MODEL}">${esc(t('modelAuto'))}</option>`
    + [...options].map(([id, label]) => `<option value="${esc(id)}">${esc(label)}${star(id)}</option>`).join('')
    + `<option value="${CUSTOM_MODEL}">${t('customModel')}</option>`;
  const known = current === AUTO_MODEL || options.has(current);
  sel.value = known ? current : CUSTOM_MODEL;
  $('#customModelWrap').classList.toggle('hidden', known);
  if (!known) $('#customModelInput').value = current;
  $('#currentModelTag').textContent = modalModelTagText(modalModel());
  renderTierStatus();
}
function onModelSelectInput(el) {
  if (IS_CLAUDE) { $('#currentModelTag').textContent = claudeAI.label(el.value); syncApiDirty(); return; }
  const custom = el.value === CUSTOM_MODEL;
  $('#customModelWrap').classList.toggle('hidden', !custom);
  if (custom && !$('#customModelInput').value) $('#customModelInput').value = CONFIG.gemini.defaultModel;
  $('#currentModelTag').textContent = modalModelTagText(modalModel());
  renderTierStatus();
  syncApiDirty();
}
function openApiModal(_id, opts = {}) {
  const key = store.str(STORAGE_KEYS.apiKey);
  $('#apiKeyInput').value = key; $('#apiVerifyStatus').classList.add('hidden');
  setPasswordVisible($('#apiKeyInput'), $('#apiKeyEyeBtn'), false);
  fillModelSelect([], db.modelSetting());
  $('#analysisModeSelect').value = db.analysisMode();
  if (IS_CLAUDE) {                                   // no key: the model choice is the whole dialog
    $('#apiKeySection').classList.add('hidden'); $('#claudeModelHint').classList.remove('hidden');
    $('#apiTierBox')?.classList.add('hidden');
    $('#apiAdvanced').open = true; $('#customModelWrap').classList.add('hidden');
  } else {
    renderTierStatus();
  }
  dirtyGuard.reset('apiModal', apiDraftSnapshot());
  modal.open('apiModal', opts);
  if (!IS_CLAUDE && key.trim().length > 10) verifyKey(true);
}
let verifyKeySeq = 0;
async function verifyKey(silent = false) {
  const key = $('#apiKeyInput').value.trim(), status = $('#apiVerifyStatus'), spinner = $('#verifyIcon');
  const btn = $('[data-action="verify-key"]');
  if (!key) { if (!silent) toast(t('needKey'), 'error'); return; }
  const seq = ++verifyKeySeq;
  if (btn) btn.disabled = true;
  spinner?.classList?.add('animate-spin'); status?.classList?.remove('hidden');
  setStatus(status, 'text-slate-500', `${icon('loader', 'animate-spin')}<span>${t('verifying')}</span>`);
  try {
    const models = await gemini.listModels(key);
    if (seq !== verifyKeySeq) return;
    fillModelSelect(models, modalModel());
    if (silent && !dirtyGuard.isDirty('apiModal') && modal.isOpen('apiModal')) dirtyGuard.reset('apiModal', apiDraftSnapshot());
    await ensureKeyTier(key, { models, force: !silent });
    if (seq !== verifyKeySeq) return;
    renderTierStatus();
    setStatus(status, 'text-emerald-600 dark:text-emerald-400', `${icon('circle-check')}<span>${esc(t('verifyOk', { n: models.length }))}</span>`);
    if (!silent) toast(t('modelListUpdated'));
  } catch (err) {
    if (seq !== verifyKeySeq) return;
    setStatus(status, 'text-rose-600 dark:text-rose-300', `${icon('circle-alert')}<span>${esc(t('verifyFail', { m: err.message }))}</span>`);
    if (!silent) toast(err.message, 'error');
  } finally {
    if (seq === verifyKeySeq) {
      spinner?.classList?.remove('animate-spin');
      if (btn) btn.disabled = false;
    }
  }
}
async function redetectTier() {
  if (IS_CLAUDE) return;
  const key = $('#apiKeyInput').value.trim();
  if (!key) { toast(t('needKey'), 'error'); return; }
  const btn = $('#redetectTierBtn'), spinner = $('#redetectTierIcon');
  if (btn) btn.disabled = true;
  spinner?.classList.add('animate-spin');
  renderTierStatus({ detecting: true });
  try {
    const models = await gemini.listModels(key).catch(() => null);
    if (Array.isArray(models) && models.length) fillModelSelect(models, modalModel());
    const res = await gemini.probePaidTier(key, { models });
    renderTierStatus();
    const freeFlash = res?.freeFlash || CONFIG.gemini.defaultModel;
    toast(res?.tier === 'paid' ? t('tierUpdatedPaid')
      : res?.tier === 'free' ? t('tierUpdatedFree', { m: freeFlash })
      : t('tierUpdatedUnknown', { m: freeFlash }));
  } finally {
    spinner?.classList.remove('animate-spin');
    if (btn) btn.disabled = false;
  }
}
function saveApiSettings() {
  const model = modalModel();
  dirtyGuard.clear('apiModal');
  if (IS_CLAUDE) {
    store.setStr(STORAGE_KEYS.claudeModel, model);
    store.setStr(STORAGE_KEYS.analysisMode, $('#analysisModeSelect').value === 'precise' ? 'precise' : 'standard');
    modal.close(); toast(t('keySaved', { m: claudeAI.label(model) })); return;
  }
  const prevKey = store.str(STORAGE_KEYS.apiKey).trim();
  const key = $('#apiKeyInput').value.trim();
  store.setStr(STORAGE_KEYS.apiKey, key); store.setStr(STORAGE_KEYS.model, model);
  if (key !== prevKey) { webSearch.reset(); modelCooldown.reset(); }
  store.setStr(STORAGE_KEYS.analysisMode, $('#analysisModeSelect').value === 'precise' ? 'precise' : 'standard');
  if (key && !keyTierCache.get(key)) ensureKeyTier(key).then(() => renderTierStatus()).catch(() => {});
  updateApiDot(); modal.close(); renderBanner();
  toast(t('keySaved', { m: model === AUTO_MODEL ? t('modelAutoTag') : model }));
}
function clearApiKey() {
  store.del(STORAGE_KEYS.apiKey); store.del(STORAGE_KEYS.model); keyTierCache.clear(); webSearch.reset(); modelCooldown.reset();
  $('#apiKeyInput').value = ''; $('#apiVerifyStatus').classList.add('hidden');
  dirtyGuard.clear('apiModal');
  renderTierStatus();
  updateApiDot(); modal.close(); renderBanner(); toast(t('keyCleared'));
}

/* 10.10 Navigation */
const DATA_TABS = ['favs', 'backup', 'advanced'];
function readUrlState() {
  try {
    const search = globalThis.location?.search || '';
    if (!search) return { date: null, tab: null };
    const p = new URL('http://x/' + (search.startsWith('?') ? search : '?' + search)).searchParams;
    const rawDate = p.get('date'), rawTab = p.get('tab');
    return {
      date: rawDate && isValidDate(rawDate) ? rawDate : null,
      tab: rawTab === 'history' || rawTab === 'today' ? rawTab : null
    };
  } catch { return { date: null, tab: null }; }
}
function syncUrlState() {
  if (IS_CLAUDE) return;
  try {
    const loc = globalThis.location, hist = globalThis.history;
    if (!loc || typeof hist?.replaceState !== 'function') return;
    if (loc.protocol === 'file:' || loc.origin === 'null' || !loc.href) return;
    const url = new URL(loc.href);
    const date = selectedDate();
    if (date && date !== todayStr()) url.searchParams.set('date', date);
    else url.searchParams.delete('date');
    if (state.tab && state.tab !== 'today') url.searchParams.set('tab', state.tab);
    else url.searchParams.delete('tab');
    const next = url.pathname + url.search + url.hash;
    const cur = (loc.pathname || '') + (loc.search || '') + (loc.hash || '');
    if (next !== cur) hist.replaceState(hist.state ?? null, '', next);
  } catch { /* sandboxed or restricted origin: ignore silently */ }
}
function restoreUrlState() {
  const { date, tab } = readUrlState();
  const initialDate = date || todayStr();
  const dateInput = $('#selectedDate');
  if (dateInput) dateInput.value = initialDate;
  state.followToday = initialDate === todayStr();
  switchTab(tab === 'history' ? 'history' : 'today', { syncUrl: false, render: false });
}
function shiftSelectedDate(days) { setSelectedDate(shiftDate(selectedDate(), days)); }
function switchTab(tab, { syncUrl = true, render = true } = {}) {
  state.tab = tab === 'history' ? 'history' : 'today';
  $$('[data-action="switch-tab"]').forEach(b => {
    const on = b.dataset.tab === state.tab;
    b.setAttribute('aria-selected', String(on));
    b.setAttribute('tabindex', on ? '0' : '-1');
  });
  $('#todayPanel')?.classList.toggle('hidden', state.tab !== 'today');
  $('#favoritesBar')?.classList.toggle('hidden', state.tab !== 'today');
  if (state.tab !== 'today') $('#recentMealsBar')?.classList.add('hidden');
  else if (render) renderRecentMeals(db.meals());
  $('#timeline')?.classList.toggle('hidden', state.tab !== 'today');
  $('#historyWrap')?.classList.toggle('hidden', state.tab !== 'history');
  if (render && state.tab === 'history') renderHistory(db.meals());
  if (render && typeof renderWeightAdaptive === 'function') renderWeightAdaptive();
  if (syncUrl) syncUrlState();
}
function switchDataTab(tab) {
  const next = DATA_TABS.includes(tab) ? tab : 'favs';
  confirmTwice.reset();
  state.dataTab = next;
  $$('[data-action="switch-data-tab"]').forEach(b => {
    const on = b.dataset.dataTab === next;
    b.setAttribute('aria-selected', String(on));
    b.setAttribute('tabindex', on ? '0' : '-1');
  });
  DATA_TABS.forEach(k => { $('#dataPanel-' + k)?.classList.toggle('hidden', k !== next); });
  if (next === 'advanced') {
    renderDiagStats();
    const key = db.apiKey();
    if (!IS_CLAUDE && key && keyTierCache.get(key)?.tier === 'paid') {
      ensureUsdTwdRate().then(() => { if (modal.isOpen('dataModal') && state.dataTab === 'advanced') renderDiagStats(); });
    }
  }
}
function jumpToDate(date) {
  switchTab('today', { syncUrl: false });
  setSelectedDate(date);
  window.scrollTo?.({ top: 0, behavior: scrollBehavior() });
}


/* ── 11. Event wiring ───────────────────────────────────────────────── */

/** Modal id → opener. Modals not listed simply open. */
const MODAL_OPENERS = {
  goalModal: openGoalModal,
  dataModal: (id, opts = {}) => {
    switchDataTab(opts.tab || 'favs');
    setFavFormOpen(false);
    renderFavManage(); renderRefManage(); renderBackupStatus(); photoHooks.renderSettings();
    modal.open('dataModal', opts);
  },
  apiModal: openApiModal
};

/** data-action → handler(element, event). To add a button: give it data-action and add a line here. */
const ACTIONS = {
  // navigation & chrome
  'date-prev': () => shiftSelectedDate(-1),
  'date-next': () => shiftSelectedDate(1),
  'date-today': () => setSelectedDate(todayStr()),
  'switch-tab': el => switchTab(el.dataset.tab),
  'switch-data-tab': el => switchDataTab(el.dataset.dataTab),
  'jump-date': el => jumpToDate(el.dataset.date),
  'weight-range': el => { state.weightRange = normalizeWeightRange(el.dataset.range); renderWeight(); },
  'open-modal': el => (MODAL_OPENERS[el.dataset.modal] || modal.open)(el.dataset.modal),
  'open-suggest': () => openSuggest(),
  'shoot-meal': () => {                                    // the draft or empty plate in the day strip
    if (typeof focusCaptureTrigger === 'function') focusCaptureTrigger({ openPicker: !hasLocalDraftPhotos() });
    else { $('#uploadSlots')?.scrollIntoView?.({ behavior: scrollBehavior(), block: 'start' }); $('[data-upload="0"]')?.click?.(); }
  },
  'suggest-slot': el => toggleSuggestSlot(el.dataset.id),
  'suggest-place': el => toggleSuggestPlace(el.dataset.id),
  'suggest-run': () => runSuggest(),
  'suggest-more': () => runSuggest({ more: true }),
  'suggest-cancel': () => state.suggest?.ctrl?.abort('USER'),
  'suggest-set-key': () => { modal.close(); MODAL_OPENERS.apiModal(); },
  'suggest-log': el => logSuggestedOption(el.dataset.slot, Number(el.dataset.opt), el),
  'close-modal': el => modal.requestClose(el?.closest?.('.modal')?.id),
  'toggle-theme': () => applyTheme(state.theme === 'dark' ? 'light' : 'dark', true),
  'toggle-lang': () => applyLanguage(lang === 'zh' ? 'en' : 'zh'),
  'toggle-menu': (el, e) => appMenu.set(!appMenu.isOpen(), { focus: e?.detail === 0 ? 'first' : null }),
  'toggle-password': el => togglePasswordVisibility(el),
  'portion': el => applyPortion(Number(el.dataset.pct)),
  'edit-portion-preset': el => applyEditPortionPreset(Number(el.dataset.pct)),
  'scale-item': el => scaleItem(el.dataset.scope, Number(el.dataset.idx), Number(el.dataset.mult)),
  'pick-food-row': el => pickFoodRow(el.dataset.scope, el.dataset.key),
  'delete-meal-edit': deleteMealFromEditor,
  // photos, local draft, burst camera & analysis
  'capture-choice-burst': () => pickCaptureChoice('burst'),
  'capture-choice-gallery': () => pickCaptureChoice('gallery'),
  'capture-burst': () => burstCamera.open({ mode: 'auto' }),
  'capture-gallery': () => { pendingIngestMode = 'auto'; $('#galleryInput')?.click?.(); },
  'camera-shutter': () => burstCamera.shoot(),
  'camera-level': () => burstCamera.toggleLevel(),
  'camera-done': () => burstCamera.finish(),
  'camera-system': () => {
    const mode = burstCamera.ingestMode || 'auto';
    burstCamera.stop();
    if (modal.isOpen('cameraModal')) modal.close();
    pendingIngestMode = mode;
    $('#cameraInput')?.click?.();
  },
  'camera-pick-gallery': () => {
    const mode = burstCamera.ingestMode || 'auto';
    burstCamera.stop();
    if (modal.isOpen('cameraModal')) modal.close();
    pendingIngestMode = mode;
    $('#galleryInput')?.click?.();
  },
  'camera-del-shot': el => burstCamera.deleteShot(el.dataset.pid),
  'draft-assign': el => assignPoolPhoto(el.dataset.pid),
  'draft-quick': el => openQuickPhoto(el.dataset.pid),
  'draft-set-target': el => setActiveDraftGroup(el.dataset.gid),
  'draft-new-group': () => addDraftGroup(nowTime(), { allowEmptyReuse: true }),
  'draft-next-course': () => openCaptureChoice({ mode: 'new-group' }),
  'draft-split-each': splitEachPoolToGroups,
  'draft-merge-up': el => mergeDraftGroupUp(el.dataset.gid),
  'draft-discard-pool': discardUnselectedPool,
  'draft-clear-all': el => (el ? confirmTwice(el, 'capClearConfirm', () => clearLocalDraft()) : clearLocalDraft()),
  'draft-date-keep': keepStaleDraftDate,
  'draft-date-today': useTodayForDraftDate,
  'quick-move-group': el => moveQuickPhotoToGroup(el.dataset.gid, false),
  'quick-move-new': () => moveQuickPhotoToGroup(null, true),
  'quick-to-pool': returnQuickPhotoToPool,
  'quick-delete': deleteQuickPhoto,
  'clear-image': el => clearImage(Number(el.dataset.idx)),
  'toggle-voice': toggleVoiceInput,
  'analyze': submitAnalysis,
  'refine-analysis': runRefineAnalysis,
  'job-cancel': el => cancelJob(el.dataset.id),
  'job-retry': el => retryJob(el.dataset.id),
  'job-dismiss': el => dismissJob(el.dataset.id),
  'job-open': el => openJobResult(el.dataset.id, el),
  'add-analysis-item': addAnalysisItem,
  'toggle-analysis-row': el => toggleAnalysisRow(Number(el.dataset.idx)),
  'discard-analysis': el => discardAnalysis(el),
  'remove-item': el => removeAnalysisItem(Number(el.dataset.idx)),
  'save-meal': saveAnalysisAsMeal,
  'merge-into-meal': el => mergeAnalysisIntoExisting(el),
  // meals & favorites
  'log-again': el => { closeOpenSwipeCard(); logMealAgain(el.dataset.id); },
  'delete-meal': el => { closeOpenSwipeCard(); deleteMeal(el.dataset.id); },
  'swipe-toggle': el => toggleSwipeCard(el.dataset.id),
  'snooze-backup': () => snoozeReminder({ backupSnoozedUntil: shiftDate(todayStr(), CONFIG.reminders.backupSnoozeDays) }),
  'snooze-recalc': () => snoozeReminder({ recalcSnoozedAt: db.weights().filter(w => !w.demo).at(-1)?.weight ?? null }),
  'edit-fav': el => openFavoriteEditor(Number(el.dataset.idx)),
  'edit-meal': el => { closeOpenSwipeCard(); openMealEditor(el.dataset.id); },
  'toggle-edit-row': el => toggleEditRow(Number(el.dataset.idx)),
  'edit-add-item': addEditItem,
  'edit-remove-item': el => removeEditItem(Number(el.dataset.idx)),
  'save-meal-edit': saveMealEdit,
  'fav-meal': el => toggleFavoriteForMeal(el.dataset.id),
  'fav-half-toggle': () => { state.favHalf = !state.favHalf; renderFavorites(); },
  'fav-expand-toggle': () => { state.favsExpanded = !state.favsExpanded; renderFavorites(); },
  'quick-log': el => { if (Date.now() < suppressFavClickUntil) return; quickLogFavorite(Number(el.dataset.idx)); },
  'quick-log-recent': el => quickLogRecent(el.dataset.id),
  'copy-yesterday': copyYesterdayMeals,
  'toggle-fav-form': () => setFavFormOpen($('#favForm')?.classList.contains('hidden'), { focus: true }),
  'remove-fav': el => removeFavorite(Number(el.dataset.idx)),
  'toggle-ref': el => toggleScaleRef(el.dataset.id),
  'remove-ref': el => removeScaleRef(el.dataset.id),
  'add-ref-preset': el => addRefPreset(Number(el.dataset.idx)),
  'manage-refs': () => openRefManager(),
  // goals calculator & adaptive TDEE
  'calc-reset': resetCalc,
  'calc-reset-adaptive': resetCalcAdaptive,
  'calc-weekend-boost': el => setCalcWeekendBoost(Number(el.dataset.boost)),
  'calc-mode': el => applyCalcMode(el.dataset.mode),
  'calc-gender': el => {
    setCalcDraftField('gender', el.dataset.gender);
    dirtyGuard.syncBaseline('goalModal', calcDraftSnapshot(state.calcDraft));
    renderCalc();
  },
  'calc-step': el => stepCalc(el.dataset.key, Number(el.dataset.dir)),
  'save-goals': applyGoals,
  'adaptive-apply': applyAdaptiveTdee,
  'adaptive-dismiss': dismissAdaptiveTdee,
  // data management
  'clear-all': el => confirmTwice(el, 'confirmClearBtn', clearAll),
  'restore-demo': restoreDemo,
  'export-csv': exportCSV,
  'export-json': exportJSON,
  'delete-weight': () => deleteWeightForDate(),
  'delete-waist': () => deleteWaistForDate(),
  'copy-log': copyDiagnostics,
  'copy-latest-diag': copyLatestDiagnostic,
  'open-validation': openValidation,
  'val-run': runValidation,
  'val-remove-photo': el => removeValidationPhoto(Number(el.dataset.idx)),
  'val-cancel': () => validation.ctrl?.abort('USER'),
  'val-delete': el => { validation.save(validation.cases().filter(c => c.id !== el.dataset.id)); renderValidation(); },
  'val-export': () => download(new Blob([validationCsv(validation.cases())], { type: 'text/csv;charset=utf-8;' }), `NutriLens_validation_${todayStr()}.csv`),
  'val-copy': async () => {
    const text = JSON.stringify({ summary: validationSummary(validation.cases()), cases: validation.cases() }, null, 2);
    try { await navigator.clipboard.writeText(text); toast(t('valCopied')); }
    catch { download(new Blob([text], { type: 'application/json' }), `NutriLens_validation_${todayStr()}.json`); }
  },
  'val-clear': el => confirmTwice(el, 'valClearConfirm', () => { validation.save([]); renderValidation(); }),
  'clear-log': () => { perfLog.clear(); toast(t('logCleared')); renderDiagStats(); },
  'clear-cooldown': () => { modelCooldown.reset(); toast(t('cooldownCleared')); renderDiagStats(); },
  'reset-usage': el => confirmTwice(el, 'confirmResetUsageBtn', () => { apiUsage.clear(); toast(t('usageResetDone')); renderDiagStats(); }),
  // onboarding, demo data & key guide
  'ob-start': () => openOnboarding(1),
  'ob-explore': exploreDemo,
  'ob-later': onboardingLater,
  'ob-back': onboardingBack,
  'ob-next': el => showOnboardingStep(Number(el.dataset.next)),
  'ob-paste': onboardingPaste,
  'ob-verify': onboardingVerifyKey,
  'ob-goals-next': onboardingSaveGoals,
  'ob-finish': el => finishOnboarding(!!el.dataset.shoot),
  'ob-replay': () => { modal.close(); openOnboarding('welcome', { replay: true }); },
  'ob-dismiss': () => { onboarding.save({ status: 'done' }); renderBanner(); },
  'clear-demo': () => { clearDemoData(); clearToasts({ keepAction: false }); toast(t('demoCleared')); renderAll(); },
  'open-guide': openKeyGuide,
  'close-guide': closeKeyGuide,
  'dismiss-hint': () => { store.setStr(STORAGE_KEYS.hintResult, '1'); $('#firstResultHint').classList.add('hidden'); },
  // API settings
  'verify-key': () => verifyKey(false),
  'redetect-tier': redetectTier,
  'save-api': saveApiSettings,
  'clear-key': el => (el ? confirmTwice(el, 'confirmClearKey', clearApiKey) : clearApiKey())
};

/** `input` events by element id (data-calc / data-item inputs are matched by attribute). */
const INPUT_HANDLERS = {
  portionSlider: onPortionInput,
  resFoodSearch: el => renderFoodSearchResults('analysis', el.value),
  editFoodSearch: el => renderFoodSearchResults('edit', el.value),
  apiModelSelect: onModelSelectInput,
  customModelInput: () => { $('#currentModelTag').textContent = modalModelTagText(modalModel()); renderTierStatus(); syncApiDirty(); },
  apiKeyInput: () => { $('#apiVerifyStatus').classList.add('hidden'); renderTierStatus(); syncApiDirty(); },
  analysisModeSelect: syncApiDirty,
  obKey: () => {
    onboarding.form.keyStatus = null;
    $('#obKeyStatus').innerHTML = '';
    if (typeof syncOnboardingKeyActions === 'function') syncOnboardingKeyActions();
  },
  dailyWeightInput: el => setFieldError(el, $('#weightError'), ''),
  dailyWaistInput: el => setFieldError(el, $('#waistError'), ''),
  newFavName: el => setFieldError(el, $('#favError'), ''),
  newRefName: el => setFieldError(el, $('#refError'), ''),
  newRefSize: el => setFieldError(el, $('#refError'), ''),
  valCal: el => setFieldError(el, null, ''),
  editMealName: syncEditDirty,
  editMealDate: syncEditDirty,
  editMealTime: syncEditDirty,
  obAge: el => { setFieldError(el, $('#obGoalError'), ''); renderGoalPreview(); },
  obHeight: el => { setFieldError(el, $('#obGoalError'), ''); renderGoalPreview(); },
  obWeight: el => { setFieldError(el, $('#obGoalError'), ''); renderGoalPreview(); }
};
/** `change` events by element id (data-upload inputs are matched by attribute). */
const CHANGE_HANDLERS = {
  importFile: el => { importJSON(el.files[0]); el.value = ''; },
  obImportFile: el => { importJSON(el.files[0], () => { onboarding.save({ status: 'done', step: 0 }); closeOnboarding(); }); el.value = ''; },
  cameraInput: el => { ingestCapturedFiles(el.files); el.value = ''; },
  galleryInput: el => { ingestCapturedFiles(el.files); el.value = ''; },
  quickLabelCb: el => toggleQuickPhotoLabel(el.checked),
  draftAutoCleanCb: el => { draftState.autoCleanPool = Boolean(el.checked); saveDraftMeta(); },
  selectedDate: el => setSelectedDate(el.value),
  mealTimeInput: () => { mealTime.auto = false; },
  apiModelSelect: onModelSelectInput,
  analysisModeSelect: syncApiDirty,
  calcWeekendFlex: el => setCalcWeekendFlex(el.checked),
  editMealDate: syncEditDirty,
  editMealTime: syncEditDirty,
  resMealName: el => { if (state.analysis) { state.analysis.name = el.value; state.analysis.dirty = true; } },
  dietPrefs: el => {
    const diet = cleanText(el.value, CONFIG.suggest.dietMax);
    saveSuggestPrefs({ diet });
    const sum = $('#dietPrefsSummary');
    if (sum) sum.textContent = diet || t('dietPrefsNone');
  }
};
Object.assign(modal.onClose, {
  cameraModal: () => burstCamera.onModalClosed(),
  photoQuickModal: () => {
    const pid = quickPhotoPid, skip = quickPhotoSkipFocus;
    quickPhotoPid = null;
    quickPhotoSkipFocus = false;
    quickPhotoSeq++;
    const img = $('#quickPhotoImg');
    if (img) img.src = QUICK_PHOTO_BLANK;
    if (!skip && pid && (!document.activeElement || document.activeElement === document.body)) {
      $(`#uploadSlots [data-pid="${pid}"]`)?.focus?.();
    }
  }
});
const SUBMIT_HANDLERS = { weightForm: logWeightFromForm, waistForm: logWaistFromForm, favForm: addFavoriteFromForm, refForm: addRefFromForm };

/* ── Favorites long-press & meal card swipe-left reveal ─────────────── */
const FAV_LONG_PRESS = { pressMs: 120, holdMs: 460, movePx: 10, suppressMs: 650 };
let suppressFavClickUntil = 0;

function bindFavoriteLongPress() {
  let lp = null;
  const clear = () => {
    if (!lp) return;
    clearTimeout(lp.pressTimer);
    clearTimeout(lp.holdTimer);
    lp.chip.classList.remove('is-pressing');
    lp = null;
  };
  document.addEventListener('pointerdown', e => {
    if (e.isPrimary === false || (typeof e.button === 'number' && e.button !== 0)) return;
    const chip = e.target?.closest?.('#favoritesList [data-action="quick-log"]');
    if (!chip) return;
    clear();
    const idx = Number(chip.dataset.idx);
    const cur = { chip, idx, x: e.clientX, y: e.clientY, pointerId: e.pointerId, fired: false, pressTimer: null, holdTimer: null };
    cur.pressTimer = setTimeout(() => { if (lp === cur) chip.classList.add('is-pressing'); }, FAV_LONG_PRESS.pressMs);
    cur.holdTimer = setTimeout(() => {
      if (lp !== cur) return;
      cur.fired = true;
      suppressFavClickUntil = Date.now() + FAV_LONG_PRESS.suppressMs;
      chip.classList.remove('is-pressing');
      try { navigator.vibrate?.(12); } catch { /* vibration optional */ }
      openFavoriteEditor(cur.idx, { returnToDataModal: false });
    }, FAV_LONG_PRESS.holdMs);
    lp = cur;
  });
  document.addEventListener('pointermove', e => {
    if (!lp || (typeof e.pointerId === 'number' && lp.pointerId !== e.pointerId)) return;
    if (Math.hypot(e.clientX - lp.x, e.clientY - lp.y) > FAV_LONG_PRESS.movePx) clear();
  });
  const end = e => {
    if (!lp || (e && typeof e.pointerId === 'number' && lp.pointerId !== e.pointerId)) return;
    if (lp.fired) suppressFavClickUntil = Date.now() + FAV_LONG_PRESS.suppressMs;
    clear();
  };
  document.addEventListener('pointerup', end);
  document.addEventListener('pointercancel', end);
  window.addEventListener('blur', clear);
  document.addEventListener('scroll', () => { if (lp && !lp.fired) clear(); }, true);
  document.addEventListener('contextmenu', e => {
    const chip = e.target?.closest?.('#favoritesList [data-action="quick-log"]');
    if (!chip) return;
    e.preventDefault();
    if (Date.now() < suppressFavClickUntil) return;
    clear();
    openFavoriteEditor(Number(chip.dataset.idx), { returnToDataModal: false });
  });
}

const MEAL_SWIPE = { width: 198, openPx: 66, closeDragPx: 44, edgeGuard: 20, lockPx: 10, suppressMs: 450 };
let openSwipeCard = null;
let suppressSwipeClickUntil = 0;

function setSwipeCard(card, open) {
  if (!card) return;
  if (open && openSwipeCard && openSwipeCard !== card) setSwipeCard(openSwipeCard, false);
  const fg = $('.meal-swipe-fg', card);
  if (!fg) return;
  card.classList.toggle('is-swiped', open);
  fg.classList.remove('is-dragging');
  fg.style.transform = open ? `translate3d(-${MEAL_SWIPE.width}px, 0, 0)` : '';
  $('[data-action="swipe-toggle"]', card)?.setAttribute('aria-expanded', String(open));
  openSwipeCard = open ? card : (openSwipeCard === card ? null : openSwipeCard);
}
function closeOpenSwipeCard() {
  if (!openSwipeCard) return;
  const prev = openSwipeCard;
  openSwipeCard = null;
  setSwipeCard(prev, false);
}
function toggleSwipeCard(mealId) {
  const card = $$('#timeline .meal-swipe').find(c => c.dataset.mealId === mealId);
  if (!card) return;
  setSwipeCard(card, !card.classList.contains('is-swiped'));
}

function bindTimelineSwipe() {
  let sw = null;
  const finishSwipe = cancelled => {
    if (!sw) return;
    const cur = sw;
    sw = null;
    cur.fg.classList.remove('is-dragging');
    if (cur.axis !== 'x') return;
    suppressSwipeClickUntil = Date.now() + MEAL_SWIPE.suppressMs;
    if (cancelled) { setSwipeCard(cur.card, cur.startOffset < 0); return; }
    const shouldOpen = cur.startOffset === 0
      ? cur.curOffset <= -MEAL_SWIPE.openPx
      : cur.curOffset <= -(MEAL_SWIPE.width - MEAL_SWIPE.closeDragPx);
    setSwipeCard(cur.card, shouldOpen);
  };
  document.addEventListener('touchstart', e => {
    if (!e.touches || e.touches.length !== 1) { if (sw) finishSwipe(true); return; }
    const card = e.target?.closest?.('#timeline .meal-swipe');
    if (!card) {
      if (openSwipeCard && !e.target?.closest?.('.meal-swipe-actions')) closeOpenSwipeCard();
      if (sw) finishSwipe(true);
      return;
    }
    if (e.target?.closest?.('.meal-swipe-actions')) { if (sw) finishSwipe(true); return; }
    const t0 = e.touches[0], vw = window.innerWidth || 9999;
    if (t0.clientX < MEAL_SWIPE.edgeGuard || t0.clientX > vw - MEAL_SWIPE.edgeGuard) { if (sw) finishSwipe(true); return; }
    if (openSwipeCard && openSwipeCard !== card) closeOpenSwipeCard();
    const fg = $('.meal-swipe-fg', card);
    if (!fg) { if (sw) finishSwipe(true); return; }
    const startOffset = card.classList.contains('is-swiped') ? -MEAL_SWIPE.width : 0;
    sw = { card, fg, startX: t0.clientX, startY: t0.clientY, startOffset, curOffset: startOffset, axis: null };
  }, { passive: true });
  document.addEventListener('touchmove', e => {
    if (!sw || !e.touches || e.touches.length !== 1) return;
    const dx = e.touches[0].clientX - sw.startX, dy = e.touches[0].clientY - sw.startY;
    if (!sw.axis) {
      if (Math.hypot(dx, dy) < MEAL_SWIPE.lockPx) return;
      if (Math.abs(dx) > Math.abs(dy) * 1.25) {
        sw.axis = 'x';
        sw.fg.classList.add('is-dragging');
      } else {
        sw.axis = 'y';
        return;
      }
    }
    if (sw.axis !== 'x') return;
    e.preventDefault();
    const raw = sw.startOffset + dx;
    const off = raw > 0 ? 0 : raw < -MEAL_SWIPE.width ? -MEAL_SWIPE.width + (raw + MEAL_SWIPE.width) * 0.2 : raw;
    sw.curOffset = off;
    sw.fg.style.transform = `translate3d(${off}px, 0, 0)`;
  }, { passive: false });
  document.addEventListener('touchend', () => finishSwipe(false), { passive: true });
  document.addEventListener('touchcancel', () => finishSwipe(true), { passive: true });
  document.addEventListener('click', e => {
    if (e.target?.closest?.('.meal-swipe-actions')) return;
    if (Date.now() < suppressSwipeClickUntil && e.target?.closest?.('#timeline .meal-swipe-fg')) {
      e.preventDefault(); e.stopPropagation();
      return;
    }
    if (!openSwipeCard) return;
    const inOpen = openSwipeCard.contains?.(e.target);
    if (inOpen) {
      if (e.target?.closest?.('[data-action="swipe-toggle"]')) return;
      e.preventDefault(); e.stopPropagation();
      closeOpenSwipeCard();
    } else {
      closeOpenSwipeCard();
    }
  }, true);
  document.addEventListener('focusin', e => {
    const actions = e.target?.closest?.('.meal-swipe-actions');
    const card = actions?.closest?.('.meal-swipe');
    if (card && !card.classList.contains('is-swiped')) setSwipeCard(card, true);
  });
  document.addEventListener('focusout', e => {
    if (!openSwipeCard || !e.relatedTarget) return;
    if (!openSwipeCard.contains?.(e.relatedTarget)) closeOpenSwipeCard();
  });
}

/** Closes open FOOD_TABLE dropdown(s) for `scopes` (returns true if any was open). */
function closeOpenFoodSearch(target = null, { scopes = ['edit', 'analysis'], restoreFocus = false } = {}) {
  let closed = false;
  for (const scope of scopes) {
    const cfg = FOOD_SEARCH_IDS[scope];
    if (!cfg || !isFoodSearchOpen(scope)) continue;
    if (target && (target.closest?.(cfg.box) || target.closest?.(cfg.inp) || target.closest?.(cfg.empty))) continue;
    clearFoodSearch(scope, { restoreFocus });
    closed = true;
  }
  return closed;
}

function setFoodSearchActive(inp, opts, next) {
  opts.forEach(o => o.setAttribute?.('aria-selected', String(o === next)));
  if (next && next.id) inp.setAttribute?.('aria-activedescendant', next.id);
  else inp.removeAttribute?.('aria-activedescendant');
  (next || inp).focus?.();
}

function nextFoodSearchOption(key, opts, inInput, target) {
  if (inInput) return key === 'ArrowDown' ? opts[0] : opts.at(-1);
  if (key === 'Home') return opts[0];
  if (key === 'End') return opts.at(-1);
  const cur = target.closest ? target.closest('[role="option"]') || target : target;
  const idx = opts.indexOf(cur);
  if (key === 'ArrowDown') return idx >= 0 && idx + 1 < opts.length ? opts[idx + 1] : null;
  return idx > 0 ? opts[idx - 1] : null;
}

/** Moves focus with ArrowDown / ArrowUp / Home / End in a food-search combobox, syncing aria-activedescendant, and closes on Tab. */
function handleFoodSearchKeydown(e) {
  const k = e.key;
  const isNav = k === 'ArrowDown' || k === 'ArrowUp' || k === 'Home' || k === 'End';
  if (!isNav && k !== 'Tab') return false;
  for (const [scope, cfg] of Object.entries(FOOD_SEARCH_IDS)) {
    const inp = $(cfg.inp), box = $(cfg.box);
    if (!inp || !box || box.classList.contains('hidden')) continue;
    const inInput = e.target === inp, inList = !inInput && Boolean(box.contains?.(e.target));
    if (!inInput && !inList) continue;
    if (k === 'Tab') { clearFoodSearch(scope); return false; }
    if (inInput && (k === 'Home' || k === 'End')) return false;
    const opts = $$('[role="option"]', box);
    if (!opts.length) return false;
    e.preventDefault();
    setFoodSearchActive(inp, opts, nextFoodSearchOption(k, opts, inInput, e.target));
    return true;
  }
  return false;
}

function bindEvents() {
  bindFavoriteLongPress();
  bindTimelineSwipe();
  document.addEventListener('click', e => {
    const el = e.target.closest?.('[data-action]');
    if (appMenu.isOpen() && el?.dataset.action !== 'toggle-menu') {
      const fromMenu = !!$('#appMenu')?.contains?.(e.target);
      appMenu.set(false, { restoreFocus: fromMenu });   // any click closes the menu; restore focus when activated inside
    }
    if (el) ACTIONS[el.dataset.action]?.(el, e);
    closeOpenFoodSearch(e.target);
    if (e.target.classList?.contains('modal') && Date.now() >= suppressFavClickUntil) modal.requestClose();
    if (e.target.id === 'keyGuide') closeKeyGuide();
  });
  document.addEventListener('keydown', e => {
    if (dialogA11y.handleTab(e)) return;
    if (appMenu.handleKeydown(e)) return;
    if (handleFoodSearchKeydown(e)) return;
    if (e.key === 'Enter' && !e.isComposing) {
      const id = e.target?.id;
      if (id === 'refineInput') { e.preventDefault(); runRefineAnalysis(); return; }
      if (id === 'mealNoteInput') { e.preventDefault(); submitAnalysis(); return; }
      if (id === 'suggestNote') { e.preventDefault(); runSuggest(); return; }
      if (id === 'obKey') { e.preventDefault(); onboardingVerifyKey(); return; }
    }
    const tab = e.target?.closest?.('[role="tab"]');
    if (tab && (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'Home' || e.key === 'End')) {
      const list = tab.closest?.('[role="tablist"]');
      const tabs = list ? $$('[role="tab"]', list) : [];
      if (tabs.length > 1) {
        e.preventDefault();
        const idx = tabs.indexOf(tab);
        const next = e.key === 'Home' ? tabs[0] : e.key === 'End' ? tabs.at(-1)
          : tabs[(idx + (e.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length];
        if (next?.dataset.tab) switchTab(next.dataset.tab);
        else if (next?.dataset.dataTab) switchDataTab(next.dataset.dataTab);
        next?.focus?.();
        return;
      }
    }
    if (e.key !== 'Escape') return;
    // Closes the active top layer strictly; first-run onboarding closes via "Set up later" (replays allow Esc)
    if (keyGuideOpen()) { closeKeyGuide(); return; }
    if (onboardingOpen()) { if (onboarding.replay) closeOnboarding(); return; }
    const topModal = modal.top();
    if (topModal) {
      if (topModal === 'mealModal' && closeOpenFoodSearch(null, { scopes: ['edit'], restoreFocus: true })) return;
      modal.requestClose(topModal);
      return;
    }
    if (appMenu.isOpen()) { appMenu.set(false, { restoreFocus: true }); return; }
    if (openSwipeCard) { closeOpenSwipeCard(); return; }
    closeOpenFoodSearch(null, { scopes: ['analysis'], restoreFocus: true });
  });
  document.addEventListener('input', e => {
    const el = e.target;
    if (el.dataset.numeric !== undefined) {                          // digits, one "." (and "-" where allowed) only
      const clean = sanitizeNumericText(el.value, el.dataset.allowNegative !== undefined);
      if (clean !== el.value) el.value = clean;
    }
    if (el.dataset.calc) onCalcInput(el);
    else if (el.dataset.calcOpt) onCalcOptInput(el);
    else if (el.dataset.calcCustom) onCalcCustomInput(el);
    else if (el.dataset.item) onItemInput(el);
    else if (el.dataset.edit) onEditInput(el);
    else if (el.dataset.draftNote) setDraftGroupNote(el.dataset.draftNote, el.value);
    else if (el.dataset.draftCustomShare) setDraftGroupCustomShare(el.dataset.draftCustomShare, el.value);
    else INPUT_HANDLERS[el.id]?.(el);
  });
  // Desktop convenience: select numeric value on focus so typing replaces it; skipped on touch phones so iOS doesn't flash the copy callout bar.
  const isTouchOnly = () => typeof matchMedia === 'function' && matchMedia('(hover: none) and (pointer: coarse)').matches;
  let justFocused = null;
  document.addEventListener('focusin', e => {
    const el = e.target;
    if (isTouchOnly() || el.dataset?.numeric === undefined || typeof el.select !== 'function') return;
    justFocused = el; el.select();
  });
  document.addEventListener('keydown', () => { justFocused = null; }, true);      // once typing starts, never re-select (it would swallow digits)
  document.addEventListener('click', e => { if (justFocused && e.target === justFocused) justFocused.select(); justFocused = null; }, true);
  document.addEventListener('change', e => {
    const el = e.target;
    if (el.dataset.upload !== undefined) handleImage(el.files[0], Number(el.dataset.upload), el);
    else if (el.dataset.draftShare) setDraftGroupShare(el.dataset.draftShare, el.value);
    else if (el.dataset.draftCustomShare) setDraftGroupCustomShare(el.dataset.draftCustomShare, el.value, { commit: true, el });
    else if (el.dataset.valPhoto !== undefined) onValidationPhoto(el);
    else if (el.id === 'valRuns' || el.id === 'valStd' || el.id === 'valPre' || el.id === 'valHasLabel') updateValidationCost();
    else if (el.dataset.calc && el.type === 'text') onCalcCommit(el);
    else if (el.dataset.calcOpt) onCalcOptCommit(el);
    else if (el.dataset.calcCustom) onCalcCustomCommit(el);
    else if (el.name === 'obGender' || el.name === 'obActivity' || el.name === 'obGoal' || el.name === 'obPace') {
      if (el.name === 'obGender') $$('input[name="obGender"]').forEach(r => setFieldError(r, $('#obGoalError'), ''));
      if (el.name === 'obActivity' || el.name === 'obGoal') {
        Object.assign(onboarding.form, { savedDeficit: null, paceManual: false, loseDeficit: null });
      }
      if (el.name === 'obPace') {
        Object.assign(onboarding.form, { savedDeficit: null, paceManual: true, loseDeficit: num(el.value, 15) });
      }
      renderGoalPreview();
    } else CHANGE_HANDLERS[el.id]?.(el);
  });
  document.addEventListener('submit', e => {
    const handler = SUBMIT_HANDLERS[e.target.id];
    if (handler) { e.preventDefault(); handler(); }
  });
  document.addEventListener('visibilitychange', () => {
    screenWakeLock.sync();
    if (document.hidden) {
      cancelVoiceRecording({ keepTranscribing: true });
      if (modal.isOpen('cameraModal')) burstCamera.finish();
      else burstCamera.stop();
    } else { tabTitle.reset(); resumeInterruptedJobs(); }
  });
  ['#galleryInput', '#cameraInput'].forEach(sel => {
    $(sel)?.addEventListener?.('cancel', () => { pendingIngestMode = 'auto'; });
  });
  window.addEventListener('popstate', () => { if (typeof overlayBack !== 'undefined') overlayBack.handlePopState(); });
  window.addEventListener('beforeunload', onBeforeUnload);
  window.addEventListener('pagehide', () => {
    cancelVoiceRecording();
    burstCamera.stop();
    if (modal.isOpen('cameraModal')) modal.close();
  });
  window.addEventListener('online', () => { renderOfflineBadge(); flushOfflineQueue(); resumeInterruptedJobs(); });
  window.addEventListener('offline', renderOfflineBadge);
}

/* ── 12. Boot ───────────────────────────────────────────────────────── */
/** Resolves when the boot below has finished; photos.js waits for it before touching photos (it needs the meals). */
let appReady = null;
const appBooted = new Promise(r => { appReady = r; });
window.addEventListener('DOMContentLoaded', async () => {
  let offline = false;
  if (IS_CLAUDE) {                          // the records come from the viewer's cloud copy before anything renders
    offline = (await cloud.start()) === 'offline';
    lang = detectInitialLang();             // the language may have come from the cloud
  }
  renderStaticTemplates();
  // Offline without knowing the cloud: start-up defaults are not changes, and nobody is greeted as a new user.
  cloud.quiet = offline;
  initData({ unknownUser: offline });
  cloud.quiet = false;
  restoreUrlState();
  mealTime.reset();
  bindEvents();
  applyI18n();
  applyTheme(store.str(STORAGE_KEYS.theme, document.documentElement.classList.contains('dark') ? 'dark' : 'light'));
  updateApiDot();
  renderOfflineBadge();
  renderVoiceButton();
  registerServiceWorker();
  renderAll(); renderJobs();
  const ob = onboarding.load();
  if (ob.status === 'new') openOnboarding('welcome');
  else if (ob.status === 'setup') openOnboarding(ob.step || 1);   // resume after leaving for AI Studio or a reload
  setInterval(clockTick, 1000);
  appReady();
  initCaptureDraft();
  if (!IS_CLAUDE && !isOffline()) { flushOfflineQueue(); resumeInterruptedJobs(); }
});
