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
    assert.equal(CONFIG.gemini.autoRoutes.paidWithLabel.model, 'gemini-4-hydrogen');
    assert.equal(CONFIG.gemini.autoRoutes.paidWithLabel.thinkingLevel, 'high');
    assert.equal(CONFIG.gemini.autoRoutes.paidWithLabel.timeoutMs, 120_000);
    assert.equal(CONFIG.gemini.autoRoutes.paidNoLabel.model, 'gemini-4-neon');
    assert.equal(CONFIG.gemini.autoRoutes.paidNoLabel.thinkingLevel, 'medium');
    assert.equal(CONFIG.gemini.autoRoutes.paidNoLabel.timeoutMs, 120_000);
    assert.equal(CONFIG.gemini.autoRoutes.freeFlashPattern.source, '^gemini-(\\d+(?:\\.\\d+)?)-flash$');
    assert.ok(CONFIG.gemini.modelOptions.includes('gemini-4-neon'));
    assert.ok(CONFIG.gemini.modelOptions.includes('gemini-4-hydrogen'));
  });

  test('Scenario 1: auto + paid + hasLabel=true -> gemini-4-hydrogen + thinkingLevel high + timeout 120_000', async () => {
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
    assert.equal(route.thinkingLevel, 'high');
    assert.equal(route.timeoutMs, 120_000);
    assert.equal(route.auto, true);
    assert.equal(app.get('jobTimeoutMs')('precise', 'high'), 210_000);
    assert.equal(app.get('jobTimeoutMs')('standard', 'high'), 210_000);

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
    assert.equal(res.meta.thinkingLevel, 'high');
    assert.equal(calls.length, 1); // all items fromLabel:true skips stage 2
    assert.equal(calls[0].model, 'gemini-4-hydrogen');
    assert.deepEqual(calls[0].body.generationConfig.thinkingConfig, { thinkingLevel: 'high' });
    assert.match(calls[0].body.contents[0].parts[0].text, /<nutrition_label_hint>/);
  });

  test('Scenario 2: auto + paid + hasLabel=false -> gemini-4-neon + thinkingLevel medium + timeout 120_000', async () => {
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
    assert.equal(route.model, 'gemini-4-neon');
    assert.equal(route.thinkingLevel, 'medium');
    assert.equal(route.timeoutMs, 120_000);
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
    assert.equal(res.modelUsed, 'gemini-4-neon');
    assert.equal(res.meta.thinkingLevel, 'medium');
    assert.equal(calls[0].model, 'gemini-4-neon');
    assert.deepEqual(calls[0].body.generationConfig.thinkingConfig, { thinkingLevel: 'medium' });
    assert.doesNotMatch(calls[0].body.contents[0].parts[0].text, /<nutrition_label_hint>/);
  });

  test('Scenario 3: auto + free (with or without label) + pickLatestFreeFlash dynamic selection', () => {
    const app = loadApp();
    const pick = app.get('pickLatestFreeFlash');
    const resolve = app.get('resolveAnalysisRoute');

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

    const rWithLabel = plain(resolve({ setting: 'auto', tier: 'free', freeFlash: 'gemini-4.0-flash', hasNutritionLabel: true }));
    const rNoLabel = plain(resolve({ setting: 'auto', tier: 'free', freeFlash: 'gemini-4.0-flash', hasNutritionLabel: false }));
    const rUnknown = plain(resolve({ setting: 'auto', tier: 'unknown', freeFlash: 'gemini-3.8-flash', hasNutritionLabel: true }));
    assert.equal(rWithLabel.model, 'gemini-4.0-flash');
    assert.equal(rWithLabel.thinkingLevel, null);
    assert.equal(rNoLabel.model, 'gemini-4.0-flash');
    assert.equal(rNoLabel.thinkingLevel, null);
    assert.equal(rUnknown.model, 'gemini-3.8-flash');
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

  test('gemini.generate() forwards searches, searchOffered, and thinkingLevel into result.meta and run.searchOffered', async () => {
    const app = loadApp();
    const gemini = app.get('gemini');
    const PRECISE_TASK = app.get('PRECISE_TASK');
    const NUTRITION_TASK = app.get('NUTRITION_TASK');

    // 1. Search offered + webSearchQueries returned
    app.setFetch(async () => response(200, {
      candidates: [{
        content: { parts: [{ text: samplePreciseReply }] },
        finishReason: 'STOP',
        groundingMetadata: { webSearchQueries: ['烤雞腿 熱量', '白飯 每100克 熱量'] }
      }],
      usageMetadata: { thoughtsTokenCount: 120, promptTokenCount: 900, candidatesTokenCount: 180 }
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

    // 3. Task without search (NUTRITION_TASK) -> searchOffered: false
    app.setFetch(async () => response(200, okBody(sampleStandardReply)));
    const runNoSearch = { attempts: [] };
    const res3 = plain(await gemini.generate({
      key: 'KEY-SEARCH', model: 'gemini-2.5-flash', parts: [{ text: 'hi' }], system: 'sys',
      signal: new AbortController().signal, run: runNoSearch, task: NUTRITION_TASK
    }));
    assert.equal(runNoSearch.searchOffered, false);
    assert.equal(res3.meta.searchOffered, false);
    assert.deepEqual(res3.meta.searches, []);
    assert.equal(res3.meta.thinkingLevel, null);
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
      removeAttribute() {}, setAttribute() {}, ...extra });
    const els = {
      '#mealNoteInput': mkEl(),
      '#hasNutritionLabel': mkEl({ checked: false }),
      '#labelHintRow': mkEl(),
      '#refRow': mkEl(),
      '#selectedDate': mkEl({ value: '2026-12-06' }),
      '#mealTimeInput': mkEl({ value: '12:00' }),
      '#jobsPanel': mkEl(),
      '#preview0': mkEl(), '#placeholder0': mkEl(), '#clearBtn0': mkEl(),
      '#preview1': mkEl(), '#placeholder1': mkEl(), '#clearBtn1': mkEl(),
      '#preview2': mkEl(), '#placeholder2': mkEl(), '#clearBtn2': mkEl(),
      '[data-slot="0"]': mkEl(), '[data-slot="1"]': mkEl(), '[data-slot="2"]': mkEl()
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
    app.run('globalThis.__submittedJobs = []; photos.saveForJob = () => {}; toast = () => {}; runJob = job => { globalThis.__submittedJobs.push(job); };');

    // Step A: Upload 2000x1500 photo to slot 0 BEFORE checking the nutrition label checkbox -> initially 1024px.
    const file0 = { type: 'image/jpeg', size: 500_000 };
    await app.get('handleImage')(file0, 0);
    assert.equal(app.get('state').imageInfo[0].w, 1024);
    assert.equal(app.get('state').imageFiles[0], file0);
    assert.equal(els['#labelHintRow'].classList.contains('hidden'), false);

    // Step B: User ticks #hasNutritionLabel AFTER uploading, then clicks submit.
    els['#hasNutritionLabel'].checked = true;
    await app.get('submitAnalysis')();

    const jobs = plain(app.get('globalThis.__submittedJobs'));
    assert.equal(jobs.length, 1);
    assert.equal(jobs[0].hasNutritionLabel, true);
    assert.equal(jobs[0].imageInfo[0].w, 1280);
    assert.equal(jobs[0].images[0], 'data:image/jpeg;base64,W1280H960');
    assert.equal(els['#hasNutritionLabel'].checked, false, 'checkbox must reset after submit');
    assert.equal(app.get('state').imageFiles[0], null, 'in-memory File ref must clear after submit');

    // Step C: Graceful fallback when state.images[0] is populated without an in-memory File.
    app.run(`state.images[0] = ${JSON.stringify(PHOTO)}; state.imageInfo[0] = { w: 1024, h: 768 }; state.imageFiles[0] = null;`);
    els['#hasNutritionLabel'].checked = true;
    await app.get('submitAnalysis')();
    const jobs2 = plain(app.get('globalThis.__submittedJobs'));
    assert.equal(jobs2.length, 2);
    assert.equal(jobs2[1].hasNutritionLabel, true);
    assert.equal(jobs2[1].images[0], PHOTO);
    assert.equal(els['#hasNutritionLabel'].checked, false);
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

describe('7. Runtime automatic downgrade on paid-only quota error', () => {
  test('Scenario 7: auto-mode gemini-4-neon receiving 429 limit:0 downgrades cache to free and retries seamlessly with latest free Flash in the same job', async () => {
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
      if (m === 'gemini-4.0-flash') {
        return response(200, okBody(samplePreciseReply));
      }
      return response(200, okBody(sampleWeightReply));
    });

    const job = { id: 'j-dg1', images: [PHOTO], imageInfo: [], note: '', lang: 'zh', refs: [], hasNutritionLabel: false };
    const res = await app.get('analyzeJob')(job, {
      apiKey: key, signal: new AbortController().signal, rec: { runs: [] }, mode: 'precise'
    });
    assert.equal(res.modelUsed, 'gemini-4.0-flash');
    assert.deepEqual(calledModels.map(c => c.model), ['gemini-4-neon', 'gemini-4.0-flash']);
    // Downgraded free Flash uses default low/null thinking, not 'medium'
    assert.notEqual(calledModels[1].thinking?.thinkingLevel, 'medium');
    // webSearch must NOT be falsely turned off by a paid-only model 429
    assert.equal(app.get('webSearch').available(), true);
    // Cache is immediately downgraded to 'free'
    const cached = JSON.parse(app.localStorage.getItem('nutrilens_key_tier_v1'));
    assert.equal(cached.hash, sha12(key));
    assert.equal(cached.tier, 'free');
    assert.equal(cached.freeFlash, 'gemini-4.0-flash');
  });

  test('Scenario 7b: auto-mode gemini-4-hydrogen receiving 429 free_tier skips gemini-4-neon and completes on latest free Flash', async () => {
    const key = 'KEY-DOWNGRADE-H4';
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
      if (m === 'gemini-4-hydrogen') return response(429, { error: { message: 'free_tier not allowed for this model' } });
      return response(200, okBody(samplePreciseReply));
    });
    const job = { id: 'j-dg2', images: [PHOTO], imageInfo: [], note: '', lang: 'zh', refs: [], hasNutritionLabel: true };
    const res = await app.get('analyzeJob')(job, {
      apiKey: key, signal: new AbortController().signal, rec: { runs: [] }, mode: 'precise'
    });
    assert.equal(res.modelUsed, 'gemini-3.8-flash');
    assert.deepEqual(calledModels, ['gemini-4-hydrogen', 'gemini-3.8-flash']);
    assert.equal(JSON.parse(app.localStorage.getItem('nutrilens_key_tier_v1')).tier, 'free');
  });

  test('Scenario 7c: auto-mode gemini-4-neon receiving 403 billing error also downgrades to free Flash seamlessly', async () => {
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
      apiKey: key, signal: new AbortController().signal, rec: { runs: [] }, mode: 'standard'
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
      removeAttribute() {}, setAttribute() {}, ...extra });
    const els = {
      '#mealNoteInput': mkEl(), '#hasNutritionLabel': mkEl({ checked: false }), '#labelHintRow': mkEl(), '#refRow': mkEl(),
      '#selectedDate': mkEl({ value: '2026-12-06' }), '#mealTimeInput': mkEl({ value: '12:00' }), '#jobsPanel': mkEl(),
      '#preview0': mkEl(), '#placeholder0': mkEl(), '#clearBtn0': mkEl(),
      '#preview1': mkEl(), '#placeholder1': mkEl(), '#clearBtn1': mkEl(),
      '#preview2': mkEl(), '#placeholder2': mkEl(), '#clearBtn2': mkEl(),
      '[data-slot="0"]': mkEl(), '[data-slot="1"]': mkEl(), '[data-slot="2"]': mkEl()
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

    // submitAnalysis with hasNutritionLabel in Claude mode still upgrades slot 0 to 1280px
    app.run('globalThis.__clJobs = []; photos.saveForJob = () => {}; toast = () => {}; runJob = job => { globalThis.__clJobs.push(job); };');
    await app.get('handleImage')({ type: 'image/jpeg', size: 400_000 }, 0);
    els['#hasNutritionLabel'].checked = true;
    await app.get('submitAnalysis')();
    const clJobs = plain(app.get('globalThis.__clJobs'));
    assert.equal(clJobs[0].hasNutritionLabel, true);
    assert.equal(clJobs[0].imageInfo[0].w, 1280);
    assert.equal(els['#hasNutritionLabel'].checked, false);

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

  test('Paid gemini-4-neon Stage 2 calls gemini-4-hydrogen once with thinkingLevel low and applies 2:1 weighting', async () => {
    const key = 'PAID-STAGE2-NEON';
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
      if (m === 'gemini-4-neon') return response(200, okBody(sampleNonLabelMealReply));
      if (m === 'gemini-4-hydrogen') return response(200, okBody(hydrogenWeightReply));
      throw new Error(`Unexpected model called: ${m}`);
    });

    const rec = { runs: [] };
    const job = { id: 'j-p4', images: [PHOTO], imageInfo: [], note: '', lang: 'zh', refs: [], hasNutritionLabel: false };
    const res = plain(await app.get('analyzeJob')(job, {
      apiKey: key, signal: new AbortController().signal, rec, mode: 'precise'
    }));

    assert.equal(res.modelUsed, 'gemini-4-neon');
    assert.deepEqual(calls.map(c => c.model), ['gemini-4-neon', 'gemini-4-hydrogen']);
    assert.deepEqual(calls[0].thinking, { thinkingLevel: 'medium' });
    assert.deepEqual(calls[1].thinking, { thinkingLevel: 'low' });
    assert.equal(res.items[0].weight, 140);
    assert.deepEqual(res.items[0].src.estimates, [135, 150]);
    assert.equal(res.items[0].src.method, 'stirfry');
    assert.equal(rec.precise.weightStrategy, 'paid-hydrogen');
    assert.equal(rec.precise.mainWeight, 2);
    assert.equal(rec.precise.weightSets, 1);
  });

  test('Paid gemini-4-neon hitting 429 limit:0 auto-downgrades Stage 1 to gemini-3.8-flash and Stage 2 to free Flash-Lite (1:1)', async () => {
    const key = 'DOWNGRADE-STAGE2';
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
      if (m === 'gemini-4-neon') return response(429, { error: { message: 'Quota exceeded, free_tier limit: 0' } });
      if (m === 'gemini-3.8-flash') return response(200, okBody(sampleNonLabelMealReply));
      if (m === 'gemini-3.5-flash-lite') return response(200, okBody(flashLiteWeightReply(105)));
      if (m === 'gemini-3.1-flash-lite') return response(200, okBody(flashLiteWeightReply(105)));
      throw new Error(`Unexpected model called: ${m}`);
    });

    const rec = { runs: [] };
    const job = { id: 'j-dg-s2', images: [PHOTO], imageInfo: [], note: '', lang: 'zh', refs: [], hasNutritionLabel: false };
    const res = plain(await app.get('analyzeJob')(job, {
      apiKey: key, signal: new AbortController().signal, rec, mode: 'precise'
    }));

    assert.equal(res.modelUsed, 'gemini-3.8-flash');
    assert.deepEqual(calls.map(c => c.model), ['gemini-4-neon', 'gemini-3.8-flash', 'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite']);
    assert.equal(res.items[0].weight, 105); // median(135, 105, 105)
    assert.deepEqual(res.items[0].src.estimates, [135, 105, 105]);
    assert.equal(res.items[0].src.method, 'plain'); // 2 flash-lite plain votes outvote 1 flash stirfry
    assert.equal(rec.precise.weightStrategy, 'flash-lite');
    assert.equal(rec.precise.mainWeight, 1);
    assert.equal(rec.precise.weightSets, 2);
  });

  test('Free gemini-3.8-flash continues to use dual Flash-Lite Stage 2 with mainWeight 1', async () => {
    const key = 'FREE-STAGE2';
    const app = loadApp({
      storage: {
        nutrilens_apikey_v1: key,
        nutrilens_apimodel_v1: 'auto',
        nutrilens_key_tier_v1: JSON.stringify({ hash: sha12(key), tier: 'free', freeFlash: 'gemini-3.8-flash', checkedAt: Date.now() }),
        nutrilens_search_off_until_v1: String(Date.now() + 3600_000)
      }
    });
    const calls = [];
    app.setFetch(async url => {
      const m = decodeURIComponent(url.match(/models\/([^:]+)/)[1]);
      calls.push(m);
      if (m === 'gemini-3.8-flash') return response(200, okBody(sampleNonLabelMealReply));
      if (m === 'gemini-3.5-flash-lite') return response(200, okBody(flashLiteWeightReply(110)));
      if (m === 'gemini-3.1-flash-lite') return response(200, okBody(flashLiteWeightReply(120)));
      throw new Error(`Unexpected model called: ${m}`);
    });

    const rec = { runs: [] };
    const job = { id: 'j-free-s2', images: [PHOTO], imageInfo: [], note: '', lang: 'zh', refs: [], hasNutritionLabel: false };
    const res = plain(await app.get('analyzeJob')(job, {
      apiKey: key, signal: new AbortController().signal, rec, mode: 'precise'
    }));

    assert.equal(res.modelUsed, 'gemini-3.8-flash');
    assert.deepEqual(calls, ['gemini-3.8-flash', 'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite']);
    assert.equal(res.items[0].weight, 120); // median(135, 110, 120)
    assert.equal(rec.precise.weightStrategy, 'flash-lite');
    assert.equal(rec.precise.mainWeight, 1);
    assert.equal(rec.precise.weightSets, 2);
  });
});
