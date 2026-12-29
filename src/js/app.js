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

/* 10.2–10.4 live in js/jobs.js, js/voice.js and js/editor.js */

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

/* 10.6 Saved-meal editor lives in js/editor.js; 10.7 Weight, waist & goals live in js/goals-ui.js */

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

/** Shell modal openers (other modules self-register into MODAL_OPENERS). */
Object.assign(MODAL_OPENERS, {
  dataModal: (id, opts = {}) => {
    switchDataTab(opts.tab || 'favs');
    setFavFormOpen(false);
    renderFavManage(); renderRefManage(); renderBackupStatus(); photoHooks.renderSettings();
    modal.open('dataModal', opts);
  },
  apiModal: openApiModal
});

/** Shell data-action handlers (feature modules self-register into ACTIONS). */
Object.assign(ACTIONS, {
  // navigation & chrome
  'date-prev': () => shiftSelectedDate(-1),
  'date-next': () => shiftSelectedDate(1),
  'date-today': () => setSelectedDate(todayStr()),
  'switch-tab': el => switchTab(el.dataset.tab),
  'switch-data-tab': el => switchDataTab(el.dataset.dataTab),
  'jump-date': el => jumpToDate(el.dataset.date),
  'open-modal': el => (MODAL_OPENERS[el.dataset.modal] || modal.open)(el.dataset.modal),
  'shoot-meal': () => {                                    // the draft or empty plate in the day strip
    if (typeof focusCaptureTrigger === 'function') focusCaptureTrigger({ openPicker: !hasLocalDraftPhotos() });
    else { $('#uploadSlots')?.scrollIntoView?.({ behavior: scrollBehavior(), block: 'start' }); $('[data-upload="0"]')?.click?.(); }
  },
  'close-modal': el => modal.requestClose(el?.closest?.('.modal')?.id),
  'toggle-theme': () => applyTheme(state.theme === 'dark' ? 'light' : 'dark', true),
  'toggle-lang': () => applyLanguage(lang === 'zh' ? 'en' : 'zh'),
  'toggle-menu': (el, e) => appMenu.set(!appMenu.isOpen(), { focus: e?.detail === 0 ? 'first' : null }),
  'toggle-password': el => togglePasswordVisibility(el),
  // meals, favorites & scale references
  'log-again': el => { closeOpenSwipeCard(); logMealAgain(el.dataset.id); },
  'delete-meal': el => { closeOpenSwipeCard(); deleteMeal(el.dataset.id); },
  'swipe-toggle': el => toggleSwipeCard(el.dataset.id),
  'snooze-backup': () => snoozeReminder({ backupSnoozedUntil: shiftDate(todayStr(), CONFIG.reminders.backupSnoozeDays) }),
  'snooze-recalc': () => snoozeReminder({ recalcSnoozedAt: db.weights().filter(w => !w.demo).at(-1)?.weight ?? null }),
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
  // data management & diagnostics
  'clear-all': el => confirmTwice(el, 'confirmClearBtn', clearAll),
  'restore-demo': restoreDemo,
  'export-csv': exportCSV,
  'export-json': exportJSON,
  'copy-log': copyDiagnostics,
  'copy-latest-diag': copyLatestDiagnostic,
  'clear-log': () => { perfLog.clear(); toast(t('logCleared')); renderDiagStats(); },
  'clear-cooldown': () => { modelCooldown.reset(); toast(t('cooldownCleared')); renderDiagStats(); },
  'reset-usage': el => confirmTwice(el, 'confirmResetUsageBtn', () => { apiUsage.clear(); toast(t('usageResetDone')); renderDiagStats(); }),
  'clear-demo': () => { clearDemoData(); clearToasts({ keepAction: false }); toast(t('demoCleared')); renderAll(); },
  'dismiss-hint': () => { store.setStr(STORAGE_KEYS.hintResult, '1'); $('#firstResultHint').classList.add('hidden'); },
  // API settings
  'verify-key': () => verifyKey(false),
  'redetect-tier': redetectTier,
  'save-api': saveApiSettings,
  'clear-key': el => (el ? confirmTwice(el, 'confirmClearKey', clearApiKey) : clearApiKey())
});

/** Shell `input` handlers by element id (feature modules self-register into INPUT_HANDLERS). */
Object.assign(INPUT_HANDLERS, {
  apiModelSelect: onModelSelectInput,
  customModelInput: () => { $('#currentModelTag').textContent = modalModelTagText(modalModel()); renderTierStatus(); syncApiDirty(); },
  apiKeyInput: () => { $('#apiVerifyStatus').classList.add('hidden'); renderTierStatus(); syncApiDirty(); },
  analysisModeSelect: syncApiDirty,
  newFavName: el => setFieldError(el, $('#favError'), ''),
  newRefName: el => setFieldError(el, $('#refError'), ''),
  newRefSize: el => setFieldError(el, $('#refError'), '')
});
/** Shell `change` handlers by element id (feature modules self-register into CHANGE_HANDLERS). */
Object.assign(CHANGE_HANDLERS, {
  importFile: el => { importJSON(el.files[0]); el.value = ''; },
  selectedDate: el => setSelectedDate(el.value),
  mealTimeInput: () => { mealTime.auto = false; },
  apiModelSelect: onModelSelectInput,
  analysisModeSelect: syncApiDirty
});
Object.assign(SUBMIT_HANDLERS, { favForm: addFavoriteFromForm, refForm: addRefFromForm });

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
