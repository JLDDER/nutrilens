'use strict';
/* =====================================================================
 * NutriLens AI — first-run 3-step onboarding & illustrated API key guide
 * ===================================================================== */

/* 10.12 Onboarding (first-run setup)
 * Status: 'new' (welcome not answered) → 'setup' (in the steps) / 'exploring'
 * (chose to look at the demo first) → 'done'. The step is persisted, so leaving to
 * create a key in AI Studio, or a reload, resumes where the user was. */
const GOAL_PRESETS = [
  { key: 'lose', deficit: 15, label: 'goalLose', desc: 'goalLoseDesc' },
  { key: 'keep', deficit: 0, label: 'goalKeep', desc: 'goalKeepDesc' },
  { key: 'gain', deficit: -10, label: 'goalGain', desc: 'goalGainDesc' }
];
const OB_LOSE_PACES = [
  { deficit: 10, label: 'obPaceGentle', tag: '−10%' },
  { deficit: 15, label: 'obPaceStandard', tag: '−15%' },
  { deficit: 20, label: 'obPaceFast', tag: '−20%' }
];
/** AI Studio screenshots for the key guide (personal data masked), stored next to index.html. */
const GUIDE_IMAGE_FILES = { list: 'images/guide-list.jpg', create: 'images/guide-create.jpg', copied: 'images/guide-copied.jpg' };
const GUIDE_IMAGE_DIMS = { list: [560, 606], create: [560, 455], copied: [560, 713] };
/** Key guide: 3 steps. `images` refer to GUIDE_IMAGE_FILES; `link` adds the AI Studio button. */
const KEY_GUIDE_STEPS = [
  { title: 'guideS1', desc: 'guideS1d', link: true },
  { title: 'guideS2', desc: 'guideS2d', images: [['list', 'guideImgList'], ['create', 'guideImgCreate']] },
  { title: 'guideS3', desc: 'guideS3d', images: [['copied', 'guideImgCopied']] }
];
const AI_STUDIO_KEY_URL = 'https://aistudio.google.com/apikey';
const OB_GUIDE_ITEMS = [
  { icon: 'camera', tone: 'emerald', title: 'obTip1', desc: 'obTip1d' },
  { icon: 'ruler', tone: 'amber', title: 'obTip2', desc: 'obTip2d' },
  { icon: 'focus', tone: 'sky', title: 'obTip3', desc: 'obTip3d' },
  { icon: 'mic', tone: 'emerald', title: 'obTip4', desc: 'obTip4d' }
];
const OB_STEPS = 4;

const onboarding = {
  load: () => ({ status: 'done', step: 0, ...store.get(STORAGE_KEYS.onboarding, {}) }),
  status: () => onboarding.load().status,
  save(patch) { store.set(STORAGE_KEYS.onboarding, { ...onboarding.load(), ...patch }); },
  /** In-memory form state for the current visit (activity aligned with DEFAULT_CALC.activity). */
  form: {
    keyStatus: null, gender: null, age: '', height: '', weight: '',
    activity: DEFAULT_CALC.activity, goal: 'lose',
    loseDeficit: null, savedDeficit: null, paceManual: false, autoFatApplied: false
  },
  replay: false
};
const onboardingOpen = () => !!$('#onboarding') && !$('#onboarding').classList.contains('hidden');

/** Smart default fat-loss deficit: respects manual pick, then saved replay pace, else sedentary 10% / active 15%. */
function resolveOnboardingLoseDeficit(f) {
  if (f.paceManual && Number.isFinite(f.loseDeficit) && f.loseDeficit > 0) return f.loseDeficit;
  if (Number.isFinite(f.savedDeficit) && f.savedDeficit > 0) return f.savedDeficit;
  return Number(f.activity) <= 1.2 ? 10 : 15;
}

/** Builds pace choices for Step 2, including a checked chip when the active deficit is non-preset (e.g. 5%, 12%, 18%). */
function obPaceChoices(f) {
  const active = resolveOnboardingLoseDeficit(f);
  const custom = Number.isFinite(active) && active > 0 && !OB_LOSE_PACES.some(p => p.deficit === active);
  return custom
    ? [{ deficit: active, label: 'obPaceSaved', tag: `−${active}%`, saved: true }, ...OB_LOSE_PACES]
    : OB_LOSE_PACES;
}

function obPaceGridHtml(f) {
  const paceDeficit = resolveOnboardingLoseDeficit(f);
  return obPaceChoices(f).map(p => `
    <label ${p.saved ? 'data-ob-pace-saved' : ''} class="panel flex flex-col items-center justify-center text-center p-2 min-h-[44px] cursor-pointer
      focus-within:ring-2 focus-within:ring-emerald-600/40 dark:focus-within:ring-emerald-400/50
      has-[:checked]:border-emerald-500 has-[:checked]:bg-emerald-50 dark:has-[:checked]:bg-emerald-950/40">
      <input type="radio" name="obPace" value="${p.deficit}" ${paceDeficit === p.deficit ? 'checked' : ''} class="sr-only" />
      <span class="text-xs font-bold">${t(p.label)}</span>
      <span class="text-xs text-slate-500 dark:text-slate-400 mono">${p.tag}</span>
    </label>`).join('');
}

/** Prefills onboarding Step 2 from the saved calculator profile (plus latest real weight) on replay or returning setup. */
function prefillOnboardingForm() {
  const p = db.calcProfile();
  const latestW = db.weights().filter(w => !w.demo).at(-1)?.weight;
  const goal = p.deficit > 0 ? 'lose' : p.deficit < 0 ? 'gain' : 'keep';
  Object.assign(onboarding.form, {
    gender: p.gender,
    age: String(p.age),
    height: String(p.height),
    weight: String(latestW ?? p.weight),
    activity: p.activity,
    goal,
    savedDeficit: goal === 'lose' ? p.deficit : null,
    loseDeficit: null,
    paceManual: false,
    autoFatApplied: false
  });
}

/** Maps key-verification errors to a sentence with a next step. */
function keyErrorMessage(err) {
  if (err.status === 400 || /API key not valid|API_KEY_INVALID/i.test(err.message)) return t('keyErrInvalid');
  if (err.status === 401 || err.status === 403) return t('keyErrForbidden');
  if (err.status === 429) return t('keyErrQuota');
  return String(err.message || err);
}

function openOnboarding(step = 'welcome', { replay = false } = {}) {
  clearToasts();
  const el = $('#onboarding');
  const trigger = document.activeElement;
  const wasClosed = el.classList.contains('hidden');
  const isReplay = Boolean(replay || onboarding.status() === 'done');
  if (wasClosed) {
    onboarding.replay = isReplay;
    const hasCustomSaved = !onboarding.form.gender && store.has(STORAGE_KEYS.calc) && !isDemoProfile(db.calcProfile());
    if (isReplay || hasCustomSaved || (onboarding.load().step >= 3 && !onboarding.form.gender && store.has(STORAGE_KEYS.calc))) {
      prefillOnboardingForm();
    }
    scrollLock.lock();
    if (typeof overlayBack !== 'undefined') overlayBack.push('onboarding');
  } else if (replay) {
    onboarding.replay = true;
    prefillOnboardingForm();
  }
  el.classList.remove('hidden');
  syncBodyModalClass();
  showOnboardingStep(step);
  dialogA11y.activate(el, { initialFocus: $('#obBody [data-ob-focus]'), trigger });
}
function closeOnboarding({ fromBack = false } = {}) {
  const el = $('#onboarding');
  const wasOpen = !el.classList.contains('hidden');
  onboarding.replay = false;
  if (wasOpen) scrollLock.unlock();
  el.classList.add('hidden');
  syncBodyModalClass();
  dialogA11y.deactivate(el);
  if (wasOpen && !fromBack && typeof overlayBack !== 'undefined') overlayBack.popOne();
  renderAll();
}
function showOnboardingStep(step) {
  const safeStep = step === 'welcome' ? 'welcome' : clamp(Number(step) || 1, 1, OB_STEPS);
  if (safeStep !== 'welcome') onboarding.save({ status: onboarding.status() === 'done' ? 'done' : 'setup', step: safeStep });
  $('#obBack').classList.toggle('invisible', safeStep === 'welcome');
  $('#obBack').dataset.step = safeStep;
  const laterBtn = $('[data-action="ob-later"]');
  if (laterBtn) {
    const key = onboarding.replay || onboarding.status() === 'done' ? 'btnClose' : 'obLater';
    laterBtn.dataset.i18n = key;
    laterBtn.textContent = t(key);
  }
  $('#obDots').innerHTML = safeStep === 'welcome' ? '' : Array.from({ length: OB_STEPS }, (_, i) => {
    const done = i + 1 <= safeStep;
    const tone = i + 1 === safeStep ? 'bg-emerald-600 dark:bg-emerald-400' : 'bg-emerald-400 dark:bg-emerald-500';
    return `<span class="w-6 h-1.5 rounded-full bg-slate-200 dark:bg-night-track overflow-hidden"><span
      class="block w-full h-full rounded-full origin-left transition-[transform,background-color] duration-300 ${done ? tone : 'bg-transparent'}"
      style="transform:scaleX(${done ? 1 : 0})"></span></span>`;
  }).join('') + `<span class="sr-only">${t('obStepOf', { n: safeStep })}</span>`;
  $('#obBody').innerHTML = OB_STEP_VIEWS[safeStep]();
  OB_STEP_AFTER[safeStep]?.();
  $('#obBody [data-ob-focus]')?.focus();
}

const obHeading = (title, sub) => `<div><h2 id="obTitle" tabindex="-1" data-ob-focus
  class="text-xl sm:text-2xl font-bold text-balance focus:outline-none">${t(title)}</h2>
  ${sub ? `<p class="text-sm text-slate-500 dark:text-slate-400 mt-1 text-pretty">${t(sub)}</p>` : ''}</div>`;
const choiceCard = (name, value, checked, title, desc, iconHtml = '') => `
  <label
    class="panel flex items-start gap-3 p-3 min-h-[44px] cursor-pointer
           focus-within:ring-2 focus-within:ring-emerald-600/40 dark:focus-within:ring-emerald-400/50
           has-[:checked]:border-emerald-500 has-[:checked]:bg-emerald-50
           dark:has-[:checked]:bg-emerald-950/40">
    <input type="radio" name="${name}" value="${value}" ${checked ? 'checked' : ''} class="mt-1 accent-emerald-600" />
    ${iconHtml}<span><span class="block text-sm font-bold">${title}</span>${desc ? `<span
      class="block text-xs text-slate-500 dark:text-slate-400">${desc}</span>` : ''}</span>
  </label>`;

const obBrandMark = () => `
  <svg viewBox="0 0 36 36" class="w-8 h-8 shrink-0" aria-hidden="true">
    <rect width="36" height="36" rx="9" fill="#3F6E5E"/>
    <circle cx="18" cy="18" r="11" fill="#EDF1EE"/>
    <circle cx="18" cy="18" r="7.8" fill="#FFFFFF" stroke="#B3D2C4" stroke-width="1.2"/>
    <circle cx="18" cy="18" r="2.1" fill="#3F6E5E"/>
  </svg>`;

const OB_STEP_VIEWS = {
  welcome: () => `
    <div class="space-y-2.5 pt-1">
      <div class="flex items-center gap-2.5">
        ${obBrandMark()}
        <span translate="no" class="text-sm font-bold text-emerald-700 dark:text-emerald-400">NutriLens AI</span>
      </div>
      <h2 id="obTitle" tabindex="-1" data-ob-focus
        class="text-2xl font-bold text-balance focus:outline-none">${t('obWelcomeTitle')}</h2>
      <p class="text-sm text-slate-600 dark:text-slate-300 text-pretty">${t('obWelcomeSub')}</p>
    </div>
    <ol class="space-y-2">${[['camera', 'obFeat1'], ['focus', 'obFeat2'], ['chart-line', 'obFeat3']].map(([ic, key]) =>
      `<li class="panel flex items-center gap-3 p-3 text-sm"><span
        class="w-8 h-8 rounded-full bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-400
               flex items-center justify-center shrink-0">${icon(ic)}</span><span class="text-pretty">${t(key)}</span></li>`).join('')}</ol>
    <p class="text-xs text-slate-500 dark:text-slate-400 flex gap-1.5 text-pretty">${icon('key', 'mt-0.5 text-slate-500 dark:text-night-muted')}<span>${t('obPrivacy')}</span></p>
    <div class="space-y-2">
      <button type="button" data-action="ob-start" class="btn btn-primary w-full py-3 text-base">${t('obStart')}</button>
      <button type="button" data-action="ob-explore" class="btn btn-outline w-full py-3">${t('obExplore')}</button>
      <label
        class="relative flex items-center justify-center text-center text-xs text-emerald-700 dark:text-emerald-400 hover:underline
               cursor-pointer py-2 min-h-[44px] sm:min-h-[36px] rounded-lg focus-within:ring-2 focus-within:ring-emerald-600/40
               dark:focus-within:ring-emerald-400/50">${t('obImport')}
        <input type="file" id="obImportFile" accept=".json,application/json" class="sr-only" /></label>
    </div>`,

  1: () => {
    if (IS_CLAUDE) {
      return `${obHeading('claudeKeyTitle', 'claudeKeySub')}
    <div class="space-y-2 pt-1">
      <button type="button" data-action="ob-next" data-next="2" class="btn btn-primary w-full py-2.5">${t('obNext')}</button>
    </div>`;
    }
    const saved = db.apiKey(), st = onboarding.form.keyStatus, ready = Boolean(saved || st === 'ok');
    return `${obHeading('obKeyTitle', 'obKeySub')}
    <div class="space-y-2">
      <label for="obKey" class="text-xs font-bold"><span translate="no">Gemini</span> ${t('apiKeyLabel')}</label>
      <div class="flex gap-2">
        <div class="relative flex-1 flex items-center">
          <input type="password" id="obKey" autocomplete="off" spellcheck="false" enterkeyhint="done" placeholder="AIzaSy…"
            value="${esc(saved)}" class="field w-full rounded-xl mono pr-12" />
          <button type="button" data-action="toggle-password" data-target="obKey" aria-pressed="false"
            aria-label="${esc(t('showKey'))}" title="${esc(t('showKey'))}"
            class="absolute right-0.5 w-11 h-11 sm:w-9 sm:h-9 inline-flex items-center justify-center rounded-lg text-slate-500
                   hover:text-slate-700 dark:hover:text-slate-200 focus-ring">${icon('eye')}</button>
        </div>
        <button type="button" data-action="ob-paste" class="btn btn-soft text-xs shrink-0">${t('obPaste')}</button>
      </div>
      <button type="button" data-action="ob-verify" id="obVerifyBtn"
        class="btn btn-primary w-full py-2.5">${icon('refresh', '')}<span>${t('obVerify')}</span></button>
      <div id="obKeyStatus" class="text-xs min-h-[1.25rem]" aria-live="polite">
        ${st === 'ok' || (saved && st === null) ? `
          <span class="text-emerald-600 dark:text-emerald-400 flex items-center gap-1.5">
            ${icon('circle-check')}${t(st === 'ok' ? 'obKeyOk' : 'obKeySaved')}
          </span>` : ''}
      </div>
    </div>
    <p class="text-xs text-slate-500 dark:text-slate-400 text-pretty">${t('obKeyAutoNote')}</p>
    <button type="button" data-action="open-guide" class="panel w-full min-h-[44px] flex items-center justify-between p-3 text-sm hover:border-emerald-400">
      <span class="flex items-center gap-2">${icon('circle-alert', 'text-slate-500 dark:text-night-muted')}${t('obNoKey')}</span>${icon('chevron-right')}</button>
    <div class="space-y-2 pt-1">
      <button type="button" data-action="ob-next" data-next="2" id="obKeyNext"
        class="btn btn-primary w-full py-2.5" ${ready ? '' : 'disabled'}>${t('obNext')}</button>
      <button type="button" id="obSkipKeyBtn" data-action="ob-next" data-next="2" data-skip-key="1"
        class="btn w-full text-xs text-slate-500 hover:underline ${ready ? 'hidden' : ''}">${t('obSkipKey')}</button>
    </div>`;
  },

  2: () => {
    const f = onboarding.form, numField = (id, key, unit, s) => `
      <label class="flex flex-col gap-1 text-xs font-bold">${t(key)}
        <span class="relative"><input type="text" id="${id}" inputmode="decimal" data-numeric min="${s.min}" max="${s.max}"
          aria-describedby="${id}Hint" value="${esc(f[id.slice(2).toLowerCase()])}"
          class="field w-full pr-10 mono" />
        <span class="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 font-normal">${unit}</span></span>
        <span id="${id}Hint" class="text-xs font-normal text-slate-500 dark:text-slate-400 mono">${s.min}–${s.max}</span></label>`;
    const slider = k => CALC_SLIDERS.body.find(s => s.key === k);
    const paceCols = obPaceChoices(f).length > 3 ? 'grid-cols-2 sm:grid-cols-4' : 'grid-cols-3';
    return `${obHeading('obGoalTitle', 'obGoalSub')}
    <fieldset class="space-y-1.5">
      <legend class="text-xs font-bold mb-1.5">${t('obGender')}</legend>
      <div class="grid grid-cols-2 gap-2">
        ${['male', 'female'].map(g => choiceCard('obGender', g, f.gender === g, t(g === 'male' ? 'genderMale' : 'genderFemale'), '')).join('')}
      </div>
    </fieldset>
    <div class="grid grid-cols-3 gap-2">
      ${numField('obAge', 'obAge', t('unitYrs'), slider('age'))}
      ${numField('obHeight', 'obHeight', 'cm', slider('height'))}
      ${numField('obWeight', 'obWeight', 'kg', slider('weight'))}
    </div>
    <fieldset class="space-y-1.5">
      <legend class="text-xs font-bold mb-1.5">${t('obActivity')}</legend>
      <div class="space-y-1.5">
        ${ACTIVITY_LEVELS.map(a => choiceCard('obActivity', a.factor, Number(f.activity) === a.factor, t(a.label), '')).join('')}
      </div>
    </fieldset>
    <fieldset class="space-y-1.5">
      <legend class="text-xs font-bold mb-1.5">${t('obGoal')}</legend>
      <div class="grid grid-cols-1 sm:grid-cols-3 gap-2">
        ${GOAL_PRESETS.map(g => choiceCard('obGoal', g.key, f.goal === g.key, t(g.label), t(g.desc))).join('')}
      </div>
    </fieldset>
    <fieldset id="obLosePaceWrap" class="space-y-1.5 ${f.goal === 'lose' ? '' : 'hidden'}">
      <legend class="text-xs font-bold mb-1.5">${t('obPaceLabel')}</legend>
      <div id="obPaceGrid" class="grid ${paceCols} gap-2">${obPaceGridHtml(f)}</div>
    </fieldset>
    <div id="obGoalResult" class="panel p-3 text-sm font-bold text-emerald-700 dark:text-emerald-400" aria-live="polite"></div>
    <p id="obGoalError" class="hidden text-xs font-bold text-rose-600 dark:text-rose-300" role="alert"></p>

    <p class="text-xs text-slate-500 dark:text-slate-400 text-pretty">${t('obWeightNote')}</p>
    <p class="text-xs text-slate-500 dark:text-slate-400 text-pretty">${t('calcDisclaimer')}</p>
    <button type="button" data-action="ob-goals-next" class="btn btn-primary w-full py-2.5">${t('obNext')}</button>`;
  },

  3: () => `${obHeading('obMealTitle', 'obMealSub')}
    <ol class="space-y-2">${OB_GUIDE_ITEMS.map(p => `
      <li class="panel p-3 flex items-start gap-3">
        <span class="w-9 h-9 rounded-full ${TONE_CLASSES[p.tone]} flex items-center justify-center shrink-0 mt-0.5">${icon(p.icon)}</span>
        <span class="min-w-0 flex-1">
          <span class="block text-sm font-bold">${t(p.title)}</span>
          <span class="block text-xs text-slate-500 dark:text-slate-400 mt-0.5 text-pretty">${t(p.desc)}</span>
        </span>
      </li>`).join('')}</ol>
    <button type="button" data-action="ob-next" data-next="4" class="btn btn-primary w-full py-3">${t('obNext')}</button>`,

  4: () => `${obHeading('obReadyTitle', 'obReadySub')}
    ${IS_CLAUDE
      ? `<p class="panel p-3.5 text-xs text-slate-600 dark:text-slate-300 text-pretty">${t('obReadyClaudeNote')}</p>`
      : `<div class="panel p-3.5 space-y-2.5 bg-emerald-50/50 dark:bg-emerald-950/25 border-emerald-200/80 dark:border-emerald-800/60">
          <div class="flex items-center gap-2 text-sm font-bold text-emerald-800 dark:text-emerald-300">
            ${icon('share')}<span>${t('obPwaTitle')}</span>
          </div>
          <ul class="space-y-2 text-xs text-slate-700 dark:text-slate-200 leading-relaxed">
            <li class="text-pretty">${t('obPwaIos')}</li>
            <li class="text-pretty">${t('obPwaAndroid')}</li>
          </ul>
          <p class="text-xs text-slate-500 dark:text-slate-400 pt-1 border-t border-emerald-200/60 dark:border-emerald-800/40 text-pretty">
            ${t('obPwaBackup')}
          </p>
        </div>`}
    ${hasDemoData() ? `
      <label class="flex items-center gap-2 min-h-[44px] sm:min-h-[36px] py-1 text-sm cursor-pointer select-none">
        <input type="checkbox" id="obClearDemo" checked class="accent-emerald-600 w-4 h-4 shrink-0" />
        ${t('obClearDemo')}
      </label>` : ''}
    <div class="space-y-2 pt-1">
      <button type="button" data-action="ob-finish" data-shoot="1"
        class="btn btn-primary w-full py-3 text-base">${icon('camera')}<span>${t('obShoot')}</span></button>
      <button type="button" data-action="ob-finish" class="btn btn-outline w-full py-2.5">${t('obShootLater')}</button>
    </div>`
};

/** For fresh/non-customized onboarding profiles, lifts fat_pct just enough to meet fatFloorG without overflow. */
function autoSafeOnboardingFat(candidate, base) {
  const isFresh = !store.has(STORAGE_KEYS.calc)
    || (!onboarding.replay && onboarding.status() !== 'done'
      && (base.fat_pct === DEFAULT_CALC.fat_pct || onboarding.form.autoFatApplied))
    || (!onboarding.replay && isDemoProfile(base));
  if (!isFresh) return candidate;
  const startPct = onboarding.form.autoFatApplied ? DEFAULT_CALC.fat_pct : base.fat_pct;
  const probe = { ...candidate, fat_pct: startPct };
  const r = computeMacros(probe);
  if (!r.lowFat || r.overflow || r.target <= 0) return probe;
  let pct = clamp(Math.ceil(((r.fatFloorG * KCAL_PER_G.f) / r.target) * 100), startPct, 35);
  let next = { ...candidate, fat_pct: pct };
  while (pct < 35 && computeMacros(next).lowFat) { pct++; next = { ...candidate, fat_pct: pct }; }
  return computeMacros(next).overflow ? probe : next;
}

/** Reads the goal form; returns a calculator profile preserving existing custom macro ratios, or null if invalid. */
function readGoalForm() {
  const f = onboarding.form, val = id => num($('#' + id)?.value, NaN);
  Object.assign(f, {
    gender: $('input[name="obGender"]:checked')?.value ?? null,
    age: $('#obAge').value, height: $('#obHeight').value, weight: $('#obWeight').value,
    activity: num($('input[name="obActivity"]:checked')?.value, DEFAULT_CALC.activity),
    goal: $('input[name="obGoal"]:checked')?.value || 'lose'
  });
  const inRange = (v, k) => { const s = CALC_SLIDERS.body.find(x => x.key === k); return Number.isFinite(v) && v >= s.min && v <= s.max; };
  const age = val('obAge'), height = val('obHeight'), weight = val('obWeight');
  if (!f.gender || !inRange(age, 'age') || !inRange(height, 'height') || !inRange(weight, 'weight')) return null;
  const base = db.calcProfile();
  const deficit = f.goal === 'lose' ? resolveOnboardingLoseDeficit(f) : (GOAL_PRESETS.find(g => g.key === f.goal)?.deficit ?? 0);
  const goalMode = f.goal === 'keep' ? 'maintain'
    : (f.goal === 'lose' && base.goalMode === 'recomp' && deficit === base.deficit ? 'recomp' : f.goal);
  const bodySame = base.gender === f.gender && base.age === Math.round(age)
    && base.height === Math.round(height) && base.weight === round1(weight) && base.activity === f.activity;
  const candidate = {
    ...base, gender: f.gender, age: Math.round(age), height: Math.round(height), weight: round1(weight),
    activity: f.activity, deficit, goalMode,
    adaptiveTdee: onboarding.replay && bodySame ? (base.adaptiveTdee ?? null) : null
  };
  return autoSafeOnboardingFat(candidate, base);
}
function onboardingGoalWarnings(profile, r) {
  const warns = [];
  if (r.target < lowTargetFloor(profile, r)) {
    warns.push(t('belowBmrWarn', { bmr: fmtNum(r.bmr), floor: fmtNum(KCAL_FLOOR[profile.gender] ?? KCAL_FLOOR.female) }));
  }
  if (r.overflow) warns.push(t('calcOverWarn'));
  else if (r.c.g > 0 && r.c.g < CARB_MIN_G) warns.push(t('calcLowCarbWarn'));
  if (r.lowFat) warns.push(t('obLowFatWarn', { g: r.fatFloorG }));
  if (r.underweightCut) warns.push(t('calcUnderweightWarn', { bmi: r.bmi.toFixed(1) }));
  return warns;
}
function syncOnboardingPaceUI() {
  const f = onboarding.form, wrap = $('#obLosePaceWrap');
  if (wrap) wrap.classList.toggle('hidden', f.goal !== 'lose');
  if (f.goal !== 'lose') return;
  const grid = $('#obPaceGrid');
  if (grid && $('[data-ob-pace-saved]') && !Number.isFinite(f.savedDeficit) && !f.paceManual) {
    grid.className = 'grid grid-cols-3 gap-2';
    grid.innerHTML = obPaceGridHtml(f);
  }
  const want = resolveOnboardingLoseDeficit(f);
  $$('input[name="obPace"]').forEach(r => { r.checked = Number(r.value) === want; });
}
function renderGoalPreview() {
  const profile = readGoalForm(), el = $('#obGoalResult');
  syncOnboardingPaceUI();
  if (!el) return;
  const okCls = ['text-emerald-700', 'dark:text-emerald-400'];
  const warnCls = ['text-amber-700', 'dark:text-amber-300'];
  if (!profile) {
    el.textContent = t('obResultEmpty');
    el.classList.remove(...okCls, ...warnCls);
    el.classList.add('text-slate-400');
    return;
  }
  const r = computeMacros(profile), warns = onboardingGoalWarnings(profile, r);
  el.classList.remove('text-slate-400', ...(warns.length ? okCls : warnCls));
  el.classList.add(...(warns.length ? warnCls : okCls), 'whitespace-pre-line');
  el.textContent = t('obResult', { cal: fmtNum(r.target), p: r.p.g, c: r.c.g, f: r.f.g })
    + (warns.length ? '\n' + warns.join('\n') : '');
}
const OB_STEP_AFTER = { 2: renderGoalPreview };

function syncOnboardingKeyActions() {
  const inp = $('#obKey'), nextBtn = $('#obKeyNext'), skipBtn = $('#obSkipKeyBtn');
  if (!inp) return;
  const typed = inp.value.trim(), saved = db.apiKey();
  const ready = Boolean(saved && typed === saved);
  if (nextBtn) nextBtn.disabled = !ready;
  if (skipBtn) skipBtn.classList.toggle('hidden', ready);
}
async function onboardingVerifyKey() {
  const key = $('#obKey').value.trim(), status = $('#obKeyStatus'), btn = $('#obVerifyBtn');
  if (!key) { status.innerHTML = `<span class="text-rose-600 dark:text-rose-300">${t('needKey')}</span>`; return; }
  btn.disabled = true;
  status.innerHTML = `<span class="text-slate-500 flex items-center gap-1.5">${icon('loader', 'animate-spin')}${t('verifying')}</span>`;
  try {
    const models = await gemini.listModels(key);
    const prevKey = store.str(STORAGE_KEYS.apiKey).trim();
    store.setStr(STORAGE_KEYS.apiKey, key);
    if (key !== prevKey) { webSearch.reset?.(); modelCooldown.reset?.(); }
    if (!store.has(STORAGE_KEYS.model)) store.setStr(STORAGE_KEYS.model, AUTO_MODEL);
    await ensureKeyTier(key, { models, force: true });
    onboarding.form.keyStatus = 'ok'; updateApiDot();
    status.innerHTML = `<span class="text-emerald-600 dark:text-emerald-400 flex items-center gap-1.5">${icon('circle-check')}${t('obKeyOk')}</span>`;
    syncOnboardingKeyActions();
    $('#obKeyNext')?.focus();
  } catch (err) {
    onboarding.form.keyStatus = 'error';
    status.innerHTML = `<span
      class="text-rose-600 dark:text-rose-300 flex items-start gap-1.5">${icon('circle-alert', 'mt-0.5')}<span>${esc(keyErrorMessage(err))}</span></span>`;
  } finally { btn.disabled = false; }
}
async function onboardingPaste() {
  try {
    $('#obKey').value = (await navigator.clipboard.readText()).trim();
    onboarding.form.keyStatus = null;
    syncOnboardingKeyActions();
    $('#obKey').focus();
  } catch { toast(t('obPasteFail'), 'error'); $('#obKey').focus(); }
}
function onboardingSaveGoals() {
  const profile = readGoalForm(), errEl = $('#obGoalError');
  const inRange = (v, k) => { const s = CALC_SLIDERS.body.find(x => x.key === k); return Number.isFinite(v) && v >= s.min && v <= s.max; };
  const checks = [
    { el: $('input[name="obGender"]'), ok: !!onboarding.form.gender },
    { el: $('#obAge'), ok: inRange(num($('#obAge')?.value, NaN), 'age') },
    { el: $('#obHeight'), ok: inRange(num($('#obHeight')?.value, NaN), 'height') },
    { el: $('#obWeight'), ok: inRange(num($('#obWeight')?.value, NaN), 'weight') }
  ];
  if (!profile) {
    const msg = t('obInvalid');
    checks.forEach(c => setFieldError(c.el, errEl, c.ok ? '' : msg));
    if (errEl) { errEl.textContent = msg; errEl.classList?.remove('hidden'); }
    toast(msg, 'error');
    checks.find(c => !c.ok)?.el?.focus?.();
    return;
  }
  checks.forEach(c => setFieldError(c.el, errEl, ''));
  const r = computeMacros(profile);
  if (r.overflow || r.target <= 0) { toast(t(r.overflow ? 'calcOverflowBlock' : 'calcTargetPositive'), 'error'); return; }
  if (!onboarding.replay && onboarding.status() !== 'done' && profile.fat_pct !== DEFAULT_CALC.fat_pct) {
    onboarding.form.autoFatApplied = true;
  }
  db.saveCalcProfile(profile);
  db.saveGoals(goalsFromMacros(r));
  db.clearRecalcSnooze();
  const latestReal = db.weights().filter(w => !w.demo).at(-1);
  if (!onboarding.replay || profile.weight !== latestReal?.weight) db.upsertWeight(todayStr(), profile.weight);
  showOnboardingStep(3);
}
function finishOnboarding(shoot) {
  if ($('#obClearDemo')?.checked) clearDemoData();
  onboarding.save({ status: 'done', step: 0 });
  closeOnboarding();
  toast(t('obDone'));
  if (shoot) {
    if (typeof openCaptureChoice === 'function') openCaptureChoice({ mode: 'auto', keepToast: true });
    else if (typeof focusCaptureTrigger === 'function') focusCaptureTrigger({ openPicker: true });
    else { $('#uploadSlots')?.scrollIntoView?.({ behavior: scrollBehavior(), block: 'start' }); $('[data-upload="0"]')?.click?.(); }
  }
}
/** "Look at the demo": new users already have demo data; on a replay it is added next to the real
 *  records (flagged, removable from the banner) so there is actually something to look at. */
function exploreDemo() {
  if (onboarding.status() !== 'done') onboarding.save({ status: 'exploring' });
  if (!hasDemoData()) seedDemo();
  closeOnboarding();
  window.scrollTo({ top: 0, behavior: scrollBehavior() });
}
function onboardingLater({ fromBack = false } = {}) {
  if (onboarding.status() !== 'done') onboarding.save({ status: 'exploring' });
  closeOnboarding({ fromBack });
}
function onboardingBack() {
  const step = $('#obBack').dataset.step;
  showOnboardingStep(step === '1' ? 'welcome' : Number(step) - 1);
}

/* Key guide sheet (reachable from the onboarding key step and the API settings modal) */
function openKeyGuide() {
  clearToasts();
  const shots = GUIDE_IMAGE_FILES;
  $('#guideSteps').innerHTML = KEY_GUIDE_STEPS.map((s, i) => `
    <li class="flex gap-3"><span
      class="w-7 h-7 rounded-full bg-emerald-600 text-white text-sm font-bold flex
             items-center justify-center shrink-0">${i + 1}</span>
      <div class="min-w-0 flex-1 space-y-2">
        <div class="text-base font-bold">${t(s.title)}</div>
        <div class="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">${t(s.desc)}</div>
        ${s.link ? `<a href="${AI_STUDIO_KEY_URL}" target="_blank" rel="noopener noreferrer"
          class="btn btn-primary w-full py-2.5"><span>${t('guideOpen')}</span>${icon('chevron-right')}</a>` : ''}
        ${(s.images || []).filter(([id]) => shots[id]).map(([id, alt]) => {
          const [w, h] = GUIDE_IMAGE_DIMS[id] || [];
          const dims = w && h ? ` width="${w}" height="${h}"` : '';
          return `<img src="${shots[id]}" alt="${esc(t(alt))}"${dims} loading="lazy"
          class="w-full h-auto rounded-xl border border-slate-200 dark:border-night-border" />`;
        }).join('')}
      </div></li>`).join('');
  const el = $('#keyGuide');
  const wasClosed = !keyGuideOpen();
  if (wasClosed) {
    scrollLock.lock();
    if (typeof overlayBack !== 'undefined') overlayBack.push('keyGuide');
  }
  el.classList.remove('hidden');
  dialogA11y.activate(el, { initialFocus: $('#guideTitle') });
}
function closeKeyGuide({ fromBack = false } = {}) {
  const el = $('#keyGuide');
  const wasOpen = keyGuideOpen();
  if (wasOpen) scrollLock.unlock();
  el.classList.add('hidden');
  if (!dialogA11y.deactivate(el)) {
    ($('#onboarding')?.classList.contains('hidden') ? $('#apiKeyInput') : $('#obKey'))?.focus?.();
  }
  if (wasOpen && !fromBack && typeof overlayBack !== 'undefined') overlayBack.popOne();
}
const keyGuideOpen = () => !!$('#keyGuide') && !$('#keyGuide').classList.contains('hidden');

/* ── Wiring ─────────────────────────────────────────────────────────── */
Object.assign(ACTIONS, {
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
  'open-guide': openKeyGuide,
  'close-guide': closeKeyGuide
});
Object.assign(INPUT_HANDLERS, {
  obKey: () => {
    onboarding.form.keyStatus = null;
    $('#obKeyStatus').innerHTML = '';
    if (typeof syncOnboardingKeyActions === 'function') syncOnboardingKeyActions();
  },
  obAge: el => { setFieldError(el, $('#obGoalError'), ''); renderGoalPreview(); },
  obHeight: el => { setFieldError(el, $('#obGoalError'), ''); renderGoalPreview(); },
  obWeight: el => { setFieldError(el, $('#obGoalError'), ''); renderGoalPreview(); }
});
CHANGE_HANDLERS.obImportFile = el => {
  importJSON(el.files[0], () => { onboarding.save({ status: 'done', step: 0 }); closeOnboarding(); });
  el.value = '';
};
