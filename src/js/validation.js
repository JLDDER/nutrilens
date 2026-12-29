'use strict';
/* =====================================================================
 * NutriLens AI — multi-mode accuracy validation & CSV export
 * ===================================================================== */

/* 10.13 Accuracy test (validation mode)
 * Runs the selected analysis modes several times on photos whose true values are known
 * (a nutrition label or a weighed meal) and reports the error. The model is fixed (no
 * fallback) so the modes are compared on equal terms. Results are kept without photos. */
const VAL_RUNS = [1, 2, 3];
const validation = {
  images: [null, null, null], infos: [null, null, null], files: [null, null, null],
  hasNutritionLabel: false, ctrl: null, progress: '',
  opts: { std: true, pre: true, runs: 3 },
  cases: () => db.validationCases(),
  save: list => db.saveValidationCases(list.slice(-60))
};

/** Mean, error and spread per mode for one test case. Pure (unit-tested). */
function validationCaseStats(c) {
  const out = {};
  for (const mode of ['standard', 'precise']) {
    const ok = c.runs.filter(r => r.mode === mode && r.ok);
    if (!ok.length) continue;
    const mean = k => ok.reduce((s, r) => s + r[k], 0) / ok.length;
    const m = { cal: mean('cal'), p: mean('p'), c: mean('c'), f: mean('f') };
    const sd = Math.sqrt(ok.reduce((s, r) => s + (r.cal - m.cal) ** 2, 0) / ok.length);
    const err = k => (c.truth[k] > 0 ? (m[k] - c.truth[k]) / c.truth[k] * 100 : null);
    out[mode] = { n: ok.length, mean: m, errPct: { cal: err('cal'), p: err('p'), c: err('c'), f: err('f') }, cvPct: m.cal > 0 ? sd / m.cal * 100 : 0 };
  }
  return out;
}
/** Across cases: mean absolute % error (MAPE), mean signed % error (bias) and mean spread. Pure. */
function validationSummary(cases) {
  const out = {};
  for (const mode of ['standard', 'precise']) {
    const stats = cases.map(validationCaseStats).map(s => s[mode]).filter(Boolean);
    if (!stats.length) continue;
    const agg = k => {
      const errs = stats.map(s => s.errPct[k]).filter(e => e !== null);
      if (!errs.length) return null;
      return { mape: errs.reduce((s, e) => s + Math.abs(e), 0) / errs.length, bias: errs.reduce((s, e) => s + e, 0) / errs.length, n: errs.length };
    };
    out[mode] = { cases: stats.length, cal: agg('cal'), p: agg('p'), c: agg('c'), f: agg('f'),
      cv: stats.reduce((s, x) => s + x.cvPct, 0) / stats.length };
  }
  return out;
}

const pct = v => (v === null || v === undefined ? '—' : `${v > 0 ? '+' : ''}${v.toFixed(0)}%`);
const accuracy = agg => (agg ? `${Math.max(0, 100 - agg.mape).toFixed(0)}%` : '—');

function syncValidationOpts() {
  const stdEl = $('#valStd'), preEl = $('#valPre'), runsEl = $('#valRuns'), lblEl = $('#valHasLabel');
  if (stdEl) validation.opts.std = !!stdEl.checked;
  if (preEl) validation.opts.pre = !!preEl.checked;
  if (lblEl) validation.hasNutritionLabel = !!lblEl.checked;
  if (runsEl) {
    const r = Number(runsEl.value);
    if (VAL_RUNS.includes(r)) validation.opts.runs = r;
  }
}
function snapshotValidationForm() {
  syncValidationOpts();
  return {
    label: $('#valLabel')?.value ?? '', note: $('#valNote')?.value ?? '',
    cal: $('#valCal')?.value ?? '', p: $('#valP')?.value ?? '', c: $('#valC')?.value ?? '', f: $('#valF')?.value ?? ''
  };
}
function restoreValidationForm(keep) {
  if (!keep) return;
  if ($('#valLabel')) $('#valLabel').value = keep.label;
  if ($('#valNote')) $('#valNote').value = keep.note;
  ['cal', 'p', 'c', 'f'].forEach(k => {
    const el = $('#val' + k[0].toUpperCase() + k.slice(1));
    if (el) el.value = keep[k];
  });
}

function renderValidation() {
  const body = $('#valBody'); if (!body) return;
  const running = !!validation.ctrl, cases = validation.cases(), sum = validationSummary(cases);
  const { std, pre, runs } = validation.opts;
  const modeName = m => t(m === 'precise' ? 'valModePrecise' : 'valModeStandard');
  const dis = running ? 'disabled' : '';
  const photoSlot = i => {
    const slotLabel = esc(t(['valPhoto1', 'valPhoto2', 'valPhoto3'][i]));
    return `
    <div class="relative h-20">
      <label class="relative h-full w-full rounded-xl border-2 border-dashed border-slate-300 dark:border-night-border
                    flex items-center justify-center text-xs text-slate-500 ${running ? 'opacity-60 cursor-not-allowed' : 'cursor-pointer'} overflow-hidden
                    focus-within:ring-2 focus-within:ring-emerald-600/40 dark:focus-within:ring-emerald-400/50">
        <input type="file" accept="image/*" class="sr-only" data-val-photo="${i}" aria-label="${slotLabel}" ${dis} />
        ${validation.images[i]
          ? `<img src="${validation.images[i]}" alt="${slotLabel}" class="absolute inset-0 w-full h-full object-cover" />`
          : slotLabel}
      </label>
      ${validation.images[i] && !running ? `<button type="button" data-action="val-remove-photo" data-idx="${i}"
        aria-label="${esc(t('removePhoto'))}" title="${esc(t('removePhoto'))}"
        class="absolute top-1 right-1 w-11 h-11 sm:w-9 sm:h-9 bg-slate-900/75 hover:bg-rose-600 text-white rounded-full
               inline-flex items-center justify-center">${icon('x')}</button>` : ''}
    </div>`;
  };
  const truthField = (id, labelKey, required) => `
    <label class="flex flex-col gap-0.5 text-xs text-slate-500"><span>${t(labelKey)}${required ? ' *' : ''}</span>
      <input type="text" inputmode="decimal" data-numeric id="${id}" ${dis} class="field py-1.5 px-2 mono text-base sm:text-sm w-full" /></label>`;
  const summaryRow = m => sum[m] ? `
    <tr class="border-t border-slate-100 dark:border-night-border">
      <td class="py-1.5 pr-2 font-bold">${modeName(m)}</td>
      <td class="py-1.5 px-1 mono text-center font-bold">${accuracy(sum[m].cal)}</td>
      <td class="py-1.5 px-1 mono text-center">${pct(sum[m].cal?.bias)}</td>
      <td class="py-1.5 px-1 mono text-center">${accuracy(sum[m].p)}</td>
      <td class="py-1.5 px-1 mono text-center">${accuracy(sum[m].c)}</td>
      <td class="py-1.5 px-1 mono text-center">${accuracy(sum[m].f)}</td>
      <td class="py-1.5 px-1 mono text-center">${sum[m].cv.toFixed(0)}%</td>
      <td class="py-1.5 pl-1 mono text-center">${sum[m].cases}</td>
    </tr>` : '';
  const sep = fmtSep();
  const caseRow = c => {
    const st = validationCaseStats(c);
    const errClass = m => (Math.abs(st[m].errPct.cal) <= 10
      ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-700 dark:text-amber-400');
    const cell = m => (st[m] ? `${fmtNum(Math.round(st[m].mean.cal))} <span class="${errClass(m)}">${pct(st[m].errPct.cal)}</span>` : '—');
    return `<div class="panel p-3 text-xs flex items-center gap-2">
      <div class="flex-1 min-w-0">
        <div class="font-bold truncate">${esc(c.label || c.note || c.at.slice(0, 16))}</div>
        <div class="mono text-slate-500">${t('valTruth')} ${fmtNum(c.truth.cal)} kcal${sep}${esc(c.model)}</div>
        <div class="mono">${t('valModeStandard')} ${cell('standard')}${sep}${t('valModePrecise')} ${cell('precise')}</div>
      </div>
      <button type="button" data-action="val-delete" data-id="${esc(c.id)}" class="w-11 h-11 sm:w-10 sm:h-10 shrink-0 inline-flex items-center justify-center rounded-lg
              text-slate-400 hover:text-rose-600 dark:hover:text-rose-400" aria-label="${t('delete')}">${icon('trash')}</button>
    </div>`;
  };
  body.innerHTML = `
    <details class="panel p-3 text-sm">
      <summary class="font-bold flex items-center justify-between"><span>${t('valGuideTitle')}</span>${icon('chevron-down', 'chev transition-transform')}</summary>
      <div class="mt-2 space-y-1.5 text-slate-600 dark:text-slate-300 text-xs leading-relaxed">
        <p>${t('valGuide1')}</p><p>${t('valGuide2')}</p><p>${t('valGuide3')}</p><p>${t('valGuide4')}</p>
      </div>
    </details>

    <div class="space-y-3">
      <div class="grid grid-cols-3 gap-2">${[0, 1, 2].map(photoSlot).join('')}</div>
      <label class="flex items-center gap-2 min-h-[44px] sm:min-h-[36px] py-1 text-sm cursor-pointer select-none">
        <input type="checkbox" id="valHasLabel" ${validation.hasNutritionLabel ? 'checked' : ''} ${dis} class="accent-emerald-600 w-4 h-4 shrink-0" />
        <span class="text-slate-700 dark:text-slate-200">${t('hasNutritionLabel')}</span>
      </label>
      <input type="text" id="valLabel" maxlength="40" ${dis} class="field w-full text-base sm:text-sm"
             placeholder="${esc(t('valLabelPh'))}" data-i18n-aria-label="valLabelPh" aria-label="${esc(t('valLabelPh'))}" />
      <input type="text" id="valNote" maxlength="120" ${dis} class="field w-full text-base sm:text-sm"
             placeholder="${esc(t('valNotePh'))}" data-i18n-aria-label="valNotePh" aria-label="${esc(t('valNotePh'))}" />
      <div class="grid grid-cols-2 sm:grid-cols-4 gap-2">
        ${truthField('valCal', 'unitKcal', true)}${truthField('valP', 'shortP')}${truthField('valC', 'shortC')}${truthField('valF', 'shortF')}
      </div>
      <div class="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
        <label class="flex items-center gap-1.5 min-h-[44px] sm:min-h-[36px] py-1 cursor-pointer select-none">
          <input type="checkbox" id="valStd" ${std ? 'checked' : ''} ${dis} class="accent-emerald-600 w-4 h-4 shrink-0" />${t('valModeStandard')}
        </label>
        <label class="flex items-center gap-1.5 min-h-[44px] sm:min-h-[36px] py-1 cursor-pointer select-none">
          <input type="checkbox" id="valPre" ${pre ? 'checked' : ''} ${dis} class="accent-emerald-600 w-4 h-4 shrink-0" />${t('valModePrecise')}
        </label>
        <label class="flex items-center gap-1.5 min-h-[44px] sm:min-h-[36px] py-1">${t('valRuns')}
          <select id="valRuns" ${dis} class="select-themed !w-auto min-w-[4.5rem] bg-white dark:bg-night-panel border border-slate-300 dark:border-night-border">
            ${VAL_RUNS.map(n => `<option value="${n}" ${n === runs ? 'selected' : ''}>${n}</option>`).join('')}
          </select></label>
      </div>
      <p id="valModelNote" class="text-xs text-slate-500">${esc(t('valModelNote', { m: validationDisplayModel() }))}</p>
      <p id="valCost" class="text-xs text-slate-500"></p>
      ${running
        ? `<div class="flex items-center gap-2 text-sm" role="status" aria-live="polite">${icon('loader', 'animate-spin text-emerald-600 dark:text-emerald-400')}
             <span class="flex-1">${esc(validation.progress)}</span>
             <button type="button" data-action="val-cancel" class="btn btn-soft text-xs">${t('jobCancel')}</button></div>`
        : `<button type="button" data-action="val-run" class="btn btn-primary w-full py-2.5">${t('valRun')}</button>`}
    </div>

    ${cases.length ? `
    <div class="space-y-2">
      <div class="text-sm font-bold">${t(cases.length === 1 ? 'valSummaryOne' : 'valSummary', { n: cases.length })}</div>
      <div class="overflow-x-auto"><table class="w-full text-xs">
        <thead class="text-slate-500"><tr>
          <th scope="col" class="text-left font-normal pb-1 pr-2 whitespace-nowrap">${t('valColMode')}</th>
          ${[t('valColAcc'), t('valColBias'), 'P', 'C', 'F', t('valColSpread'), t('valColCases')]
            .map(h => `<th scope="col" class="font-normal pb-1 px-1 whitespace-nowrap">${h}</th>`).join('')}
        </tr></thead>
        <tbody>${summaryRow('standard')}${summaryRow('precise')}</tbody>
      </table></div>
      <p class="text-xs text-slate-500">${t('valExplain')}</p>
      <div class="space-y-1.5">${[...cases].reverse().map(caseRow).join('')}</div>
      <div class="grid grid-cols-3 gap-2">
        <button type="button" data-action="val-export" class="btn btn-soft text-xs">${t('valExport')}</button>
        <button type="button" data-action="val-copy" class="btn btn-soft text-xs">${t('valCopy')}</button>
        <button type="button" data-action="val-clear" class="btn btn-soft text-xs text-rose-600 dark:text-rose-300">
          <span data-i18n="valClear">${t('valClear')}</span></button>
      </div>
    </div>` : `<p class="text-xs text-slate-500">${t('valEmpty')}</p>`}`;
  updateValidationCost();
}
function validationRoute() {
  if (IS_CLAUDE) return resolveAnalysisRoute({ setting: db.model(), isClaude: true });
  const setting = db.modelSetting();
  const cached = keyTierCache.get();
  return resolveAnalysisRoute({
    setting: setting === AUTO_MODEL ? AUTO_MODEL : db.model(),
    tier: cached?.tier, freeFlash: cached?.freeFlash,
    hasNutritionLabel: validation.hasNutritionLabel
  });
}
function validationDisplayModel() {
  if (IS_CLAUDE) return claudeAI.label(db.model(), true);
  return db.modelSetting() === AUTO_MODEL ? validationRoute().model : db.model();
}
function updateValidationCost() {
  syncValidationOpts();
  const route = validationRoute();
  const noteEl = $('#valModelNote');
  if (noteEl) noteEl.textContent = t('valModelNote', { m: validationDisplayModel() });
  const el = $('#valCost'); if (!el) return;
  const { runs, std, pre } = validation.opts;
  const wp = resolveWeightPlan({ mainModel: route.model, routeKind: route.routeKind, freeModel: route.freeModel });
  const extraPerPre = Array.isArray(wp?.models) ? wp.models.length : 0;
  const main = runs * ((std ? 1 : 0) + (pre ? 1 : 0));
  const lite = pre ? runs * extraPerPre : 0;
  el.textContent = t(IS_CLAUDE ? 'claudeValCost' : 'valCost', { main, lite, n: main + lite });
}
function openValidation() { modal.close(); renderValidation(); modal.open('validateModal'); }
async function onValidationPhoto(el) {
  if (validation.ctrl) { el.value = ''; return; }
  const file = el.files[0]; if (!file) return;
  const i = Number(el.dataset.valPhoto);
  syncValidationOpts();
  const out = await downscaleImage(file, i, { forceLabelRes: validation.hasNutritionLabel }); el.value = '';   // same sizes as a real analysis
  if (!out) return toast(t('photoInvalid'), 'error');
  const keep = snapshotValidationForm();
  validation.images[i] = out.data; validation.infos[i] = out.info; validation.files[i] = file;
  renderValidation();
  restoreValidationForm(keep);
}
function removeValidationPhoto(i) {
  if (validation.ctrl || !(i >= 0 && i < validation.images.length)) return;
  const keep = snapshotValidationForm();
  validation.images[i] = null; validation.infos[i] = null; validation.files[i] = null;
  renderValidation();
  restoreValidationForm(keep);
}

async function runValidation() {
  if (validation.ctrl) return;
  const apiKey = db.apiKey(); if (!apiKey) return toast(t('needKey'), 'error');
  const activeSlots = validation.images.map((img, i) => (img ? i : -1)).filter(i => i >= 0);
  const images = activeSlots.map(i => validation.images[i]);
  const infos = activeSlots.map(i => (validation.infos[i] ? { ...validation.infos[i], slot: i } : null));
  const calEl = $('#valCal');
  const truth = { cal: num(calEl?.value, NaN), p: num($('#valP').value, 0), c: num($('#valC').value, 0), f: num($('#valF').value, 0) };
  if (!images.length) return toast(t('valNeedPhoto'), 'error');
  if (!(truth.cal > 0)) {
    setFieldError(calEl, null, t('valNeedTruth'));
    calEl?.focus?.();
    return toast(t('valNeedTruth'), 'error');
  }
  setFieldError(calEl, null, '');
  const keep = snapshotValidationForm();
  const modes = [validation.opts.std && 'standard', validation.opts.pre && 'precise'].filter(Boolean);
  if (!modes.length) return toast(t('valPickMode'), 'error');
  const runs = validation.opts.runs || 3, note = keep.note.trim(), label = keep.label.trim();
  const hasNutritionLabel = Boolean(activeSlots.length && validation.hasNutritionLabel);

  validation.ctrl = new AbortController();
  dirtyGuard.mark('validateModal');
  validation.progress = t('verifying');
  renderValidation();
  restoreValidationForm(keep);

  let route;
  try {
    if (hasNutritionLabel) {
      const { labelMaxDim } = CONFIG.image;
      await Promise.all(activeSlots.map(async (slot, k) => {
        const info = infos[k], file = validation.files[slot];
        const curMax = Math.max(info?.w || 0, info?.h || 0), origMax = Math.max(info?.origW || 0, info?.origH || 0);
        if (!file || curMax >= labelMaxDim || (origMax && origMax <= curMax)) return;
        const upgraded = await downscaleImage(file, slot, { forceLabelRes: true });
        if (upgraded) { images[k] = upgraded.data; infos[k] = { ...upgraded.info, slot }; }
      }));
    }
    if (validation.ctrl.signal.aborted) {
      validation.ctrl = null; validation.progress = ''; dirtyGuard.clear('validateModal');
      renderValidation(); restoreValidationForm(keep);
      return;
    }
    route = await resolveJobRoute(apiKey, { hasNutritionLabel }, { signal: validation.ctrl.signal });
  } catch {
    validation.ctrl = null; validation.progress = ''; dirtyGuard.clear('validateModal');
    renderValidation(); restoreValidationForm(keep);
    return;
  }
  const cleanInfos = infos.filter(Boolean);
  const model = route.model;
  const tc = { id: uid(), at: new Date().toISOString(), label, note, truth, model,
    hasNutritionLabel, slots: activeSlots, imageInfo: cleanInfos, runs: [] };
  const total = modes.length * runs; let k = 0;
  try {
    for (const mode of modes) {
      for (let r = 0; r < runs; r++) {
        validation.progress = t('valProgress', { k: ++k, n: total, mode: t(mode === 'precise' ? 'valModePrecise' : 'valModeStandard') });
        renderValidation();
        restoreValidationForm(keep);
        const refs = images.length ? refTexts(db.scaleRefs(), db.scaleRefsOn()) : [];
        const job = { id: uid().slice(0, 8), images, slots: activeSlots, imageInfo: cleanInfos, note, lang, refs, hasNutritionLabel };
        const rec = createDiagnosticRecord(job, model, 'api', mode);
        rec.route = route.routeKind;
        const ctrl = new AbortController(), forward = () => ctrl.abort('USER');
        if (validation.ctrl.signal.aborted) forward();
        else validation.ctrl.signal.addEventListener('abort', forward, { once: true });
        const perModelTimeout = IS_CLAUDE ? null : (route.timeoutMs || modelTimeoutFor(model));
        const timer = armTimeout(() => ctrl.abort('TIMEOUT'), jobTimeoutMs(mode, route.thinkingLevel, perModelTimeout || 0)), t0 = Date.now();
        try {
          const res = await analyzeJob(job, {
            apiKey, model, signal: ctrl.signal, rec, mode, backups: [],
            thinkingLevel: route.thinkingLevel, timeoutMs: perModelTimeout, autoMode: false,
            freeModel: route.freeModel ?? null, routeKind: route.routeKind ?? null
          });   // model fixed so modes are compared on equal terms
          const tot = roundedTotals(res.items);
          tc.runs.push({ mode, ok: true, ...tot, ms: Date.now() - t0, model: res.modelUsed });
          rec.outcome = 'ok';
        } catch (err) {
          tc.runs.push({ mode, ok: false, error: String(err.message || err).slice(0, 160), ms: Date.now() - t0 });
          rec.outcome = 'error'; rec.error = String(err.message || err).slice(0, 300);
          if (validation.ctrl.signal.aborted) throw err;
        } finally {
          clearTimeout(timer); validation.ctrl.signal.removeEventListener('abort', forward);
          rec.totalMs = Date.now() - t0; rec.validationCase = tc.id; perfLog.push(rec);
        }
      }
    }
  } catch { /* cancelled: keep what finished */ }
  validation.ctrl = null; validation.progress = ''; dirtyGuard.clear('validateModal');
  if (tc.runs.some(r => r.ok)) validation.save([...validation.cases(), tc]);
  const failed = tc.runs.filter(r => !r.ok);
  if (failed.length) toast(t('valSomeFailed', { n: failed.length, m: failed[0].error }), 'error');
  else if (tc.runs.length) toast(t('valDone'));
  renderValidation();
  restoreValidationForm(keep);
}
function validationCsv(cases) {
  const head = ['case', 'label', 'model', 'mode', 'run', 'ok', 'kcal', 'p', 'c', 'f', 'truth_kcal', 'truth_p', 'truth_c', 'truth_f', 'ms', 'error'];
  const rows = cases.flatMap(c => c.runs.map((r, i) => [c.id, c.label || c.note, c.model, r.mode, i + 1, r.ok, r.cal ?? '', r.p ?? '', r.c ?? '', r.f ?? '',
    c.truth.cal, c.truth.p || '', c.truth.c || '', c.truth.f || '', r.ms, r.error || '']));
  return '\ufeff' + [head, ...rows].map(r => r.map(csvCell).join(',')).join('\n');
}

/* ── Wiring ─────────────────────────────────────────────────────────── */
Object.assign(ACTIONS, {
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
  'val-clear': el => confirmTwice(el, 'valClearConfirm', () => { validation.save([]); renderValidation(); })
});
INPUT_HANDLERS.valCal = el => setFieldError(el, null, '');
modal.onClose.validateModal = () => {
  if (validation?.ctrl) validation.ctrl.abort('USER');
  validation.images = [null, null, null];
  validation.infos = [null, null, null];
  validation.files = [null, null, null];
};
