/**
 * Prompt v14 (2026-11-26): changes proposed by another agent, verified one by one against the owner's backup
 * (182 meals, 53 photos) and adopted, corrected or declined. Run from src/: node --test "tests/*.test.mjs"
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { loadApp, plain } from './load.mjs';

const app = loadApp();
const fn = name => app.get(name);
const near = (a, b, tol, msg = '') => assert.ok(Math.abs(a - b) <= tol, `${msg} expected ${b} ± ${tol}, got ${a}`);
const item = over => ({ name: '品項', fromLabel: false, inPackage: false, published: false, foodKey: '', method: 'plain', foodType: 'meat',
  fatSource: 'ingredient', portionText: '', count: 0, weightLow: 100, weight: 100, weightHigh: 100, proteinPer100g: 20, carbsPer100g: 0,
  fatPer100g: 5, oilSheen: 'unclear', separatedOil: false, soupOil: 'none', bowlDiameterCm: 0, storePackaging: false, diningSetting: 'unclear',
  ...over });
const combine = (items, opts = {}) => plain(fn('combinePrecise')(items, opts));
const one = (over, opts) => combine([item(over)], opts)[0];

describe('1. a visible nutrition label keeps its net weight', () => {
  // 11/23 光泉優格脆片杯: label 10 g + 130 g (117.8 kcal) was saved as 15 g + 99 g.
  const cup = [item({ name: '穀物脆片（上杯）', fromLabel: true, inPackage: true, foodType: 'starch', weight: 10, weightLow: 10, weightHigh: 10,
    proteinPer100g: 3.8, carbsPer100g: 83.9, fatPer100g: 2.3 }),
  item({ name: '優格（下杯）', fromLabel: true, inPackage: true, foodType: 'other', weight: 130, weightLow: 130, weightHigh: 130,
    proteinPer100g: 3.3, carbsPer100g: 4.6, fatPer100g: 3.4 })];
  test('re-estimates do not move label weights', () => {
    const list = combine(cup, { weightSets: [[15, 99], [16, 95]] });
    assert.deepEqual(list.map(i => i.weight), [10, 130]);
    assert.equal(list[0].src.kind, 'label');
  });
  test('a printed total within ±5 % of the label items leaves them as they are', () => {
    const list = plain(fn('scaleToPackage')(fn('combinePrecise')(cup, {}), 117));
    assert.deepEqual(list.map(i => i.weight), [10, 130]);
  });
});

describe('2. weight re-estimates', () => {
  test('know which photo is which and use the same thinking floor as the main analysis', () => {
    const wp = fn('buildWeightPrompt')([item({ name: '白飯' })], '', [], 2);
    assert.match(wp.user, /1st top view, 2nd ~45° side view/);
    assert.equal(fn('WEIGHT_TASK').thinking, fn('PRECISE_TASK').thinking);
  });
  test('the median of the three answers is kept (2:1:1 declined): main 85 g, re-estimates 60 g, 60 g → 60 g', () => {
    // Evidence: the owner's photos show the same thin toast every day; their own saved value is 60 g on 12 of 24 days.
    const t = one({ name: '烤白吐司 2 片', foodType: 'starch', weight: 85, weightLow: 70, weightHigh: 100 }, { weightSets: [[60], [60]] });
    assert.equal(t.weight, 60);
  });
  test('the toast anchor is a measured thin slice (about 33 g), not 35–45 g', () => {
    assert.match(fn('PORTION_GUIDE'), /薄片白吐司 30–35 g\/片/);
  });
});

describe('3. food groups and the no-oil fat bounds', () => {
  test('rows filed under the wrong group no longer stretch the bounds', () => {
    const b = fn('groupFatBounds');
    assert.deepEqual(plain(b('starch', '白飯')), [0.1, 2.3]);
    assert.equal(plain(b('veg', '燙青菜'))[1], 0.5);
    assert.equal(plain(b('meat', '雞胸'))[1], 8.4);   // R179 帶皮雞胸 moved to meat_fat; ceiling is now R204 牛肚（水煮） 8.4
    assert.equal(plain(b('meat', '五花肉'))[1], 44.2);
  });
  test('filled starch foods keep the bounds of measured filled products, so a pan-fried 生煎包 still gets its oil', () => {
    assert.equal(plain(fn('groupFatBounds')('starch', '生煎包'))[1], 15.5);
    assert.ok(one({ name: '生煎包', method: 'panfry', foodType: 'starch' }).src.oilG > 0);
  });
  test('lean meat with oil already in the model fat: no oil added twice', () => {
    assert.equal(one({ name: '蒜炒雞胸', method: 'stirfry', proteinPer100g: 28, fatPer100g: 12 }, { methodSets: [['stirfry'], ['stirfry']] }).src.oilG, 0);
  });
});

describe('4. table rows that have no plain pair are kept', () => {
  test('炒飯 voted plain keeps the measured row', () => {
    const r = one({ name: '炒飯', foodKey: '炒飯', method: 'stirfry', foodType: 'starch' }, { methodSets: [['plain'], ['plain']] });
    assert.equal(r.src.kind, 'table'); assert.equal(r.src.key, '炒飯');
  });
  test('親子丼料 is a simmered dish (rowMethod none)', () => {
    assert.equal(fn('findFood')('親子丼料（不含飯）').rowMethod, 'none');
  });
  test('荷包蛋 with 沒放油 in the note gets no oil even when the photo says pan-fried', () => {
    const r = one({ name: '荷包蛋', foodKey: '荷包蛋（加油 1 小匙）', method: 'panfry', foodType: 'other', count: 1 }, { note: '荷包蛋沒放油',
      methodSets: [['panfry'], ['panfry']] });
    assert.equal(r.src.oilG, 0);
  });
});

describe('5. table lookup by everyday names', () => {
  const find = (k, n) => fn('findFoodFor')(k, n)?.key ?? null;
  test('quantities, cooking prefixes and aliases', () => {
    assert.equal(find('', '烤白吐司 2 片'), '白吐司');
    assert.equal(find('', '炒高麗菜'), '高麗菜（炒）');
    assert.equal(find('', '黃金奇異果 1 顆'), '奇異果');
    assert.equal(find('', '水煮雞胸肉片'), '雞胸（去皮，水煮）');
    assert.equal(find('', '水煮鮪魚'), '鮪魚罐頭（水煮，瀝乾）');
    assert.equal(find('', '香雞蛋吐司'), null);
    assert.equal(find('', '滷雞腿'), null);
  });
  test('boiled chicken breast and drained tuna carry the values of their cited USDA rows', () => {
    const c = fn('findFood')('雞胸（去皮，水煮）'), t = fn('findFood')('鮪魚罐頭（水煮，瀝乾）');
    assert.deepEqual([c.p, c.f], [29.0, 3.0]);                      // NDB 05065 breast, meat only, stewed
    assert.deepEqual([t.p, t.f], [25.5, 0.8]);                      // NDB 15121 (v14 had 19.4 / 1.0, not that row's values)
  });
});

describe('6. coating carbohydrate for fried plain rows', () => {
  test('a breaded pork loin from a plain row gets the coating starch', () => {
    const r = one({ name: '炸豬排', foodKey: '豬小里肌（煎／烤）', method: 'deepfry_breaded', weight: 150, weightLow: 150, weightHigh: 150 },
      { methodSets: [['deepfry_breaded'], ['deepfry_breaded']] });
    near(r.src.coatingCarbG, 18, 0.1);
    assert.ok(r.c >= 18);
  });
});

describe('7. physical ceiling', () => {
  test('p + c + f over 100 g per 100 g is scaled down and marked', () => {
    const m = plain(fn('clampMacrosPer100')({ p: 44, c: 68, f: 26 }));
    near(m.p + m.c + m.f, 100, 0.2); assert.equal(m.clamped, true);
    assert.equal(one({ name: '潛艇堡', foodType: 'starch', proteinPer100g: 44, carbsPer100g: 68, fatPer100g: 26 }).src.uncertain, true);
  });
});

describe('8–9. photos and prompt', () => {
  test('photos go at 1024 px; prompt v15 (>= v14)', () => {
    assert.equal(fn('CONFIG').image.maxDim, 1024);
    assert.ok(fn('CONFIG').precise.promptVersion >= 14);
    assert.equal(fn('CONFIG').precise.promptVersion, 15);
  });
});

describe('10. rowOil.keep and packaged toppings', () => {
  test('rowOil.keep preserves measured protein and batter carbs for 雞里肌（炸）, 蝦（天婦羅）, 高麗菜（炒）', () => {
    const cases = [
      { name: '炸雞里肌', foodKey: '雞里肌（炸）', method: 'deepfry_breaded', foodType: 'meat', p: 26.8, c: 6.7, f: 12.8, C: 11.8, A: 1.0 },
      { name: '炸蝦天婦羅', foodKey: '蝦（天婦羅）', method: 'deepfry_batter', foodType: 'meat', p: 20.0, c: 6.5, f: 10.3, C: 9.8, A: 0.5 },
      { name: '炒高麗菜', foodKey: '高麗菜（炒）', method: 'stirfry', foodType: 'veg', p: 1.6, c: 5.9, f: 6.0, C: 5.8, A: 0.2 }
    ];
    for (const tc of cases) {
      const r = one({ name: tc.name, foodKey: tc.foodKey, method: tc.method, foodType: tc.foodType },
        { methodSets: [[tc.method], [tc.method]] });
      near(r.p, tc.p, 0.05, `${tc.foodKey} p`);
      near(r.c, tc.c, 0.05, `${tc.foodKey} c`);
      near(r.f, tc.f, 0.05, `${tc.foodKey} f`);
      near(r.src.ledger.C, tc.C, 0.05, `${tc.foodKey} ledger.C`);
      near(r.src.ledger.A, tc.A, 0.05, `${tc.foodKey} ledger.A`);
      near(r.src.ledger.A + r.src.ledger.C, r.f, 0.1, `${tc.foodKey} ledger sum`);
    }
  });

  test('packaged noodle with TOPPING_RULES does not double-count sauce above packageKcal', () => {
    const raw = [
      item({ name: '麻醬涼麵', inPackage: true, storePackaging: true, foodType: 'starch', weight: 280, weightLow: 280, weightHigh: 280,
        proteinPer100g: 6, carbsPer100g: 30, fatPer100g: 2 }),
      item({ name: '無糖豆漿', inPackage: false, foodType: 'other', weight: 200, weightLow: 200, weightHigh: 200,
        proteinPer100g: 4, carbsPer100g: 2, fatPer100g: 2 })
    ];
    const combined = fn('combinePrecise')(raw, { note: '7-11 涼麵' });
    const conv = combined.find(x => x.src.kind === 'convention');
    assert.ok(conv, 'expected conventional sesame sauce topping');
    assert.equal(conv.src.inPackage, true, 'convention topping must inherit inPackage');
    const beforeDrink = plain(combined).find(x => x.name === '無糖豆漿');
    const scaled = plain(fn('scaleToPackage')(combined, 450));
    const pkgCal = scaled.filter(x => x.src.inPackage).reduce((s, x) => s + x.cal, 0);
    const drink = scaled.find(x => x.name === '無糖豆漿');
    near(pkgCal, 450, 1, 'packaged meal incl. sauce must sum to packageKcal');
    near(drink.cal, beforeDrink.cal, 0.01, 'non-package drink must remain unchanged');
  });
});

describe('11. Wave C — FOOD_TABLE metadata fixes, Taiwanese foods & findFoodFor', () => {
  const find = (k, n) => fn('findFoodFor')(k, n)?.key ?? null;
  const byKey = k => fn('findFood')(k);

  test('all 7 FOOD_TABLE metadata invariants hold (p+c+f <= 100, groups, prefried, rowMethod, pairKey, groupedFoodKeys)', () => {
    const table = fn('FOOD_TABLE');
    const canonical = new Set(['starch', 'meat_lean', 'meat_fat', 'seafood', 'egg', 'soy', 'dairy', 'veg', 'fruit', 'mixed', 'topping', 'drink', 'nut']);
    for (const r of table) {
      assert.ok(r.p + r.c + r.f <= 100 + 1e-9, `${r.id} ${r.key} p+c+f=${r.p + r.c + r.f}`);
      assert.ok(canonical.has(r.group), `${r.id} ${r.key} unexpected group ${r.group}`);
      if (r.pairKey) assert.ok(byKey(r.pairKey), `${r.id} ${r.key} broken pairKey ${r.pairKey}`);
    }
    // 1. Unsweetened yogurt does NOT resolve to R101 sweetened yogurt (c: 11.3)
    const unsweet = fn('findFoodFor')('', '無糖優格');
    assert.equal(unsweet?.key, '優格（原味，無糖）');
    assert.ok(unsweet.c < 6, `expected c < 6, got ${unsweet.c}`);
    assert.equal(fn('findFoodFor')('', '無糖全脂優格')?.key, '優格（原味，無糖）');
    assert.equal(fn('findFoodFor')('', '希臘優格')?.key, '希臘優格（無糖）');
    assert.equal(byKey('優格（全脂，原味）').aliases.includes('無糖優格'), false);
    // 2. R031 天婦羅（甜不辣） is not prefried, while 蝦（天婦羅） remains deepfry
    assert.equal(byKey('天婦羅（甜不辣）').prefried, false);
    assert.equal(byKey('天婦羅（甜不辣）').rowMethod, 'none');
    assert.equal(byKey('蝦（天婦羅）').rowMethod, 'deepfry');
    assert.equal(byKey('蝦（天婦羅）').pairKey, '蝦（水煮）');
    // 3. R304 香油（白芝麻油） sum <= 100
    const oil = byKey('香油（白芝麻油）');
    assert.deepEqual([oil.p, oil.c, oil.f], [0, 0, 100]);
    // 4. Re-grouped rows
    for (const [k, g] of [
      ['雞胸（帶皮，烤／煎）', 'meat_fat'], ['烤雞（去骨）', 'meat_fat'], ['烤雞翅', 'meat_fat'], ['貢丸', 'meat_fat'],
      ['豬肚（水煮）', 'meat_lean'], ['牛肚（水煮）', 'meat_lean'], ['豆皮壽司', 'starch'],
      ['雞蛋豆腐', 'soy'], ['麵腸', 'soy'], ['珍珠奶茶（全糖）', 'drink'], ['珍珠奶茶（半糖）', 'drink'],
      ['珍珠奶茶（微糖）', 'drink'], ['烏龍奶茶（全糖）', 'drink'], ['烏龍奶茶（半糖）', 'drink'],
      ['烏龍奶茶（微糖）', 'drink'], ['鮮奶茶（無糖）', 'drink'], ['奶茶（三合一，已沖泡）', 'drink']
    ]) assert.equal(byKey(k).group, g, `${k} group`);
    // 5. No spurious prefried on drinks, desserts, braised meats, pizza
    for (const k of ['豆漿（含糖）', '米漿', '冰淇淋（香草）', '鹹豆漿（含油條）', '滷豬腳', '披薩（夏威夷）', '鳳梨酥', '貢丸']) {
      assert.equal(byKey(k).prefried, false, `${k} prefried`);
    }
    for (const k of ['油條', '甜甜圈', '洋芋片', '油豆腐', '炸豆皮', '麵筋（油炸）', '烤雞（去骨）', '烤雞翅', '肉鬆（肉酥）']) {
      assert.equal(byKey(k).prefried, true, `${k} prefried`);
    }
    // 6. Non-stirfried prepared rows have rowMethod: 'none'
    for (const k of ['泡麵（整碗含湯）', '雞肉咖哩（醬料部分）', '豬肉咖哩（醬料部分）', '涼拌豆芽（韓式）']) {
      assert.equal(byKey(k).rowMethod, 'none', `${k} rowMethod`);
      assert.equal(byKey(k).asCooked, true, `${k} asCooked`);
    }
    // 7. groupedFoodKeys covers 100% of rows with 0 duplicates and 0 fallback 'other'
    const catalog = fn('groupedFoodKeys')();
    assert.ok(!catalog.includes('其他 (other)'), 'all canonical rows belong to the 8 buckets');
    const listed = catalog.split('\n').flatMap(l => l.split(': ')[1].split('、'));
    assert.equal(listed.length, table.length);
    assert.equal(new Set(listed).size, table.length);
    // Forward-compat extra groups in FOOD_KEY_GROUPS buckets 7 & 8
    const extra = fn('groupedFoodKeys')([
      { key: '測試湯', group: 'soup' }, { key: '測試醬', group: 'sauce' }, { key: '測試油', group: 'oil' }
    ]);
    assert.ok(!extra.includes('其他 (other)'));
  });

  test('new Taiwanese everyday foods and high-frequency natural aliases resolve cleanly', () => {
    const cases = [
      ['原味蛋餅', '原味蛋餅'], ['蛋餅', '原味蛋餅'], ['凍豆腐', '凍豆腐'], ['貢丸', '貢丸'],
      ['紫米飯', '紫米飯'], ['蒸地瓜', '地瓜（蒸）'], ['燕麥粥', '燕麥片（煮）'],
      ['米粉', '米粉（煮）'], ['麵線', '麵線（煮）'], ['鮭魚', '大西洋鮭魚（烤／煎）'],
      ['煎鮭魚', '大西洋鮭魚（烤／煎）'], ['烤鮭魚', '大西洋鮭魚（烤／煎）'],
      ['虱目魚', '虱目魚肚（煎／烤）'], ['乾煎虱目魚肚', '虱目魚肚（煎／烤）'],
      ['吳郭魚', '吳郭魚（蒸／烤）'], ['台灣鯛', '吳郭魚（蒸／烤）'], ['鯛魚片', '吳郭魚（蒸／烤）'],
      ['番薯葉', '地瓜葉（燙）'], ['燙地瓜葉', '地瓜葉（燙）'], ['玉米筍', '玉米筍（燙）'],
      ['小黃瓜', '小黃瓜（生）'], ['小番茄', '小番茄'], ['泡菜', '韓式泡菜'],
      ['無糖黑豆漿', '黑豆漿（無糖）'], ['無糖燕麥奶', '燕麥奶（無糖）'], ['乳清蛋白', '乳清蛋白粉（原味）'],
      ['舒肥雞胸', '雞胸（去皮，水煮）'], ['水餃', '水餃（高麗菜，熟）'], ['毛豆', '毛豆（煮）'],
      ['義大利麵', '義大利麵（煮）'], ['鱈魚', '真鱈（烤）'], ['清蒸鱈魚', '真鱈（烤）'],
      ['米血糕', '豬血糕'], ['溏心蛋', '溫泉蛋'], ['海帶', '海帶（滷）'], ['滷海帶', '海帶（滷）'],
      ['海帶結', '海帶（滷）'], ['海帶芽', '海帶芽（燙）'],
      ['滷豆皮', '豆腐皮'], ['濕豆皮', '豆腐皮'], ['生豆皮', '豆腐皮'], ['滷豆包', '豆腐皮'], ['濕豆包', '豆腐皮'],
      ['生豆包', '豆腐皮'], ['無糖原味優格', '優格（原味，無糖）']
    ];
    for (const [name, expected] of cases) assert.equal(find('', name), expected, name);
    // R323 虱目魚肚（煎／烤） uses cooked dry-heat yield conversion (yield 0.79, 80% fat retention) from TFND J0401201
    const milkfish = fn('findFood')('虱目魚肚（煎／烤）');
    assert.deepEqual([milkfish.p, milkfish.c, milkfish.f], [22.0, 0.0, 30.0]);
    assert.match(milkfish.srcName, /熟化換算.*J0401201$/);
    // Non-fried 濕豆包 / 滷豆包 keep 豆腐皮 end-to-end AND retain pan-fry / stir-fry cooking oil (not forced to plain)
    const wetPlain = one({ name: '濕豆包', method: 'plain', foodType: 'other' });
    assert.equal(wetPlain.src.key, '豆腐皮');
    assert.equal(wetPlain.src.oilG, 0);
    const wetPan = one({ name: '濕豆包', method: 'panfry', foodType: 'other' });
    assert.equal(wetPan.src.key, '豆腐皮');
    assert.equal(wetPan.src.method, 'panfry');
    assert.equal(wetPan.src.sub, 'panfry_tofu');
    assert.ok(wetPan.src.oilG > 3, `expected pan-fry oil on 濕豆包, got ${wetPan.src.oilG}`);
    // 原味蛋餅 is panfry asCooked so combinePrecise does not double-add panfry oil
    const crepe = one({ name: '原味蛋餅', method: 'panfry', foodType: 'starch' });
    assert.equal(crepe.src.key, '原味蛋餅');
    assert.equal(crepe.src.oilG, 0);
  });

  test('stripTrailingCount, drink sweetness, cooking prefixes, veg fallback and negative guards', () => {
    const strip = fn('stripTrailingCount');
    assert.equal(strip('無糖豆漿 375ml'), '無糖豆漿');
    assert.equal(strip('煎鮭魚 150g'), '煎鮭魚');
    assert.equal(strip('煎鮭魚 150克'), '煎鮭魚');
    assert.equal(strip('水煮雞胸 150G'), '水煮雞胸');
    assert.equal(strip('無糖黑豆漿 1 瓶'), '無糖黑豆漿');
    assert.equal(strip('烤白吐司 兩片（少油）'), '烤白吐司');
    assert.equal(strip('無糖拿鐵 大杯（去冰）'), '無糖拿鐵');
    assert.equal(strip('白飯（半碗）'), '白飯');
    assert.equal(strip('雞胸（去皮，水煮）'), '雞胸（去皮，水煮）');
    assert.equal(strip('紅茶（無糖）'), '紅茶（無糖）');
    assert.equal(strip('地瓜（烤，去皮）'), '地瓜（烤，去皮）');

    // Measure units 克 / G / KG & skinless non-meat_fat rows still match cleanly
    assert.equal(find('', '煎鮭魚 150克'), '大西洋鮭魚（烤／煎）');
    assert.equal(find('', '煎鮭魚 150G'), '大西洋鮭魚（烤／煎）');
    assert.equal(find('', '水煮雞胸 150G'), '雞胸（去皮，水煮）');
    assert.equal(find('', '烤地瓜（去皮）'), '地瓜（烤，去皮）');
    assert.equal(find('', '蘋果（去皮）'), '蘋果');

    // Drink sweetness & stacked suffixes
    assert.equal(find('', '無糖拿鐵大杯'), '拿鐵（無糖）');
    assert.equal(find('', '無糖拿鐵 大杯（去冰）'), '拿鐵（無糖）');
    assert.equal(find('', '無糖拿鐵（熱飲）'), '拿鐵（無糖）');
    assert.equal(find('', '半糖珍珠奶茶（微冰）'), '珍珠奶茶（半糖）');
    assert.equal(find('', '微糖珍奶 700ml'), '珍珠奶茶（微糖）');
    assert.equal(find('', '無糖鮮奶茶（熱）'), '鮮奶茶（無糖）');
    assert.equal(find('', '半糖烏龍奶茶中杯'), '烏龍奶茶（半糖）');
    assert.equal(find('', '無糖紅茶（去冰）'), '紅茶（無糖）');
    assert.equal(find('', '無糖綠茶 500mL'), '綠茶（無糖）');

    // Cooking prefixes & plain-veg stir-fry fallback
    assert.equal(find('', '炒空心菜'), '空心菜（燙）');
    assert.equal(find('', '蒜炒地瓜葉'), '地瓜葉（燙）');
    assert.equal(find('', '清炒玉米筍'), '玉米筍（燙）');
    assert.equal(find('', '炒高麗菜'), '高麗菜（炒）');
    assert.equal(find('', '清蒸蛤蜊'), '蛤蜊（蒸）');
    assert.equal(find('', '碳烤秋刀魚'), '秋刀魚（烤）');
    assert.equal(find('', '氣炸地瓜'), '地瓜（烤，去皮）');
    assert.equal(find('', '香煎鯖魚'), '鯖魚（烤／煎）');
    assert.equal(find('', '酥炸茄子'), '茄子（炸，裹粉）');
    assert.equal(find('', '舒肥雞里肌'), '雞里肌（水煮）');
    // Stir-fried empty-water-spinach via plain-veg fallback gets stir-fry oil added by combinePrecise
    const stirVeg = one({ name: '炒空心菜', method: 'stirfry', foodType: 'veg' });
    assert.equal(stirVeg.src.key, '空心菜（燙）');
    assert.ok(stirVeg.src.oilG > 3, `expected stirfry oil on plain veg fallback, got ${stirVeg.src.oilG}`);

    // Liquid whey shake guards (never match 78.1% dry powder onto liquid shakes)
    for (const shake of ['乳清蛋白 350ml', '乳清蛋白 1 杯', '乳清 1 瓶', '乳清蛋白飲', '乳清蛋白奶昔']) {
      assert.equal(find('', shake), null, `liquid whey guard failed for ${shake}`);
    }
    assert.equal(find('', '乳清蛋白粉 30g'), '乳清蛋白粉（原味）');
    assert.equal(find('乳清蛋白粉（原味）', '乳清蛋白 350ml'), '乳清蛋白粉（原味）');
    const liquidShake = one({
      name: '乳清蛋白', weight: 350, weightLow: 350, weightHigh: 350,
      proteinPer100g: 7, carbsPer100g: 2, fatPer100g: 1, foodType: 'drink', method: 'plain'
    });
    assert.equal(liquidShake.src.kind, 'model');
    assert.equal(liquidShake.src.key, '');
    assert.ok(liquidShake.p < 30, `liquid whey shake should use model macros (~24.5g P), got ${liquidShake.p}g`);
    const dryScoop = one({ name: '乳清蛋白', weight: 30, weightLow: 30, weightHigh: 30, foodType: 'other', method: 'plain' });
    assert.equal(dryScoop.src.key, '乳清蛋白粉（原味）');

    // Skinless meat_fat & sous-vide thigh guards + composite dish negative guards
    for (const neg of [
      '烤雞翅（去皮）', '茶鵝（去皮）', '滷豬腳（去皮）', '舒肥雞腿',
      '香雞蛋吐司', '滷雞腿', '烤鴨飯', '煎餃', '炸雞排', '咖哩雞飯', '滷排骨', '炒米粉', '炒烏龍麵', '烤雞腿'
    ]) {
      assert.equal(find('', neg), null, `negative guard failed for ${neg}`);
    }
  });
});


