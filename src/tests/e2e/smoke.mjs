/**
 * End-to-end smoke tests on the BUILT page (dist/index.html), with Gemini replaced by fixed answers.
 * Needs Playwright with Chromium (npm i playwright && npx playwright install chromium).
 *   node build.mjs && node tests/e2e/smoke.mjs            (from src/)
 * Exit code 0 = all passed. Screenshots of failures go to tests/e2e/out/ (not committed).
 */
import { createServer } from 'node:http';
import { readFileSync, existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const HERE = path.dirname(fileURLToPath(import.meta.url));
const DIST = path.join(HERE, '..', '..', 'dist');
const OUT = path.join(HERE, 'out');
const PAGE = 'index.html';
if (!existsSync(path.join(DIST, PAGE))) { console.error(`Build first: dist/${PAGE} not found`); process.exit(2); }
mkdirSync(OUT, { recursive: true });

// A static server: localStorage is unreliable on file:// pages.
const TYPES = { '.html': 'text/html; charset=utf-8', '.json': 'application/json', '.webmanifest': 'application/json', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.svg': 'image/svg+xml' };
const server = createServer((req, res) => {
  const file = path.join(DIST, decodeURIComponent(new URL(req.url, 'http://x').pathname).replace(/^\/+/, '') || 'index.html');
  if (!file.startsWith(DIST) || !existsSync(file)) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
  res.end(readFileSync(file));
}).listen(0);
const BASE = `http://127.0.0.1:${server.address().port}/${PAGE}`;

/** A 1×1 JPEG, enough for the upload path. */
const PHOTO = Buffer.from('/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=', 'base64');

const item = over => ({ name: '品項', fromLabel: false, published: false, foodKey: '', method: 'plain', foodType: 'meat', portionText: '一塊',
  weightLow: 90, weight: 100, weightHigh: 110, proteinPer100g: 20, carbsPer100g: 0, fatPer100g: 5, ...over });
const geminiReply = obj => ({ candidates: [{ content: { parts: [{ text: JSON.stringify(obj) }] }, finishReason: 'STOP' }], usageMetadata: {} });

/** Routes Gemini: `answer(body, model)` returns the object the model "writes". Requests are recorded. */
async function fakeGemini(page, answer) {
  const calls = [];
  await page.route('**/generativelanguage.googleapis.com/**', async route => {
    const url = route.request().url(), model = decodeURIComponent(url.match(/models\/([^:?]+)/)?.[1] || '');
    if (!url.includes(':generateContent')) return route.fulfill({ json: { models: [] } });
    const body = route.request().postDataJSON();
    calls.push({ model, body });
    return route.fulfill({ json: geminiReply(answer(body, model)) });
  });
  return calls;
}

async function freshPage(browser, storage = {}) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: 'zh-TW' });
  await ctx.addInitScript(s => {
    if (sessionStorage.getItem('seeded')) return;
    sessionStorage.setItem('seeded', '1');
    localStorage.clear();
    for (const [k, v] of Object.entries(s)) localStorage.setItem(k, v);
  }, {
    nutrilens_apikey_v1: 'TEST-KEY', nutrilens_apimodel_v1: 'gemini-3.5-flash-lite',
    nutrilens_onboarding_v1: JSON.stringify({ status: 'done' }), nutrilens_search_off_until_v1: String(Date.now() + 3600e3), ...storage
  });
  const page = await ctx.newPage();
  page.on('pageerror', e => { page.errors = [...(page.errors || []), String(e)]; });
  return page;
}

/** Uploads one photo, runs the analysis and opens the result. Returns the Gemini calls. */
async function analyse(page, answer) {
  const calls = await fakeGemini(page, answer);
  await page.goto(BASE);
  await page.setInputFiles('[data-upload="0"]', { name: 'meal.jpg', mimeType: 'image/jpeg', buffer: PHOTO });
  await page.waitForSelector('#preview0:not(.hidden)');
  await page.click('#analyzeBtn');
  await page.locator('[data-action="job-open"]').first().click({ timeout: 15000 });
  await page.waitForSelector('#resTableBody > [data-idx]');
  return calls;
}
const totals = page => page.evaluate(() => ['Cal', 'P', 'C', 'F']
  .map(k => Number(document.getElementById('resTotal' + k).textContent.replace(/,/g, ''))));

const tests = [];
const it = (name, fn) => tests.push({ name, fn });

it('precise analysis: three requests, table values, result editor shows the items', async browser => {
  const page = await freshPage(browser);
  const calls = await analyse(page, (body, model) => (body.generationConfig.responseSchema.properties.items
    ? { reasoning: 'r', name: '便當', packageKcal: 0, items: [item({ name: '白飯', foodKey: '白飯', foodType: 'starch', weight: 200 }), item({ name: '去皮雞腿' })] }
    : { estimates: [{ index: 1, geo: '', weight: 200, method: 'plain' }, { index: 2, geo: '', weight: 100, method: 'plain' }] }));
  if (calls.length !== 3) throw new Error(`expected 3 Gemini calls, got ${calls.length}`);
  if (calls.some(c => JSON.stringify(c.body).includes('TEST-KEY'))) throw new Error('API key leaked into the body');
  const rows = await page.locator('#resTableBody > [data-idx]').count();
  if (rows !== 2) throw new Error(`expected 2 items, got ${rows}`);
  const [cal, p] = await totals(page);
  // 白飯 200 g from the table (3.1 / 41 / 0.3) + 100 g at 20 / 0 / 5  →  P 26.2, C 82, F 5.6 → 483 kcal
  if (Math.abs(cal - 483) > 2 || Math.abs(p - 26) > 1) throw new Error(`totals ${cal} kcal / P ${p}`);
  // Fat ledger: where the fat comes from and its range (js/fat.js)
  const ledger = await page.locator('#resFatLedger').innerText();
  if (!/脂肪 6 g/.test(ledger) || !/可能範圍/.test(ledger)) throw new Error(`fat ledger: ${ledger}`);
  return page;
});

it('package total: only the package\'s items are scaled, the drink beside it is not', async browser => {
  const page = await freshPage(browser);
  await analyse(page, body => (body.generationConfig.responseSchema.properties.items
    ? { reasoning: 'r', name: '飯糰＋豆漿', packageKcal: 209, items: [
      item({ name: '飯糰', inPackage: true, proteinPer100g: 5, carbsPer100g: 35, fatPer100g: 2.2222 }),        // 180 kcal → 209
      item({ name: '店家特製飲料', inPackage: false, proteinPer100g: 10, carbsPer100g: 10, fatPer100g: 6.6667 })] } // 140 kcal, unchanged
    : { estimates: [{ index: 1, geo: '', weight: 100, method: 'plain' }, { index: 2, geo: '', weight: 100, method: 'plain' }] }));
  const [cal] = await totals(page);
  if (Math.abs(cal - 349) > 2) throw new Error(`total ${cal} kcal, expected 349 (209 + 140)`);
  const text = await page.locator('#resTableBody').innerText();
  if (!text.includes('209')) throw new Error('the package correction note is missing');
  return page;
});

it('label slot: sent at 1280 px, kept on the device at 1024 px; other slots 1024 px', async browser => {
  const page = await freshPage(browser);
  const calls = await fakeGemini(page, body => (body.generationConfig.responseSchema.properties.items
    ? { reasoning: 'r', name: 'x', packageKcal: 0, items: [item()] } : { estimates: [{ index: 1, geo: '', weight: 100, method: 'plain' }] }));
  await page.goto(BASE);
  // A 2000 × 1500 photo in slot 0 and in the label slot (2).
  const bytes = await page.evaluate(() => new Promise(res => {
    const c = Object.assign(document.createElement('canvas'), { width: 2000, height: 1500 });
    c.getContext('2d').fillRect(0, 0, 10, 10);
    c.toBlob(async blob => res(Array.from(new Uint8Array(await blob.arrayBuffer()))), 'image/jpeg', 0.9);
  }));
  const buffer = Buffer.from(bytes);
  for (const slot of [0, 2]) await page.setInputFiles(`[data-upload="${slot}"]`, { name: 'p.jpg', mimeType: 'image/jpeg', buffer });
  await page.waitForSelector('#preview2:not(.hidden)');
  await page.click('#analyzeBtn');
  await page.locator('[data-action="job-open"]').first().click({ timeout: 15000 });
  const sent = calls[0].body.contents[0].parts.filter(p => p.inline_data).map(p => p.inline_data.data);
  const dims = await page.evaluate(async list => Promise.all(list.map(d => new Promise(res => {
    const img = new Image(); img.onload = () => res(Math.max(img.width, img.height)); img.src = 'data:image/jpeg;base64,' + d;
  }))), sent);
  if (dims.join() !== '1024,1280') throw new Error(`sent sizes ${dims}, expected 1024,1280`);
  const kept = await page.evaluate(async () => {
    const job = JSON.parse(localStorage.getItem('nutrilens_jobs_v1'))[0];
    const rec = await photoStore.get(job.id);
    return Promise.all(rec.images.map(src => new Promise(res => { const img = new Image(); img.onload = () => res(Math.max(img.width, img.height)); img.src = src; })));
  });
  if (kept.join() !== '1024,1024') throw new Error(`kept sizes ${kept}, expected 1024,1024`);
  return page;
});

it('saving the analysis adds a meal to today, shown as a plate with its photo; the empty plate opens the picker', async browser => {
  const page = await freshPage(browser);
  await analyse(page, body => (body.generationConfig.responseSchema.properties.items
    ? { reasoning: 'r', name: '雞胸', packageKcal: 0, items: [item({ name: '雞胸' })] } : { estimates: [{ index: 1, geo: '', weight: 100, method: 'plain' }] }));
  await page.click('[data-action="save-meal"]');
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('nutrilens_meals_v1') || '[]').some(m => m.name === '雞胸'));
  await page.waitForSelector('#plateStrip [data-photo-thumb]:not(.hidden) img[src^="data:image/"]');
  await page.click('#plateStrip [data-action="shoot-meal"]');
  await page.waitForSelector('#captureChoiceModal.open', { timeout: 3000 });
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser', { timeout: 3000 }),
    page.click('#captureChoiceModal [data-action="capture-choice-gallery"]')
  ]);
  if (!chooser) throw new Error('the empty plate capture choice did not open the photo picker');
  return page;
});

it('backup carries the meal photos, and restoring it in an empty browser brings them back', async browser => {
  const page = await freshPage(browser);
  await analyse(page, body => (body.generationConfig.responseSchema.properties.items
    ? { reasoning: 'r', name: '雞胸', packageKcal: 0, items: [item({ name: '雞胸' })] } : { estimates: [{ index: 1, geo: '', weight: 100, method: 'plain' }] }));
  await page.click('[data-action="save-meal"]');
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('nutrilens_meals_v1') || '[]').some(m => m.name === '雞胸' && m.photoId));
  const [download] = await Promise.all([page.waitForEvent('download'), page.evaluate(() => exportJSON())]);
  const file = path.join(OUT, 'backup.json');
  await download.saveAs(file);
  const backup = JSON.parse(readFileSync(file, 'utf8'));
  const meal = backup.meals.find(m => m.name === '雞胸');
  if (!backup.photos?.some(p => p.id === meal.photoId && p.images[0].startsWith('data:image/'))) throw new Error('no photo in the backup');
  const fresh = await freshPage(browser, { nutrilens_meals_v1: '[]', nutrilens_cleared_flag_v1: 'true' });
  await fresh.goto(BASE);
  await fresh.evaluate(() => indexedDB.deleteDatabase('nutrilens_photos'));
  await fresh.setInputFiles('#importFile', file);
  await fresh.waitForFunction(id => photoStore.get(id).then(r => !!r?.images?.length), meal.photoId, { timeout: 10000 });
  await page.close();
  return fresh;
});

it('meal suggestions: request, nutrients computed by the app, no log button', async browser => {
  const page = await freshPage(browser);
  const food = over => ({ name: '雞胸', portion: '1 片', grams: 150, published: false, foodKey: '', method: 'plain', foodType: 'meat',
    proteinPer100g: 25, carbsPer100g: 0, fatPer100g: 2, ...over });
  const calls = await fakeGemini(page, body => {
    const slot = body.contents[0].parts[0].text.match(/^- (\w+):/m)[1];
    const opt = t => ({ title: t, place: '便利商店', why: 'w', foods: [food(), food({ name: '白飯', foodKey: '白飯', grams: 250, foodType: 'starch' })] });
    return { meals: [{ slot, options: [opt('A'), opt('B'), opt('C')] }], tip: '' };
  });
  await page.goto(BASE);
  await page.click('[data-action="open-suggest"]');
  await page.click('[data-action="suggest-run"]');
  await page.waitForFunction(() => document.querySelector('#suggestResult')?.textContent.includes('白飯'), null, { timeout: 15000 });
  if (calls.length < 1) throw new Error('no suggestion request');
  if (await page.locator('#suggestResult [data-action="save-meal"]').count()) throw new Error('suggestions must not offer logging');
  return page;
});

it('meal suggestions: an option far off target is sent back once, with the app\'s numbers food by food', async browser => {
  const page = await freshPage(browser);
  const food = over => ({ name: '茶葉蛋', portion: '1 顆', grams: 55, published: false, foodKey: '', method: 'plain', foodType: 'other',
    proteinPer100g: 12, carbsPer100g: 1, fatPer100g: 9, ...over });
  const calls = await fakeGemini(page, body => {
    const text = body.contents[0].parts[0].text, slot = text.match(/^- (\w+):/m)[1];
    const grams = text.includes('Your previous answer') ? 2000 : 55;            // the first answer is far too small
    return { meals: [{ slot, options: [{ title: 'A', place: '超商', why: 'w', foods: [food({ grams })] }] }], tip: '' };
  });
  await page.goto(BASE);
  await page.click('[data-action="open-suggest"]');
  await page.click('[data-action="suggest-run"]');
  await page.waitForFunction(() => document.querySelector('#suggestResult')?.textContent.includes('茶葉蛋'), null, { timeout: 15000 });
  if (calls.length !== 2) throw new Error(`expected 2 requests (answer + one correction), got ${calls.length}`);
  const fix = calls[1].body.contents[0].parts[0].text;
  if (!/Foods: 茶葉蛋 55 g → \d+ kcal/.test(fix)) throw new Error('correction request lacks the food-by-food numbers');
  return page;
});

it('logging a weight 3 kg away from the one the goals used brings up the recalculate reminder', async browser => {
  const page = await freshPage(browser, { nutrilens_cleared_flag_v1: 'true' });
  await page.goto(BASE);
  await page.evaluate(() => { db.saveCalcProfile({ ...db.calcProfile(), weight: 89.5 }); renderAll(); });
  await page.fill('#dailyWeightInput', '86.5'); await page.evaluate(() => logWeightFromForm());
  if (await page.evaluate(() => db.calcProfile().weight) !== 89.5) throw new Error('logging a weight changed the goal profile');
  if (!(await page.textContent('#appBanner')).includes('86.5')) throw new Error('no recalculate reminder');
  return page;
});

it('no JavaScript errors on load in English and dark mode', async browser => {
  const page = await freshPage(browser, { nutrilens_lang_v1: 'en', nutrilens_theme_v1: 'dark' });
  await page.goto(BASE);
  await page.waitForTimeout(500);
  return page;
});

it('toast: sits below the header bar, mouse-drag > 90px dismisses it, and Undo tap restores deleted meal cleanly', async browser => {
  const page = await freshPage(browser);
  await page.goto(BASE);
  await page.evaluate(() => {
    const today = todayStr();
    db.saveMeals([{ id: 'm-swipe-1', date: today, time: '12:00', name: '雞胸沙拉', cal: 420, p: 40, c: 30, f: 14, items: [] }]);
    renderAll();
  });

  // 1. Toggle theme -> toast appears below the top header bar, then drag > 90px horizontally to dismiss.
  await page.click('#menuBtn');
  await page.click('[data-action="toggle-theme"]');
  const toastLoc = page.locator('#toastContainer .toast-item').first();
  await toastLoc.waitFor({ state: 'visible' });
  const headerBox = await page.locator('header').boundingBox();
  const toastBox = await toastLoc.boundingBox();
  if (!headerBox || !toastBox || toastBox.y < headerBox.y + headerBox.height - 1) {
    throw new Error(`toast overlapped header: toast.y=${toastBox?.y}, header.bottom=${headerBox ? headerBox.y + headerBox.height : 'none'}`);
  }
  const startX = toastBox.x + toastBox.width * 0.4, startY = toastBox.y + toastBox.height * 0.5;
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(startX + 110, startY, { steps: 8 });
  await page.mouse.up();
  await page.waitForFunction(() => document.querySelectorAll('#toastContainer .toast-item').length === 0, null, { timeout: 2000 });

  // 2. Delete meal (reveal swipe tray via desktop ⋯ toggle -> edit modal -> delete) -> Undo toast appears & restores meal.
  await page.locator('[data-meal-id="m-swipe-1"]').hover();
  await page.click('[data-action="swipe-toggle"][data-id="m-swipe-1"]');
  await page.click('[data-action="edit-meal"][data-id="m-swipe-1"]');
  await page.click('[data-action="delete-meal-edit"]');
  const undoToast = page.locator('#toastContainer .toast-item[data-toast-kind="action"]');
  await undoToast.waitFor({ state: 'visible' });
  await page.click('#menuBtn');
  await page.click('[data-action="toggle-theme"]');
  if (await page.locator('#toastContainer .toast-item').count() !== 2) {
    throw new Error('expected active Undo toast + latest routine toast (2 stacked)');
  }
  await undoToast.locator('button', { hasText: '復原' }).click();
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('nutrilens_meals_v1') || '[]').some(m => m.id === 'm-swipe-1'), null, { timeout: 2000 });
  return page;
});

it('a11y: modal inert/focus-trap/restore, dirty Escape guard, menu/tab keyboard nav, password toggle & validation', async browser => {
  const page = await freshPage(browser);
  await page.goto(BASE);

  // 1. Menu keyboard navigation + Escape restores focus to #menuBtn
  await page.focus('#menuBtn');
  await page.keyboard.press('ArrowDown');
  if (await page.evaluate(() => document.activeElement?.getAttribute('role') !== 'menuitem')) {
    throw new Error('ArrowDown on #menuBtn must focus first menuitem');
  }
  await page.keyboard.press('Escape');
  if (await page.evaluate(() => document.activeElement?.id !== 'menuBtn')) {
    throw new Error('Escape in #appMenu must restore focus to #menuBtn');
  }

  // 2. Open #goalModal: background inert, initial focus on #goalModalTitle, Shift+Tab traps inside modal
  await page.click('#menuBtn');
  await page.click('[data-action="open-modal"][data-modal="goalModal"]');
  const modalState = await page.evaluate(() => ({
    headerInert: document.querySelector('header').inert,
    mainInert: document.querySelector('main').inert,
    activeId: document.activeElement?.id
  }));
  if (!modalState.headerInert || !modalState.mainInert) throw new Error('background must be inert while #goalModal is open');
  if (modalState.activeId !== 'goalModalTitle') throw new Error(`expected focus on goalModalTitle, got ${modalState.activeId}`);
  await page.keyboard.press('Shift+Tab');
  if (await page.evaluate(() => !document.getElementById('goalModal').contains(document.activeElement))) {
    throw new Error('Shift+Tab escaped #goalModal focus trap');
  }

  // 3. Dirty #goalModal blocks first Escape, closes on second Escape, clears inert and restores focus to #menuBtn
  await page.click('#goalModal [data-action="calc-step"][data-key="weight"][data-dir="1"]');
  await page.keyboard.press('Escape');
  if (await page.evaluate(() => !document.getElementById('goalModal').classList.contains('open'))) {
    throw new Error('dirty #goalModal must block first Escape');
  }
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.getElementById('goalModal').classList.contains('open'));
  const afterClose = await page.evaluate(() => ({
    headerInert: document.querySelector('header').inert,
    mainInert: document.querySelector('main').inert,
    activeId: document.activeElement?.id
  }));
  if (afterClose.headerInert || afterClose.mainInert) throw new Error('inert must clear after closing #goalModal');
  if (afterClose.activeId !== 'menuBtn') throw new Error(`expected focus restored to menuBtn, got ${afterClose.activeId}`);

  // 4. Tablist ArrowRight switches tab with roving tabindex
  await page.focus('#tab-today');
  await page.keyboard.press('ArrowRight');
  const tabState = await page.evaluate(() => ({
    activeId: document.activeElement?.id,
    todayIdx: document.getElementById('tab-today').getAttribute('tabindex'),
    histIdx: document.getElementById('tab-history').getAttribute('tabindex')
  }));
  if (tabState.activeId !== 'tab-history' || tabState.todayIdx !== '-1' || tabState.histIdx !== '0') {
    throw new Error(`roving tabindex failed: ${JSON.stringify(tabState)}`);
  }

  // 5. #apiModal password eye toggle & #dataModal sr-only #importFile
  await page.click('#menuBtn');
  await page.click('[data-action="open-modal"][data-modal="apiModal"]');
  await page.click('#apiKeyEyeBtn');
  if (await page.evaluate(() => document.getElementById('apiKeyInput').type !== 'text')) {
    throw new Error('#apiKeyEyeBtn must toggle password visibility');
  }
  await page.keyboard.press('Escape');
  await page.click('#menuBtn');
  await page.click('#appMenu [data-action="open-modal"][data-modal="dataModal"]');
  if (await page.evaluate(() => document.getElementById('importFile').classList.contains('hidden'))) {
    throw new Error('#importFile must use sr-only, not hidden');
  }
  await page.keyboard.press('Escape');

  // 6. Weight form invalid input sets aria-invalid + shows inline error + focuses field
  await page.fill('#dailyWeightInput', '999');
  await page.click('#weightForm button[type="submit"]');
  const errState = await page.evaluate(() => ({
    invalid: document.getElementById('dailyWeightInput').getAttribute('aria-invalid'),
    errVisible: !document.getElementById('weightError').classList.contains('hidden'),
    activeId: document.activeElement?.id
  }));
  if (errState.invalid !== 'true' || !errState.errVisible || errState.activeId !== 'dailyWeightInput') {
    throw new Error(`weight validation a11y failed: ${JSON.stringify(errState)}`);
  }
  return page;
});

it('daily UX flow: auto-open analysis, 0g round-trip, add/discard, dataModal 3 tabs, history tab separation & URL sync', async browser => {
  const page = await freshPage(browser);
  await fakeGemini(page, body => (body.generationConfig.responseSchema.properties.items
    ? { reasoning: 'r', name: '雞胸便當', packageKcal: 0, items: [item({ name: '雞胸', weight: 100 })] }
    : { estimates: [{ index: 1, geo: '', weight: 100, method: 'plain' }] }));
  await page.goto(BASE);

  // 1. Auto-open finished analysis without clicking job-open; 0 g zeroes then 100 g restores; add item + dirty discard confirmTwice.
  await page.setInputFiles('[data-upload="0"]', { name: 'meal.jpg', mimeType: 'image/jpeg', buffer: PHOTO });
  await page.waitForSelector('#preview0:not(.hidden)');
  await page.click('#analyzeBtn');
  await page.waitForSelector('#analysisResultBox:not(.hidden)', { timeout: 15000 });
  const weightInput = page.locator('#resTableBody > [data-idx="0"] [data-item="weight"]');
  await weightInput.fill('0');
  if ((await totals(page))[0] !== 0) throw new Error('0 g must zero meal kcal');
  await weightInput.fill('100');
  if ((await totals(page))[0] <= 0) throw new Error('restoring 100 g must restore kcal from density');
  await page.click('[data-action="add-analysis-item"]');
  if (await page.locator('#resTableBody > [data-idx]').count() !== 2) throw new Error('add-analysis-item must add row');
  await page.click('[data-action="discard-analysis"]');
  if (await page.locator('#analysisResultBox').evaluate(el => el.classList.contains('hidden'))) {
    throw new Error('dirty discard-analysis must require second click');
  }
  await page.click('[data-action="discard-analysis"]');
  await page.waitForSelector('#analysisResultBox', { state: 'hidden' });

  // 2. Date nav shows Today button + URL ?date= with no header overflow or #menuBtn clipping at 360px/390px in zh/en.
  await page.click('[data-action="date-prev"]');
  await page.waitForSelector('#todayJumpBtn:not(.hidden)');
  await page.waitForSelector('#timelineDateNote:not(.hidden)');
  if (!page.url().includes('date=')) throw new Error(`expected date= in URL, got ${page.url()}`);
  for (const [vw, vh] of [[360, 800], [390, 844]]) {
    await page.setViewportSize({ width: vw, height: vh });
    for (const l of ['zh', 'en']) {
      await page.evaluate(code => applyLanguage(code), l);
      const m = await page.evaluate(() => ({
        w: window.innerWidth,
        sw: document.documentElement.scrollWidth,
        hsw: document.querySelector('header').scrollWidth,
        todayLeft: document.getElementById('todayJumpBtn').getBoundingClientRect().left,
        menuRight: document.getElementById('menuBtn').getBoundingClientRect().right
      }));
      if (m.sw > m.w || m.hsw > m.w || m.menuRight > m.w || m.todayLeft < 0) {
        throw new Error(`header overflow at ${vw}x${vh} (${l}): ${JSON.stringify(m)}`);
      }
    }
  }
  await page.evaluate(() => applyLanguage('zh'));
  await page.click('#todayJumpBtn');
  await page.waitForSelector('#todayJumpBtn', { state: 'hidden' });
  await page.click('#tab-history');
  await page.waitForSelector('#favoritesBar', { state: 'hidden' });
  if (!page.url().includes('tab=history')) throw new Error(`expected tab=history in URL, got ${page.url()}`);

  // 3. #dataModal 3 tabs switch cleanly with keyboard and clicks; #favForm shows labels + optional C/F.
  await page.click('#menuBtn');
  await page.click('#appMenu [data-action="open-modal"][data-modal="dataModal"]');
  await page.focus('#dataTab-favs');
  await page.keyboard.press('ArrowRight');
  await page.waitForSelector('#dataPanel-backup:not(.hidden)');
  await page.click('#dataTab-favs');
  await page.click('[data-action="toggle-fav-form"]');
  await page.fill('#newFavName', '燕麥拿鐵');
  await page.fill('#newFavCal', '260');
  await page.fill('#newFavP', '12');
  await page.fill('#newFavC', '30');
  await page.fill('#newFavF', '9');
  await page.click('#favForm button[type="submit"]');
  if (!(await page.textContent('#favManageList')).includes('燕麥拿鐵')) throw new Error('custom favorite with C/F not saved');
  return page;
});

const browser = await chromium.launch();
let failed = 0;
for (const t of tests) {
  let page;
  try {
    page = await t.fn(browser);
    if (page?.errors?.length) throw new Error(`page errors: ${page.errors.join(' | ')}`);
    console.log(`ok - ${t.name}`);
  } catch (e) {
    failed++;
    console.log(`not ok - ${t.name}\n  ${String(e.message || e).split('\n')[0]}`);
    try { await (page || (await browser.contexts().at(-1)?.pages())?.at(-1))?.screenshot({ path: path.join(OUT, `${tests.indexOf(t)}.png`) }); } catch { /* best effort */ }
  }
  for (const c of browser.contexts()) await c.close();
}
await browser.close(); server.close();
console.log(failed ? `${failed} of ${tests.length} failed` : `all ${tests.length} passed`);
process.exit(failed ? 1 : 0);
