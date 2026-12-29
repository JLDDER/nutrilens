/**
 * Meal & favorite editor, food search, refine, banquet compact accordion, merge Undo, and v17.4 UX polish tests.
 * Loaded as the browser loads src/scripts.json (see load.mjs); zero network calls.
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadApp, plain } from './load.mjs';
import { makePhase1Dom, near, rawItem } from './dom-fixture.mjs';

const app = loadApp();
const fn = name => app.get(name);

describe('Phase 3 Review Fixes — C1, I1-I4 & M6-M9', () => {
  test('C1: serializeRefineItems uses src.basePer100 (zero double-oil on 三杯雞 & 番茄炒蛋蓋料) and switches to plain on macroEdited', () => {
    const a = loadApp();
    const combine = a.get('combinePrecise');
    const toEdit = a.get('toEditableItem');
    const serialize = a.get('serializeRefineItems');
    const rawMeal = [
      { name: '三杯雞', weight: 200, weightLow: 180, weightHigh: 220, foodKey: '', method: 'stirfry', foodType: 'mixed',
        proteinPer100g: 16, carbsPer100g: 6, fatPer100g: 8 },
      { name: '番茄炒蛋蓋料', weight: 200, weightLow: 180, weightHigh: 220, foodKey: '', method: 'stirfry', foodType: 'mixed',
        proteinPer100g: 7, carbsPer100g: 5, fatPer100g: 6 },
      { name: '白飯', weight: 200, weightLow: 180, weightHigh: 220, foodKey: '白飯', method: 'plain', foodType: 'starch',
        proteinPer100g: 2.7, carbsPer100g: 37, fatPer100g: 0.3 }
    ];
    const pass1 = plain(combine(rawMeal, { note: '' }));
    assert.deepEqual(pass1[0].src.basePer100, { p: 16, c: 6, f: 8 });
    assert.deepEqual(pass1[1].src.basePer100, { p: 7, c: 5, f: 6 });

    // scaleToPackage and toEditableItem preserve src.basePer100 untouched
    const pkgScaled = plain(a.get('scaleToPackage')(combine([
      { ...rawMeal[0], inPackage: true }
    ], { note: '' }), 500));
    assert.deepEqual(pkgScaled[0].src.basePer100, { p: 16, c: 6, f: 8 });

    // Round-trip 1 & 2: untouched 三杯雞 and 番茄炒蛋蓋料 echo serialized p/c/f + method while rice halves
    let current = pass1.map(it => toEdit(it));
    for (let round = 0; round < 2; round++) {
      const ser = plain(serialize(current));
      assert.equal(ser[0].method, 'stirfry');
      assert.equal(ser[0].f, 8);
      assert.equal(ser[1].method, 'stirfry');
      assert.equal(ser[1].f, 6);
      const nextRaw = ser.map((s, idx) => ({
        name: s.name, weight: idx === 2 ? 100 : s.weight, weightLow: idx === 2 ? 90 : s.weight,
        weightHigh: idx === 2 ? 110 : s.weight, foodKey: s.foodKey || '', method: s.method,
        foodType: idx === 2 ? 'starch' : 'mixed',
        proteinPer100g: s.p, carbsPer100g: s.c, fatPer100g: s.f
      }));
      const refined = plain(combine(nextRaw, { note: '白飯只吃一半' }));
      assert.equal(refined[0].f, pass1[0].f, `round ${round + 1}: 三杯雞 fat must stay identical`);
      assert.equal(refined[0].cal, pass1[0].cal, `round ${round + 1}: 三杯雞 cal must stay identical`);
      assert.equal(refined[1].f, pass1[1].f, `round ${round + 1}: 番茄炒蛋蓋料 fat must stay identical`);
      assert.equal(refined[1].cal, pass1[1].cal, `round ${round + 1}: 番茄炒蛋蓋料 cal must stay identical`);
      current = refined.map(it => toEdit(it));
    }

    // Manual macro edit via onItemInput marks macroEdited=true -> serialize emits final density with method:'plain'
    a.run('renderAnalysisTotals = () => {}; state.portion = 1;');
    a.get('state').analysis = { name: 'test', dirty: false, items: pass1.map(it => toEdit(it)) };
    const fakeEl = { dataset: { item: 'f' }, value: '30', closest: () => ({ dataset: { idx: '0' } }) };
    a.get('onItemInput')(fakeEl);
    assert.equal(a.get('state').analysis.items[0].macroEdited, true);
    const editedSer = plain(serialize(a.get('state').analysis.items));
    assert.equal(editedSer[0].method, 'plain', 'macroEdited item must serialize with method: plain');
    assert.equal(editedSer[0].f, 15, 'macroEdited item must emit user-edited per-100g fat (30g / 200g)');
    // Items lacking basePer100 also serialize with method:'plain' (never double-oil legacy/standard items)
    const legacySer = plain(serialize([{ name: '炒菜', weight: 100, d: { p: 0.02, c: 0.05, f: 0.08 }, src: { method: 'stirfry' } }]));
    assert.equal(legacySer[0].method, 'plain');
  });

  test('I1: runRefineAnalysis reloads all photos via photoHooks.getForJob when persistJobs truncated images to 1 preview', async () => {
    const { app: a, body, mkEl } = makePhase1Dom({
      storage: {
        nutrilens_apikey_v1: 'PAID-KEY',
        nutrilens_apimodel_v1: 'auto',
        nutrilens_search_off_until_v1: String(Date.now() + 3600e3)
      }
    });
    a.get('keyTierCache').set('PAID-KEY', { tier: 'paid', freeFlash: 'gemini-3.8-flash' });
    const refineInput = mkEl('input', { id: 'refineInput', value: '白飯減半' });
    const resMealName = mkEl('input', { id: 'resMealName', value: '便當' });
    body.append(refineInput, resMealName);
    let getCalls = 0, sentInlineCounts = [];
    a.ctx.__getForJob = async () => {
      getCalls++;
      return ['data:image/jpeg;base64,P0', 'data:image/jpeg;base64,P1', 'data:image/jpeg;base64,P2'];
    };
    a.run(`
      renderAnalysis = () => {}; renderRefineState = () => {}; toast = () => {};
      registerPhotoHooks({ getForJob: id => globalThis.__getForJob(id) });
      state.portion = 1;
      state.analysis = {
        name: '便當', reasoning: '', summary: '', angleCount: 3, refCount: 0,
        modelUsed: 'gemini-4-neon', meta: {}, totalMs: 1000, isDemo: false, precise: true,
        jobId: 'job-3p', date: '2026-12-07', time: '12:00', mealType: 'lunch', dirty: false, refining: false,
        images: ['data:image/jpeg;base64,P0'], slots: [0, 1, 2], note: '', refs: [], hasNutritionLabel: true,
        baseItems: [], items: [toEditableItem({ name: '白飯', weight: 200, cal: 320, p: 5.4, c: 74, f: 0.6 })]
      };
    `);
    a.setFetch(async (_url, init) => {
      const parts = JSON.parse(init.body).contents[0].parts;
      sentInlineCounts.push(parts.filter(p => p.inline_data).length);
      return {
        ok: true, status: 200, headers: new Headers(),
        async text() {
          return JSON.stringify({
            candidates: [{ content: { parts: [{ text: JSON.stringify({
              name: '便當', reasoning: '白飯減半', packageKcal: 0,
              items: [{ name: '白飯', weight: 100, weightLow: 90, weightHigh: 110, foodKey: '白飯', method: 'plain',
                foodType: 'starch', proteinPer100g: 2.7, carbsPer100g: 37, fatPer100g: 0.3 }]
            }) }] }, finishReason: 'STOP' }],
            usageMetadata: { promptTokenCount: 50, candidatesTokenCount: 40, thoughtsTokenCount: 5 }
          });
        }
      };
    });
    await a.get('runRefineAnalysis')();
    assert.equal(getCalls, 1, 'must reload full 3-photo set when a.images.length (1) < expectedPhotos (3)');
    assert.equal(sentInlineCounts[0], 3, 'all 3 photos must be sent to refine');
    assert.equal(a.get('state').analysis.images.length, 3);
    // Second refinement already has all 3 photos -> no redundant IDB lookup
    refineInput.value = '再少一點';
    await a.get('runRefineAnalysis')();
    assert.equal(getCalls, 1, 'second refine must reuse loaded 3 photos without extra IDB fetch');
    assert.equal(sentInlineCounts[1], 3);
  });

  test('I2: serializeRefineItems scales labelKcal proportionally when a fromLabel item is resized', () => {
    const a = loadApp();
    const [soy] = plain(a.get('combinePrecise')([{
      name: '無糖高纖豆漿', fromLabel: true, weight: 400, weightLow: 400, weightHigh: 400,
      proteinPer100g: 3.4, carbsPer100g: 5.5, fatPer100g: 1.6, labelKcal: 155, foodType: 'other'
    }], {}));
    const ed = a.get('toEditableItem')(soy);
    const serAt = w => plain(a.get('serializeRefineItems')([{ ...ed, weight: w }]))[0];
    assert.equal(serAt(400).labelKcal, 155);
    assert.equal(serAt(200).labelKcal, 78);
    assert.equal(serAt(360).labelKcal, 140);
    assert.equal(serAt(0).labelKcal, undefined);
    // Fallback when density `d` is absent uses rounded item.cal
    const noDensity = plain(a.get('serializeRefineItems')([{ name: '豆漿', weight: 200, cal: 78, fromLabel: true, labelKcal: 155 }]))[0];
    assert.equal(noDensity.labelKcal, 78);
  });

  test('I3 & I4: #mealModal keeps baseItems in one 100% scalePct frame on multi-keystroke edits and resets dirtyGuard on 100->50->100%', () => {
    const { app: a, body, mkEl } = makePhase1Dom();
    const ids = ['mealModalTitleText', 'mealEditHintText', 'editMealName', 'editMealDate', 'editMealTime',
      'editScopeWrap', 'scopeFav', 'scopeTwins', 'scopeFavRow', 'scopeTwinsRow', 'scopeFavText', 'scopeTwinsText',
      'editItemsBody', 'editTotals', 'editPortionPctText', 'editFoodSearch', 'editFoodResults'];
    const els = Object.fromEntries(ids.map(id => [id, mkEl(id.startsWith('scope') && !id.endsWith('Row') && !id.endsWith('Text') ? 'input' : 'div', { id })]));
    body.append(...Object.values(els));
    a.run(`
      modal.open = () => {}; modal.close = () => {};
      db.saveMeals([{
        id: 'm-edit', date: '2026-12-07', time: '12:00', name: '午餐', cal: 460, p: 36, c: 74, f: 4,
        items: [
          { name: '白飯', weight: 200, cal: 320, p: 5, c: 74, f: 1 },
          { name: '雞胸', weight: 100, cal: 140, p: 31, c: 0, f: 3 }
        ]
      }]);
      db.saveFavs([{
        id: 'f-edit', name: '常用餐', cal: 460, p: 36, c: 74, f: 4,
        items: [{ name: '白飯', weight: 200, cal: 320, p: 5, c: 74, f: 1 }]
      }]);
    `);
    a.get('openMealEditor')('m-edit');
    assert.equal(a.get('dirtyGuard').isDirty('mealModal'), false, 'freshly opened mealModal must be clean');
    assert.equal(a.get('state').editing.scalePct, 100);

    // I4: 100% -> 50% -> 100% cleanly reverts dirtyGuard to false
    a.get('applyEditPortionPreset')(50);
    assert.equal(a.get('dirtyGuard').isDirty('mealModal'), true);
    assert.deepEqual(plain(a.get('state').editing.items).map(x => x.weight), [100, 50]);
    a.get('applyEditPortionPreset')(100);
    assert.equal(a.get('dirtyGuard').isDirty('mealModal'), false, '100% -> 50% -> 100% must clear dirtyGuard');
    assert.deepEqual(plain(a.get('state').editing.items).map(x => x.weight), [200, 100]);

    // I4: meal name change & revert clears dirtyGuard
    els.editMealName.value = '午餐改名';
    a.get('INPUT_HANDLERS').editMealName();
    assert.equal(a.get('dirtyGuard').isDirty('mealModal'), true);
    els.editMealName.value = '午餐';
    a.get('INPUT_HANDLERS').editMealName();
    assert.equal(a.get('dirtyGuard').isDirty('mealModal'), false, 'reverting meal name must clear dirtyGuard');

    // I3: 50% preset -> type "8" then "85" on item 1 -> click 50% again must stay [100, 85] (not [100, 43])
    a.get('applyEditPortionPreset')(50);
    const makeRowMock = idx => {
      const inputs = { cal: { value: '' }, p: { value: '' }, c: { value: '' }, f: { value: '' } };
      return {
        dataset: { idx: String(idx) },
        querySelector: sel => inputs[sel.match(/data-edit="(\w+)"/)?.[1]] || { value: '' }
      };
    };
    const row1 = makeRowMock(1);
    a.get('onEditInput')({ dataset: { edit: 'weight' }, value: '8', closest: () => row1 });
    assert.equal(a.get('state').editing.scalePct, 50, 'scalePct must stay 50 after first keystroke');
    assert.equal(a.get('state').editing.portionPct, null);
    a.get('onEditInput')({ dataset: { edit: 'weight' }, value: '85', closest: () => row1 });
    assert.equal(a.get('state').editing.scalePct, 50, 'scalePct must stay 50 after second keystroke');
    assert.equal(a.get('state').editing.baseItems[1].weight, 170);
    a.get('applyEditPortionPreset')(50);
    assert.deepEqual(plain(a.get('state').editing.items).map(x => x.weight), [100, 85],
      're-clicking 50% after typing 8 -> 85 must produce [100, 85], not [100, 43]');

    // I4: favorite editor baseline resets cleanly & reverts 100% -> 50% -> 100%
    a.get('openFavoriteEditor')(0);
    assert.equal(a.get('dirtyGuard').isDirty('mealModal'), false);
    a.get('applyEditPortionPreset')(50);
    assert.equal(a.get('dirtyGuard').isDirty('mealModal'), true);
    a.get('applyEditPortionPreset')(100);
    assert.equal(a.get('dirtyGuard').isDirty('mealModal'), false);
  });

  test('M6-M9: en foodSearchPh Chinese examples, fullwidth searchNorm, #resDiagRow meta guard, and panfry_tofu 豆乾', () => {
    const { app: a, body, mkEl } = makePhase1Dom();
    // M6
    assert.match(a.get('I18N').en.foodSearchPh, /豆乾.*無糖優格.*鮭魚/);
    // M7
    assert.equal(a.get('searchNorm')('１００％'), a.get('searchNorm')('100%'));
    assert.ok(plain(a.get('searchFoods')('１小匙')).some(r => r.key.includes('1 小匙')));
    // M9
    assert.equal(a.get('subMethod')('panfry', { name: '鐵板豆乾', foodType: 'other' }), 'panfry_tofu');
    // M8: #resDiagRow hidden when a.meta is null (e.g. fromSuggest) even with perfLog populated
    const ids = ['analysisResultBox', 'resMealName', 'resBadge', 'resReasoning', 'resMeta', 'resDiagRow',
      'resTableBody', 'firstResultHint', 'resRange', 'resTotalCal', 'resTotalP', 'resTotalC', 'resTotalF'];
    const els = Object.fromEntries(ids.map(id => [id, mkEl('div', { id })]));
    body.append(...Object.values(els));
    a.get('db').recordPerf({ id: 'old-scan', mode: 'api', outcome: 'ok' });
    a.get('state').analysis = {
      name: '建議餐', reasoning: 'ok', isDemo: false, fromSuggest: true, meta: null, dirty: false,
      items: [a.get('toEditableItem')({ name: '白飯', weight: 100, cal: 160, p: 3, c: 37, f: 0.3 })]
    };
    a.get('renderAnalysis')();
    assert.equal(els.resDiagRow.classList.contains('hidden'), true, 'fromSuggest with meta:null must hide #resDiagRow');
    a.get('state').analysis.meta = { ms: 1000, thoughts: 10, prompt: 100 };
    a.get('renderAnalysis')();
    assert.equal(els.resDiagRow.classList.contains('hidden'), false, 'real scan with meta & perfLog must show #resDiagRow');
  });
});

describe('v16 QA Fixes — 13 findings regression tests', () => {
  test('QA #1: weeklySummary excludes demo:true meals from 7-day averages and weekly budget', () => {
    const ws = fn('weeklySummary');
    const goals = () => ({ cal: 2000, p: 140, c: 210, f: 60 });
    const meals = [
      { date: '2026-12-07', cal: 1800, p: 130, c: 190, f: 55 },
      { date: '2026-12-08', cal: 2500, p: 90, c: 300, f: 90, demo: true },
      { date: '2026-12-09', cal: 2200, p: 150, c: 220, f: 65, demo: true }
    ];
    const sum = plain(ws(meals, goals, '2026-12-09'));
    assert.equal(sum.daysLogged, 1);
    assert.equal(sum.avgCal, 1800);
    assert.equal(sum.avgP, 130);
    assert.equal(sum.weekLoggedDays, 1);
    assert.equal(sum.weekEatenCal, 1800);
    assert.equal(sum.weekRemainingBudget, 12200);

    const demoOnly = plain(ws(meals.filter(m => m.demo), goals, '2026-12-09'));
    assert.equal(demoOnly.daysLogged, 0);
    assert.equal(demoOnly.avgCal, 0);
    assert.equal(demoOnly.weekLoggedDays, 0);
    assert.equal(demoOnly.weekEatenCal, 0);
  });

  test('QA #2 & #5: onCalcOptCommit rejects/reverts invalid values without clamping; goalModal mode round-trips keep initial deficit/protein', () => {
    const { app: a, body, mkEl } = makePhase1Dom({ storage: { nutrilens_lang_v1: 'zh' } });
    a.run('renderCalc = () => {}; modal.open = () => {}; modal.close = () => {};');
    a.run('globalThis.__qaToasts = []; toast = (m, type = "success") => { globalThis.__qaToasts.push({ m, type }); };');
    a.get('db').saveCalcProfile({
      ...a.get('DEFAULT_CALC'), deficit: 20, protein_g_kg: 1.8, goalMode: 'lose', bodyFatPct: null, targetWeight: 68, adaptiveTdee: 2200
    });
    a.get('openGoalModal')();

    // QA #2: 99% bodyFatPct must NOT clamp to 60%; reverts to '' and shows localized range toast without clearing adaptiveTdee
    const bfInp = mkEl('input', { id: 'calc-bodyFatPct', dataset: { calcOpt: 'bodyFatPct' }, value: '99' });
    bfInp.classList.add('invalid'); bfInp.setAttribute('aria-invalid', 'true');
    a.get('onCalcOptCommit')(bfInp);
    assert.equal(a.get('state').calcDraft.bodyFatPct, null, '99% must NOT clamp to 60%');
    assert.equal(bfInp.value, '');
    assert.equal(bfInp.getAttribute('aria-invalid'), null);
    assert.equal(bfInp.classList.contains('invalid'), false);
    assert.equal(a.get('state').calcDraft.adaptiveTdee, 2200, 'rejected invalid bodyFatPct must not clear adaptiveTdee');
    assert.equal(a.get('dirtyGuard').isDirty('goalModal'), false);
    assert.match(plain(a.get('globalThis.__qaToasts')).at(-1).m, /5–60/);

    // 999 kg targetWeight must NOT clamp to 250; reverts to previous valid '68'
    const twInp = mkEl('input', { id: 'calc-targetWeight', dataset: { calcOpt: 'targetWeight' }, value: '999' });
    twInp.setAttribute('aria-invalid', 'true');
    a.get('onCalcOptCommit')(twInp);
    assert.equal(a.get('state').calcDraft.targetWeight, 68, '999 kg must NOT clamp to 250 kg');
    assert.equal(twInp.value, '68');
    assert.equal(twInp.getAttribute('aria-invalid'), null);
    assert.match(plain(a.get('globalThis.__qaToasts')).at(-1).m, /25–250/);

    // QA #5: recommended -> custom -> recommended keeps sliders untouched and stays clean; slider edits derive goalMode dynamically
    a.get('applyCalcMode')('custom');
    assert.equal(a.get('dirtyGuard').isDirty('goalModal'), true);
    a.get('applyCalcMode')('recommended');
    assert.equal(a.get('state').calcDraft.deficit, 20);
    assert.equal(a.get('state').calcDraft.protein_g_kg, 1.8);
    assert.equal(a.get('state').calcDraft.goalMode, 'lose');
    assert.equal(a.get('dirtyGuard').isDirty('goalModal'), false, 'recommended -> custom -> recommended must stay clean');

    // Moving deficit & protein sliders updates derived goalMode dynamically (lose / recomp / maintain / gain)
    const defEl = mkEl('input', { id: 'calc-num-deficit', type: 'text', dataset: { calc: 'deficit' }, value: '0' });
    const proEl = mkEl('input', { id: 'calc-num-protein_g_kg', type: 'text', dataset: { calc: 'protein_g_kg' }, value: '1.6' });
    body.append(defEl, proEl);
    a.get('onCalcInput')(defEl);
    assert.equal(a.get('state').calcDraft.goalMode, 'recomp', 'deficit 0 + protein 1.8 derives recomp');
    a.get('onCalcInput')(proEl);
    assert.equal(a.get('state').calcDraft.goalMode, 'maintain', 'deficit 0 + protein 1.6 derives maintain');
    defEl.value = '-10';
    a.get('onCalcInput')(defEl);
    assert.equal(a.get('state').calcDraft.goalMode, 'gain', 'negative deficit derives gain');
  });

  test('QA #4 & #7: Escape strictly closes active top layer, menu/modal open dismisses food search, and combobox supports ARIA + ArrowDown/Up', () => {
    const docListeners = new Map();
    let activeEl = null;
    const mk = (tag = 'div', opts = {}) => {
      const classes = new Set(opts.classes || []);
      const attrs = new Map();
      const el = {
        tagName: tag.toUpperCase(), id: opts.id || '', value: opts.value ?? '', textContent: '', innerHTML: '',
        disabled: false, dataset: { ...(opts.dataset || {}) }, children: [], parentNode: null, style: {},
        classList: {
          add: (...cs) => cs.forEach(c => classes.add(c)),
          remove: (...cs) => cs.forEach(c => classes.delete(c)),
          toggle: (c, f) => (f === undefined ? (classes.has(c) ? (classes.delete(c), false) : (classes.add(c), true))
            : (f ? (classes.add(c), true) : (classes.delete(c), false))),
          contains: c => classes.has(c)
        },
        setAttribute(k, v) { attrs.set(k, String(v)); },
        getAttribute(k) { return k === 'id' ? (el.id || null) : (attrs.has(k) ? attrs.get(k) : null); },
        removeAttribute(k) { attrs.delete(k); },
        focus() { activeEl = el; },
        contains(n) { for (let c = n; c; c = c.parentNode) if (c === el) return true; return false; },
        closest(sel) {
          for (let c = el; c; c = c.parentNode) {
            if (sel.startsWith('#') && c.id === sel.slice(1)) return c;
            if (sel === '[role="option"]' && c.getAttribute('role') === 'option') return c;
          }
          return null;
        },
        append(...ns) { ns.forEach(n => { n.parentNode = el; el.children.push(n); }); return el; },
        querySelector: sel => walk(el).find(n => match(n, sel)) || null,
        querySelectorAll: sel => walk(el).filter(n => match(n, sel))
      };
      for (const [k, v] of Object.entries(opts.attrs || {})) el.setAttribute(k, v);
      return el;
    };
    const walk = (r, out = []) => { for (const c of r.children) { out.push(c); walk(c, out); } return out; };
    const match = (n, sel) => {
      if (sel === '.modal.open') return n.classList.contains('modal') && n.classList.contains('open');
      if (sel === '[role="option"]') return n.getAttribute('role') === 'option';
      if (sel === '[role="menuitem"]') return n.getAttribute('role') === 'menuitem';
      if (sel.startsWith('#')) return n.id === sel.slice(1);
      return false;
    };
    const body = mk('body');
    const menuBtn = mk('button', { id: 'menuBtn', attrs: { 'aria-expanded': 'false' } });
    const appMenuEl = mk('div', { id: 'appMenu', classes: ['hidden'], attrs: { role: 'menu' } });
    const menuItem = mk('button', { attrs: { role: 'menuitem' } });
    appMenuEl.append(menuItem);
    const resInp = mk('input', { id: 'resFoodSearch', attrs: { role: 'combobox', 'aria-expanded': 'false' } });
    const resBox = mk('div', { id: 'resFoodResults', classes: ['hidden'], attrs: { role: 'listbox' } });
    const resEmpty = mk('div', { id: 'resFoodEmpty', classes: ['hidden'], attrs: { role: 'status' } });
    const editInp = mk('input', { id: 'editFoodSearch', attrs: { role: 'combobox', 'aria-expanded': 'false' } });
    const editBox = mk('div', { id: 'editFoodResults', classes: ['hidden'], attrs: { role: 'listbox' } });
    const editEmpty = mk('div', { id: 'editFoodEmpty', classes: ['hidden'], attrs: { role: 'status' } });
    const goalModal = mk('div', { id: 'goalModal', classes: ['modal'] });
    const mealModal = mk('div', { id: 'mealModal', classes: ['modal'] });
    mealModal.append(editInp, editBox, editEmpty);
    body.append(menuBtn, appMenuEl, resInp, resBox, resEmpty, goalModal, mealModal);
    const doc = {
      body, documentElement: mk('html'), hidden: false, title: 'NutriLens AI',
      get activeElement() { return activeEl; }, set activeElement(v) { activeEl = v; },
      querySelector: sel => body.querySelector(sel), querySelectorAll: sel => body.querySelectorAll(sel),
      getElementById: id => body.querySelector('#' + id), createElement: tag => mk(tag),
      addEventListener(ev, fn) { (docListeners.get(ev) || docListeners.set(ev, []).get(ev)).push(fn); },
      removeEventListener() {},
      dispatch(ev, init = {}) {
        const e = { target: activeEl || body, key: '', preventDefault() {}, ...init };
        for (const fn of docListeners.get(ev) || []) fn(e);
      }
    };
    const a = loadApp({ globals: { document: doc, window: { scrollY: 0, scrollTo() {}, addEventListener() {}, removeEventListener() {} } } });
    a.get('bindEvents')();

    // Opening search sets aria-expanded="true"; zero match hides listbox and shows sibling role="status"
    a.get('renderFoodSearchResults')('analysis', 'zzzz_no_such_food');
    assert.equal(resBox.classList.contains('hidden'), true, 'role="listbox" must hide on 0 matches');
    assert.equal(resBox.innerHTML, '');
    assert.equal(resEmpty.classList.contains('hidden'), false, 'sibling #resFoodEmpty status must show on 0 matches');
    assert.equal(resInp.getAttribute('aria-expanded'), 'false');

    a.get('renderFoodSearchResults')('analysis', '鮭魚');
    assert.equal(resBox.classList.contains('hidden'), false);
    assert.equal(resEmpty.classList.contains('hidden'), true);
    assert.equal(resInp.getAttribute('aria-expanded'), 'true');
    assert.match(resBox.innerHTML, /role="option"[^>]*aria-selected="false"/);

    // ArrowDown / ArrowUp moves focus cleanly between input and [role="option"] buttons
    const opt1 = mk('button', { attrs: { role: 'option', 'aria-selected': 'false' } });
    const opt2 = mk('button', { attrs: { role: 'option', 'aria-selected': 'false' } });
    resBox.append(opt1, opt2);
    resInp.focus();
    doc.dispatch('keydown', { key: 'ArrowDown', target: resInp });
    assert.equal(doc.activeElement, opt1);
    assert.equal(opt1.getAttribute('aria-selected'), 'true');
    doc.dispatch('keydown', { key: 'ArrowDown', target: opt1 });
    assert.equal(doc.activeElement, opt2);
    assert.equal(opt2.getAttribute('aria-selected'), 'true');
    doc.dispatch('keydown', { key: 'ArrowUp', target: opt2 });
    assert.equal(doc.activeElement, opt1);
    doc.dispatch('keydown', { key: 'ArrowUp', target: opt1 });
    assert.equal(doc.activeElement, resInp);

    // Opening appMenu or modal dismisses open #resFoodResults
    a.get('appMenu').set(true);
    assert.equal(resBox.classList.contains('hidden'), true, 'appMenu.set(true) must close open food search');
    a.get('appMenu').set(false);
    a.get('renderFoodSearchResults')('analysis', '鮭魚');
    a.get('modal').open('goalModal');
    assert.equal(resBox.classList.contains('hidden'), true, 'modal.open() must close open food search');

    // Escape with non-mealModal open + stale #resFoodResults open MUST close goalModal (never swallowed by #resFoodResults)
    a.get('renderFoodSearchResults')('analysis', '鮭魚');
    assert.equal(goalModal.classList.contains('open'), true);
    doc.dispatch('keydown', { key: 'Escape' });
    assert.equal(goalModal.classList.contains('open'), false, 'Escape must close goalModal directly, not be swallowed by #resFoodResults');
    assert.equal(resBox.classList.contains('hidden'), false, '#resFoodResults stayed untouched while goalModal was top layer');

    // Escape with appMenu open + #resFoodResults open MUST close appMenu (never swallowed by #resFoodResults)
    appMenuEl.classList.remove('hidden');
    doc.dispatch('keydown', { key: 'Escape' });
    assert.equal(appMenuEl.classList.contains('hidden'), true, 'Escape must close appMenu directly');
    assert.equal(resBox.classList.contains('hidden'), false);

    // Escape with no overlay open closes #resFoodResults and resets aria-expanded
    doc.dispatch('keydown', { key: 'Escape' });
    assert.equal(resBox.classList.contains('hidden'), true);
    assert.equal(resInp.getAttribute('aria-expanded'), 'false');

    // Escape in mealModal: closes #editFoodResults first, then closes mealModal on second Escape
    a.get('modal').open('mealModal');
    a.get('renderFoodSearchResults')('edit', '豆乾');
    assert.equal(editBox.classList.contains('hidden'), false);
    doc.dispatch('keydown', { key: 'Escape' });
    assert.equal(editBox.classList.contains('hidden'), true, '1st Escape in mealModal must close #editFoodResults');
    assert.equal(mealModal.classList.contains('open'), true, 'mealModal must stay open after closing #editFoodResults');
    doc.dispatch('keydown', { key: 'Escape' });
    assert.equal(mealModal.classList.contains('open'), false, '2nd Escape must close mealModal');
  });

  test('QA #3, #6, #8, #9, #10, #11, #12, #13: CSS chrome, i18n/title sync, validation singular, photo slots, and photo-less refine oil source', async () => {
    const srcDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
    const css = fs.readFileSync(path.join(srcDir, 'css', 'app.css'), 'utf8');
    const html = fs.readFileSync(path.join(srcDir, 'index.html'), 'utf8');

    // QA #3: date/time/checkbox color-scheme: light without touching :root or adding only light
    assert.match(css, /html:not\(\.dark\)\s+input:is\(\[type="date"\],\s*\[type="time"\],\s*\[type="checkbox"\]\)\s*\{\s*color-scheme:\s*light;\s*\}/);
    assert.doesNotMatch(css, /\bonly\s+light\b/i);

    // QA #6 & #8: global diagnostic label & >=36px touch targets
    assert.match(html, /id="dataPanel-advanced"[\s\S]*?data-i18n="btnCopyLatestGlobal"/);
    assert.match(html, /id="resDiagRow"[\s\S]*?data-i18n="btnCopyLatestDiag"/);
    assert.match(html, /id="favHalfToggle"[^>]*min-h-\[36px\]/);
    const chipHtml = fn('itemScaleChips')('analysis', 0);
    assert.match(chipHtml, /gap-1\.5/);
    assert.match(chipHtml, /min-h-\[44px\]\s+sm:min-h-\[36px\]\s+min-w-\[44px\]\s+sm:min-w-\[36px\]/);

    // QA #9 & #10: validation singular 1 meal + th padding & applyI18n document.title + tabTitle.base sync
    const { app: a, doc, body, mkEl } = makePhase1Dom({ storage: { nutrilens_lang_v1: 'en' } });
    const langBtnText = mkEl('span', { id: 'langBtnText' });
    const valBody = mkEl('div', { id: 'valBody' });
    body.append(langBtnText, valBody);
    a.get('applyI18n')();
    assert.equal(doc.title, a.get('I18N').en.appTitle);
    assert.equal(a.get('tabTitle').base, a.get('I18N').en.appTitle);
    a.run('lang = "zh";');
    a.get('applyI18n')();
    assert.equal(doc.title, a.get('I18N').zh.appTitle);
    assert.equal(a.get('tabTitle').base, a.get('I18N').zh.appTitle);

    a.run('lang = "en";');
    const mkCase = id => ({
      id, at: '2026-12-07T12:00:00Z', label: 'Bento', model: 'gemini-3.8-flash',
      truth: { cal: 500, p: 30, c: 50, f: 15 },
      runs: [{ mode: 'standard', ok: true, cal: 510, p: 30, c: 50, f: 15 }]
    });
    a.get('validation').save([mkCase('v1')]);
    a.get('renderValidation')();
    assert.match(valBody.innerHTML, /Results so far \(1 meal\)/);
    assert.match(valBody.innerHTML, /<th scope="col" class="font-normal pb-1 px-1 whitespace-nowrap">/);
    a.get('validation').save([mkCase('v1'), mkCase('v2')]);
    a.get('renderValidation')();
    assert.match(valBody.innerHTML, /Results so far \(2 meals\)/);

    // QA #12: photos.saveForJob stores slots:[0,2] and renderPhotoViewer shows photoAngle3 instead of Side when Slot 1 was skipped
    const photoRecs = new Map();
    const imgEl = mkEl('img', { id: 'photoImg' });
    const titleEl = mkEl('h3', { id: 'photoTitle' });
    const counterEl = mkEl('p', { id: 'photoCounter' });
    const scrollerEl = mkEl('div', { id: 'photoScroller' });
    scrollerEl.scrollTo = () => {};
    body.append(imgEl, titleEl, counterEl, scrollerEl, mkEl('div', { id: 'photoModal', classes: ['modal'] }));
    a.get('photoStore').put = async rec => { photoRecs.set(rec.id, rec); };
    a.get('photoStore').get = async id => photoRecs.get(id);
    await a.get('photos').saveForJob(
      { id: 'job-slot02', date: '2026-12-07', slots: [0, 2] },
      ['data:image/jpeg;base64,TOP', 'data:image/jpeg;base64,REF']
    );
    assert.deepEqual(plain(photoRecs.get('job-slot02').slots), [0, 2]);
    a.get('db').saveMeals([{ id: 'm-s02', date: '2026-12-07', time: '12:00', name: 'Lunch', cal: 500, p: 30, c: 50, f: 15, items: [], photoId: 'job-slot02' }]);
    await a.get('openPhotoViewer')('m-s02');
    assert.match(counterEl.textContent, /1\/2 From above/);
    a.get('stepPhoto')(1);
    assert.match(counterEl.textContent, /2\/2 Third photo/, 'Slot 2 must display Third photo rather than Side when Slot 1 was skipped');

    // QA #13: photo-less openJobResult & photo-less runRefineAnalysis omit photo attribution in itemSourceText
    a.run('lang = "zh"; renderAnalysis = () => {}; toast = () => {};');
    const veg = plain(a.get('combinePrecise')([{
      name: '炒青菜', foodKey: '燙青菜', method: 'stirfry', foodType: 'veg',
      weight: 120, weightLow: 100, weightHigh: 140, proteinPer100g: 2, carbsPer100g: 4, fatPer100g: 0.3
    }], {}))[0];
    a.get('state').jobs = [{
      id: 'txt-job', date: '2026-12-07', time: '12:00', images: [], slots: [], imageInfo: [],
      result: { name: '文字便當', reasoning: 'ok', angleCount: 0, precise: true, items: [veg] }
    }];
    a.get('openJobResult')('txt-job', null, { scroll: false });
    const txtSrc = a.get('itemSourceText')(a.get('state').analysis.items[0].src);
    assert.doesNotMatch(txtSrc, /照片判斷/, `0-photo job must omit 照片判斷, got: ${txtSrc}`);
    assert.match(txtSrc, /炒・烹調油約/);

    const refineInp = mkEl('input', { id: 'refineInput', value: '少一點油' });
    const resNameInp = mkEl('input', { id: 'resMealName', value: '建議午餐' });
    body.append(refineInp, resNameInp);
    a.get('store').setStr(a.get('STORAGE_KEYS').apiKey, 'TEST-KEY');
    a.get('state').analysis = {
      name: '建議午餐', reasoning: 'ok', fromSuggest: true, angleCount: 0, images: [], slots: [],
      items: [a.get('toEditableItem')(veg)], dirty: false, refining: false
    };
    a.get('ai').refineAnalysis = async () => ({
      name: '建議午餐', reasoning: 'updated', items: [veg], modelUsed: 'gemini-3.8-flash', meta: { ms: 500, thoughts: 5, prompt: 50 }
    });
    await a.get('runRefineAnalysis')();
    const refSrc = a.get('itemSourceText')(a.get('state').analysis.items[0].src);
    assert.doesNotMatch(refSrc, /照片判斷/, `photo-less refine must omit 照片判斷, got: ${refSrc}`);
    assert.match(refSrc, /炒・烹調油約/);
  });
});

describe('v17 Unit 4: Banquet compact accordion, post-analysis merge with Undo, and timeline photo/course UX', () => {
  test('findMergeableMeal and mergeAnalysisIntoMeal enforce same-day ±3h, course tags, favId unlink & 12-photo cap', () => {
    const a = loadApp();
    const meals = [
      { id: 'demo1', demo: true, date: '2026-12-16', time: '18:30', name: '示範晚餐', cal: 500, p: 30, c: 50, f: 15, items: [] },
      { id: 'lunch', date: '2026-12-16', time: '12:00', name: '午餐', cal: 600, p: 35, c: 65, f: 18, items: [] },
      { id: 'prevday', date: '2026-12-15', time: '18:45', name: '昨天晚餐', cal: 700, p: 40, c: 70, f: 20, items: [] },
      {
        id: 'dinner', date: '2026-12-16', time: '18:30', name: '聚餐主菜', favId: 'fav-1', angleCount: 10,
        cal: 800, p: 50, c: 60, f: 35, reasoning: '主菜估計', photoId: 'p-existing',
        items: [{ name: '牛排', weight: 250, cal: 600, p: 45, c: 5, f: 30 }, { name: '沙拉', weight: 120, cal: 200, p: 5, c: 55, f: 5 }]
      }
    ];
    assert.equal(plain(a.get('findMergeableMeal')(meals, '2026-12-16', '19:45'))?.id, 'dinner');
    assert.equal(a.get('findMergeableMeal')(meals, '2026-12-16', '22:00'), null, '>3h must not match');
    assert.equal(a.get('findMergeableMeal')(meals, '2026-12-17', '18:30'), null, 'other date must not match');

    const addition = {
      id: 'add-1', date: '2026-12-16', time: '19:45', name: '甜點提拉米蘇', angleCount: 5,
      cal: 360, p: 6, c: 38, f: 20, reasoning: '甜點估計',
      items: [{ name: '提拉米蘇', weight: 110, cal: 360, p: 6, c: 38, f: 20 }]
    };
    const merged = plain(a.get('mergeAnalysisIntoMeal')(meals[3], addition, { lang: 'zh' }));
    assert.equal(merged.id, 'dinner');
    assert.equal(merged.favId, undefined, 'merged meal must unlink favId');
    assert.equal(merged.angleCount, 12, 'angleCount must cap at CONFIG.photos.maxPerMeal (12)');
    assert.equal(merged.items.length, 3);
    assert.equal(merged.items[0].groupLabel, '聚餐主菜');
    assert.equal(merged.items[2].groupLabel, '甜點提拉米蘇');
    assert.equal(merged.cal, 1160);
    assert.equal(merged.p, 56);
    assert.match(merged.reasoning, /主菜估計\n甜點估計/);
  });

  test('compact accordion (>=6 items), uncertain auto-expand, portion rescale, merge-into-meal + Undo, and timeline badge', async () => {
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
    const els = new Map([
      'analysisResultBox', 'resMealName', 'resBadge', 'resModelBadge', 'resSearchBadge', 'resReasoning', 'resMeta',
      'resDiagRow', 'resTableBody', 'resTopTotalStrip', 'resTopTotalCal', 'resTopTotalMacros', 'resRange', 'resFatLedger',
      'resFatLedgerLine', 'resFatRange', 'resTotalCal', 'resTotalP', 'resTotalC', 'resTotalF', 'firstResultHint',
      'mergeMealBtn', 'mergeMealBtnText', 'refineInput', 'refineBtn', 'refineBtnText', 'refineIcon', 'portionSlider',
      'portionPctText', 'editItemsBody', 'editTopTotalStrip', 'editTopTotalCal', 'editTopTotalMacros', 'editTotals',
      'editPortionPctText', 'editMealName', 'editMealDate', 'editMealTime', 'mealModalTitleText', 'mealEditHintText',
      'scopeFav', 'scopeTwins', 'scopeFavRow', 'scopeTwinsRow', 'scopeFavText', 'scopeTwinsText', 'editScopeWrap'
    ].map(id => ['#' + id, mkEl(id)]));
    const doc = {
      addEventListener() {}, removeEventListener() {}, hidden: false, title: '', body: { style: {} },
      documentElement: { classList: mkEl().classList, lang: 'zh-Hant' },
      querySelector: sel => els.get(sel) || null,
      querySelectorAll: () => [],
      getElementById: id => els.get('#' + id) || null,
      createElement: () => mkEl()
    };
    const app = loadApp({ globals: { document: doc } });
    const toasts = [];
    app.run('__t = []; toast = (m, type, act) => __t.push({ m, type, act }); renderAll = () => {}; renderJobs = () => {}; modal.open = () => {};');
    const today = app.get('todayStr')();
    app.get('db').saveMeals([{
      id: 'existing-dinner', date: today, time: '18:30', name: '合菜晚餐', angleCount: 3, photoId: 'p-dinner',
      cal: 600, p: 40, c: 50, f: 22, reasoning: '原有紀錄',
      items: [{ name: '白飯', weight: 200, cal: 300, p: 6, c: 66, f: 1 }]
    }]);

    // 6-item multi-course result with uncertain item at index 2 -> compact mode opens index 2 by default
    const sixItems = Array.from({ length: 6 }, (_, i) => ({
      name: `菜色${i + 1}`, weight: 100, cal: 150, p: 10, c: 15, f: 5,
      groupIdx: i < 3 ? 0 : 1, groupLabel: i < 3 ? '第 1 道' : '第 2 道',
      ...(i === 2 ? { src: { kind: 'model', key: '菜色3', uncertain: true } } : {})
    }));
    const job = {
      id: 'job-feast', status: 'done', date: today, time: '19:15', images: ['data:image/jpeg;base64,/9j/4A=='],
      imageInfo: [{}], slots: [0],
      result: { name: '續攤甜點', reasoning: '多道分析', angleCount: 1, items: sixItems, isDemo: false, precise: true }
    };
    app.get('state').jobs = [job];
    app.get('openJobResult')('job-feast', null, { scroll: false });

    assert.equal(app.get('state').analysisExpandedIdx, 2, 'compact mode must auto-expand first uncertain item');
    assert.equal(els.get('#resTopTotalStrip').classList.contains('hidden'), false, 'top live total strip visible for >=6 items');
    assert.match(els.get('#resTableBody').innerHTML, /data-action="toggle-analysis-row"/);
    assert.match(els.get('#resTableBody').innerHTML, /第 1 道（450 kcal）/);
    assert.match(els.get('#resTableBody').innerHTML, /第 2 道（450 kcal）/);
    assert.equal(els.get('#mergeMealBtn').classList.contains('hidden'), false, 'same-day ±3h merge button must be shown');
    assert.match(els.get('#mergeMealBtnText').textContent, /18:30 合菜晚餐/);

    // Toggling row 4 switches expansion; applyPortion(50) succeeds cleanly even with collapsed rows
    app.get('toggleAnalysisRow')(4);
    assert.equal(app.get('state').analysisExpandedIdx, 4);
    app.get('applyPortion')(50);
    assert.equal(els.get('#resTotalCal').textContent, '450');

    // Merge into existing meal + Undo restores exact original meal
    let appended = null;
    app.get('registerPhotoHooks')({
      appendToMeal: async (pid, imgs) => { appended = { pid, len: imgs.length }; return { photoId: pid, count: 4 }; }
    });
    await app.get('mergeAnalysisIntoExisting')(els.get('#mergeMealBtn'));
    assert.equal(app.get('state').analysis, null);
    assert.deepEqual(appended, { pid: 'p-dinner', len: 1 });
    const afterMerge = plain(app.get('db').meals());
    assert.equal(afterMerge.length, 1);
    assert.equal(afterMerge[0].items.length, 7);
    assert.equal(afterMerge[0].angleCount, 4);
    const undoAct = app.get('__t').at(-1)?.act;
    assert.ok(undoAct && typeof undoAct.run === 'function');
    undoAct.run();
    const afterUndo = plain(app.get('db').meals());
    assert.equal(afterUndo[0].items.length, 1, 'Undo must restore pre-merge item list');
    assert.equal(afterUndo[0].angleCount, 3, 'Undo must restore pre-merge angleCount');
    assert.match(app.get('__t').at(-1).m, /已還原合併前的紀錄/);

    // Timeline mealCardTemplate shows {n} 張 chip, thumb count badge, and course headers
    const cardHtml = app.get('mealCardTemplate')({
      id: 'm-feast', date: today, time: '19:00', name: '多人桌菜', angleCount: 6, photoId: 'p6',
      cal: 900, p: 60, c: 90, f: 30, items: sixItems
    }, false);
    assert.match(cardHtml, /6 張/);
    assert.match(cardHtml, /第 1 道（450 kcal）/);
    assert.match(cardHtml, /第 2 道（450 kcal）/);

    // #mealModal compact accordion for 6 items
    app.get('db').saveMeals([{
      id: 'm-edit6', date: today, time: '19:00', name: '六項大餐', angleCount: 6,
      cal: 900, p: 60, c: 90, f: 30, items: sixItems
    }]);
    app.get('openMealEditor')('m-edit6');
    assert.equal(els.get('#editTopTotalStrip').classList.contains('hidden'), false);
    assert.match(els.get('#editItemsBody').innerHTML, /data-action="toggle-edit-row"/);
    app.get('toggleEditRow')(1);
    assert.equal(app.get('state').editExpandedIdx, 1);
  });
});

describe('v17.4 UX Polish — all 11 items', () => {
  test('Item 1 (#photoQuickModal): Done CTA, solo move-section hide, close clears img & bumps seq', async () => {
    const html = fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'index.html'), 'utf8');
    const qm = html.slice(html.indexOf('id="photoQuickModal"'), html.indexOf('<script src="js/i18n.js"'));
    assert.match(qm, /data-action="close-modal"[^>]*data-i18n="btnDone"/, '#photoQuickModal must render primary Done button');
    assert.match(qm, /id="quickMoveSection"/);
    assert.match(qm, /id="quickDeleteBtn"/);

    const { app: a, body, mkEl } = makePhase1Dom({ storage: { nutrilens_lang_v1: 'zh' } });
    const img = mkEl('img', { id: 'quickPhotoImg' });
    const cb = mkEl('input', { id: 'quickLabelCb', type: 'checkbox' });
    const moveSec = mkEl('div', { id: 'quickMoveSection' });
    const moveBtns = mkEl('div', { id: 'quickMoveBtns' });
    const modalEl = mkEl('div', { id: 'photoQuickModal', cls: 'modal' });
    body.append(img, cb, moveSec, moveBtns, modalEl);

    a.run('renderUploadSlots = () => {}; renderPlates = () => {};');
    a.run(`draftState.groups = [{ id: 'g1', note: '', sharePct: 100, photos: [{ pid: 'p1', at: 1, time: '12:00', isLabel: false }] }];
      draftState.pool = []; draftState.activeGroupId = 'g1';
      draftMem.set('p1', { data: 'data:image/jpeg;base64,AAA', thumb: 'data:image/jpeg;base64,AAA', tinyThumb: '' });
      quickPhotoPid = 'p1';`);
    a.get('renderQuickPhotoModal')();
    assert.equal(moveSec.classList.contains('hidden'), true, 'solo single photo must hide dead course-move section');
    assert.equal(img.src, 'data:image/jpeg;base64,AAA');

    // Add a 2nd photo -> move section becomes visible
    a.run(`draftState.groups[0].photos.push({ pid: 'p2', at: 2, time: '12:01', isLabel: false });`);
    a.get('renderQuickPhotoModal')();
    assert.equal(moveSec.classList.contains('hidden'), false, 'multi-photo draft must show course-move section');

    // Closing modal clears image to blank placeholder & increments seq
    const seqBefore = a.run('quickPhotoSeq');
    a.get('modal').onClose.photoQuickModal();
    assert.equal(img.src, a.run('QUICK_PHOTO_BLANK'));
    assert.equal(a.run('quickPhotoSeq'), seqBefore + 1);
    assert.equal(a.run('quickPhotoPid'), null);
  });

  test('Item 2 & Item 9 (Favorites): Today-opened edit, delete inside #mealModal, >5 collapse & ½ auto-reset', () => {
    const { app: a, body, mkEl } = makePhase1Dom({ storage: { nutrilens_lang_v1: 'zh' } });
    const ids = [
      ['div', 'favoritesList'], ['button', 'favHalfToggle'], ['span', 'favHalfLabel'],
      ['div', 'mealModal', 'modal'], ['span', 'mealModalTitleText'], ['p', 'mealEditHintText'],
      ['span', 'mealEditDeleteLabel'], ['label', 'editMealNameWrap', 'col-span-5 sm:col-span-2'],
      ['input', 'editMealName'], ['div', 'editScopeWrap'], ['div', 'editItemsBody'],
      ['span', 'editTotals'], ['div', 'editTopTotalStrip'], ['span', 'editPortionPctText'],
      ['div', 'dataModal', 'modal'], ['div', 'favManageList'], ['div', 'toastContainer']
    ];
    const els = {};
    for (const [tag, id, cls] of ids) { els[id] = mkEl(tag, { id, cls }); body.append(els[id]); }
    a.run('renderAll = () => { renderFavorites(); }; renderFavManage = () => {}; toast = () => {};');

    // Seed 7 favorites -> collapsed to 5 + expand toggle
    const favs = Array.from({ length: 7 }, (_, i) => ({
      id: `f${i + 1}`, name: `常用${i + 1}`, cal: 400 + i * 20, p: 30, c: 40, f: 12, reasoning: ''
    }));
    a.get('db').saveFavs(favs);
    a.get('renderFavorites')();
    assert.equal((els.favoritesList.innerHTML.match(/data-action="quick-log"/g) || []).length, 5, 'must show 5 chips when >5 favorites collapsed');
    assert.match(els.favoritesList.innerHTML, /data-action="fav-expand-toggle"/);
    assert.match(els.favoritesList.innerHTML, /展開全部（7）/);

    // Expand toggle -> shows all 7 + collapse label
    a.get('ACTIONS')['fav-expand-toggle']();
    assert.equal((els.favoritesList.innerHTML.match(/data-action="quick-log"/g) || []).length, 7);
    assert.match(els.favoritesList.innerHTML, /收合/);

    // ½ toggle auto-resets after 1 quick-log
    a.run('state.favHalf = true;');
    a.get('quickLogFavorite')(0);
    assert.equal(a.get('state').favHalf, false, 'favHalf must auto-reset to false after logging 1 favorite');
    assert.equal(a.get('db').meals().at(-1).cal, 200);

    // Open favorite editor from Today (dataModal closed): returnToDataModal=false, widened name field, deleteThisFav label
    a.get('openFavoriteEditor')(0, { returnToDataModal: false });
    assert.equal(a.get('state').editing.returnToDataModal, false);
    assert.equal(els.editMealNameWrap.classList.contains('sm:col-span-4'), true);
    assert.equal(els.editMealNameWrap.classList.contains('sm:col-span-2'), false);
    assert.equal(els.mealEditDeleteLabel.dataset.i18n, 'deleteThisFav');

    // Delete favorite directly from #mealModal
    a.get('deleteMealFromEditor')();
    assert.equal(a.get('db').favs().length, 6, 'deleteMealFromEditor must delete favorite when in favorite mode');
    assert.equal(a.get('db').favs().some(f => f.id === 'f1'), false);
  });

  test('Item 3 (Swipe tray): empty items omit <details>, swipe-toggle opens single card, delete-meal works with Undo', () => {
    const { app: a, body, mkEl } = makePhase1Dom({ storage: { nutrilens_lang_v1: 'zh' } });
    const timeline = mkEl('div', { id: 'timeline' });
    const toastBox = mkEl('div', { id: 'toastContainer' });
    body.append(timeline, toastBox);

    const noItemHtml = a.get('mealCardTemplate')({ id: 'm1', time: '08:00', name: '無細項', angleCount: 0, cal: 300, p: 20, c: 30, f: 10, items: [] }, false);
    assert.doesNotMatch(noItemHtml, /<details\b/, 'meal without items must not render empty <details>');
    assert.doesNotMatch(noItemHtml, /今天再記一次/, 'duplicate log-again inside <details> must be removed');

    const withItemsHtml = a.get('mealCardTemplate')({
      id: 'm2', time: '12:00', name: '雞胸便當', angleCount: 1, cal: 520, p: 42, c: 55, f: 14,
      items: [{ name: '雞胸', weight: 150, cal: 240, p: 42, c: 0, f: 5 }]
    }, true);
    assert.match(withItemsHtml, /<details\b/);
    const [fgPart, trayPart = ''] = withItemsHtml.split('class="meal-swipe-actions"');
    assert.doesNotMatch(fgPart, /data-action="log-again"/, 'log-again must live only in swipe tray');
    assert.match(trayPart, /data-action="log-again"[\s\S]*data-action="edit-meal"[\s\S]*data-action="delete-meal"/);

    // Direct swipe-tray delete removes meal
    a.run('renderAll = () => {}; toast = () => {};');
    a.get('db').saveMeals([{ id: 'm-del', date: '2026-12-28', time: '12:00', name: '沙拉', cal: 300, p: 20, c: 25, f: 12, items: [] }]);
    a.get('ACTIONS')['delete-meal']({ dataset: { id: 'm-del' } });
    assert.equal(a.get('db').meals().length, 0, 'ACTIONS["delete-meal"] must remove the meal');
  });

  test('Items 4–8, 10–11: Pick Pool, done job dedup, 0g flat edit, cross-date save, adaptive nextTdee, suggest fallback, favForm & onboarding modal class', () => {
    const { app: a, body, mkEl } = makePhase1Dom({ storage: { nutrilens_lang_v1: 'zh' } });
    const jobsPanel = mkEl('div', { id: 'jobsPanel' });
    const resBox = mkEl('div', { id: 'analysisResultBox' });
    const resName = mkEl('input', { id: 'resMealName', value: '跨日便當' });
    const selDate = mkEl('input', { id: 'selectedDate', value: '2026-12-29' });
    const analyzeBtn = mkEl('button', { id: 'analyzeBtn' });
    const analyzeTxt = mkEl('span');
    analyzeBtn.append(analyzeTxt);
    const obEl = mkEl('div', { id: 'onboarding', cls: 'hidden' });
    const favForm = mkEl('form', { id: 'favForm' });
    const favToggle = mkEl('button', { id: 'favFormToggleBtn' });
    const newFavName = mkEl('input', { id: 'newFavName', value: '豆漿' });
    const newFavCal = mkEl('input', { id: 'newFavCal', value: '180' });
    const newFavP = mkEl('input', { id: 'newFavP', value: '14' });
    const newFavC = mkEl('input', { id: 'newFavC', value: '10' });
    const newFavF = mkEl('input', { id: 'newFavF', value: '6' });
    const favErr = mkEl('p', { id: 'favError' });
    const favManage = mkEl('div', { id: 'favManageList' });
    body.append(jobsPanel, resBox, resName, selDate, analyzeBtn, obEl, favForm, favToggle,
      newFavName, newFavCal, newFavP, newFavC, newFavF, favErr, favManage);
    const origQs = a.ctx.document.querySelector;
    a.ctx.document.querySelector = sel => (sel === '#analyzeBtn > span' ? analyzeTxt : origQs(sel));

    // Item 4 (E1): Pick Pool hides discard-pool when 0 selected & analyze CTA prompts to pick first
    a.run(`draftState.groups = [{ id: 'g1', note: '', sharePct: 100, photos: [] }];
      draftState.pool = [1, 2, 3, 4].map(i => ({ pid: 'p' + i, at: i, time: '12:0' + i, isLabel: false }));
      draftState.activeGroupId = 'g1';`);
    const poolHtml = a.get('renderPickPool')();
    assert.match(poolHtml, new RegExp(a.get('t')('capPoolHint').slice(0, 8)));
    assert.doesNotMatch(poolHtml, /data-action="draft-discard-pool"/, 'discard unselected button must hide when 0 selected');
    a.get('syncAnalyzeButtonLabel')();
    assert.equal(analyzeTxt.textContent, a.get('t')('capAnalyzePickFirst'));

    // Item 5 (E2): renderJobs hides done job currently open in state.analysis; discardAnalysis dismisses it
    a.run(`renderAnalysis = () => {}; toast = () => {};
      state.jobs = [
        { id: 'j-open', status: 'done', date: '2026-12-29', time: '12:00', images: [], result: { name: '便當', items: [{ cal: 500, p: 30, c: 50, f: 15 }] } },
        { id: 'j-other', status: 'done', date: '2026-12-29', time: '18:00', images: [], result: { name: '拉麵', items: [{ cal: 650, p: 25, c: 80, f: 20 }] } }
      ];
      state.analysis = { jobId: 'j-open', name: '便當', items: [], dirty: false };`);
    a.get('renderJobs')();
    assert.doesNotMatch(jobsPanel.innerHTML, /便當/, 'renderJobs must hide active open done job');
    assert.match(jobsPanel.innerHTML, /拉麵/, 'renderJobs must still show other done jobs');
    a.get('discardAnalysis')();
    assert.equal(a.get('state').jobs.some(j => j.id === 'j-open'), false, 'discardAnalysis must dismiss its associated job');

    // Item 7 (E4): 0g manual nutrient editing via item.flat + cross-date save switches selectedDate
    a.run(`renderAnalysisTotals = () => {};
      state.portion = 1;
      state.analysis = { name: '補品', date: '2026-12-28', time: '12:00', reasoning: '', angleCount: 0,
        items: [toEditableItem({ name: '乳清', weight: 30, cal: 120, p: 24, c: 3, f: 1.5 })] };`);
    const mkRowInp = (field, value) => ({ dataset: { item: field }, value: String(value), closest: () => ({ dataset: { idx: '0' } }) });
    a.get('onItemInput')(mkRowInp('weight', 0));
    a.get('onItemInput')(mkRowInp('p', 25));
    let n = plain(a.get('itemNutrients')(a.get('state').analysis.items[0], 1));
    assert.deepEqual(n, { cal: 100, p: 25, c: 0, f: 0 }, '0g item edited via p must compute flat macros and kcal');
    a.get('scaleItem')('analysis', 0, 0.5);
    n = plain(a.get('itemNutrients')(a.get('state').analysis.items[0], 1));
    assert.equal(n.p, 12.5, 'scaleItem must scale flat nutrients on 0g items');
    a.get('onItemInput')(mkRowInp('weight', 30));
    assert.equal(a.get('state').analysis.items[0].flat, null, 'setting weight > 0 must clear flat override');

    a.run(`renderAll = () => {}; syncUrlState = () => {}; toast = m => { globalThis.__t = m; };`);
    a.get('saveAnalysisAsMeal')();
    assert.equal(selDate.value, '2026-12-28', 'saving an analysis from another date must switch selectedDate');
    assert.equal(a.get('globalThis.__t'), a.get('t')('mealSavedDate', { d: '12/28' }));

    // Item 8 (E5): adaptiveCheckinCardHtml explains gentle weekly step nextTdee
    const adHtml = a.get('adaptiveCheckinCardHtml')({
      impliedTdee: 2450, currentTdee: 2100, recommendedTdee: 2180, recommendedTarget: 1853,
      spanDays: 14, validFoodDays: 12, avgIntake: 1900
    });
    assert.match(adHtml, /2,180/, 'adaptive card must display gentle weekly stepped TDEE (nextTdee)');

    // Item 10 (E7): addFavoriteFromForm resets cal/p defaults & aria-expanded
    a.run('renderFavorites = () => {};');
    a.get('addFavoriteFromForm')();
    assert.equal(newFavCal.value, '500');
    assert.equal(newFavP.value, '30');
    assert.equal(favToggle.getAttribute('aria-expanded'), 'false');

    // Item 11 (E8): renderFavManage drops dangling middots; syncBodyModalClass tracks onboarding visibility
    a.get('renderFavManage')();
    assert.doesNotMatch(favManage.innerHTML, / · /, 'renderFavManage must use flex gap instead of middot separators');
    assert.equal(body.classList.contains('has-modal'), false);
    obEl.classList.remove('hidden');
    a.get('syncBodyModalClass')();
    assert.equal(body.classList.contains('has-modal'), true, 'syncBodyModalClass must toggle has-modal while onboarding is open');
  });
});
