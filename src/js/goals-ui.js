'use strict';
/* =====================================================================
 * NutriLens AI — weight/waist tracker & daily goal calculator (#goalModal)
 * =====================================================================
 * Owns weight/waist views & CRUD, TDEE/macro calculator views & handlers,
 * and adaptive TDEE check-in actions. Self-registers into shared UI registries.
 */

/* ── Weight & waist views ───────────────────────────────────────────── */
const statTile = (label, val, sub, cls = '') => `<div class="px-1"><div class="text-xs text-slate-500 dark:text-night-muted">${label}</div>
  <div class="text-xl sm:text-2xl font-bold mono mt-0.5 ${cls}">${val}</div>${sub ? `<div class="text-xs text-slate-500 dark:text-night-muted mt-0.5 mono">${sub}</div>` : ''}</div>`;
const kgHtml = v => `${v} <span class="text-sm font-normal text-slate-500">kg</span>`;

function renderWeight(meals = null) {
  const date = selectedDate(), list = db.weights();
  // A past date is spelled out in an amber pill, so nobody logs today's weight onto yesterday by accident
  const isToday = date === todayStr(), dateLabel = $('#weightDateLabel');
  dateLabel.textContent = isToday ? t('today') : t('weightForDate', { d: fmtShortDate(date) });
  dateLabel.className = isToday ? 'font-bold inline-block whitespace-nowrap'
    : 'font-bold inline-block whitespace-nowrap text-xs px-2 py-1 rounded-full bg-amber-100 text-amber-800 dark:bg-amber-950/70 dark:text-amber-300';
  $('#weightDeleteBtn').classList.toggle('hidden', !list.some(w => w.date === date));
  const input = $('#dailyWeightInput');
  if (document.activeElement !== input) {                    // never overwrite what the user is typing
    // Only a real record for this date fills the field; the latest weight is a placeholder hint.
    const entry = list.find(w => w.date === date);
    input.value = entry ? entry.weight : '';
    input.placeholder = list.length ? String(list.at(-1).weight) : '';
  }
  if (list.length) {
    const latest = list.at(-1), detail = weightChangeDetail(list, 7, 14);
    const ewma = ewmaWeightTrend(list, 7), trendVal = ewma.at(-1)?.trend ?? latest.weight;
    const rate = weightTrendRate(list, 14);
    const changeLabel = detail && !detail.nearWeek ? t('statChangeAlt') : t('statChangeW');
    const changeVal = detail === null ? '--' : kgHtml((detail.delta > 0 ? '+' : '') + detail.delta.toFixed(1));
    const changeSub = detail === null
      ? t('statChangeNone')
      : t('statChangeVsDays', { n: detail.days, d: fmtShortDate(detail.baseDate) });
    const rateVal = rate
      ? `${rate.kgPerWeek > 0 ? '+' : ''}${rate.kgPerWeek.toFixed(1)} <span class="text-xs font-normal text-slate-500">${esc(t('unitKgWk'))}</span>`
      : '--';
    const rateSub = rate
      ? `${rate.pctPerWeek > 0 ? '+' : ''}${rate.pctPerWeek.toFixed(1)}% ${t('unitBwWk')}`
      : t('statRateNeedSpan');
    $('#weightStats').innerHTML =
      statTile(t('statLatestW'), kgHtml(latest.weight.toFixed(1)), fmtShortDate(latest.date)) +
      statTile(t('statTrendW'), kgHtml(trendVal.toFixed(1)), t('statTrendSub'), 'text-emerald-700 dark:text-emerald-400') +
      statTile(changeLabel, changeVal, changeSub, 'text-slate-900 dark:text-white') +
      statTile(t('statWeeklyRate'), rateVal, rateSub, 'text-slate-900 dark:text-white');
  } else {
    $('#weightStats').innerHTML =
      statTile(t('statLatestW'), '--', t('noData')) +
      statTile(t('statTrendW'), '--', t('statTrendSub')) +
      statTile(t('statChangeW'), '--') +
      statTile(t('statWeeklyRate'), '--', t('statRateNeedSpan'));
  }
  renderWeightAdaptive(list, meals || db.meals());
  const activeRange = normalizeWeightRange(state.weightRange);
  $$('[data-action="weight-range"]').forEach(b => b.setAttribute('aria-pressed', String(normalizeWeightRange(b.dataset.range) === activeRange)));
  renderWaist(date);
  renderWeightChart(list);
}
function renderWeightAdaptive(list = db.weights(), meals = db.meals()) {
  const adaptiveBox = $('#weightAdaptiveBox');
  if (!adaptiveBox) return;
  const hasReal = list.some(w => !w.demo) || meals.some(m => !m.demo);
  renderAdaptiveBox(adaptiveBox, estimateAdaptiveTdee(meals, list, db.calcProfile(), todayStr()),
    { showCard: state.tab !== 'history', showProgress: true, hasRealData: hasReal });
}

/** Renders the collapsed optional waist summary and selected-date input (independent from weight). */
function renderWaist(date = selectedDate()) {
  const sumEl = $('#waistSummary');
  if (!sumEl) return;
  const list = db.waists(), entry = list.find(w => w.date === date);
  const label = $('#waistDateLabel');
  if (label) label.textContent = date === todayStr() ? t('waistToday') : t('waistDate', { d: fmtShortDate(date) });
  $('#waistDeleteBtn')?.classList.toggle('hidden', !entry);
  const input = $('#dailyWaistInput');
  if (input && document.activeElement !== input) {
    setFieldError(input, $('#waistError'), '');
    input.value = entry ? entry.cm : '';
    input.placeholder = list.length ? String(list.at(-1).cm) : '';
  }
  const detail = waistChangeDetail(list, 7, 35);
  if (!detail) { sumEl.textContent = t('waistAddPrompt'); return; }
  const cmStr = detail.latest.cm.toFixed(1), dateStr = fmtShortDate(detail.latest.date);
  if (detail.delta === null) {
    sumEl.textContent = t('waistSummarySingle', { cm: cmStr, d: dateStr });
    return;
  }
  const sign = detail.delta < 0 ? '−' : detail.delta > 0 ? '+' : '';
  const deltaStr = `${sign}${Math.abs(detail.delta).toFixed(1)} cm`;
  sumEl.textContent = t('waistSummaryTrend', {
    cm: cmStr, n: detail.days, d: fmtShortDate(detail.baseDate), delta: deltaStr
  });
}

/* ── Goal calculator views (#goalModal) ─────────────────────────────── */
/** Explains the numbers: BMR method, then protein → fat → carbs, each as grams ↔ kcal. */
function renderCalcExplain(cs, r) {
  const methodEl = $('#calc-bmr-method');
  if (methodEl) methodEl.textContent = t('calcBmrMifflin');
  const v = {
    w: r.proteinRefWeight, pk: cs.protein_g_kg, fp: cs.fat_pct, cal: fmtNum(r.target),
    p: r.p.g, pkcal: fmtNum(r.p.kcal), f: r.f.g, fkcal: fmtNum(r.f.kcal), c: r.c.g, ckcal: fmtNum(r.c.kcal)
  };
  const line = (cls, key) => `<div class="flex gap-1.5"><span class="${cls} font-bold shrink-0" aria-hidden="true">●</span><span class="mono">${esc(t(key, v))}</span></div>`;
  if (cs.goalMode === 'custom') {
    $('#calcExplain').innerHTML = `<div class="font-bold">${esc(t('calcExplainHead'))}</div>`
      + `<div class="text-slate-500 dark:text-slate-400">${esc(t('calcExplainCustom', v))}</div>`
      + line('text-rose-600 dark:text-rose-300', 'calcExplainCustomP')
      + line('text-amber-700 dark:text-amber-400', 'calcExplainCustomC')
      + line('text-sky-600 dark:text-sky-300', 'calcExplainCustomF');
    return;
  }
  const basisNote = r.proteinBasis === 'lbm' && r.proteinRefWeight < cs.weight
    ? `<div class="text-slate-500 dark:text-slate-400">${esc(t('calcExplainBasisLbm', { bf: cs.bodyFatPct, lbm: r.lbm, ref: r.proteinRefWeight }))}</div>`
    : '';
  $('#calcExplain').innerHTML = `<div class="font-bold">${esc(t('calcExplainHead'))}</div>`
    + basisNote + line('text-rose-600 dark:text-rose-300', 'calcExplainP') + line('text-sky-600 dark:text-sky-300', 'calcExplainF')
    + line('text-amber-700 dark:text-amber-400', r.overflow ? 'calcExplainCZero' : 'calcExplainC');
}

function renderCalcModes(cs, r) {
  const isCustom = cs.goalMode === 'custom', uiMode = isCustom ? 'custom' : 'recommended';
  $$('[data-action="calc-mode"]').forEach(b => {
    b.setAttribute('aria-pressed', String(b.dataset.mode === uiMode));
  });
  $('#calcBodyCard')?.classList.toggle('hidden', isCustom);
  $('#calcBfField')?.classList.toggle('hidden', isCustom);
  $('#calcStrategy')?.classList.toggle('hidden', isCustom);
  $('#calcCustomBox')?.classList.toggle('hidden', !isCustom);
  $('#syncWeightRow')?.classList.toggle('hidden', isCustom);
  const titleEl = $('#calcStrategyTitle');
  if (titleEl) {
    titleEl.dataset.i18n = isCustom ? 'calcCustomTitle' : 'calcStrategyTitle';
    titleEl.textContent = t(titleEl.dataset.i18n);
  }
  const badgeEl = $('#calcGoalBadge');
  if (badgeEl) {
    badgeEl.classList.toggle('hidden', isCustom);
    if (!isCustom) badgeEl.textContent = t('calcGoalBadge_' + deriveGoalMode(cs));
  }
  if (isCustom) {
    const cg = cs.customGoals || goalsFromMacros(r);
    for (const k of ['cal', 'p', 'c', 'f']) {
      const inp = $('#calc-custom-' + k);
      if (inp && document.activeElement !== inp) {
        inp.value = cg[k];
        inp.classList.remove('invalid'); inp.removeAttribute('aria-invalid');
      }
    }
  }
}

function renderCalcOptionalFields(cs, r) {
  const isCustom = cs.goalMode === 'custom';
  const bfEl = $('#calc-bodyFatPct'), twEl = $('#calc-targetWeight');
  if (bfEl && document.activeElement !== bfEl) {
    bfEl.value = cs.bodyFatPct ?? '';
    bfEl.classList.remove('invalid'); bfEl.removeAttribute('aria-invalid');
  }
  if (twEl && document.activeElement !== twEl) {
    twEl.value = cs.targetWeight ?? '';
    twEl.classList.remove('invalid'); twEl.removeAttribute('aria-invalid');
  }
  const bfHint = $('#calc-bf-hint');
  if (bfHint) {
    bfHint.textContent = r.proteinBasis === 'lbm'
      ? t('calcBfHintLbm', { lbm: r.lbm, ref: r.proteinRefWeight })
      : t('calcBfHintOpt');
  }
  const twHint = $('#calc-tw-hint');
  if (twHint) {
    if (Number.isFinite(cs.targetWeight)) {
      const diff = round1(cs.targetWeight - cs.weight);
      twHint.textContent = Math.abs(diff) < 0.1
        ? t('calcTwHintReached')
        : t('calcTwHintDiff', { d: `${diff > 0 ? '+' : ''}${diff.toFixed(1)}` });
    } else twHint.textContent = t('calcTwHintOpt');
  }
  const livePro = $('#calc-live-protein');
  if (livePro) {
    livePro.textContent = r.proteinBasis === 'lbm' && r.proteinRefWeight < cs.weight
      ? t('calcProteinLiveLbm', { bf: cs.bodyFatPct, ref: r.proteinRefWeight, pk: cs.protein_g_kg, g: r.p.g })
      : t('calcProteinLiveBw', { w: r.proteinRefWeight, pk: cs.protein_g_kg, g: r.p.g });
  }
  const advBadge = $('#calcAdvBadge');
  if (advBadge) {
    const hasVal = v => v !== null && v !== undefined;
    const active = (cs.weekendFlex ? 1 : 0) + (hasVal(cs.targetWeight) ? 1 : 0) + (!isCustom && hasVal(cs.bodyFatPct) ? 1 : 0);
    advBadge.classList.toggle('hidden', active === 0);
    if (active > 0) advBadge.textContent = t('calcAdvActive', { n: active });
  }
}

function renderCalcPace(cs, r) {
  const el = $('#calcPaceLine'); if (!el) return;
  const p = computeGoalPace(cs, r);
  const fmtSigned = (v, d = 2) => `${v > 0 ? '+' : ''}${v.toFixed(d)}`;
  const kg = fmtSigned(p.weeklyKg, 2), pct = fmtSigned(p.weeklyPct, 1);
  let text = '';
  if (p.reached) text = t('calcPaceReached', { tw: p.targetWeight });
  else if (p.weeks !== null) text = t('calcPaceTarget', { kg, pct, w: p.weeks, tw: p.targetWeight });
  else if (Math.abs(p.weeklyKg) < 0.02) {
    text = p.directionMismatch ? t('calcPaceMaintainMismatch', { tw: p.targetWeight }) : t('calcPaceMaintain');
  } else if (p.directionMismatch) {
    text = t('calcPaceMismatch', { kg, pct, tw: p.targetWeight });
  } else text = t('calcPaceOnly', { kg, pct });
  el.textContent = text;
  const warn = p.directionMismatch;
  el.classList.toggle('text-amber-700', warn);
  el.classList.toggle('dark:text-amber-400', warn);
  el.classList.toggle('text-emerald-700', !warn);
  el.classList.toggle('dark:text-emerald-400', !warn);
}

function renderCalcWarnings(cs, r) {
  $('#calcWarn')?.classList.toggle('hidden', !r.overflow);
  const floor = lowTargetFloor(cs, r), tooLow = r.target < floor, bmrWarn = $('#calcBmrWarn');
  bmrWarn.textContent = tooLow ? t('belowBmrWarn', { bmr: fmtNum(r.bmr), floor: fmtNum(KCAL_FLOOR[cs.gender] ?? KCAL_FLOOR.female) }) : '';
  bmrWarn.classList.toggle('hidden', !tooLow);
  // The warning sits mid-form; the sticky total turns amber too so it is seen without scrolling
  $('#calc-target').classList.toggle('text-amber-700', tooLow);
  $('#calc-target').classList.toggle('dark:text-amber-400', tooLow);
  $('#calc-bmr-flag').classList.toggle('hidden', !tooLow);
  // Low-carb note only when carbs are above 0 (0 g already has its own, stronger warning)
  $('#calcLowCarbWarn').classList.toggle('hidden', !(r.c.g > 0 && r.c.g < CARB_MIN_G));
  const fatWarn = $('#calcLowFatWarn');
  if (fatWarn) {
    fatWarn.textContent = r.lowFat ? t('calcLowFatWarn', { g: r.fatFloorG }) : '';
    fatWarn.classList.toggle('hidden', !r.lowFat);
  }
  const uwWarn = $('#calcUnderweightWarn');
  if (uwWarn) {
    uwWarn.textContent = r.underweightCut ? t('calcUnderweightWarn', { bmi: r.bmi.toFixed(1) }) : '';
    uwWarn.classList.toggle('hidden', !r.underweightCut);
  }
  const applyBtn = $('#saveGoalsBtn');
  if (applyBtn) {
    const blocked = r.overflow || r.target <= 0;
    applyBtn.setAttribute('aria-disabled', String(blocked));
    applyBtn.classList.toggle('opacity-60', blocked);
  }
}

function renderCalcAdaptive(cs, r) {
  const isAdaptive = r.tdeeSource === 'adaptive';
  const row = $('#calcAdaptiveRow');
  if (row) row.classList.toggle('hidden', !isAdaptive);
  const txt = $('#calcAdaptiveText');
  if (txt) txt.textContent = isAdaptive ? t('calcAdaptiveInfo', { tdee: fmtNum(r.tdee), formula: fmtNum(r.formulaTdee) }) : '';
  const srcEl = $('#calc-tdee-source');
  if (srcEl) {
    srcEl.textContent = isAdaptive ? t('calcTdeeAdaptiveShort', { f: fmtNum(r.formulaTdee) }) : t('calcTdeeFormulaShort');
  }
}

function renderCalcWeekendFlex(cs, r) {
  const cb = $('#calcWeekendFlex'), wrap = $('#calcWeekendBoostWrap'), prev = $('#calcWeekendPreview');
  const on = !!cs.weekendFlex;
  if (cb) cb.checked = on;
  if (wrap) wrap.classList.toggle('hidden', !on);
  const boost = clamp(Math.round(num(cs.weekendBoostPct, WEEKEND_BOOST_BOUNDS.def)),
    WEEKEND_BOOST_BOUNDS.min, WEEKEND_BOOST_BOUNDS.max);
  $$('[data-action="calc-weekend-boost"]').forEach(b => b.setAttribute('aria-pressed', String(Number(b.dataset.boost) === boost)));
  if (prev) {
    const base = goalsFromMacros(r);
    const wk = goalsForWeekday(base, '2026-12-07', { ...cs, weekendFlex: true, weekendBoostPct: boost });
    const we = goalsForWeekday(base, '2026-12-11', { ...cs, weekendFlex: true, weekendBoostPct: boost });
    prev.textContent = t('calcWeekendPreview', { wk: fmtNum(wk.cal), we: fmtNum(we.cal) });
  }
}

function renderCalc() {
  const cs = state.calcDraft, r = computeMacros(cs);
  ALL_CALC_SLIDERS.forEach(s => {
    const range = $('#calc-range-' + s.key), numEl = $('#calc-num-' + s.key);
    if (range && range.value !== String(cs[s.key])) range.value = cs[s.key];
    if (numEl && document.activeElement !== numEl) { numEl.value = cs[s.key]; numEl.classList.remove('invalid'); numEl.removeAttribute('aria-invalid'); }
    if (range) range.style.setProperty('--progress', ((cs[s.key] - s.min) / (s.max - s.min)) * 100 + '%');
  });
  const actEl = $('#calc-activity'); if (actEl) actEl.value = String(cs.activity);
  $$('[data-action="calc-gender"]').forEach(b => {
    b.setAttribute('aria-pressed', String(b.dataset.gender === cs.gender));
  });
  $('#calc-bmr').textContent = fmtNum(r.bmr); $('#calc-tdee').textContent = fmtNum(r.tdee);
  $('#calc-target').textContent = fmtNum(r.target);
  ['p', 'c', 'f'].forEach(k => { $(`#calc-${k}-g`).textContent = r[k].g + ' g'; });
  const liveDef = $('#calc-live-deficit'); if (liveDef) liveDef.textContent = deficitText(cs.deficit);
  renderCalcModes(cs, r);
  renderCalcOptionalFields(cs, r);
  renderCalcAdaptive(cs, r);
  renderCalcWeekendFlex(cs, r);
  renderCalcPace(cs, r);
  renderCalcWarnings(cs, r);
  renderCalcExplain(cs, r);
}

/* ── Weight, waist & goal calculator controllers ────────────────────── */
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
  toast(t('weightLogged', { d: selectedDate() === todayStr() ? t('today') : fmtShortDate(selectedDate()), w: kg })); renderAll();
}
/** Removes the weight recorded on the selected date, with Undo. */
function deleteWeightForDate(date = selectedDate()) {
  const list = db.weights(), entry = list.find(w => w.date === date); if (!entry) return;
  if (!db.saveWeights(list.filter(w => w.date !== date))) return;
  renderAll();
  toast(t('weightDeleted', { d: fmtShortDate(date) }), 'success', { label: t('undo'), run: () => {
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
  toast(t('waistLogged', { d: selectedDate() === todayStr() ? t('today') : fmtShortDate(selectedDate()), cm }));
  renderWeight();
}
function deleteWaistForDate(date = selectedDate()) {
  const list = db.waists(), entry = list.find(w => w.date === date); if (!entry) return;
  db.deleteWaist(date);
  renderWeight();
  toast(t('waistDeleted', { d: fmtShortDate(date) }), 'success', { label: t('undo'), run: () => {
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

/* ── Wiring ─────────────────────────────────────────────────────────── */
MODAL_OPENERS.goalModal = openGoalModal;
Object.assign(ACTIONS, {
  'weight-range': el => { state.weightRange = normalizeWeightRange(el.dataset.range); renderWeight(); },
  'delete-weight': () => deleteWeightForDate(),
  'delete-waist': () => deleteWaistForDate(),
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
  'adaptive-dismiss': dismissAdaptiveTdee
});
Object.assign(INPUT_HANDLERS, {
  dailyWeightInput: el => setFieldError(el, $('#weightError'), ''),
  dailyWaistInput: el => setFieldError(el, $('#waistError'), '')
});
CHANGE_HANDLERS.calcWeekendFlex = el => setCalcWeekendFlex(el.checked);
Object.assign(SUBMIT_HANDLERS, { weightForm: logWeightFromForm, waistForm: logWaistFromForm });
modal.onClose.goalModal = () => { state.calcInit = null; };
