'use strict';
/* =====================================================================
 * NutriLens AI — view renderers (dashboard, plates, timeline, history, banners)
 * ===================================================================== */

/* ── 9. Views ───────────────────────────────────────────────────────── */
const selectedDate = () => $('#selectedDate')?.value || todayStr();

function applyI18n() {
  document.documentElement.lang = lang === 'zh' ? 'zh-TW' : 'en';
  if (typeof tabTitle !== 'undefined') tabTitle.setBase(t('appTitle'));
  else document.title = t('appTitle');
  $('#langBtnText').textContent = lang === 'zh' ? 'English' : '繁體中文';
  if ($('#apiStatusText')) updateApiDot();
  $$('[data-i18n]').forEach(el => { el.textContent = t(el.dataset.i18n); });
  $$('[data-i18n-placeholder]').forEach(el => { el.placeholder = t(el.dataset.i18nPlaceholder); });
  $$('[data-i18n-title]').forEach(el => { el.title = t(el.dataset.i18nTitle); });
  $$('[data-i18n-aria-label]').forEach(el => el.setAttribute('aria-label', t(el.dataset.i18nAriaLabel)));
  $$('[data-i18n-step-label]').forEach(el => {
    const key = el.dataset.i18nStepDir === 'inc' ? 'stepInc' : 'stepDec';
    el.setAttribute('aria-label', t(key, { name: t(el.dataset.i18nStepLabel) }));
  });
}

/* Static templates: generated once at boot from the UI tables in section 1. */
const macroBarTemplate = m => `
  <div>
    <div class="flex flex-wrap justify-between gap-x-3 gap-y-0.5 text-sm mb-1.5">
      <span class="flex items-center gap-1.5"><span class="w-2.5 h-2.5 rounded-full ${m.dot}" aria-hidden="true"></span><span id="macroLabel${m.id}" data-i18n="${m.label}"></span></span>
      <span class="text-slate-600 dark:text-slate-400 mono text-right"><strong id="total${m.id}" class="text-slate-900 dark:text-white">0</strong>
        / <span id="goal${m.id}">0</span> g
        (<span id="pct${m.id}">0%</span>)<span id="over${m.id}"
        class="hidden ml-1.5 text-xs font-bold px-1.5 py-0.5 rounded-full
               bg-amber-100 text-amber-800 dark:bg-amber-950/70 dark:text-amber-300"></span></span>
    </div>
    <div class="w-full bg-slate-100 dark:bg-night-track h-2.5 rounded-full overflow-hidden"
         role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-labelledby="macroLabel${m.id}" id="prog${m.id}">
      <div id="bar${m.id}" class="${m.bar} w-full h-full rounded-full origin-left transition-[transform,background-color] duration-500" style="transform:scaleX(0)"></div>
    </div>
  </div>`;

const uploadSlotTemplate = (s, i) => `
  <div class="relative ${s.main ? 'col-span-2' : 'hidden'}" data-slot="${i}">
    <label
      class="border-2 border-dashed
             ${s.main ? 'border-emerald-400 dark:border-emerald-700 h-36 sm:h-40' : 'border-slate-300 dark:border-night-border h-24'}
             hover:border-emerald-500 rounded-xl p-3 flex flex-col items-center
             justify-center cursor-pointer transition bg-slate-50/60
             dark:bg-night-panel/50 overflow-hidden relative
             focus-within:border-emerald-600 dark:focus-within:border-emerald-400
             focus-within:ring-2 focus-within:ring-emerald-600/40 dark:focus-within:ring-emerald-400/50">
      <input type="file" accept="image/*" class="sr-only" data-upload="${i}" />
      <img id="preview${i}" class="absolute inset-0 w-full h-full object-cover hidden" alt="" />
      <div id="placeholder${i}" class="text-center">
        <div
          class="${s.main ? 'w-12 h-12 text-xl' : 'w-8 h-8'} mx-auto rounded-full
                 ${TONE_CLASSES[s.tone]} flex items-center justify-center mb-1.5">${icon(s.icon)}</div>
        <div class="${s.main ? 'text-base' : 'text-sm'} font-bold" data-i18n="${s.title}"></div>
        ${s.desc ? `<div class="text-sm text-slate-500 mt-0.5" data-i18n="${s.desc}"></div>` : ''}
      </div>
    </label>
    <button type="button" id="clearBtn${i}" data-action="clear-image" data-idx="${i}" data-i18n-aria-label="removePhoto"
      class="hidden absolute top-2 right-2 w-11 h-11 sm:w-9 sm:h-9 bg-slate-900/70
             hover:bg-rose-600 text-white rounded-full items-center justify-center
             focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400">${icon('x')}</button>
  </div>`;
/** Syncs the unified capture tray (v17) and optional scale-ref / legacy label rows. */
function renderUploadSlots(opts) {
  const hasLegacy = state.images.some(Boolean);
  const hasDraft = typeof hasLocalDraftPhotos === 'function' && hasLocalDraftPhotos();
  if (typeof renderCaptureTray === 'function' && !hasLegacy) {
    renderCaptureTray(opts);
  } else {
    UPLOAD_SLOTS.forEach((s, i) => { if (!s.main) $(`[data-slot="${i}"]`)?.classList?.toggle('hidden', !hasLegacy); });
  }
  const labelRow = $('#labelHintRow');
  if (labelRow) labelRow.classList.toggle('hidden', !hasLegacy);
  if (!hasLegacy && !hasDraft) { const cb = $('#hasNutritionLabel'); if (cb) cb.checked = false; }
  renderRefRow();
}

/** Slider + typed value + −/+ steppers (fine adjustment without dragging; also how phones enter negatives). */
const stepButton = (s, dir) => `<button type="button" data-action="calc-step" data-key="${s.key}" data-dir="${dir}"
  data-i18n-step-dir="${dir > 0 ? 'inc' : 'dec'}" data-i18n-step-label="${s.label}"
  class="w-11 h-11 sm:w-10 sm:h-10 rounded-lg border border-slate-200 dark:border-night-border
         bg-white dark:bg-night-panel hover:bg-slate-100 dark:hover:bg-night-hover
         text-base font-bold leading-none focus-ring"
  aria-label="${esc(t(dir > 0 ? 'stepInc' : 'stepDec', { name: t(s.label) }))}">${dir > 0 ? '+' : '−'}</button>`;
const calcSliderTemplate = s => `
  <div class="flex flex-col gap-1 ${s.wide ? 'sm:col-span-2' : ''}">
    <div class="flex flex-wrap justify-between items-center gap-2 gap-y-1.5 text-xs">
      <label for="calc-num-${s.key}" class="font-bold min-w-0" data-i18n="${s.label}"></label>
      <div class="flex items-center gap-1 shrink-0">
        ${stepButton(s, -1)}
        <input type="text" inputmode="decimal" data-numeric ${s.min < 0 ? 'data-allow-negative' : ''}
          id="calc-num-${s.key}" data-calc="${s.key}" autocomplete="off"
          class="w-[4.5rem] sm:w-16 field px-1.5 py-1 min-h-[44px] sm:min-h-[36px] text-center mono font-bold"
          aria-describedby="calc-range-hint-${s.key}" />
        ${stepButton(s, 1)}
        ${s.unit === 'unitYrs' ? '<span class="mono text-slate-500 w-8" data-i18n="unitYrs"></span>' : `<span class="mono text-slate-500 w-8">${s.unit}</span>`}
      </div>
    </div>
    <input type="range" id="calc-range-${s.key}" data-calc="${s.key}" class="slider"
      min="${s.min}" max="${s.max}" step="${s.step}" data-i18n-aria-label="${s.label}" />
    ${s.key === 'deficit'
      ? '<p id="calc-live-deficit" class="text-sm font-bold text-emerald-700 dark:text-emerald-400" aria-live="polite"></p>'
      : s.key === 'protein_g_kg'
        ? '<p id="calc-live-protein" class="text-xs font-bold text-emerald-700 dark:text-emerald-400 mono" aria-live="polite"></p>'
        : ''}
    <p id="calc-range-hint-${s.key}" class="text-xs text-slate-500 dark:text-slate-400 -mt-1 text-pretty">
      ${s.hint ? `<span data-i18n="${s.hint}"></span> ` : ''}<span class="mono">(${s.min}–${s.max})</span>
    </p>
  </div>`;

const activitySelectTemplate = () => `
  <div class="flex flex-col gap-1.5 justify-center">
    <label for="calc-activity" class="text-xs font-bold" data-i18n="calcActivity"></label>
    <select id="calc-activity" data-calc="activity" class="select-themed bg-white dark:bg-night-panel border border-slate-300 dark:border-night-border">
      ${ACTIVITY_LEVELS.map(a => `<option value="${a.factor}" data-i18n="${a.label}"></option>`).join('')}
    </select>
  </div>`;

const calcModeButton = m => `<button type="button" data-action="calc-mode" data-mode="${m.id}" aria-pressed="false"
  class="seg-pill" data-i18n="${m.label}"></button>`;

function renderStaticTemplates() {
  $('#macroBars').innerHTML = MACROS.map(macroBarTemplate).join('');
  if (typeof renderCaptureTray === 'function') renderCaptureTray();
  else $('#uploadSlots').innerHTML = UPLOAD_SLOTS.map(uploadSlotTemplate).join('');
  const modes = $('#calcModes');
  if (modes) modes.innerHTML = CALC_UI_MODES.map(calcModeButton).join('');
  $('#calcBody').innerHTML = CALC_SLIDERS.body.map(calcSliderTemplate).join('') + activitySelectTemplate();
  $('#calcStrategy').innerHTML = CALC_SLIDERS.strategy.map(calcSliderTemplate).join('');
}

function renderDateChrome(date = selectedDate()) {
  const isToday = date === todayStr();
  $('#todayJumpBtn')?.classList.toggle('hidden', isToday);
  $('#brandLogo')?.classList.toggle('max-[400px]:hidden', !isToday);
  const note = $('#timelineDateNote');
  if (note) {
    note.classList.toggle('hidden', isToday);
    const txt = $('#timelineDateText');
    if (txt) txt.textContent = isToday ? '' : t('viewingDateNote', { d: date.slice(5).replace('-', '/') });
  }
}

function renderAll() {
  const meals = db.meals(), date = selectedDate();
  const dayMeals = meals.filter(m => m.date === date);
  renderDateChrome(date);
  renderDashboard(dayMeals, db.goalsFor(date), date);
  renderTimeline(dayMeals, meals);
  if (state.tab === 'history') renderHistory(meals);
  renderWeight(meals);
  renderFavorites();
  renderRecentMeals(meals);
  renderBanner();
}

function renderDashboard(dayMeals, goals, date) {
  const total = sumNutrients(dayMeals), isToday = date === todayStr();
  $('#dashboardTitle').textContent = isToday ? t('dashToday') : t('dashDate', { d: date.slice(5).replace('-', '/') });
  $('#totalCalDisplay').textContent = fmtNum(total.cal);
  $('#goalCalDisplay').textContent = fmtNum(goals.cal);
  const countKey = isToday
    ? (dayMeals.length === 1 ? 'mealsLoggedOne' : 'mealsLogged')
    : (dayMeals.length === 1 ? 'mealsLoggedDateOne' : 'mealsLoggedDate');
  $('#mealCountDisplay').textContent = t(countKey, { n: dayMeals.length });
  $('#suggestBtn').classList.toggle('hidden', !isToday);      // suggestions are for what is left of today

  // Same rule as the history table (dayStatus): within ±tolerance counts as "near target".
  const remain = goals.cal - total.cal;
  const status = dayStatus(total.cal, goals.cal, dayMeals.length);
  const isOver = status === 'over';
  const remainEl = $('#remainCalDisplay'), badge = $('#calorieStatusBadge');
  remainEl.innerHTML = `${fmtNum(Math.abs(remain))}<span class="text-xl ml-1.5">kcal</span>`;   // the label above says remaining or over
  const label = $('#remainCalLabel');                          // "remaining" vs "over target"
  label.dataset.i18n = remain >= 0 ? 'remainCalLabel' : 'overCalLabel'; label.textContent = t(label.dataset.i18n);
  remainEl.className = `text-5xl sm:text-6xl font-bold leading-none mt-1 mono ${isOver
    ? 'text-amber-700 dark:text-amber-400' : 'text-emerald-600 dark:text-emerald-400'}`;
  const badgeKey = { weightOnly: 'statusNotStarted', onTarget: 'nearBadge', over: 'statusOverTarget', under: 'statusOnTrack' }[status];
  badge.textContent = t(badgeKey);
  const badgeTone = status === 'weightOnly'
    ? 'bg-slate-100 dark:bg-night-panel text-slate-600 dark:text-slate-300 border-slate-200 dark:border-night-border'
    : isOver
      ? 'bg-amber-50 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 border-amber-200/60 dark:border-amber-800/50'
      : 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border-emerald-200/60 dark:border-emerald-800/50';
  badge.className = `text-xs font-bold px-2.5 py-1 rounded-full border ${badgeTone}`;
  const flexEl = $('#flexDayBadge');
  if (flexEl) {
    const showFlex = !!goals.flexTag;
    flexEl.classList.toggle('hidden', !showFlex);
    if (showFlex) {
      flexEl.textContent = goals.flexTag === 'weekend'
        ? t('flexBadgeWeekend', { n: goals.flexDeltaPct })
        : t('flexBadgeWeekday', { n: Math.abs(goals.flexDeltaPct) });
    }
  }

  const ratio = goals.cal > 0 ? Math.min(1, Math.max(0, total.cal / goals.cal)) : 0;
  const bar = $('#calBar');
  bar.style.transform = `scaleX(${ratio.toFixed(4)})`;
  bar.className = `w-full h-full rounded-full origin-left transition-[transform,background-color] duration-500 ${
    isOver ? 'bg-amber-500' : 'bg-slate-900 dark:bg-slate-100'}`;
  renderPlates(dayMeals, date);

  // Percentages are not capped (e.g. 132%). Going over a macro is marked with an amber pill and
  // outline (warning, not error): each bar keeps its own color, and extra protein is often intended.
  MACROS.forEach(m => {
    const val = total[m.field], goal = goals[m.field];
    const pct = goal > 0 ? Math.round((val / goal) * 100) : 0, macroOver = pct > 100;
    const fill = goal > 0 ? Math.min(1, Math.max(0, val / goal)) : 0;
    const pctEl = $('#pct' + m.id), overEl = $('#over' + m.id), prog = $('#prog' + m.id);
    $('#total' + m.id).textContent = fmtNum(val); $('#goal' + m.id).textContent = fmtNum(goal); pctEl.textContent = pct + '%';
    pctEl.className = macroOver ? 'font-bold text-amber-700 dark:text-amber-400' : '';
    overEl.textContent = macroOver ? t('overBy', { n: fmtNum(val - goal) }) : '';
    overEl.classList.toggle('hidden', !macroOver);
    $('#bar' + m.id).style.transform = `scaleX(${fill.toFixed(4)})`;
    prog.classList.toggle('ring-2', macroOver); prog.classList.toggle('ring-amber-400', macroOver); prog.classList.toggle('dark:ring-amber-500', macroOver);
    prog.setAttribute('aria-valuenow', Math.min(100, pct));
    prog.setAttribute('aria-valuetext', `${pct}%`);
  });
}

/** Minimalist celadon rimmed-plate well shown on photo-less plates and while thumbnails load. */
const emptyPlateFace = initial => `
  <span class="absolute inset-2 rounded-full border border-slate-200 dark:border-night-border pointer-events-none" aria-hidden="true"></span>
  <span class="relative text-lg font-bold text-emerald-700 dark:text-emerald-300" aria-hidden="true">${esc(initial)}</span>`;

/** One plate in the day strip: the meal's photo on a round rimmed plate, its time and kcal. Tapping a photo opens it. */
const plateTemplate = m => {
  const kcal = Math.round(num(m.cal)), initial = [...m.name][0] || '', label = `${m.time} ${m.name} ${fmtNum(kcal)} kcal`;
  const rimCls = 'relative w-[84px] h-[84px] rounded-full border-4 border-white dark:border-night-border '
    + 'ring-1 ring-slate-200 dark:ring-night-border bg-slate-50 dark:bg-night-panel '
    + 'flex items-center justify-center overflow-hidden';
  const face = m.photoId
    ? `<button type="button" data-action="view-photos" data-id="${esc(m.id)}" data-plate-photo aria-label="${esc(label)}"
         class="${rimCls} focus-ring">
         ${emptyPlateFace(initial)}
         <span data-photo-thumb="${esc(m.photoId)}" class="hidden absolute inset-0"><img width="84" height="84" class="w-full h-full object-cover" alt="" /></span>
       </button>`
    : `<div class="${rimCls}" role="img" aria-label="${esc(label)}">${emptyPlateFace(initial)}</div>`;
  return `<div class="shrink-0 w-[88px] flex flex-col items-center gap-0.5 snap-start">${face}
    <div class="text-sm text-slate-500 dark:text-slate-400 mt-1">${esc(m.time)}</div>
    <div class="text-lg font-bold leading-tight mono">${fmtNum(kcal)}</div></div>`;
};
const draftPlateTemplate = d => {
  const sub = t(d.total === 1 ? 'plateDraftSubOne' : 'plateDraftSub', { n: d.total });
  return `
  <button type="button" data-action="shoot-meal"
    aria-label="${esc(`${t('plateDraftTitle')} ${sub}`)}"
    class="shrink-0 w-[88px] flex flex-col items-center gap-0.5 snap-end rounded-xl
           focus-ring">
    <span class="relative w-[84px] h-[84px] rounded-full border-2 border-dashed border-emerald-600 dark:border-emerald-400
                 bg-emerald-50/50 dark:bg-emerald-950/30 p-0.5 flex items-center justify-center">
      ${d.leadThumb
        ? `<img src="${esc(d.leadThumb)}" width="76" height="76" alt="" class="w-full h-full rounded-full object-cover" />`
        : icon('camera', 'text-emerald-700 dark:text-emerald-300 text-xl')}
      <span class="absolute -bottom-0.5 -right-0.5 min-w-[22px] h-[22px] px-1.5 rounded-full bg-emerald-700 text-white
                   text-xs font-bold mono inline-flex items-center justify-center">${d.total}</span>
    </span>
    <span class="text-sm font-bold text-emerald-700 dark:text-emerald-300 mt-1">${t('plateDraftTitle')}</span>
    <span class="text-xs text-slate-500 dark:text-night-muted mono">${sub}</span>
  </button>`;
};
const nextPlateTemplate = () => `
  <button type="button" data-action="shoot-meal"
    class="shrink-0 w-[88px] flex flex-col items-center gap-0.5 snap-end rounded-xl
           focus-ring">
    <span class="w-[84px] h-[84px] rounded-full border-2 border-dashed border-emerald-600/80 dark:border-emerald-400/80
                 bg-emerald-50/40 dark:bg-emerald-950/20 text-emerald-700 dark:text-emerald-300
                 flex flex-col items-center justify-center gap-0.5">${icon('camera')}
      <span class="text-sm font-bold">${t('plateNext')}</span></span>
  </button>`;
const plateStripTrack = { date: null, count: -1, draftKey: null };
/** The day strip above the totals: meals in time order, plus a Draft Plate (if local draft exists) or empty Next Plate.
 *  Auto-scrolls to the right end on first load, date switch, new meal, or draft change; preserves manual scroll otherwise. */
function renderPlates(dayMeals, date) {
  const el = $('#plateStrip');
  const prevScroll = el.scrollLeft || 0;
  const plates = [...dayMeals].sort((a, b) => String(a.time).localeCompare(String(b.time))).map(plateTemplate).join('');
  const draft = typeof draftSummary === 'function' ? draftSummary() : null;
  const tail = draft && (date === todayStr() || date === draft.date)
    ? draftPlateTemplate(draft)
    : (date === todayStr() ? nextPlateTemplate() : '');
  const draftKey = draft ? `${draft.date}:${draft.total}` : '';
  const shouldScrollEnd = Boolean(tail) && (
    plateStripTrack.date !== date
    || dayMeals.length > plateStripTrack.count
    || draftKey !== plateStripTrack.draftKey
  );
  plateStripTrack.date = date;
  plateStripTrack.count = dayMeals.length;
  plateStripTrack.draftKey = draftKey;
  el.innerHTML = plates + tail;
  el.classList.toggle('hidden', !el.innerHTML.trim());
  const applyScroll = () => {
    if (shouldScrollEnd) el.scrollLeft = Math.max(0, (el.scrollWidth || 0) - (el.clientWidth || 0));
    else el.scrollLeft = prevScroll;
    if (typeof bindScrollFade === 'function') bindScrollFade(el);
  };
  applyScroll();
  if (shouldScrollEnd && typeof requestAnimationFrame === 'function') requestAnimationFrame(applyScroll);
  // A plate whose photo is gone (expired, or not in the backup) looks and acts like a plate without one.
  photoHooks.decorate(el).then(() => $$('[data-plate-photo]', el).forEach(b => {
    if (!$('[data-photo-thumb]', b).classList.contains('hidden')) return;
    b.removeAttribute('data-action'); b.disabled = true; b.classList.add('cursor-default');
  }));
}

const periodBadge = time => {
  const p = mealPeriod(time);
  return `<span class="${PERIOD_CLASSES[p.tone]} px-2 py-0.5 rounded text-xs font-bold">${t(p.label)}</span>`;
};

const fmtMacro = v => round1(num(v));
/** One food item inside an expanded meal card: name, weight, kcal and P / C / F. */
const mealItemTemplate = it => `
  <div class="bg-slate-50/80 dark:bg-night-panel/60 px-3 py-2 rounded-lg min-w-0">
    <div class="flex items-center justify-between gap-2 min-w-0">
      <span class="min-w-0 [overflow-wrap:anywhere]">${esc(it.name)} <span class="text-slate-500 dark:text-night-muted mono whitespace-nowrap">(${fmtNum(Math.round(it.weight))} g)</span></span>
      <span class="mono text-emerald-700 dark:text-emerald-400 font-bold shrink-0">${fmtNum(Math.round(it.cal))} kcal</span>
    </div>
    <div class="mono text-xs mt-0.5 flex flex-wrap gap-x-2.5 gap-y-0.5">
      <span class="text-rose-600 dark:text-rose-300 whitespace-nowrap">P ${fmtMacro(it.p)} g</span><span
        class="text-amber-700 dark:text-amber-400 whitespace-nowrap">C ${fmtMacro(it.c)} g</span><span class="text-sky-600 dark:text-sky-400 whitespace-nowrap">F ${fmtMacro(it.f)} g</span>
    </div>
  </div>`;

const COMPACT_ITEM_MIN = 6;
/** Returns true when items span at least two distinct course labels. */
function hasMultipleCourses(items) {
  let first = null;
  for (const it of items || []) {
    if (!it?.groupLabel) continue;
    if (first === null) first = it.groupLabel;
    else if (it.groupLabel !== first) return true;
  }
  return false;
}
/** Sums kcal across the contiguous run of items sharing the same course label from `start`. */
function courseRunKcal(items, start, getKcal) {
  const lbl = items[start]?.groupLabel;
  let sum = 0;
  for (let k = start; k < items.length && items[k]?.groupLabel === lbl; k++) sum += getKcal(items[k]);
  return Math.round(sum);
}

/** Thumbnail of a meal's first photo; rendered hidden and shown by photoHooks.decorate() once loaded. */
const mealThumbTemplate = m => !m.photoId ? '' : `
  <button type="button" data-action="view-photos" data-id="${esc(m.id)}" data-photo-thumb="${esc(m.photoId)}"
    class="hidden relative w-14 h-14 shrink-0 rounded-xl overflow-hidden bg-slate-100 dark:bg-night-panel
           border border-slate-200 dark:border-night-border"
    aria-label="${t('photoView')}"><img width="56" height="56" alt="" class="w-full h-full object-cover" />${
      m.angleCount > 1
        ? `<span class="absolute bottom-0.5 right-0.5 px-1 rounded bg-slate-900/80 text-white text-[11px] leading-tight mono font-bold">${m.angleCount}</span>`
        : ''
    }</button>`;

const CHIP_CLASSES = {
  photo: 'text-xs text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/70 px-1.5 py-0.5 rounded border '
    + 'border-emerald-100 dark:border-emerald-800/50',
  quick: 'text-xs text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/70 px-1.5 py-0.5 rounded border '
    + 'border-amber-100 dark:border-amber-800/50',
  demo: 'text-xs font-bold px-1.5 py-0.5 rounded bg-amber-100 dark:bg-amber-950/70 text-amber-800 dark:text-amber-300'
};
/** How the meal was logged: "6 photos" (a button that opens the photos when they were kept), "Description" or "Quick log". */
function mealSourceChip(m) {
  if (m.source === 'text') return `<span class="${CHIP_CLASSES.photo} inline-flex items-center leading-snug">${icon('pencil', 'mr-0.5')}${t('textBadge')}</span>`;
  if (m.angleCount === 0) return `<span class="${CHIP_CLASSES.quick} inline-flex items-center leading-snug">${icon('star', 'mr-0.5')}${t('quickBadge')}</span>`;
  const label = `${icon('camera', 'mr-0.5')}${m.angleCount === 1 ? t('photoCountOne') : t('photoCountShort', { n: m.angleCount })}`;
  return m.photoId
    ? `<button type="button" data-action="view-photos" data-id="${esc(m.id)}" title="${t('photoView')}"
         class="${CHIP_CLASSES.photo} relative inline-flex items-center leading-snug
                hover:bg-emerald-100/80 dark:hover:bg-emerald-900/60 transition-colors
                after:content-[''] after:absolute after:-inset-y-2 after:-inset-x-1">${label}</button>`
    : `<span class="${CHIP_CLASSES.photo} inline-flex items-center leading-snug">${label}</span>`;
}

function mealItemsGridHtml(items) {
  const showCourses = hasMultipleCourses(items);
  return items.map((it, i) => {
    const head = showCourses && it.groupLabel && (i === 0 || items[i - 1].groupLabel !== it.groupLabel)
      ? `<div class="sm:col-span-2 pt-1.5 first:pt-0 text-xs font-bold text-emerald-800 dark:text-emerald-300">${
          esc(t('resCourseSub', { label: it.groupLabel, cal: fmtNum(courseRunKcal(items, i, x => num(x.cal))) }))
        }</div>`
      : '';
    return head + mealItemTemplate(it);
  }).join('');
}

function mealCardTemplate(m, isFavorite) {
  const macroPills = `
    <span class="flex flex-wrap gap-1.5 text-xs mono">
      <span class="bg-rose-50 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300 px-2 py-0.5 rounded font-bold whitespace-nowrap">P ${m.p} g</span>
      <span class="bg-amber-50 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300 px-2 py-0.5 rounded font-bold whitespace-nowrap">C ${m.c} g</span>
      <span class="bg-sky-50 dark:bg-sky-950/60 text-sky-700 dark:text-sky-300 px-2 py-0.5 rounded font-bold whitespace-nowrap">F ${m.f} g</span>
    </span>`;
  const footer = m.items.length ? `
    <details class="pt-1">
      <summary class="flex flex-wrap items-center justify-between gap-2">
        ${macroPills}
        <span class="text-xs text-slate-500 flex items-center gap-1 whitespace-nowrap">
          ${t('ingredients', { n: m.items.length })}
          ${icon('chevron-down', 'text-xs chev transition-transform')}
        </span>
      </summary>
      <div class="grid grid-cols-1 sm:grid-cols-2 gap-2 text-sm mt-3 pt-2 border-t border-dashed border-slate-200 dark:border-night-border">
        ${mealItemsGridHtml(m.items)}
      </div>
    </details>` : `<div class="pt-1 flex flex-wrap items-center justify-between gap-2">${macroPills}</div>`;
  return `
  <article class="meal-swipe" data-meal-id="${esc(m.id)}">
    <div class="meal-swipe-fg bg-white dark:bg-night-card py-4">
      <div class="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-2 mb-2">
        <div class="flex items-start gap-3 min-w-0 flex-1">
          ${mealThumbTemplate(m)}
          <div class="min-w-0 flex-1 space-y-1">
            <div class="flex flex-wrap items-center gap-1.5">
              <span class="mono text-sm font-bold leading-snug">${esc(m.time)}</span>${periodBadge(m.time)}
              ${mealSourceChip(m)}
              ${m.demo ? `<span class="${CHIP_CLASSES.demo}">${t('demoBadge')}</span>` : ''}
            </div>
            <h3 class="font-bold text-base leading-snug min-w-0 [overflow-wrap:anywhere]">${esc(m.name)}</h3>
          </div>
        </div>
        <div class="flex items-center justify-between sm:justify-end gap-1 shrink-0 pt-0.5 sm:pt-0">
          <span class="mono font-bold text-emerald-700 dark:text-emerald-400 text-base sm:mr-1 whitespace-nowrap">${fmtNum(m.cal)} <span class="text-xs">kcal</span></span>
          <div class="flex items-center gap-1 -mr-1 sm:mr-0">
            <button type="button" data-action="fav-meal" data-id="${esc(m.id)}"
              class="w-11 h-11 sm:w-10 sm:h-10 inline-flex items-center justify-center rounded-lg
                     hover:bg-slate-100 dark:hover:bg-night-hover
                     focus-ring
                     ${isFavorite ? 'text-amber-500 dark:text-amber-400' : 'text-slate-400 hover:text-amber-600 dark:hover:text-amber-400'}"
              aria-pressed="${isFavorite}" title="${t('favToggle')}" aria-label="${t('favToggle')}">
              <svg class="icon text-lg" ${isFavorite ? 'style="fill:currentColor"' : ''} aria-hidden="true"><use href="#i-star"/></svg>
            </button>
            <button type="button" data-action="share-meal" data-id="${esc(m.id)}"
              class="w-11 h-11 sm:w-10 sm:h-10 inline-flex items-center justify-center rounded-lg
                     hover:bg-slate-100 dark:hover:bg-night-hover text-slate-400
                     hover:text-emerald-600 dark:hover:text-emerald-400
                     focus-ring"
              title="${t('shareMeal')}" aria-label="${t('shareMeal')}">${icon('share', 'text-lg')}</button>
            <button type="button" data-action="swipe-toggle" data-id="${esc(m.id)}" aria-expanded="false"
              class="meal-swipe-more w-11 h-11 sm:w-10 sm:h-10 items-center justify-center rounded-lg
                     hover:bg-slate-100 dark:hover:bg-night-hover text-slate-400
                     hover:text-emerald-600 dark:hover:text-emerald-400
                     focus-ring"
              title="${t('mealMoreActions')}" aria-label="${t('mealMoreActions')}">${icon('dots', 'text-lg')}</button>
          </div>
        </div>
      </div>
      ${m.reasoning ? `<p class="text-sm text-slate-500 dark:text-slate-400 mb-2 leading-relaxed text-pretty [overflow-wrap:anywhere]">${esc(m.reasoning)}</p>` : ''}
      ${footer}
    </div>
    <div class="meal-swipe-actions" role="group" aria-label="${esc(t('mealMoreActions'))}">
      <button type="button" data-action="log-again" data-id="${esc(m.id)}"
        class="meal-swipe-btn bg-emerald-600 hover:bg-emerald-700
               focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-white">
        ${icon('plus', 'text-base')}<span>${t('swipeLogToday')}</span>
      </button>
      <button type="button" data-action="edit-meal" data-id="${esc(m.id)}"
        class="meal-swipe-btn bg-slate-600 dark:bg-slate-500 hover:bg-slate-700 dark:hover:bg-slate-400
               focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-white">
        ${icon('pencil', 'text-base')}<span>${t('swipeEdit')}</span>
      </button>
      <button type="button" data-action="delete-meal" data-id="${esc(m.id)}"
        class="meal-swipe-btn bg-rose-600 hover:bg-rose-700
               focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-white">
        ${icon('trash', 'text-base')}<span>${t('delete')}</span>
      </button>
    </div>
  </article>`;
}

const emptyPlateIllustration = () => `
  <svg viewBox="0 0 80 80" class="w-16 h-16 mx-auto mb-3 text-slate-300 dark:text-night-border" fill="none" aria-hidden="true">
    <circle cx="40" cy="40" r="34" class="fill-slate-50 dark:fill-night-panel" stroke="currentColor" stroke-width="2"/>
    <circle cx="40" cy="40" r="24" stroke="currentColor" stroke-width="1.5" stroke-dasharray="4 3"/>
    <path d="M27 32a15 15 0 0 1 13-7" class="stroke-emerald-600/60 dark:stroke-emerald-400/60" stroke-width="1.75" stroke-linecap="round"/>
  </svg>`;

function renderTimeline(dayMeals, allMeals = null) {
  const el = $('#timeline');
  if (typeof closeOpenSwipeCard === 'function') closeOpenSwipeCard();
  if (!dayMeals.length) {
    const prev = yesterdayMealsFor(allMeals || db.meals(), selectedDate());
    const copyBtn = prev.length ? `<div class="mt-4">
      <button type="button" data-action="copy-yesterday"
        class="btn btn-outline border-emerald-300 dark:border-emerald-700/70 bg-emerald-50/70
               dark:bg-emerald-950/35 text-emerald-800 dark:text-emerald-300
               hover:bg-emerald-100/70 dark:hover:bg-emerald-950/60 text-sm px-4 py-2">
        ${icon('rotate-ccw')}<span>${esc(t(prev.length === 1 ? 'copyYesterdayBtnOne' : 'copyYesterdayBtn', { n: prev.length }))}</span>
      </button></div>` : '';
    el.innerHTML = `<div class="text-center py-10 text-slate-500 dark:text-night-muted">${emptyPlateIllustration()}
      <div class="text-base font-bold text-slate-700 dark:text-slate-200">${t('noMeals')}</div>
      <p class="text-sm mt-1 text-pretty">${t('noMealsHint')}</p>${copyBtn}</div>`;
    return;
  }
  const favIds = new Set(db.favs().map(f => f.id));               // ★ = the meal is linked to an existing favorite
  const expanded = new Set($$('#timeline details[open]').map(d => d.closest('article').dataset.mealId));   // keep expanded cards expanded
  el.innerHTML = [...dayMeals].sort((a, b) => a.time.localeCompare(b.time)).map(m => mealCardTemplate(m, !!m.favId && favIds.has(m.favId))).join('');
  photoHooks.decorate(el);
  $$('#timeline article').forEach(a => {
    if (!expanded.has(a.dataset.mealId)) return;
    const det = $('details', a);
    if (det) det.open = true;
  });
  const blocked = (typeof onboardingOpen === 'function' && onboardingOpen()) || (typeof modal !== 'undefined' && modal.top());
  if (!blocked && !store.has(STORAGE_KEYS.hintSwipe) && !prefersReducedMotion()) {
    const firstFg = $('#timeline .meal-swipe-fg');
    if (firstFg) {
      store.setStr(STORAGE_KEYS.hintSwipe, '1');
      setTimeout(() => {
        if (!firstFg.isConnected || firstFg.closest('.meal-swipe')?.classList.contains('is-swiped')) return;
        firstFg.style.transform = 'translate3d(-34px, 0, 0)';
        setTimeout(() => {
          if (firstFg.isConnected && !firstFg.closest('.meal-swipe')?.classList.contains('is-swiped')) {
            firstFg.style.transform = '';
          }
        }, 460);
      }, 550);
    }
  }
}

/** True when Adaptive TDEE has an actionable suggestion and at least 7 days passed since the last check-in. */
function adaptiveCheckinDue(res, today = todayStr()) {
  if (!res || res.status !== 'ready' || !res.needsAdjustment) return false;
  const last = store.get(STORAGE_KEYS.reminders, {}).adaptiveCheckinAt || '';
  return !DATE_RE.test(last) || daysBetween(last, today) >= 7;
}

function adaptiveCheckinCardHtml(res) {
  const insight = t('adaptiveInsight', {
    implied: fmtNum(res.impliedTdee), cur: fmtNum(res.currentTdee),
    nextTdee: fmtNum(res.recommendedTdee), next: fmtNum(res.recommendedTarget)
  });
  return `<div class="panel bg-emerald-50/70 dark:bg-emerald-950/35 border-emerald-200/80 dark:border-emerald-800/60 p-4 space-y-2.5">
    <div class="text-sm font-bold text-emerald-900 dark:text-emerald-200">${esc(t('adaptiveCardTitle'))}</div>
    <p class="text-sm text-slate-700 dark:text-slate-200 text-pretty">${esc(insight)}</p>
    <p class="text-xs text-slate-500 dark:text-slate-400 mono">${esc(t('adaptiveMetaLine', {
    d: res.spanDays, f: res.validFoodDays, avg: fmtNum(res.avgIntake)
  }))}</p>
    <div class="flex flex-wrap gap-2 pt-0.5">
      <button type="button" data-action="adaptive-apply" class="btn btn-primary text-xs px-3.5 py-2">${esc(t('adaptiveApplyBtn'))}</button>
      <button type="button" data-action="adaptive-dismiss" class="btn btn-soft text-xs px-3.5 py-2">${esc(t('adaptiveDismissBtn'))}</button>
    </div>
  </div>`;
}

function renderAdaptiveBox(el, res, { showCard = true, showProgress = false, hasRealData = false } = {}) {
  if (!el) return;
  if (showCard && adaptiveCheckinDue(res)) {
    el.innerHTML = adaptiveCheckinCardHtml(res);
    el.classList.remove('hidden');
  } else if (showProgress && res?.status === 'paused' && hasRealData) {
    el.innerHTML = `<p class="text-xs text-slate-500 dark:text-slate-400 mono text-pretty">${esc(t('adaptivePausedNote', {
      f: res.validFoodDays, mf: res.minFoodDays, w: res.weighIns, mw: res.minWeighIns
    }))}</p>`;
    el.classList.remove('hidden');
  } else {
    el.innerHTML = '';
    el.classList.add('hidden');
  }
}

function weeklySummaryCardHtml(sum) {
  const shortD = d => d.slice(5).replace('-', '/');
  const range = `${shortD(sum.weekStart)}–${shortD(sum.weekEnd)}`;
  const remText = sum.weekRemainingBudget >= 0
    ? t('weeklyRemain', { n: fmtNum(sum.weekRemainingBudget) })
    : t('weeklyOver', { n: fmtNum(-sum.weekRemainingBudget) });
  const balText = sum.weekLoggedDays > 0
    ? (Math.abs(sum.weekBalanceSoFar) <= CONFIG.ui.onTargetToleranceKcal
      ? t('weeklyBalOnTrack', { d: sum.weekLoggedDays })
      : sum.weekBalanceSoFar > 0
        ? t('weeklyBalUnder', { d: sum.weekLoggedDays, n: fmtNum(sum.weekBalanceSoFar) })
        : t('weeklyBalOver', { d: sum.weekLoggedDays, n: fmtNum(-sum.weekBalanceSoFar) }))
    : '';
  const overCls = sum.weekRemainingBudget < 0 ? 'text-amber-700 dark:text-amber-400' : 'text-emerald-700 dark:text-emerald-400';
  return `<div class="panel bg-emerald-50/50 dark:bg-night-panel border-emerald-200/70 dark:border-night-border p-4 space-y-2.5">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <div class="text-sm font-bold text-slate-900 dark:text-slate-100">${esc(t('weeklySummaryTitle'))}</div>
      <span class="text-xs font-bold px-2.5 py-0.5 rounded-full bg-emerald-100/80 dark:bg-emerald-950/70
                   text-emerald-800 dark:text-emerald-300 mono">${esc(t('weeklyConsistency', { n: sum.daysLogged }))}</span>
    </div>
    <div class="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm">
      <div class="space-y-0.5">
        <div class="text-xs text-slate-500 dark:text-slate-400">${esc(t('weeklyAvgHeading'))}</div>
        ${sum.daysLogged > 0
    ? `<div class="font-bold mono">${esc(t('weeklyAvgCal', { cal: fmtNum(sum.avgCal), goal: fmtNum(sum.avgGoalCal) }))}</div>
       <div class="text-xs text-slate-500 dark:text-slate-400 mono">P ${sum.avgP} g · C ${sum.avgC} g · F ${sum.avgF} g</div>`
    : `<div class="text-xs text-slate-500 dark:text-slate-400">${esc(t('weeklyNoRecent'))}</div>`}
      </div>
      <div class="space-y-0.5">
        <div class="text-xs text-slate-500 dark:text-slate-400">${esc(t('weeklyBudgetHeading', { range }))}</div>
        <div class="font-bold mono">${fmtNum(sum.weekEatenCal)} <span class="text-xs font-normal text-slate-500">/ ${fmtNum(sum.weekTotalBudget)} kcal</span></div>
        <div class="text-xs mono ${overCls}">${esc(remText)}${balText ? ` · ${esc(balText)}` : ''}</div>
      </div>
    </div>
  </div>`;
}

/** One row per day, each measured against the goals in force that day. */
function renderHistory(meals) {
  const history = db.goalHistory(), current = db.goals(), prof = db.calcProfile(), weights = db.weights();
  const goalForDay = date => goalsForWeekday(goalsOn(history, date) || current, date, prof);
  renderAdaptiveBox($('#historyAdaptiveCard'), estimateAdaptiveTdee(meals, weights, prof, todayStr()));
  const sumEl = $('#weeklySummary');
  if (sumEl) {
    if (meals.some(m => !m.demo)) {
      sumEl.innerHTML = weeklySummaryCardHtml(weeklySummary(meals, goalForDay, todayStr()));
      sumEl.classList.remove('hidden');
    } else {
      sumEl.innerHTML = '';
      sumEl.classList.add('hidden');
    }
  }
  const days = {}, weightByDate = {};
  const blank = () => ({ n: 0, cal: 0, p: 0, c: 0, f: 0 });
  weights.forEach(w => { weightByDate[w.date] = w.weight; days[w.date] ??= blank(); });
  meals.forEach(m => { const d = (days[m.date] ??= blank()); d.n++; d.cal += m.cal; d.p += m.p; d.c += m.c; d.f += m.f; });

  const dates = Object.keys(days).sort().reverse(), body = $('#historyBody');
  if (!body) return;
  if (!dates.length) { body.innerHTML = `<div class="py-6 text-center text-slate-500 text-sm">${t('noHistory')}</div>`; return; }
  body.innerHTML = dates.map(date => {
    const goals = goalForDay(date);
    const d = days[date], diff = d.cal - goals.cal, status = dayStatus(d.cal, goals.cal, d.n);
    const label = { weightOnly: t('weightOnly'), onTarget: t('onTarget'),
      over: `+${fmtNum(diff)} kcal`, under: `−${fmtNum(Math.abs(diff))} kcal` }[status];
    const w = weightByDate[date];
    return `<button type="button" data-action="jump-date" data-date="${date}"
      class="history-row w-full text-left py-3 px-1 flex items-center gap-2 sm:gap-3 rounded-lg
             hover:bg-slate-50 dark:hover:bg-night-panel/50 transition-colors focus-ring">
      <div class="w-12 sm:w-14 shrink-0">
        <div class="font-bold mono">${date.slice(5).replace('-', '/')}</div>
        <div class="text-xs text-slate-500">${t(d.n === 1 ? 'mealsNOne' : 'mealsN', { n: d.n })}</div>
      </div>
      <div class="flex-1 min-w-0">
        <div class="mono font-bold text-sm sm:text-base flex flex-wrap items-baseline gap-x-1">
          ${d.n ? `<span>${fmtNum(d.cal)}</span><span class="text-xs text-slate-500 font-normal">/ ${fmtNum(goals.cal)} kcal</span>` : '--'}
        </div>
        <div class="text-xs text-slate-500 mono flex flex-wrap items-center gap-x-2.5 gap-y-0.5">${
          d.n ? `<span>${[`P ${d.p} g`, `C ${d.c} g`, `F ${d.f} g`].map(x => `<span class="whitespace-nowrap">${x}</span>`).join(' · ')}</span>` : ''
        }${w ? `<span class="whitespace-nowrap text-slate-600 dark:text-slate-300">${w.toFixed(1)} kg</span>` : ''}</div>
      </div>
      <span class="${DAY_STATUS_CLASSES[status]} shrink-0">${label}</span>
      ${icon('chevron-right', 'text-slate-400')}
    </button>`;
  }).join('');
}

const FAV_HALF_CLS = {
  on: 'inline-flex items-center gap-1 px-2.5 py-1 min-h-[44px] sm:min-h-[36px] rounded-full border text-xs font-bold mono shrink-0 '
    + 'bg-emerald-600 border-emerald-600 text-white transition-colors focus-visible:outline-none focus-visible:ring-2 '
    + 'focus-visible:ring-emerald-600 dark:focus-visible:ring-emerald-400',
  off: 'inline-flex items-center gap-1 px-2.5 py-1 min-h-[44px] sm:min-h-[36px] rounded-full border text-xs mono shrink-0 '
    + 'border-slate-200 dark:border-night-border bg-white dark:bg-night-panel text-slate-600 dark:text-slate-300 '
    + 'hover:border-emerald-400 transition-colors focus-visible:outline-none focus-visible:ring-2 '
    + 'focus-visible:ring-emerald-600 dark:focus-visible:ring-emerald-400'
};

const FAV_COLLAPSE_LIMIT = 5;
function renderFavorites() {
  const favs = db.favs(), half = !!state.favHalf, mult = half ? 0.5 : 1;
  const toggle = $('#favHalfToggle'), label = $('#favHalfLabel');
  if (toggle) {
    toggle.setAttribute('aria-pressed', String(half));
    toggle.className = FAV_HALF_CLS[half ? 'on' : 'off'];
    toggle.classList.toggle('hidden', favs.length === 0);
  }
  if (label) {
    label.dataset.i18n = half ? 'favHalfOn' : 'favHalfMode';
    label.textContent = t(label.dataset.i18n);
  }
  const list = $('#favoritesList');
  if (!list) return;
  if (favs.length <= FAV_COLLAPSE_LIMIT) state.favsExpanded = false;
  if (favs.length === 0) {
    list.innerHTML = `<span class="text-xs text-slate-500">${t('favEmptyHint')}</span>`;
    return;
  }
  const visible = state.favsExpanded ? favs : favs.slice(0, FAV_COLLAPSE_LIMIT);
  const chips = visible.map((f, i) => `
    <button type="button" data-action="quick-log" data-idx="${i}" title="${esc(t('favTitle'))}"
      class="fav-chip btn btn-soft px-3 py-2 max-w-full text-left">${icon('plus', 'text-emerald-600 dark:text-emerald-400')}
      <span class="min-w-0 [overflow-wrap:anywhere]">${esc(f.name)}</span>
      <span class="mono text-emerald-700 dark:text-emerald-400 font-bold ml-1 shrink-0 whitespace-nowrap">${half ? '½ · ' : ''}${fmtNum(Math.round(f.cal * mult))} kcal</span></button>`).join('');
  const moreBtn = favs.length > FAV_COLLAPSE_LIMIT ? `
    <button type="button" data-action="fav-expand-toggle" aria-expanded="${Boolean(state.favsExpanded)}"
      class="btn btn-outline px-3 py-2 text-xs font-bold text-emerald-700 dark:text-emerald-400 border-dashed">
      <span>${esc(state.favsExpanded ? t('favShowLess') : t('favShowAll', { n: favs.length }))}</span>
    </button>` : '';
  list.innerHTML = chips + moreBtn;
}

/** Compact horizontal chip strip for recent non-favorite meals (hidden when empty). */
function renderRecentMeals(meals = db.meals()) {
  const bar = $('#recentMealsBar'), list = $('#recentMealsList');
  if (!bar || !list) return;
  const recent = recentUniqueMeals(meals, db.favs(), todayStr(), 7, 6);
  bar.classList.toggle('hidden', !recent.length || state.tab !== 'today');
  list.innerHTML = recent.map(m => `
    <button type="button" data-action="quick-log-recent" data-id="${esc(m.id)}"
      class="btn btn-outline shrink-0 px-3 py-1.5 text-xs max-w-[220px] text-left">
      ${icon('plus', 'text-emerald-600 dark:text-emerald-400 shrink-0')}
      <span class="truncate min-w-0">${esc(m.name)}</span>
      <span class="mono text-emerald-700 dark:text-emerald-400 font-bold shrink-0 whitespace-nowrap">${fmtNum(Math.round(m.cal))} kcal</span>
    </button>`).join('');
  if (recent.length && typeof bindScrollFade === 'function') bindScrollFade(list);
}

function renderFavManage() {
  const favs = db.favs();
  $('#favManageList').innerHTML = favs.length ? favs.map((f, i) => `
    <div class="flex items-center justify-between gap-2 py-2.5 first:pt-1 last:pb-0 text-xs">
      <div class="min-w-0 flex-1">
        <div class="font-bold text-sm [overflow-wrap:anywhere]">${esc(f.name)}</div>
        <div class="text-xs text-slate-500 dark:text-night-muted mono flex flex-wrap items-center gap-x-2.5 gap-y-0.5">${[
          `${fmtNum(Math.round(f.cal))} kcal`, `P ${f.p} g`, `C ${f.c} g`, `F ${f.f} g`
        ].map(x => `<span class="whitespace-nowrap">${x}</span>`).join('')}</div>
      </div>
      <span class="flex shrink-0">
        <button type="button" data-action="edit-fav" data-idx="${i}"
          class="w-11 h-11 sm:w-10 sm:h-10 inline-flex items-center justify-center text-slate-400
                 hover:text-emerald-600 dark:hover:text-emerald-400 rounded-lg"
          aria-label="${t('mealEdit')}">${icon('pencil')}</button>
        <button type="button" data-action="remove-fav" data-idx="${i}"
          class="w-11 h-11 sm:w-10 sm:h-10 inline-flex items-center justify-center text-slate-400
                 hover:text-rose-600 dark:hover:text-rose-400 rounded-lg"
          aria-label="${t('delete')}">${icon('trash')}</button>
      </span>
    </div>`).join('') : `<div class="text-xs text-slate-500 text-center py-2">${t('noFav')}</div>`;
}

/* Weight/waist/calculator views live in js/goals-ui.js; analysis & meal-editor views live in js/editor.js. */

/* Job cards: one renderer per status keeps adding a new status a local change. */
const jobButton = (action, id, labelKey, cls = 'btn-soft') => `<button type="button" data-action="${action}" data-id="${esc(id)}"
  class="btn ${cls} text-xs px-2.5 py-1.5"><span data-i18n="${labelKey}">${t(labelKey)}</span></button>`;
const elapsedSeconds = job => Math.round((Date.now() - job.startedAt) / 1000);
const jobFailedView = j => ({
  body: `
    <div class="text-sm font-bold text-rose-600 dark:text-rose-300">${esc(j.error || '')}</div>
    <div class="text-xs text-slate-500 mono">${esc(j.date)} ${esc(j.time)}</div>`,
  actions: jobButton('job-retry', j.id, 'jobRetry', 'btn-primary') + jobButton('job-dismiss', j.id, 'jobDismiss')
});
/** Claude build, precise mode: which of the two steps is running. */
const jobStageKey = j => (IS_CLAUDE && j.mode === 'precise' ? (j.stage === 2 ? 'claudeStage2' : 'claudeStage1') : 'jobRunning');
/** Calm live subtitle for running job cards: shows batch course, fallback model switch or Stage 2 cross-check. */
function jobStatusText(j) {
  if (IS_CLAUDE) return t('claudeKeepOpen', { range: t(/opus/.test(j.model || '') ? 'claudeTimeOpus' : 'claudeTimeDefault') });
  const st = j?.liveStatus;
  let base = t('jobKeepOpen');
  if (st?.phase === 'fallback' && st.model) base = t('jobFallbackStatus', { m: shortModel(st.model) });
  else if (st?.phase === 'stage2' && st.model) base = t('jobStage2Status', { m: shortModel(st.model) });
  if (st?.batchTotal > 1 && st?.batchCur) return t('jobBatchSub', { cur: st.batchCur, total: st.batchTotal, sub: base });
  return base;
}
function updateJobStatusEl(id, job) {
  const el = $$('[data-job-status]').find(n => n.dataset.jobStatus === id);
  if (el && job) el.textContent = jobStatusText(job);
}
const runningJobTitle = j => (j.batchProgress?.total > 1
  ? t('jobBatchRunning', { cur: j.batchProgress.cur, total: j.batchProgress.total }) : t(jobStageKey(j)));
const JOB_VIEWS = {
  queued: j => ({
    body: `
      <div class="flex flex-wrap items-center gap-1.5 text-sm font-bold">
        <span class="inline-flex items-center gap-1 text-xs font-bold px-2 py-0.5 rounded-full
                     bg-amber-100 dark:bg-amber-950/70 text-amber-800 dark:text-amber-300">
          ${icon('wifi-off', 'text-xs')}${t('jobOfflineQueued')}
        </span>
        ${j.note ? `<span class="truncate min-w-0 text-slate-700 dark:text-slate-200 font-normal">${esc(j.note)}</span>` : ''}
      </div>
      <div class="text-xs text-slate-500 dark:text-slate-400 mono mt-0.5">${esc(j.date)} ${esc(j.time)}</div>`,
    actions: jobButton('job-retry', j.id, 'jobAnalyzeNow', 'btn-primary') + jobButton('job-dismiss', j.id, 'jobDismiss')
  }),
  running: j => ({
    body: `
      <div class="flex items-center gap-1.5 text-sm font-bold">
        ${icon('loader', 'animate-spin text-emerald-600 dark:text-emerald-400')}
        <span>${runningJobTitle(j)}</span>
        <span class="mono text-slate-500 font-normal" data-elapsed="${esc(j.id)}" aria-live="off">${elapsedSeconds(j)}s</span>
      </div>
      <div class="text-xs text-slate-600 dark:text-night-muted leading-snug break-words text-pretty mt-0.5"
        data-job-status="${esc(j.id)}" role="status" aria-live="polite">${esc(jobStatusText(j))}</div>
      <div class="${elapsedSeconds(j) > CONFIG.claude.slowSeconds && IS_CLAUDE ? '' : 'hidden'} text-xs text-amber-700 dark:text-amber-400 mt-0.5"
        data-slow="${esc(j.id)}">${t('claudeSlow')}</div>`,
    actions: jobButton('job-cancel', j.id, 'jobCancel')
  }),
  done: j => ({
    body: `
      <div class="text-sm font-bold">${esc(j.result.name)}</div>
      <div class="text-xs text-slate-500">
        ${fmtNum(roundedTotals(j.result.items).cal)} kcal · ${esc(j.time)}${j.result.isDemo ? ` · ${t('demoBadge')}` : ''}
      </div>${IS_CLAUDE ? `<div class="text-xs text-amber-700 dark:text-amber-400">${t('claudeUnsaved')}</div>` : ''}`,
    actions: jobButton('job-open', j.id, 'jobOpen', 'btn-primary') + jobButton('job-dismiss', j.id, 'jobDismiss')
  }),
  error: jobFailedView,
  cancelled: jobFailedView,
  interrupted: jobFailedView
};

function renderJobs() {
  const panel = $('#jobsPanel'); if (!panel) return;
  const openId = state.analysis?.jobId;
  const visible = state.jobs.filter(j => !(j.status === 'done' && openId && j.id === openId));
  panel.innerHTML = visible.map(j => {
    const { body, actions } = (JOB_VIEWS[j.status] || jobFailedView)(j);
    const src = j.images?.[0] || j.thumb;
    const thumb = src
      ? `<img src="${esc(src)}" width="48" height="48" alt="" class="w-12 h-12 rounded-lg object-cover shrink-0" />`
      : '<div class="w-12 h-12 rounded-lg bg-slate-200 dark:bg-night-track shrink-0"></div>';
    return `
      <div class="bg-slate-50 dark:bg-night-panel rounded-xl p-3 flex flex-wrap items-center gap-3">
        ${thumb}
        <div class="min-w-0 flex-1 basis-40">${body}</div>
        <div class="flex gap-2 ml-auto">${actions}</div>
      </div>`;
  }).join('');
}
/** Cheap per-second refresh of the "elapsed" counters; avoids re-rendering the cards. */
function tickJobTimers() {
  $$('[data-elapsed]').forEach(el => {
    const job = state.jobs.find(j => j.id === el.dataset.elapsed);
    if (job) el.textContent = elapsedSeconds(job) + 's';
  });
  if (IS_CLAUDE) {
    $$('[data-slow]').forEach(el => {
      const job = state.jobs.find(j => j.id === el.dataset.slow);
      if (job) el.classList.toggle('hidden', elapsedSeconds(job) <= CONFIG.claude.slowSeconds);
    });
  }
}

/** Shows the subtle offline pill only on the standard PWA build when navigator.onLine is false. */
function renderOfflineBadge() {
  const badge = $('#offlineBadge');
  if (badge) badge.classList.toggle('hidden', IS_CLAUDE || !isOffline());
}

const VOICE_BTN_CLS = {
  idle: 'btn btn-outline px-3 py-2.5 min-h-[44px] min-w-[44px] shrink-0 rounded-xl '
    + 'text-slate-600 dark:text-slate-300 hover:text-emerald-700 dark:hover:text-emerald-400',
  recording: 'btn px-3 py-2.5 min-h-[44px] min-w-[44px] shrink-0 rounded-xl border '
    + 'border-rose-500 dark:border-rose-400 bg-rose-50 dark:bg-rose-950/60 '
    + 'text-rose-700 dark:text-rose-300 ring-2 ring-rose-500/25 dark:ring-rose-400/30',
  transcribing: 'btn btn-soft px-3 py-2.5 min-h-[44px] min-w-[44px] shrink-0 rounded-xl '
    + 'text-emerald-700 dark:text-emerald-300'
};

/** Updates #voiceNoteBtn visibility, icon, calm active ring, live elapsed timer and aria attributes. */
function renderVoiceButton() {
  const btn = $('#voiceNoteBtn'); if (!btn) return;
  const supported = typeof voiceSupport === 'function' ? voiceSupport() !== 'none' : false;
  btn.classList.toggle('hidden', !supported);
  if (!supported) return;
  const status = state.voice?.status || 'idle';
  const starting = Boolean(typeof voiceCtrl !== 'undefined' && voiceCtrl.starting && status === 'idle');
  const ic = $('#voiceNoteIcon'), txt = $('#voiceNoteText');
  const labelKey = status === 'recording' ? 'voiceStop' : status === 'transcribing' ? 'voiceCancel' : 'voiceStart';
  btn.disabled = starting;
  btn.setAttribute('aria-pressed', String(status === 'recording'));
  btn.setAttribute('aria-label', t(labelKey));
  btn.title = t(labelKey);
  btn.className = VOICE_BTN_CLS[status] || VOICE_BTN_CLS.idle;
  ic?.querySelector?.('use')?.setAttribute?.('href', status === 'recording' ? '#i-square' : status === 'transcribing' ? '#i-loader' : '#i-mic');
  ic?.classList?.toggle('animate-spin', status === 'transcribing');
  if (txt) {
    const showText = status === 'recording' || status === 'transcribing';
    txt.textContent = status === 'recording'
      ? t('voiceRecording', { t: formatVoiceTimer(Date.now() - (state.voice.startedAt || Date.now())) })
      : status === 'transcribing' ? t('voiceTranscribing') : '';
    txt.classList.toggle('hidden', !showText);
  }
}

/** Key status: an amber dot on the ⋯ button when no key is set, plus a word in the menu. */
const updateApiDot = () => {
  const hasKey = db.apiKey().length > 5;
  $('#apiStatusDot').className = `absolute top-1.5 right-1.5 w-2 h-2 rounded-full ${hasKey ? 'hidden' : 'bg-amber-500'}`;
  $('#apiStatusText').textContent = t(hasKey ? 'keySet' : 'keyNotSet');
  $('#apiStatusText').className = `ml-auto text-xs ${hasKey ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-700 dark:text-amber-400'}`;
};
const appMenu = {
  isOpen: () => !!$('#appMenu') && !$('#appMenu').classList.contains('hidden'),
  items: () => {
    const menu = $('#appMenu');
    return menu ? $$('[role="menuitem"]', menu).filter(el => !el.disabled && !el.classList?.contains('hidden')) : [];
  },
  set(open, { focus = null, restoreFocus = false, fromBack = false } = {}) {
    const menu = $('#appMenu'), btn = $('#menuBtn');
    if (!menu) return;
    const wasOpen = appMenu.isOpen();
    if (open && typeof closeOpenFoodSearch === 'function') closeOpenFoodSearch();
    menu.classList.toggle('hidden', !open);
    btn?.setAttribute('aria-expanded', String(open));
    if (!wasOpen && open && typeof overlayBack !== 'undefined') overlayBack.push('menu');
    else if (wasOpen && !open && !fromBack && typeof overlayBack !== 'undefined') overlayBack.popOne();
    if (open && focus) {
      const list = appMenu.items();
      (focus === 'last' ? list.at(-1) : list[0])?.focus?.();
    } else if (!open && restoreFocus) {
      btn?.focus?.();
    }
  },
  handleKeydown(e) {
    const menu = $('#appMenu'), btn = $('#menuBtn');
    if (!menu) return false;
    if (!appMenu.isOpen()) {
      if (e.target === btn && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
        e.preventDefault();
        appMenu.set(true, { focus: e.key === 'ArrowUp' ? 'last' : 'first' });
        return true;
      }
      return false;
    }
    const list = appMenu.items();
    if (!list.length) return false;
    const idx = list.indexOf(document.activeElement);
    if (e.key === 'ArrowDown') { e.preventDefault(); list[(idx + 1 + list.length) % list.length].focus?.(); return true; }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      const prevIdx = idx < 0 ? list.length - 1 : (idx - 1 + list.length) % list.length;
      list[prevIdx].focus?.();
      return true;
    }
    if (e.key === 'Home') { e.preventDefault(); list[0].focus?.(); return true; }
    if (e.key === 'End') { e.preventDefault(); list.at(-1).focus?.(); return true; }
    if (e.key === 'Tab') { appMenu.set(false); return false; }
    return false;
  }
};
function renderThemeIcon() {
  const el = $('#themeIcon'), dark = state.theme === 'dark';
  $('use', el).setAttribute('href', dark ? '#i-sun' : '#i-moon');
  el.setAttribute('class', 'icon text-slate-500 dark:text-night-muted');
  const lbl = $('#themeLabel');
  if (lbl) {
    lbl.dataset.i18n = dark ? 'themeSwitchLight' : 'themeSwitch';
    lbl.textContent = t(lbl.dataset.i18n);
  }
}

/* ── Scale reference, meal editor, status & banner views ────────────── */
/** One-tap references with standard sizes (i18n keys for the name and size). */
const SCALE_REF_PRESETS = [{ name: 'refPresetCoin', size: 'refPresetCoinSize' }, { name: 'refPresetCard', size: 'refPresetCardSize' }];

const REF_CHIP_CLASS = {
  on: 'bg-emerald-600 border-emerald-600 text-white transition-colors',
  off: 'bg-white dark:bg-night-panel border-slate-200 dark:border-night-border text-slate-700 dark:text-slate-200 '
    + 'hover:border-emerald-400 hover:bg-slate-50 dark:hover:bg-night-hover transition-colors'
};
const REF_LINK_CLASS = 'text-xs font-bold text-emerald-700 dark:text-emerald-400 inline-flex items-center gap-1 py-2 min-h-[44px] sm:min-h-[36px]';
const refChipTemplate = (r, on) => `
  <button type="button" data-action="toggle-ref" data-id="${esc(r.id)}" aria-pressed="${on}"
    class="inline-flex items-center gap-1 max-w-full text-left px-3 py-2 min-h-[44px] sm:min-h-[36px] rounded-full border
           text-xs font-normal [overflow-wrap:anywhere] ${REF_CHIP_CLASS[on ? 'on' : 'off']}">
    ${on ? icon('check') : ''}${esc(r.name)}
    <span class="${on ? 'text-emerald-100' : 'text-slate-500 dark:text-slate-400'}">${esc(r.size)}</span>
  </button>`;
const refManageRowTemplate = r => `
  <div class="flex items-center justify-between gap-2 py-1.5 first:pt-0.5 last:pb-0 text-sm">
    <span class="min-w-0 py-1 [overflow-wrap:anywhere]">
      <span class="font-bold">${esc(r.name)}</span> <span class="text-slate-500 dark:text-slate-400">${esc(r.size)}</span>
    </span>
    <button type="button" data-action="remove-ref" data-id="${esc(r.id)}" aria-label="${t('delete')}"
      class="w-11 h-11 sm:w-10 sm:h-10 shrink-0 inline-flex items-center justify-center text-slate-400
             hover:text-rose-600 dark:hover:text-rose-400 rounded-lg">${icon('trash')}</button>
  </div>`;

/** Chips under the photos: shown once there is a photo, as the references only go with photos. */
function renderRefRow() {
  const row = $('#refRow'); if (!row) return;
  const anyPhoto = state.images.some(Boolean) || (typeof hasLocalDraftPhotos === 'function' && hasLocalDraftPhotos());
  row.classList.toggle('hidden', !anyPhoto);
  const refs = db.scaleRefs(), on = new Set(db.scaleRefsOn());
  row.innerHTML = refs.length
    ? `<div class="flex flex-wrap items-center gap-1.5">
        <span class="text-xs text-slate-500 dark:text-slate-400 inline-flex items-center gap-1">${icon('ruler')}${t('refRowLabel')}</span>
        ${refs.map(r => refChipTemplate(r, on.has(r.id))).join('')}
        <button type="button" data-action="manage-refs" class="${REF_LINK_CLASS} px-2">${t('refManage')}</button>
      </div>`
    : `<button type="button" data-action="manage-refs" class="${REF_LINK_CLASS}">${icon('ruler')}${t('refAddFirst')}</button>`;
}
/** The list in the data modal, plus the presets not added yet; the form hides when the list is full. */
function renderRefManage() {
  const refs = db.scaleRefs(), full = refs.length >= CONFIG.scaleRefs.max, names = new Set(refs.map(r => r.name));
  $('#refList').innerHTML = refs.length ? refs.map(refManageRowTemplate).join('')
    : `<div class="text-xs text-slate-400 text-center py-2">${t('refNone')}</div>`;
  $('#refPresets').innerHTML = full ? '' : SCALE_REF_PRESETS.map((p, i) => (names.has(t(p.name)) ? '' : `
    <button type="button" data-action="add-ref-preset" data-idx="${i}" class="btn btn-soft text-xs px-3 py-2">
      ${icon('plus')}${t(p.name)} <span class="text-slate-600 dark:text-slate-400">${t(p.size)}</span></button>`)).join('');
  $('#refForm').classList.toggle('hidden', full);
}


function renderCloudStatus() {
  const el = $('#cloudStatus'); if (!el || !IS_CLAUDE) return;
  el.classList.remove('hidden');
  const why = { 'no-db': 'cloudWhyNoDb', 'no-user': 'cloudWhyNoDb', 'no-id': 'cloudWhyNoDb', timeout: 'cloudWhyTimeout',
    'no-runtime': 'cloudWhyNoRuntime' }[cloud.why];
  el.textContent = cloud.col && !cloud.failed ? t('cloudOn') : t('cloudOff', { why: why ? t(why) : t('cloudWhyOther', { code: cloud.why || '?' }) });
}
/** "Last backup: 10/20" under the backup buttons. */
function renderBackupStatus() {
  renderCloudStatus();
  const el = $('#backupStatus'); if (!el) return;
  const last = store.str(STORAGE_KEYS.lastBackup);
  if (!DATE_RE.test(last)) { el.textContent = t('backupNever'); return; }
  const n = daysBetween(last, todayStr());
  el.textContent = n === 0 ? t('backupToday') : t('backupLast', { d: last.slice(5).replace('-', '/'), n });
}

/** Banner states, highest priority first. Each returns null when it does not apply. */
const BANNER_STATES = [
  // Exploring (or just arrived) and demo data still shown.
  () => onboarding.status() !== 'done' && hasDemoData() && {
    text: 'bannerDemo', actions: [['ob-start', 'bannerSetup', 'btn-primary'], ['clear-demo', 'bannerClearDemo', 'btn-soft']] },
  // Exploring, demo cleared, setup not finished.
  () => onboarding.status() !== 'done' && {
    text: 'bannerNotSetup', actions: [['ob-start', 'bannerSetup', 'btn-primary'], ['ob-dismiss', 'bannerDismiss', 'btn-soft']] },
  // Setup finished but the user chose to keep the demo records.
  () => hasDemoData() && { text: 'bannerDemoLeft', actions: [['clear-demo', 'bannerClearDemo', 'btn-soft']] },
  // No key: analysis results are only the demo engine's.
  () => !db.apiKey() && { text: 'bannerNoKey', actions: [['open-modal', 'bannerSetKey', 'btn-primary', 'apiModal']] },
  // Real records exist but have not been backed up for a while (they live only on this device).
  () => { const r = !(IS_CLAUDE && cloud.col) && backupReminder(); return r && { text: r.never ? 'bannerBackupNever' : 'bannerBackup', vars: r,
    actions: [['export-json', 'bannerBackupNow', 'btn-primary'], ['snooze-backup', 'bannerLater', 'btn-soft']] }; },
  // The weight moved enough since the goals were calculated that they no longer fit.
  () => { const r = recalcReminder(); return r && { text: 'bannerRecalc', vars: r,
    actions: [['open-modal', 'bannerRecalcNow', 'btn-primary', 'goalModal'], ['snooze-recalc', 'bannerLater', 'btn-soft']] }; }
];
/** Days since the last backup (or since the first real record when there was none), when a reminder is due. */
function backupReminder() {
  return backupReminderDue({
    meals: db.meals(), lastBackup: store.str(STORAGE_KEYS.lastBackup),
    snoozedUntil: store.get(STORAGE_KEYS.reminders, {}).backupSnoozedUntil
  });
}
/** The weight the goals were calculated with vs the latest real weight, when they differ by enough. */
function recalcReminder() {
  return recalcReminderDue({
    weights: db.weights(), profile: db.calcProfile(),
    snoozedAt: store.get(STORAGE_KEYS.reminders, {}).recalcSnoozedAt
  });
}
function snoozeReminder(patch) {
  store.set(STORAGE_KEYS.reminders, { ...store.get(STORAGE_KEYS.reminders, {}), ...patch });
  renderBanner();
}
const bannerItemTemplate = banner => `<div
  class="panel bg-amber-50 dark:bg-amber-950/40 border-amber-200
         dark:border-amber-800/60 px-4 py-3 flex flex-wrap items-center
         justify-between gap-2 text-sm">
  <span class="flex items-center gap-2 text-amber-900 dark:text-amber-200 font-bold">${icon('circle-alert')}${t(banner.text, banner.vars)}</span>
  <span class="flex flex-wrap gap-2">${banner.actions.map(([action, label, cls, modalId]) =>
    `<button type="button" data-action="${action}" ${modalId ? `data-modal="${modalId}"` : ''}
      class="btn ${cls} text-xs px-3 py-1.5">${t(label)}</button>`).join('')}</span>
</div>`;
function activeBanners() {
  let primary = null;
  for (let i = 0; i < 5; i++) {
    const b = BANNER_STATES[i]();
    if (b) { primary = b; break; }
  }
  const recalc = onboarding.status() === 'done' && !hasDemoData() ? BANNER_STATES[5]() : null;
  return [primary, recalc].filter(Boolean);
}
function renderBanner() {
  const banners = activeBanners(), el = $('#appBanner');
  el.classList.toggle('hidden', !banners.length);
  el.innerHTML = banners.map(bannerItemTemplate).join('');
}

const fmtTwd = v => (v <= 0 ? 'NT$0' : v < 1 ? `NT$${v.toFixed(2)}` : v < 100 ? `NT$${v.toFixed(1)}` : `NT$${fmtNum(Math.round(v))}`);
const fmtUsdRef = v => (v <= 0 ? 'US$0' : v < 0.01 ? '<US$0.01' : `US$${v.toFixed(2)}`);
const shortModel = m => String(m || '').replace(/^gemini-/i, '');
const USAGE_KIND_LABEL = {
  analyze: 'usageKindAnalyze', suggest: 'usageKindSuggest', refine: 'usageKindRefine', voice: 'usageKindVoice'
};

function diagTopSectionHtml(s, isPaid) {
  const sep = lang === 'zh' ? '・' : ' · ';
  const boxCls = 'rounded-lg bg-white dark:bg-night-card border border-slate-200 dark:border-night-border p-3 min-w-0';
  const cdChips = s.activeCooldowns.length
    ? `<div class="flex flex-wrap gap-1.5">${s.activeCooldowns.map(c =>
      `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs tabular-nums
         bg-amber-50 dark:bg-amber-950/60 border border-amber-200/80 dark:border-amber-800/60
         text-amber-800 dark:text-amber-300"><span translate="no">${esc(shortModel(c.model))}</span>${sep}${t('usageCooldownMin', { n: fmtNum(c.remainMin) })}</span>`).join('')}</div>`
    : `<p class="text-xs text-emerald-700 dark:text-emerald-400">${t('usageCooldownAllReady')}</p>`;
  const cooldownCard = `
    <div class="${boxCls} space-y-2">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <span class="text-xs font-bold text-slate-700 dark:text-slate-200">${t('usageCooldownTitle')}</span>
        ${s.activeCooldowns.length ? `<button type="button" data-action="clear-cooldown"
          class="btn btn-soft text-xs px-2.5 py-1 min-h-[36px] shrink-0 whitespace-nowrap">${t('btnClearCooldown')}</button>` : ''}
      </div>
      ${cdChips}
    </div>`;
  if (isPaid) {
    const fxDateTxt = s.fx.sourceDate ? s.fx.sourceDate.slice(5).replace('-', '/') : '';
    const fxNote = s.fx.cached && fxDateTxt
      ? t('usageFxLive', { rate: s.fx.rate.toFixed(2), date: fxDateTxt })
      : t('usageFxFallback', { rate: s.fx.rate.toFixed(2) });
    return `
      <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
        <div class="${boxCls}">
          <div class="text-xs text-slate-500 dark:text-night-muted">${t('usageTodayCost')}</div>
          <div class="text-lg font-bold tabular-nums text-slate-900 dark:text-slate-100 mt-0.5">${esc(fmtTwd(s.today.twd))}</div>
          <div class="text-xs text-slate-500 dark:text-night-muted tabular-nums mt-0.5">${esc(fmtUsdRef(s.today.usd))}</div>
          <div class="text-xs text-slate-500 dark:text-night-muted tabular-nums">
            ${t('usageOpsCalls', { ops: fmtNum(s.today.ops), calls: fmtNum(s.today.calls) })}
          </div>
        </div>
        <div class="${boxCls}">
          <div class="text-xs text-slate-500 dark:text-night-muted">${t('usageMonthCost')}</div>
          <div class="text-lg font-bold tabular-nums text-emerald-700 dark:text-emerald-300 mt-0.5">${esc(fmtTwd(s.monthTotals.twd))}</div>
          <div class="text-xs text-slate-500 dark:text-night-muted tabular-nums mt-0.5">${esc(fmtUsdRef(s.monthTotals.usd))}</div>
          <div class="text-xs text-slate-500 dark:text-night-muted tabular-nums">
            ${t('usageOpsCalls', { ops: fmtNum(s.monthTotals.ops), calls: fmtNum(s.monthTotals.calls) })}
          </div>
        </div>
      </div>
      <p class="text-xs text-slate-500 dark:text-night-muted tabular-nums text-pretty">${esc(fxNote)}</p>
      ${s.activeCooldowns.length ? cooldownCard : ''}`;
  }
  const todayChips = s.today.byModel.length
    ? `<div class="flex flex-wrap gap-1.5">${s.today.byModel.map(x =>
      `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs tabular-nums
         bg-slate-50 dark:bg-night-panel border border-slate-200 dark:border-night-border text-slate-700 dark:text-slate-200">
        <span translate="no">${esc(shortModel(x.model))}</span>
        <b class="text-emerald-700 dark:text-emerald-300">${fmtNum(x.calls)}</b></span>`).join('')}</div>`
    : `<p class="text-xs text-slate-500 dark:text-night-muted">${t('usageFreeNoneToday')}</p>`;
  return `
    <div class="${boxCls} space-y-2">
      <div class="flex items-center justify-between gap-2">
        <span class="text-xs font-bold text-slate-700 dark:text-slate-200">${t('usageFreeToday')}</span>
        <span class="text-sm font-bold tabular-nums text-emerald-700 dark:text-emerald-300">${t('usageFreeCallsCount', { n: fmtNum(s.today.calls) })}</span>
      </div>
      ${todayChips}
    </div>
    ${cooldownCard}`;
}

/** Renders the local API Cost & Free-Quota mini dashboard inside #dataPanel-advanced (hidden on Claude builds). */
function renderDiagStats() {
  const host = $('#diagStatsCard');
  if (!host) return;
  if (IS_CLAUDE) { host.classList.add('hidden'); host.innerHTML = ''; return; }
  const key = db.apiKey(), tier = (key ? keyTierCache.get(key)?.tier : null) || 'unknown', fx = fxCache.get();
  const s = summarizeApiUsage(apiUsage.get(), {
    today: todayStr(), tier, fx: fx ? { ...fx, live: fx.date === todayStr() } : null, cooldowns: key ? modelCooldown.get(key) : {}
  });
  const isPaid = tier === 'paid', sep = lang === 'zh' ? '・' : ' · ';
  const tierKey = isPaid ? 'usageTierPaid' : tier === 'free' ? 'usageTierFree' : 'usageTierUnknown';
  const tierTone = isPaid
    ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border-emerald-200/70 dark:border-emerald-800/50'
    : tier === 'free'
      ? 'bg-sky-50 dark:bg-sky-950/60 text-sky-700 dark:text-sky-300 border-sky-200/60 dark:border-sky-800/50'
      : 'bg-slate-100 dark:bg-night-track text-slate-600 dark:text-slate-300 border-slate-200 dark:border-night-border';
  const kindHtml = s.byKind.length ? `<div class="space-y-1.5">${s.byKind.map(k => `
    <div class="space-y-0.5">
      <div class="flex items-center justify-between gap-2 text-xs">
        <span class="text-slate-700 dark:text-slate-200">${t(USAGE_KIND_LABEL[k.kind] || 'usageKindAnalyze')}</span>
        <span class="tabular-nums text-slate-600 dark:text-slate-300">
          ${fmtNum(k.ops)}${sep}${k.pct}%${isPaid ? `${sep}${esc(fmtTwd(k.twd))}` : ''}
        </span>
      </div>
      <div class="h-1.5 rounded-full bg-slate-200/80 dark:bg-night-track overflow-hidden" aria-hidden="true">
        <div class="h-full rounded-full bg-emerald-600 dark:bg-emerald-400" style="width:${Math.max(4, k.pct)}%"></div>
      </div>
    </div>`).join('')}</div>`
    : `<p class="text-xs text-slate-500 dark:text-night-muted">${t('usageMonthEmpty')}</p>`;
  const modelHtml = s.byModel.length ? `<div class="space-y-1.5">${s.byModel.map(m => {
    const label = shortModel(m.model);
    const stat = m.avgSec !== null
      ? t('usageModelStat', { pct: m.ratePct, sec: m.avgSec.toFixed(1) })
      : t('usageModelStatNoOk', { pct: m.ratePct });
    return `
    <div class="flex items-center justify-between gap-2 text-xs py-1 border-b border-slate-200/80 dark:border-night-border last:border-0">
      <span class="font-bold text-slate-700 dark:text-slate-200 truncate min-w-0" translate="no" title="${esc(label)}">${esc(label)}</span>
      <span class="tabular-nums text-slate-600 dark:text-slate-300 shrink-0">
        ${t('usageFreeCallsCount', { n: fmtNum(m.calls) })}${sep}${stat}
      </span>
    </div>`;
  }).join('')}</div>` : '';
  host.classList.remove('hidden');
  host.innerHTML = `<div class="panel p-4 space-y-3 text-sm">
    <div class="flex items-center justify-between gap-2">
      <div class="font-bold text-slate-900 dark:text-slate-100">${t('usageTitle')}</div>
      <span class="text-xs font-bold px-2 py-0.5 rounded-full border ${tierTone}">${t(tierKey)}</span>
    </div>
    ${diagTopSectionHtml(s, isPaid)}
    <div class="pt-2 border-t border-slate-200/80 dark:border-night-border space-y-2">
      <div class="text-xs font-bold text-slate-700 dark:text-slate-200">${t('usageByKindTitle', { m: s.month })}</div>
      ${kindHtml}
    </div>
    ${modelHtml ? `<div class="pt-2 border-t border-slate-200/80 dark:border-night-border space-y-1.5">
      <div class="text-xs font-bold text-slate-700 dark:text-slate-200">${t('usageByModelTitle')}</div>
      ${modelHtml}
    </div>` : ''}
    <div class="pt-1 flex justify-end">
      <button type="button" data-action="reset-usage"
        class="btn btn-soft text-xs px-2.5 py-1.5 min-h-[36px] text-slate-600 dark:text-slate-300"><span data-i18n="btnResetUsage">${t('btnResetUsage')}</span></button>
    </div>
  </div>`;
}

