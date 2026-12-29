'use strict';
/* =====================================================================
 * NutriLens AI — unified meal & analysis editor (#analysisResultBox, #mealModal)
 * =====================================================================
 * Owns shared food-item row templates, FOOD_TABLE combobox search,
 * portion scaling, AI conversational refinement, save/merge, and
 * saved-meal / favorite editing. Self-registers all editor wiring.
 */

/* ── Shared food-item row templates (analysis & saved-meal editors) ─── */
const NUM_GRID = 'grid grid-cols-6 sm:grid-cols-5 gap-1.5';
const numSpan = field => (field === 'weight' || field === 'cal' ? 'col-span-3 sm:col-span-1' : 'col-span-2 sm:col-span-1');
const itemScaleChips = (scope, i) => `
  <div class="flex items-center gap-1.5 shrink-0">
    <button type="button" data-action="scale-item" data-scope="${scope}" data-idx="${i}" data-mult="0.5"
      aria-label="${esc(t('scaleItemHalf'))}"
      class="px-2 min-h-[44px] sm:min-h-[36px] min-w-[44px] sm:min-w-[36px] inline-flex items-center justify-center rounded-md border
             border-slate-200 dark:border-night-border bg-slate-50 dark:bg-night-panel
             hover:bg-emerald-50 dark:hover:bg-night-hover text-xs mono text-slate-600 dark:text-slate-300
             transition-colors focus-ring">½</button>
    <button type="button" data-action="scale-item" data-scope="${scope}" data-idx="${i}" data-mult="1.5"
      aria-label="${esc(t('scaleItemMore'))}"
      class="px-2 min-h-[44px] sm:min-h-[36px] min-w-[44px] sm:min-w-[36px] inline-flex items-center justify-center rounded-md border
             border-slate-200 dark:border-night-border bg-slate-50 dark:bg-night-panel
             hover:bg-emerald-50 dark:hover:bg-night-hover text-xs mono text-slate-600 dark:text-slate-300
             transition-colors focus-ring">1.5×</button>
  </div>`;

function foodItemNumField(attr, field, value, labelKey, scrollCls) {
  return `<label class="${numSpan(field)} flex flex-col gap-0.5 text-xs text-slate-500"><span>${t(labelKey)}</span>
  <input type="text" inputmode="decimal" autocomplete="off" data-numeric ${attr}="${field}" value="${esc(value)}"
    class="field py-1.5 px-2 mono text-base sm:text-sm text-slate-900 dark:text-slate-100 w-full ${scrollCls}" /></label>`;
}

function foodItemBodyHtml(scope, it, i, vals) {
  const isAnalysis = scope === 'analysis';
  const attr = isAnalysis ? 'data-item' : 'data-edit';
  const removeAction = isAnalysis ? 'remove-item' : 'edit-remove-item';
  const scrollCls = isAnalysis ? 'scroll-mb-44 sm:scroll-mb-28' : 'scroll-mb-28';
  const sub = isAnalysis && it.src
    ? `<p class="text-xs text-slate-500 dark:text-slate-400 min-w-0 flex-1">${esc(itemSourceText(it.src))}</p>`
    : `<span class="text-xs text-slate-500 dark:text-night-muted">${esc(t('scaleItemLabel'))}</span>`;
  return `
    <div class="flex items-center gap-2">
      <input type="text" autocomplete="off" ${attr}="name" maxlength="80" aria-label="${esc(t('foodNameLabel'))}" value="${esc(it.name)}"
        class="field flex-1 min-w-0 py-1.5 font-normal text-base sm:text-sm ${scrollCls}" />
      <button type="button" data-action="${removeAction}" data-idx="${i}"
        class="w-11 h-11 sm:w-10 sm:h-10 shrink-0 inline-flex items-center justify-center rounded-lg
               text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-slate-100
               dark:hover:bg-night-hover focus-ring" aria-label="${t('delete')}">${icon('trash')}</button>
    </div>
    <div class="flex flex-wrap items-center justify-between gap-2 min-w-0">
      ${sub}${itemScaleChips(scope, i)}
    </div>
    <div class="${NUM_GRID}">
      ${foodItemNumField(attr, 'weight', vals.w, 'unitGram', scrollCls)}
      ${foodItemNumField(attr, 'cal', vals.cal, 'unitKcal', scrollCls)}
      ${foodItemNumField(attr, 'p', vals.p, 'shortP', scrollCls)}
      ${foodItemNumField(attr, 'c', vals.c, 'shortC', scrollCls)}
      ${foodItemNumField(attr, 'f', vals.f, 'shortF', scrollCls)}
    </div>`;
}

function foodItemRowTemplate(scope, it, i, { compact = false, open = false, firstInCourse = false } = {}) {
  const isAnalysis = scope === 'analysis';
  const vals = isAnalysis
    ? (() => { const n = itemNutrients(it, state.portion); return { w: Math.round(effectiveWeight(it, state.portion)), ...n }; })()
    : { w: Math.round(it.weight), cal: Math.round(it.cal), p: round1(it.p), c: round1(it.c), f: round1(it.f) };
  if (!compact) {
    const cls = isAnalysis
      ? `py-3 first:pt-0 last:pb-0 space-y-2${firstInCourse ? ' border-t-0' : ''}`
      : 'bg-white dark:bg-night-panel rounded-xl border border-slate-200 dark:border-night-border p-3 space-y-2';
    return `<div data-idx="${i}" class="${cls}">${foodItemBodyHtml(scope, it, i, vals)}</div>`;
  }
  const uncertain = isAnalysis && Boolean(it.src?.uncertain || it.src?.weightDisagreed);
  const dot = uncertain
    ? `<span class="w-2 h-2 rounded-full bg-amber-500 shrink-0" title="${esc(t('resUncertainTip'))}" aria-hidden="true"></span>`
      + `<span class="sr-only">${esc(t('resUncertainTip'))}</span>`
    : '';
  const halfQuick = open ? '' : `
      <button type="button" data-action="scale-item" data-scope="${scope}" data-idx="${i}" data-mult="0.5"
        aria-label="${esc(`${it.name} — ${t('scaleItemHalf')}`)}"
        class="px-2 min-h-[44px] min-w-[44px] sm:min-h-[36px] sm:min-w-[36px] shrink-0 inline-flex items-center justify-center rounded-md border
               border-slate-200 dark:border-night-border bg-slate-50 ${isAnalysis ? 'dark:bg-night-panel' : 'dark:bg-night-card'}
               hover:bg-emerald-50 dark:hover:bg-night-hover text-xs mono text-slate-600 dark:text-slate-300
               transition-colors focus-ring">${t('resHalfQuick')}</button>`;
  const wrapCls = isAnalysis
    ? `py-1.5 first:pt-0 last:pb-0${firstInCourse ? ' border-t-0' : ''}`
    : 'bg-white dark:bg-night-panel rounded-xl border border-slate-200 dark:border-night-border px-2.5 py-1.5';
  const toggleAction = isAnalysis ? 'toggle-analysis-row' : 'toggle-edit-row';
  const hoverCls = isAnalysis ? 'hover:bg-slate-50 dark:hover:bg-night-panel/70' : 'hover:bg-slate-50 dark:hover:bg-night-hover/60';
  return `<div data-idx="${i}" class="${wrapCls}">
    <div class="flex items-center gap-1.5 min-w-0">
      <button type="button" data-action="${toggleAction}" data-idx="${i}" aria-expanded="${open}"
        class="flex-1 min-w-0 min-h-[44px] ${isAnalysis ? 'px-1.5' : 'px-1'} flex items-center gap-2 text-left rounded-lg
               ${hoverCls} transition-colors focus-ring">
        ${dot}
        <span data-compact-name class="font-bold text-sm text-slate-800 dark:text-slate-100 truncate min-w-0 flex-1">${esc(it.name)}</span>
        <span data-compact-w class="mono text-xs text-slate-500 dark:text-night-muted shrink-0">${fmtNum(vals.w)} g</span>
        <span data-compact-cal class="mono text-xs font-bold text-emerald-700 dark:text-emerald-400 shrink-0">${fmtNum(vals.cal)} kcal</span>
        ${icon('chevron-down', open ? 'text-xs text-slate-400 shrink-0 rotate-180 transition-transform' : 'text-xs text-slate-400 shrink-0 transition-transform')}
      </button>${halfQuick}
    </div>
    ${open ? `<div class="pt-2.5 mt-1 border-t border-dashed border-slate-200 dark:border-night-border space-y-2">${foodItemBodyHtml(scope, it, i, vals)}</div>` : ''}
  </div>`;
}
const analysisItemTemplate = (it, i, compact = false, open = false, firstInCourse = false) =>
  foodItemRowTemplate('analysis', it, i, { compact, open, firstInCourse });
const editRowTemplate = (it, i, compact = false, open = false) =>
  foodItemRowTemplate('edit', it, i, { compact, open });

/* ── FOOD_TABLE search combobox ─────────────────────────────────────── */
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
/** Renders the clickable FOOD_TABLE match dropdown for #analysisResultBox ('analysis') or #mealModal ('edit'). */
function renderFoodSearchResults(scope, query) {
  const isEdit = scope === 'edit', scopeKey = isEdit ? 'edit' : 'analysis';
  const inp = $(isEdit ? '#editFoodSearch' : '#resFoodSearch');
  const box = $(isEdit ? '#editFoodResults' : '#resFoodResults');
  const empty = $(isEdit ? '#editFoodEmpty' : '#resFoodEmpty');
  if (!box) return;
  const q = String(query || '').trim();
  if (!q) {
    box.innerHTML = ''; box.classList.add('hidden');
    if (empty) { empty.textContent = ''; empty.classList.add('hidden'); }
    inp?.setAttribute?.('aria-expanded', 'false');
    inp?.removeAttribute?.('aria-activedescendant');
    return;
  }
  const hits = searchFoods(q, 8);
  if (!hits.length) {
    box.innerHTML = ''; box.classList.add('hidden');
    if (empty) { empty.textContent = t('foodSearchEmpty'); empty.classList.remove('hidden'); }
    inp?.setAttribute?.('aria-expanded', 'false');
    inp?.removeAttribute?.('aria-activedescendant');
    return;
  }
  if (empty) { empty.textContent = ''; empty.classList.add('hidden'); }
  box.classList.remove('hidden');
  inp?.setAttribute?.('aria-expanded', 'true');
  inp?.removeAttribute?.('aria-activedescendant');
  const sep = fmtSep();
  box.innerHTML = hits.map((r, idx) => `
    <button type="button" role="option" id="food-opt-${scopeKey}-${idx}" tabindex="-1" aria-selected="false"
      data-action="pick-food-row" data-scope="${scopeKey}" data-key="${esc(r.key)}"
      class="w-full text-left px-3 py-2 min-h-[44px] sm:min-h-[40px] flex items-center justify-between gap-2 text-xs
             hover:bg-emerald-50/70 dark:hover:bg-night-hover transition-colors focus-ring">
      <span class="min-w-0">
        <span class="font-bold text-sm text-slate-800 dark:text-slate-100 block truncate">${esc(r.key)}</span>
        <span class="mono text-slate-500 dark:text-slate-400">100 g${sep}P ${r.p}${sep}C ${r.c}${sep}F ${r.f}</span>
      </span>
      <span class="mono font-bold text-emerald-700 dark:text-emerald-400 shrink-0 whitespace-nowrap">${fmtNum(Math.round(r.cal))} kcal</span>
    </button>`).join('');
  if (isEdit && typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(() => box.scrollIntoView?.({ block: 'nearest' }));
  }
}

/* ── Analysis result views (#analysisResultBox) ─────────────────────── */
function renderRefineState() {
  const busy = !!state.analysis?.refining;
  const inp = $('#refineInput'), btn = $('#refineBtn'), txt = $('#refineBtnText'), ic = $('#refineIcon');
  if (inp) inp.disabled = busy;
  if (btn) btn.disabled = busy;
  if (txt) txt.textContent = t(busy ? 'refineBusy' : 'refineBtn');
  if (ic) {
    ic.querySelector?.('use')?.setAttribute?.('href', busy ? '#i-loader' : '#i-refresh');
    ic.classList?.toggle('animate-spin', busy);
  }
}
function itemSourceText(src) {
  const name = src.key || '', srcName = src.srcName || '', sep = fmtSep();
  if (src.kind === 'convention') return [t('srcConvention', { name, src: srcName }), t('srcConventionRemove')].join(sep);
  const origin = { label: 'srcLabel', published: 'srcPublished', table: 'srcTable' }[src.kind] || 'srcModel';
  const head = src.kind === 'table' && !srcName
    ? `${lang === 'zh' ? '查表：' : 'Table: '}${name}`
    : t(origin, { name, src: srcName });
  const parts = [head];
  if (src.packageKcal) parts.push(t('srcPackage', { k: src.packageKcal }));
  if (src.cut) parts.push(t('srcCut', { cut: src.cut }));
  if (src.wholeDish || src.oilIncluded) parts.push(t('srcOilIn'));
  else if (src.oilG > 0) {
    const methodKey = src.method ? 'method_' + src.method : '';
    const method = methodKey && (I18N[lang]?.[methodKey] || I18N.zh?.[methodKey]) ? t(methodKey) : '';
    if (src.methodSplit || !method) parts.push(t('srcOilSplit', { g: src.oilG }));
    else if ((src.fromSuggest || src.noPhoto) && !src.methodFromNote) parts.push(t('srcOilPlain', { method, g: src.oilG }));
    else parts.push(t('srcOil', { method, how: src.methodFromNote ? t('srcByNote') : t('srcByPhoto'), g: src.oilG }));
  }
  if (src.drizzleG > 0) parts.push(t('srcDrizzle', { g: src.drizzleG }));
  if (src.sauceOilG > 0) parts.push(t('srcSauceOil', { g: src.sauceOilG }));
  if (src.soupOilG > 0) parts.push(t('srcSoupOil', { g: src.soupOilG }));
  if (src.conventionRangeOnly) parts.push(t('srcConventionRange', { name: t(src.conventionRangeOnly) }));
  if (src.weightDisagreed) parts.push(t('srcWeightDisagreed'));
  if (src.labelKcalMismatch) parts.push(t('srcLabelKcalMismatch', src.labelKcalMismatch));
  if (src.uncertain && !src.weightDisagreed && !src.labelKcalMismatch) parts.push(t('srcUncertain'));
  if (src.portionText) parts.push(src.portionText);
  if (src.estimates?.length > 1) parts.push(t('srcWeights', { list: src.estimates.join(' / ') }));
  return parts.join(sep);
}
const analysisBadgeText = a => (a.fromSuggest ? t('badgeSuggest') : a.isDemo ? t('badgeDemo') : t('badgeAi'));
const analysisModelText = a => {
  if (!a || a.isDemo || !a.modelUsed) return '';
  return a.meta?.thinkingLevel ? `${a.modelUsed} · ${a.meta.thinkingLevel}` : a.modelUsed;
};
function analysisMetaText(a) {
  if (a.isDemo || !a.meta) return '';
  const modelLabel = a.modelUsed && a.meta.thinkingLevel ? `${a.modelUsed} (${a.meta.thinkingLevel})` : a.modelUsed;
  const ms = num(a.meta.ms, num(a.totalMs, 0));
  const parts = [a.angleCount ? t('badge', { n: a.angleCount }) : t('badgeText'), a.refCount ? t('badgeRefs', { n: a.refCount }) : '', modelLabel,
    a.meta.claude ? t('badgeSeconds', { s: Math.round((num(a.totalMs, 0) || ms) / 1000) })
      : t('badgeMeta', { s: (ms / 1000).toFixed(1), th: num(a.meta.thoughts, 0), in: num(a.meta.prompt, 0) })];
  if (a.meta.attempts > 1) parts.push(t('badgeRetries', { n: a.meta.attempts - 1 }));
  if (a.meta.searches?.length) parts.push(t('badgeSearchQueries', { q: a.meta.searches.join(lang === 'zh' ? '、' : ', ') }));
  else if (a.meta.searchOffered) parts.push(t('badgeSearchOffered'));
  return parts.filter(Boolean).join(fmtSep());
}
function renderAnalysis() {
  const a = state.analysis;
  $('#analysisResultBox').classList.toggle('hidden', !a);
  if (!a) return;
  $('#resMealName').value = a.name;
  $('#resBadge').textContent = analysisBadgeText(a);
  const modelEl = $('#resModelBadge');
  if (modelEl) {
    const modelTxt = analysisModelText(a);
    modelEl.textContent = modelTxt;
    modelEl.classList.toggle('hidden', !modelTxt);
  }
  const searchEl = $('#resSearchBadge');
  if (searchEl) {
    const searchCount = !a.isDemo && Array.isArray(a.meta?.searches) ? a.meta.searches.length : 0;
    searchEl.innerHTML = searchCount ? `${icon('globe', 'mr-1')}${esc(t('badgeSearched', { n: searchCount }))}` : '';
    searchEl.classList.toggle('hidden', !searchCount);
  }
  $('#resReasoning').textContent = a.reasoning;
  $('#resMeta').textContent = analysisMetaText(a);
  const diagRow = $('#resDiagRow');
  if (diagRow) diagRow.classList.toggle('hidden', !!a.isDemo || !a.meta || !db.perfLog().length);
  const compact = a.items.length >= COMPACT_ITEM_MIN;
  const showCourses = hasMultipleCourses(a.items);
  $('#resTableBody').innerHTML = a.items.map((it, i) => {
    const startsCourse = showCourses && Boolean(it.groupLabel) && (i === 0 || a.items[i - 1].groupLabel !== it.groupLabel);
    const head = startsCourse
      ? `<div data-course-start="${i}" class="mt-2.5 first:mt-0 mb-1 px-2.5 py-1 rounded-lg border-t-0
                 bg-emerald-50/60 dark:bg-emerald-950/30 text-xs font-bold text-emerald-800 dark:text-emerald-300">${
          esc(t('resCourseSub', { label: it.groupLabel, cal: fmtNum(courseRunKcal(a.items, i, x => itemNutrients(x, state.portion).cal)) }))
        }</div>`
      : '';
    return head + analysisItemTemplate(it, i, compact, state.analysisExpandedIdx === i, startsCourse);
  }).join('');
  const mergeBtn = $('#mergeMealBtn'), mergeTxt = $('#mergeMealBtnText');
  if (mergeBtn) {
    const candidate = !a.isDemo && typeof findMergeableMeal === 'function'
      ? findMergeableMeal(db.meals(), a.date || selectedDate(), a.time || (typeof mealTime !== 'undefined' ? mealTime.current() : nowTime()))
      : null;
    mergeBtn.classList.toggle('hidden', !candidate);
    if (candidate) {
      const mergeLabel = t('resMergeMealBtn', { time: candidate.time, name: candidate.name });
      mergeBtn.dataset.targetId = candidate.id;
      mergeBtn.title = mergeLabel;
      if (mergeTxt) mergeTxt.textContent = mergeLabel;
    } else {
      delete mergeBtn.dataset.targetId;
      mergeBtn.removeAttribute?.('title');
    }
  }
  $('#firstResultHint').classList.toggle('hidden', store.has(STORAGE_KEYS.hintResult));
  renderRefineState();
  renderAnalysisTotals();
}
function renderAnalysisTotals() {
  const a = state.analysis; if (!a) return;
  const sep = fmtSep();
  const rows = a.items.map(it => itemNutrients(it, state.portion));
  rows.forEach((n, i) => {
    const tr = $(`#resTableBody > [data-idx="${i}"]`); if (!tr) return;
    for (const f of ['cal', 'p', 'c', 'f']) {
      const input = $(`[data-item="${f}"]`, tr);
      if (input && input !== document.activeElement) input.value = n[f];
    }
    const cw = $('[data-compact-w]', tr), cc = $('[data-compact-cal]', tr);
    if (cw) cw.textContent = `${fmtNum(Math.round(effectiveWeight(a.items[i], state.portion)))} g`;
    if (cc) cc.textContent = `${fmtNum(n.cal)} kcal`;
  });
  $$('#resTableBody > [data-course-start]').forEach(hd => {
    const start = Number(hd.dataset.courseStart), lbl = a.items[start]?.groupLabel;
    if (!lbl) return;
    hd.textContent = t('resCourseSub', { label: lbl, cal: fmtNum(courseRunKcal(a.items, start, x => itemNutrients(x, state.portion).cal)) });
  });
  const total = roundedTotals(rows);
  const topStrip = $('#resTopTotalStrip');
  if (topStrip) {
    const showTop = a.items.length >= COMPACT_ITEM_MIN;
    topStrip.classList.toggle('hidden', !showTop);
    if (showTop) {
      const topCal = $('#resTopTotalCal'), topMacros = $('#resTopTotalMacros');
      if (topCal) topCal.textContent = t('resTopTotal', { cal: fmtNum(total.cal) });
      if (topMacros) topMacros.textContent = `P ${total.p} g${sep}C ${total.c} g${sep}F ${total.f} g`;
    }
  }
  const ranged = !a.dirty && a.items.length && a.items.every(it => it.range);
  const lo = ranged ? Math.round(a.items.reduce((s, it) => s + it.range.lowCal, 0) * state.portion) : 0;
  const hi = ranged ? Math.round(a.items.reduce((s, it) => s + it.range.highCal, 0) * state.portion) : 0;
  const showRange = ranged && hi > lo;
  $('#resRange').textContent = showRange ? t('rangeText', { lo: fmtNum(lo), hi: fmtNum(hi) }) : '';
  $('#resRange').classList.toggle('hidden', !showRange);
  const ledger = !a.dirty && a.items.length ? fatLedger(a.items, state.portion) : null;
  const box = $('#resFatLedger');
  if (box) {
    box.classList.toggle('hidden', !ledger);
    if (ledger) {
      const parts = [['A', 'ledgerA'], ['B', 'ledgerB'], ['C', 'ledgerC'], ['D', 'ledgerD']].filter(([k]) => ledger[k] >= 0.5)
        .map(([k, key]) => t(key, { g: Math.round(ledger[k]) }));
      $('#resFatLedgerLine').textContent = t('ledgerLine', { g: total.f, parts: parts.join(sep) || t('ledgerNone') });
      $('#resFatRange').textContent = t('ledgerRange', { lo: ledger.lo, hi: ledger.hi }) + (ledger.from ? sep + t('ledgerFrom', { name: ledger.from }) : '');
    }
  }
  $('#resTotalCal').textContent = fmtNum(total.cal); $('#resTotalP').textContent = total.p;
  $('#resTotalC').textContent = total.c; $('#resTotalF').textContent = total.f;
}

/* ── Saved-meal editor views (#mealModal) ───────────────────────────── */
function renderEditPortionButtons(pct = state.editing?.portionPct) {
  const txt = $('#editPortionPctText');
  if (txt) txt.textContent = Number.isFinite(pct) ? `${pct}%` : '--';
  $$('[data-action="edit-portion-preset"]').forEach(b => {
    const on = Number.isFinite(pct) && Number(b.dataset.pct) === pct;
    b.classList.toggle('btn-primary', on);
    b.classList.toggle('btn-soft', !on);
    b.setAttribute('aria-pressed', String(on));
  });
}
function renderMealEditor() {
  const body = $('#editItemsBody'), items = state.editing.items;
  if (body) {
    const compact = items.length >= COMPACT_ITEM_MIN;
    const showCourses = hasMultipleCourses(items);
    body.innerHTML = items.map((it, i) => {
      const head = showCourses && it.groupLabel && (i === 0 || items[i - 1].groupLabel !== it.groupLabel)
        ? `<div data-course-start="${i}" class="pt-2 pb-0.5 first:pt-0 text-xs font-bold text-emerald-800 dark:text-emerald-300">${
            esc(t('resCourseSub', { label: it.groupLabel, cal: fmtNum(courseRunKcal(items, i, x => num(x.cal))) }))
          }</div>`
        : '';
      return head + editRowTemplate(it, i, compact, state.editExpandedIdx === i);
    }).join('');
  }
  renderEditPortionButtons();
  renderMealEditorTotals();
}
function renderMealEditorTotals() {
  const items = state.editing.items, tot = roundedTotals(items), sep = fmtSep();
  items.forEach((it, i) => {
    const tr = $(`#editItemsBody > [data-idx="${i}"]`); if (!tr) return;
    const cw = $('[data-compact-w]', tr), cc = $('[data-compact-cal]', tr);
    if (cw) cw.textContent = `${fmtNum(Math.round(it.weight))} g`;
    if (cc) cc.textContent = `${fmtNum(Math.round(it.cal))} kcal`;
  });
  $$('#editItemsBody > [data-course-start]').forEach(hd => {
    const start = Number(hd.dataset.courseStart), lbl = items[start]?.groupLabel;
    if (!lbl) return;
    hd.textContent = t('resCourseSub', { label: lbl, cal: fmtNum(courseRunKcal(items, start, x => num(x.cal))) });
  });
  const topStrip = $('#editTopTotalStrip');
  if (topStrip) {
    const showTop = items.length >= COMPACT_ITEM_MIN;
    topStrip.classList.toggle('hidden', !showTop);
    if (showTop) {
      const topCal = $('#editTopTotalCal'), topMacros = $('#editTopTotalMacros');
      if (topCal) topCal.textContent = t('resTopTotal', { cal: fmtNum(tot.cal) });
      if (topMacros) topMacros.textContent = `P ${tot.p} g${sep}C ${tot.c} g${sep}F ${tot.f} g`;
    }
  }
  const el = $('#editTotals');
  if (el) el.textContent = `${fmtNum(tot.cal)} kcal${sep}P ${tot.p} g${sep}C ${tot.c} g${sep}F ${tot.f} g`;
}

/* ── Analysis editor controllers ────────────────────────────────────── */
let refineCtrl = null;
function abortRefine() {
  if (!refineCtrl) return;
  refineCtrl.abort('USER');
  refineCtrl = null;
  if (state.analysis) { state.analysis.refining = false; renderRefineState(); }
}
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
    photoId: (job.imageInfo?.length || job.images.length) ? job.id : undefined,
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
function applyPortion(percent) {
  setPortion(percent);
  if (state.analysis) state.analysis.dirty = true;
  $$('#resTableBody > [data-idx]').forEach(tr => {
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
    it.weight = v / state.portion;
    it.flat = null;
    renderAnalysisTotals();
    return;
  }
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
function editDraftSnapshot(ed) {
  if (!ed) return null;
  return {
    name: $('#editMealName')?.value || '',
    ...(ed.favId ? {} : { date: $('#editMealDate')?.value || '', time: $('#editMealTime')?.value || '' }),
    items: ed.items.map(i => [i.name, i.weight, i.cal, i.p, i.c, i.f])
  };
}
const syncEditDirty = () => { if (state.editing) dirtyGuard.syncBaseline('mealModal', editDraftSnapshot(state.editing)); };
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
  toast(switched ? t('mealSavedDate', { d: fmtShortDate(meal.date) }) : t('mealSaved'));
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

/* ── Saved-meal & favorite editor controllers (#mealModal) ──────────── */
const editableItems = r => (r.items?.length ? r.items : [{ name: r.name, weight: 0, cal: r.cal, p: r.p, c: r.c, f: r.f }]).map(toEditRow);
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
function editScopeTargets(meal) {
  const fav = meal.favId ? db.favs().find(f => f.id === meal.favId) : null;
  const sig = mealSignature(meal);
  const twins = db.meals().filter(m => m.id !== meal.id && mealSignature(m) === sig);
  return { fav, twins };
}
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
  undo.commit(moved ? t('mealMoved', { name: updated.name, d: fmtShortDate(updated.date) })
    : changed.length > 1 ? t('mealsUpdatedN', { n: changed.length }) : t('mealUpdated', { name: updated.name }));
}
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

/* ── Wiring ─────────────────────────────────────────────────────────── */
Object.assign(ACTIONS, {
  portion: el => applyPortion(Number(el.dataset.pct)),
  'edit-portion-preset': el => applyEditPortionPreset(Number(el.dataset.pct)),
  'scale-item': el => scaleItem(el.dataset.scope, Number(el.dataset.idx), Number(el.dataset.mult)),
  'pick-food-row': el => pickFoodRow(el.dataset.scope, el.dataset.key),
  'refine-analysis': runRefineAnalysis,
  'add-analysis-item': addAnalysisItem,
  'toggle-analysis-row': el => toggleAnalysisRow(Number(el.dataset.idx)),
  'discard-analysis': el => discardAnalysis(el),
  'remove-item': el => removeAnalysisItem(Number(el.dataset.idx)),
  'save-meal': saveAnalysisAsMeal,
  'merge-into-meal': el => mergeAnalysisIntoExisting(el),
  'edit-fav': el => openFavoriteEditor(Number(el.dataset.idx)),
  'edit-meal': el => { closeOpenSwipeCard(); openMealEditor(el.dataset.id); },
  'toggle-edit-row': el => toggleEditRow(Number(el.dataset.idx)),
  'edit-add-item': addEditItem,
  'edit-remove-item': el => removeEditItem(Number(el.dataset.idx)),
  'save-meal-edit': saveMealEdit,
  'delete-meal-edit': deleteMealFromEditor
});
Object.assign(INPUT_HANDLERS, {
  portionSlider: onPortionInput,
  resFoodSearch: el => renderFoodSearchResults('analysis', el.value),
  editFoodSearch: el => renderFoodSearchResults('edit', el.value),
  editMealName: syncEditDirty,
  editMealDate: syncEditDirty,
  editMealTime: syncEditDirty
});
Object.assign(CHANGE_HANDLERS, {
  editMealDate: syncEditDirty,
  editMealTime: syncEditDirty,
  resMealName: el => { if (state.analysis) { state.analysis.name = el.value; state.analysis.dirty = true; } }
});
modal.onClose.mealModal = () => {
  const ed = state.editing;
  const returnToData = !!ed?.returnToDataModal;
  const favIdx = ed?.favId && !returnToData ? ed.favIdx : null;
  state.editing = null;
  clearFoodSearch('edit');
  if (returnToData) setTimeout(() => MODAL_OPENERS.dataModal('dataModal', { keepToast: true, tab: 'favs' }));
  else if (Number.isInteger(favIdx)) {
    setTimeout(() => {
      if (document.activeElement === document.body) {
        ($(`#favoritesList [data-idx="${favIdx}"]`) || $('#favoritesBar button'))?.focus?.();
      }
    });
  }
};
