/**
 * Static checks on the source (no browser): ids, buttons, i18n keys, data-action handlers, #id references and
 * line length. Run from src/: node --test "tests/*.test.mjs"
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { loadApp } from './load.mjs';

const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const ROOT = path.join(SRC, '..');
const read = f => readFileSync(path.join(SRC, f), 'utf8');
const html = read('index.html');
const JS_FILES = JSON.parse(read('scripts.json'));
const js = Object.fromEntries(JS_FILES.map(f => [f, read(f)]));
const allJs = Object.values(js).join('\n');
/** The scripts without comments, so examples written in comments (data-action="name") are not taken as uses. */
const code = allJs.replace(/(^|\s)\/\*[\s\S]*?\*\//g, '$1').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1');
const app = loadApp();
const MAX_LINE = 160;

const matches = (text, re) => [...text.matchAll(re)].map(m => m[1]);
/** Literal values only: anything built with ${…} is checked where it is used, not here. */
const literal = v => !v.includes('${');

test('index.html <script src="js/..."> order matches scripts.json 100%', () => {
  const htmlScripts = matches(html, /<script\s+src="(js\/[^"]+)"><\/script>/g);
  assert.deepEqual(htmlScripts, JS_FILES);
  assert.equal(new Set(JS_FILES).size, JS_FILES.length, 'scripts.json must not contain duplicates');
  assert.equal(JS_FILES.length, 19, 'scripts.json should define the 19 ordered modules');
});

test('non-photos modules never directly reference photos.* or photoStore.* (use photoHooks)', () => {
  const stripComments = s => s.replace(/(^|\s)\/\*[\s\S]*?\*\//g, '$1').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1');
  const violations = [];
  const directRefRe = /(?<!\.)\b(photos|photoStore)(?:\?\.(?:[A-Za-z_$][\w$]*|\[)|\.[A-Za-z_$][\w$]*|\[)/g;
  for (const [file, text] of Object.entries(js)) {
    if (file === 'js/photos.js' || file === 'js/i18n.js' || file === 'js/foods.js') continue;
    const stripped = stripComments(text);
    for (const m of stripped.matchAll(directRefRe)) {
      violations.push(`${file}: ${m[0]}`);
    }
  }
  assert.deepEqual(violations, [], 'non-photos modules must communicate via photoHooks / registerPhotoHooks');
});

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
  const obImportInput = allJs.match(/<input\b[^>]*id="obImportFile"[^>]*>/)?.[0] || '';
  assert.ok(importInput, '#importFile input must exist in index.html');
  assert.ok(obImportInput, '#obImportFile input must exist in scripts');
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
  assert.match(h1Block, /sr-only\s+sm:not-sr-only/, '<h1> must use sr-only sm:not-sr-only');
  assert.match(h1Block, /\bsm:truncate\b/, '<h1> must pair sm:not-sr-only with sm:truncate');
  assert.doesNotMatch(h1Block, /\bhidden\s+sm:block\b/, '<h1> must not use display:none hidden');
  assert.match(h1Block, /<span\s+translate="no">NutriLens AI<\/span>/, 'brand name must be wrapped in <span translate="no">');
  assert.match(html, /<h2\b[^>]*class="[^"]*\bsr-only\b/, 'meal log section must provide an sr-only <h2>');
  assert.doesNotMatch(allJs, /<h4 class="font-bold">\$\{esc\(m\.name\)\}<\/h4>/, 'meal cards must use <h3> instead of <h4>');
  assert.match(allJs, /<h3 class="font-bold\b[^"]*">\$\{esc\(m\.name\)\}<\/h3>/, 'meal cards must use <h3>');
  assert.match(allJs, /role="progressbar"[^>]*aria-valuemax="100"/, 'progressbar must declare aria-valuemax="100"');
  assert.match(allJs, /role="progressbar"[^>]*aria-labelledby=/, 'progressbar must declare aria-labelledby');
  assert.match(html, /<button\b[^>]*data-action="photo-zoom"/, '#photoModal toolbar must have a keyboard-accessible photo-zoom button');
  assert.match(html, /<button\b[^>]*data-action="toggle-password"[^>]*data-target="apiKeyInput"/, '#apiKeyInput must have show/hide toggle');
  assert.match(allJs, /data-action="toggle-password"[^>]*data-target="obKey"/, '#obKey must have show/hide toggle');
});

test('PWA & iOS adaptation: viewport-fit=cover, celadon manifest, safe areas, and 16px mobile form controls', () => {
  const viewport = html.match(/<meta\s+name="viewport"\s+content="([^"]+)"/i)?.[1] || '';
  assert.match(viewport, /\bviewport-fit=cover\b/, 'viewport must include viewport-fit=cover');

  const manifest = JSON.parse(read('manifest.webmanifest'));
  assert.equal(manifest.background_color, '#EDF1EE', 'manifest background_color must be celadon #EDF1EE');
  assert.equal(manifest.theme_color, '#EDF1EE', 'manifest theme_color must match light header #EDF1EE');

  const headerTag = html.match(/<header\b[^>]*>/)?.[0] || '';
  assert.match(headerTag, /env\(safe-area-inset-top\)/, '<header> must respect safe-area-inset-top');
  const onboardingBlock = html.match(/id="onboarding"[\s\S]*?id="obBack"/)?.[0] || '';
  assert.match(onboardingBlock, /env\(safe-area-inset-top\)/, '#onboarding must respect safe-area-inset-top');
  assert.match(onboardingBlock, /env\(safe-area-inset-bottom\)/, '#onboarding must respect safe-area-inset-bottom');
  const keyGuideBlock = html.match(/id="keyGuide"[\s\S]*?id="guideTitle"/)?.[0] || '';
  assert.match(keyGuideBlock, /env\(safe-area-inset-bottom\)/, '#keyGuide must respect safe-area-inset-bottom');
  for (const [modalId, nextId] of [['goalModal', 'dataModal'], ['apiModal', 'photoModal'], ['shareModal', 'validateModal'], ['mealModal', 'onboarding']]) {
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
  assert.doesNotMatch(dateInput, /\bw-\[8rem\]/, '#selectedDate must not clamp width to 8rem (breaks iOS CJK dates)');
  assert.match(dateInput, /\bwhitespace-nowrap\b/, '#selectedDate must enforce single-line whitespace-nowrap');

  for (const id of ['photoRetention', 'apiModelSelect', 'analysisModeSelect', 'customModelInput']) {
    const tag = html.match(new RegExp(`<(?:input|select)\\b[^>]*id="${id}"[^>]*>`))?.[0] || '';
    assert.ok(tag, `#${id} must exist`);
    assert.doesNotMatch(tag, /\btext-xs\b/, `#${id} must not force text-xs on mobile`);
  }
  const calcNum = allJs.match(/id="calc-num-\$\{s\.key\}"[\s\S]*?aria-describedby/)?.[0] || '';
  assert.doesNotMatch(calcNum, /\btext-sm\b/, 'calc-num-* must inherit .field text-base sm:text-sm on mobile');
  const valRuns = allJs.match(/<select\s+id="valRuns"[^>]*>/)?.[0] || '';
  assert.match(valRuns, /\bselect-themed\b/, '#valRuns must use .select-themed styling');
  assert.doesNotMatch(valRuns, /\btext-sm\b/, '#valRuns must inherit .select-themed 1rem mobile font size');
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
  const rawDarkHexes = [html, ...Object.values(js)].flatMap(s => [...s.matchAll(/dark:[a-z0-9:/_-]*\[#[0-9A-Fa-f]+\]/g)].map(m => m[0]));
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

  assert.match(allJs, /#apiStatusText'\)\.className\s*=.*text-emerald-600 dark:text-emerald-400.*text-amber-700 dark:text-amber-400/,
    '#apiStatusText must pair AA light and dark colors');
  assert.match(allJs, /setStatus\(status,\s*'text-rose-600 dark:text-rose-[34]00'/, 'verifyKey error must pair AA light and dark rose');
  assert.match(allJs, /if \(!key\)\s*\{\s*status\.innerHTML = `<span class="text-rose-600 dark:text-rose-[34]00">/,
    'onboarding empty-key error must pair AA light and dark rose');
  assert.match(allJs, /errClass\s*=[\s\S]*?text-emerald-600 dark:text-emerald-400[\s\S]*?text-amber-700 dark:text-amber-400/,
    'validation error badge must pair AA light and dark colors');
  assert.match(allJs, /data-action="val-clear"[^>]*text-rose-600 dark:text-rose-[34]00/,
    'val-clear button must pair AA light and dark rose');
  assert.match(allJs, /#calc-target'\)\.classList\.toggle\('text-amber-700',\s*tooLow\)/, '#calc-target warning must use text-amber-700');
  assert.match(allJs, /#calc-target'\)\.classList\.toggle\('dark:text-amber-400',\s*tooLow\)/, '#calc-target warning must toggle dark:text-amber-400');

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
  assert.match(headerBlock, /id="brandLogo"/, 'header must expose #brandLogo so non-today view can hide it below 400px');
  assert.match(allJs, /#brandLogo[\s\S]{0,60}max-\[400px\]:hidden/, 'renderDateChrome must hide #brandLogo below 400px when #todayJumpBtn is shown');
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

test('Task 11 unslop craft: celadon palette, flat icon, zero emojis/sparkles/exclamations/faux-bold/dead-code, CJK typography & GPU bars', () => {
  const css = read('css/app.css');
  const themeSrc = read('theme.js');
  const iconSvg = read('icons/icon.svg');
  const uiSources = [
    ['index.html', html],
    ['css/app.css', css],
    ...Object.entries(js),
    ['icons/icon.svg', iconSvg]
  ];

  // 1. Zero non-celadon purple-/indigo-/teal- classes
  const badPalette = uiSources.flatMap(([f, s]) => [...s.matchAll(/\b(?:purple|indigo|teal)-\d{2,3}\b/g)].map(m => `${f}:${m[0]}`));
  assert.deepEqual(badPalette, [], 'must not use undefined purple-/indigo-/teal- Tailwind classes');

  // 2. Zero animate-pulse and zero transition-all across UI sources
  const badMotion = uiSources.flatMap(([f, s]) => [...s.matchAll(/\b(?:animate-pulse|transition-all)\b/g)].map(m => `${f}:${m[0]}`));
  assert.deepEqual(badMotion, [], 'must not use animate-pulse or transition-all');

  // 3. Zero UI emojis and zero sparkles icon usages across HTML and all scripts in scripts.json
  const emojiRe = /[🌅☀️☕🌙🦉✍️⭐⚠✅✨]/gu;
  const badEmojis = [['index.html', html], ...Object.entries(js)]
    .flatMap(([f, s]) => [...s.matchAll(emojiRe)].map(m => `${f}:${m[0]}`));
  assert.deepEqual(badEmojis, [], 'must not contain decorative UI emojis');
  assert.doesNotMatch(html + allJs, /#i-sparkles|'sparkles'|"sparkles"/, 'must not reference sparkles icon');

  // 4. Zero exclamation marks in I18N UI strings & unified zh/en terminology
  const I18N = app.get('I18N');
  const exclHits = [];
  for (const l of ['zh', 'en']) {
    for (const [k, v] of Object.entries(I18N[l])) {
      if (typeof v === 'string' && /[!！]/.test(v)) exclHits.push(`${l}.${k}: ${v}`);
    }
  }
  assert.deepEqual(exclHits, [], 'UI copy in I18N must not contain exclamation marks');
  assert.doesNotMatch(I18N.zh.toastDark + I18N.zh.toastLight, /暗色|亮色/, 'zh theme toasts must use 深色模式 / 淺色模式');
  assert.match(I18N.zh.toastDark, /深色模式/);
  assert.match(I18N.zh.toastLight, /淺色模式/);
  for (const k of ['favTitle', 'noMealsHint', 'favSaved', 'favToggle', 'favEmptyHint', 'favRemovedUndo', 'demoCleared']) {
    assert.doesNotMatch(I18N.zh[k], /常吃的|常吃餐點/, `I18N.zh.${k} must unify on 常用餐點`);
  }
  for (const k of ['noFav', 'favDeleted', 'favAdded', 'favModalTitle', 'favUpdated', 'demoCleared']) {
    assert.doesNotMatch(I18N.en[k], /\bfavorite/i, `I18N.en.${k} must unify on usual meal(s)`);
  }
  assert.equal('remainBadge' in I18N.zh, false, 'unused remainBadge key must be removed');
  assert.equal('overBadge' in I18N.zh, false, 'unused overBadge key must be removed');

  // 5. Zero faux-bold weights (font-extrabold / Canvas 800), complete Noto Sans TC mono fallback, zero dead symbols/CSS/actions
  assert.doesNotMatch(html + allJs, /\bfont-extrabold\b/, 'must not use font-extrabold (800 faux-bold)');
  assert.doesNotMatch(js['js/photos.js'], /(?:setFont\([^)]*,\s*800\)|,\s*800\s*,\s*['"#A-Za-z])/, 'photos.js canvas must not use weight 800');
  assert.match(themeSrc, /mono:\s*\[[^\]]*Noto Sans TC/, 'theme.js fontFamily.mono must include Noto Sans TC fallback');
  for (const sym of ['i-brain', 'i-database', 'i-chart-pie', 'i-bolt', 'i-sparkles']) {
    assert.doesNotMatch(html, new RegExp(`id="${sym}"`), `unused symbol #${sym} must be removed`);
  }
  assert.doesNotMatch(css, /^\.ring\s*\{/m, 'dead .ring CSS rule must be removed');
  assert.doesNotMatch(html, /\.btn-danger\s*\{/, 'dead .btn-danger component rule must be removed');
  const ACTIONS = app.get('ACTIONS');
  assert.equal('delete-meal' in ACTIONS, true, 'ACTIONS["delete-meal"] must be wired for meal card swipe tray');
  assert.equal('swipe-toggle' in ACTIONS, true, 'ACTIONS["swipe-toggle"] must be wired for desktop meal card tray');

  // 6. CJK typography CSS, radii, 4px plate rim, scaleX bars, reduced-motion scrolling, Intl.NumberFormat
  assert.match(css, /line-break:\s*strict\b/, 'app.css must declare line-break: strict');
  assert.match(css, /line-height:\s*1\.6\b/, 'app.css must declare CJK body line-height: 1.6');
  assert.match(css, /text-wrap:\s*balance\b/, 'app.css must declare text-wrap: balance on headings');
  assert.match(html + css, /text-pretty|text-wrap:\s*pretty/, 'captions/descriptions must use text-wrap: pretty');
  assert.doesNotMatch(css, /\.select-themed\s*\{[^}]*border-radius:\s*999px/i, '.select-themed must not be pill 999px');
  assert.match(css, /\.select-themed\s*\{[^}]*border-radius:\s*0\.5rem/i, '.select-themed must match .field 0.5rem radius');
  assert.doesNotMatch(allJs, /border-\[5px\]/, 'plate rim must use 4px-grid border-4 instead of border-[5px]');
  assert.match(html, /id="calBar"[^>]*origin-left[^>]*transition-\[transform,background-color\]/, '#calBar must animate via scaleX transform');
  assert.match(allJs, /style\.transform\s*=\s*`scaleX\(/, 'progress bars must update via transform: scaleX(...)');
  assert.match(allJs, /new Intl\.NumberFormat\(/, 'fmtNum must use Intl.NumberFormat');
  assert.match(allJs, /prefers-reduced-motion:\s*reduce/, 'scroll helpers must respect prefers-reduced-motion');
  assert.doesNotMatch(allJs, /scrollIntoView\(\{\s*behavior:\s*'smooth'/, 'scrollIntoView must use reduced-motion aware behavior helper');

  // 7. Flat celadon icon.svg (no emerald/teal gradient)
  assert.doesNotMatch(iconSvg, /<linearGradient|#059669|#14b8a6/i, 'icon.svg must be flat celadon with no old emerald/teal gradient');
  assert.match(iconSvg, /#3F6E5E/i, 'icon.svg must use celadon glaze #3F6E5E');

  // 8. Safari 27.3 Adaptive Dark Mode opt-out + model/search transparency markup + dead share keys removed
  const rootCss = css.match(/:root\s*\{[\s\S]*?\}/)?.[0] || '';
  assert.match(rootCss, /color-scheme:\s*light dark\s*;/, ':root must declare color-scheme: light dark to opt out of Safari 27.3 Adaptive Dark Mode');
  assert.doesNotMatch(rootCss, /color-scheme:\s*only light/, ':root must not override color-scheme with only light');
  assert.match(rootCss, /background-color:\s*#EDF1EE/i, ':root must set explicit light celadon background-color');
  assert.match(rootCss, /color:\s*#1E2B27/i, ':root must set explicit light celadon text color');
  const darkCss = css.match(/html\.dark\s*\{[\s\S]*?\}/)?.[0] || '';
  assert.match(darkCss, /color-scheme:\s*dark\s*;/, 'html.dark must declare color-scheme: dark');
  assert.match(darkCss, /background-color:\s*#121A17/i, 'html.dark must set explicit dark background-color');
  assert.match(darkCss, /color:\s*#E1E8E3/i, 'html.dark must set explicit dark text color');
  assert.doesNotMatch(css, /\bonly\s+light\b|\blight\s+only\b/i,
    'app.css must not declare only light (triggers Safari 27.3 Adaptive Dark Mode inversion on form controls)');
  assert.doesNotMatch(html + allJs, /color-?scheme[^;\n"']*(?:\bonly\s+light\b|\blight\s+only\b)/i,
    'HTML and JS must not set color-scheme to only light');
  assert.match(html, /<meta\s+name="color-scheme"\s+content="light dark"\s*\/?>/, 'index.html must declare static color-scheme light dark meta');
  const bootScript = html.match(/<!-- Apply the saved theme[\s\S]*?<\/script>/)?.[0] || '';
  assert.match(bootScript, /style\.colorScheme\s*=\s*scheme/, 'inline theme boot script must sync documentElement.style.colorScheme');
  assert.match(bootScript, /meta\[name="color-scheme"\]/, 'inline theme boot script must sync meta[name="color-scheme"]');
  assert.match(html, /id="resModelBadge"/, '#analysisResultBox must include #resModelBadge');
  assert.match(html, /id="resSearchBadge"/, '#analysisResultBox must include #resSearchBadge');
  assert.equal('shareRemain' in I18N.zh, false, 'unused shareRemain key must be removed');
  assert.equal('shareOver' in I18N.zh, false, 'unused shareOver key must be removed');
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

test('root production artifacts stay in sync with src/ (index.html, manifest.webmanifest, icons, images)', () => {
  const rootHtml = readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const stripHtmlComments = s => s.replace(/<!--[\s\S]*?-->/g, '');
  const activeRoot = stripHtmlComments(rootHtml);

  // Active CSP meta tag present before scripts; zero legacy CDN, zero unreplaced build markers, zero external src/href for local js/css
  const cspMatch = activeRoot.match(/<meta\s+http-equiv="Content-Security-Policy"\s+content="([^"]+)"\s*\/?>/i);
  assert.ok(cspMatch, 'root index.html must contain an active Content-Security-Policy meta tag');
  assert.ok(activeRoot.indexOf(cspMatch[0]) < activeRoot.indexOf('<script'), 'CSP meta must precede scripts in root index.html');
  assert.doesNotMatch(rootHtml, /cdnjs\.cloudflare\.com|chart\.umd\.js|cdn\.tailwindcss\.com/,
    'root index.html must not reference Chart.js or Tailwind Play CDN');
  assert.doesNotMatch(rootHtml, /<!--\s*(?:TAILWIND|CSP):(?:BEGIN|END)\b/,
    'root index.html must not contain unreplaced TAILWIND or CSP markers');
  assert.doesNotMatch(rootHtml, /<script\s+src="js\/|<link\s+rel="stylesheet"\s+href="css\//,
    'root index.html must inline all local js/* and css/* assets');
  assert.doesNotMatch(rootHtml, /window\.NUTRILENS_PROVIDER\s*=\s*'claude'/,
    'root index.html must be the standard GitHub Pages build, not the Claude artifact build');

  // Deterministic SHA-256 fingerprint verifies root index.html was built (minified) from exact current src/ files
  const h = createHash('sha256');
  h.update('minify=1\n');
  for (const f of ['index.html', 'css/app.css', 'scripts.json', ...JS_FILES]) {
    h.update(`\0${f}\0`);
    h.update(read(f));
  }
  const expectedSha = h.digest('hex');
  assert.ok(rootHtml.includes(`<!-- nutrilens-build-sha256:${expectedSha} -->`),
    'root index.html is out of sync with src/ (run cd src && node build.mjs and sync dist/)');

  // Every inlined <script> in minified root index.html must match expected count (boot + 18 modules) and parse cleanly
  const inlineScripts = [...rootHtml.matchAll(/<script>\r?\n?([\s\S]*?)<\/script>/g)].map(m => m[1]);
  assert.equal(inlineScripts.length, 1 + JS_FILES.length,
    `expected ${1 + JS_FILES.length} inlined <script> blocks in root index.html, got ${inlineScripts.length}`);
  for (let i = 0; i < inlineScripts.length; i++) {
    assert.doesNotThrow(() => new vm.Script(inlineScripts[i]), `inlined <script> #${i} in root index.html failed syntax parse`);
  }
  assert.ok(Buffer.byteLength(rootHtml, 'utf8') < 900 * 1024,
    `minified root index.html should stay < 900 KB, got ${Math.round(Buffer.byteLength(rootHtml, 'utf8') / 1024)} KB`);

  // manifest.webmanifest and icons/icon.svg (plus all icons/* and images/*) must match src/
  assert.equal(readFileSync(path.join(ROOT, 'manifest.webmanifest'), 'utf8'), read('manifest.webmanifest'),
    'root manifest.webmanifest is out of sync with src/manifest.webmanifest');
  assert.equal(readFileSync(path.join(ROOT, 'icons', 'icon.svg'), 'utf8'), read('icons/icon.svg'),
    'root icons/icon.svg is out of sync with src/icons/icon.svg');
  for (const dir of ['icons', 'images']) {
    const srcFiles = readdirSync(path.join(SRC, dir)).sort();
    const rootFiles = readdirSync(path.join(ROOT, dir)).sort();
    assert.deepEqual(rootFiles, srcFiles, `root ${dir}/ file list must match src/${dir}/`);
    for (const f of srcFiles) {
      const a = readFileSync(path.join(ROOT, dir, f));
      const b = readFileSync(path.join(SRC, dir, f));
      assert.equal(Buffer.compare(a, b), 0, `root ${dir}/${f} is out of sync with src/${dir}/${f}`);
    }
  }
});
