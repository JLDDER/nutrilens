/**
 * NutriLens AI Precision v15 regression suite (Waves A–D, 42+ targeted regression tests).
 * Covers Gemini 4 API modernization, slot preservation, search resilience, Prompt v15 & Implicit Context Caching,
 * FOOD_TABLE 332-row metadata/Taiwanese food coverage & findFoodFor, and fat.js / domain.js / precise.js guardrails.
 * Run from repo root: node --test "src/tests/v15.test.mjs"
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { loadApp, plain } from './load.mjs';

const IMG_A = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAA==';
const IMG_C = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAB==';

const near = (a, b, tol, msg = '') => assert.ok(Math.abs(a - b) <= tol, `${msg} expected ${b} ± ${tol}, got ${a}`);
const mkRes = (status, body, headers = {}) => ({
  ok: status >= 200 && status < 300,
  status,
  headers: { get: k => headers[String(k).toLowerCase()] ?? null },
  json: async () => body
});
const mkGeminiOk = (obj, { usage = {}, finishReason = 'STOP', parts = null } = {}) => mkRes(200, {
  candidates: [{
    content: { parts: parts || [{ text: JSON.stringify(obj) }] },
    finishReason
  }],
  usageMetadata: usage
});
const mkStubEl = (extra = {}) => ({
  value: '', textContent: '', innerHTML: '', checked: false, disabled: false,
  dataset: {}, style: {},
  classList: { add() {}, remove() {}, toggle() {}, replace() {}, contains: () => false },
  focus() {}, removeAttribute() {}, setAttribute() {},
  ...extra
});
const mkDoc = (map = {}) => ({
  addEventListener() {}, removeEventListener() {},
  documentElement: { classList: { contains: () => false, add() {}, remove() {}, toggle() {} }, lang: 'zh-Hant' },
  querySelector: sel => map[sel] || null,
  querySelectorAll: () => [],
  getElementById: id => map[`#${id}`] || null,
  createElement: () => mkStubEl(),
  hidden: false, title: ''
});
const mkPreciseItem = over => ({
  name: '品項', fromLabel: false, inPackage: false, published: false, foodKey: '', method: 'plain', foodType: 'meat',
  fatSource: 'ingredient', portionText: '', count: 0, weightLow: 100, weight: 100, weightHigh: 100,
  proteinPer100g: 20, carbsPer100g: 0, fatPer100g: 5, labelKcal: 0,
  oilSheen: 'unclear', separatedOil: false, soupOil: 'none', bowlDiameterCm: 0, storePackaging: false, diningSetting: 'unclear',
  ...over
});

/* ── Wave A: API, Slots, Resolution, Search & Stage 2 ─────────────────── */
describe('Wave A — API, slots, mediaResolution, search resilience & Stage 2', () => {
  test('1. Gemini 4 / 3.6+ omits temperature while Gemini 2.5–3.5 retains temperature: 0.2', async () => {
    const app = loadApp({ storage: { nutrilens_apikey_v1: 'KEY-A' } });
    const seen = [];
    app.setFetch(async (_url, init) => {
      seen.push(JSON.parse(init.body));
      return mkGeminiOk({ reasoning: 'ok', name: 'meal', items: [{ name: '白飯', weight: 150, proteinPer100g: 3, carbsPer100g: 41, fatPer100g: 0.3 }] });
    });
    const gemini = app.get('gemini');
    const task = app.get('NUTRITION_TASK');
    const omitModels = ['gemini-4-neon', 'gemini-4-hydrogen', 'gemini-3.6-flash', 'gemini-3.8-flash'];
    const keepModels = ['gemini-2.5-flash', 'gemini-3.1-flash-lite', 'gemini-3.5-flash-lite'];
    for (const model of [...omitModels, ...keepModels]) {
      await gemini.generate({ key: 'KEY-A', model, parts: [{ text: 'hi' }], system: 'sys', task });
    }
    omitModels.forEach((m, i) => assert.equal('temperature' in seen[i].generationConfig, false, `${m} must omit temperature`));
    keepModels.forEach((m, i) => assert.equal(seen[omitModels.length + i].generationConfig.temperature, 0.2, `${m} must retain temperature 0.2`));
  });

  test('2. buildImageParts preserves slot labels across slot-1 deletion, sparse arrays, and single-photo label mode', () => {
    const app = loadApp();
    const buildImageParts = app.get('buildImageParts');

    // Deleting slot 1 compacts [slot0, slot2] with slots: [0, 2]
    const compacted = plain(buildImageParts([IMG_A, IMG_C], [0, 2], { model: 'gemini-4-neon' }));
    assert.equal(compacted.length, 4);
    assert.equal(compacted[0].text, '[Photo 1 — Top-down view]');
    assert.equal(compacted[2].text, '[Photo 2 — Scale reference / Nutrition facts label]');
    assert.doesNotMatch(compacted[2].text, /45°|side view/i);

    // Sparse array [img0, null, img2] without explicit slots preserves original slot 2
    const sparse = plain(buildImageParts([IMG_A, null, IMG_C], null, { model: 'gemini-4-neon' }));
    assert.equal(sparse.length, 4);
    assert.equal(sparse[0].text, '[Photo 1 — Top-down view]');
    assert.equal(sparse[2].text, '[Photo 2 — Scale reference / Nutrition facts label]');

    // Single photo with hasNutritionLabel uses unified label caption
    const singleLabel = plain(buildImageParts([IMG_A], [0], { model: 'gemini-4-hydrogen', hasNutritionLabel: true }));
    assert.equal(singleLabel.length, 2);
    assert.equal(singleLabel[0].text, '[Photo 1 — Meal / Nutrition facts label]');
  });

  test('3. MEDIA_RESOLUTION_ULTRA_HIGH attaches ONLY on Gemini 3/4 label/slot-2 images, NEVER on Gemini 2.5 or Claude', () => {
    const app = loadApp();
    const buildImageParts = app.get('buildImageParts');

    // Gemini 4 with slots [0, 2], hasNutritionLabel=false: only slot 2 gets ULTRA_HIGH
    const g4 = plain(buildImageParts([IMG_A, IMG_C], [0, 2], { model: 'gemini-4-neon', hasNutritionLabel: false }));
    assert.equal(g4[1].mediaResolution, undefined);
    assert.deepEqual(g4[3].mediaResolution, { level: 'MEDIA_RESOLUTION_ULTRA_HIGH' });

    // Gemini 3 with hasNutritionLabel=true: slot 0 also gets ULTRA_HIGH
    const g3 = plain(buildImageParts([IMG_A], [0], { model: 'gemini-3.8-flash', hasNutritionLabel: true }));
    assert.deepEqual(g3[1].mediaResolution, { level: 'MEDIA_RESOLUTION_ULTRA_HIGH' });

    // Stage 2 (useUltraHigh: false): never attaches ULTRA_HIGH
    const stage2 = plain(buildImageParts([IMG_A, IMG_C], [0, 2], { model: 'gemini-4-hydrogen', hasNutritionLabel: true, useUltraHigh: false }));
    assert.equal(stage2[1].mediaResolution, undefined);
    assert.equal(stage2[3].mediaResolution, undefined);

    // Gemini 2.5: never attaches ULTRA_HIGH
    const g25 = plain(buildImageParts([IMG_A, IMG_C], [0, 2], { model: 'gemini-2.5-flash', hasNutritionLabel: true }));
    assert.equal(g25[1].mediaResolution, undefined);
    assert.equal(g25[3].mediaResolution, undefined);

    // Claude build: never attaches ULTRA_HIGH
    const claudeApp = loadApp({ globals: { NUTRILENS_PROVIDER: 'claude' } });
    const claudeParts = plain(claudeApp.get('buildImageParts')([IMG_A, IMG_C], [0, 2], { model: 'gemini-4-hydrogen', hasNutritionLabel: true }));
    assert.equal(claudeParts[1].mediaResolution, undefined);
    assert.equal(claudeParts[3].mediaResolution, undefined);
  });

  test('4. HTTP 400 mediaResolution strip-and-retry succeeds automatically', async () => {
    const app = loadApp();
    const gemini = app.get('gemini');
    const buildImageParts = app.get('buildImageParts');
    const task = app.get('NUTRITION_TASK');
    const okPayload = { reasoning: 'r', name: 'm', items: [{ name: '豆漿', weight: 400, proteinPer100g: 3.4, carbsPer100g: 2, fatPer100g: 1.6 }] };

    const reqs = [];
    app.setFetch(async (_url, init) => {
      reqs.push(JSON.parse(init.body));
      if (reqs.length === 1) return mkRes(400, { error: { message: 'Invalid JSON payload received. Unknown name "mediaResolution" at parts[1]' } });
      return mkGeminiOk(okPayload);
    });
    const run = { attempts: [] };
    const parts = buildImageParts([IMG_A], [0], { model: 'gemini-4-hydrogen', hasNutritionLabel: true });
    const res = await gemini.generate({ key: 'K', model: 'gemini-4-hydrogen', parts: [{ text: 'u' }, ...parts], system: 's', run, task, thinkingLevel: 'high' });
    assert.equal(res.name, 'm');
    assert.equal(run.mediaResFallback, true);
    assert.equal(reqs.length, 2);
    assert.deepEqual(reqs[0].contents[0].parts[2].mediaResolution, { level: 'MEDIA_RESOLUTION_ULTRA_HIGH' });
    assert.equal(reqs[1].contents[0].parts[2].mediaResolution, undefined);
  });

  test('5. Unrelated HTTP 400 Unknown name "thinkingLevel" does NOT prematurely strip mediaResolution', async () => {
    const app = loadApp();
    const gemini = app.get('gemini');
    const buildImageParts = app.get('buildImageParts');
    const task = app.get('NUTRITION_TASK');
    const okPayload = { reasoning: 'r', name: 'm', items: [{ name: '豆漿', weight: 400, proteinPer100g: 3.4, carbsPer100g: 2, fatPer100g: 1.6 }] };

    const reqs = [];
    app.setFetch(async (_url, init) => {
      reqs.push(JSON.parse(init.body));
      if (reqs.length === 1) return mkRes(400, { error: { message: 'Unknown name "thinkingLevel" in generationConfig.thinkingConfig' } });
      return mkGeminiOk(okPayload);
    });
    const run = { attempts: [] };
    const parts = buildImageParts([IMG_A], [0], { model: 'gemini-4-hydrogen', hasNutritionLabel: true });
    await gemini.generate({ key: 'K', model: 'gemini-4-hydrogen', parts: [{ text: 'u' }, ...parts], system: 's', run, task, thinkingLevel: 'high' });
    assert.equal(run.mediaResFallback, undefined);
    assert.equal(reqs.length, 2);
    assert.deepEqual(reqs[1].contents[0].parts[2].mediaResolution, { level: 'MEDIA_RESOLUTION_ULTRA_HIGH' });
    assert.equal(reqs[1].generationConfig.thinkingConfig.thinkingLevel, 'low');
  });

  test('6. parseJsonText ignores thought: true parts, diagnoses MAX_TOKENS/SAFETY, and meta.cached captures cachedContentTokenCount', async () => {
    const app = loadApp();
    const parseJsonText = app.get('parseJsonText');

    const out = plain(parseJsonText({
      candidates: [{
        content: {
          parts: [
            { thought: true, text: 'Thinking scratchpad: {"decoy": 999}' },
            { text: '{"reasoning":"ok","name":"豆漿","items":[]}' }
          ]
        },
        finishReason: 'STOP'
      }]
    }));
    assert.equal(out.parsed.name, '豆漿');

    for (const reason of ['MAX_TOKENS', 'SAFETY']) {
      assert.throws(() => parseJsonText({
        candidates: [{ content: { parts: [{ text: '{"truncated":' }] }, finishReason: reason }]
      }), err => err.finishReason === reason && err.message.includes(reason));
    }

    app.setFetch(async () => mkGeminiOk(
      { reasoning: 'r', name: 'm', items: [{ name: '白飯', weight: 150, proteinPer100g: 3, carbsPer100g: 41, fatPer100g: 0.3 }] },
      { usage: { promptTokenCount: 2500, cachedContentTokenCount: 1820, candidatesTokenCount: 120, thoughtsTokenCount: 90 } }
    ));
    const res = await app.get('gemini').generate({
      key: 'K', model: 'gemini-4-neon', parts: [{ text: 'u' }], system: 's', task: app.get('NUTRITION_TASK')
    });
    assert.equal(res.meta.cached, 1820);
  });

  test('7. webSearch isolates per-key { hash, until }, reads legacy timestamps, and clearApiKey resets searchOff', () => {
    const dom = {
      '#apiKeyInput': mkStubEl({ value: 'KEY-ONE' }),
      '#apiVerifyStatus': mkStubEl(),
      '#apiTierStatus': mkStubEl(),
      '#apiStatusDot': mkStubEl(),
      '#apiStatusText': mkStubEl(),
      '#apiModelSelect': mkStubEl(),
      '#customModelWrap': mkStubEl(),
      '#appBanner': mkStubEl()
    };
    const app = loadApp({ storage: { nutrilens_apikey_v1: 'KEY-ONE' }, globals: { document: mkDoc(dom) } });
    const webSearch = app.get('webSearch');
    const KEYS = app.get('STORAGE_KEYS');

    assert.equal(webSearch.available('KEY-ONE'), true);
    webSearch.turnOff('KEY-ONE');
    const stored = JSON.parse(app.localStorage.getItem(KEYS.searchOff));
    assert.equal(typeof stored.hash, 'string');
    assert.ok(stored.until > Date.now());
    assert.equal(webSearch.available('KEY-ONE'), false);
    assert.equal(webSearch.available('KEY-TWO'), true, 'swapping to another API key must restore search');

    // Legacy numeric string compatibility
    app.localStorage.setItem(KEYS.searchOff, String(Date.now() + 60_000));
    assert.equal(webSearch.available('KEY-ONE'), false);
    app.localStorage.setItem(KEYS.searchOff, String(Date.now() - 1000));
    assert.equal(webSearch.available('KEY-ONE'), true);

    // clearApiKey() clears searchOff
    webSearch.turnOff('KEY-ONE');
    assert.ok(app.localStorage.getItem(KEYS.searchOff));
    app.run('renderTierStatus = () => {}; renderBanner = () => {}; toast = () => {};');
    app.get('clearApiKey')();
    assert.equal(app.localStorage.getItem(KEYS.searchOff), null);
    assert.equal(webSearch.available('KEY-ONE'), true);
  });

  test('8. Ordinary 429 RPM burst does NOT disable search; paid Gemini 4 search-403/429 strips tools without downgrading tier', async () => {
    const app = loadApp({ storage: { nutrilens_apikey_v1: 'PAID-KEY' } });
    const gemini = app.get('gemini');
    const webSearch = app.get('webSearch');
    const keyTierCache = app.get('keyTierCache');
    const task = app.get('NUTRITION_TASK');
    keyTierCache.set('PAID-KEY', { tier: 'paid', freeFlash: 'gemini-3.8-flash' });

    // Ordinary RPM 429 burst must NOT turn off webSearch
    app.setFetch(async () => mkRes(429, { error: { message: 'Resource exhausted: Too many requests per minute (RPM burst)' } }));
    await assert.rejects(
      () => gemini.generate({ key: 'PAID-KEY', model: 'gemini-3.8-flash', parts: [{ text: 'u' }], system: 's', task }),
      err => err.status === 429
    );
    assert.equal(webSearch.available('PAID-KEY'), true, 'ordinary RPM 429 must never turn off search');

    // Paid Gemini 4 search-403 & search-429 strip tools and succeed WITHOUT downgrading keyTierCache to 'free'
    for (const [status, msg] of [
      [403, 'Permission denied for google_search grounding tool on this project'],
      [429, 'Quota exceeded for google_search tool grounding limit: 0']
    ]) {
      webSearch.reset();
      keyTierCache.set('PAID-KEY', { tier: 'paid', freeFlash: 'gemini-3.8-flash' });
      const bodies = [];
      app.setFetch(async (_url, init) => {
        bodies.push(JSON.parse(init.body));
        if (bodies.length === 1) return mkRes(status, { error: { message: msg } });
        return mkGeminiOk({ reasoning: 'r', name: 'm', items: [{ name: '白飯', weight: 150, proteinPer100g: 3, carbsPer100g: 41, fatPer100g: 0.3 }] });
      });
      const rec = { runs: [] };
      const out = await gemini.generateWithFallback({
        key: 'PAID-KEY', model: 'gemini-4-neon', parts: [{ text: 'u' }], system: 's', signal: new AbortController().signal,
        rec, task, backups: ['gemini-3.8-flash'], thinkingLevel: 'medium', timeoutMs: 120_000, autoMode: true, freeModel: 'gemini-3.8-flash'
      });
      assert.equal(out.modelUsed, 'gemini-4-neon', `status ${status} search error must stay on paid model`);
      assert.equal(bodies.length, 2);
      assert.ok(Array.isArray(bodies[0].tools) && bodies[0].tools[0].google_search);
      assert.equal(bodies[1].tools, undefined);
      assert.equal(keyTierCache.get('PAID-KEY').tier, 'paid', `status ${status} search error must NOT downgrade paid tier`);
    }
  });

  test('9. NUTRITION_TASK enables search and enforces non-minimal thinking floor', () => {
    const app = loadApp();
    const task = app.get('NUTRITION_TASK');
    assert.equal(task.search, true);
    const attempts = plain(task.thinking('gemini-3.5-flash-lite'));
    assert.equal(attempts[0].thinkingLevel, 'low');
    assert.equal(attempts.some(a => a?.thinkingLevel === 'minimal'), false);
  });

  test('10. Stage 2 mixed meal skips fromLabel items, sends <locked_scale_anchors>, and remaps estimates to original indices', async () => {
    const app = loadApp({ storage: { nutrilens_apikey_v1: 'PAID-KEY', nutrilens_search_off_until_v1: String(Date.now() + 3600e3) } });
    const reqs = [];
    app.setFetch(async (url, init) => {
      const body = JSON.parse(init.body);
      reqs.push({ url, body });
      if (body.generationConfig.responseSchema.properties.items) {
        return mkGeminiOk({
          reasoning: 'mixed', name: '豆漿配雞腿', packageKcal: 0,
          items: [
            mkPreciseItem({ name: '無糖高纖豆漿', fromLabel: true, weight: 400, weightLow: 400, weightHigh: 400, proteinPer100g: 3.4, carbsPer100g: 5.5, fatPer100g: 1.6, labelKcal: 155, portionText: '1 瓶 400ml' }),
            mkPreciseItem({ name: '香煎去皮雞腿', fromLabel: false, method: 'panfry', foodType: 'meat', weight: 160, weightLow: 130, weightHigh: 190, proteinPer100g: 24, carbsPer100g: 0, fatPer100g: 6 }),
            mkPreciseItem({ name: '希臘優格杯', fromLabel: true, weight: 130, weightLow: 130, weightHigh: 130, proteinPer100g: 8, carbsPer100g: 4, fatPer100g: 2, labelKcal: 86, portionText: '1 杯' })
          ]
        });
      }
      return mkGeminiOk({
        estimates: [{ index: 1, geo: '10x8x2cm', weight: 190, method: 'panfry', oilSheen: 'light', separatedOil: false, soupOil: 'none' }]
      });
    });

    const res = await app.get('analyzePrecise')({
      key: 'PAID-KEY', model: 'gemini-4-neon',
      job: { id: 'j1', images: [IMG_A, IMG_C], slots: [0, 2], note: '', lang: 'zh', refs: [], hasNutritionLabel: true },
      signal: new AbortController().signal, rec: { runs: [] }, backups: [], thinkingLevel: 'medium', timeoutMs: 120_000
    });
    assert.equal(reqs.length, 2, 'paid Neon + 1 paid Hydrogen Stage 2 call');
    const stage2Text = reqs[1].body.contents[0].parts[0].text;
    assert.match(stage2Text, /Items:\n1\. 香煎去皮雞腿/);
    assert.doesNotMatch(stage2Text, /2\. /);
    assert.match(stage2Text, /<locked_scale_anchors>[\s\S]*無糖高纖豆漿: 400 g[\s\S]*希臘優格杯: 130 g[\s\S]*<\/locked_scale_anchors>/);
    assert.equal(reqs[1].body.contents[0].parts.some(p => p.mediaResolution), false);

    const items = plain(res.items);
    assert.equal(items[0].weight, 400);
    assert.equal(items[0].cal, 155);
    assert.equal(items[1].weight, 170);
    assert.deepEqual(items[1].src.estimates, [160, 190]);
    assert.equal(items[2].weight, 130);
    assert.equal(items[2].cal, 86);
  });

  test('11. submitAnalysis retains 1280px label photo in job snapshot for Retry across reload and preserves labelFlags', async () => {
    const dom = {
      '#mealNoteInput': mkStubEl(),
      '#mealTimeInput': mkStubEl({ value: '12:00' }),
      '#selectedDate': mkStubEl({ value: '2026-12-07' })
    };
    const app = loadApp({
      storage: { nutrilens_apikey_v1: 'KEY-1', nutrilens_apimodel_v1: 'gemini-3.5-flash-lite' },
      globals: { document: mkDoc(dom) }
    });
    const savedCalls = [];
    app.ctx.__saved = savedCalls;
    app.run(`
      registerPhotoHooks({
        saveForJob: async (job, imgs) => { globalThis.__saved.push({ id: job.id, slots: job.slots, labelFlags: job.labelFlags, imgs }); return true; },
        deleteDraftPhotos: async () => {}
      });
      downscaleDataUrl = async () => ({ data: 'data:image/jpeg;base64,KEPT_0_1024', info: { w: 1024, h: 768 } });
      runJob = () => {};
      refreshCaptureUI = () => {};
      renderJobs = () => {};
      toast = () => {};
      draftState.groups = [{
        id: 'g1', time: '12:00', note: '', sharePct: 100,
        photos: [
          { pid: 'p0', time: '12:00', isLabel: false, info: { w: 1280, h: 960 } },
          { pid: 'p1', time: '12:00', isLabel: true, info: { w: 1280, h: 960 } }
        ]
      }];
      draftMem.set('p0', { data: 'data:image/jpeg;base64,RAW_0_1280', thumb: 'thumb0', info: { w: 1280, h: 960 } });
      draftMem.set('p1', { data: 'data:image/jpeg;base64,SENT_1_1280', thumb: 'thumb1', info: { w: 1280, h: 960 } });
    `);
    await app.get('submitAnalysis')();
    assert.equal(savedCalls.length, 1);
    assert.deepEqual(plain(savedCalls[0].slots), [0, 1]);
    assert.deepEqual(plain(savedCalls[0].labelFlags), [false, true]);
    assert.deepEqual(plain(savedCalls[0].imgs), [
      'data:image/jpeg;base64,KEPT_0_1024',
      'data:image/jpeg;base64,SENT_1_1280'
    ], 'label photo must persist its 1280px copy for Retry instead of downgrading to 1024px');
  });

  test('12. suggest.js uses resolveJobRoute, 2-call outer timeout & round-2 model reuse after round-1 fallback', async () => {
    const app = loadApp({
      storage: {
        nutrilens_apikey_v1: 'PAID-KEY',
        nutrilens_apimodel_v1: 'auto',
        nutrilens_search_off_until_v1: String(Date.now() + 3600e3)
      }
    });
    app.get('keyTierCache').set('PAID-KEY', { tier: 'paid', freeFlash: 'gemini-3.8-flash' });
    const modelsCalled = [];
    app.setFetch(async (url, init) => {
      const m = decodeURIComponent(url.match(/models\/([^:?]+)/)?.[1] || '');
      modelsCalled.push(m);
      const text = JSON.parse(init.body).contents[0].parts[0].text;
      // Round 1 primary gemini-3.5-flash-lite returns 503 -> falls back to gemini-3.1-flash-lite with a way-too-small option (triggers round 2)
      if (modelsCalled.length === 1) return mkRes(503, { error: { message: 'Overloaded' } });
      const slot = text.match(/^- (\w+):/m)?.[1] || 'dinner';
      const grams = text.includes('Your previous answer') ? 220 : 20;
      return mkGeminiOk({
        meals: [{
          slot,
          options: [{
            title: '超商組合', place: '便利商店', why: 'ok',
            foods: [{ name: '雞胸', portion: '1 份', grams, published: false, foodKey: '', method: 'plain', foodType: 'meat', proteinPer100g: 25, carbsPer100g: 0, fatPer100g: 2 }]
          }]
        }],
        tip: ''
      });
    });
    app.run(`
      globalThis.__suggestTimeouts = [];
      const __origSetTimeout = globalThis.setTimeout;
      globalThis.setTimeout = (fn, ms, ...args) => { globalThis.__suggestTimeouts.push(ms); return __origSetTimeout(fn, ms, ...args); };
      renderSuggest = () => {};
      toast = () => {};
      state.suggest = {
        date: '2026-12-07', slots: ['dinner'], note: '', avoid: [],
        busy: false, correcting: false, error: '', ctrl: null, result: null
      };
    `);
    await app.get('runSuggest')();
    assert.deepEqual(modelsCalled, ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemini-3.1-flash-lite'],
      'round 2 must reuse winning backup model gemini-3.1-flash-lite instead of retrying failed gemini-3.5-flash-lite');
    const maxAutoTimeoutMs = Math.max(...plain(app.get('__suggestTimeouts')));
    assert.ok(maxAutoTimeoutMs >= 125_000,
      `Auto suggest outerTimeoutMs must be >= 125_000, got ${maxAutoTimeoutMs}`);

    // Pinned Gemini 4 keeps 2-call outer timeout (>= 255_000ms)
    app.run('globalThis.__suggestTimeouts = []; localStorage.setItem("nutrilens_apimodel_v1", "gemini-4-hydrogen"); localStorage.removeItem("nutrilens_suggest_cache_v1");');
    await app.get('runSuggest')();
    const maxPinnedTimeoutMs = Math.max(...plain(app.get('__suggestTimeouts')));
    assert.ok(maxPinnedTimeoutMs >= 255_000,
      `2-call Gemini 4 suggest outerTimeoutMs must be >= 255_000, got ${maxPinnedTimeoutMs}`);
  });

  test('13. validation.js blocks concurrent re-entry when validation.ctrl is active', async () => {
    const app = loadApp({ storage: { nutrilens_apikey_v1: 'PAID-KEY' } });
    let fetchCalls = 0;
    app.setFetch(async () => { fetchCalls++; return mkRes(500, {}); });
    app.run('validation.ctrl = new AbortController();');
    await app.get('runValidation')();
    assert.equal(fetchCalls, 0);
  });
});

/* ── Wave B: Prompt v15, Implicit Caching & Schema ────────────────────── */
describe('Wave B — Prompt v15, implicit context caching & schema contracts', () => {
  const app = loadApp();
  const fn = name => app.get(name);

  test('14. groupedFoodKeys() covers 100% of FOOD_TABLE (332/332), 0 missing, 0 duplicates, 8 semantic buckets', () => {
    const table = fn('FOOD_TABLE');
    assert.equal(table.length, 332);
    assert.equal(fn('FOOD_KEY_GROUPS').length, 8);
    const text = fn('groupedFoodKeys')();
    const lines = text.split('\n');
    assert.equal(lines.length, 8);
    assert.equal(text.includes('其他 (other)'), false);
    const keys = lines.flatMap(l => l.split(': ')[1].split('、'));
    assert.equal(keys.length, 332);
    assert.equal(new Set(keys).size, 332);
    const tableKeys = new Set(table.map(r => r.key));
    for (const k of keys) assert.ok(tableKeys.has(k), `unexpected key ${k}`);
  });

  test('15. zh vs en system prefix is byte-identical up to trailing replyLangLine in buildPrecisePrompt', () => {
    const split = sys => {
      const idx = sys.lastIndexOf('\nReply in ');
      assert.ok(idx > 0);
      return { prefix: sys.slice(0, idx), tail: sys.slice(idx + 1) };
    };
    const zh = split(fn('buildPrecisePrompt')({ lang: 'zh', imageCount: 1, note: '' }).system);
    const en = split(fn('buildPrecisePrompt')({ lang: 'en', imageCount: 1, note: '' }).system);
    assert.equal(zh.prefix, en.prefix);
    assert.match(zh.tail, /Traditional Chinese/);
    assert.match(en.tail, /English/);
  });

  test('16. zh vs en system prefix is byte-identical up to trailing replyLangLine in buildNutritionPrompt and buildSuggestPrompt', () => {
    const split = sys => {
      const idx = sys.lastIndexOf('\nReply in ');
      assert.ok(idx > 0);
      return sys.slice(0, idx);
    };
    assert.equal(
      split(fn('buildNutritionPrompt')({ lang: 'zh', imageCount: 1, note: '' }).system),
      split(fn('buildNutritionPrompt')({ lang: 'en', imageCount: 1, note: '' }).system)
    );
    const plan = { mode: 'normal', meals: [{ slot: 'dinner', cal: 600, p: 40, c: 60, f: 20 }] };
    const args = { now: '18:00', left: { cal: 600, p: 40, c: 60, f: 20 }, plan, places: [], eaten: [], favorites: [], diet: '', note: '', avoid: [] };
    assert.equal(
      split(fn('buildSuggestPrompt')({ lang: 'zh', ...args }).system),
      split(fn('buildSuggestPrompt')({ lang: 'en', ...args }).system)
    );
  });

  test('17. PRECISE_SCHEMA includes labelKcal in properties/required/propertyOrdering; schemaToJson keeps it and strips propertyOrdering', () => {
    const schema = plain(fn('PRECISE_SCHEMA'));
    const itemSchema = schema.properties.items.items;
    assert.equal(itemSchema.properties.labelKcal.type, 'NUMBER');
    assert.ok(itemSchema.required.includes('labelKcal'));
    assert.ok(itemSchema.propertyOrdering.includes('labelKcal'));

    const jsonSchema = plain(fn('schemaToJson')(fn('PRECISE_SCHEMA')));
    assert.equal(jsonSchema.properties.items.items.properties.labelKcal.type, 'number');
    assert.equal(JSON.stringify(jsonSchema).includes('propertyOrdering'), false);
  });

  test('18. Rule 8 & labelHintLine require direct per-100g/ml read, 4P+4C+9F self-check, kJ/4.184, and multi-package isolation', () => {
    const sys = fn('buildPrecisePrompt')({ lang: 'zh', imageCount: 1, note: '', hasNutritionLabel: true }).system;
    const hint = fn('labelHintLine')(true, true);
    for (const [label, txt] of [['Rule 8', sys], ['labelHintLine', hint]]) {
      assert.match(txt, /每 100 公克 \/ 每 100 毫升/, `${label} direct per-100g/ml`);
      assert.match(txt, /4×proteinPer100g \+ 4×carbsPer100g \+ 9×fatPer100g/, `${label} Atwater self-check`);
      assert.match(txt, /kJ[\s\S]*4\.184/, `${label} kJ conversion`);
      assert.match(txt, /packageKcal = 0[\s\S]*inPackage = false/, `${label} multi-package isolation`);
    }
  });

  test('19. PUBLISHED_GUIDE proactively instructs Google Search; Standard v8 / Precise v15 / Suggest v7 aligned', () => {
    assert.match(fn('PUBLISHED_GUIDE'), /proactively use Google Search/i);
    assert.equal(fn('CONFIG').precise.promptVersion, 15);
    assert.equal(fn('CONFIG').gemini.promptVersion, 8);
    assert.equal(fn('CONFIG').suggest.promptVersion, 7);
    assert.match(fn('SUGGEST_METHOD_GUIDE'), /deepfry_light\s*\([^)]*滷排骨/);
    const suggestSys = fn('buildSuggestPrompt')({
      lang: 'zh', now: '12:00', left: { cal: 800, p: 50, c: 80, f: 25 },
      plan: { mode: 'normal', meals: [{ slot: 'lunch', cal: 800, p: 50, c: 80, f: 25 }] },
      places: [], eaten: [], favorites: [], diet: '', note: '', avoid: []
    }).system;
    assert.match(suggestSys, /USDA FoodData Central/);
    assert.match(suggestSys, /珍珠奶茶 全糖 61\.6 g/);
    assert.match(suggestSys, /proteinPer100g \+ carbsPer100g \+ fatPer100g MUST be ≤ 100/);
  });

  test('20. buildWeightPrompt renders slot-aware photoSummaryLine and <locked_scale_anchors>', () => {
    const wp = fn('buildWeightPrompt')(
      [mkPreciseItem({ name: '蒜炒青菜' })], '', [],
      { imageCount: 2, slots: [0, 2], hasNutritionLabel: true, lockedAnchors: [{ name: '無糖豆漿', weight: 400, portionText: '1 瓶' }] }
    );
    assert.match(wp.user, /2 photo\(s\): 1st top view, 2nd scale reference or nutrition label\./);
    assert.match(wp.user, /<locked_scale_anchors>[\s\S]*無糖豆漿: 400 g \(1 瓶\)[\s\S]*<\/locked_scale_anchors>/);
    assert.match(wp.system, /<locked_scale_anchors>/);
  });
});

/* ── Wave C: FOOD_TABLE 332 Rows & findFoodFor ────────────────────────── */
describe('Wave C — FOOD_TABLE 332 rows, metadata fixes & findFoodFor', () => {
  const app = loadApp();
  const fn = name => app.get(name);
  const find = (k, n) => fn('findFoodFor')(k, n)?.key ?? null;
  const byId = id => fn('FOOD_TABLE').find(r => r.id === id);
  const combine = (items, opts = {}) => plain(fn('combinePrecise')(items, opts));

  test('21. FOOD_TABLE metadata fixes #1–#3: 無糖優格->R310, 天婦羅 prefried=false, R304 & 0 rows p+c+f>100, 0 broken pairKeys', () => {
    const table = fn('FOOD_TABLE');
    assert.equal(table.length, 332);

    const yog = fn('findFoodFor')('', '無糖優格');
    assert.equal(yog?.id, 'R310');
    assert.ok(yog.c < 6 && byId('R101').c === 11.3);

    assert.equal(fn('findFood')('天婦羅（甜不辣）').prefried, false);
    const r304 = byId('R304');
    assert.ok(r304.p + r304.c + r304.f <= 100.0);

    for (const r of table) {
      assert.ok(r.p + r.c + r.f <= 100 + 1e-9, `${r.id} ${r.key} sum=${r.p + r.c + r.f}`);
      if (r.pairKey) assert.ok(fn('findFood')(r.pairKey), `${r.id} broken pairKey ${r.pairKey}`);
    }
  });

  test('22. FOOD_TABLE metadata fixes #4–#7: meat_lean<=8.4, meat_fat>=9.1, zero spurious prefried, R167/R287/R288/R292 rowMethod=none', () => {
    const table = fn('FOOD_TABLE');
    assert.equal(plain(fn('groupFatBounds')('meat', '雞胸'))[1], 8.4);
    const meatFatMin = Math.min(...table.filter(r => r.group === 'meat_fat' && !r.asCooked).map(r => r.f));
    assert.ok(meatFatMin >= 9.1, `expected meat_fat minFat >= 9.1, got ${meatFatMin}`);

    for (const k of ['豆漿（含糖）', '米漿', '冰淇淋（香草）', '滷豬腳', '披薩（夏威夷）', '貢丸']) {
      assert.equal(fn('findFood')(k).prefried, false, `${k} prefried must be false`);
    }
    for (const id of ['R167', 'R287', 'R288', 'R292']) {
      assert.equal(byId(id).rowMethod, 'none', `${id} rowMethod must be none`);
    }
  });

  test('23. High-frequency Taiwanese foods, natural aliases & R323 cooked milkfish conversion resolve cleanly', () => {
    const cases = [
      ['無糖希臘優格', '希臘優格（無糖）'], ['原味蛋餅', '原味蛋餅'],
      ['滷豆皮', '豆腐皮'], ['生豆包', '豆腐皮'], ['凍豆腐', '凍豆腐'],
      ['紫米飯', '紫米飯'], ['蒸地瓜', '地瓜（蒸）'], ['大西洋鮭魚', '大西洋鮭魚（烤／煎）'],
      ['虱目魚肚', '虱目魚肚（煎／烤）'], ['吳郭魚', '吳郭魚（蒸／烤）'],
      ['燙地瓜葉', '地瓜葉（燙）'], ['番薯葉', '地瓜葉（燙）'], ['炒地瓜葉', '地瓜葉（燙）'],
      ['玉米筍', '玉米筍（燙）'], ['韓式泡菜', '韓式泡菜'],
      ['無糖黑豆漿', '黑豆漿（無糖）'], ['無糖燕麥奶', '燕麥奶（無糖）'],
      ['舒肥雞胸', '雞胸（去皮，水煮）'], ['水餃', '水餃（高麗菜，熟）'],
      ['毛豆', '毛豆（煮）'], ['義大利麵', '義大利麵（煮）'],
      ['米血', '豬血糕'], ['溏心蛋', '溫泉蛋'], ['無糖拿鐵大杯', '拿鐵（無糖）']
    ];
    for (const [name, expected] of cases) assert.equal(find('', name), expected, `alias ${name}`);

    const r323 = byId('R323');
    assert.equal(r323.key, '虱目魚肚（煎／烤）');
    assert.deepEqual([r323.p, r323.c, r323.f], [22.0, 0.0, 30.0]);
  });

  test('24. stripTrailingCount & findFoodFor handle 克/G/KG/vol/Chinese numerals/modifiers/cook prefixes & veg fallback', () => {
    const strip = fn('stripTrailingCount');
    assert.equal(strip('煎鮭魚 150克'), '煎鮭魚');
    assert.equal(strip('雞胸 150G'), '雞胸');
    assert.equal(strip('水煮雞胸 0.2KG'), '水煮雞胸');
    assert.equal(strip('無糖豆漿 375ml'), '無糖豆漿');
    assert.equal(strip('烤白吐司 兩片（少油）'), '烤白吐司');
    assert.equal(strip('無糖拿鐵 大杯（去冰）'), '無糖拿鐵');
    assert.equal(strip('白飯（半碗）'), '白飯');
    assert.equal(strip('雞胸（去皮，水煮）'), '雞胸（去皮，水煮）');

    assert.equal(find('', '煎鮭魚 150克'), '大西洋鮭魚（烤／煎）');
    assert.equal(find('', '水煮雞胸 150G'), '雞胸（去皮，水煮）');
    assert.equal(find('', '炒空心菜'), '空心菜（燙）');
    assert.equal(find('', '炒高麗菜'), '高麗菜（炒）');
  });

  test('25. Negative guards block composite/skinless/sous-vide false table hits', () => {
    for (const neg of ['香雞蛋吐司', '滷雞腿', '烤雞翅（去皮）', '舒肥雞腿', '滷豬腳（去皮）', '滷排骨']) {
      assert.equal(find('', neg), null, `${neg} must return null`);
    }
  });

  test('26. Liquid whey shake guard blocks dry powder on ml/cup/bottle & un-suffixed 350g shakes while keeping 30g dry scoop', () => {
    for (const shake of ['乳清蛋白 350ml', '乳清蛋白 1 杯', '乳清蛋白飲', '乳清蛋白奶昔']) {
      assert.equal(find('', shake), null, `${shake} must not match dry powder`);
    }
    const shakeItem = combine([mkPreciseItem({
      name: '乳清蛋白', weight: 350, weightLow: 350, weightHigh: 350,
      proteinPer100g: 7, carbsPer100g: 2, fatPer100g: 1, foodType: 'other'
    })])[0];
    assert.equal(shakeItem.src.kind, 'model');
    assert.equal(shakeItem.src.key, '');
    near(shakeItem.p, 24.5, 0.2);

    const dryScoop = combine([mkPreciseItem({ name: '乳清蛋白', weight: 30, weightLow: 30, weightHigh: 30, foodType: 'other' })])[0];
    assert.equal(dryScoop.src.key, '乳清蛋白粉（原味）');
  });

  test('27. 豆腐皮 vs 炸豆皮 skipRule keeps 豆腐皮 on 滷豆包/生豆包 and retains pan-fry oil', () => {
    const panBean = combine([mkPreciseItem({ name: '生豆包', method: 'panfry', foodType: 'other' })])[0];
    assert.equal(panBean.src.key, '豆腐皮');
    assert.equal(panBean.src.sub, 'panfry_tofu');
    assert.ok(panBean.src.oilG > 3, `expected pan-fry oil on 生豆包, got ${panBean.src.oilG}`);

    const braisedBean = combine([mkPreciseItem({ name: '滷豆包', method: 'plain', foodType: 'other' })])[0];
    assert.equal(braisedBean.src.key, '豆腐皮');
    assert.equal(braisedBean.src.oilG, 0);
  });
});

/* ── Wave D: fat.js, domain.js & precise.js Guardrails ────────────────── */
describe('Wave D — fat.js, domain.js & precise.js guardrails', () => {
  const app = loadApp();
  const fn = name => app.get(name);
  const combine = (items, opts = {}) => plain(fn('combinePrecise')(items, opts));
  const one = (over, opts = {}) => combine([mkPreciseItem(over)], opts)[0];

  test('28. fat.js parseSoupDrink: 湯沒喝完 (0.5) vs 湯沒喝 (0) vs 湯喝完 (1)', () => {
    const parseNote = fn('parseNote');
    assert.equal(parseNote('湯沒喝完').drink, 0.5);
    assert.equal(parseNote('牛肉麵，湯沒喝完').drink, 0.5);
    assert.equal(parseNote('湯沒喝').drink, 0);
    assert.equal(parseNote('沒喝湯').drink, 0);
    assert.equal(parseNote('湯喝完').drink, 1);
  });

  test('29. fat.js 在家煮沒放油 sets noOilAll: true and zeroes added cooking oil', () => {
    const homeNoOil = plain(fn('parseNote')('在家煮沒放油'));
    assert.equal(homeNoOil.noOilAll, true);
    const stir = one({ name: '炒高麗菜', foodKey: '高麗菜（炒）', method: 'stirfry', foodType: 'veg' }, { note: '在家煮沒放油' });
    assert.equal(stir.src.oilG, 0);
  });

  test('30. fat.js 1-char cores & strict singleCoreMatch: 水煮蛋2顆 vs 滷蛋/茶葉蛋, 炒飯少油 vs 白飯', () => {
    const parseNote = fn('parseNote');
    const segFor = fn('noteSegmentFor');

    const pEgg = parseNote('水煮蛋2顆');
    assert.ok(segFor('水煮蛋', pEgg, 'other'));
    assert.ok(segFor('白煮蛋', pEgg, 'other'));
    assert.equal(segFor('滷蛋', pEgg, 'other'), null);
    assert.equal(segFor('茶葉蛋', pEgg, 'other'), null);

    const pRice = parseNote('炒飯少油');
    assert.ok(segFor('炒飯', pRice, 'starch'));
    assert.equal(segFor('白飯', pRice, 'starch'), null);
  });

  test('31. fat.js REMOVE oil guard: 煎蛋沒加油+乾麵 / （半熟） yield removed=[], while 沒加豬油/沒加油蔥 remove toppings', () => {
    const parseNote = fn('parseNote');
    assert.deepEqual(plain(parseNote('煎蛋沒加油+乾麵').removed), []);
    assert.deepEqual(plain(parseNote('煎蛋沒加油（半熟）').removed), []);
    assert.ok(parseNote('乾麵沒加豬油').removed.includes('豬油'));
    assert.ok(parseNote('燙青菜沒加油蔥').removed.includes('油蔥'));

    const meal = combine([
      mkPreciseItem({ name: '煎蛋', method: 'panfry', foodType: 'other', count: 1 }),
      mkPreciseItem({ name: '乾麵', method: 'plain', foodType: 'starch', storePackaging: true })
    ], { note: '煎蛋沒加油+乾麵' });
    assert.equal(meal[0].src.oilG, 0);
    assert.ok(meal.some(x => x.src.kind === 'convention' && x.src.key === '豬油'));
  });

  test('32. fat.js 珍奶半糖微冰 preserves sweetness 半糖 and matches 珍珠奶茶', () => {
    const parsed = plain(fn('parseNote')('珍奶半糖微冰'));
    assert.equal(parsed.segments[0].sweetness, '半糖');
    assert.ok(fn('noteSegmentFor')('珍珠奶茶', parsed, 'other'));
  });

  test('33. fat.js 去皮 in parseNote/cutRuleFor/subMethod & meal-wide skinlessAll preserves 貢丸/五花肉', () => {
    assert.equal(fn('cutRuleFor')('滷雞腿去皮', 'meat'), null);
    assert.equal(fn('cutRuleFor')('滷雞腿', 'meat', { skinless: true }), null);
    assert.equal(fn('subMethod')('panfry', { name: '香煎去皮雞腿', foodType: 'meat', fatPer100: 6 }), 'panfry_lean');
    assert.equal(fn('subMethod')('panfry', { name: '香煎雞腿', foodType: 'meat', fatPer100: 6, skinless: true }), 'panfry_lean');

    const leg = one({ name: '滷雞腿', foodType: 'meat', fatPer100g: 6 }, { note: '滷雞腿去皮' });
    assert.equal(leg.src.cut, '');
    near(leg.f, 6, 0.1);

    const meal = combine([
      mkPreciseItem({ name: '烤雞胸', foodKey: '雞胸（帶皮，烤／煎）', foodType: 'meat', fatPer100g: 4 }),
      mkPreciseItem({ name: '貢丸', foodKey: '貢丸', foodType: 'meat' }),
      mkPreciseItem({ name: '五花肉', foodKey: '豬五花（煎／烤）', foodType: 'meat' })
    ], { note: '去皮' });
    assert.equal(meal[0].src.key, '雞胸（去皮，烤／煎）');
    assert.equal(meal[1].src.key, '貢丸');
    assert.equal(meal[2].src.key, '豬五花（煎／烤）');
  });

  test('34. fat.js DISH_RULES & subMethod: 香煎/舒肥/氣炸雞排, 鹹酥雞, 滷/濕/生豆包, 香煎漢堡肉餅', () => {
    const dishRuleFor = fn('dishRuleFor');
    for (const nm of ['香煎雞排', '舒肥雞排', '氣炸雞排']) {
      assert.equal(dishRuleFor(nm), null, `${nm} must NOT trigger deepfry_breaded`);
    }
    assert.equal(dishRuleFor('炸雞排')?.fry, 'deepfry_breaded');
    assert.equal(dishRuleFor('鹹酥雞')?.fry, 'deepfry_light');
    for (const nm of ['滷豆包', '濕豆包', '生豆包']) {
      assert.equal(dishRuleFor(nm), null, `${nm} must NOT match 炸豆皮 rule`);
    }
    assert.equal(fn('subMethod')('panfry', { name: '香煎漢堡肉餅', foodType: 'meat', fatPer100: 8 }), 'panfry_lean');
  });

  test('35. COUNT_EGG anchors 溫泉蛋/溏心蛋 to 55g while explicit 水煮蛋 45g is NOT overwritten', () => {
    assert.equal(one({ name: '溫泉蛋', count: 1, weight: 70, weightLow: 60, weightHigh: 80, foodType: 'other' }).weight, 55);
    assert.equal(one({ name: '溏心蛋', count: 1, weight: 65, weightLow: 55, weightHigh: 75, foodType: 'other' }).weight, 55);
    assert.equal(one({ name: '水煮蛋 45g', count: 1, weight: 45, weightLow: 45, weightHigh: 45, foodType: 'other' }).weight, 45);
    assert.equal(one({ name: '水煮蛋', count: 1, weight: 45, weightLow: 45, weightHigh: 45, foodType: 'other' }, { note: '水煮蛋 45g' }).weight, 45);
  });

  test('36. domain.js clampMacrosPer100 clamps negatives to 0 and keeps rounded sum strictly <= 100.0', () => {
    const clamp = fn('clampMacrosPer100');
    assert.deepEqual(plain(clamp({ p: -5, c: 20, f: 10 })), { p: 0, c: 20, f: 10, clamped: true });
    for (const [p, c, f] of [[33.36, 33.36, 33.36], [50.06, 25.03, 25.03], [44, 68, 26], [100, 100, 100]]) {
      const m = plain(clamp({ p, c, f }));
      assert.equal(m.clamped, true);
      assert.ok(m.p + m.c + m.f <= 100.0 + 1e-9, `sum ${m.p + m.c + m.f} exceeded 100`);
    }
  });

  test('37. precise.js #29 no upper cliff (炒綜合時蔬 f=8, 鹽酥雞 f=22 -> oilG=0) and huge excess flags oilAnomaly', () => {
    const veg = one({ name: '炒綜合時蔬', method: 'stirfry', foodType: 'veg', proteinPer100g: 2, carbsPer100g: 4, fatPer100g: 8 },
      { methodSets: [['stirfry'], ['stirfry']] });
    assert.equal(veg.src.oilG, 0);
    assert.equal(veg.src.oilInModel, true);

    const chicken = one({ name: '鹽酥雞', method: 'deepfry_light', foodType: 'meat', proteinPer100g: 20, carbsPer100g: 12, fatPer100g: 22 },
      { methodSets: [['deepfry_light'], ['deepfry_light']] });
    assert.equal(chicken.src.oilG, 0);
    assert.equal(chicken.src.oilInModel, true);

    const anomaly = one({ name: '炒綜合時蔬', method: 'stirfry', foodType: 'veg', proteinPer100g: 2, carbsPer100g: 4, fatPer100g: 40 },
      { methodSets: [['stirfry'], ['stirfry']] });
    assert.equal(anomaly.src.oilG, 0);
    assert.equal(anomaly.src.oilInModel, true);
    assert.equal(anomaly.src.uncertain, true);
  });

  test('38. precise.js tightened PLAUSIBLE_EXEMPT, lean fish meat_lean bounds, soy/egg bounds & cutRule re-clamp', () => {
    assert.equal(fn('PLAUSIBLE_EXEMPT').test('鹽酥雞'), false);
    assert.equal(fn('PLAUSIBLE_EXEMPT').test('鳳梨酥'), true);

    assert.equal(plain(fn('groupFatBounds')('meat', '清蒸鱸魚'))[1], 8.4);
    assert.equal(plain(fn('groupFatBounds')('meat', '香煎鯛魚'))[1], 8.4);
    assert.ok(plain(fn('groupFatBounds')('meat', '煎鮭魚'))[1] > 20);

    assert.ok(Array.isArray(plain(fn('groupFatBounds')('other', '紅燒豆腐'))));
    assert.ok(Array.isArray(plain(fn('groupFatBounds')('other', '蒸蛋'))));

    const cutOver = one({ name: '控肉', foodType: 'meat', proteinPer100g: 40, carbsPer100g: 30, fatPer100g: 10 });
    assert.equal(cutOver.src.cut, '五花');
    assert.ok(cutOver.p + cutOver.c + cutOver.f <= 100.0 + 1e-9);
    assert.equal(cutOver.src.uncertain, true);
  });

  test('39. nutrientsAt & resolveExtraFat enforce 35% soup-oil floor (25/30/35g 麻辣湯) and 85%/95% mass-balance caps', () => {
    for (const w of [25, 30, 35]) {
      const soup = one({
        name: '麻辣湯', foodType: 'other', fatSource: 'sauce', soupOil: 'thick', bowlDiameterCm: 18,
        weight: w, weightLow: w, weightHigh: w, proteinPer100g: 1, carbsPer100g: 2, fatPer100g: 5
      });
      assert.ok(soup.src.soupOilG <= w * 0.35 + 1e-9, `w=${w}: soupOilG ${soup.src.soupOilG} > 35%`);
      assert.ok(soup.f <= w * 0.95 + 1e-9, `w=${w}: fat ${soup.f} > 95%`);
      assert.ok(soup.src.fatRange[1] <= w * 0.95 + 1e-9, `w=${w}: fatRange[1] ${soup.src.fatRange[1]} > 95%`);
    }
    const extreme = plain(fn('nutrientsAt')({ p: 10, c: 10, f: 80 }, 60, 100, 50, 20));
    assert.ok(extreme.f <= 95 + 1e-9);
  });

  test('40. resolveLabelKcal preserves high-fiber soy milk (400ml, 155 kcal), scales linearly at 50% (78 kcal), flags out-of-range', () => {
    const soy = one({
      name: '無糖高纖豆漿', fromLabel: true, weight: 400, weightLow: 400, weightHigh: 400,
      proteinPer100g: 3.4, carbsPer100g: 5.5, fatPer100g: 1.6, labelKcal: 155, foodType: 'other'
    });
    assert.equal(soy.weight, 400);
    near(soy.p, 13.6, 0.05);
    assert.equal(soy.cal, 155);
    assert.equal(soy.src.labelKcal, 155);
    assert.equal(soy.src.uncertain, false);

    const editable = fn('toEditableItem')(soy);
    const half = plain(fn('itemNutrients')(editable, 0.5));
    assert.equal(half.cal, 78);
    near(half.p, 6.8, 0.05);

    const badLow = one({
      name: '高纖飲', fromLabel: true, weight: 400, weightLow: 400, weightHigh: 400,
      proteinPer100g: 3.4, carbsPer100g: 5.5, fatPer100g: 1.6, labelKcal: 100, foodType: 'other'
    });
    assert.equal(badLow.cal, 200);
    assert.equal(badLow.src.uncertain, true);
    assert.deepEqual(badLow.src.labelKcalMismatch, { printed: 100, atwater: 200 });
    assert.match(fn('itemSourceText')(badLow.src), /100.*200/);
  });

  test('41. scaleToPackage skips fromLabel items (2-package meal & high-fiber) and scales composite toppings/coatings preserving fatRange', () => {
    const twoPkg = combine([
      mkPreciseItem({ name: '無糖高纖豆漿', fromLabel: true, inPackage: true, weight: 400, weightLow: 400, weightHigh: 400, proteinPer100g: 3.4, carbsPer100g: 5.5, fatPer100g: 1.6, labelKcal: 155 }),
      mkPreciseItem({ name: '全麥麵包', fromLabel: true, inPackage: true, weight: 100, weightLow: 100, weightHigh: 100, proteinPer100g: 10, carbsPer100g: 45, fatPer100g: 4, labelKcal: 256 })
    ]);
    assert.deepEqual(plain(fn('scaleToPackage')(twoPkg, 350)).map(x => [x.weight, x.cal]), [[400, 155], [100, 256]]);

    // Composite packaged fried dish + conventional topping: scales proportionally with valid fatRange
    const comp = combine([
      mkPreciseItem({ name: '超商麻醬涼麵', inPackage: true, storePackaging: true, foodType: 'starch',
        weight: 260, weightLow: 240, weightHigh: 280, proteinPer100g: 5, carbsPer100g: 28, fatPer100g: 2 }),
      mkPreciseItem({ name: '超商便當炸排骨', inPackage: true, storePackaging: true, method: 'deepfry_breaded', foodType: 'meat',
        weight: 100, weightLow: 90, weightHigh: 110, proteinPer100g: 22, carbsPer100g: 8, fatPer100g: 6 })
    ], { methodSets: [['plain', 'deepfry_breaded'], ['plain', 'deepfry_breaded']] });
    const origSum = comp.reduce((s, x) => s + x.cal, 0);
    const targetKcal = Math.round(origSum * 1.2);
    const scaled = plain(fn('scaleToPackage')(comp, targetKcal));
    near(scaled.reduce((s, x) => s + x.cal, 0), targetKcal, 2);
    for (const it of scaled) {
      assert.ok(it.src.fatRange[0] <= it.f + 0.1 && it.src.fatRange[1] >= it.f - 0.1, `${it.name} fatRange must bracket scaled fat`);
    }
  });

  test('42. resolveItemWeight 3000g cap, Stage 2 >=2.0x and >3x disagreement flags + localized text, and fromLabel clamped uncertain', () => {
    const capped = one({ name: '巨無霸鍋', weight: 4500, weightLow: 4000, weightHigh: 5000, foodType: 'mixed' });
    assert.equal(capped.weight, 3000);
    assert.equal(capped.src.weightCapped, true);
    assert.equal(capped.src.uncertain, true);

    const d2 = one({ name: '烤雞腿', weight: 100, weightLow: 80, weightHigh: 120 }, { weightSets: [[210]] });
    const d4 = one({ name: '烤雞腿', weight: 100, weightLow: 80, weightHigh: 120 }, { weightSets: [[350]] });
    for (const r of [d2, d4]) {
      assert.equal(r.src.weightDisagreed, true);
      assert.equal(r.src.uncertain, true);
      assert.match(fn('itemSourceText')(r.src), /份量估計落差較大/);
    }
    assert.deepEqual(d4.src.estimates, [100]);

    const enApp = loadApp({ storage: { nutrilens_lang_v1: 'en' } });
    assert.match(enApp.get('itemSourceText')(d2.src), /estimates differed widely/i);

    const lblOver = one({
      name: '錯讀標示餅乾', fromLabel: true, weight: 50, weightLow: 50, weightHigh: 50,
      proteinPer100g: 40, carbsPer100g: 50, fatPer100g: 30, foodType: 'starch'
    });
    assert.ok((lblOver.p + lblOver.c + lblOver.f) / 0.5 <= 100.0 + 1e-9);
    assert.equal(lblOver.src.uncertain, true);
  });

  test('43. PRECISE_TASK.summarize records lk in perfLog diagnostics when labelKcal > 0', () => {
    const sum = plain(fn('PRECISE_TASK').summarize({
      responseChars: 200, packageKcal: 0,
      rawItems: [
        mkPreciseItem({ name: '豆漿', fromLabel: true, labelKcal: 155 }),
        mkPreciseItem({ name: '雞胸', fromLabel: false, labelKcal: 0 })
      ]
    }));
    assert.equal(sum.items[0].lk, 155);
    assert.equal('lk' in sum.items[1], false);
  });
});
