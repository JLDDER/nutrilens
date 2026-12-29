/**
 * Local draft capture tray, 1-handed grouping, Option A chooser, burst camera, autoCleanPool & offline rollback tests.
 * Loaded as the browser loads src/scripts.json (see load.mjs); zero network calls.
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { loadApp, plain } from './load.mjs';
import { makePhase1Dom, near, rawItem } from './dom-fixture.mjs';

const app = loadApp();
const fn = name => app.get(name);

describe('Golden-5 Part 1 — Offline safety, Voice guards, Sanitization, Math/Refine & CalcMode regressions', () => {
  test('Offline queue preserves form on saveForJob -> false and persistJobs -> false, recovers offline->online->offline flapping, and blocks photo-less retry even with note', async () => {
    const mkCls = (init = []) => {
      const s = new Set(init);
      return { add: (...a) => a.forEach(x => s.add(x)), remove: (...a) => a.forEach(x => s.delete(x)),
        toggle: (k, f) => (f === undefined ? (s.has(k) ? s.delete(k) : s.add(k)) : (f ? s.add(k) : s.delete(k))),
        contains: k => s.has(k) };
    };
    const mkEl = (extra = {}) => ({ classList: mkCls(), value: '', checked: false, innerHTML: '', textContent: '', ...extra });
    const els = {
      '#mealNoteInput': mkEl({ value: '少油便當' }),
      '#hasNutritionLabel': mkEl({ checked: false }),
      '#selectedDate': mkEl({ value: '2026-12-07' }),
      '#mealTimeInput': mkEl({ value: '12:30' }),
      '#jobsPanel': mkEl(),
      '#jobsBadge': mkEl(),
      '#offlineBadge': mkEl()
    };
    const fakeNav = { onLine: false, userAgent: 'test' };
    const doc = {
      addEventListener() {}, removeEventListener() {}, hidden: false, visibilityState: 'visible', title: '',
      documentElement: { classList: mkCls(), lang: 'zh-Hant' },
      querySelector: sel => els[sel] || null, querySelectorAll: () => [],
      getElementById: id => els['#' + id] || null, createElement: () => mkEl()
    };
    const a = loadApp({ storage: { nutrilens_apikey_v1: 'AIzaSy-OFFLINE-TEST' }, globals: { document: doc, navigator: fakeNav } });
    const toasts = [];
    a.ctx.__toasts = toasts;
    a.run(`toast = (m, type) => { globalThis.__toasts.push({ m, type }); }; renderUploadSlots = () => {}; renderRefRow = () => {};`);

    // 1. IDB saveForJob -> false must toast storageFail and preserve form + draft + state.jobs
    a.run(`downscaleDataUrl = async () => ({ data: 'data:image/jpeg;base64,AAA', info: { w: 1024, h: 768 } });
      registerPhotoHooks({ saveForJob: async () => false, deleteDraftPhotos: async () => {} });
      draftState.groups = [{ id: 'g-rb', time: '12:30', note: '', sharePct: 100,
        photos: [{ pid: 'p-rb', time: '12:30', isLabel: false, info: { w: 1280, h: 960 } }] }];
      draftMem.set('p-rb', { data: 'data:image/jpeg;base64,AAA', thumb: 'data:image/jpeg;base64,TH', info: { w: 1280, h: 960 } });`);
    await a.get('submitAnalysis')();
    assert.equal(a.get('state').jobs.length, 0, 'failed saveForJob must not enqueue job');
    assert.equal(els['#mealNoteInput'].value, '少油便當', 'failed saveForJob must preserve note');
    assert.equal(a.get('draftState').groups[0].photos[0].pid, 'p-rb', 'failed saveForJob must preserve draft photo');
    assert.equal(toasts.at(-1)?.type, 'error');

    // 2. persistJobs -> false rolls back state.jobs and preserves form + draft
    a.run(`registerPhotoHooks({ saveForJob: async () => true, deleteDraftPhotos: async () => {} });
      db.saveJobs = () => false;`);
    await a.get('submitAnalysis')();
    assert.equal(a.get('state').jobs.length, 0, 'failed persistJobs must pop job');
    assert.equal(els['#mealNoteInput'].value, '少油便當', 'failed persistJobs must preserve form');
    assert.equal(a.get('draftState').groups[0].photos[0].pid, 'p-rb', 'failed persistJobs must preserve draft photo');

    // 3. runJob on a queued job that flaps offline during analyzeJob restores status='queued' without error toast
    toasts.length = 0;
    a.run(`db.saveJobs = () => true;
      resolveJobRoute = async () => ({ model: 'gemini-3.8-flash', routeKind: 'free', backups: [] });
      analyzeJob = async () => { throw new Error('network dropped'); };`);
    const flapJob = { id: 'j-flap', date: '2026-12-07', time: '12:30', note: '便當', images: ['data:image/jpeg;base64,AAA'],
      angleCount: 1, imageInfo: [{ w: 1024, h: 768 }], lang: 'zh', status: 'queued' };
    a.get('state').jobs = [flapJob];
    fakeNav.onLine = false;
    await a.get('runJob')(flapJob);
    assert.equal(flapJob.status, 'queued', 'offline->online->offline flap must restore queued status');
    assert.equal(flapJob.error, null);
    assert.equal(toasts.length, 0, 'flapping back offline must not emit error toast');

    // 4. retryJob refuses to send text-only when a photo job lost its photo even if job.note is non-empty
    fakeNav.onLine = true;
    let ran = false;
    a.ctx.__ran = () => { ran = true; };
    a.run(`registerPhotoHooks({ getForJob: async () => [] });
      runJob = async () => { globalThis.__ran(); };`);
    const lostPhotoJob = { id: 'j-lost', date: '2026-12-07', time: '12:30', note: '少油', images: [],
      angleCount: 1, imageInfo: [{ w: 1024, h: 768 }], lang: 'zh', status: 'queued' };
    a.get('state').jobs = [lostPhotoJob];
    await a.get('retryJob')('j-lost');
    assert.equal(ran, false, 'photo job missing photos must NEVER run text-only even with note');
    assert.equal(lostPhotoJob.status, 'error');
    assert.equal(toasts.at(-1)?.m, a.get('t')('photoGone'));
  });

  test('Voice-to-Log gen guards ignore stale recorder callbacks and appendMealNote uses locale-aware separator', () => {
    const inp = { value: '雞胸便當', focus() {} };
    const doc = {
      addEventListener() {}, removeEventListener() {},
      documentElement: { classList: { contains: () => false, add() {}, remove() {}, toggle() {} }, lang: 'zh-Hant' },
      querySelector: sel => (sel === '#mealNoteInput' ? inp : null), querySelectorAll: () => [],
      getElementById: () => null, createElement: () => ({})
    };
    const a = loadApp({ globals: { document: doc } });
    const toasts = [];
    a.ctx.__toasts = toasts;
    a.run('toast = (m, type) => { globalThis.__toasts.push({ m, type }); }; renderVoiceButton = () => {};');

    // Locale-aware separator
    a.run('lang = "zh";');
    a.get('appendMealNote')('少油');
    assert.equal(inp.value, '雞胸便當；少油');
    inp.value = 'chicken bento';
    a.run('lang = "en";');
    a.get('appendMealNote')('less oil');
    assert.equal(inp.value, 'chicken bento; less oil');

    // Stale recorder events from an earlier gen are ignored
    const rec = { mimeType: 'audio/webm' };
    const vc = a.get('voiceCtrl');
    vc.gen = 1;
    a.get('bindGeminiRecorderEvents')(rec, 1);
    vc.gen = 2; // newer session started
    vc.chunks = [];
    vc.totalBytes = 0;
    vc.aborted = false;
    rec.ondataavailable({ data: { size: 500 } });
    assert.equal(vc.chunks.length, 0, 'stale ondataavailable must not mutate active chunks');
    rec.onerror();
    assert.equal(vc.aborted, false, 'stale onerror must not abort active session');
    assert.equal(toasts.length, 0, 'stale onerror must not emit toast');
    rec.onstop();
    assert.equal(toasts.length, 0, 'stale onstop must not trigger finishGeminiVoice');
  });

  test('sanitizeJob and suggestCache hardening: malformed done jobs, unsafe thumb URLs, and invalid suggest slots', () => {
    const a = loadApp();
    const sanitizeJob = a.get('sanitizeJob');
    const badDone = plain(sanitizeJob({ id: 'j1', status: 'done', result: { name: 'x' }, thumb: 'javascript:alert(1)' }));
    assert.equal(badDone.status, 'error', 'done job without result.items must downgrade to error');
    assert.equal(badDone.thumb, '', 'non-data-image thumb must be cleared');

    const badSvgThumb = plain(sanitizeJob({ id: 'j2', status: 'queued', thumb: 'data:image/svg+xml;base64,PHN2Zz4=' }));
    assert.equal(badSvgThumb.thumb, '', 'SVG data URI thumb must be cleared');

    const okJob = plain(sanitizeJob({ id: 'j3', status: 'done', result: { name: 'ok', items: [] }, thumb: 'data:image/jpeg;base64,AAA' }));
    assert.equal(okJob.status, 'done');
    assert.equal(okJob.thumb, 'data:image/jpeg;base64,AAA');

    // suggestMealHtml escapes slot heading & cachedSuggestion strips invalid slots
    const html = a.get('suggestMealHtml')({ slot: '<img src=x onerror=alert(1)>', options: [] }, null);
    assert.doesNotMatch(html, /<img/, 'suggestMealHtml must escape slot heading');
    assert.match(html, /&lt;img/);

    const sig = a.get('suggestCacheSig')();
    a.get('store').set(a.get('STORAGE_KEYS').suggestCache, {
      v: a.get('CONFIG').suggest.promptVersion, date: a.get('todayStr')(), sig,
      slots: ['lunch', '<svg/onload=1>'],
      result: { meals: [{ slot: 'lunch', options: [] }, { slot: '<svg/onload=1>', options: [] }], tip: '', plan: { meals: [] } }
    });
    const cached = plain(a.get('cachedSuggestion')());
    assert.deepEqual(cached.slots, ['lunch']);
    assert.deepEqual(cached.result.meals.map(m => m.slot), ['lunch']);
  });

  test('swapDrinkSweetness returns null on conflicting sweetness; Refine preserves published:true & raw labelKcal; Adaptive TDEE clamps at 6000; demo-only history hides weeklySummary; custom->lose->custom stays clean', () => {
    const a = loadApp();
    const swap = a.get('swapDrinkSweetness');
    const findFood = a.get('findFood');
    for (const [key, sweet, name] of [
      ['美式咖啡（無糖）', '半糖', '美式咖啡半糖'],
      ['黑豆漿（無糖）', '微糖', '黑豆漿微糖'],
      ['珍珠奶茶（全糖）', '無糖', '珍奶無糖'],
      ['烏龍茶（全糖）', '無糖', '烏龍茶無糖'],
      ['紅茶（無糖）', '微糖', '紅茶微糖'],
      ['拿鐵（無糖）', '半糖', '拿鐵半糖']
    ]) {
      const row = findFood(key);
      assert.ok(row, `expected FOOD_TABLE row for ${key}`);
      assert.equal(swap(row, sweet, name), null, `${name} must return null instead of contradicting ${key}`);
    }
    // Valid target row still swaps cleanly
    assert.equal(swap(findFood('珍珠奶茶（全糖）'), '半糖', '珍奶半糖')?.key, '珍珠奶茶（半糖）');

    // serializeRefineItems preserves published:true (unless macroEdited/fromLabel) & raw labelKcal fallback, and buildRefinePrompt mentions published in Rule 2
    const ser = a.get('serializeRefineItems');
    const pubOut = plain(ser([
      { name: '7-11 鮭魚飯糰', weight: 105, proteinPer100g: 5, carbsPer100g: 34, fatPer100g: 3, src: { kind: 'published' } },
      { name: '7-11 飯糰改過', weight: 105, proteinPer100g: 5, carbsPer100g: 34, fatPer100g: 3, macroEdited: true, src: { kind: 'published' } },
      { name: '無糖豆漿', weight: 400, proteinPer100g: 3.6, carbsPer100g: 2.5, fatPer100g: 1.9, fromLabel: true, labelKcal: 155 }
    ]));
    assert.equal(pubOut[0].published, true, 'untouched published item must retain published: true');
    assert.equal(pubOut[1].published, undefined, 'macroEdited item must drop published');
    assert.equal(pubOut[2].published, undefined, 'fromLabel item must not set published');
    assert.equal(pubOut[2].labelKcal, 155, 'raw fromLabel item without d/cal must fall back to labelKcal');
    const refPrompt = a.get('buildRefinePrompt')({ currentName: '餐', currentItems: [], instruction: '改一下' });
    assert.match(refPrompt.system, /fromLabel, published, and labelKcal/);

    // Adaptive TDEE respects ADAPTIVE_TDEE_BOUNDS.max (6000) and disables needsAdjustment when formulaTdee > 6000
    const shift = a.get('shiftDate'), est = a.get('estimateAdaptiveTdee');
    const today = '2026-12-21';
    const highProf = {
      ...plain(a.get('DEFAULT_CALC')),
      gender: 'male', weight: 250, height: 220, age: 18, activity: 1.9, deficit: 15, protein_g_kg: 1.8, fat_pct: 22, goalMode: 'lose'
    };
    assert.ok(a.get('computeMacros')(highProf).tdee > 6000, 'test profile formulaTdee should exceed 6000');
    const highMeals = Array.from({ length: 18 }, (_, i) => ({ date: shift(today, -i), cal: 5500 }));
    const highWeights = [18, 14, 10, 6, 2, 0].map(d => ({ date: shift(today, -d), weight: 250 }));
    const highRes = plain(est(highMeals, highWeights, highProf, today));
    assert.equal(highRes.status, 'ready');
    assert.ok(highRes.impliedTdee <= 6000, `impliedTdee must be <= 6000, got ${highRes.impliedTdee}`);
    assert.ok(highRes.recommendedTdee <= 6000, `recommendedTdee must be <= 6000, got ${highRes.recommendedTdee}`);
    assert.equal(highRes.needsAdjustment, false, 'formulaTdee > 6000 must set needsAdjustment = false');

    // renderHistory hides #weeklySummary on demo-only meals
    const mkCls = (init = []) => {
      const s = new Set(init);
      return { add: (...x) => x.forEach(k => s.add(k)), remove: (...x) => x.forEach(k => s.delete(k)),
        toggle: (k, f) => (f === undefined ? (s.has(k) ? s.delete(k) : s.add(k)) : (f ? s.add(k) : s.delete(k))),
        contains: k => s.has(k) };
    };
    const sumEl = { innerHTML: '', classList: mkCls(['hidden']) };
    const histBody = { innerHTML: '', classList: mkCls() };
    const histAdapt = { innerHTML: '', classList: mkCls(['hidden']) };
    const histDoc = {
      addEventListener() {}, removeEventListener() {},
      documentElement: { classList: mkCls(), lang: 'zh-Hant' },
      querySelector: sel => ({ '#weeklySummary': sumEl, '#historyBody': histBody, '#historyAdaptiveCard': histAdapt }[sel] || null),
      querySelectorAll: () => [], getElementById: () => null, createElement: () => ({})
    };
    const hApp = loadApp({ globals: { document: histDoc } });
    hApp.get('renderHistory')([{ id: 'd1', demo: true, date: '2026-12-07', time: '08:00', name: 'Demo', cal: 450, p: 20, c: 40, f: 20, items: [] }]);
    assert.equal(sumEl.classList.contains('hidden'), true, 'demo-only meals must keep #weeklySummary hidden');
    assert.equal(sumEl.innerHTML, '');

    // applyCalcMode: custom -> recommended -> custom reverts cleanly to non-dirty
    const cApp = loadApp();
    cApp.run('modal.open = () => {}; renderCalc = () => {};');
    cApp.get('db').saveCalcProfile({
      ...plain(cApp.get('DEFAULT_CALC')),
      goalMode: 'custom', deficit: 20, customGoals: { cal: 1900, p: 140, c: 190, f: 65 }
    });
    cApp.get('openGoalModal')();
    assert.equal(cApp.get('dirtyGuard').isDirty('goalModal'), false);
    cApp.get('applyCalcMode')('recommended');
    assert.equal(cApp.get('dirtyGuard').isDirty('goalModal'), true);
    cApp.get('applyCalcMode')('custom');
    assert.equal(cApp.get('dirtyGuard').isDirty('goalModal'), false, 'custom -> recommended -> custom must revert cleanly to non-dirty');
  });
});

describe('v17 Unit 3: local draft persistence, 1-handed grouping, auto-advance, pool cleanup & Claude isolation', () => {
  const JPEG = 'data:image/jpeg;base64,' + Buffer.from('draft-jpeg').toString('base64');

  function mkDraftIdb(seed = new Map()) {
    return {
      putDraftPhoto: async (pid, rec) => { seed.set(pid, rec); return true; },
      getDraftPhoto: async pid => seed.get(pid) || null,
      getDraftPhotos: async pids => {
        const m = new Map();
        for (const id of pids) if (seed.has(id)) m.set(id, seed.get(id));
        return m;
      },
      deleteDraftPhotos: async pids => { for (const id of pids) seed.delete(id); },
      listDraftPhotoIds: async () => [...seed.keys()]
    };
  }

  test('local draft survives app reload without Base64 in localStorage, and supports 1-handed assign + 3/3 auto-advance + discard/Undo', async () => {
    const idbMap = new Map();
    const a = loadApp();
    a.run('renderUploadSlots = () => {}; renderPlates = () => {}; renderAll = () => {}; globalThis.__toasts = []; toast = (m, t, act) => globalThis.__toasts.push({ m, t, act });');
    a.get('registerPhotoHooks')(mkDraftIdb(idbMap));

    // Store 6 burst shots into local pool
    const pids = [];
    for (let i = 0; i < 6; i++) {
      const m = await a.get('storeOneDraftEncoded')({ data: JPEG, thumb: JPEG, tinyThumb: JPEG, info: { w: 1280, h: 960 } }, { toPool: true });
      pids.push(m.pid);
    }
    assert.equal(idbMap.size, 6);
    const rawSaved = a.localStorage.getItem(a.get('STORAGE_KEYS').draft);
    assert.ok(rawSaved, 'draft metadata must persist to STORAGE_KEYS.draft');
    assert.equal(rawSaved.includes('data:image/'), false, 'STORAGE_KEYS.draft must NEVER hold Base64 image data');

    // Simulate closing and reopening the app: fresh VM with same localStorage & IDB
    const b = loadApp({ storage: { [a.get('STORAGE_KEYS').draft]: rawSaved } });
    b.run('renderUploadSlots = () => {}; renderPlates = () => {}; renderAll = () => {}; globalThis.__toasts = []; toast = (m, t, act) => globalThis.__toasts.push({ m, t, act });');
    b.get('registerPhotoHooks')(mkDraftIdb(idbMap));
    await b.get('initCaptureDraft')();
    assert.equal(b.get('draftTotalCount')(), 6, 'all 6 draft photos must hydrate after app reopen');

    // Assign 3 photos into course 1 -> must auto-advance activeGroupId to course 2
    b.get('assignPoolPhoto')(pids[0]);
    b.get('assignPoolPhoto')(pids[1]);
    const g1Id = b.run('draftState.activeGroupId');
    b.get('assignPoolPhoto')(pids[2]);
    const g2Id = b.run('draftState.activeGroupId');
    assert.notEqual(g2Id, g1Id, 'reaching 3/3 with remaining pool photos must auto-advance activeGroupId');
    assert.match(b.get('__toasts').at(-1).m, /已滿 3 張/);

    // Discard remaining 3 unselected pool photos, then Undo restores them in both memory and IDB
    await b.get('discardUnselectedPool')();
    assert.equal(b.run('draftState.pool.length'), 0);
    assert.equal(idbMap.size, 3, 'discarding unselected pool must delete their IDB records');
    const undo = b.get('__toasts').at(-1)?.act;
    assert.ok(undo && typeof undo.run === 'function');
    await undo.run();
    assert.equal(b.run('draftState.pool.length'), 3, 'Undo must restore discarded pool photos');
    assert.equal(idbMap.size, 6, 'Undo must re-persist restored photos into IDB');

    // Split remaining 3 pool photos each into its own course, then merge course 3 into course 2 (1 + 1 <= 3)
    b.get('splitEachPoolToGroups')();
    const groupsBefore = plain(b.run('draftState.groups'));
    assert.equal(groupsBefore.length, 4, 'course 1 (3 photos) + 3 single-photo courses = 4');
    b.get('mergeDraftGroupUp')(groupsBefore[2].id);
    const groupsAfter = plain(b.run('draftState.groups'));
    assert.equal(groupsAfter.length, 3);
    assert.equal(groupsAfter[1].photos.length, 2, 'course 3 merged into course 2');
  });

  test('enforces 24-photo pool ceiling, 12-photo selection ceiling, stale detection, Claude isolation, and atomic draft submit', async () => {
    const idbMap = new Map();
    const savedJobs = [];
    const a = loadApp();
    a.run('renderUploadSlots = () => {}; renderPlates = () => {}; renderAll = () => {}; renderJobs = () => {}; toast = () => {}; runJob = () => {};');
    a.get('registerPhotoHooks')({
      ...mkDraftIdb(idbMap),
      saveForJob: async (job, imgs) => { savedJobs.push({ id: job.id, count: imgs.length, groups: job.groups.length }); return true; }
    });

    // Pool cap at 24
    for (let i = 0; i < 24; i++) {
      const res = await a.get('storeOneDraftEncoded')({ data: JPEG, thumb: JPEG, tinyThumb: JPEG }, { toPool: true });
      assert.ok(res && res !== 'limit');
    }
    const over = await a.get('storeOneDraftEncoded')({ data: JPEG, thumb: JPEG, tinyThumb: JPEG }, { toPool: true });
    assert.equal(over, 'limit', '25th photo must be blocked by maxDraftPool = 24');

    // Split caps selected photos at 12 (leaving 12 unselected in pool)
    a.get('splitEachPoolToGroups')();
    assert.equal(a.get('draftSelectedCount')(), 12);
    assert.equal(a.run('draftState.pool.length'), 12);

    // Default autoCleanPool is false (unselected pool photos are preserved unless user opts in)
    assert.equal(a.run('draftState.autoCleanPool'), false, 'autoCleanPool must default to false');

    // Flag photo 0 as nutrition label, opt into autoCleanPool, and submit -> atomic handoff saves 12 photos & auto-cleans remaining 12 pool photos
    a.run('draftState.autoCleanPool = true; draftState.groups[0].photos[0].isLabel = true; draftState.groups[1].sharePct = 50;');
    await a.get('submitDraftAnalysis')();
    assert.equal(savedJobs.length, 1);
    assert.equal(savedJobs[0].count, 12);
    assert.equal(savedJobs[0].groups, 12);
    assert.equal(a.get('draftTotalCount')(), 0, 'submitted + auto-cleaned draft must be empty after commit');
    assert.equal(idbMap.size, 0, 'all 24 draft-* IDB records must be deleted after commit');
    const submitted = plain(a.get('state').jobs.at(-1));
    assert.deepEqual(submitted.groups[0].labelFlags, [true]);
    assert.equal(submitted.groups[1].sharePct, 50);

    // Stale cross-day draft detection
    assert.equal(a.get('isDraftStale')({ date: '2026-01-01', updatedAt: Date.now(), pool: [{ pid: 'x' }], groups: [], staleDismissed: false }), true);

    // Claude isolation: WebRTC disabled, degraded warning active, STORAGE_KEYS.draft never written
    const cl = loadApp({ globals: { NUTRILENS_PROVIDER: 'claude' } });
    cl.run('renderUploadSlots = () => {}; renderPlates = () => {};');
    assert.equal(cl.get('burstCamera').canUseWebRTC(), false);
    await cl.get('storeOneDraftEncoded')({ data: JPEG, thumb: JPEG, tinyThumb: JPEG }, { toPool: true });
    assert.equal(cl.get('hasDegradedDraftWork')(), true);
    assert.equal(cl.localStorage.getItem(cl.get('STORAGE_KEYS').draft), null);
  });
});

describe('v17 Golden-5 regressions: text-only submit, merge TOCTOU/COW Undo, batch meta, perfLog opCounted, refine labelFlags & share scaling', () => {
  test('text-only submitAnalysis succeeds with zero photos when legacy #preview/#placeholder/#clearBtn nodes are absent', async () => {
    const mkEl = (id = '', value = '') => {
      const cls = new Set();
      return {
        id, value, textContent: '', innerHTML: '', dataset: {}, checked: false, disabled: false,
        classList: {
          add: (...c) => c.forEach(x => cls.add(x)),
          remove: (...c) => c.forEach(x => cls.delete(x)),
          toggle: (c, f) => (f === undefined ? (cls.has(c) ? cls.delete(c) : cls.add(c)) : (f ? cls.add(c) : cls.delete(c))),
          contains: c => cls.has(c)
        },
        querySelector: () => null, querySelectorAll: () => [],
        setAttribute() {}, removeAttribute() {}, scrollIntoView() {}
      };
    };
    const els = new Map([
      ['#mealNoteInput', mkEl('mealNoteInput', '無糖豆漿 400ml 加茶葉蛋 2 顆')],
      ['#refChecks', mkEl('refChecks')],
      ['#nutritionLabelCheck', mkEl('nutritionLabelCheck')]
    ]);
    const doc = {
      addEventListener() {}, removeEventListener() {}, hidden: false, title: '', body: { style: {} },
      documentElement: { classList: mkEl().classList, lang: 'zh-Hant' },
      querySelector: sel => els.get(sel) || null,
      querySelectorAll: () => [],
      getElementById: id => els.get('#' + id) || null,
      createElement: () => mkEl()
    };
    const a = loadApp({ globals: { document: doc } });
    a.run('store.setStr(STORAGE_KEYS.apiKey, "AIzaTestKey123"); renderAll = () => {}; renderJobs = () => {}; renderPlates = () => {}; runJob = () => {};');
    // Must not throw TypeError when legacy 3-slot nodes do not exist in v17 DOM
    await a.get('submitAnalysis')();
    const jobs = plain(a.get('state').jobs);
    assert.equal(jobs.length, 1, 'text-only submitAnalysis must enqueue a job without crashing');
    assert.equal(jobs[0].note, '無糖豆漿 400ml 加茶葉蛋 2 顆');
    assert.equal(jobs[0].images.length, 0);
  });

  test('mergeAnalysisIntoExisting reloads full getForJob photos, restores meal + analysis on COW Undo, and aborts cleanly on TOCTOU', async () => {
    const mkEl = (id = '') => {
      const cls = new Set();
      return {
        id, value: '', textContent: '', innerHTML: '', dataset: {},
        classList: {
          add: (...c) => c.forEach(x => cls.add(x)),
          remove: (...c) => c.forEach(x => cls.delete(x)),
          toggle: (c, f) => (f === undefined ? (cls.has(c) ? cls.delete(c) : cls.add(c)) : (f ? cls.add(c) : cls.delete(c))),
          contains: c => cls.has(c)
        },
        querySelector: () => null, querySelectorAll: () => [],
        setAttribute() {}, removeAttribute() {}, scrollIntoView() {}
      };
    };
    const els = new Map(['resMealName', 'analysisResultBox', 'portionSlider', 'portionPctText', 'mergeMealBtn', 'mergeMealBtnText']
      .map(id => ['#' + id, mkEl(id)]));
    const doc = {
      addEventListener() {}, removeEventListener() {}, hidden: false, title: '', body: { style: {} },
      documentElement: { classList: mkEl().classList, lang: 'zh-Hant' },
      querySelector: sel => els.get(sel) || null, querySelectorAll: () => [],
      getElementById: id => els.get('#' + id) || null, createElement: () => mkEl()
    };
    const a = loadApp({ globals: { document: doc } });
    a.run('__t = []; toast = (m, type, act) => __t.push({ m, type, act }); renderAll = () => {}; renderJobs = () => {}; renderAnalysis = () => {};');
    const today = a.get('todayStr')();
    const fullThree = ['data:image/jpeg;base64,A1', 'data:image/jpeg;base64,A2', 'data:image/jpeg;base64,A3'];
    a.get('db').saveMeals([{
      id: 'm-target', date: today, time: '18:30', name: '合菜', angleCount: 2, photoId: 'p-old',
      cal: 600, p: 40, c: 50, f: 22, items: [{ name: '白飯', weight: 200, cal: 300, p: 6, c: 66, f: 1 }]
    }]);
    let appendedArgs = null;
    const removedIds = [];
    a.get('registerPhotoHooks')({
      getForJob: async id => (id === 'job-3p' ? fullThree : []),
      appendToMeal: async (pid, imgs, opts) => {
        appendedArgs = { pid, count: imgs.length, captions: opts?.captions };
        return { photoId: 'p-cow-new', count: 5 };
      },
      removeById: async id => { removedIds.push(id); }
    });

    // 1. a.images has only 1 thumbnail while angleCount === 3 -> must reload all 3 via getForJob
    a.get('state').analysis = {
      name: '加點三道', reasoning: '說明', angleCount: 3, jobId: 'job-3p', photoId: 'job-3p',
      date: today, time: '19:10', images: [fullThree[0]], slots: [0, 1, 2],
      items: [a.get('toEditableItem')({ name: '甜點', weight: 100, cal: 250, p: 5, c: 30, f: 12 })],
      baseItems: []
    };
    a.get('state').portion = 1;
    await a.get('mergeAnalysisIntoExisting')({ dataset: { targetId: 'm-target' } });
    assert.equal(appendedArgs.count, 3, 'merge must reload all 3 job photos instead of truncating to 1 thumb');
    assert.equal(a.get('db').meals()[0].photoId, 'p-cow-new');
    assert.equal(a.get('state').analysis, null);

    // Undo restores original meal (p-old, angleCount 2), removes p-cow-new, AND restores state.analysis with all 3 images
    a.get('__t').at(-1).act.run();
    assert.equal(a.get('db').meals()[0].photoId, 'p-old');
    assert.equal(a.get('db').meals()[0].angleCount, 2);
    assert.deepEqual(removedIds, ['p-cow-new']);
    assert.ok(a.get('state').analysis, 'Undo must restore state.analysis so user does not lose unmerged result');
    assert.equal(a.get('state').analysis.images.length, 3);

    // 2. TOCTOU: if target meal disappears while appendToMeal awaits, abort and clean up newly created photoId
    let resolveAppend;
    a.get('registerPhotoHooks')({
      getForJob: async () => fullThree,
      appendToMeal: () => new Promise(r => { resolveAppend = () => r({ photoId: 'p-orphan-cow', count: 5 }); }),
      removeById: async id => { removedIds.push(id); }
    });
    const mergeP = a.get('mergeAnalysisIntoExisting')({ dataset: { targetId: 'm-target' } });
    await Promise.resolve();
    await Promise.resolve();
    a.get('db').saveMeals([]); // concurrent deletion during await
    resolveAppend();
    await mergeP;
    assert.ok(removedIds.includes('p-orphan-cow'), 'TOCTOU abort must delete orphaned copy-on-write photoId');
    assert.ok(a.get('state').analysis, 'TOCTOU abort must preserve state.analysis');
  });

  test('mergeBatchGroupResults aggregates real meta fields without NaN and applyGroupShare scales extra fat/label fields', () => {
    const a = loadApp();
    const g1 = {
      name: '牛排', reasoning: '第 1 道說明', angleCount: 2, refCount: 1, modelUsed: 'gemini-3-flash-preview',
      precise: true, totalMs: 3200,
      meta: { ms: 3200, attempts: 1, thoughts: 120, prompt: 800, out: 150, cached: 400, searches: ['牛排熱量'], searchOffered: true, thinkingLevel: 'medium', claude: false },
      items: [{
        name: '肋眼', weight: 200, cal: 500, p: 40, c: 2, f: 36,
        src: { kind: 'model', key: '肋眼', oilG: 6, drizzleG: 4, sauceOilG: 2, soupOilG: 0, packageKcal: 500, labelKcal: 500, estimates: [190, 210] }
      }]
    };
    const g2 = {
      name: '拉麵', reasoning: '第 2 道說明', angleCount: 1, refCount: 0, modelUsed: 'gemini-3-flash-preview',
      precise: true, totalMs: 2800,
      meta: { ms: 2800, attempts: 2, thoughts: 80, prompt: 600, out: 120, cached: 0, searches: ['拉麵熱量', '牛排熱量'], searchOffered: true, thinkingLevel: 'medium', claude: false },
      items: [{
        name: '拉麵', weight: 400, cal: 600, p: 20, c: 70, f: 24,
        src: { kind: 'model', key: '拉麵', oilG: 0, drizzleG: 0, sauceOilG: 0, soupOilG: 12, estimates: [380, 420] }
      }]
    };
    const scaled1 = plain(a.get('applyGroupShare')(g1, 50));
    assert.equal(scaled1.items[0].src.drizzleG, 2);
    assert.equal(scaled1.items[0].src.sauceOilG, 1);
    assert.equal(scaled1.items[0].src.packageKcal, 250);
    assert.equal(scaled1.items[0].src.labelKcal, 250);
    assert.deepEqual(scaled1.items[0].src.estimates, [95, 105]);

    const merged = plain(a.get('mergeBatchGroupResults')([
      { group: { id: 'g1', sharePct: 50, photos: [{ pid: '1' }, { pid: '2' }] }, result: g1 },
      { group: { id: 'g2', sharePct: 100, photos: [{ pid: '3' }] }, result: g2 }
    ], 'zh'));
    assert.equal(merged.meta.ms, 6000);
    assert.equal(merged.meta.attempts, 3);
    assert.equal(merged.meta.thoughts, 200);
    assert.equal(merged.meta.prompt, 1400);
    assert.equal(merged.meta.out, 270);
    assert.equal(merged.meta.cached, 400);
    assert.deepEqual(merged.meta.searches, ['牛排熱量', '拉麵熱量']);
    assert.equal(merged.meta.thinkingLevel, 'medium');
    const metaText = a.get('analysisMetaText')(merged);
    assert.doesNotMatch(metaText, /NaN|undefined/);
    assert.match(metaText, /6\.0/);
  });

  test('perfLog.upsert tracks opCounted across aborted-then-retried attempts and normalizeRefineOpts preserves labelFlags', () => {
    const a = loadApp();
    const perfLog = a.get('perfLog');
    const apiUsage = a.get('apiUsage');
    const at = new Date().toISOString();
    // 1. First attempt aborted -> ops stays 0
    perfLog.upsert({
      id: 'job-retry-op', at, mode: 'standard', status: 'aborted', totalMs: 1200,
      runs: [{ model: 'gemini-3-flash-preview', result: 'aborted', prompt: 0, out: 0, thoughts: 0, cached: 0 }]
    });
    assert.equal(Object.keys(plain(apiUsage.get()).byDate).length, 0, 'aborted attempt must not count op');

    // 2. Retry succeeds -> ops increments to 1
    perfLog.upsert({
      id: 'job-retry-op', at, mode: 'standard', status: 'ok', totalMs: 2400,
      runs: [{ model: 'gemini-3-flash-preview', result: 'ok', prompt: 900, out: 180, thoughts: 40, cached: 0 }]
    });
    const dKey2 = Object.keys(plain(apiUsage.get()).byDate)[0];
    assert.equal(plain(apiUsage.get()).byDate[dKey2].ops, 1, 'retry after abort must increment day ops to 1');
    assert.equal(plain(apiUsage.get()).byDate[dKey2].byKind.analyze.ops, 1);

    // 3. Second billable course upsert on same job -> ops stays 1 (no double-count), calls increments to 2
    perfLog.upsert({
      id: 'job-retry-op', at, mode: 'standard', status: 'ok', totalMs: 2000,
      runs: [{ model: 'gemini-3-flash-preview', result: 'ok', prompt: 700, out: 150, thoughts: 30, cached: 0 }]
    });
    assert.equal(plain(apiUsage.get()).byDate[dKey2].ops, 1, 'subsequent batch course must not double-count op');
    assert.equal(plain(apiUsage.get()).byDate[dKey2].calls, 2, 'subsequent batch course must count its API call');

    // 4. normalizeRefineOpts preserves per-photo labelFlags
    a.run('store.setStr(STORAGE_KEYS.apiKey, "AIzaTestKey123");');
    const norm = plain(a.get('normalizeRefineOpts')({
      currentName: '便當', currentItems: [], instruction: '少飯',
      images: ['img1', 'img2'], labelFlags: [false, true], hasNutritionLabel: true
    }));
    assert.deepEqual(norm.labelFlags, [false, true]);
  });
});

describe('v17.1 P0-P3 audit fixes: Option A chooser, iOS burst camera, autoCleanPool default & UX state guards', () => {
  const JPEG = 'data:image/jpeg;base64,/9j/4AAQ';
  const mkDraftIdb = (map = new Map()) => ({
    putDraftPhoto: async (pid, rec) => { map.set(pid, rec); return true; },
    getDraftPhotos: async pids => {
      const out = new Map();
      for (const pid of pids) if (map.has(pid)) out.set(pid, map.get(pid));
      return out;
    },
    deleteDraftPhotos: async pids => { for (const pid of pids) map.delete(pid); },
    clearDraftPhotos: async () => { map.clear(); }
  });

  test('Option A capture chooser routes shoot-meal & draft-next-course, and clearLocalDraft resets pendingIngestMode', async () => {
    const { app: a, body, mkEl } = makePhase1Dom({ storage: { nutrilens_lang_v1: 'zh' } });
    const opened = [];
    const clicks = [];
    const choiceTitle = mkEl('h3', { id: 'captureChoiceTitle' });
    const burstLbl = mkEl('div', { id: 'captureChoiceBurstLabel' });
    const burstDesc = mkEl('div', { id: 'captureChoiceBurstDesc' });
    const galInp = mkEl('input', { id: 'galleryInput' });
    galInp.click = () => clicks.push('gallery');
    const camInp = mkEl('input', { id: 'cameraInput' });
    camInp.click = () => clicks.push('camera');
    body.append(choiceTitle, burstLbl, burstDesc, galInp, camInp);
    a.ctx.__opened = opened;
    a.run(`
      modal.open = id => globalThis.__opened.push(id);
      modal.close = () => {};
      renderUploadSlots = () => {}; renderPlates = () => {};
    `);

    // 1. Empty draft: shoot-meal opens captureChoiceModal with auto mode
    a.get('focusCaptureTrigger')({ openPicker: true });
    assert.deepEqual(opened, ['captureChoiceModal']);
    assert.equal(choiceTitle.dataset.i18n, 'capChoiceTitle');

    // 2. draft-next-course opens captureChoiceModal with new-group mode; picking gallery sets pendingIngestMode
    a.get('ACTIONS')['draft-next-course']();
    assert.equal(choiceTitle.dataset.i18n, 'capChoiceNextTitle');
    a.get('ACTIONS')['capture-choice-gallery']();
    assert.equal(a.run('pendingIngestMode'), 'new-group');
    assert.deepEqual(clicks, ['gallery']);

    // 3. clearLocalDraft resets pendingIngestMode back to 'auto'
    await a.get('clearLocalDraft')({ deletePhotos: false });
    assert.equal(a.run('pendingIngestMode'), 'auto');
  });

  test('burstCamera opens modal BEFORE getUserMedia, falls back inline on rejection, and finalizes simple/new-group on modal close', async () => {
    const { app: a, body, mkEl } = makePhase1Dom({ storage: { nutrilens_lang_v1: 'zh' } });
    const idbMap = new Map();
    const order = [];
    const camModal = mkEl('div', { id: 'cameraModal' });
    const video = mkEl('video', { id: 'cameraVideo' });
    video.play = async () => {};
    const loadOv = mkEl('div', { id: 'cameraLoadingOverlay' });
    const fbOv = mkEl('div', { id: 'cameraFallbackOverlay' });
    const fbMsg = mkEl('p', { id: 'cameraFallbackMsg' });
    const shutter = mkEl('button', { id: 'cameraShutterBtn' });
    const hint = mkEl('div', { id: 'cameraHintPill' });
    const doneBtn = mkEl('button', { id: 'cameraDoneBtn' });
    const strip = mkEl('div', { id: 'cameraStrip' });
    const camInp = mkEl('input', { id: 'cameraInput' });
    let asyncCamClicked = false;
    camInp.click = () => { asyncCamClicked = true; };
    body.append(camModal, video, loadOv, fbOv, fbMsg, shutter, hint, doneBtn, strip, camInp);

    a.ctx.__order = order;
    a.get('registerPhotoHooks')(mkDraftIdb(idbMap));
    a.run(`
      modal.open = id => { globalThis.__order.push('open:' + id); $('#' + id)?.classList.add('open'); };
      modal.close = () => { camModal?.classList?.remove('open'); };
      renderUploadSlots = () => {}; renderPlates = () => {}; toast = () => {};
    `);
    a.ctx.navigator = {
      userAgent: 'iPhone',
      mediaDevices: {
        getUserMedia: async () => {
          order.push('getUserMedia');
          throw Object.assign(new Error('Permission denied'), { name: 'NotAllowedError' });
        }
      }
    };

    // Rejection path: modal MUST open before getUserMedia, fallback overlay visible, NO async cameraInput.click()
    await a.get('burstCamera').open({ mode: 'auto' });
    assert.deepEqual(order, ['open:cameraModal', 'getUserMedia']);
    assert.equal(fbOv.classList.contains('hidden'), false, 'fallback overlay must be shown on camera rejection');
    assert.equal(asyncCamClicked, false, 'must never call cameraInput.click() asynchronously after await');

    // Simple collapse with existing 1 photo + 2 burst shots -> closing via onModalClosed moves shots into Group 1
    const p1 = await a.get('storeOneDraftEncoded')({ data: JPEG, thumb: JPEG, tinyThumb: JPEG }, { toPool: true });
    a.get('assignPoolPhoto')(p1.pid);
    const p2 = await a.get('storeOneDraftEncoded')({ data: JPEG, thumb: JPEG, tinyThumb: JPEG }, { toPool: true });
    const p3 = await a.get('storeOneDraftEncoded')({ data: JPEG, thumb: JPEG, tinyThumb: JPEG }, { toPool: true });
    a.run(`
      burstCamera.wasSimpleEligible = true;
      burstCamera.simpleBaseCount = 1;
      burstCamera.ingestMode = 'auto';
      burstCamera.sessionPids = [${JSON.stringify(p2.pid)}, ${JSON.stringify(p3.pid)}];
    `);
    a.get('burstCamera').onModalClosed();
    await new Promise(r => setTimeout(r, 15));
    assert.equal(a.run('draftState.pool.length'), 0, '2 burst shots + 1 existing must collapse into simple mode');
    assert.equal(a.run('draftState.groups[0].photos.length'), 3);

    // new-group mode creates a new Course group on finalizeSession
    const p4 = await a.get('storeOneDraftEncoded')({ data: JPEG, thumb: JPEG, tinyThumb: JPEG }, { toPool: true });
    a.run(`
      burstCamera.ingestMode = 'new-group';
      burstCamera.sessionPids = [${JSON.stringify(p4.pid)}];
    `);
    a.get('burstCamera').finalizeSession({ notify: false });
    assert.equal(a.run('draftState.groups.length'), 2, 'new-group burst session must create Course 2');
    assert.equal(a.run('draftState.groups[1].photos.length'), 1);
  });

  test('default autoCleanPool=false preserves unselected pool photos after draft submit', async () => {
    const idbMap = new Map();
    const a = loadApp();
    a.run('renderUploadSlots = () => {}; renderPlates = () => {}; renderAll = () => {}; renderJobs = () => {}; toast = () => {}; runJob = () => {};');
    a.get('registerPhotoHooks')({ ...mkDraftIdb(idbMap), saveForJob: async () => true });

    const p1 = await a.get('storeOneDraftEncoded')({ data: JPEG, thumb: JPEG, tinyThumb: JPEG }, { toPool: true });
    a.get('assignPoolPhoto')(p1.pid);
    await a.get('storeOneDraftEncoded')({ data: JPEG, thumb: JPEG, tinyThumb: JPEG }, { toPool: true });
    await a.get('storeOneDraftEncoded')({ data: JPEG, thumb: JPEG, tinyThumb: JPEG }, { toPool: true });
    assert.equal(a.run('draftState.autoCleanPool'), false);
    await a.get('submitDraftAnalysis')();
    assert.equal(a.run('draftState.pool.length'), 2, 'unselected pool photos must stay preserved by default');
    assert.equal(idbMap.size, 2, 'unselected pool IDB blobs must remain intact');
  });

  test('UX state guards: mealTime activeElement, setPortion --progress, paid cooldown, custom goal weight sync, merge lock, suggest guards, voice cancel & clearAll perfLog', async () => {
    const { app: a, body, mkEl } = makePhase1Dom({ storage: { nutrilens_lang_v1: 'zh' } });
    // 1. mealTime.refresh must not overwrite focused input
    const timeInp = mkEl('input', { id: 'mealTimeInput', value: '09:15' });
    const slider = mkEl('input', { id: 'portionSlider', value: '100', attrs: { min: '10', max: '200' } });
    slider.min = '10'; slider.max = '200';
    const props = {};
    slider.style = { setProperty: (k, v) => { props[k] = v; } };
    const pctTxt = mkEl('span', { id: 'portionPctText' });
    const syncCb = mkEl('input', { id: 'syncWeightOnSaveGoal', type: 'checkbox', checked: true });
    body.append(timeInp, slider, pctTxt, syncCb);

    a.ctx.document.activeElement = timeInp;
    a.get('mealTime').auto = true;
    a.get('mealTime').refresh();
    assert.equal(timeInp.value, '09:15', 'focused #mealTimeInput must not be overwritten');
    a.ctx.document.activeElement = null;

    // 2. setPortion syncs CSS --progress
    a.get('setPortion')(105);
    assert.equal(props['--progress'], '50%', 'setPortion(105) on 10..200 slider must set --progress to 50%');

    // 3. Paid-tier diagnostics renders active cooldowns + clear-cooldown button
    const paidHtml = a.get('diagTopSectionHtml')({
      fx: { rate: 32.1, cached: true, sourceDate: '2026-12-17' },
      today: { twd: 1.5, usd: 0.05, ops: 2, calls: 3, byModel: [] },
      monthTotals: { twd: 10, usd: 0.31, ops: 10, calls: 15 },
      activeCooldowns: [{ model: 'gemini-2.5-flash', remainMin: 8 }]
    }, true);
    assert.match(paidHtml, /data-action="clear-cooldown"/, 'paid tier must expose clear-cooldown when models are cooled down');
    assert.match(paidHtml, /2\.5-flash/);

    // 4. Custom goal mode never syncs body weight even when #syncWeightOnSaveGoal is checked
    a.run('modal.close = () => {}; toast = () => {}; renderAll = () => {};');
    a.run('state.calcDraft = { ...DEFAULT_CALC, goalMode: "custom", weight: 88, customGoals: { cal: 1900, p: 150, c: 190, f: 60 } };');
    a.get('applyGoals')();
    assert.equal(a.get('db').weights().length, 0, 'custom goal mode must not log hidden draft weight');

    // 5. saveAnalysisAsMeal is blocked while mergingMeal is true
    const mealsBefore = a.get('db').meals().length;
    a.run('mergingMeal = true; state.analysis = { name: "test", items: [{ name: "雞胸", weight: 100, d: { cal: 165, p: 31, c: 0, f: 3.6 } }] };');
    a.get('saveAnalysisAsMeal')();
    assert.equal(a.get('db').meals().length, mealsBefore, 'saveAnalysisAsMeal must bail out during active merge');
    a.run('mergingMeal = false; state.analysis = null;');

    // 6. toggleSuggestPlace is a no-op when suggest.busy is true; runSuggest guards offline inline
    a.run('store.setStr(STORAGE_KEYS.apiKey, "AIzaOfflineSuggestKey"); renderSuggest = () => {};');
    a.run('state.suggest = { busy: true, places: ["home"], slots: ["dinner"], prefs: {}, results: null, error: "" };');
    a.get('toggleSuggestPlace')('convenience');
    assert.deepEqual(plain(a.get('state').suggest.places), ['home'], 'toggleSuggestPlace must ignore clicks while busy');
    a.run('state.suggest.busy = false;');
    a.ctx.navigator = { onLine: false, userAgent: 'node' };
    await a.get('runSuggest')();
    assert.equal(a.get('state').suggest.error, a.get('t')('suggestOffline'), 'runSuggest must set inline offline error');

    // 7. Voice transcribing stays clickable to cancel & aborts cleanly
    const vBtn = mkEl('button', { id: 'voiceNoteBtn' });
    const vIc = mkEl('svg', { id: 'voiceNoteIcon' });
    const vTxt = mkEl('span', { id: 'voiceNoteText' });
    vBtn.append(vIc, vTxt);
    body.append(vBtn);
    a.ctx.navigator = { onLine: true, userAgent: 'node', mediaDevices: { getUserMedia: async () => ({ getTracks: () => [] }) } };
    a.ctx.MediaRecorder = class { static isTypeSupported() { return true; } };
    let aborted = false;
    a.run(`state.voice = { status: 'transcribing', startedAt: Date.now() };`);
    a.get('voiceCtrl').abortCtrl = { abort: () => { aborted = true; } };
    a.get('renderVoiceButton')();
    assert.equal(vBtn.disabled, false, 'voice button must stay clickable during transcribing to cancel');
    a.get('toggleVoiceInput')();
    assert.equal(aborted, true, 'tapping voice button during transcribing must abort active request');
    assert.equal(a.get('state').voice.status, 'idle');

    // 8. clearAll clears perfLog
    a.get('perfLog').push({ id: 'p1', at: new Date().toISOString(), status: 'ok', totalMs: 500, runs: [] });
    assert.equal(a.get('perfLog').all().length, 1);
    a.run('renderRefRow = () => {}; renderRefManage = () => {}; renderFavManage = () => {}; renderJobs = () => {}; renderAnalysis = () => {};');
    a.get('clearAll')();
    assert.equal(a.get('perfLog').all().length, 0, 'clearAll must clear perfLog diagnostics');

    // 9. itemSourceText never leaks undefined / method_undefined when optional fields are omitted
    const partialSrc = a.get('itemSourceText')({ kind: 'table', key: '牛小排', oilG: 4 });
    assert.doesNotMatch(partialSrc, /undefined|method_/, 'itemSourceText must guard omitted srcName and method');
    assert.match(partialSrc, /查表：牛小排/);
  });
});
