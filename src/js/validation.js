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
  images: [null, null, null], infos: [null, null, null], ctrl: null, progress: '',
  cases: () => store.get(STORAGE_KEYS.validation, []),
  save: list => store.set(STORAGE_KEYS.validation, list.slice(-60))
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

function renderValidation() {
  const body = $('#valBody'); if (!body) return;
  const running = !!validation.ctrl, cases = validation.cases(), sum = validationSummary(cases);
  const modeName = m => t(m === 'precise' ? 'valModePrecise' : 'valModeStandard');
  const photoSlot = i => `
    <label class="relative h-20 rounded-xl border-2 border-dashed border-slate-300 dark:border-night-border flex items-center justify-center
                  text-xs text-slate-500 cursor-pointer overflow-hidden
                  focus-within:ring-2 focus-within:ring-emerald-600/40 dark:focus-within:ring-emerald-400/50">
      <input type="file" accept="image/*" class="sr-only" data-val-photo="${i}" />
      ${validation.images[i]
        ? `<img src="${validation.images[i]}" alt="" class="absolute inset-0 w-full h-full object-cover" />`
        : esc(t(['valPhoto1', 'valPhoto2', 'valPhoto3'][i]))}
    </label>`;
  const truthField = (id, labelKey, required) => `
    <label class="flex flex-col gap-0.5 text-xs text-slate-500"><span>${t(labelKey)}${required ? ' *' : ''}</span>
      <input type="text" inputmode="decimal" data-numeric id="${id}" class="field py-1.5 px-2 mono text-base sm:text-sm w-full" /></label>`;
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
  const caseRow = c => {
    const st = validationCaseStats(c);
    const errClass = m => (Math.abs(st[m].errPct.cal) <= 10
      ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-700 dark:text-amber-400');
    const cell = m => (st[m] ? `${fmtNum(Math.round(st[m].mean.cal))} <span class="${errClass(m)}">${pct(st[m].errPct.cal)}</span>` : '—');
    return `<div class="panel p-3 text-xs flex items-center gap-2">
      <div class="flex-1 min-w-0">
        <div class="font-bold truncate">${esc(c.label || c.note || c.at.slice(0, 16))}</div>
        <div class="mono text-slate-500">${t('valTruth')} ${fmtNum(c.truth.cal)} kcal · ${esc(c.model)}</div>
        <div class="mono">${t('valModeStandard')} ${cell('standard')} · ${t('valModePrecise')} ${cell('precise')}</div>
      </div>
      <button type="button" data-action="val-delete" data-id="${esc(c.id)}" class="w-10 h-10 shrink-0 inline-flex items-center justify-center rounded-lg
              text-slate-400 hover:text-rose-600 dark:hover:text-rose-400" aria-label="${t('delete')}">${icon('trash')}</button>
    </div>`;
  };
  body.innerHTML = `
    <details class="panel p-3 text-sm">
      <summary class="font-bold flex items-center justify-between"><span>${t('valGuideTitle')}</span>${icon('chevron-down', 'chev transition')}</summary>
      <div class="mt-2 space-y-1.5 text-slate-600 dark:text-slate-300 text-xs leading-relaxed">
        <p>${t('valGuide1')}</p><p>${t('valGuide2')}</p><p>${t('valGuide3')}</p><p>${t('valGuide4')}</p>
      </div>
    </details>

    <div class="space-y-3">
      <div class="grid grid-cols-3 gap-2">${[0, 1, 2].map(photoSlot).join('')}</div>
      <input type="text" id="valLabel" maxlength="40" class="field w-full text-base sm:text-sm"
             placeholder="${esc(t('valLabelPh'))}" data-i18n-aria-label="valLabelPh" aria-label="${esc(t('valLabelPh'))}" />
      <input type="text" id="valNote" maxlength="120" class="field w-full text-base sm:text-sm"
             placeholder="${esc(t('valNotePh'))}" data-i18n-aria-label="valNotePh" aria-label="${esc(t('valNotePh'))}" />
      <div class="grid grid-cols-4 gap-1.5">
        ${truthField('valCal', 'unitKcal', true)}${truthField('valP', 'shortP')}${truthField('valC', 'shortC')}${truthField('valF', 'shortF')}
      </div>
      <div class="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
        <label class="flex items-center gap-1.5"><input type="checkbox" id="valStd" checked class="accent-emerald-600 w-4 h-4" />${t('valModeStandard')}</label>
        <label class="flex items-center gap-1.5"><input type="checkbox" id="valPre" checked class="accent-emerald-600 w-4 h-4" />${t('valModePrecise')}</label>
        <label class="flex items-center gap-1.5">${t('valRuns')}
          <select id="valRuns" class="field py-1 px-2">
            ${VAL_RUNS.map(n => `<option value="${n}" ${n === 3 ? 'selected' : ''}>${n}</option>`).join('')}
          </select></label>
      </div>
      <p class="text-xs text-slate-500">${esc(t('valModelNote', { m: IS_CLAUDE ? claudeAI.label(db.model(), true) : db.model() }))}</p>
      <p id="valCost" class="text-xs text-slate-500"></p>
      ${running
        ? `<div class="flex items-center gap-2 text-sm">${icon('loader', 'animate-spin text-emerald-600 dark:text-emerald-400')}
             <span class="flex-1">${esc(validation.progress)}</span>
             <button type="button" data-action="val-cancel" class="btn btn-soft text-xs">${t('jobCancel')}</button></div>`
        : `<button type="button" data-action="val-run" class="btn btn-primary w-full py-2.5">${t('valRun')}</button>`}
    </div>

    ${cases.length ? `
    <div class="space-y-2">
      <div class="text-sm font-bold">${t('valSummary', { n: cases.length })}</div>
      <div class="overflow-x-auto"><table class="w-full text-xs">
        <thead class="text-slate-500"><tr>
          <th class="text-left font-normal pb-1">${t('valColMode')}</th>
          ${[t('valColAcc'), t('valColBias'), 'P', 'C', 'F', t('valColSpread'), t('valColCases')].map(h => `<th class="font-normal">${h}</th>`).join('')}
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
function updateValidationCost() {
  const el = $('#valCost'); if (!el) return;
  const runs = Number($('#valRuns')?.value || 3), std = $('#valStd')?.checked, pre = $('#valPre')?.checked;
  el.textContent = t(IS_CLAUDE ? 'claudeValCost' : 'valCost', { main: runs * ((std ? 1 : 0) + (pre ? 1 : 0)), lite: pre ? runs * 2 : 0,
    n: runs * ((std ? 1 : 0) + (pre ? 3 : 0)) });
}
function openValidation() { modal.close(); renderValidation(); modal.open('validateModal'); }
async function onValidationPhoto(el) {
  const file = el.files[0]; if (!file) return;
  const i = Number(el.dataset.valPhoto), out = await downscaleImage(file, i); el.value = '';   // same sizes as a real analysis
  if (!out) return toast(t('photoInvalid'), 'error');
  validation.images[i] = out.data; validation.infos[i] = out.info;
  const keep = { label: $('#valLabel').value, note: $('#valNote').value,
    cal: $('#valCal').value, p: $('#valP').value, c: $('#valC').value, f: $('#valF').value };
  renderValidation();
  $('#valLabel').value = keep.label; $('#valNote').value = keep.note;
  ['cal', 'p', 'c', 'f'].forEach(k => { $('#val' + k[0].toUpperCase() + k.slice(1)).value = keep[k]; });
}

async function runValidation() {
  const apiKey = db.apiKey(); if (!apiKey) return toast(t('needKey'), 'error');
  const images = validation.images.filter(Boolean), infos = validation.infos.filter(Boolean);
  const truth = { cal: num($('#valCal').value, NaN), p: num($('#valP').value, 0), c: num($('#valC').value, 0), f: num($('#valF').value, 0) };
  if (!images.length) return toast(t('valNeedPhoto'), 'error');
  if (!(truth.cal > 0)) return toast(t('valNeedTruth'), 'error');
  const modes = [$('#valStd').checked && 'standard', $('#valPre').checked && 'precise'].filter(Boolean);
  if (!modes.length) return;
  const runs = Number($('#valRuns').value) || 3, model = db.model(), note = $('#valNote').value.trim();
  const tc = { id: uid(), at: new Date().toISOString(), label: $('#valLabel').value.trim(), note, truth, model, imageInfo: infos, runs: [] };
  validation.ctrl = new AbortController();
  const total = modes.length * runs; let k = 0;
  try {
    for (const mode of modes) {
      for (let r = 0; r < runs; r++) {
        validation.progress = t('valProgress', { k: ++k, n: total, mode: t(mode === 'precise' ? 'valModePrecise' : 'valModeStandard') });
        renderValidation();
        const refs = images.length ? refTexts(db.scaleRefs(), db.scaleRefsOn()) : [];
        const job = { id: uid().slice(0, 8), images, imageInfo: infos, note, lang, refs };
        const rec = createDiagnosticRecord(job, model, 'api', mode);
        const ctrl = new AbortController(), forward = () => ctrl.abort('USER');
        if (validation.ctrl.signal.aborted) forward();
        else validation.ctrl.signal.addEventListener('abort', forward, { once: true });
        const timer = armTimeout(() => ctrl.abort('TIMEOUT'), jobTimeoutMs(mode)), t0 = Date.now();
        try {
          const res = await analyzeJob(job, { apiKey, model, signal: ctrl.signal, rec, mode, backups: [] });   // model fixed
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
  validation.ctrl = null;
  if (tc.runs.some(r => r.ok)) validation.save([...validation.cases(), tc]);
  const failed = tc.runs.filter(r => !r.ok);
  if (failed.length) toast(t('valSomeFailed', { n: failed.length, m: failed[0].error }), 'error');
  else toast(t('valDone'));
  renderValidation();
}
function validationCsv(cases) {
  const head = ['case', 'label', 'model', 'mode', 'run', 'ok', 'kcal', 'p', 'c', 'f', 'truth_kcal', 'truth_p', 'truth_c', 'truth_f', 'ms', 'error'];
  const rows = cases.flatMap(c => c.runs.map((r, i) => [c.id, c.label || c.note, c.model, r.mode, i + 1, r.ok, r.cal ?? '', r.p ?? '', r.c ?? '', r.f ?? '',
    c.truth.cal, c.truth.p || '', c.truth.c || '', c.truth.f || '', r.ms, r.error || '']));
  return '\ufeff' + [head, ...rows].map(r => r.map(csvCell).join(',')).join('\n');
}
