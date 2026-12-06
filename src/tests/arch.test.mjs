/**
 * Architecture tests for Task 12 modularization:
 *  - src/scripts.json ordered module contract
 *  - photoHooks / registerPhotoHooks safe no-op fallback & registration
 *  - combinePrecise decomposed pure helpers (resolveItemWeight, resolveFoodAndMethod,
 *    resolveOilAndCoating, applyConventionsAndLedger)
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { loadApp, plain, SCRIPTS } from './load.mjs';

describe('Task 12: scripts.json & photoHooks decoupling', () => {
  test('photoHooks provides safe no-op defaults when photos.js is not loaded', async () => {
    const withoutPhotos = SCRIPTS.filter(f => f !== 'js/photos.js');
    assert.equal(withoutPhotos.length, SCRIPTS.length - 1);
    const app = loadApp({ scripts: withoutPhotos });
    assert.equal(app.run('typeof photos'), 'undefined', 'photos must not exist when photos.js is omitted');

    const hooks = app.get('photoHooks');
    await hooks.saveForJob({ id: 'j1' }, ['data:image/jpeg;base64,AA==']);
    assert.deepEqual(plain(await hooks.getForJob('j1')), []);
    await hooks.decorate(null);
    await hooks.prune();
    assert.deepEqual(plain(await hooks.exportFor(['j1'])), []);
    await hooks.importList([]);
    hooks.scheduleCloudSync();
    await hooks.clear();
    await hooks.renderSettings();

    // Non-photos storage/app flows work safely without photos.js loaded
    assert.equal(app.get('db').saveMeals([]), true);
  });

  test('registerPhotoHooks supports partial registration, dynamic provider delegation and ignores invalid input', async () => {
    const withoutPhotos = SCRIPTS.filter(f => f !== 'js/photos.js');
    const app = loadApp({ scripts: withoutPhotos });
    const register = app.get('registerPhotoHooks');
    const hooks = app.get('photoHooks');

    // Invalid inputs are ignored safely
    register(null);
    register('invalid');

    const calls = [];
    const provider = {
      scheduleCloudSync() { calls.push('sync1'); },
      async getForJob(id) { calls.push(`get:${id}`); return ['data:image/jpeg;base64,OK']; }
    };
    register(provider);

    hooks.scheduleCloudSync();
    assert.deepEqual(plain(await hooks.getForJob('job-9')), ['data:image/jpeg;base64,OK']);
    // Unregistered keys retain safe defaults
    assert.deepEqual(plain(await hooks.exportFor(['job-9'])), []);

    // Dynamic delegation: mutating a method on the registered provider takes effect immediately
    provider.scheduleCloudSync = () => { calls.push('sync2'); };
    hooks.scheduleCloudSync();
    assert.deepEqual(calls, ['sync1', 'get:job-9', 'sync2']);
  });

  test('photos.js automatically registers itself through registerPhotoHooks on load', () => {
    const app = loadApp();
    let synced = 0;
    app.get('photos').scheduleCloudSync = () => { synced++; };
    app.get('photoHooks').scheduleCloudSync();
    assert.equal(synced, 1, 'photoHooks.scheduleCloudSync must delegate to photos.scheduleCloudSync');
  });
});

describe('Task 12: combinePrecise decomposed pure helpers', () => {
  const app = loadApp();
  const resolveItemWeight = app.get('resolveItemWeight');
  const resolveFoodAndMethod = app.get('resolveFoodAndMethod');
  const resolveOilAndCoating = app.get('resolveOilAndCoating');
  const applyConventionsAndLedger = app.get('applyConventionsAndLedger');
  const parseNote = app.get('parseNote');
  const noteSegmentFor = app.get('noteSegmentFor');

  test('resolveItemWeight locks fromLabel weights, takes outlier-filtered median, and anchors countable eggs', () => {
    const locked = plain(resolveItemWeight(
      { name: '鮮奶', fromLabel: true, weight: 290, weightLow: 250, weightHigh: 320 },
      { index: 0, weightSets: [[200], [350]] }
    ));
    assert.equal(locked.weight, 290);
    assert.equal(locked.low, 290);
    assert.equal(locked.high, 290);
    assert.deepEqual(locked.estimates, [290]);

    const med = plain(resolveItemWeight(
      { name: '白吐司', fromLabel: false, weight: 85, weightLow: 70, weightHigh: 100 },
      { index: 0, weightSets: [[60], [60], [999]] }
    ));
    assert.equal(med.weight, 60, '999 outlier rejected (> 3x main), median of [85, 60, 60] is 60');
    assert.deepEqual(med.estimates, [85, 60, 60]);

    const eggs = plain(resolveItemWeight(
      { name: '水煮蛋 2 顆', fromLabel: false, weight: 90, count: 2 },
      { index: 0 }
    ));
    assert.equal(eggs.weight, 110);
    assert.equal(eggs.low, 100);
    assert.equal(eggs.high, 120);
  });

  test('resolveFoodAndMethod matches FOOD_TABLE, applies note no-oil override, and splits partial rowOil', () => {
    const note = parseNote('高麗菜沒放油');
    const seg = noteSegmentFor('炒高麗菜', note, 'veg');
    const noOilRes = plain(resolveFoodAndMethod(
      { name: '炒高麗菜', foodKey: '高麗菜（炒）', method: 'stirfry', foodType: 'veg', proteinPer100g: 1, carbsPer100g: 5, fatPer100g: 0.2 },
      { index: 0, context: 'home', seg, parsedNote: note }
    ));
    assert.equal(noOilRes.noOil, true);
    assert.equal(noOilRes.addOil, false);
    assert.equal(noOilRes.food.key, '高麗菜（燙）', 'noOil switches paired cooked row back to plain pair');

    const splitRes = plain(resolveFoodAndMethod(
      { name: '炒高麗菜', foodKey: '高麗菜（炒）', method: 'stirfry', foodType: 'veg', proteinPer100g: 1, carbsPer100g: 5, fatPer100g: 0.2 },
      { index: 0, context: 'store', methodSets: [['plain'], ['stirfry']] }
    ));
    assert.equal(splitRes.food.key, '高麗菜（燙）');
    assert.ok(splitRes.rowOil && splitRes.rowOil.share > 0 && splitRes.rowOil.share < 1, 'split votes yield partial rowOil');
  });

  test('resolveOilAndCoating adds MEXT coating carbs for breaded deep-fried plain rows and applies #29 guard', () => {
    const rawPork = {
      name: '炸豬排', foodKey: '豬小里肌（煎／烤）', method: 'deepfry_breaded', foodType: 'meat',
      proteinPer100g: 22, carbsPer100g: 0, fatPer100g: 6, oilSheen: 'light'
    };
    const foodInfo = resolveFoodAndMethod(rawPork, { index: 0, context: 'store' });
    const oilInfo = plain(resolveOilAndCoating(rawPork, foodInfo, {
      index: 0, name: rawPork.name, names: [rawPork.name], context: 'store',
      weightInfo: { low: 120, weight: 150, high: 180 }
    }));
    assert.ok(oilInfo.oil.mid > 0, 'breaded deep-fried pork loin adds frying oil');
    assert.equal(oilInfo.coatCPer100, 12, 'plain FOOD_TABLE base row gets MEXT deepfry_breaded coating starch carbs');

    // #29 guard: lean meat whose model fat already includes stir-fry oil (12 > meat_lean 9.1 bound) does not double-count oil
    const rawLean = {
      name: '蒜炒雞胸', foodKey: '', method: 'stirfry', foodType: 'meat',
      proteinPer100g: 28, carbsPer100g: 0, fatPer100g: 12, oilSheen: 'light'
    };
    const leanFood = resolveFoodAndMethod(rawLean, { index: 0, context: 'store' });
    const leanOil = plain(resolveOilAndCoating(rawLean, leanFood, {
      index: 0, name: rawLean.name, names: [rawLean.name], context: 'store',
      weightInfo: { low: 90, weight: 100, high: 110 }
    }));
    assert.equal(leanOil.oilInModel, true);
    assert.equal(leanOil.oil.mid, 0);
  });

  test('applyConventionsAndLedger builds fat ledger and respects conventions flag', () => {
    const rawSandwich = {
      name: '烤牛肉三明治', foodKey: '', method: 'plain', foodType: 'mixed',
      weight: 160, weightLow: 140, weightHigh: 180,
      proteinPer100g: 10, carbsPer100g: 30, fatPer100g: 6,
      storePackaging: true, diningSetting: 'store'
    };
    const parsedNote = parseNote('');
    const weightInfo = resolveItemWeight(rawSandwich, { index: 0 });
    const foodInfo = resolveFoodAndMethod(rawSandwich, { index: 0, context: 'store', parsedNote });
    const oilInfo = resolveOilAndCoating(rawSandwich, foodInfo, {
      index: 0, name: rawSandwich.name, names: [rawSandwich.name], context: 'store', parsedNote, weightInfo
    });

    const withConv = plain(applyConventionsAndLedger(rawSandwich, {
      index: 0, name: rawSandwich.name, names: [rawSandwich.name], context: 'store', parsedNote, weightInfo, foodInfo, oilInfo, conventions: true
    }));
    const noConv = plain(applyConventionsAndLedger(rawSandwich, {
      index: 0, name: rawSandwich.name, names: [rawSandwich.name], context: 'store', parsedNote, weightInfo, foodInfo, oilInfo, conventions: false
    }));

    assert.equal(noConv.length, 1, 'conventions: false omits conventional toppings');
    assert.ok(withConv.length >= 2, 'store sandwich appends conventional mayo topping');
    assert.equal(withConv[1].src.kind, 'convention');
    const led = noConv[0].src.ledger;
    assert.ok(led.A >= 0 && led.B >= 0 && led.C >= 0 && led.D >= 0);
    assert.ok(noConv[0].src.fatRange[0] <= noConv[0].f && noConv[0].src.fatRange[1] >= noConv[0].f);
  });
});
