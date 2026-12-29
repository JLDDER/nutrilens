/**
 * Tests for Task 9: "圖中有營養成分標示" checkbox + Gemini paid/free automatic model routing.
 * Covers all 8 routing, probe, thinkingLevel, runtime downgrade, checkbox 1280px/prompt, and Claude isolation scenarios.
 * Run from repo root: node --test src/tests/routing.test.mjs
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { loadApp, plain } from './load.mjs';

const PHOTO = 'data:image/jpeg;base64,' + Buffer.from('fake-jpeg').toString('base64');
const okBody = text => ({ candidates: [{ content: { parts: [{ text }] }, finishReason: 'STOP' }], usageMetadata: {} });
const response = (status, body, headers = {}) => ({
  ok: status >= 200 && status < 300,
  status,
  headers: { get: k => headers[String(k).toLowerCase()] ?? null },
  json: async () => body
});

const sha12 = key => crypto.createHash('sha256').update(String(key).trim()).digest('hex').slice(0, 12);

const samplePreciseReply = JSON.stringify({
  reasoning: '營養標示讀取',
  name: '無糖豆漿',
  packageKcal: 160,
  items: [{
    name: '無糖豆漿', fromLabel: true, inPackage: true, published: false, foodKey: '',
    method: 'plain', foodType: 'other', fatSource: 'ingredient', portionText: '1 瓶 400ml',
    count: 1, weightLow: 400, weight: 400, weightHigh: 400,
    proteinPer100g: 3.4, carbsPer100g: 1.5, fatPer100g: 1.9,
    oilSheen: 'none', separatedOil: false, soupOil: 'none', bowlDiameterCm: 0,
    storePackaging: false, diningSetting: 'unclear'
  }]
});

const sampleStandardReply = JSON.stringify({
  reasoning: '標示讀取',
  name: '無糖豆漿',
  items: [{ name: '無糖豆漿', weight: 400, proteinPer100g: 3.4, carbsPer100g: 1.5, fatPer100g: 1.9 }]
});

const sampleWeightReply = JSON.stringify({
  estimates: [{ index: 1, geo: '1 瓶 400ml', weight: 400, method: 'plain', oilSheen: 'none', separatedOil: false, soupOil: 'none' }]
});

describe('1–3. Auto routing matrix & pickLatestFreeFlash', () => {
  test('CONFIG.gemini defines autoRoutes, Gemini 4 modelOptions, and STORAGE_KEYS.keyTier', () => {
    const app = loadApp();
    const CONFIG = app.get('CONFIG');
    const STORAGE_KEYS = app.get('STORAGE_KEYS');
    assert.equal(STORAGE_KEYS.keyTier, 'nutrilens_key_tier_v1');
    assert.equal(CONFIG.gemini.autoRoutes.probeModel, 'gemini-4-neon');
    assert.equal(CONFIG.gemini.autoRoutes.paidWithLabel.model, 'gemini-4-hydrogen');
    assert.equal(CONFIG.gemini.autoRoutes.paidWithLabel.thinkingLevel, 'low');
    assert.equal(CONFIG.gemini.autoRoutes.paidWithLabel.timeoutMs, 120_000);
    assert.equal(CONFIG.gemini.autoRoutes.paidNoLabel.model, 'gemini-4-hydrogen');
    assert.equal(CONFIG.gemini.autoRoutes.paidNoLabel.thinkingLevel, 'medium');
    assert.equal(CONFIG.gemini.autoRoutes.paidNoLabel.timeoutMs, 120_000);
    assert.equal(CONFIG.gemini.autoRoutes.freeWithLabel.model, 'gemini-3.8-flash');
    assert.equal(CONFIG.gemini.autoRoutes.freeWithLabel.thinkingLevel, 'low');
    assert.equal(CONFIG.gemini.autoRoutes.freeNoLabel.model, 'gemini-4-hydrogen');
    assert.equal(CONFIG.gemini.autoRoutes.freeNoLabel.thinkingLevel, 'medium');
    assert.equal(CONFIG.gemini.autoRoutes.suggest.model, 'gemini-3.5-flash-lite');
    assert.equal(CONFIG.gemini.autoRoutes.suggest.thinkingLevel, 'low');
    assert.equal(CONFIG.gemini.autoRoutes.voice.model, 'gemini-3.5-flash-lite');
    assert.equal(CONFIG.gemini.autoRoutes.freeFlashPattern.source, '^gemini-(\\d+(?:\\.\\d+)?)-flash$');
    assert.ok(CONFIG.gemini.modelOptions.includes('gemini-4-neon'));
    assert.ok(CONFIG.gemini.modelOptions.includes('gemini-4-hydrogen'));
    assert.equal(app.get('isPaidOnlyModel')('gemini-4-neon'), true);
    assert.equal(app.get('isPaidOnlyModel')('gemini-4-hydrogen'), false);
  });

  test('Scenario 1: auto + paid + hasLabel=true -> gemini-4-hydrogen + thinkingLevel low + timeout 120_000', async () => {
    const key = 'PAID-KEY-LABEL';
    const app = loadApp({
      storage: {
        nutrilens_apikey_v1: key,
        nutrilens_apimodel_v1: 'auto',
        nutrilens_key_tier_v1: JSON.stringify({ hash: sha12(key), tier: 'paid', freeFlash: 'gemini-3.8-flash', checkedAt: Date.now() }),
        nutrilens_search_off_until_v1: String(Date.now() + 3600_000)
      }
    });
    const route = plain(app.get('resolveAnalysisRoute')({ setting: 'auto', tier: 'paid', freeFlash: 'gemini-3.8-flash', hasNutritionLabel: true }));
    assert.equal(route.model, 'gemini-4-hydrogen');
    assert.equal(route.thinkingLevel, 'low');
    assert.equal(route.timeoutMs, 120_000);
    assert.equal(route.routeKind, 'paidWithLabel');
    assert.equal(route.auto, true);
    assert.equal(app.get('jobTimeoutMs')('precise', 'low', 120_000), 210_000);
    assert.equal(app.get('jobTimeoutMs')('standard', 'low', 120_000), 210_000);

    const calls = [];
    app.setFetch(async (url, init) => {
      const m = decodeURIComponent(url.match(/models\/([^:]+)/)[1]);
      const body = JSON.parse(init.body);
      calls.push({ model: m, body });
      return response(200, okBody(samplePreciseReply));
    });
    const job = { id: 'j-lbl', images: [PHOTO], imageInfo: [], note: '', lang: 'zh', refs: [], hasNutritionLabel: true };
    const res = await app.get('analyzeJob')(job, {
      apiKey: key, signal: new AbortController().signal, rec: { runs: [] }, mode: 'precise'
    });
    assert.equal(res.modelUsed, 'gemini-4-hydrogen');
    assert.equal(res.meta.thinkingLevel, 'low');
    assert.equal(calls.length, 1); // all items fromLabel:true skips stage 2
    assert.equal(calls[0].model, 'gemini-4-hydrogen');
    assert.deepEqual(calls[0].body.generationConfig.thinkingConfig, { thinkingLevel: 'low' });
    assert.match(calls[0].body.contents[0].parts[0].text, /<nutrition_label_hint>/);
  });

  test('Scenario 2: auto + paid + hasLabel=false -> gemini-4-hydrogen + thinkingLevel medium + timeout 120_000', async () => {
    const key = 'PAID-KEY-NOLABEL';
    const app = loadApp({
      storage: {
        nutrilens_apikey_v1: key,
        nutrilens_key_tier_v1: JSON.stringify({ hash: sha12(key), tier: 'paid', freeFlash: 'gemini-3.8-flash', checkedAt: Date.now() }),
        nutrilens_search_off_until_v1: String(Date.now() + 3600_000)
      }
    });
    assert.equal(app.get('isAutoModel')(), true);
    const route = plain(app.get('resolveAnalysisRoute')({ setting: 'auto', tier: 'paid', freeFlash: 'gemini-3.8-flash', hasNutritionLabel: false }));
    assert.equal(route.model, 'gemini-4-hydrogen');
    assert.equal(route.thinkingLevel, 'medium');
    assert.equal(route.timeoutMs, 120_000);
    assert.equal(route.routeKind, 'paidNoLabel');
    assert.equal(route.auto, true);
    assert.equal(app.get('jobTimeoutMs')('precise', 'medium'), 210_000);
    assert.equal(app.get('jobTimeoutMs')('standard', 'medium'), 210_000);

    const calls = [];
    app.setFetch(async (url, init) => {
      const m = decodeURIComponent(url.match(/models\/([^:]+)/)[1]);
      const body = JSON.parse(init.body);
      calls.push({ model: m, body });
      return response(200, okBody(sampleStandardReply));
    });
    const job = { id: 'j-nolbl', images: [PHOTO], imageInfo: [], note: '', lang: 'zh', refs: [], hasNutritionLabel: false };
    const res = await app.get('analyzeJob')(job, {
      apiKey: key, signal: new AbortController().signal, rec: { runs: [] }, mode: 'standard'
    });
    assert.equal(res.modelUsed, 'gemini-4-hydrogen');
    assert.equal(res.meta.thinkingLevel, 'medium');
    assert.equal(calls[0].model, 'gemini-4-hydrogen');
    assert.deepEqual(calls[0].body.generationConfig.thinkingConfig, { thinkingLevel: 'medium' });
    assert.doesNotMatch(calls[0].body.contents[0].parts[0].text, /<nutrition_label_hint>/);
  });

  test('Scenario 3: auto + free routes by label (with label -> latest free Flash low; no label -> gemini-4-hydrogen med -> free Flash backups)', () => {
    const app = loadApp();
    const pick = app.get('pickLatestFreeFlash');
    const resolve = app.get('resolveAnalysisRoute');
    const refineTarget = app.get('resolveRefineTarget');
    const suggestRoute = app.get('resolveSuggestRoute');

    const catalogDec2026 = [
      { id: 'gemini-2.0-flash' },
      { id: 'gemini-2.5-flash' },
      { id: 'gemini-2.5-flash-lite' },
      { id: 'gemini-3.5-flash-lite' },
      { id: 'gemini-3.6-flash' },
      { id: 'gemini-3.8-flash' },
      { id: 'gemini-3-flash-preview' },
      { id: 'gemini-3.8-flash-exp' },
      { id: 'gemini-3.8-flash-live' },
      { id: 'gemini-3.8-flash-tts' },
      { id: 'gemini-3.8-flash-image' },
      { id: 'gemini-4-neon' },
      { id: 'gemini-4-hydrogen' }
    ];
    assert.equal(pick(catalogDec2026), 'gemini-3.8-flash');

    const withFuture40 = [...catalogDec2026, { id: 'gemini-4.0-flash' }, { id: 'gemini-4.0-flash-lite' }, { id: 'gemini-4.5-flash-preview' }];
    assert.equal(pick(withFuture40), 'gemini-4.0-flash');

    // Semantic minor comparison: 3.10 > 3.8
    assert.equal(pick(['models/gemini-3.8-flash', 'models/gemini-3.10-flash']), 'gemini-3.10-flash');

    // Only deprecated / non-matching models -> fallback to defaultModel ('gemini-3.8-flash')
    assert.equal(pick(['gemini-2.0-flash', 'gemini-2.5-flash', 'gemini-3.5-flash-lite', 'gemini-4-flash-preview']), 'gemini-3.8-flash');
    assert.equal(pick([]), 'gemini-3.8-flash');

    const rWithLabel = plain(resolve({ setting: 'auto', tier: 'free', freeFlash: 'gemini-3.8-flash', hasNutritionLabel: true }));
    const rNoLabel = plain(resolve({ setting: 'auto', tier: 'free', freeFlash: 'gemini-3.8-flash', hasNutritionLabel: false }));
    const rUnknown = plain(resolve({ setting: 'auto', tier: 'unknown', freeFlash: 'gemini-3.8-flash', hasNutritionLabel: true }));
    assert.equal(rWithLabel.model, 'gemini-3.8-flash');
    assert.equal(rWithLabel.thinkingLevel, 'low');
    assert.equal(rWithLabel.timeoutMs, 30_000);
    assert.equal(rWithLabel.routeKind, 'freeWithLabel');
    assert.equal(rNoLabel.model, 'gemini-4-hydrogen');
    assert.equal(rNoLabel.thinkingLevel, 'medium');
    assert.equal(rNoLabel.timeoutMs, 50_000);
    assert.equal(rNoLabel.routeKind, 'freeNoLabel');
    assert.equal(rNoLabel.backups[0], 'gemini-3.8-flash');
    assert.equal(app.get('CONFIG').precise.freeWeightTimeoutMs, 25_000);
    assert.equal(rUnknown.model, 'gemini-3.8-flash');

    // Refine: paid -> 4-hydrogen low, free -> 3.8-flash low (conserves free Hydrogen quota)
    const rPaidNoLbl = plain(resolve({ setting: 'auto', tier: 'paid', freeFlash: 'gemini-3.8-flash', hasNutritionLabel: false }));
    assert.equal(plain(refineTarget(rPaidNoLbl)).model, 'gemini-4-hydrogen');
    assert.equal(plain(refineTarget(rPaidNoLbl)).thinkingLevel, 'low');
    assert.equal(plain(refineTarget(rNoLabel)).model, 'gemini-3.8-flash');
    assert.equal(plain(refineTarget(rNoLabel)).thinkingLevel, 'low');

    // Suggest: unified gemini-3.5-flash-lite low for both paid & free Auto mode
    assert.equal(plain(suggestRoute(rPaidNoLbl)).model, 'gemini-3.5-flash-lite');
    assert.equal(plain(suggestRoute(rNoLabel)).model, 'gemini-3.5-flash-lite');
    assert.equal(plain(suggestRoute(rNoLabel)).thinkingLevel, 'low');
  });
});

describe('4. Pinned model priority + 1280px upgrade & prompt hint', () => {
  test('Scenario 4: pinned model is never overridden by auto-routing, while still upgrading 1280px & injecting <nutrition_label_hint>', async () => {
    const key = 'PAID-PINNED-KEY';
    const app = loadApp({
      storage: {
        nutrilens_apikey_v1: key,
        nutrilens_apimodel_v1: 'gemini-3.6-flash',
        nutrilens_key_tier_v1: JSON.stringify({ hash: sha12(key), tier: 'paid', freeFlash: 'gemini-3.8-flash', checkedAt: Date.now() }),
        nutrilens_search_off_until_v1: String(Date.now() + 3600_000)
      }
    });
    assert.equal(app.get('isAutoModel')(), false);
    assert.equal(app.get('db').modelSetting(), 'gemini-3.6-flash');
    assert.equal(app.get('db').model(), 'gemini-3.6-flash');

    const route = plain(app.get('resolveAnalysisRoute')({ setting: 'gemini-3.6-flash', tier: 'paid', freeFlash: 'gemini-3.8-flash', hasNutritionLabel: true }));
    assert.equal(route.model, 'gemini-3.6-flash');
    assert.equal(route.auto, false);

    const calls = [];
    app.setFetch(async (url, init) => {
      const m = decodeURIComponent(url.match(/models\/([^:]+)/)[1]);
      calls.push({ model: m, body: JSON.parse(init.body) });
      return response(200, okBody(samplePreciseReply));
    });
    const job = { id: 'j-pin', images: [PHOTO], imageInfo: [], note: '', lang: 'zh', refs: [], hasNutritionLabel: true };
    const res = await app.get('analyzeJob')(job, {
      apiKey: key, signal: new AbortController().signal, rec: { runs: [] }, mode: 'precise'
    });
    assert.equal(res.modelUsed, 'gemini-3.6-flash');
    assert.equal(calls[0].model, 'gemini-3.6-flash');
    assert.match(calls[0].body.contents[0].parts[0].text, /<nutrition_label_hint>/);

    // Standard prompt also injects <nutrition_label_hint>
    const stdPrompt = app.get('buildNutritionPrompt')({ lang: 'zh', imageCount: 1, note: '', refs: [], hasNutritionLabel: true });
    assert.match(stdPrompt.user, /<nutrition_label_hint>/);
    const precPrompt = app.get('buildPrecisePrompt')({ lang: 'zh', imageCount: 1, note: '', refs: [], hasNutritionLabel: true });
    assert.match(precPrompt.user, /<nutrition_label_hint>/);
    assert.match(precPrompt.user, /fromLabel\s*=\s*true/);
  });

  test('Pinned Gemini 4 models receive safe 120s timeout and 210s jobTimeoutMs ceiling (not 30s/125s)', () => {
    const app = loadApp();
    const resolve = app.get('resolveAnalysisRoute');
    const jobTimeoutMs = app.get('jobTimeoutMs');

    const pinnedNeon = plain(resolve({ setting: 'gemini-4-neon', tier: 'paid', hasNutritionLabel: false }));
    assert.equal(pinnedNeon.routeKind, 'pinned');
    assert.equal(pinnedNeon.timeoutMs, 120_000);
    assert.equal(jobTimeoutMs('standard', pinnedNeon.thinkingLevel, pinnedNeon.timeoutMs), 210_000);
    assert.equal(jobTimeoutMs('precise', pinnedNeon.thinkingLevel, pinnedNeon.timeoutMs), 210_000);

    const pinnedHydrogen = plain(resolve({ setting: 'gemini-4-hydrogen', tier: 'paid', hasNutritionLabel: true }));
    assert.equal(pinnedHydrogen.routeKind, 'pinned');
    assert.equal(pinnedHydrogen.timeoutMs, 120_000);
    assert.equal(jobTimeoutMs('standard', pinnedHydrogen.thinkingLevel, pinnedHydrogen.timeoutMs), 210_000);

    const pinnedFlash = plain(resolve({ setting: 'gemini-3.6-flash', tier: 'free', hasNutritionLabel: false }));
    assert.equal(pinnedFlash.routeKind, 'pinned');
    assert.equal(pinnedFlash.timeoutMs, 30_000);
    assert.equal(jobTimeoutMs('standard', pinnedFlash.thinkingLevel, pinnedFlash.timeoutMs), 125_000);
    assert.equal(jobTimeoutMs('precise', pinnedFlash.thinkingLevel, pinnedFlash.timeoutMs), 160_000);
  });

  test('gemini.generate() forwards searches, searchOffered, cached, and thinkingLevel into result.meta and run.searchOffered', async () => {
    const app = loadApp();
    const gemini = app.get('gemini');
    const PRECISE_TASK = app.get('PRECISE_TASK');
    const NUTRITION_TASK = app.get('NUTRITION_TASK');
    const WEIGHT_TASK = app.get('WEIGHT_TASK');

    // 1. Search offered + webSearchQueries + cachedContentTokenCount returned
    app.setFetch(async () => response(200, {
      candidates: [{
        content: { parts: [{ text: samplePreciseReply }] },
        finishReason: 'STOP',
        groundingMetadata: { webSearchQueries: ['烤雞腿 熱量', '白飯 每100克 熱量'] }
      }],
      usageMetadata: { thoughtsTokenCount: 120, promptTokenCount: 900, candidatesTokenCount: 180, cachedContentTokenCount: 640 }
    }));
    const runWithSearch = { attempts: [] };
    const res1 = plain(await gemini.generate({
      key: 'KEY-SEARCH', model: 'gemini-4-neon', parts: [{ text: 'hi' }], system: 'sys',
      signal: new AbortController().signal, run: runWithSearch, task: PRECISE_TASK, thinkingLevel: 'medium'
    }));
    assert.equal(runWithSearch.searchOffered, true);
    assert.deepEqual(plain(runWithSearch.searches), ['烤雞腿 熱量', '白飯 每100克 熱量']);
    assert.equal(res1.meta.searchOffered, true);
    assert.deepEqual(res1.meta.searches, ['烤雞腿 熱量', '白飯 每100克 熱量']);
    assert.equal(res1.meta.thinkingLevel, 'medium');
    assert.equal(res1.meta.cached, 640);

    // 2. Search offered but model needed no web lookup
    app.setFetch(async () => response(200, okBody(samplePreciseReply)));
    const runOfferedOnly = { attempts: [] };
    const res2 = plain(await gemini.generate({
      key: 'KEY-SEARCH', model: 'gemini-4-hydrogen', parts: [{ text: 'hi' }], system: 'sys',
      signal: new AbortController().signal, run: runOfferedOnly, task: PRECISE_TASK, thinkingLevel: 'high'
    }));
    assert.equal(runOfferedOnly.searchOffered, true);
    assert.equal(res2.meta.searchOffered, true);
    assert.deepEqual(res2.meta.searches, []);
    assert.equal(res2.meta.thinkingLevel, 'high');
    assert.equal(res2.meta.cached, 0);

    // 3. Standard mode (NUTRITION_TASK) now also offers search; WEIGHT_TASK does not
    app.setFetch(async () => response(200, okBody(sampleStandardReply)));
    const runStdSearch = { attempts: [] };
    const res3 = plain(await gemini.generate({
      key: 'KEY-SEARCH', model: 'gemini-2.5-flash', parts: [{ text: 'hi' }], system: 'sys',
      signal: new AbortController().signal, run: runStdSearch, task: NUTRITION_TASK
    }));
    assert.equal(runStdSearch.searchOffered, true);
    assert.equal(res3.meta.searchOffered, true);
    assert.deepEqual(res3.meta.searches, []);
    assert.equal(res3.meta.thinkingLevel, null);

    app.setFetch(async () => response(200, okBody(sampleWeightReply)));
    const runNoSearch = { attempts: [] };
    const res4 = plain(await gemini.generate({
      key: 'KEY-SEARCH', model: 'gemini-3.5-flash-lite', parts: [{ text: 'hi' }], system: 'sys',
      signal: new AbortController().signal, run: runNoSearch, task: WEIGHT_TASK
    }));
    assert.equal(runNoSearch.searchOffered, false);
    assert.equal(res4.meta.searchOffered, false);
    assert.deepEqual(res4.meta.searches, []);
  });

  test('submitAnalysis upgrades 1024px slot 0 to 1280px when #hasNutritionLabel is checked after upload, then resets checkbox', async () => {
    const fakeURL = { createObjectURL: () => 'blob:fake', revokeObjectURL() {} };
    class BigImage {
      set src(_v) { this.width = 2000; this.height = 1500; this.naturalWidth = 2000; this.naturalHeight = 1500; queueMicrotask(() => this.onload?.()); }
    }
    const mkClassList = () => {
      const set = new Set();
      return { add: (...a) => a.forEach(x => set.add(x)), remove: (...a) => a.forEach(x => set.delete(x)),
        toggle: (k, f) => (f === undefined ? (set.has(k) ? set.delete(k) : set.add(k)) : (f ? set.add(k) : set.delete(k))),
        replace: (a, b) => { set.delete(a); set.add(b); }, contains: k => set.has(k) };
    };
    const mkEl = (extra = {}) => ({ classList: mkClassList(), value: '', innerHTML: '', textContent: '', checked: false,
      disabled: false, dataset: {}, removeAttribute() {}, setAttribute() {}, querySelector: () => null, querySelectorAll: () => [], ...extra });
    const els = {
      '#mealNoteInput': mkEl(),
      '#refRow': mkEl(),
      '#selectedDate': mkEl({ value: '2026-12-06' }),
      '#mealTimeInput': mkEl({ value: '12:00' }),
      '#jobsPanel': mkEl(),
      '#uploadSlots': mkEl()
    };
    const doc = {
      addEventListener() {}, removeEventListener() {},
      documentElement: { classList: mkClassList(), lang: 'zh-Hant' },
      querySelector: sel => els[sel] || null,
      querySelectorAll: () => [],
      getElementById: id => els['#' + id] || null,
      createElement: tag => (tag === 'canvas'
        ? { width: 0, height: 0, getContext: () => ({ drawImage() {} }), toDataURL() { return `data:image/jpeg;base64,W${this.width}H${this.height}`; } }
        : mkEl()),
      hidden: false, title: ''
    };
    const app = loadApp({
      storage: { nutrilens_apikey_v1: 'KEY-1280', nutrilens_apimodel_v1: 'gemini-3.6-flash' },
      globals: { URL: fakeURL, Image: BigImage, document: doc }
    });
    app.run(`globalThis.__submittedJobs = [];
      registerPhotoHooks({
        putDraftPhoto: async () => true,
        deleteDraftPhotos: async () => {},
        saveForJob: async () => true
      });
      toast = () => {};
      runJob = job => { globalThis.__submittedJobs.push(job); };`);

    // Step A: Ingest 2000x1500 photo -> stored in draft at 1280px so toggling nutrition label later preserves crisp text.
    const file0 = { type: 'image/jpeg', size: 500_000 };
    await app.get('ingestCapturedFiles')([file0]);
    const pid0 = app.get('draftState').groups[0].photos[0].pid;
    assert.equal(app.get('draftMem').get(pid0).info.w, 1280);

    // Step B: User marks the photo as nutrition label AFTER ingesting, then submits -> kept at 1280px.
    app.get('openQuickPhoto')(pid0);
    app.get('toggleQuickPhotoLabel')(true);
    await app.get('submitAnalysis')();

    const jobs = plain(app.get('globalThis.__submittedJobs'));
    assert.equal(jobs.length, 1);
    assert.equal(jobs[0].hasNutritionLabel, true);
    assert.deepEqual(jobs[0].labelFlags, [true]);
    assert.equal(jobs[0].imageInfo[0].w, 1280);
    assert.equal(jobs[0].images[0], 'data:image/jpeg;base64,W1280H960');
    assert.equal(app.get('draftState').groups.length, 0, 'draft must clear after submit');

    // Step C: Without label flag, 1280px draft photo shrinks to 1024px on submit; IDB-backed fallback works when draftMem is evicted.
    await app.get('ingestCapturedFiles')([file0]);
    await app.get('submitAnalysis')();
    const jobs2 = plain(app.get('globalThis.__submittedJobs'));
    assert.equal(jobs2.length, 2);
    assert.equal(jobs2[1].hasNutritionLabel, false);
    assert.equal(jobs2[1].imageInfo[0].w, 1024);
    assert.equal(jobs2[1].images[0], 'data:image/jpeg;base64,W1024H768');

    app.run(`
      registerPhotoHooks({ getDraftPhoto: async () => ({ data: ${JSON.stringify(PHOTO)}, thumb: '', info: { w: 1280, h: 960 } }), deleteDraftPhotos: async () => {}, saveForJob: async () => true });
      draftState.groups = [{ id: 'g-fb', time: '12:00', note: '', sharePct: 100, photos: [{ pid: 'p-fb', isLabel: true, time: '12:00', info: { w: 1280, h: 960 } }] }];
      draftMem.clear();
    `);
    await app.get('submitAnalysis')();
    const jobs3 = plain(app.get('globalThis.__submittedJobs'));
    assert.equal(jobs3.length, 3);
    assert.equal(jobs3[2].hasNutritionLabel, true);
    assert.equal(jobs3[2].images[0], PHOTO);
  });
});

describe('5. probePaidTier & per-key-hash caching', () => {
  test('Scenario 5: probePaidTier maps 200->paid, 429 limit:0/free_tier & 403 & 400 billing->free, 503/network/general-429->unknown, and caches per key hash', async () => {
    const app = loadApp();
    const gemini = app.get('gemini');
    const STORAGE_KEYS = app.get('STORAGE_KEYS');
    const keyA = 'AIzaSy-PAID-KEY-A';
    const keyB = 'AIzaSy-FREE-KEY-B';

    // 200 -> paid + verify minimal request payload & header auth
    let probeReq = null;
    app.setFetch(async (url, init) => {
      probeReq = { url, headers: init.headers, body: JSON.parse(init.body) };
      return response(200, okBody('1'));
    });
    const rPaid = plain(await gemini.probePaidTier(keyA, { models: [{ id: 'gemini-3.8-flash' }] }));
    assert.equal(rPaid.tier, 'paid');
    assert.equal(rPaid.hash, sha12(keyA));
    assert.equal(rPaid.freeFlash, 'gemini-3.8-flash');
    assert.match(probeReq.url, /models\/gemini-4-neon:generateContent/);
    assert.equal(probeReq.headers['x-goog-api-key'], keyA);
    assert.equal(probeReq.body.generationConfig.maxOutputTokens, 1);
    assert.deepEqual(probeReq.body.generationConfig.thinkingConfig, { thinkingLevel: 'low' });
    assert.equal(probeReq.body.contents[0].parts[0].text, '1');

    // Cached in STORAGE_KEYS.keyTier for keyA, NOT hit by keyB
    const cached = JSON.parse(app.localStorage.getItem(STORAGE_KEYS.keyTier));
    assert.equal(cached.hash, sha12(keyA));
    assert.equal(cached.tier, 'paid');
    assert.equal(app.get('keyTierCache').get(keyA)?.tier, 'paid');
    assert.equal(app.get('keyTierCache').get(keyB), null);

    // 200 with x-gemini-service-tier: free -> free
    app.setFetch(async () => response(200, okBody('1'), { 'x-gemini-service-tier': 'free' }));
    assert.equal((await gemini.probePaidTier(keyB)).tier, 'free');

    // 429 limit: 0 -> free
    app.setFetch(async () => response(429, { error: { message: 'Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 0' } }));
    assert.equal((await gemini.probePaidTier(keyB)).tier, 'free');

    // 429 free_tier in details -> free
    app.setFetch(async () => response(429, { error: { message: 'Quota exceeded', details: [{ quotaId: 'GenerateRequestsPerDayPerProjectPerModel-FreeTier' }] } }));
    assert.equal((await gemini.probePaidTier(keyB)).tier, 'free');

    // 403 -> free
    app.setFetch(async () => response(403, { error: { message: 'Permission denied for paid model' } }));
    assert.equal((await gemini.probePaidTier(keyB)).tier, 'free');

    // 400 billing -> free
    app.setFetch(async () => response(400, { error: { message: 'Billing account is required for this model' } }));
    assert.equal((await gemini.probePaidTier(keyB)).tier, 'free');

    // 503 -> unknown
    app.setFetch(async () => response(503, { error: { message: 'Service Unavailable' } }));
    assert.equal((await gemini.probePaidTier(keyB)).tier, 'unknown');

    // General 429 rate limit (no limit:0 / free_tier) -> unknown
    app.setFetch(async () => response(429, { error: { message: 'Resource exhausted, please retry in 5s' } }));
    assert.equal((await gemini.probePaidTier(keyB)).tier, 'unknown');

    // Network error -> unknown
    app.setFetch(async () => { throw new TypeError('Failed to fetch'); });
    assert.equal((await gemini.probePaidTier(keyB)).tier, 'unknown');

    // clearApiKey() removes STORAGE_KEYS.keyTier, apiKey, and model
    const mkCls = () => {
      const s = new Set();
      return { add: (...a) => a.forEach(x => s.add(x)), remove: (...a) => a.forEach(x => s.delete(x)),
        toggle: (k, f) => (f === undefined ? (s.has(k) ? s.delete(k) : s.add(k)) : (f ? s.add(k) : s.delete(k))),
        contains: k => s.has(k) };
    };
    const mkNode = (extra = {}) => ({ classList: mkCls(), value: '', innerHTML: '', textContent: '', disabled: false, ...extra });
    const ui = {
      '#apiKeyInput': mkNode({ value: keyA }),
      '#apiVerifyStatus': mkNode(),
      '#apiStatusDot': mkNode(),
      '#apiStatusText': mkNode(),
      '#apiTierBox': mkNode(),
      '#apiTierBadge': mkNode(),
      '#apiTierDesc': mkNode(),
      '#apiModelSelect': mkNode({ value: 'auto' }),
      '#customModelWrap': mkNode(),
      '#customModelInput': mkNode(),
      '#currentModelTag': mkNode(),
      '#redetectTierBtn': mkNode(),
      '#redetectTierIcon': mkNode(),
      '#appBanner': mkNode()
    };
    const uiDoc = {
      addEventListener() {}, removeEventListener() {},
      documentElement: { classList: mkCls(), lang: 'zh-Hant' },
      querySelector: sel => ui[sel] || null,
      querySelectorAll: () => [],
      getElementById: id => ui['#' + id] || null,
      createElement: () => mkNode(), hidden: false, title: ''
    };
    const appUi = loadApp({
      storage: {
        nutrilens_apikey_v1: keyA,
        nutrilens_apimodel_v1: 'auto',
        nutrilens_key_tier_v1: JSON.stringify({ hash: sha12(keyA), tier: 'paid', freeFlash: 'gemini-3.8-flash', checkedAt: Date.now() })
      },
      globals: { document: uiDoc }
    });
    appUi.run('toast = () => {};');

    // fillModelSelect places 'auto' first and renders tier status badge
    appUi.get('fillModelSelect')([], 'auto');
    assert.match(ui['#apiModelSelect'].innerHTML, /^<option value="auto">/);
    assert.equal(ui['#apiTierBadge'].textContent, '付費層級');
    assert.match(ui['#apiTierDesc'].textContent, /gemini-4-hydrogen/);

    // redetectTier re-probes and updates badge/cache to free tier
    appUi.setFetch(async url => {
      if (url.includes('/models?')) return response(200, { models: [{ name: 'models/gemini-4.0-flash', supportedGenerationMethods: ['generateContent'] }] });
      return response(429, { error: { message: 'free_tier limit: 0' } });
    });
    await appUi.get('redetectTier')();
    assert.equal(ui['#apiTierBadge'].textContent, '免費層級');
    assert.match(ui['#apiTierDesc'].textContent, /gemini-4\.0-flash/);
    assert.equal(JSON.parse(appUi.localStorage.getItem(STORAGE_KEYS.keyTier)).tier, 'free');

    // clearApiKey clears apiKey, model, and keyTier
    appUi.get('clearApiKey')();
    assert.equal(appUi.localStorage.getItem(STORAGE_KEYS.apiKey), null);
    assert.equal(appUi.localStorage.getItem(STORAGE_KEYS.model), null);
    assert.equal(appUi.localStorage.getItem(STORAGE_KEYS.keyTier), null);
    assert.equal(ui['#apiTierBadge'].textContent, '未偵測');
  });
});

describe('6. thinkingAttemptsFor(model, overrideLevel)', () => {
  test('Scenario 6: Gemini 4 models accept high/medium/low and NEVER emit minimal or thinkingBudget', () => {
    const app = loadApp();
    const attempts = app.get('thinkingAttemptsFor');
    const PRECISE_TASK = app.get('PRECISE_TASK');
    const WEIGHT_TASK = app.get('WEIGHT_TASK');

    const h4High = plain(attempts('gemini-4-hydrogen', 'high'));
    assert.deepEqual(h4High[0], { thinkingLevel: 'high' });
    assert.ok(h4High.every(c => c === null || (c.thinkingLevel !== 'minimal' && !('thinkingBudget' in c))));

    const n4Med = plain(attempts('gemini-4-neon', 'medium'));
    assert.deepEqual(n4Med[0], { thinkingLevel: 'medium' });
    assert.ok(n4Med.every(c => c === null || (c.thinkingLevel !== 'minimal' && !('thinkingBudget' in c))));

    const n4Def = plain(attempts('gemini-4-neon'));
    assert.deepEqual(n4Def[0], { thinkingLevel: 'low' });
    assert.ok(n4Def.every(c => c === null || (c.thinkingLevel !== 'minimal' && !('thinkingBudget' in c))));

    // Passing disallowed 'minimal' for Gemini 4 must NOT send 'minimal'
    const n4Bad = plain(attempts('gemini-4-neon', 'minimal'));
    assert.deepEqual(n4Bad[0], { thinkingLevel: 'low' });
    assert.ok(n4Bad.every(c => c === null || c.thinkingLevel !== 'minimal'));

    // PRECISE_TASK & WEIGHT_TASK preserve equality and forward overrideLevel
    assert.equal(WEIGHT_TASK.thinking, PRECISE_TASK.thinking);
    assert.deepEqual(plain(PRECISE_TASK.thinking('gemini-4-hydrogen', 'high'))[0], { thinkingLevel: 'high' });
    assert.deepEqual(plain(PRECISE_TASK.thinking('gemini-4-neon', 'medium'))[0], { thinkingLevel: 'medium' });

    // 2.5 models keep thinkingBudget
    assert.deepEqual(plain(attempts('gemini-2.5-flash'))[0], { thinkingBudget: 0 });
    assert.deepEqual(plain(attempts('gemini-2.5-pro'))[0], { thinkingBudget: 128 });
  });
});

describe('7. Runtime automatic downgrade on paid-only quota error & free-tier Hydrogen fallback', () => {
  test('Scenario 7: auto-mode paid-only gemini-4-neon receiving 429 limit:0 downgrades cache to free and retries seamlessly with latest free Flash', async () => {
    const key = 'KEY-DOWNGRADE-NEON';
    const app = loadApp({
      storage: {
        nutrilens_apikey_v1: key,
        nutrilens_apimodel_v1: 'auto',
        nutrilens_key_tier_v1: JSON.stringify({ hash: sha12(key), tier: 'paid', freeFlash: 'gemini-4.0-flash', checkedAt: Date.now() })
      }
    });
    const calledModels = [];
    app.setFetch(async (url, init) => {
      const m = decodeURIComponent(url.match(/models\/([^:]+)/)[1]);
      calledModels.push({ model: m, thinking: JSON.parse(init.body).generationConfig?.thinkingConfig });
      if (m === 'gemini-4-neon') {
        return response(429, { error: { message: 'Quota exceeded for metric: generate_content_free_tier_requests, limit: 0' } });
      }
      return response(200, okBody(samplePreciseReply));
    });

    const job = { id: 'j-dg1', images: [PHOTO], imageInfo: [], note: '', lang: 'zh', refs: [], hasNutritionLabel: false };
    const res = await app.get('analyzeJob')(job, {
      apiKey: key, model: 'gemini-4-neon', thinkingLevel: 'medium', autoMode: true, freeModel: 'gemini-4.0-flash',
      backups: ['gemini-4.0-flash', 'gemini-3.6-flash'], signal: new AbortController().signal, rec: { runs: [] }, mode: 'precise'
    });
    assert.equal(res.modelUsed, 'gemini-4.0-flash');
    assert.deepEqual(calledModels.map(c => c.model), ['gemini-4-neon', 'gemini-4.0-flash']);
    assert.notEqual(calledModels[1].thinking?.thinkingLevel, 'medium');
    assert.equal(app.get('webSearch').available(), true);
    const cached = JSON.parse(app.localStorage.getItem('nutrilens_key_tier_v1'));
    assert.equal(cached.hash, sha12(key));
    assert.equal(cached.tier, 'free');
    assert.equal(cached.freeFlash, 'gemini-4.0-flash');
  });

  test('Scenario 7b: auto-mode gemini-4-hydrogen hitting 429 falls back cleanly to latest free Flash without skipping to neon', async () => {
    const key = 'KEY-FALLBACK-H4';
    const app = loadApp({
      storage: {
        nutrilens_apikey_v1: key,
        nutrilens_apimodel_v1: 'auto',
        nutrilens_key_tier_v1: JSON.stringify({ hash: sha12(key), tier: 'free', freeFlash: 'gemini-3.8-flash', checkedAt: Date.now() }),
        nutrilens_search_off_until_v1: String(Date.now() + 3600_000)
      }
    });
    const calledModels = [];
    app.setFetch(async url => {
      const m = decodeURIComponent(url.match(/models\/([^:]+)/)[1]);
      calledModels.push(m);
      if (m === 'gemini-4-hydrogen') return response(429, { error: { message: 'Quota exceeded for today' } });
      return response(200, okBody(samplePreciseReply));
    });
    const job = { id: 'j-dg2', images: [PHOTO], imageInfo: [], note: '', lang: 'zh', refs: [], hasNutritionLabel: false };
    const res = await app.get('analyzeJob')(job, {
      apiKey: key, signal: new AbortController().signal, rec: { runs: [] }, mode: 'precise'
    });
    assert.equal(res.modelUsed, 'gemini-3.8-flash');
    assert.deepEqual(calledModels, ['gemini-4-hydrogen', 'gemini-3.8-flash']);
  });

  test('Scenario 7c: auto-mode paid-only gemini-4-neon receiving 403 billing error downgrades cache to free Flash seamlessly', async () => {
    const key = 'KEY-DOWNGRADE-403';
    const app = loadApp({
      storage: {
        nutrilens_apikey_v1: key,
        nutrilens_apimodel_v1: 'auto',
        nutrilens_key_tier_v1: JSON.stringify({ hash: sha12(key), tier: 'paid', freeFlash: 'gemini-3.8-flash', checkedAt: Date.now() }),
        nutrilens_search_off_until_v1: String(Date.now() + 3600_000)
      }
    });
    const calledModels = [];
    app.setFetch(async url => {
      const m = decodeURIComponent(url.match(/models\/([^:]+)/)[1]);
      calledModels.push(m);
      if (m === 'gemini-4-neon') return response(403, { error: { message: 'Billing required for paid model' } });
      return response(200, okBody(sampleStandardReply));
    });
    const job = { id: 'j-dg403', images: [PHOTO], imageInfo: [], note: '', lang: 'zh', refs: [], hasNutritionLabel: false };
    const res = await app.get('analyzeJob')(job, {
      apiKey: key, model: 'gemini-4-neon', thinkingLevel: 'medium', autoMode: true, freeModel: 'gemini-3.8-flash',
      backups: ['gemini-3.8-flash'], signal: new AbortController().signal, rec: { runs: [] }, mode: 'standard'
    });
    assert.equal(res.modelUsed, 'gemini-3.8-flash');
    assert.deepEqual(calledModels, ['gemini-4-neon', 'gemini-3.8-flash']);
    assert.equal(JSON.parse(app.localStorage.getItem('nutrilens_key_tier_v1')).tier, 'free');
  });
});

describe('8. Claude Artifact build (IS_CLAUDE = true) isolation', () => {
  test('Scenario 8: IS_CLAUDE ignores Gemini tier probe/routing while keeping hasNutritionLabel 1280px & prompt hint', async () => {
    let fetchCalls = 0;
    const sampleCalls = [];
    const sample = async (prompt, opts) => {
      sampleCalls.push({ prompt, opts });
      return { text: samplePreciseReply, truncated: false, modelTierApplied: 'default' };
    };
    const claude = { async use(name) { if (this !== claude) throw new TypeError('Illegal invocation'); return name === 'sample' ? sample : null; } };
    const fakeURL = { createObjectURL: () => 'blob:fake-cl', revokeObjectURL() {} };
    class BigImage {
      set src(_v) { this.width = 2000; this.height = 1500; this.naturalWidth = 2000; this.naturalHeight = 1500; queueMicrotask(() => this.onload?.()); }
    }
    const mkCls = () => {
      const s = new Set();
      return { add: (...a) => a.forEach(x => s.add(x)), remove: (...a) => a.forEach(x => s.delete(x)),
        toggle: (k, f) => (f === undefined ? (s.has(k) ? s.delete(k) : s.add(k)) : (f ? s.add(k) : s.delete(k))),
        replace: (a, b) => { s.delete(a); s.add(b); }, contains: k => s.has(k) };
    };
    const mkEl = (extra = {}) => ({ classList: mkCls(), value: '', innerHTML: '', textContent: '', checked: false,
      disabled: false, dataset: {}, removeAttribute() {}, setAttribute() {}, querySelector: () => null, querySelectorAll: () => [], ...extra });
    const els = {
      '#mealNoteInput': mkEl(), '#refRow': mkEl(),
      '#selectedDate': mkEl({ value: '2026-12-06' }), '#mealTimeInput': mkEl({ value: '12:00' }), '#jobsPanel': mkEl(),
      '#uploadSlots': mkEl()
    };
    const doc = {
      addEventListener() {}, removeEventListener() {},
      documentElement: { classList: mkCls(), lang: 'zh-Hant' },
      querySelector: sel => els[sel] || null,
      querySelectorAll: () => [],
      getElementById: id => els['#' + id] || null,
      createElement: tag => (tag === 'canvas'
        ? { width: 0, height: 0, getContext: () => ({ drawImage() {} }), toDataURL() { return `data:image/jpeg;base64,W${this.width}H${this.height}`; } }
        : mkEl()),
      hidden: false, title: ''
    };
    const app = loadApp({
      globals: { NUTRILENS_PROVIDER: 'claude', claude, URL: fakeURL, Image: BigImage, document: doc },
      fetch: async () => { fetchCalls++; throw new Error('fetch must not be called in Claude mode'); }
    });

    assert.equal(app.get('IS_CLAUDE'), true);
    assert.equal(app.get('isAutoModel')(), false);
    assert.equal(app.get('cloud').syncs(app.get('STORAGE_KEYS').keyTier), false);

    // probePaidTier is a no-op in Claude mode (zero fetch calls)
    const probe = plain(await app.get('gemini').probePaidTier('claude'));
    assert.equal(probe.tier, 'unknown');
    assert.equal(fetchCalls, 0);

    // resolveAnalysisRoute preserves Claude model without Gemini routing
    const route = plain(app.get('resolveAnalysisRoute')({ setting: 'claude-opus-5-5', tier: 'paid', hasNutritionLabel: true }));
    assert.equal(route.model, 'claude-opus-5-5');
    assert.equal(route.auto, false);
    assert.equal(route.thinkingLevel, null);

    // submitAnalysis with label-tagged draft photo in Claude mode keeps 1280px
    app.run(`globalThis.__clJobs = [];
      registerPhotoHooks({ saveForJob: async () => true, deleteDraftPhotos: async () => {} });
      toast = () => {};
      runJob = job => { globalThis.__clJobs.push(job); };`);
    await app.get('ingestCapturedFiles')([{ type: 'image/jpeg', size: 400_000 }]);
    const pid = app.get('draftState').groups[0].photos[0].pid;
    app.get('openQuickPhoto')(pid);
    app.get('toggleQuickPhotoLabel')(true);
    await app.get('submitAnalysis')();
    const clJobs = plain(app.get('globalThis.__clJobs'));
    assert.equal(clJobs[0].hasNutritionLabel, true);
    assert.equal(clJobs[0].imageInfo[0].w, 1280);
    assert.equal(app.get('draftState').groups.length, 0);

    // analyzeJob calls Claude sample with <nutrition_label_hint> injected and zero fetch calls
    const job = { id: 'j-cl', images: [PHOTO], imageInfo: [], note: '', lang: 'zh', refs: [], hasNutritionLabel: true };
    const res = await app.get('analyzeJob')(job, {
      apiKey: 'claude', model: app.get('db').model(), signal: new AbortController().signal, rec: { runs: [] }, mode: 'precise'
    });
    assert.equal(fetchCalls, 0);
    assert.equal(sampleCalls.length, 1);
    assert.match(sampleCalls[0].prompt, /<nutrition_label_hint>/);
    assert.equal(res.items[0].name, '無糖豆漿');
  });
});

describe('9. Plan A: Paid Gemini 4 Stage 2 cross-check (Hydrogen low + 2:1 mainWeight)', () => {
  const sampleNonLabelMealReply = JSON.stringify({
    reasoning: '以紙盒估算份量',
    name: '炒青菜便當',
    packageKcal: 0,
    items: [{
      name: '蒜炒空心菜', fromLabel: false, inPackage: false, published: false, foodKey: '',
      method: 'stirfry', foodType: 'veg', fatSource: 'ingredient', portionText: '一格菜',
      count: 0, weightLow: 120, weight: 135, weightHigh: 150,
      proteinPer100g: 2.2, carbsPer100g: 3.1, fatPer100g: 0.3,
      oilSheen: 'light', separatedOil: false, soupOil: 'none', bowlDiameterCm: 0,
      storePackaging: true, diningSetting: 'store'
    }]
  });
  const hydrogenWeightReply = JSON.stringify({
    estimates: [{ index: 1, geo: '12x8x2.5cm x0.6', weight: 150, method: 'plain', oilSheen: 'none', separatedOil: false, soupOil: 'none' }]
  });
  const flashLiteWeightReply = w => JSON.stringify({
    estimates: [{ index: 1, geo: '10x8x2cm x0.6', weight: w, method: 'plain', oilSheen: 'none', separatedOil: false, soupOil: 'none' }]
  });

  test('CONFIG.precise defines paidWeightModels and paidWeightTimeoutMs while keeping free weightModels', () => {
    const app = loadApp();
    const precise = plain(app.get('CONFIG').precise);
    assert.deepEqual(precise.weightModels, ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite']);
    assert.deepEqual(precise.paidWeightModels, ['gemini-4-hydrogen']);
    assert.equal(precise.paidWeightTimeoutMs, 45_000);
    assert.equal(precise.weightTimeoutMs, 30_000);
  });

  test('Paid no-label Stage 1 gemini-4-hydrogen (medium) + Stage 2 gemini-4-hydrogen (low) with 2:1 weighting', async () => {
    const key = 'PAID-STAGE2-H4';
    const app = loadApp({
      storage: {
        nutrilens_apikey_v1: key,
        nutrilens_apimodel_v1: 'auto',
        nutrilens_key_tier_v1: JSON.stringify({ hash: sha12(key), tier: 'paid', freeFlash: 'gemini-3.8-flash', checkedAt: Date.now() }),
        nutrilens_search_off_until_v1: String(Date.now() + 3600_000)
      }
    });
    const calls = [];
    app.setFetch(async (url, init) => {
      const m = decodeURIComponent(url.match(/models\/([^:]+)/)[1]);
      const body = JSON.parse(init.body);
      calls.push({ model: m, thinking: body.generationConfig?.thinkingConfig });
      if (calls.length === 1) return response(200, okBody(sampleNonLabelMealReply));
      return response(200, okBody(hydrogenWeightReply));
    });

    const rec = { runs: [] };
    const job = { id: 'j-p4', images: [PHOTO], imageInfo: [], note: '', lang: 'zh', refs: [], hasNutritionLabel: false };
    const res = plain(await app.get('analyzeJob')(job, {
      apiKey: key, signal: new AbortController().signal, rec, mode: 'precise'
    }));

    assert.equal(res.modelUsed, 'gemini-4-hydrogen');
    assert.deepEqual(calls.map(c => c.model), ['gemini-4-hydrogen', 'gemini-4-hydrogen']);
    assert.deepEqual(calls[0].thinking, { thinkingLevel: 'medium' });
    assert.deepEqual(calls[1].thinking, { thinkingLevel: 'low' });
    assert.equal(res.items[0].weight, 140);
    assert.deepEqual(res.items[0].src.estimates, [135, 150]);
    assert.equal(res.items[0].src.method, 'stirfry');
    assert.equal(rec.precise.weightStrategy, 'paid-hydrogen');
    assert.equal(rec.precise.mainWeight, 2);
    assert.equal(rec.precise.weightSets, 1);
  });

  test('Free no-label uses gemini-4-hydrogen (medium) + gemini-3.8-flash (low) with 2:1 weighting, and cascades to 3.8 + 3.6 when Hydrogen quota is exhausted', async () => {
    const key = 'FREE-STAGE2-CASCADE';
    const app = loadApp({
      storage: {
        nutrilens_apikey_v1: key,
        nutrilens_apimodel_v1: 'auto',
        nutrilens_key_tier_v1: JSON.stringify({ hash: sha12(key), tier: 'free', freeFlash: 'gemini-3.8-flash', checkedAt: Date.now() }),
        nutrilens_search_off_until_v1: String(Date.now() + 3600_000)
      }
    });

    // 1. Normal free no-label: Stage 1 gemini-4-hydrogen (medium) -> Stage 2 gemini-3.8-flash (low)
    const calls1 = [];
    app.setFetch(async (url, init) => {
      const m = decodeURIComponent(url.match(/models\/([^:]+)/)[1]);
      calls1.push({ model: m, thinking: JSON.parse(init.body).generationConfig?.thinkingConfig });
      if (m === 'gemini-4-hydrogen') return response(200, okBody(sampleNonLabelMealReply));
      if (m === 'gemini-3.8-flash') return response(200, okBody(hydrogenWeightReply));
      throw new Error(`Unexpected model: ${m}`);
    });
    const rec1 = { runs: [] };
    const job1 = { id: 'j-free-h4', images: [PHOTO], imageInfo: [], note: '', lang: 'zh', refs: [], hasNutritionLabel: false };
    const res1 = plain(await app.get('analyzeJob')(job1, {
      apiKey: key, signal: new AbortController().signal, rec: rec1, mode: 'precise'
    }));
    assert.equal(res1.modelUsed, 'gemini-4-hydrogen');
    assert.deepEqual(calls1.map(c => c.model), ['gemini-4-hydrogen', 'gemini-3.8-flash']);
    assert.deepEqual(calls1[0].thinking, { thinkingLevel: 'medium' });
    assert.deepEqual(calls1[1].thinking, { thinkingLevel: 'low' });
    assert.equal(res1.items[0].weight, 140);
    assert.equal(rec1.precise.weightStrategy, 'free-cascade');
    assert.equal(rec1.precise.mainWeight, 2);

    // 2. Hydrogen exhausted (429): Stage 1 falls back to gemini-3.8-flash -> Stage 2 automatically cascades to gemini-3.6-flash (low)
    const calls2 = [];
    app.setFetch(async (url, init) => {
      const m = decodeURIComponent(url.match(/models\/([^:]+)/)[1]);
      calls2.push({ model: m, thinking: JSON.parse(init.body).generationConfig?.thinkingConfig });
      if (m === 'gemini-4-hydrogen') return response(429, { error: { message: 'Quota exceeded for today' } });
      if (m === 'gemini-3.8-flash') return response(200, okBody(sampleNonLabelMealReply));
      if (m === 'gemini-3.6-flash') return response(200, okBody(hydrogenWeightReply));
      throw new Error(`Unexpected model: ${m}`);
    });
    const rec2 = { runs: [] };
    const res2 = plain(await app.get('analyzeJob')(job1, {
      apiKey: key, signal: new AbortController().signal, rec: rec2, mode: 'precise'
    }));
    assert.equal(res2.modelUsed, 'gemini-3.8-flash');
    assert.deepEqual(calls2.map(c => c.model), ['gemini-4-hydrogen', 'gemini-3.8-flash', 'gemini-3.6-flash']);
    assert.deepEqual(calls2[2].thinking, { thinkingLevel: 'low' });
    assert.equal(res2.items[0].weight, 140);
    assert.equal(rec2.precise.weightStrategy, 'free-cascade');

    // 3. Stage 2 gemini-3.8-flash exhausted (429) -> Stage 2 cascades to gemini-3.6-flash (low)
    app.get('modelCooldown').reset();
    const calls3 = [];
    app.setFetch(async url => {
      const m = decodeURIComponent(url.match(/models\/([^:]+)/)[1]);
      calls3.push(m);
      if (m === 'gemini-4-hydrogen') return response(200, okBody(sampleNonLabelMealReply));
      if (m === 'gemini-3.8-flash') return response(429, { error: { message: 'Quota exceeded' } });
      if (m === 'gemini-3.6-flash') return response(200, okBody(hydrogenWeightReply));
      throw new Error(`Unexpected model: ${m}`);
    });
    const res3 = plain(await app.get('analyzeJob')(job1, {
      apiKey: key, signal: new AbortController().signal, rec: { runs: [] }, mode: 'precise'
    }));
    assert.deepEqual(calls3, ['gemini-4-hydrogen', 'gemini-3.8-flash', 'gemini-3.6-flash']);
    assert.equal(res3.items[0].weight, 140);
  });

  test('Pinned non-Gemini-4 model (e.g. gemini-3.6-flash) preserves dual Flash-Lite Stage 2 with mainWeight 1', async () => {
    const key = 'PINNED-36-STAGE2';
    const app = loadApp({
      storage: {
        nutrilens_apikey_v1: key,
        nutrilens_apimodel_v1: 'gemini-3.6-flash',
        nutrilens_key_tier_v1: JSON.stringify({ hash: sha12(key), tier: 'free', freeFlash: 'gemini-3.8-flash', checkedAt: Date.now() }),
        nutrilens_search_off_until_v1: String(Date.now() + 3600_000)
      }
    });
    const calls = [];
    app.setFetch(async url => {
      const m = decodeURIComponent(url.match(/models\/([^:]+)/)[1]);
      calls.push(m);
      if (m === 'gemini-3.6-flash') return response(200, okBody(sampleNonLabelMealReply));
      if (m === 'gemini-3.5-flash-lite') return response(200, okBody(flashLiteWeightReply(110)));
      if (m === 'gemini-3.1-flash-lite') return response(200, okBody(flashLiteWeightReply(120)));
      throw new Error(`Unexpected model called: ${m}`);
    });

    const rec = { runs: [] };
    const job = { id: 'j-pin-s2', images: [PHOTO], imageInfo: [], note: '', lang: 'zh', refs: [], hasNutritionLabel: false };
    const res = plain(await app.get('analyzeJob')(job, {
      apiKey: key, signal: new AbortController().signal, rec, mode: 'precise'
    }));

    assert.equal(res.modelUsed, 'gemini-3.6-flash');
    assert.deepEqual(calls, ['gemini-3.6-flash', 'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite']);
    assert.equal(res.items[0].weight, 120); // median(135, 110, 120)
    assert.equal(rec.precise.weightStrategy, 'flash-lite');
    assert.equal(rec.precise.mainWeight, 1);
    assert.equal(rec.precise.weightSets, 2);
  });
});

describe('10. Wave A: Gemini 4 API modernization, slot preservation, search resilience & mixed-meal Stage 2', () => {
  test('temperature is omitted on Gemini 4 & 3.6–3.9 and retained (0.2) on 2.5–3.5', async () => {
    const app = loadApp();
    const gemini = app.get('gemini');
    const CONFIG = app.get('CONFIG');
    assert.equal(CONFIG.gemini.promptVersion, 8);
    assert.equal(CONFIG.precise.promptVersion, 15);
    assert.equal(CONFIG.suggest.promptVersion, 7);
    assert.equal(CONFIG.image.labelMediaResolution, 'MEDIA_RESOLUTION_ULTRA_HIGH');

    const sentConfigs = new Map();
    app.setFetch(async (url, init) => {
      const m = decodeURIComponent(url.match(/models\/([^:]+)/)[1]);
      sentConfigs.set(m, JSON.parse(init.body).generationConfig);
      return response(200, okBody(sampleStandardReply));
    });
    app.get('webSearch').turnOff();

    for (const m of ['gemini-4-hydrogen', 'gemini-4-neon', 'gemini-3.8-flash', 'gemini-3.6-flash']) {
      await gemini.generate({ key: 'K', model: m, parts: [{ text: 'hi' }], system: 'sys',
        signal: new AbortController().signal, run: { attempts: [] }, task: app.get('NUTRITION_TASK') });
      assert.equal('temperature' in sentConfigs.get(m), false, `${m} must omit deprecated temperature`);
    }
    for (const m of ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemini-2.5-flash']) {
      await gemini.generate({ key: 'K', model: m, parts: [{ text: 'hi' }], system: 'sys',
        signal: new AbortController().signal, run: { attempts: [] }, task: app.get('NUTRITION_TASK') });
      assert.equal(sentConfigs.get(m).temperature, 0.2, `${m} must retain temperature 0.2`);
    }
  });

  test('buildImageParts emits accurate slot labels, attaches Gemini-only mediaResolution, and gemini.generate strips mediaResolution on HTTP 400 fallback', async () => {
    const app = loadApp();
    const buildImageParts = app.get('buildImageParts');

    // Single slot 0 with nutrition label
    const singleLbl = plain(buildImageParts([PHOTO], [0], { model: 'gemini-4-hydrogen', hasNutritionLabel: true }));
    assert.equal(singleLbl.length, 2);
    assert.equal(singleLbl[0].text, '[Photo 1 — Meal / Nutrition facts label]');
    assert.deepEqual(singleLbl[1].mediaResolution, { level: 'MEDIA_RESOLUTION_ULTRA_HIGH' });

    // Skipped slot 1 -> slots [0, 2] without checkbox: slot 0 has no mediaRes, slot 2 gets ULTRA_HIGH
    const skippedSide = plain(buildImageParts([PHOTO, PHOTO], [0, 2], { model: 'gemini-4-neon', hasNutritionLabel: false }));
    assert.equal(skippedSide[0].text, '[Photo 1 — Top-down view]');
    assert.equal(skippedSide[1].mediaResolution, undefined);
    assert.equal(skippedSide[2].text, '[Photo 2 — Scale reference / Nutrition facts label]');
    assert.deepEqual(skippedSide[3].mediaResolution, { level: 'MEDIA_RESOLUTION_ULTRA_HIGH' });

    // Slots [1, 2] (slot 0 cleared) + fallback unknown slot index 3
    const sideAndRef = plain(buildImageParts([PHOTO, PHOTO, PHOTO], [1, 2, 3], { model: 'gemini-3.8-flash', hasNutritionLabel: false }));
    assert.equal(sideAndRef[0].text, '[Photo 1 — ~45° side view for thickness/height]');
    assert.equal(sideAndRef[2].text, '[Photo 2 — Scale reference / Nutrition facts label]');
    assert.equal(sideAndRef[4].text, '[Photo 3]');

    // Gemini 2.5 never gets mediaResolution; useUltraHigh: false suppresses mediaResolution; isClaude: true never attaches it
    const g25 = plain(buildImageParts([PHOTO], [2], { model: 'gemini-2.5-flash', hasNutritionLabel: true }));
    assert.equal(g25[1].mediaResolution, undefined);
    const noUltra = plain(buildImageParts([PHOTO], [2], { model: 'gemini-4-hydrogen', hasNutritionLabel: true, useUltraHigh: false }));
    assert.equal(noUltra[1].mediaResolution, undefined);
    const cl = plain(buildImageParts([PHOTO], [2], { model: 'gemini-4-hydrogen', hasNutritionLabel: true, isClaude: true }));
    assert.equal(cl[1].mediaResolution, undefined);

    // HTTP 400 rejecting mediaResolution triggers automatic single retry with mediaResolution stripped
    const reqBodies = [];
    app.get('webSearch').turnOff();
    app.setFetch(async (_url, init) => {
      const body = JSON.parse(init.body);
      reqBodies.push(body);
      const hasMediaRes = body.contents[0].parts.some(p => p.mediaResolution);
      if (hasMediaRes) return response(400, { error: { message: 'Invalid JSON payload: Unknown name "mediaResolution" at contents[0].parts[1]' } });
      return response(200, okBody(sampleStandardReply));
    });
    const run = { attempts: [] };
    const res = await app.get('gemini').generate({
      key: 'K-MR', model: 'gemini-4-hydrogen', parts: singleLbl, system: 'sys',
      signal: new AbortController().signal, run, task: app.get('NUTRITION_TASK'), thinkingLevel: 'high'
    });
    assert.equal(res.name, '無糖豆漿');
    assert.equal(reqBodies.length, 2);
    assert.equal(reqBodies[0].contents[0].parts.some(p => p.mediaResolution), true);
    assert.equal(reqBodies[1].contents[0].parts.some(p => p.mediaResolution), false);
    assert.equal(run.mediaResFallback, true);
  });

  test('webSearch stores per-key { hash, until }, resets automatically on key change, handles legacy numeric strings, and only turns off on search errors', async () => {
    const app = loadApp({ storage: { nutrilens_apikey_v1: 'KEY-ALPHA' } });
    const webSearch = app.get('webSearch');
    const STORAGE_KEYS = app.get('STORAGE_KEYS');

    assert.equal(webSearch.available(), true);
    webSearch.turnOff();
    const raw = JSON.parse(app.localStorage.getItem(STORAGE_KEYS.searchOff));
    assert.equal(raw.hash, sha12('KEY-ALPHA'));
    assert.ok(raw.until > Date.now());
    assert.equal(webSearch.available(), false);
    assert.equal(webSearch.available('KEY-ALPHA'), false);
    // Changing key automatically restores search availability
    assert.equal(webSearch.available('KEY-BETA'), true);
    app.localStorage.setItem(STORAGE_KEYS.apiKey, 'KEY-BETA');
    assert.equal(webSearch.available(), true);

    // Legacy numeric timestamp string remains backward-compatible
    app.localStorage.setItem(STORAGE_KEYS.searchOff, String(Date.now() + 3600_000));
    assert.equal(webSearch.available(), false);
    app.localStorage.setItem(STORAGE_KEYS.searchOff, String(Date.now() - 1000));
    assert.equal(webSearch.available(), true);

    // HTTP 400 mentioning response_schema / unsupported turns off search and retries without tools
    const a400 = loadApp({ storage: { nutrilens_apikey_v1: 'KEY-400' } });
    let calls400 = 0;
    a400.setFetch(async (_u, init) => {
      calls400++;
      return JSON.parse(init.body).tools
        ? response(400, { error: { message: 'Controlled generation with response_schema and google_search is unsupported' } })
        : response(200, okBody(sampleStandardReply));
    });
    await a400.get('gemini').generate({ key: 'KEY-400', model: 'gemini-3.6-flash', parts: [{ text: 'hi' }], system: 's',
      signal: new AbortController().signal, run: { attempts: [] }, task: a400.get('NUTRITION_TASK') });
    assert.equal(calls400, 2);
    assert.equal(a400.get('webSearch').available(), false);

    // HTTP 403 forbidden for search turns off search and retries without tools
    const a403 = loadApp({ storage: { nutrilens_apikey_v1: 'KEY-403' } });
    let calls403 = 0;
    a403.setFetch(async (_u, init) => {
      calls403++;
      return JSON.parse(init.body).tools
        ? response(403, { error: { message: 'Search grounding is forbidden for this project' } })
        : response(200, okBody(sampleStandardReply));
    });
    await a403.get('gemini').generate({ key: 'KEY-403', model: 'gemini-3.8-flash', parts: [{ text: 'hi' }], system: 's',
      signal: new AbortController().signal, run: { attempts: [] }, task: a403.get('NUTRITION_TASK') });
    assert.equal(calls403, 2);
    assert.equal(a403.get('webSearch').available(), false);

    // clearApiKey() clears STORAGE_KEYS.searchOff
    const mkCls = () => ({ add() {}, remove() {}, toggle() {}, contains: () => false });
    const mkNode = (extra = {}) => ({ classList: mkCls(), value: '', innerHTML: '', textContent: '', ...extra });
    const ui = { '#apiKeyInput': mkNode({ value: 'KEY-403' }), '#apiVerifyStatus': mkNode(), '#apiStatusDot': mkNode(),
      '#apiStatusText': mkNode(), '#apiTierBox': mkNode(), '#apiTierBadge': mkNode(), '#apiTierDesc': mkNode(), '#appBanner': mkNode() };
    const uiDoc = { addEventListener() {}, removeEventListener() {}, documentElement: { classList: mkCls(), lang: 'zh-TW' },
      querySelector: s => ui[s] || null, querySelectorAll: () => [], getElementById: id => ui['#' + id] || null,
      createElement: () => mkNode(), hidden: false, title: '' };
    const aClr = loadApp({ storage: { nutrilens_apikey_v1: 'KEY-CLR', nutrilens_search_off_until_v1: JSON.stringify({ hash: sha12('KEY-CLR'), until: Date.now() + 9e6 }) },
      globals: { document: uiDoc } });
    aClr.run('toast = () => {};');
    assert.equal(aClr.get('webSearch').available(), false);
    aClr.get('clearApiKey')();
    assert.equal(aClr.localStorage.getItem(STORAGE_KEYS.searchOff), null);
    assert.equal(aClr.get('webSearch').available(), true);
  });

  test('parseJsonText filters thought parts, handles non-array parts, and surfaces MAX_TOKENS/SAFETY diagnostics; NUTRITION_TASK uses min-low floor', () => {
    const app = loadApp();
    const parseJsonText = app.get('parseJsonText');
    const NUTRITION_TASK = app.get('NUTRITION_TASK');
    const PRECISE_TASK = app.get('PRECISE_TASK');

    // Thought parts with stray braces are ignored
    const withThought = {
      candidates: [{
        content: { parts: [
          { thought: true, text: 'Let me think { not valid json' },
          { text: '{"name":"雞胸便當","items":[]}' }
        ] },
        finishReason: 'STOP'
      }]
    };
    assert.equal(plain(parseJsonText(withThought)).parsed.name, '雞胸便當');

    // Non-array parts & MAX_TOKENS / SAFETY surface clear diagnostic finishReason
    assert.throws(
      () => parseJsonText({ candidates: [{ content: { parts: null }, finishReason: 'MAX_TOKENS' }] }),
      err => err.finishReason === 'MAX_TOKENS' && /MAX_TOKENS/.test(err.message)
    );
    assert.throws(
      () => parseJsonText({ candidates: [{ content: { parts: [{ text: '{"truncated":' }] }, finishReason: 'MAX_TOKENS' }] }),
      err => err.finishReason === 'MAX_TOKENS' && /MAX_TOKENS/.test(err.message)
    );
    assert.throws(
      () => parseJsonText({ candidates: [{ content: { parts: [] }, finishReason: 'SAFETY' }] }),
      err => err.finishReason === 'SAFETY' && /SAFETY/.test(err.message)
    );

    // NUTRITION_TASK aligns search & thinking floor with PRECISE_TASK (3.6 Flash never drops to 'minimal')
    assert.equal(NUTRITION_TASK.search, true);
    assert.equal(NUTRITION_TASK.thinking, PRECISE_TASK.thinking);
    assert.deepEqual(plain(NUTRITION_TASK.thinking('gemini-3.6-flash'))[0], { thinkingLevel: 'low' });
  });

  test('analyzePrecise mixed-meal Stage 2 sends only unlabeled items + <locked_scale_anchors> + slots and remaps results accurately', async () => {
    const key = 'PAID-MIXED-MEAL';
    const app = loadApp({
      storage: {
        nutrilens_apikey_v1: key,
        nutrilens_apimodel_v1: 'auto',
        nutrilens_key_tier_v1: JSON.stringify({ hash: sha12(key), tier: 'paid', freeFlash: 'gemini-3.8-flash', checkedAt: Date.now() }),
        nutrilens_search_off_until_v1: JSON.stringify({ hash: sha12(key), until: Date.now() + 3600_000 })
      }
    });

    const mixedStage1 = JSON.stringify({
      reasoning: '豆漿來自營養標示，配菜依圖估算',
      name: '豆漿與青菜白飯',
      packageKcal: 0,
      items: [
        { name: '無糖豆漿', fromLabel: true, inPackage: false, published: false, foodKey: '', method: 'plain', foodType: 'other',
          fatSource: 'ingredient', portionText: '1 瓶 400ml', count: 1, weightLow: 400, weight: 400, weightHigh: 400,
          proteinPer100g: 3.4, carbsPer100g: 1.5, fatPer100g: 1.9, oilSheen: 'none', separatedOil: false, soupOil: 'none',
          bowlDiameterCm: 0, storePackaging: false, diningSetting: 'store' },
        { name: '蒜炒空心菜', fromLabel: false, inPackage: false, published: false, foodKey: '', method: 'stirfry', foodType: 'veg',
          fatSource: 'ingredient', portionText: '一格菜', count: 0, weightLow: 100, weight: 120, weightHigh: 140,
          proteinPer100g: 2.2, carbsPer100g: 3.1, fatPer100g: 0.3, oilSheen: 'light', separatedOil: false, soupOil: 'none',
          bowlDiameterCm: 0, storePackaging: true, diningSetting: 'store' },
        { name: '白飯', fromLabel: false, inPackage: false, published: false, foodKey: '白飯', method: 'plain', foodType: 'starch',
          fatSource: 'ingredient', portionText: '半盒', count: 0, weightLow: 150, weight: 180, weightHigh: 210,
          proteinPer100g: 3.1, carbsPer100g: 41, fatPer100g: 0.3, oilSheen: 'none', separatedOil: false, soupOil: 'none',
          bowlDiameterCm: 0, storePackaging: true, diningSetting: 'store' }
      ]
    });
    const mixedStage2 = JSON.stringify({
      estimates: [
        { index: 1, geo: '10x8x2cm x0.6', weight: 150, method: 'stirfry', oilSheen: 'light', separatedOil: false, soupOil: 'none' },
        { index: 2, geo: '12x10x2cm x0.85', weight: 210, method: 'plain', oilSheen: 'none', separatedOil: false, soupOil: 'none' }
      ]
    });

    const calls = [];
    app.setFetch(async (url, init) => {
      const m = decodeURIComponent(url.match(/models\/([^:]+)/)[1]);
      const body = JSON.parse(init.body);
      calls.push({ model: m, body });
      if (calls.length === 1) return response(200, okBody(mixedStage1));
      return response(200, okBody(mixedStage2));
    });

    const job = { id: 'j-mix', images: [PHOTO, PHOTO], slots: [0, 2], imageInfo: [], note: '', lang: 'zh', refs: [], hasNutritionLabel: true };
    const res = plain(await app.get('analyzeJob')(job, {
      apiKey: key, signal: new AbortController().signal, rec: { runs: [] }, mode: 'precise'
    }));

    assert.equal(calls.length, 2);
    // Stage 1: slots [0, 2] accurately labeled + ULTRA_HIGH mediaResolution on both (hasNutritionLabel)
    const s1Parts = calls[0].body.contents[0].parts;
    assert.match(s1Parts[0].text, /1st top view, 2nd scale reference or nutrition label/);
    assert.equal(s1Parts[1].text, '[Photo 1 — Top-down view]');
    assert.deepEqual(s1Parts[2].mediaResolution, { level: 'MEDIA_RESOLUTION_ULTRA_HIGH' });
    assert.equal(s1Parts[3].text, '[Photo 2 — Scale reference / Nutrition facts label]');
    assert.deepEqual(s1Parts[4].mediaResolution, { level: 'MEDIA_RESOLUTION_ULTRA_HIGH' });

    // Stage 2: ONLY the 2 unlabeled items + <locked_scale_anchors> for 無糖豆漿 + NO mediaResolution
    const s2Parts = calls[1].body.contents[0].parts;
    assert.match(s2Parts[0].text, /1\. 蒜炒空心菜\n2\. 白飯/);
    assert.doesNotMatch(s2Parts[0].text, /1\. 無糖豆漿/);
    assert.match(s2Parts[0].text, /<locked_scale_anchors>.*無糖豆漿: 400 g \(1 瓶 400ml\).*<\/locked_scale_anchors>/);
    assert.match(s2Parts[0].text, /1st top view, 2nd scale reference or nutrition label/);
    assert.equal(s2Parts.some(p => p.mediaResolution), false);

    // Combined items: item 0 locked at 400g, items 1 & 2 get 2:1 weighted average with Stage 2
    assert.equal(res.items[0].name, '無糖豆漿');
    assert.equal(res.items[0].weight, 400);
    assert.deepEqual(res.items[0].src.estimates, [400]);
    assert.equal(res.items[1].name, '蒜炒空心菜');
    assert.equal(res.items[1].weight, 130); // (120*2 + 150)/3 = 130
    assert.deepEqual(res.items[1].src.estimates, [120, 150]);
    assert.equal(res.items[2].name, '白飯');
    assert.equal(res.items[2].weight, 190); // (180*2 + 210)/3 = 190
    assert.deepEqual(res.items[2].src.estimates, [180, 210]);
  });

  test('submitAnalysis preserves labelFlags [false, true] and persists 1280px label photo so reload + retryJob does not downgrade to 1024px', async () => {
    const fakeURL = { createObjectURL: () => 'blob:slot-test', revokeObjectURL() {} };
    class BigImage {
      set src(_v) { this.width = 2000; this.height = 1500; this.naturalWidth = 2000; this.naturalHeight = 1500; queueMicrotask(() => this.onload?.()); }
    }
    const mkCls = () => {
      const s = new Set();
      return { add: (...a) => a.forEach(x => s.add(x)), remove: (...a) => a.forEach(x => s.delete(x)),
        toggle: (k, f) => (f === undefined ? (s.has(k) ? s.delete(k) : s.add(k)) : (f ? s.add(k) : s.delete(k))),
        replace: (a, b) => { s.delete(a); s.add(b); }, contains: k => s.has(k) };
    };
    const mkEl = (extra = {}) => ({ classList: mkCls(), value: '', innerHTML: '', textContent: '', checked: false,
      disabled: false, dataset: {}, removeAttribute() {}, setAttribute() {}, querySelector: () => null, querySelectorAll: () => [], ...extra });
    const els = {
      '#mealNoteInput': mkEl(), '#refRow': mkEl(),
      '#selectedDate': mkEl({ value: '2026-12-06' }), '#mealTimeInput': mkEl({ value: '12:00' }), '#jobsPanel': mkEl(),
      '#uploadSlots': mkEl()
    };
    const doc = {
      addEventListener() {}, removeEventListener() {}, documentElement: { classList: mkCls(), lang: 'zh-TW' },
      querySelector: sel => els[sel] || null, querySelectorAll: () => [], getElementById: id => els['#' + id] || null,
      createElement: tag => (tag === 'canvas'
        ? { width: 0, height: 0, getContext: () => ({ drawImage() {} }), toDataURL() { return `data:image/jpeg;base64,W${this.width}H${this.height}`; } }
        : mkEl()),
      hidden: false, title: ''
    };
    const app = loadApp({
      storage: { nutrilens_apikey_v1: 'KEY-SLOTS', nutrilens_apimodel_v1: 'gemini-4-neon' },
      globals: { URL: fakeURL, Image: BigImage, document: doc }
    });
    app.run(`globalThis.__savedMap = new Map(); globalThis.__runJobs = [];
      registerPhotoHooks({
        putDraftPhoto: async () => true,
        deleteDraftPhotos: async () => {},
        saveForJob: async (job, imgs) => { globalThis.__savedMap.set(job.id, [...imgs]); return true; },
        getForJob: async id => globalThis.__savedMap.get(id) || []
      });
      toast = () => {};
      runJob = job => { globalThis.__runJobs.push({ id: job.id, slots: [...(job.slots || [])], labelFlags: [...(job.labelFlags || [])], images: [...job.images], imageInfo: job.imageInfo }); };`);

    // Ingest 2 photos: photo 0 = food (1024px on submit), photo 1 = nutrition label (1280px preserved)
    await app.get('ingestCapturedFiles')([
      { type: 'image/jpeg', size: 500_000 },
      { type: 'image/jpeg', size: 500_000 }
    ]);
    const pid1 = app.get('draftState').groups[0].photos[1].pid;
    app.get('openQuickPhoto')(pid1);
    app.get('toggleQuickPhotoLabel')(true);
    await app.get('submitAnalysis')();

    const first = plain(app.get('globalThis.__runJobs')[0]);
    assert.deepEqual(first.slots, [0, 1]);
    assert.deepEqual(first.labelFlags, [false, true]);
    assert.equal(first.images[0], 'data:image/jpeg;base64,W1024H768');
    assert.equal(first.images[1], 'data:image/jpeg;base64,W1280H960');
    // Persisted in IDB: label photo kept at 1280px!
    const persisted = plain(app.get('globalThis.__savedMap').get(first.id));
    assert.deepEqual(persisted, ['data:image/jpeg;base64,W1024H768', 'data:image/jpeg;base64,W1280H960']);

    // Simulate reload + Retry: restoreJobs restores labelFlags, retryJob loads 1280px label photo from IDB
    app.get('restoreJobs')();
    assert.deepEqual(plain(app.get('state').jobs[0].labelFlags), [false, true]);
    assert.deepEqual(plain(app.get('state').jobs[0].images), []);
    await app.get('retryJob')(first.id);
    const retried = plain(app.get('globalThis.__runJobs')[1]);
    assert.deepEqual(retried.labelFlags, [false, true]);
    assert.equal(retried.images[1], 'data:image/jpeg;base64,W1280H960', 'retryJob must not downgrade label photo from 1280px to 1024px');

    // Single photo tagged as nutrition label AFTER ingest: persisted image is 1280px
    await app.get('ingestCapturedFiles')([{ type: 'image/jpeg', size: 500_000 }]);
    const pidSolo = app.get('draftState').groups[0].photos[0].pid;
    app.get('openQuickPhoto')(pidSolo);
    app.get('toggleQuickPhotoLabel')(true);
    await app.get('submitAnalysis')();
    const lblJob = plain(app.get('globalThis.__runJobs')[2]);
    assert.deepEqual(lblJob.labelFlags, [true]);
    assert.deepEqual(plain(app.get('globalThis.__savedMap').get(lblJob.id)), ['data:image/jpeg;base64,W1280H960']);
  });

  test('runSuggest routes Auto mode (paid & free) to gemini-3.5-flash-lite (low) while honoring pinned models', async () => {
    const key = 'PAID-SUGGEST';
    const timeouts = [];
    const trackingTimeout = (fn, ms, ...args) => { timeouts.push(ms); return setTimeout(fn, ms, ...args); };
    const mkEl = () => ({ value: '', textContent: '', innerHTML: '', disabled: false,
      classList: { toggle() {}, add() {}, remove() {}, contains: () => false },
      querySelector: () => ({ textContent: '' }), scrollIntoView() {} });
    const els = Object.fromEntries(['#suggestModal', '#suggestNote', '#suggestLeft', '#suggestHint', '#suggestSlots', '#suggestPlaces',
      '#dietPrefsSummary', '#suggestRunBtn', '#suggestResult'].map(k => [k, mkEl()]));
    const doc = { addEventListener() {}, removeEventListener() {},
      documentElement: { classList: { contains: () => false, add() {}, remove() {}, toggle() {} }, lang: 'zh-TW' },
      querySelector: s => els[s] || null, querySelectorAll: () => [], getElementById: id => els['#' + id] || mkEl(),
      createElement: mkEl, hidden: false, title: '' };
    const app = loadApp({
      storage: {
        nutrilens_apikey_v1: key,
        nutrilens_apimodel_v1: 'auto',
        nutrilens_key_tier_v1: JSON.stringify({ hash: sha12(key), tier: 'paid', freeFlash: 'gemini-3.8-flash', checkedAt: Date.now() }),
        nutrilens_search_off_until_v1: JSON.stringify({ hash: sha12(key), until: Date.now() + 3600_000 })
      },
      globals: { document: doc, setTimeout: trackingTimeout }
    });
    const today = app.get('todayStr')();
    app.get('db').resetGoals({ cal: 1200, p: 60, c: 120, f: 40 }, today);
    app.get('db').saveMeals([{ id: 'm1', date: today, time: '12:00', name: '午餐', cal: 600, p: 30, c: 60, f: 20, items: [] }]);
    app.run('state.suggest = { slots: ["dinner"], result: null, avoid: [], busy: false, correcting: false, error: "", ctrl: null }');

    const calls = [];
    const reply = JSON.stringify({
      meals: [{ slot: 'dinner', options: [{ title: '雞胸飯', place: '便當店', why: '剛好',
        foods: [
          { name: '雞胸', portion: '1 片', grams: 120, published: false, foodKey: '', method: 'plain', foodType: 'meat',
            proteinPer100g: 25, carbsPer100g: 0, fatPer100g: 2 },
          { name: '白飯', portion: '1 碗', grams: 150, published: false, foodKey: '白飯', method: 'plain', foodType: 'starch',
            proteinPer100g: 3.1, carbsPer100g: 41, fatPer100g: 0.3 }
        ] }] }],
      tip: 'ok'
    });
    app.setFetch(async (url, init) => {
      const m = decodeURIComponent(url.match(/models\/([^:]+)/)[1]);
      calls.push({ model: m, body: JSON.parse(init.body) });
      return response(200, okBody(reply));
    });
    await app.get('runSuggest')();

    assert.ok(calls.length >= 1);
    assert.equal(calls[0].model, 'gemini-3.5-flash-lite');
    assert.deepEqual(calls[0].body.generationConfig.thinkingConfig, { thinkingLevel: 'low' });
    assert.ok(timeouts.includes(125_000), `expected outer timeout >= 125000ms for suggest auto, got ${JSON.stringify(timeouts)}`);

    // Free Auto also routes to gemini-3.5-flash-lite (low)
    calls.length = 0; timeouts.length = 0;
    app.localStorage.setItem('nutrilens_key_tier_v1',
      JSON.stringify({ hash: sha12(key), tier: 'free', freeFlash: 'gemini-3.8-flash', checkedAt: Date.now() }));
    app.localStorage.removeItem('nutrilens_suggest_cache_v1');
    await app.get('runSuggest')();
    assert.ok(calls.length >= 1);
    assert.equal(calls[0].model, 'gemini-3.5-flash-lite');
    assert.deepEqual(calls[0].body.generationConfig.thinkingConfig, { thinkingLevel: 'low' });

    // Pinned model still honored with full 2-call Gemini 4 outer timeout
    calls.length = 0; timeouts.length = 0;
    app.localStorage.setItem('nutrilens_apimodel_v1', 'gemini-4-hydrogen');
    app.localStorage.removeItem('nutrilens_suggest_cache_v1');
    await app.get('runSuggest')();
    assert.ok(calls.length >= 1);
    assert.equal(calls[0].model, 'gemini-4-hydrogen');
    assert.equal('temperature' in calls[0].body.generationConfig, false);
    assert.ok(timeouts.includes(255_000), `expected 255000ms outer timeout for pinned Gemini 4, got ${JSON.stringify(timeouts)}`);
  });

  test('runValidation preserves true slots [0, 2], honors #valHasLabel, and routes via resolveJobRoute with fixed model', async () => {
    const key = 'PAID-VAL';
    const mkCls = () => ({ add() {}, remove() {}, toggle() {}, contains: () => false });
    const mkEl = (extra = {}) => ({ classList: mkCls(), value: '', innerHTML: '', textContent: '', checked: false, ...extra });
    const els = {
      '#valBody': mkEl(), '#valLabel': mkEl({ value: '豆漿餐' }), '#valNote': mkEl({ value: '' }),
      '#valCal': mkEl({ value: '400' }), '#valP': mkEl({ value: '20' }), '#valC': mkEl({ value: '40' }), '#valF': mkEl({ value: '15' }),
      '#valStd': mkEl({ checked: true }), '#valPre': mkEl({ checked: false }), '#valRuns': mkEl({ value: '1' }),
      '#valHasLabel': mkEl({ checked: true }), '#valCost': mkEl()
    };
    const doc = { addEventListener() {}, removeEventListener() {}, documentElement: { classList: mkCls(), lang: 'zh-TW' },
      querySelector: s => els[s] || null, querySelectorAll: () => [], getElementById: id => els['#' + id] || null,
      createElement: () => mkEl(), hidden: false, title: '' };
    const app = loadApp({
      storage: {
        nutrilens_apikey_v1: key,
        nutrilens_apimodel_v1: 'auto',
        nutrilens_key_tier_v1: JSON.stringify({ hash: sha12(key), tier: 'paid', freeFlash: 'gemini-3.8-flash', checkedAt: Date.now() }),
        nutrilens_search_off_until_v1: JSON.stringify({ hash: sha12(key), until: Date.now() + 3600_000 })
      },
      globals: { document: doc }
    });
    app.run('toast = () => {};');
    const val = app.get('validation');
    val.images[0] = PHOTO; val.infos[0] = { w: 1280, h: 960, sentKB: 100 };
    val.images[2] = PHOTO; val.infos[2] = { w: 1280, h: 960, sentKB: 100 };

    const calls = [];
    app.setFetch(async (url, init) => {
      const m = decodeURIComponent(url.match(/models\/([^:]+)/)[1]);
      calls.push({ model: m, body: JSON.parse(init.body) });
      return response(200, okBody(sampleStandardReply));
    });

    await app.get('runValidation')();

    assert.equal(calls.length, 1);
    assert.equal(calls[0].model, 'gemini-4-hydrogen');
    assert.deepEqual(calls[0].body.generationConfig.thinkingConfig, { thinkingLevel: 'low' });
    const parts = calls[0].body.contents[0].parts;
    assert.match(parts[0].text, /1st top view, 2nd scale reference or nutrition label/);
    assert.match(parts[0].text, /<nutrition_label_hint>/);
    assert.equal(parts[1].text, '[Photo 1 — Top-down view]');
    assert.equal(parts[3].text, '[Photo 2 — Scale reference / Nutrition facts label]');
    assert.deepEqual(parts[4].mediaResolution, { level: 'MEDIA_RESOLUTION_ULTRA_HIGH' });
    const saved = plain(val.cases());
    assert.equal(saved.length, 1);
    assert.deepEqual(saved[0].slots, [0, 2]);
    assert.equal(saved[0].hasNutritionLabel, true);
    assert.equal(saved[0].model, 'gemini-4-hydrogen');
  });

  test('Paid gemini-4-hydrogen search-grounding 403 and search-429 strip tools, retry on gemini-4-hydrogen, and preserve paid tier cache', async () => {
    for (const [status, msg] of [
      [403, 'Search grounding is forbidden for this project'],
      [429, 'Search grounding quota exceeded, limit: 0']
    ]) {
      const key = `PAID-SEARCH-${status}`;
      const app = loadApp({
        storage: {
          nutrilens_apikey_v1: key,
          nutrilens_apimodel_v1: 'auto',
          nutrilens_key_tier_v1: JSON.stringify({ hash: sha12(key), tier: 'paid', freeFlash: 'gemini-3.8-flash', checkedAt: Date.now() })
        }
      });
      const calls = [];
      app.setFetch(async (url, init) => {
        const m = decodeURIComponent(url.match(/models\/([^:]+)/)[1]);
        const body = JSON.parse(init.body);
        calls.push({ model: m, tools: Boolean(body.tools) });
        if (body.tools) return response(status, { error: { message: msg } });
        return response(200, okBody(sampleStandardReply));
      });
      const job = { id: `j-ps-${status}`, images: [PHOTO], slots: [0], imageInfo: [], note: '', lang: 'zh', refs: [], hasNutritionLabel: false };
      const res = plain(await app.get('analyzeJob')(job, {
        apiKey: key, signal: new AbortController().signal, rec: { runs: [] }, mode: 'standard'
      }));
      assert.equal(res.modelUsed, 'gemini-4-hydrogen', `HTTP ${status} search error must succeed on gemini-4-hydrogen`);
      assert.deepEqual(calls, [
        { model: 'gemini-4-hydrogen', tools: true },
        { model: 'gemini-4-hydrogen', tools: false }
      ]);
      assert.equal(app.get('webSearch').available(key), false, `HTTP ${status} search error must turn off webSearch`);
      assert.equal(app.get('keyTierCache').get(key)?.tier, 'paid', `HTTP ${status} search error must NOT downgrade paid tier cache`);
    }
  });

  test('Narrowed unknown-name mediaResolution check preserves mediaResolution on thinkingLevel/google_search 400s, and sparse buildImageParts keeps slot alignment', async () => {
    const app = loadApp();
    const buildImageParts = app.get('buildImageParts');

    // Sparse array [PHOTO, null, PHOTO] preserves slot 2 for the second photo
    const sparse = plain(buildImageParts([PHOTO, null, PHOTO], null, { model: 'gemini-4-neon', hasNutritionLabel: false }));
    assert.equal(sparse.length, 4);
    assert.equal(sparse[0].text, '[Photo 1 — Top-down view]');
    assert.equal(sparse[1].mediaResolution, undefined);
    assert.equal(sparse[2].text, '[Photo 2 — Scale reference / Nutrition facts label]');
    assert.deepEqual(sparse[3].mediaResolution, { level: 'MEDIA_RESOLUTION_ULTRA_HIGH' });

    // 400 Unknown name "thinkingLevel" must NOT strip mediaResolution; it falls back thinkingConfig instead
    const parts = plain(buildImageParts([PHOTO], [0], { model: 'gemini-4-hydrogen', hasNutritionLabel: true }));
    app.get('webSearch').turnOff();
    const bodiesThink = [];
    app.setFetch(async (_u, init) => {
      const b = JSON.parse(init.body);
      bodiesThink.push(b);
      if (b.generationConfig?.thinkingConfig?.thinkingLevel === 'high') {
        return response(400, { error: { message: 'Invalid JSON payload: Unknown name "thinkingLevel" at generationConfig.thinkingConfig' } });
      }
      return response(200, okBody(sampleStandardReply));
    });
    const runThink = { attempts: [] };
    await app.get('gemini').generate({
      key: 'K-TH', model: 'gemini-4-hydrogen', parts, system: 'sys',
      signal: new AbortController().signal, run: runThink, task: app.get('NUTRITION_TASK'), thinkingLevel: 'high'
    });
    assert.equal(bodiesThink.length, 2);
    assert.equal(runThink.mediaResFallback, undefined);
    assert.equal(bodiesThink[1].contents[0].parts.some(p => p.mediaResolution), true, 'mediaResolution must stay intact after thinkingLevel 400');

    // 400 Unknown name "google_search" must NOT strip mediaResolution; it drops tools instead
    const appSearch = loadApp({ storage: { nutrilens_apikey_v1: 'K-GS' } });
    const bodiesSearch = [];
    appSearch.setFetch(async (_u, init) => {
      const b = JSON.parse(init.body);
      bodiesSearch.push(b);
      if (b.tools) return response(400, { error: { message: 'Invalid JSON payload: Unknown name "google_search" at tools[0]' } });
      return response(200, okBody(sampleStandardReply));
    });
    const runSearch = { attempts: [] };
    await appSearch.get('gemini').generate({
      key: 'K-GS', model: 'gemini-4-hydrogen', parts, system: 'sys',
      signal: new AbortController().signal, run: runSearch, task: appSearch.get('NUTRITION_TASK'), thinkingLevel: 'high'
    });
    assert.equal(bodiesSearch.length, 2);
    assert.equal(runSearch.mediaResFallback, undefined);
    assert.equal(runSearch.searchOff, 400);
    assert.equal(bodiesSearch[1].contents[0].parts.some(p => p.mediaResolution), true, 'mediaResolution must stay intact after google_search 400');
  });

  test('webSearch.turnOff is silent when storage throws, and onboardingVerifyKey resets searchOff on key change', async () => {
    const throwingStorage = {
      getItem: () => null,
      setItem: () => { throw new DOMException('Quota exceeded', 'QuotaExceededError'); },
      removeItem: () => {}
    };
    const app = loadApp({ globals: { localStorage: throwingStorage } });
    app.run('globalThis.__toasts = []; toast = (m, t) => { globalThis.__toasts.push({ m, t }); };');
    app.get('webSearch').turnOff('KEY-SILENT');
    assert.deepEqual(plain(app.get('globalThis.__toasts')), [], 'webSearch.turnOff must not emit storageFail toast');

    // onboardingVerifyKey resets searchOff when saving a different API key
    const mkCls = () => ({ add() {}, remove() {}, toggle() {}, contains: () => false });
    const mkEl = (extra = {}) => ({ classList: mkCls(), value: '', innerHTML: '', textContent: '', disabled: false, focus() {}, ...extra });
    const els = { '#obKey': mkEl({ value: 'KEY-NEW' }), '#obKeyStatus': mkEl(), '#obVerifyBtn': mkEl(), '#obKeyNext': mkEl(),
      '#apiStatusDot': mkEl(), '#apiStatusText': mkEl() };
    const doc = { addEventListener() {}, removeEventListener() {}, documentElement: { classList: mkCls(), lang: 'zh-TW' },
      querySelector: s => els[s] || null, querySelectorAll: () => [], getElementById: id => els['#' + id] || null,
      createElement: () => mkEl(), hidden: false, title: '' };
    const obApp = loadApp({
      storage: {
        nutrilens_apikey_v1: 'KEY-OLD',
        nutrilens_search_off_until_v1: JSON.stringify({ hash: sha12('KEY-OLD'), until: Date.now() + 3600_000 })
      },
      globals: { document: doc }
    });
    obApp.setFetch(async url => {
      if (url.includes('/models?')) return response(200, { models: [{ name: 'models/gemini-3.8-flash', supportedGenerationMethods: ['generateContent'] }] });
      return response(429, { error: { message: 'free_tier limit: 0' } });
    });
    await obApp.get('onboardingVerifyKey')();
    assert.equal(obApp.localStorage.getItem(obApp.get('STORAGE_KEYS').searchOff), null);
    assert.equal(obApp.get('webSearch').available(), true);
  });

  test('runSuggest round 2 reuses round 1 fallback winner instead of retrying failed primary model', async () => {
    const key = 'DOWNGRADE-SUGGEST';
    const mkEl = () => ({ value: '', textContent: '', innerHTML: '', disabled: false,
      classList: { toggle() {}, add() {}, remove() {}, contains: () => false },
      querySelector: () => ({ textContent: '' }), scrollIntoView() {} });
    const els = Object.fromEntries(['#suggestModal', '#suggestNote', '#suggestLeft', '#suggestHint', '#suggestSlots', '#suggestPlaces',
      '#dietPrefsSummary', '#suggestRunBtn', '#suggestResult'].map(k => [k, mkEl()]));
    const doc = { addEventListener() {}, removeEventListener() {},
      documentElement: { classList: { contains: () => false, add() {}, remove() {}, toggle() {} }, lang: 'zh-TW' },
      querySelector: s => els[s] || null, querySelectorAll: () => [], getElementById: id => els['#' + id] || mkEl(),
      createElement: mkEl, hidden: false, title: '' };
    const app = loadApp({
      storage: {
        nutrilens_apikey_v1: key,
        nutrilens_apimodel_v1: 'auto',
        nutrilens_key_tier_v1: JSON.stringify({ hash: sha12(key), tier: 'free', freeFlash: 'gemini-3.8-flash', checkedAt: Date.now() }),
        nutrilens_search_off_until_v1: JSON.stringify({ hash: sha12(key), until: Date.now() + 3600_000 })
      },
      globals: { document: doc }
    });
    const today = app.get('todayStr')();
    app.get('db').resetGoals({ cal: 2000, p: 130, c: 240, f: 55 }, today);
    app.get('db').saveMeals([{ id: 'm1', date: today, time: '12:00', name: '午餐', cal: 700, p: 40, c: 80, f: 20, items: [] }]);
    app.run('state.suggest = { slots: ["dinner"], result: null, avoid: [], busy: false, correcting: false, error: "", ctrl: null }');

    // Low-kcal reply intentionally triggers round 2 correction
    const underTargetReply = JSON.stringify({
      meals: [{ slot: 'dinner', options: [{ title: '雞胸飯', place: '便當店', why: '輕食',
        foods: [{ name: '雞胸', portion: '1 片', grams: 120, published: false, foodKey: '', method: 'plain', foodType: 'meat',
          proteinPer100g: 25, carbsPer100g: 0, fatPer100g: 2 }] }] }],
      tip: 'ok'
    });
    const calledModels = [];
    app.setFetch(async url => {
      const m = decodeURIComponent(url.match(/models\/([^:]+)/)[1]);
      calledModels.push(m);
      if (m === 'gemini-3.5-flash-lite') return response(503, { error: { message: 'Overloaded' } });
      return response(200, okBody(underTargetReply));
    });

    await app.get('runSuggest')();
    assert.deepEqual(calledModels, ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemini-3.1-flash-lite'],
      'round 2 correction must start directly on round 1 winner gemini-3.1-flash-lite without retrying failed primary');
  });

  test('runValidation blocks re-entrancy, enters running state before resolveJobRoute, preserves inputs on cancel, and updates #valModelNote with hasNutritionLabel', async () => {
    const key = 'FREE-VAL-CANCEL';
    const mkCls = () => ({ add() {}, remove() {}, toggle() {}, contains: () => false });
    const mkEl = (extra = {}) => ({ classList: mkCls(), value: '', innerHTML: '', textContent: '', checked: false, ...extra });
    const els = {
      '#valBody': mkEl(), '#valLabel': mkEl({ value: '秤重測試餐' }), '#valNote': mkEl({ value: '飯半碗' }),
      '#valCal': mkEl({ value: '520' }), '#valP': mkEl({ value: '35' }), '#valC': mkEl({ value: '60' }), '#valF': mkEl({ value: '14' }),
      '#valStd': mkEl({ checked: true }), '#valPre': mkEl({ checked: false }), '#valRuns': mkEl({ value: '1' }),
      '#valHasLabel': mkEl({ checked: false }), '#valCost': mkEl(), '#valModelNote': mkEl()
    };
    const doc = { addEventListener() {}, removeEventListener() {}, documentElement: { classList: mkCls(), lang: 'zh-TW' },
      querySelector: s => els[s] || null, querySelectorAll: () => [], getElementById: id => els['#' + id] || null,
      createElement: () => mkEl(), hidden: false, title: '' };
    const app = loadApp({
      storage: {
        nutrilens_apikey_v1: key,
        nutrilens_apimodel_v1: 'auto',
        nutrilens_key_tier_v1: JSON.stringify({ hash: sha12(key), tier: 'free', freeFlash: 'gemini-3.8-flash', checkedAt: Date.now() })
      },
      globals: { document: doc }
    });
    app.run('toast = () => {};');

    // Free Auto #valModelNote switches between gemini-4-hydrogen (no label) and gemini-3.8-flash (with label)
    app.get('updateValidationCost')();
    assert.match(els['#valModelNote'].textContent, /gemini-4-hydrogen/);
    els['#valHasLabel'].checked = true;
    app.get('updateValidationCost')();
    assert.match(els['#valModelNote'].textContent, /gemini-3\.8-flash/);

    // Start runValidation with deferred resolveJobRoute; verify immediate ctrl/progress, re-entrancy guard, and form preservation on cancel
    const val = app.get('validation');
    val.images[0] = PHOTO; val.infos[0] = { w: 1280, h: 960, sentKB: 100 };
    app.run(`globalThis.__routeCalls = 0;
      resolveJobRoute = (_k, _j, { signal }) => {
        globalThis.__routeCalls++;
        return new Promise((_res, rej) => { signal?.addEventListener('abort', () => rej(new DOMException('Aborted', 'AbortError')), { once: true }); });
      };`);

    const p1 = app.get('runValidation')();
    assert.ok(val.ctrl, 'validation.ctrl must be active immediately before async route probe resolves');
    assert.match(els['#valBody'].innerHTML, /data-action="val-cancel"/, 'UI must show cancel button immediately');
    // Double-tap while running must be ignored
    const p2 = app.get('runValidation')();
    await p2;
    assert.equal(app.get('globalThis.__routeCalls'), 1, 're-entrant runValidation call must be ignored');

    // Simulate DOM reset then cancel during resolveJobRoute -> inputs must be restored and ctrl/progress cleared
    els['#valCal'].value = '';
    els['#valLabel'].value = '';
    val.ctrl.abort('USER');
    await p1;
    assert.equal(val.ctrl, null);
    assert.equal(val.progress, '');
    assert.equal(els['#valCal'].value, '520', 'cancel during resolveJobRoute must preserve typed truth calories');
    assert.equal(els['#valLabel'].value, '秤重測試餐', 'cancel during resolveJobRoute must preserve typed label');
  });
});

describe('Golden-5 Part 1 — Free-Tier bare 429 search fix, thinking dedup, unknown-tier TTL & voice timeouts', () => {
  test('Free-tier bare 429 retries same thinking level without tools, succeeds, and disables webSearch; genuine RPM 429 preserves webSearch; cached free tier skips tools upfront', async () => {
    // 1. Bare 429 on unprobed/pinned key -> retries immediately at SAME thinkingLevel without tools, succeeds, calls webSearch.turnOff + sets run.searchOff = 429
    const keyBare = 'AIzaSy-FREE-BARE-429';
    const appBare = loadApp({ storage: { nutrilens_apikey_v1: keyBare } });
    const reqBodies = [];
    appBare.setFetch(async (_u, init) => {
      const b = JSON.parse(init.body);
      reqBodies.push(b);
      if (b.tools) {
        return response(429, { error: { message: 'You exceeded your current quota, please check your plan and billing details.' } });
      }
      return response(200, okBody(samplePreciseReply));
    });
    const runBare = { attempts: [] };
    const resBare = plain(await appBare.get('gemini').generate({
      key: keyBare, model: 'gemini-3.8-flash', parts: [{ text: 'hi' }], system: 'sys',
      signal: new AbortController().signal, run: runBare, task: appBare.get('PRECISE_TASK')
    }));
    assert.equal(reqBodies.length, 2, 'bare 429 must trigger exactly one immediate retry without tools');
    assert.ok(reqBodies[0].tools, 'first attempt sends google_search tool');
    assert.equal(reqBodies[1].tools, undefined, 'retry omits google_search tool');
    assert.deepEqual(reqBodies[1].generationConfig.thinkingConfig, reqBodies[0].generationConfig.thinkingConfig,
      'bare 429 retry must keep the exact same thinking level');
    assert.equal(runBare.searchOff, 429, 'successful bare-429 probe retry must record run.searchOff = 429');
    assert.equal(resBare.meta.searchOffered, false);
    assert.equal(appBare.get('webSearch').available(keyBare), false, 'successful bare-429 probe retry must turn off webSearch for 12h');

    // Also verify single-attempt model (e.g. non-Gemini-3/4 custom model with attempts = [null]) still retries without exiting loop!
    const keySingle = 'AIzaSy-FREE-SINGLE-ATTEMPT';
    const appSingle = loadApp({ storage: { nutrilens_apikey_v1: keySingle } });
    let singleCalls = 0;
    appSingle.setFetch(async (_u, init) => {
      singleCalls++;
      return JSON.parse(init.body).tools
        ? response(429, { error: { message: 'You exceeded your current quota, please check your plan and billing details.' } })
        : response(200, okBody(sampleStandardReply));
    });
    await appSingle.get('gemini').generate({
      key: keySingle, model: 'gemini-2.0-flash', parts: [{ text: 'hi' }], system: 'sys',
      signal: new AbortController().signal, run: { attempts: [] }, task: appSingle.get('NUTRITION_TASK')
    });
    assert.equal(singleCalls, 2, 'single-attempt model must still retry bare 429 without tools');
    assert.equal(appSingle.get('webSearch').available(keySingle), false);

    // 2. Genuine paid-tier RPM 429 (retry #2 without tools ALSO returns 429) throws and does NOT turn off webSearch!
    const keyRpm = 'AIzaSy-PAID-RPM-429';
    const appRpm = loadApp({ storage: { nutrilens_apikey_v1: keyRpm } });
    let rpmCalls = 0;
    appRpm.setFetch(async () => {
      rpmCalls++;
      return response(429, { error: { message: 'You exceeded your current quota, please check your plan and billing details.' } });
    });
    const runRpm = { attempts: [] };
    await assert.rejects(
      appRpm.get('gemini').generate({
        key: keyRpm, model: 'gemini-4-neon', parts: [{ text: 'hi' }], system: 'sys',
        signal: new AbortController().signal, run: runRpm, task: appRpm.get('PRECISE_TASK')
      }),
      err => err.status === 429
    );
    assert.equal(rpmCalls, 2, 'RPM 429 probes once without tools then throws');
    assert.equal(runRpm.searchOff, undefined, 'failed probe retry must NOT record run.searchOff');
    assert.equal(appRpm.get('webSearch').available(keyRpm), true, 'genuine RPM 429 must NOT disable webSearch');

    // 3. Cached tier === 'free' skips google_search upfront (1 round-trip, zero wasted 429)
    const keyFree = 'AIzaSy-CACHED-FREE-TIER';
    const appFree = loadApp({
      storage: {
        nutrilens_apikey_v1: keyFree,
        nutrilens_key_tier_v1: JSON.stringify({ hash: sha12(keyFree), tier: 'free', freeFlash: 'gemini-3.8-flash', checkedAt: Date.now() })
      }
    });
    const freeBodies = [];
    appFree.setFetch(async (_u, init) => {
      freeBodies.push(JSON.parse(init.body));
      return response(200, okBody(samplePreciseReply));
    });
    const runFree = { attempts: [] };
    const resFree = plain(await appFree.get('gemini').generate({
      key: keyFree, model: 'gemini-3.8-flash', parts: [{ text: 'hi' }], system: 'sys',
      signal: new AbortController().signal, run: runFree, task: appFree.get('PRECISE_TASK')
    }));
    assert.equal(freeBodies.length, 1, 'known free-tier key must succeed on first request without doomed search attempt');
    assert.equal(freeBodies[0].tools, undefined, 'known free-tier key must skip google_search upfront');
    assert.equal(resFree.meta.searchOffered, false);
    assert.equal(runFree.searchOffered, false);
  });

  test('thinkingAttemptsFor deduplicates low on Gemini 3.x, ensureKeyTier honors 5-min unknown TTL, and resolveVoiceTarget caps per-model timeout <= 15s', async () => {
    const app = loadApp();
    const attempts = app.get('thinkingAttemptsFor');
    assert.deepEqual(plain(attempts('gemini-3-flash-preview', 'low')), [{ thinkingLevel: 'low' }, null]);
    assert.deepEqual(plain(attempts('gemini-3.1-flash-lite', 'low')), [{ thinkingLevel: 'low' }, null]);
    assert.deepEqual(plain(attempts('gemini-3-flash-preview', 'medium')), [{ thinkingLevel: 'medium' }, { thinkingLevel: 'low' }, null]);
    assert.deepEqual(plain(attempts('gemini-3-flash-preview')), [{ thinkingLevel: 'minimal' }, { thinkingLevel: 'low' }, null]);

    // ensureKeyTier honors 5-minute TTL for cached unknown tier when !force, and re-probes on force or expiry
    const keyU = 'AIzaSy-UNKNOWN-TTL-KEY';
    let probeCalls = 0;
    app.setFetch(async () => {
      probeCalls++;
      return response(503, { error: { message: 'Service Unavailable' } });
    });
    const r1 = plain(await app.get('ensureKeyTier')(keyU));
    assert.equal(r1.tier, 'unknown');
    assert.equal(probeCalls, 1);
    const r2 = plain(await app.get('ensureKeyTier')(keyU));
    assert.equal(r2.tier, 'unknown');
    assert.equal(probeCalls, 1, 'fresh cached unknown tier (< 5 min) must NOT re-probe');
    await app.get('ensureKeyTier')(keyU, { force: true });
    assert.equal(probeCalls, 2, 'force: true must bypass unknown-tier TTL');
    app.get('keyTierCache').set(keyU, { tier: 'unknown', checkedAt: Date.now() - 6 * 60_000 });
    await app.get('ensureKeyTier')(keyU);
    assert.equal(probeCalls, 3, 'expired unknown tier (> 5 min) must re-probe');

    // resolveVoiceTarget sets per-model timeout <= 15s so backup models can run before outer 35s VOICE_TIMEOUT
    const vtFree = plain(app.get('resolveVoiceTarget')({ routeKind: 'free', freeModel: 'gemini-3.8-flash' }));
    const vtPaid = plain(app.get('resolveVoiceTarget')({ routeKind: 'paidNoLabel', freeModel: 'gemini-3.8-flash' }));
    const vtPin = plain(app.get('resolveVoiceTarget')({ routeKind: 'pinned', model: 'gemini-3.8-flash', freeModel: 'gemini-3.8-flash' }));
    assert.ok(vtFree.timeoutMs <= 15_000 && vtPaid.timeoutMs <= 15_000 && vtPin.timeoutMs <= 15_000);
  });
});

describe('11. Free-tier timeout resilience, model circuit breaker & background-drop isolation', () => {
  const cbMealReply = JSON.stringify({
    name: '雞胸便當', reasoning: '雞胸配白飯', packageKcal: 0,
    items: [{ name: '雞胸肉', weight: 150, weightLow: 130, weightHigh: 170, proteinPer100g: 25, carbsPer100g: 0, fatPer100g: 2,
      foodKey: '', method: 'plain', foodType: 'meat', fromLabel: false, published: false }]
  });
  const cbWeightReply = JSON.stringify({
    estimates: [{ index: 0, weight: 120, method: 'plain', geo: '1 piece' }]
  });

  test('orderQueueWithCooldown & cooldownMsForError prioritize healthy models, keep cooled tail sorted, and honor error durations', () => {
    const app = loadApp();
    const order = app.get('orderQueueWithCooldown');
    const cdMs = app.get('cooldownMsForError');
    const now = 1_000_000;

    assert.equal(cdMs({ status: 503 }), 10 * 60_000);
    assert.equal(cdMs({ status: 'timeout' }), 10 * 60_000);
    assert.equal(cdMs({ status: 429, message: 'Rate limit exceeded' }), 15 * 60_000);
    assert.equal(cdMs({ status: 429, message: 'Quota exceeded: GenerateRequestsPerDayPerProjectPerModel' }), 60 * 60_000);
    assert.equal(cdMs({ status: 400 }), 0);
    assert.equal(cdMs({ status: 'timeout', bgInterrupted: true }), 0);

    const q = ['gemini-4-hydrogen', 'gemini-3.8-flash', 'gemini-3.6-flash', 'gemini-3.5-flash-lite'];
    const r1 = plain(order(q, { 'gemini-4-hydrogen': now + 600_000, 'gemini-3.8-flash': now + 120_000 }, now));
    assert.deepEqual(r1.ordered, ['gemini-3.6-flash', 'gemini-3.5-flash-lite', 'gemini-3.8-flash', 'gemini-4-hydrogen']);
    assert.deepEqual(r1.skipped, ['gemini-3.8-flash', 'gemini-4-hydrogen']);

    // When ALL models are cooled, never returns empty: tries earliest-expiring first
    const rAll = plain(order(['m1', 'm2'], { m1: now + 300_000, m2: now + 60_000 }, now));
    assert.deepEqual(rAll.ordered, ['m2', 'm1']);
  });

  test('Circuit breaker skips cooled models across meals & Stage 2, clears on recovery, ignores pinned mode, and isolates by keyHash', async () => {
    const keyA = 'FREE-CB-KEY-A';
    const app = loadApp({
      storage: {
        nutrilens_apikey_v1: keyA,
        nutrilens_apimodel_v1: 'auto',
        nutrilens_key_tier_v1: JSON.stringify({ hash: sha12(keyA), tier: 'free', freeFlash: 'gemini-3.8-flash', checkedAt: Date.now() })
      }
    });
    const job = { id: 'j-cb', images: [PHOTO], imageInfo: [], note: '', lang: 'zh', refs: [], hasNutritionLabel: false };

    // Meal 1: 4-hydrogen returns 503 -> falls back to 3.8-flash (Stage 1) + 3.6-flash (Stage 2)
    const calls1 = [];
    app.setFetch(async url => {
      const m = decodeURIComponent(url.match(/models\/([^:]+)/)[1]);
      calls1.push(m);
      if (m === 'gemini-4-hydrogen') return response(503, { error: { message: 'High demand' } });
      if (m === 'gemini-3.8-flash') return response(200, okBody(cbMealReply));
      if (m === 'gemini-3.6-flash') return response(200, okBody(cbWeightReply));
      throw new Error(`Unexpected: ${m}`);
    });
    const rec1 = { runs: [] };
    await app.get('analyzeJob')(job, { apiKey: keyA, signal: new AbortController().signal, rec: rec1, mode: 'precise' });
    assert.deepEqual(calls1, ['gemini-4-hydrogen', 'gemini-3.8-flash', 'gemini-3.6-flash']);
    assert.ok(rec1.runs[0].cooledMs === 10 * 60_000);

    // Meal 2 immediately skips cooled gemini-4-hydrogen and succeeds directly on 3.8 + 3.6
    const calls2 = [];
    app.setFetch(async url => {
      const m = decodeURIComponent(url.match(/models\/([^:]+)/)[1]);
      calls2.push(m);
      if (m === 'gemini-3.8-flash') return response(200, okBody(cbMealReply));
      if (m === 'gemini-3.6-flash') return response(200, okBody(cbWeightReply));
      throw new Error(`Should have skipped cooled model: ${m}`);
    });
    const rec2 = { runs: [] };
    await app.get('analyzeJob')(job, { apiKey: keyA, signal: new AbortController().signal, rec: rec2, mode: 'precise' });
    assert.deepEqual(calls2, ['gemini-3.8-flash', 'gemini-3.6-flash']);
    assert.deepEqual(plain(rec2.skippedCooled), ['gemini-4-hydrogen']);

    // Pinned model ignores cooldown completely
    const pinnedCalls = [];
    app.setFetch(async url => {
      const m = decodeURIComponent(url.match(/models\/([^:]+)/)[1]);
      pinnedCalls.push(m);
      return response(200, okBody(cbMealReply));
    });
    await app.get('analyzeJob')(job, { apiKey: keyA, model: 'gemini-4-hydrogen', signal: new AbortController().signal, mode: 'standard' });
    assert.deepEqual(pinnedCalls, ['gemini-4-hydrogen']);

    // Different API key is isolated from keyA's cooldown map
    assert.deepEqual(plain(app.get('modelCooldown').get('OTHER-PAID-KEY-B')), {});

    // Half-open recovery: clearing after 200 OK removes cooled model
    app.get('modelCooldown').clearModel(keyA, 'gemini-4-hydrogen');
    assert.deepEqual(plain(app.get('modelCooldown').get(keyA)), {});
  });

  test('unknown-tier Auto route skips google_search, and hidden-tab network drop marks bgInterrupted without tripping cooldown', async () => {
    const keyU = 'UNKNOWN-TIER-KEY';
    const doc = {
      visibilityState: 'visible', hidden: false,
      addEventListener() {}, removeEventListener() {},
      documentElement: { classList: { contains: () => false, add() {}, remove() {}, toggle() {} }, lang: 'zh-TW' },
      querySelector: () => null, querySelectorAll: () => [], getElementById: () => null, createElement: () => ({})
    };
    const app = loadApp({
      storage: {
        nutrilens_apikey_v1: keyU,
        nutrilens_apimodel_v1: 'auto',
        nutrilens_key_tier_v1: JSON.stringify({ hash: sha12(keyU), tier: 'unknown', freeFlash: 'gemini-3.8-flash', checkedAt: Date.now() })
      },
      globals: { document: doc, navigator: { onLine: true, userAgent: 'test' } }
    });
    let sentTools = 'unset';
    app.setFetch(async (_url, init) => {
      sentTools = JSON.parse(init.body).tools ?? null;
      return response(200, okBody(cbMealReply));
    });
    const job = { id: 'j-unk', images: [PHOTO], imageInfo: [], note: '', lang: 'zh', refs: [], hasNutritionLabel: false };
    await app.get('analyzeJob')(job, { apiKey: keyU, signal: new AbortController().signal, mode: 'standard' });
    assert.equal(sentTools, null, 'Auto route with cached unknown tier must skip google_search upfront');

    // Background drop (hidden tab + Failed to fetch): marks err.bgInterrupted, does NOT trip cooldown, stops loop immediately
    doc.visibilityState = 'hidden'; doc.hidden = true;
    let hiddenAttempts = 0;
    app.setFetch(async () => {
      hiddenAttempts++;
      throw new TypeError('Failed to fetch');
    });
    await assert.rejects(
      () => app.get('analyzeJob')(job, { apiKey: keyU, signal: new AbortController().signal, mode: 'standard' }),
      err => Boolean(err.bgInterrupted)
    );
    assert.equal(hiddenAttempts, 2, 'single model request retries header->?key= once, then stops loop immediately while hidden');
    assert.deepEqual(plain(app.get('modelCooldown').get(keyU)), {}, 'background socket drop must NOT trip modelCooldown');
  });
});

describe('15. Unit 3: live status subtitle (onStatus, jobStatusText, persistJobs)', () => {
  const mealReply = JSON.stringify({
    reasoning: '估算', name: '嫩煎雞胸便當', packageKcal: 0,
    items: [{
      name: '雞胸肉', fromLabel: false, inPackage: false, published: false, foodKey: '',
      method: 'panfry', foodType: 'protein', fatSource: 'ingredient', portionText: '一份',
      count: 0, weightLow: 110, weight: 120, weightHigh: 130,
      proteinPer100g: 30, carbsPer100g: 0, fatPer100g: 3,
      oilSheen: 'none', separatedOil: false, soupOil: 'none', bowlDiameterCm: 0,
      storePackaging: true, diningSetting: 'store'
    }]
  });
  const weightReply = JSON.stringify({
    estimates: [{ index: 1, geo: '12x7x2cm', weight: 125, method: 'plain', oilSheen: 'none', separatedOil: false, soupOil: 'none' }]
  });

  test('emits fallback and stage2 events on primary 503 and on cooldown skip; formats zh/en and strips liveStatus on persist', async () => {
    const key = 'LIVE-STATUS-KEY';
    const app = loadApp({
      storage: {
        nutrilens_apikey_v1: key,
        nutrilens_apimodel_v1: 'auto',
        nutrilens_key_tier_v1: JSON.stringify({ hash: sha12(key), tier: 'free', freeFlash: 'gemini-3.8-flash', checkedAt: Date.now() })
      }
    });
    const events1 = [];
    app.setFetch(async url => {
      const m = decodeURIComponent(url.match(/models\/([^:]+)/)[1]);
      if (m === 'gemini-4-hydrogen') return response(503, { error: { message: 'Overloaded' } });
      if (m === 'gemini-3.8-flash') return response(200, okBody(mealReply));
      if (m === 'gemini-3.6-flash') return response(200, okBody(weightReply));
      throw new Error(`Unexpected model: ${m}`);
    });
    const job = { id: 'j-live1', images: [PHOTO], imageInfo: [], note: '', lang: 'zh', refs: [], hasNutritionLabel: false };
    await app.get('analyzeJob')(job, {
      apiKey: key, signal: new AbortController().signal, rec: { runs: [] }, mode: 'precise',
      onStatus: st => events1.push(st)
    });
    assert.deepEqual(plain(events1), [
      { phase: 'fallback', model: 'gemini-3.8-flash' },
      { phase: 'stage2', model: 'gemini-3.6-flash' }
    ]);

    // Second call skips cooled gemini-4-hydrogen and immediately emits fallback for 3.8-flash + stage2 for 3.6-flash
    const events2 = [];
    app.setFetch(async url => {
      const m = decodeURIComponent(url.match(/models\/([^:]+)/)[1]);
      if (m === 'gemini-3.8-flash') return response(200, okBody(mealReply));
      if (m === 'gemini-3.6-flash') return response(200, okBody(weightReply));
      throw new Error(`Should have skipped cooled model: ${m}`);
    });
    await app.get('analyzeJob')(job, {
      apiKey: key, signal: new AbortController().signal, rec: { runs: [] }, mode: 'precise',
      onStatus: st => events2.push(st)
    });
    assert.deepEqual(plain(events2), [
      { phase: 'fallback', model: 'gemini-3.8-flash' },
      { phase: 'stage2', model: 'gemini-3.6-flash' }
    ]);

    // jobStatusText renders zh/en liveStatus or default background copy
    const jobStatusText = app.get('jobStatusText');
    assert.match(jobStatusText({ liveStatus: { phase: 'fallback', model: 'gemini-3.8-flash' } }), /3\.8-flash/);
    assert.match(jobStatusText({ liveStatus: { phase: 'stage2', model: 'gemini-3.6-flash' } }), /3\.6-flash/);
    assert.equal(jobStatusText({ liveStatus: null }), app.get('t')('jobKeepOpen'));

    // JOB_VIEWS.running includes accessible data-job-status subtitle
    const html = app.get('JOB_VIEWS').running({ id: 'j-live1', startedAt: Date.now(), liveStatus: { phase: 'stage2', model: 'gemini-3.6-flash' } }).body;
    assert.match(html, /data-job-status="j-live1"/);
    assert.match(html, /role="status"/);
    assert.match(html, /aria-live="polite"/);
    assert.match(html, /3\.6-flash/);

    // persistJobs strips transient liveStatus from localStorage
    app.run('state.jobs = [{ id: "j-live1", status: "running", date: "2026-12-08", time: "12:00", note: "", liveStatus: { phase: "fallback", model: "gemini-3.8-flash" }, images: [], imageInfo: [] }]; persistJobs();');
    const persisted = JSON.parse(app.localStorage.getItem(app.get('STORAGE_KEYS').jobs));
    assert.equal(persisted.length, 1);
    assert.equal('liveStatus' in persisted[0], false, 'liveStatus must not be persisted');
  });

  test('Claude mode ignores liveStatus in jobStatusText', () => {
    const app = loadApp({ globals: { NUTRILENS_PROVIDER: 'claude' } });
    const txt = app.get('jobStatusText')({ liveStatus: { phase: 'fallback', model: 'gemini-3.8-flash' } });
    assert.equal(txt, app.get('t')('claudeKeepOpen', { range: app.get('t')('claudeTimeDefault') }));
  });
});

describe('v17 Unit 2: per-photo labelFlags, mixed-meal routing, share math, BatchJob checkpoint & idempotent billing', () => {
  test('buildImageParts scopes ULTRA_HIGH strictly to labelFlags[k]===true and mixed cooked+label keeps NoLabel route', async () => {
    const app = loadApp();
    const buildImageParts = app.get('buildImageParts');
    const parts = plain(buildImageParts([PHOTO, PHOTO, PHOTO], [0, 1, 2], {
      model: 'gemini-4-hydrogen', hasNutritionLabel: true, labelFlags: [false, false, true]
    }));
    const imgParts = parts.filter(p => p.inline_data);
    assert.equal(imgParts.length, 3);
    assert.equal('mediaResolution' in imgParts[0], false, 'cooked photo 1 must not get ULTRA_HIGH');
    assert.equal('mediaResolution' in imgParts[1], false, 'cooked photo 2 must not get ULTRA_HIGH');
    assert.equal(imgParts[2].mediaResolution?.level, 'MEDIA_RESOLUTION_ULTRA_HIGH', 'label photo 3 must get ULTRA_HIGH');

    const key = 'AIza-v17-mixed-route';
    app.get('keyTierCache').set(key, { tier: 'free', freeFlash: 'gemini-3.8-flash', checkedAt: Date.now() });
    app.get('store').setStr(app.get('STORAGE_KEYS').model, 'auto');
    const mixedRoute = plain(await app.get('resolveJobRoute')(key, {
      hasNutritionLabel: true, labelFlags: [false, false, true], images: [PHOTO, PHOTO, PHOTO]
    }));
    assert.equal(mixedRoute.routeKind, 'freeNoLabel', 'mixed cooked+label group must stay on freeNoLabel (gemini-4-hydrogen medium)');
    assert.equal(mixedRoute.model, 'gemini-4-hydrogen');

    const pureLabelRoute = plain(await app.get('resolveJobRoute')(key, {
      hasNutritionLabel: true, labelFlags: [true], images: [PHOTO]
    }));
    assert.equal(pureLabelRoute.routeKind, 'freeWithLabel', 'pure label group routes to fast freeWithLabel');
    assert.equal(pureLabelRoute.model, 'gemini-3.8-flash');
  });

  test('applyGroupShare scales items/ranges/fatLedger deterministically and mergeBatchGroupResults merges courses cleanly', () => {
    const app = loadApp();
    const applyGroupShare = app.get('applyGroupShare');
    const mergeBatchGroupResults = app.get('mergeBatchGroupResults');

    const g1 = {
      name: '炙燒鮭魚', reasoning: '前菜份量明確', angleCount: 2, precise: true, modelUsed: 'gemini-4-hydrogen', totalMs: 4200,
      items: [{ name: '鮭魚', weight: 120, cal: 260, p: 24, c: 2, f: 17, range: { lowCal: 230, highCal: 290 },
        src: { kind: 'food', oilG: 2, ledger: { A: 15, B: 2, C: 0, D: 0 }, fatRange: [14, 20] } }]
    };
    const g2 = {
      name: '雪花牛火鍋', reasoning: '兩人分食半鍋', angleCount: 3, precise: true, modelUsed: 'gemini-4-hydrogen', totalMs: 5100,
      items: [{ name: '雪花牛', weight: 200, cal: 640, p: 36, c: 0, f: 56, range: { lowCal: 560, highCal: 720 },
        src: { kind: 'food', oilG: 4, ledger: { A: 52, B: 4, C: 0, D: 0 }, fatRange: [48, 64] } }]
    };
    const g3 = {
      name: '無糖麥茶', reasoning: '標示 0 大卡', angleCount: 1, precise: true, modelUsed: 'gemini-3.8-flash', totalMs: 1200,
      items: [{ name: '無糖麥茶', weight: 600, cal: 0, p: 0, c: 0, f: 0 }]
    };

    const half = plain(applyGroupShare(g2, 50));
    assert.equal(half.items[0].weight, 100);
    assert.equal(half.items[0].cal, 320);
    assert.equal(half.items[0].range.lowCal, 280);
    assert.equal(half.items[0].range.highCal, 360);
    assert.equal(half.items[0].src.ledger.A, 26);
    assert.deepEqual(half.items[0].src.fatRange, [24, 32]);

    const merged = plain(mergeBatchGroupResults([
      { groupIdx: 0, label: '第 1 道・18:30', sharePct: 100, result: g1, photoCount: 2 },
      { groupIdx: 1, label: '第 2 道・18:55', sharePct: 50, result: g2, photoCount: 3 },
      { groupIdx: 2, label: '第 3 道・19:00', sharePct: 100, result: g3, photoCount: 1 }
    ], { lang: 'zh' }));
    assert.equal(merged.name, '炙燒鮭魚、雪花牛火鍋 等 3 道');
    assert.equal(merged.angleCount, 6);
    assert.equal(merged.cal, 580, '260 + 320 + 0 = 580 via roundedTotals');
    assert.equal(merged.items.length, 3);
    assert.equal(merged.items[0].groupLabel, '第 1 道・18:30');
    assert.equal(merged.items[1].sharePct, 50);
    assert.match(merged.reasoning, /【第 1 道・18:30】/);
    assert.match(merged.reasoning, /【第 2 道・18:55】/);
  });

  test('BatchJob checkpoints completed courses, skips them on retry, and keeps perfLog/apiUsage billing idempotent', async () => {
    const app = loadApp();
    app.run('renderJobs = () => {}; renderAll = () => {}; openJobResult = () => {};');
    const key = 'AIza-v17-batch-checkpoint';
    app.get('store').setStr(app.get('STORAGE_KEYS').apiKey, key);
    app.get('store').setStr(app.get('STORAGE_KEYS').model, 'gemini-3.8-flash');
    app.get('store').setStr(app.get('STORAGE_KEYS').analysisMode, 'standard');
    app.get('apiUsage').clear();
    app.get('perfLog').clear();

    const usage = { promptTokenCount: 1000, candidatesTokenCount: 200, cachedContentTokenCount: 0, thoughtsTokenCount: 0 };
    const mkOk = (name, calItem) => response(200, {
      candidates: [{ content: { parts: [{ text: JSON.stringify({
        name, reasoning: `${name} ok`,
        items: [{ name: calItem, weight: 100, proteinPer100g: 20, carbsPer100g: 10, fatPer100g: 10 }]
      }) }] } }],
      usageMetadata: usage
    });

    let callNum = 0;
    const seenNotes = [];
    app.setFetch(async (_url, init) => {
      callNum++;
      const body = JSON.parse(init.body);
      seenNotes.push(body.contents?.[0]?.parts?.[0]?.text || '');
      if (callNum === 1) return mkOk('前菜鮭魚', '鮭魚');
      if (callNum === 2) return response(400, { error: { message: 'simulated transient stop' } });
      return mkOk('主菜牛排', '牛排');
    });

    const job = {
      id: 'batch-1', at: Date.now(), date: '2026-12-16', time: '18:30', note: '', lang: 'zh',
      images: [PHOTO, PHOTO], slots: [0, 1], imageInfo: [], angleCount: 2, refs: [], status: 'running',
      groups: [
        { id: 'g1', label: '第 1 道・18:30', time: '18:30', note: 'COURSE_ONE', sharePct: 100, photoOffset: 0, photoCount: 1, labelFlags: [false] },
        { id: 'g2', label: '第 2 道・18:55', time: '18:55', note: 'COURSE_TWO', sharePct: 50, photoOffset: 1, photoCount: 1, labelFlags: [false] }
      ]
    };
    app.run('state.jobs = []');
    app.get('state').jobs.push(job);

    // Attempt 1: course 1 succeeds & checkpoints, course 2 fails (non-retryable 400 stops immediately)
    await app.get('runJob')(job);
    assert.equal(job.status, 'error');
    assert.equal(job.groups[0].status, 'done', 'course 1 must be checkpointed as done');
    assert.equal(job.groups[1].status, 'error');
    assert.equal(callNum, 2);

    const ledgerMid = plain(app.get('apiUsage').get());
    const dayMid = Object.values(ledgerMid.byDate)[0];
    assert.equal(dayMid.ops, 1, 'attempt 1 counts 1 operation');
    assert.equal(dayMid.calls, 2, 'attempt 1 recorded 2 API calls');

    // Attempt 2: retry skips course 1 and executes ONLY course 2
    await app.get('runJob')(job);
    assert.equal(job.status, 'done');
    assert.equal(callNum, 3, 'retry must skip completed course 1 and only call API once for course 2');
    assert.match(seenNotes[2], /COURSE_TWO/);
    assert.equal(job.result.items.length, 2);
    assert.equal(job.result.items[0].name, '鮭魚');
    assert.equal(job.result.items[1].name, '牛排');
    assert.equal(job.result.items[1].sharePct, 50);

    // perfLog has 1 unified entry for batch-1, and apiUsage has 1 op & 3 total calls (NO double-counting!)
    const logs = plain(app.get('perfLog').all());
    assert.equal(logs.length, 1, 'BatchJob retry must upsert into 1 perfLog record');
    assert.equal(logs[0].runs.length, 3);
    const ledgerEnd = plain(app.get('apiUsage').get());
    const dayEnd = Object.values(ledgerEnd.byDate)[0];
    assert.equal(dayEnd.ops, 1, 'BatchJob retry must NOT double-count ops');
    assert.equal(dayEnd.calls, 3, 'BatchJob retry must fold only the 1 new run (2 + 1 = 3)');
  });

  test('normalizeRefineOpts drops images for >4-photo feasts to prevent refine timeouts', () => {
    const app = loadApp();
    const norm = plain(app.get('normalizeRefineOpts')({
      apiKey: 'AIza-test', instruction: '把白飯改成半碗',
      images: [PHOTO, PHOTO, PHOTO, PHOTO, PHOTO]
    }));
    assert.deepEqual(norm.images, [], '>4 photos must default to text-only refine');
    const normSmall = plain(app.get('normalizeRefineOpts')({
      apiKey: 'AIza-test', instruction: '把白飯改成半碗',
      images: [PHOTO, PHOTO, PHOTO]
    }));
    assert.equal(normSmall.images.length, 3, '<=4 photos retain images for refine');
  });
});

