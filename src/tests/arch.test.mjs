/**
 * Architecture tests for Task 12 modularization:
 *  - src/scripts.json ordered module contract
 *  - photoHooks / registerPhotoHooks safe no-op fallback & registration
 *  - combinePrecise decomposed pure helpers (resolveItemWeight, resolveFoodAndMethod,
 *    resolveOilAndCoating, applyConventionsAndLedger)
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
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

    // #29 guard: lean meat whose model fat already includes stir-fry oil (12 > meat_lean 8.4 bound) does not double-count oil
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

describe('Task 13: build.mjs hardening, escape guards, and --claude logging', () => {
  const srcDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
  const buildScript = path.join(srcDir, 'build.mjs');
  const baseHtml = fs.readFileSync(path.join(srcDir, 'index.html'), 'utf8');
  const baseCss = fs.readFileSync(path.join(srcDir, 'css', 'app.css'), 'utf8');

  function runIsolatedBuild({ html = baseHtml, appCss = baseCss, tailwindCss = '/* tw */', jsPatch = null, args = [], minify = false } = {}) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nutrilens-build-'));
    try {
      fs.writeFileSync(path.join(tmp, 'index.html'), html);
      fs.writeFileSync(path.join(tmp, 'tailwind.out.css'), tailwindCss);
      fs.mkdirSync(path.join(tmp, 'css'));
      fs.writeFileSync(path.join(tmp, 'css', 'app.css'), appCss);
      fs.copyFileSync(path.join(srcDir, 'scripts.json'), path.join(tmp, 'scripts.json'));
      fs.copyFileSync(path.join(srcDir, 'manifest.webmanifest'), path.join(tmp, 'manifest.webmanifest'));
      if (fs.existsSync(path.join(srcDir, 'sw.js'))) {
        fs.copyFileSync(path.join(srcDir, 'sw.js'), path.join(tmp, 'sw.js'));
      }
      fs.cpSync(path.join(srcDir, 'icons'), path.join(tmp, 'icons'), { recursive: true });
      fs.cpSync(path.join(srcDir, 'images'), path.join(tmp, 'images'), { recursive: true });
      if (jsPatch) {
        fs.cpSync(path.join(srcDir, 'js'), path.join(tmp, 'js'), { recursive: true });
        for (const [name, content] of Object.entries(jsPatch)) {
          fs.writeFileSync(path.join(tmp, name), content);
        }
      } else {
        fs.symlinkSync(path.join(srcDir, 'js'), path.join(tmp, 'js'));
      }
      const env = { ...process.env, SKIP_TAILWIND: '1', ...(minify ? {} : { SKIP_MINIFY: '1' }) };
      if (minify) delete env.SKIP_MINIFY;
      const res = spawnSync(process.execPath, [buildScript, ...args], {
        cwd: tmp, env, encoding: 'utf8'
      });
      const outDir = args.includes('--claude') ? 'dist-claude' : 'dist';
      const outHtmlPath = path.join(tmp, outDir, 'index.html');
      const outManifestPath = path.join(tmp, outDir, 'manifest.webmanifest');
      const outSwPath = path.join(tmp, outDir, 'sw.js');
      return {
        status: res.status,
        stdout: res.stdout || '',
        stderr: res.stderr || '',
        outHtml: fs.existsSync(outHtmlPath) ? fs.readFileSync(outHtmlPath, 'utf8') : null,
        hasManifest: fs.existsSync(outManifestPath),
        hasSw: fs.existsSync(outSwPath)
      };
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }

  test('fails loudly when CSP markers, TAILWIND markers, or css/app.css link are missing', () => {
    const noCsp = runIsolatedBuild({ html: baseHtml.replace(/<!-- CSP:BEGIN[\s\S]*?CSP:END -->/, '') });
    assert.notEqual(noCsp.status, 0);
    assert.match(noCsp.stderr, /CSP:BEGIN/);

    const noTw = runIsolatedBuild({ html: baseHtml.replace(/<!-- TAILWIND:BEGIN[\s\S]*?<!-- TAILWIND:END -->/, '') });
    assert.notEqual(noTw.status, 0);
    assert.match(noTw.stderr, /TAILWIND:BEGIN/);

    const noCss = runIsolatedBuild({ html: baseHtml.replace(/<link rel="stylesheet" href="css\/app\.css"\s*\/?>/, '') });
    assert.notEqual(noCss.status, 0);
    assert.match(noCss.stderr, /css\/app\.css/);
  });

  test('fails loudly when CSS contains </style (case-insensitive) or JS contains </script', () => {
    const badAppCss = runIsolatedBuild({ appCss: `${baseCss}\n/* </STYLE> */` });
    assert.notEqual(badAppCss.status, 0);
    assert.match(badAppCss.stderr, /<\/style/i);

    const badTwCss = runIsolatedBuild({ tailwindCss: '.a{content:"</style>"}' });
    assert.notEqual(badTwCss.status, 0);
    assert.match(badTwCss.stderr, /<\/style/i);

    const badJs = runIsolatedBuild({ jsPatch: { 'js/chart.js': 'const x = "</ScRiPt>";\n' } });
    assert.notEqual(badJs.status, 0);
    assert.match(badJs.stderr, /<\/script/i);
  });

  test('fails loudly in --claude mode when manifest link or </head> anchor is missing', () => {
    const noManifest = runIsolatedBuild({
      html: baseHtml.replace(/[ \t]*<link rel="manifest"[^>]*>\r?\n?/, ''),
      args: ['--claude']
    });
    assert.notEqual(noManifest.status, 0);
    assert.match(noManifest.stderr, /manifest/i);

    const noHeadClose = runIsolatedBuild({
      html: baseHtml.replace(/<\/head>/i, ''),
      args: ['--claude']
    });
    assert.notEqual(noHeadClose.status, 0);
    assert.match(noHeadClose.stderr, /NUTRILENS_PROVIDER/);
  });

  test('--claude build omits manifest and sw.js and does not log them; standard build includes both', () => {
    const claudeRes = runIsolatedBuild({ args: ['--claude'] });
    assert.equal(claudeRes.status, 0, claudeRes.stderr);
    assert.equal(claudeRes.hasManifest, false, '--claude must not copy manifest.webmanifest');
    assert.equal(claudeRes.hasSw, false, '--claude must not copy sw.js');
    assert.doesNotMatch(claudeRes.stdout, /manifest\.webmanifest/, '--claude log must not claim manifest.webmanifest was copied');
    assert.doesNotMatch(claudeRes.stdout, /\bsw\.js\b/, '--claude log must not claim sw.js was copied');
    assert.doesNotMatch(claudeRes.outHtml, /<link rel="manifest"/);
    assert.match(claudeRes.outHtml, /<script>window\.NUTRILENS_PROVIDER = 'claude';<\/script>\s*<\/head>/);
    assert.match(claudeRes.outHtml, /I18N_CLAUDE/, '--claude build must inline js/i18n-claude.js');
    assert.match(claudeRes.outHtml, /CLOUD_MEALS_FMT/, '--claude build must inline js/cloud.js');

    const stdRes = runIsolatedBuild({ args: [] });
    assert.equal(stdRes.status, 0, stdRes.stderr);
    assert.equal(stdRes.hasManifest, true, 'standard build must copy manifest.webmanifest');
    assert.equal(stdRes.hasSw, true, 'standard build must copy sw.js');
    assert.match(stdRes.stdout, /manifest\.webmanifest/);
    assert.match(stdRes.stdout, /\bsw\.js\b/);
    assert.doesNotMatch(stdRes.outHtml, /window\.NUTRILENS_PROVIDER = 'claude'/);
    assert.doesNotMatch(stdRes.outHtml, /I18N_CLAUDE/, 'standard build must strip js/i18n-claude.js');
    assert.doesNotMatch(stdRes.outHtml, /CLOUD_MEALS_FMT/, 'standard build must strip js/cloud.js');

    // Minified build shrinks output significantly and stamps nutrilens-build-sha256
    const minRes = runIsolatedBuild({ args: [], minify: true });
    assert.equal(minRes.status, 0, minRes.stderr);
    assert.match(minRes.outHtml, /<!-- nutrilens-build-sha256:[0-9a-f]{64} -->/);
    assert.ok(minRes.outHtml.length < stdRes.outHtml.length * 0.72,
      `minified HTML (${minRes.outHtml.length}) must be < 72% of unminified (${stdRes.outHtml.length})`);

    // Missing required COPY_FILES must fail standard build loudly
    const tmpMiss = fs.mkdtempSync(path.join(os.tmpdir(), 'nutrilens-miss-sw-'));
    try {
      for (const name of ['index.html', 'css', 'js', 'scripts.json', 'manifest.webmanifest']) {
        fs.symlinkSync(path.join(srcDir, name), path.join(tmpMiss, name));
      }
      fs.writeFileSync(path.join(tmpMiss, 'tailwind.out.css'), '/* tw */');
      const missRes = spawnSync(process.execPath, [buildScript], {
        cwd: tmpMiss, env: { ...process.env, SKIP_TAILWIND: '1', SKIP_MINIFY: '1' }, encoding: 'utf8'
      });
      assert.notEqual(missRes.status, 0, 'standard build must fail when sw.js is missing');
      assert.match(missRes.stderr, /sw\.js/);
    } finally {
      fs.rmSync(tmpMiss, { recursive: true, force: true });
    }
  });

  test('DAG load-order contract: domain.js precedes storage.js and pure layers have zero backward refs to storage/ui/views', () => {
    const idxOf = name => SCRIPTS.indexOf(name);
    assert.ok(idxOf('js/domain.js') >= 0 && idxOf('js/storage.js') >= 0);
    assert.ok(idxOf('js/config.js') < idxOf('js/fat.js'), 'config.js must load before fat.js so shared math helpers are available');
    assert.ok(idxOf('js/domain.js') < idxOf('js/storage.js'), 'domain.js must load before storage.js');
    assert.ok(idxOf('js/storage.js') < idxOf('js/ai.js'), 'storage.js must load before ai.js');
    assert.ok(idxOf('js/views.js') < idxOf('js/app.js'), 'views.js must load before app.js');
    assert.ok(idxOf('js/photos.js') < idxOf('js/cloud.js'), 'cloud.js must load after photos.js');

    // Pure domain layer (foods, fat, domain) must never touch DOM, localStorage, store, db, or ui helpers
    for (const f of ['js/foods.js', 'js/fat.js', 'js/domain.js']) {
      const code = fs.readFileSync(path.join(srcDir, f), 'utf8')
        .replace(/(^|\s)\/\*[\s\S]*?\*\//g, '$1').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1');
      assert.doesNotMatch(code, /\b(?:document|localStorage|indexedDB|renderAll|modal\.open)\b/,
        `${f} must remain pure (no DOM/storage/UI references)`);
    }

    // Storage encapsulation: only storage.js and cloud.js may call low-level store.* directly; feature/UI modules must go through db.*
    const featureModules = [
      'js/ai.js', 'js/views.js', 'js/onboarding.js', 'js/validation.js', 'js/suggest.js',
      'js/capture.js', 'js/camera.js', 'js/jobs.js', 'js/voice.js', 'js/editor.js',
      'js/goals-ui.js', 'js/app.js', 'js/photos.js', 'js/share.js'
    ];
    for (const f of featureModules) {
      const code = fs.readFileSync(path.join(srcDir, f), 'utf8')
        .replace(/(^|\s)\/\*[\s\S]*?\*\//g, '$1').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1');
      assert.doesNotMatch(code, /\bstore\./, `${f} must access persistence via db.* rather than raw store.*`);
    }
  });
});
