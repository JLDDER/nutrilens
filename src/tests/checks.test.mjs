/**
 * Static checks on the source (no browser): ids, buttons, i18n keys, data-action handlers, #id references and
 * line length. Run from src/: node --test "tests/*.test.mjs"
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadApp } from './load.mjs';

const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = f => readFileSync(path.join(SRC, f), 'utf8');
const html = read('index.html');
const JS_FILES = ['js/app.js', 'js/chart.js', 'js/photos.js', 'js/i18n.js', 'js/foods.js', 'js/fat.js'];
const js = Object.fromEntries(JS_FILES.map(f => [f, read(f)]));
const allJs = Object.values(js).join('\n');
/** The scripts without comments, so examples written in comments (data-action="name") are not taken as uses. */
const code = allJs.replace(/(^|\s)\/\*[\s\S]*?\*\//g, '$1').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1');
const app = loadApp();
const MAX_LINE = 160;

const matches = (text, re) => [...text.matchAll(re)].map(m => m[1]);
/** Literal values only: anything built with ${…} is checked where it is used, not here. */
const literal = v => !v.includes('${');

test('element ids in index.html are unique', () => {
  const ids = matches(html, /\sid="([^"]+)"/g).filter(literal);
  const dupes = ids.filter((id, i) => ids.indexOf(id) !== i);
  assert.deepEqual([...new Set(dupes)], []);
});

test('every <button> declares a type', () => {
  const missing = [html, allJs].flatMap(t => [...t.matchAll(/<button\b[^>]*>/g)].map(m => m[0]).filter(tag => !/\stype=/.test(tag)));
  assert.deepEqual(missing, []);
});

test('zh and en have the same keys', () => {
  const I18N = app.get('I18N');
  const zh = Object.keys(I18N.zh), en = Object.keys(I18N.en);
  assert.deepEqual(zh.filter(k => !en.includes(k)), [], 'missing in en');
  assert.deepEqual(en.filter(k => !zh.includes(k)), [], 'missing in zh');
});

test('every literal translation key used is defined', () => {
  const I18N = app.get('I18N');
  const used = new Set([
    ...matches(code, /\bt\('(\w+)'\s*[,)]/g),
    ...matches(html + code, /data-i18n(?:-placeholder|-title|-aria-label)?="([\w]+)"/g)
  ]);
  assert.deepEqual([...used].filter(k => !(k in I18N.zh)), []);
});

test('every literal data-action has a handler', () => {
  const ACTIONS = app.get('ACTIONS');
  const used = new Set(matches(html + code, /data-action="([^"]+)"/g).filter(literal));
  assert.deepEqual([...used].filter(a => typeof ACTIONS[a] !== 'function'), []);
});

test('every literal #id the scripts look up exists', () => {
  // Ids written as id="…" or passed as a plain string to a template helper (numField('obAge', …)).
  const defined = new Set([...matches(html + code, /\sid="([^"]+)"/g).filter(literal), ...matches(code, /'([\w-]+)'/g)]);
  const looked = new Set([
    ...matches(allJs, /\$\('#([\w-]+)'\)/g),
    ...matches(allJs, /getElementById\('([\w-]+)'\)/g)
  ]);
  assert.deepEqual([...looked].filter(id => !defined.has(id)), []);
});

test('backup import inputs use sr-only instead of class="hidden" for keyboard accessibility', () => {
  const importInput = html.match(/<input\b[^>]*id="importFile"[^>]*>/)?.[0] || '';
  const obImportInput = js['js/app.js'].match(/<input\b[^>]*id="obImportFile"[^>]*>/)?.[0] || '';
  assert.ok(importInput, '#importFile input must exist in index.html');
  assert.ok(obImportInput, '#obImportFile input must exist in app.js');
  assert.doesNotMatch(importInput, /class="[^"]*\bhidden\b/, '#importFile must not use class="hidden"');
  assert.match(importInput, /class="[^"]*\bsr-only\b/, '#importFile must use class="sr-only"');
  assert.doesNotMatch(obImportInput, /class="[^"]*\bhidden\b/, '#obImportFile must not use class="hidden"');
  assert.match(obImportInput, /class="[^"]*\bsr-only\b/, '#obImportFile must use class="sr-only"');
});

test('no hardcoded English aria-label or raw JS keys in aria-label', () => {
  const forbidden = [
    /aria-label="(?:Close|Previous day|Next day|Date|Back|Meal name|Portion %|delete weight|Weight chart|Remove|name|kcal|protein g)"/g,
    /aria-label="[^"]*(?:protein_g_kg|fat_pct|\$\{s\.key\})[^"]*"/g
  ];
  const hits = forbidden.flatMap(re => [...(html + code).matchAll(re)].map(m => m[0]));
  assert.deepEqual(hits, []);
});

test('semantic landmarks: skip-link, sr-only h1 with translate="no", heading hierarchy, progressbar, photo zoom & key eye toggle', () => {
  assert.match(html, /<a\b[^>]*id="skipLink"[^>]*href="#main"[^>]*class="[^"]*\bsr-only\b[^"]*\bfocus:not-sr-only\b/, 'skip-to-main link with id="skipLink" required');
  assert.match(html, /<main\b[^>]*id="main"/, '<main> must have id="main"');
  const h1Block = html.match(/<h1\b[\s\S]*?<\/h1>/)?.[0] || '';
  assert.match(h1Block, /sr-only\s+min-\[440px\]:not-sr-only/, '<h1> must use sr-only min-[440px]:not-sr-only');
  assert.match(h1Block, /\bmin-\[440px\]:truncate\b/, '<h1> must pair min-[440px]:not-sr-only with min-[440px]:truncate');
  assert.doesNotMatch(h1Block, /\bhidden\s+min-\[440px\]:block\b/, '<h1> must not use display:none hidden');
  assert.match(h1Block, /<span\s+translate="no">NutriLens AI<\/span>/, 'brand name must be wrapped in <span translate="no">');
  assert.match(html, /<h2\b[^>]*class="[^"]*\bsr-only\b/, 'meal log section must provide an sr-only <h2>');
  assert.doesNotMatch(js['js/app.js'], /<h4 class="font-bold">\$\{esc\(m\.name\)\}<\/h4>/, 'meal cards must use <h3> instead of <h4>');
  assert.match(js['js/app.js'], /<h3 class="font-bold">\$\{esc\(m\.name\)\}<\/h3>/, 'meal cards must use <h3>');
  assert.match(js['js/app.js'], /role="progressbar"[^>]*aria-valuemax="100"/, 'progressbar must declare aria-valuemax="100"');
  assert.match(js['js/app.js'], /role="progressbar"[^>]*aria-labelledby=/, 'progressbar must declare aria-labelledby');
  assert.match(html, /<button\b[^>]*data-action="photo-zoom"/, '#photoModal toolbar must have a keyboard-accessible photo-zoom button');
  assert.match(html, /<button\b[^>]*data-action="toggle-password"[^>]*data-target="apiKeyInput"/, '#apiKeyInput must have show/hide toggle');
  assert.match(js['js/app.js'], /data-action="toggle-password"[^>]*data-target="obKey"/, '#obKey must have show/hide toggle');
});

test('PWA & iOS adaptation: viewport-fit=cover, celadon manifest, safe areas, and 16px mobile form controls', () => {
  const viewport = html.match(/<meta\s+name="viewport"\s+content="([^"]+)"/i)?.[1] || '';
  assert.match(viewport, /\bviewport-fit=cover\b/, 'viewport must include viewport-fit=cover');

  const manifest = JSON.parse(read('manifest.webmanifest'));
  assert.equal(manifest.background_color, '#EDF1EE', 'manifest background_color must be celadon #EDF1EE');
  assert.equal(manifest.theme_color, '#3F6E5E', 'manifest theme_color must be celadon #3F6E5E');

  const headerTag = html.match(/<header\b[^>]*>/)?.[0] || '';
  assert.match(headerTag, /env\(safe-area-inset-top\)/, '<header> must respect safe-area-inset-top');
  const onboardingBlock = html.match(/id="onboarding"[\s\S]*?id="obBack"/)?.[0] || '';
  assert.match(onboardingBlock, /env\(safe-area-inset-top\)/, '#onboarding must respect safe-area-inset-top');
  assert.match(onboardingBlock, /env\(safe-area-inset-bottom\)/, '#onboarding must respect safe-area-inset-bottom');
  const keyGuideBlock = html.match(/id="keyGuide"[\s\S]*?id="guideTitle"/)?.[0] || '';
  assert.match(keyGuideBlock, /env\(safe-area-inset-bottom\)/, '#keyGuide must respect safe-area-inset-bottom');
  for (const [modalId, nextId] of [['goalModal', 'dataModal'], ['shareModal', 'validateModal'], ['mealModal', 'onboarding']]) {
    const start = html.indexOf(`id="${modalId}"`);
    const end = html.indexOf(`id="${nextId}"`, start);
    const slice = html.slice(start, end);
    assert.match(slice, /sticky[\s\S]*?env\(safe-area-inset-bottom\)/, `#${modalId} sticky bar must respect safe-area-inset-bottom`);
  }

  const fieldRule = html.match(/\.field\s*\{[\s\S]*?\}/)?.[0] || '';
  assert.match(fieldRule, /\btext-base\s+sm:text-sm\b/, '.field must default to text-base sm:text-sm to prevent iOS zoom');
  assert.match(fieldRule, /\bplaceholder:text-slate-500\b/, '.field must set WCAG AA placeholder color');
  const btnRule = html.match(/\.btn\s*\{[\s\S]*?\}/)?.[0] || '';
  assert.match(btnRule, /\bmin-h-\[(?:3[6-9]|4\d)px\]/, '.btn must enforce >= 36px touch target height');

  const dateInput = html.match(/<input\b[^>]*id="selectedDate"[^>]*>/)?.[0] || '';
  assert.match(dateInput, /\btext-base\b/, '#selectedDate must use text-base on mobile');
  assert.match(dateInput, /\bmin-h-\[(?:3[6-9]|4\d)px\]/, '#selectedDate height must be >= 36px');

  for (const id of ['photoRetention', 'apiModelSelect', 'analysisModeSelect', 'customModelInput']) {
    const tag = html.match(new RegExp(`<(?:input|select)\\b[^>]*id="${id}"[^>]*>`))?.[0] || '';
    assert.ok(tag, `#${id} must exist`);
    assert.doesNotMatch(tag, /\btext-xs\b/, `#${id} must not force text-xs on mobile`);
  }
  const calcNum = js['js/app.js'].match(/id="calc-num-\$\{s\.key\}"[\s\S]*?aria-describedby/)?.[0] || '';
  assert.doesNotMatch(calcNum, /\btext-sm\b/, 'calc-num-* must inherit .field text-base sm:text-sm on mobile');
  const valRuns = js['js/app.js'].match(/<select\s+id="valRuns"[^>]*>/)?.[0] || '';
  assert.doesNotMatch(valRuns, /\btext-sm\b/, '#valRuns must inherit .field text-base sm:text-sm on mobile');
});

test('app.css: low-specificity dark muted-text rule, celadon .field.invalid, dark select options, touch-action', () => {
  const css = read('css/app.css');
  assert.doesNotMatch(css, /^html\.dark \.text-slate-400,\s*html\.dark \.text-slate-500/m, 'must not use high-specificity html.dark .text-slate-400');
  assert.match(css, /:where\([^)]*\.dark[^)]*\)\s*\.text-slate-400|:where\([^)]*html\.dark\s+\.text-slate-400/, 'dark muted-text lift must use :where(...)');
  assert.match(css, /touch-action:\s*manipulation/, 'interactive controls must declare touch-action: manipulation');
  assert.match(css, /#toastContainer\s*\{[^}]*env\(safe-area-inset-top\)/, '#toastContainer must respect safe-area-inset-top');
  assert.match(css, /details\s*>\s*summary\s*\{[^}]*min-height:\s*(?:3[6-9]|4\d)px/, 'details > summary must enforce >= 36px touch height');
  assert.doesNotMatch(css, /#f43f5e/i, '.field.invalid must not use non-celadon #f43f5e');
  assert.match(css, /\.field\.invalid\s*\{[^}]*(?:#9C4330|#B5523B)/i, '.field.invalid must use celadon brick');
  assert.match(css, /\.select-themed\s*\{[^}]*font-size:\s*1rem/i, '.select-themed must be 1rem on mobile');
  assert.match(css, /html\.dark\s+\.select-themed\s+option[\s\S]*?background-color:\s*#212D28/i, 'dark .select-themed option must style background/color');
});

test('semantic dark surface tokens in theme.js replace scattered arbitrary dark hex classes and dark ring-offset', () => {
  const themeSrc = read('theme.js');
  assert.match(themeSrc, /\bnight\s*:\s*\{[\s\S]*?base:\s*'#121A17'[\s\S]*?card:\s*'#1A2420'[\s\S]*?panel:\s*'#212D28'/, 'theme.js must define colors.night tokens');
  const rawDarkHexes = [html, js['js/app.js']].flatMap(s => [...s.matchAll(/dark:[a-z0-9:/_-]*\[#[0-9A-Fa-f]+\]/g)].map(m => m[0]));
  assert.deepEqual(rawDarkHexes, [], 'replace arbitrary dark:*[#...] classes with semantic night-* tokens');
  const ringOffsetRules = [...html.matchAll(/focus-visible:ring-offset-1[^;]*/g)].map(m => m[0]);
  assert.ok(ringOffsetRules.length >= 5);
  for (const rule of ringOffsetRules) {
    assert.match(rule, /dark:focus-visible:ring-offset-night-/, 'every focus-visible:ring-offset-1 must set a dark night ring-offset token');
  }
});

test('WCAG AA contrast: audited light/dark text color pairs and SHARE.faint >= 4.5:1', () => {
  const macroBlock = html.match(/<details id="macroExplainer"[\s\S]*?<\/details>/)?.[0] || '';
  assert.doesNotMatch(macroBlock, /\btext-(?:rose|sky)-500\b/, '#macroExplainer must not use low-contrast 500 shades');
  assert.match(macroBlock, /text-rose-600\s+dark:text-rose-[34]00/, '#macroExplainer protein label must pair light/dark AA colors');
  assert.match(macroBlock, /text-sky-600\s+dark:text-sky-[34]00/, '#macroExplainer fat label must pair light/dark AA colors');

  const clearKey = html.match(/<button[\s\S]*?data-action="clear-key"[\s\S]*?<\/button>/)?.[0] || '';
  assert.doesNotMatch(clearKey, /\btext-rose-500\b/, 'clear-key must not use un-paired text-rose-500');
  assert.match(clearKey, /text-rose-600\s+dark:text-rose-[34]00/, 'clear-key must pair light/dark AA colors');

  const appSrc = js['js/app.js'];
  assert.match(appSrc, /#apiStatusText'\)\.className\s*=.*text-emerald-600 dark:text-emerald-400.*text-amber-700 dark:text-amber-400/,
    '#apiStatusText must pair AA light and dark colors');
  assert.match(appSrc, /setStatus\(status,\s*'text-rose-600 dark:text-rose-[34]00'/, 'verifyKey error must pair AA light and dark rose');
  assert.match(appSrc, /if \(!key\)\s*\{\s*status\.innerHTML = `<span class="text-rose-600 dark:text-rose-[34]00">/,
    'onboarding empty-key error must pair AA light and dark rose');
  assert.match(appSrc, /errClass\s*=[\s\S]*?text-emerald-600 dark:text-emerald-400[\s\S]*?text-amber-700 dark:text-amber-400/,
    'validation error badge must pair AA light and dark colors');
  assert.match(appSrc, /data-action="val-clear"[^>]*text-rose-600 dark:text-rose-[34]00/,
    'val-clear button must pair AA light and dark rose');
  assert.match(appSrc, /#calc-target'\)\.classList\.toggle\('text-amber-700',\s*tooLow\)/, '#calc-target warning must use text-amber-700');
  assert.match(appSrc, /#calc-target'\)\.classList\.toggle\('dark:text-amber-400',\s*tooLow\)/, '#calc-target warning must toggle dark:text-amber-400');

  const SHARE = app.get('SHARE');
  const lum = hex => {
    const rgb = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255)
      .map(v => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
  };
  const [l1, l2] = [lum(SHARE.faint), lum(SHARE.bg)].sort((a, b) => b - a);
  const ratio = (l1 + 0.05) / (l2 + 0.05);
  assert.ok(ratio >= 4.5, `SHARE.faint (${SHARE.faint}) on SHARE.bg (${SHARE.bg}) contrast must be >= 4.5:1, got ${ratio.toFixed(2)}`);
});

test('Task 10 markup & CSS contracts: analysis actions, dataModal 3 tabs, favForm labels, todayPanel/favoritesBar, today button, history content-visibility', () => {
  // 1. Header quick-return "Today" button, compact 360px layout, & #appMenu onboarding replay
  assert.match(html, /<button\b[^>]*id="todayJumpBtn"[^>]*data-action="date-today"/, 'header must have #todayJumpBtn with data-action="date-today"');
  const headerBlock = html.match(/<header\b[\s\S]*?<\/header>/)?.[0] || '';
  assert.match(headerBlock, /\bhidden\s+min-\[400px\]:flex\b/, 'decorative camera circle must hide below 400px so #todayJumpBtn fits at 360px');
  assert.match(headerBlock, /\bpx-2\.5\s+sm:px-4\b/, 'header must use compact mobile horizontal padding');
  const appMenuBlock = html.match(/id="appMenu"[\s\S]*?<\/div>\s*<\/div>\s*<\/div>\s*<\/header>/)?.[0] || '';
  assert.match(appMenuBlock, /data-action="ob-replay"/, '#appMenu must expose replay onboarding');

  // 2. #analysisResultBox has add-analysis-item and discard-analysis
  const analysisBox = html.match(/id="analysisResultBox"[\s\S]*?<\/section>/)?.[0] || '';
  assert.match(analysisBox, /data-action="add-analysis-item"/, '#analysisResultBox must have add-analysis-item button');
  assert.match(analysisBox, /data-action="discard-analysis"/, '#analysisResultBox must have discard-analysis button');

  // 3. #favoritesBar and #timelineDateNote live inside #todayPanel tabpanel
  const todayPanel = html.match(/<div\b[^>]*id="todayPanel"[\s\S]*?id="historyWrap"/)?.[0] || '';
  assert.match(todayPanel, /role="tabpanel"/, '#todayPanel must be a tabpanel');
  assert.match(todayPanel, /id="timelineDateNote"/, '#todayPanel must include #timelineDateNote');
  assert.match(todayPanel, /id="favoritesBar"/, '#todayPanel must wrap #favoritesBar');
  assert.match(todayPanel, /id="timeline"/, '#todayPanel must wrap #timeline');

  // 4. #dataModal 3 WAI-ARIA tabs and panels + #favForm visible labels & optional C/F
  const dataModal = html.match(/id="dataModal"[\s\S]*?id="apiModal"/)?.[0] || '';
  assert.match(dataModal, /role="tablist"/, '#dataModal must declare role="tablist"');
  for (const k of ['favs', 'backup', 'advanced']) {
    assert.match(dataModal, new RegExp(`id="dataTab-${k}"[^>]*role="tab"|role="tab"[^>]*id="dataTab-${k}"`), `#dataModal must have #dataTab-${k}`);
    assert.match(dataModal, new RegExp(`id="dataPanel-${k}"[^>]*role="tabpanel"|role="tabpanel"[^>]*id="dataPanel-${k}"`), `#dataModal must have #dataPanel-${k}`);
  }
  const favForm = dataModal.match(/<form[\s\S]*?id="favForm"[\s\S]*?<\/form>/)?.[0] || '';
  for (const id of ['newFavName', 'newFavCal', 'newFavP', 'newFavC', 'newFavF']) {
    assert.match(favForm, new RegExp(`<label\\b[^>]*for="${id}"`), `#favForm must provide visible <label for="${id}">`);
    assert.match(favForm, new RegExp(`id="${id}"`), `#favForm must include input #${id}`);
  }

  // 5. CSS .history-row uses content-visibility: auto & contain-intrinsic-size
  const css = read('css/app.css');
  assert.match(css, /\.history-row\s*\{[^}]*content-visibility:\s*auto/i, '.history-row must declare content-visibility: auto');
  assert.match(css, /\.history-row\s*\{[^}]*contain-intrinsic-size:\s*[^;]*64px/i, '.history-row must declare contain-intrinsic-size with 64px');
});

test(`lines are at most ${MAX_LINE} characters (prompt text and schema descriptions excepted)`, () => {
  const long = [];
  for (const [file, text] of Object.entries(js)) {
    if (file === 'js/foods.js' || file === 'js/i18n.js') continue;    // generated table; one UI string per line
    let inTemplate = false;
    text.split('\n').forEach((line, i) => {
      const startsInside = inTemplate;
      inTemplate = ((line.replace(/\\`/g, '').match(/`/g) || []).length % 2 === 1) !== inTemplate;
      const prompt = startsInside || inTemplate || /description:|^\s*\/\*\s*──|`/.test(line);
      if ([...line].length > MAX_LINE && !prompt) long.push(`${file}:${i + 1}`);
    });
  }
  assert.deepEqual(long, []);
});
