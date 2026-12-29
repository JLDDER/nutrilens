import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadApp, plain } from './load.mjs';

const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

describe('v19 Phase 0 — CRITICAL state, transaction, trust-boundary, A11y & cache regressions', () => {
  test('C-1: mergeAnalysisIntoExisting Undo succeeds on shared dish (sharePct !== 100) and preserves photo when meal was edited before Undo', async () => {
    const meals = [{
      id: 'm1', date: '2026-12-28', time: '12:00', name: '共享炸雞', angleCount: 1, reasoning: '',
      cal: 300, p: 25, c: 10, f: 18, photoId: 'p-orig',
      items: [{ name: '炸雞', weight: 100, cal: 300, p: 25, c: 10, f: 18, sharePct: 50 }]
    }];
    const removed = [];
    const toasts = [];
    const fakeEl = () => ({
      value: '', textContent: '', innerHTML: '', disabled: false, dataset: {},
      classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
      setAttribute() {}, removeAttribute() {}, focus() {}, scrollIntoView() {}
    });
    const els = new Map([['#resMealName', Object.assign(fakeEl(), { value: '加點湯' })]]);
    const app = loadApp({ storage: { nutrilens_meals_v1: JSON.stringify(meals) } });
    app.ctx.document.querySelector = sel => (sel === '#resMealName'
      ? { value: '加點湯', classList: { add() {}, remove() {}, toggle() {}, contains: () => false }, style: {}, dataset: {} }
      : null);
    app.run(`
      renderAll = () => {}; renderAnalysis = () => {}; renderJobs = () => {}; setPortion = () => {}; setSaveMergeBusy = () => {};
    `);
    const hooks = app.get('photoHooks');
    let nextId = 0;
    app.get('registerPhotoHooks')({
      appendToMeal: async () => ({ photoId: `p-merged-${++nextId}`, count: 2 }),
      removeById: async id => { removed.push(id); },
      getForJob: async () => []
    });
    app.run(`toast = (msg, type, action) => { globalThis.__toasts.push({ msg, type, action }); };`);
    app.ctx.__toasts = toasts;

    // Case A: sharePct !== 100 must match canonical snapshot and cleanly revert meal + delete created photo
    const analysisA = {
      name: '加點湯', date: '2026-12-28', time: '12:10', angleCount: 1, reasoning: '',
      images: ['data:image/jpeg;base64,AAAA'],
      items: [{ name: '貢丸湯', weight: 200, d: { cal: 0.5, p: 0.03, c: 0.02, f: 0.03 }, sharePct: 50 }]
    };
    app.get('state').analysis = analysisA;
    app.get('state').portion = 1;
    await app.get('mergeAnalysisIntoExisting')({ dataset: { targetId: 'm1' } });
    assert.equal(app.get('db').meals()[0].photoId, 'p-merged-1');
    const undoA = toasts.at(-1)?.action;
    assert.ok(undoA && typeof undoA.run === 'function', 'merge toast should expose Undo');
    undoA.run();
    assert.equal(app.get('db').meals()[0].photoId, 'p-orig', 'shared-dish merge must revert cleanly on Undo');
    assert.deepEqual(removed, ['p-merged-1'], 'reverted merge must clean up newly created COW photo');
    assert.ok(app.get('state').analysis, 'analysis restored after clean revert');

    // Case B: meal edited before Undo must NOT revert, must NOT delete createdPhotoId, and must NOT restore analysis
    removed.length = 0;
    app.get('state').analysis = analysisA;
    await app.get('mergeAnalysisIntoExisting')({ dataset: { targetId: 'm1' } });
    assert.equal(app.get('db').meals()[0].photoId, 'p-merged-2');
    const cur = app.get('db').meals();
    cur[0].name = '手動修改過的名字';
    app.get('db').saveMeals(cur);
    const undoB = toasts.at(-1)?.action;
    undoB.run();
    assert.equal(app.get('db').meals()[0].name, '手動修改過的名字');
    assert.equal(app.get('db').meals()[0].photoId, 'p-merged-2');
    assert.deepEqual(removed, [], 'must NOT delete createdPhotoId when meal revert was skipped');
    assert.equal(app.get('state').analysis, null, 'must NOT restore analysis when meal revert was skipped');
  });

  test('C-2: importJSON rolls back all keys atomically on QuotaExceededError and preserves storageFail toast', () => {
    const initGoals = { cal: 2000, p: 150, c: 200, f: 65 };
    const initMeals = [{ id: 'keep-1', date: '2026-12-28', time: '08:00', name: '舊早餐', cal: 400, p: 20, c: 50, f: 12, items: [] }];
    const app = loadApp({
      storage: {
        nutrilens_goals_v1: JSON.stringify(initGoals),
        nutrilens_meals_v1: JSON.stringify(initMeals)
      }
    });
    // Simulate QuotaExceededError specifically when writing nutrilens_meals_v1
    const origSet = app.localStorage.setItem;
    app.localStorage.setItem = (k, v) => {
      if (k === 'nutrilens_meals_v1' && String(v).includes('big-import')) {
        throw Object.assign(new Error('QuotaExceededError'), { name: 'QuotaExceededError' });
      }
      return origSet(k, v);
    };
    const toasts = [];
    let cleared = 0, closed = 0, done = 0;
    app.ctx.__toasts = toasts;
    app.run(`
      toast = (msg, type) => { globalThis.__toasts.push({ msg, type }); };
      clearToasts = () => { globalThis.__cleared++; };
      modal.close = () => { globalThis.__closed++; };
      renderAll = () => {};
      globalThis.FileReader = class {
        readAsText(f) { this.onload({ target: { result: f.text } }); }
      };
    `);
    app.ctx.__cleared = 0;
    app.ctx.__closed = 0;

    app.get('importJSON')({
      text: JSON.stringify({
        goals: { cal: 1500, p: 120, c: 120, f: 50 },
        goalHistory: [{ from: '2026-12-01', cal: 1500, p: 120, c: 120, f: 50 }],
        weights: [{ date: '2026-12-28', weight: 65 }],
        meals: [{ id: 'big-import', date: '2026-12-28', time: '12:00', name: '新餐', cal: 500, p: 30, c: 50, f: 20, items: [] }]
      })
    }, () => { done++; });

    assert.deepEqual(plain(app.get('db').goals()), initGoals, 'goals must roll back on quota failure');
    assert.equal(app.get('db').meals()[0].id, 'keep-1', 'meals must remain intact');
    assert.equal(app.get('db').weights().length, 0, 'newly added weights must roll back');
    assert.equal(done, 0, 'onDone must not run on failed import');
    assert.equal(app.ctx.__cleared, 0, 'must not clear storageFail toast');
    assert.equal(app.ctx.__closed, 0, 'must not close modal on failed import');
    assert.ok(toasts.some(x => x.type === 'error'), 'storageFail error toast must be emitted');
    assert.ok(!toasts.some(x => x.msg === app.get('t')('importOk')), 'must not emit false importOk toast');
  });

  test('C-3: splitEachPoolToGroups Undo is invalidated after clearLocalDraft or subsequent mutation', async () => {
    const app = loadApp();
    const toasts = [];
    app.ctx.__toasts = toasts;
    app.run(`
      toast = (msg, type, action) => { globalThis.__toasts.push({ msg, type, action }); };
      refreshCaptureUI = () => {};
      draftState.pool = [
        { pid: 'p1', time: '12:00', isLabel: false, at: 1 },
        { pid: 'p2', time: '12:01', isLabel: false, at: 2 }
      ];
      draftState.groups = [];
    `);
    app.get('splitEachPoolToGroups')();
    assert.equal(app.get('draftState').groups.length, 2);
    const undo = toasts.at(-1)?.action;
    assert.ok(undo);

    // Clear draft (simulating user clearing or submitting before tapping Undo)
    await app.get('clearLocalDraft')({ deletePhotos: false });
    assert.equal(app.get('draftState').groups.length, 0);
    assert.equal(app.get('draftState').pool.length, 0);

    // Clicking stale Split Undo must be a no-op (must NOT resurrect ghost PIDs)
    undo.run();
    assert.equal(app.get('draftState').pool.length, 0, 'stale split Undo must not resurrect cleared pool');
    assert.equal(app.get('draftState').groups.length, 0, 'stale split Undo must not resurrect cleared groups');
  });

  test('C-4: burstCamera isolates concurrent finish + reopen sessions and finalizes pending post-shutter shots on close', async () => {
    const app = loadApp();
    let releasePut;
    const putBlocker = new Promise(r => { releasePut = r; });
    app.get('registerPhotoHooks')({
      putDraftPhoto: async () => { await putBlocker; return true; }
    });
    app.run(`
      toast = () => {};
      refreshCaptureUI = () => {};
      encodeVideoFrameToDraft = () => ({ data: 'data:image/jpeg;base64,AA==', thumb: 'data:image/jpeg;base64,AA==', w: 100, h: 100, bytes: 10 });
      burstCamera.ready = true;
      burstCamera.activeSession = { id: 1, pids: [], ingestMode: 'auto', wasSimpleEligible: true, simpleBaseCount: 0, pendingShots: 0, finalized: false };
    `);
    const shootP = app.get('burstCamera').shoot();
    // User closes cameraModal immediately before IDB write finishes
    app.get('burstCamera').onModalClosed();
    // Immediately reopen a new session in 'new-group' mode
    app.run(`
      burstCamera.activeSession = { id: 2, pids: [], ingestMode: 'new-group', wasSimpleEligible: false, simpleBaseCount: 0, pendingShots: 0, finalized: false };
    `);
    releasePut();
    await shootP;
    await app.run('draftQueue');

    assert.equal(app.get('draftState').groups.length, 1, 'session 1 pending shot must be finalized into simple group');
    assert.equal(app.get('draftState').groups[0].photos.length, 1);
    assert.equal(app.get('burstCamera').ingestMode, 'new-group', 'session 1 finalization must NOT clobber session 2 ingestMode');
  });

  test('C-5: Claude no-IDB sandbox works in photos.renderSettings and photos.appendToMeal', async () => {
    let usageText = '';
    const app = loadApp({
      globals: { NUTRILENS_PROVIDER: 'claude', claude: { use: async () => null } }
    });
    app.ctx.document.querySelector = sel => {
      if (sel === '#photoRetention') return { value: 'days' };
      if (sel === '#photoForeverWarn') return { classList: { toggle() {} } };
      if (sel === '#photoUsage') return { set textContent(v) { app.ctx.__usageText = v; } };
      return null;
    };
    app.run(`
      photoStore.keys = async () => { throw new Error('IDB blocked'); };
      photoStore.put = async () => { throw new Error('IDB blocked'); };
      photoStore.get = async () => { throw new Error('IDB blocked'); };
    `);
    await app.get('photos').renderSettings();
    assert.notEqual(app.ctx.__usageText, app.get('t')('photoUnavailable'), 'Claude renderSettings must not fail when IDB is blocked');

    const res = await app.get('photos').appendToMeal(null, ['data:image/jpeg;base64,AAAA']);
    assert.ok(res && res.photoId && res.count === 1, 'Claude appendToMeal must succeed even when IDB put throws');
    const cached = plain(await app.get('photos').getForJob(res.photoId));
    assert.equal(cached.length, 1, 'merged photo must survive in photoCache when IDB is blocked');
  });

  test('C-6: bindTimelineSwipe cancels active drag cleanly on multi-touch touchstart', () => {
    const listeners = new Map();
    const app = loadApp();
    app.run(`
      const _map = new Map();
      globalThis.__docListeners = _map;
      document.addEventListener = (type, fn) => { if (!_map.has(type)) _map.set(type, []); _map.get(type).push(fn); };
      bindTimelineSwipe();
    `);
    const fgClasses = new Set();
    const fg = {
      classList: { add: c => fgClasses.add(c), remove: c => fgClasses.delete(c), contains: c => fgClasses.has(c) },
      style: { transform: '' }
    };
    const cardClasses = new Set();
    const card = {
      classList: {
        add: c => cardClasses.add(c), remove: c => cardClasses.delete(c),
        toggle: (c, f) => (f ? cardClasses.add(c) : cardClasses.delete(c)), contains: c => cardClasses.has(c)
      },
      querySelector: sel => (sel === '.meal-swipe-fg' ? fg : null)
    };
    const target = { closest: sel => (sel === '#timeline .meal-swipe' ? card : null) };
    const dispatch = (type, ev) => (app.ctx.__docListeners.get(type) || []).forEach(fn => fn(ev));

    dispatch('touchstart', { touches: [{ clientX: 250, clientY: 100 }], target });
    dispatch('touchmove', { touches: [{ clientX: 160, clientY: 102 }], preventDefault() {} });
    assert.equal(fgClasses.has('is-dragging'), true);
    assert.match(fg.style.transform, /translate3d\(-90px/);

    // Second finger lands mid-swipe
    dispatch('touchstart', { touches: [{ clientX: 160, clientY: 102 }, { clientX: 200, clientY: 120 }], target });
    assert.equal(fgClasses.has('is-dragging'), false, 'multi-touch must remove is-dragging');
    assert.equal(fg.style.transform, '', 'multi-touch must snap card transform back cleanly');
  });

  test('LLM trust boundary: prototype keys, null items, Infinity macro sum, huge weight/count, and $ in t()', () => {
    const app = loadApp();
    // Prototype-key method must never produce NaN
    const items = plain(app.get('combinePrecise')([{
      name: '炒青菜', method: 'toString', foodType: 'veg', weight: 100,
      proteinPer100g: 2, carbsPer100g: 5, fatPer100g: 0.5
    }]));
    assert.ok(Number.isFinite(items[0].cal) && Number.isFinite(items[0].f), 'toString method must not produce NaN');

    // Null item in parsed.items must be filtered, not crash
    const std = plain(app.get('parseNutritionResponse')({
      candidates: [{ content: { parts: [{ text: JSON.stringify({
        name: '餐', reasoning: 'r',
        items: [null, 'bad', { name: '白飯', weight: 1e9, proteinPer100g: 3, carbsPer100g: 35, fatPer100g: 0.3 }]
      }) }] } }]
    }));
    assert.equal(std.items.length, 1);
    assert.equal(std.items[0].weight, 3000, 'Standard mode weight must be capped at 3000 g');

    // Infinity sum in clampMacrosPer100 must stay finite and sum <= 100
    const clamped = plain(app.get('clampMacrosPer100')({ p: 1e308, c: 1e308, f: 1e308 }));
    assert.ok(clamped.p > 30 && clamped.c > 30 && clamped.f > 30 && clamped.p + clamped.c + clamped.f <= 100);

    // perPiece toppings capped at 20
    const toastItems = plain(app.get('combinePrecise')([{
      name: '奶油吐司', method: 'plain', foodType: 'starch', weight: 100, count: 1e5,
      proteinPer100g: 8, carbsPer100g: 50, fatPer100g: 4, diningSetting: 'store'
    }]));
    const butter = toastItems.find(x => x.src?.kind === 'convention');
    assert.ok(butter && butter.weight <= 20 * 20, 'perPiece topping weight must be bounded');

    // optionGap guards target.cal === 0
    const gap = plain(app.get('optionGap')({ cal: 100, p: 10 }, { cal: 0, p: 0 }));
    assert.equal(gap.cal, 0);

    // extractJsonText handles prose braces before JSON
    const extracted = app.get('extractJsonText')('Note {info}: {"name":"ok","items":[]}');
    assert.deepEqual(JSON.parse(extracted), { name: 'ok', items: [] });

    // t() handles literal $& / $$ without regex replacement expansion
    const msg = app.get('t')('favSaved', { name: '$$100 $& 特餐' });
    assert.ok(msg.includes('$$100 $& 特餐'), `expected literal dollar signs, got: ${msg}`);

    // Invalid calendar dates like 2026-02-31 are rejected by sanitizeMeal & isValidWeightEntry
    const m = plain(app.get('sanitizeMeal')({ id: '__proto__', date: '2026-02-31', time: '99:99', name: 'x' }));
    assert.notEqual(m.id, '__proto__');
    assert.notEqual(m.date, '2026-02-31');
    assert.equal(m.time, '12:00');
  });

  test('Performance & A11y: _dbCache serves repeated reads and invalidates on external writes; .meal-swipe-more visible on touch', () => {
    const app = loadApp();
    app.get('db').saveMeals([{ id: 'a', date: '2026-12-28', time: '12:00', name: '飯', cal: 200, p: 4, c: 44, f: 1, items: [] }]);
    assert.equal(app.get('db').meals().length, 1);
    // External direct localStorage write must automatically invalidate _dbCache via raw-string match
    app.localStorage.setItem('nutrilens_meals_v1', JSON.stringify([
      { id: 'a', date: '2026-12-28', time: '12:00', name: '飯', cal: 200, p: 4, c: 44, f: 1, items: [] },
      { id: 'b', date: '2026-12-28', time: '18:00', name: '麵', cal: 300, p: 10, c: 55, f: 4, items: [] }
    ]));
    assert.equal(app.get('db').meals().length, 2, '_dbCache must auto-invalidate when raw localStorage changes');

    // A11y P0: .meal-swipe-more must not be hidden via display: none
    const css = readFileSync(path.join(SRC, 'css', 'app.css'), 'utf8');
    assert.doesNotMatch(css, /\.meal-swipe-more\s*\{\s*display:\s*none/, '.meal-swipe-more must stay visible on touch devices (WCAG 2.5.1)');
    assert.match(css, /\.meal-swipe-more\s*\{[^}]*display:\s*inline-flex/, '.meal-swipe-more must default to display: inline-flex');
  });
});

describe('v19 Phase 2B — MODEL_CATALOG pricing, dynamic validation cost, and Refine photoCues fidelity', () => {
  test('MODEL_CATALOG derives Gemini 4 carbon/argon and 3.1-pro pricing, timeouts, paid-only flags, and thinking floors', () => {
    const app = loadApp();
    const pricingForModel = app.get('pricingForModel');
    const isPaidOnlyModel = app.get('isPaidOnlyModel');
    const modelTimeoutFor = app.get('modelTimeoutFor');
    const thinkingAttemptsFor = app.get('thinkingAttemptsFor');

    for (const id of ['gemini-4-carbon', 'gemini-4-argon', 'gemini-3.1-pro', 'gemini-4-neon', 'gemini-4-hydrogen']) {
      const p = plain(pricingForModel(id));
      assert.ok(p && p.in > 0 && p.out > 0, `${id} must resolve non-null pricing`);
    }
    assert.equal(isPaidOnlyModel('gemini-4-carbon'), true);
    assert.equal(isPaidOnlyModel('gemini-4-argon'), true);
    assert.equal(isPaidOnlyModel('gemini-3.8-flash'), false);
    assert.equal(modelTimeoutFor('gemini-4-carbon'), 120_000);
    assert.equal(modelTimeoutFor('gemini-3.5-flash-lite'), 30_000);
    assert.deepEqual(plain(thinkingAttemptsFor('gemini-4-neon', 'medium')).map(x => x?.thinkingLevel ?? null), ['medium', 'low', null]);
    assert.deepEqual(plain(thinkingAttemptsFor('gemini-4-carbon', 'high')).map(x => x?.thinkingLevel ?? null), ['high', 'low', null]);
  });

  test('updateValidationCost computes exact call count from resolveWeightPlan (auto 1× cascade vs pinned 2× Flash-Lite)', () => {
    const els = {
      '#valModelNote': { textContent: '' },
      '#valCost': { textContent: '' },
      '#valStd': { checked: false },
      '#valPre': { checked: true },
      '#valRuns': { value: '3' },
      '#valHasLabel': { checked: false }
    };
    const doc = {
      addEventListener() {}, removeEventListener() {},
      documentElement: { classList: { contains: () => false, add() {}, remove() {}, toggle() {} }, lang: 'zh-TW' },
      querySelector: sel => els[sel] || null, querySelectorAll: () => [],
      getElementById: id => els['#' + id] || null, createElement: () => ({}), hidden: false, title: ''
    };
    const app = loadApp({
      storage: { nutrilens_apikey_v1: 'PAID-KEY-VAL', nutrilens_apimodel_v1: 'auto' },
      globals: { document: doc }
    });
    // Paid auto: resolveWeightPlan uses 1× Hydrogen cascade per precise run -> 3 main + 3 extra
    app.get('keyTierCache').set('PAID-KEY-VAL', { tier: 'paid', freeFlash: 'gemini-3.8-flash' });
    app.get('updateValidationCost')();
    assert.match(els['#valCost'].textContent, /主模型 3 次、份量重估 3 次/, `paid auto 3× precise should show 3 main + 3 extra, got: ${els['#valCost'].textContent}`);

    // Pinned non-G4 model: resolveWeightPlan uses 2× parallel Flash-Lite per precise run -> 3 main + 6 extra
    app.get('db').saveModel('gemini-3.6-flash');
    app.get('updateValidationCost')();
    assert.match(els['#valCost'].textContent, /主模型 3 次、份量重估 6 次/, `pinned 3.6-flash 3× precise should show 3 main + 6 extra, got: ${els['#valCost'].textContent}`);
  });

  test('combinePrecise attaches non-trivial photoCues onto item.src and serializeRefineItem forwards them to buildRefinePrompt', () => {
    const app = loadApp();
    const items = plain(app.get('combinePrecise')([{
      name: '麻辣牛肉湯', method: 'plain', foodType: 'other', fatSource: 'sauce',
      weight: 300, proteinPer100g: 3, carbsPer100g: 2, fatPer100g: 4,
      oilSheen: 'heavy', separatedOil: true, soupOil: 'thick', bowlDiameterCm: 18,
      storePackaging: true, diningSetting: 'store'
    }]));
    const soup = items[0];
    assert.deepEqual(soup.src.photoCues, {
      oilSheen: 'heavy', separatedOil: true, soupOil: 'thick',
      bowlDiameterCm: 18, storePackaging: true, diningSetting: 'store'
    });
    const serialized = plain(app.get('serializeRefineItem')(soup));
    assert.equal(serialized.oilSheen, 'heavy');
    assert.equal(serialized.separatedOil, true);
    assert.equal(serialized.soupOil, 'thick');
    assert.equal(serialized.bowlDiameterCm, 18);
    assert.equal(serialized.storePackaging, true);
    assert.equal(serialized.diningSetting, 'store');

    const prompt = plain(app.get('buildRefinePrompt')({
      currentName: '牛肉麵', currentItems: [soup], instruction: '只喝一半湯', photoCount: 1
    }));
    assert.match(prompt.user, /"soupOil":"thick"/);
    assert.match(prompt.user, /"separatedOil":true/);
    assert.match(prompt.user, /"bowlDiameterCm":18/);
    assert.match(prompt.system, /never override untouched items preserved by rule 2/);
  });
});

