/**
 * v18 regression tests: nutrition refinements, #plateStrip auto-scroll & fade, default-ON camera spirit level,
 * pinned multi-course "+ New course" & Undo, 4-step v17 onboarding, Android Back overlay stack, voice & PWA polish.
 * Run from src/: node --test "tests/v18.test.mjs"
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadApp } from './load.mjs';

const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const readSrc = f => fs.readFileSync(path.join(SRC, f), 'utf8');
const JPEG = 'data:image/jpeg;base64,/9j/4AAQSkZJRg==';

function makeMiniDom() {
  const byId = new Map();
  const mkEl = (tag, { id = '', classes = [] } = {}) => {
    const cls = new Set(classes);
    const attrs = new Map();
    const listeners = new Map();
    const el = {
      tagName: tag.toUpperCase(), id, dataset: {}, style: {}, innerHTML: '', textContent: '', value: '',
      scrollLeft: 0, scrollWidth: 0, clientWidth: 0, children: [],
      classList: {
        add: (...a) => a.forEach(x => cls.add(x)),
        remove: (...a) => a.forEach(x => cls.delete(x)),
        toggle: (x, f) => (f === undefined ? (cls.has(x) ? (cls.delete(x), false) : (cls.add(x), true)) : (f ? cls.add(x) : cls.delete(x), !!f)),
        contains: x => cls.has(x)
      },
      setAttribute: (k, v) => attrs.set(k, String(v)),
      getAttribute: k => (attrs.has(k) ? attrs.get(k) : null),
      removeAttribute: k => attrs.delete(k),
      addEventListener: (t, fn) => listeners.set(t, fn),
      removeEventListener: (t, fn) => { if (listeners.get(t) === fn) listeners.delete(t); },
      focus() {},
      append(...nodes) { nodes.forEach(n => { el.children.push(n); if (n.id) byId.set(n.id, n); }); },
      querySelector: () => null,
      querySelectorAll: () => []
    };
    if (id) byId.set(id, el);
    return el;
  };
  const body = mkEl('body');
  const doc = {
    body, hidden: false, title: '', activeElement: null,
    documentElement: mkEl('html'),
    addEventListener() {}, removeEventListener() {},
    getElementById: id => byId.get(id) || null,
    querySelector(sel) {
      const m = sel.match(/^#([\w-]+)$/);
      if (m) return byId.get(m[1]) || null;
      return null;
    },
    querySelectorAll(sel) {
      if (sel === '.modal.open') return [...byId.values()].filter(e => e.classList.contains('modal') && e.classList.contains('open'));
      return [];
    },
    createElement: tag => mkEl(tag)
  };
  return { doc, body, mkEl };
}

describe('v18 Part A — Nutrition & fat-ledger refinements', () => {
  test('SOUP_OIL_MM.film upgraded to [0, 0.05, 0.1] and cutRuleFor honors lean cut notes without shifting plain 排骨', () => {
    const app = loadApp();
    const SOUP_OIL_MM = app.get('SOUP_OIL_MM');
    assert.deepEqual([...SOUP_OIL_MM.film], [0, 0.05, 0.1]);

    const cutRuleFor = app.get('cutRuleFor');
    const plainRib = cutRuleFor('排骨', 'meat');
    const leanRibFromNote = cutRuleFor('排骨', 'meat', { noteText: '藥膳瘦排骨湯' });
    assert.ok(plainRib, 'plain 排骨 without lean cue gets default rib cut rule');
    assert.equal(plainRib.fat[1], 17, 'plain 排骨 center fat stays 17 g/100 g');
    assert.equal(leanRibFromNote, null, 'note naming 瘦排骨 skips default fatty cut override so model lean estimate stands');

    const prompt = app.get('buildPrecisePrompt')({ lang: 'zh', imageCount: 1, note: '干貝醬炒空心菜' });
    assert.match(String(prompt?.system || prompt), /干貝醬炒/);
    assert.match(JSON.stringify(app.get('PRECISE_SCHEMA')), /inner rim diameter/);
  });
});

describe('v18 Part B — Plate strip, camera spirit level, multi-course pool & 4-step onboarding', () => {
  test('B1: renderPlates auto-scrolls #plateStrip to right end on load/new meal and preserves manual scroll on routine re-renders', () => {
    const { doc, body, mkEl } = makeMiniDom();
    const strip = mkEl('div', { id: 'plateStrip' });
    strip.scrollWidth = 760;
    strip.clientWidth = 340;
    strip.scrollLeft = 0;
    body.append(strip);

    const app = loadApp({ globals: { document: doc, requestAnimationFrame: null } });
    const today = app.get('todayStr')();
    const mkMeal = (i, time) => ({ id: 'm' + i, date: today, time, name: '餐' + i, cal: 450, p: 25, c: 50, f: 14, items: [] });
    const meals6 = ['08:00', '10:30', '12:15', '15:00', '18:30', '21:00'].map((tm, i) => mkMeal(i, tm));

    // Initial render auto-scrolls to right end (420px) and enables left-only fade.
    app.get('renderPlates')(meals6, today);
    assert.equal(strip.scrollLeft, 420);
    assert.equal(strip.dataset.fadeL, '1');
    assert.equal(strip.dataset.fadeR, '0');

    // User manually scrolls left to inspect breakfast; routine re-render (same date/count/draft) preserves scrollLeft.
    strip.scrollLeft = 40;
    app.get('renderPlates')(meals6, today);
    assert.equal(strip.scrollLeft, 40);
    assert.equal(strip.dataset.fadeL, '1');
    assert.equal(strip.dataset.fadeR, '1');

    // Adding a 7th meal auto-scrolls back to the right end so Next Plate stays immediately visible.
    const meals7 = [...meals6, mkMeal(6, '22:00')];
    app.get('renderPlates')(meals7, today);
    assert.equal(strip.scrollLeft, 420);
  });

  test('B2 & B3: cameraModal removes top-right system camera, enables spirit level by default, requests iOS motion sync, and cleans listeners', async () => {
    const html = readSrc('index.html');
    const camStart = html.indexOf('id="cameraModal"');
    const camEnd = html.indexOf('id="captureChoiceModal"', camStart);
    const camHtml = html.slice(camStart, camEnd);
    const fallbackStart = camHtml.indexOf('id="cameraFallbackOverlay"');
    assert.doesNotMatch(camHtml.slice(0, fallbackStart), /data-action="camera-system"/,
      'active camera header must not show system camera button');
    assert.match(camHtml.slice(fallbackStart), /data-action="camera-system"/,
      'camera fallback overlay must keep system camera button');
    assert.match(camHtml, /id="cameraLevelBtn"[^>]*data-action="camera-level"[^>]*aria-pressed="true"/);
    assert.match(camHtml, /id="cameraGalleryBtn"[^>]*data-action="camera-pick-gallery"/);

    const { doc, body, mkEl } = makeMiniDom();
    const camModal = mkEl('div', { id: 'cameraModal', classes: ['modal'] });
    const video = mkEl('video', { id: 'cameraVideo' });
    video.readyState = 2;
    video.play = async () => {};
    const loadOv = mkEl('div', { id: 'cameraLoadingOverlay', classes: ['hidden'] });
    const fbOv = mkEl('div', { id: 'cameraFallbackOverlay', classes: ['hidden'] });
    const fbText = mkEl('p', { id: 'cameraFallbackText' });
    const hint = mkEl('p', { id: 'cameraHintPill', classes: ['hidden'] });
    const shutter = mkEl('button', { id: 'cameraShutterBtn' });
    const doneBtn = mkEl('button', { id: 'cameraDoneBtn' });
    const strip = mkEl('div', { id: 'cameraStrip', classes: ['hidden'] });
    const lvlBtn = mkEl('button', { id: 'cameraLevelBtn' });
    const lvlOv = mkEl('div', { id: 'cameraLevelOverlay', classes: ['hidden'] });
    const lvlBadge = mkEl('span', { id: 'cameraLevelBadge', classes: ['hidden'] });
    const lvlDot = mkEl('svg', { id: 'cameraLevelDot' });
    body.append(camModal, video, loadOv, fbOv, fbText, hint, shutter, doneBtn, strip, lvlBtn, lvlOv, lvlBadge, lvlDot);

    const events = [];
    const listeners = new Map();
    const win = {
      addEventListener(type, fn) { listeners.set(type, fn); },
      removeEventListener(type, fn) { if (listeners.get(type) === fn) listeners.delete(type); },
      DeviceMotionEvent: {
        requestPermission() { events.push('motionPerm'); return Promise.resolve('granted'); }
      }
    };
    const app = loadApp({ globals: { document: doc, window: win, requestAnimationFrame: null } });
    app.ctx.navigator = {
      mediaDevices: {
        getUserMedia: async () => {
          events.push('getUserMedia');
          return { getTracks: () => [{ stop() {} }], getVideoTracks: () => [] };
        }
      }
    };
    app.run('modal.open = id => $("#" + id)?.classList.add("open"); modal.isOpen = id => $("#" + id)?.classList.contains("open");');

    assert.equal(app.get('cameraLevel').enabled, true, 'spirit level must be enabled by default');
    await app.get('burstCamera').open({ mode: 'auto' });
    assert.deepEqual(events, ['motionPerm', 'getUserMedia'], 'motion permission must be requested synchronously before getUserMedia');
    assert.equal(lvlOv.classList.contains('hidden'), false, 'level overlay must be visible when camera is live');
    assert.equal(strip.classList.contains('hidden'), true, 'empty cameraStrip must stay hidden until a shot is taken');
    assert.ok(listeners.has('devicemotion'), 'devicemotion listener must be attached');

    // Top-down flat (0°) vs 45° side alignment
    app.get('cameraLevel').onMotion({ accelerationIncludingGravity: { x: 0.05, y: 0.04, z: -9.8 } });
    assert.equal(app.get('cameraLevel').state, 'flat');
    assert.equal(lvlOv.dataset.levelState, 'flat');

    app.get('cameraLevel').onMotion({ accelerationIncludingGravity: { x: 0.02, y: 6.93, z: -6.93 } });
    assert.equal(app.get('cameraLevel').state, 'side');
    assert.equal(lvlOv.dataset.levelState, 'side');

    // Toggle OFF hides overlay and removes listeners; stop() always cleans up
    app.get('burstCamera').toggleLevel();
    assert.equal(app.get('cameraLevel').enabled, false);
    assert.equal(lvlOv.classList.contains('hidden'), true);
    assert.equal(listeners.has('devicemotion'), false);
    app.get('burstCamera').toggleLevel();
    assert.equal(listeners.has('devicemotion'), true);
    app.get('burstCamera').stop();
    assert.equal(listeners.has('devicemotion'), false, 'burstCamera.stop() must remove sensor listeners');
  });

  test('B4 & C3: pick pool pins +New course outside #draftTargetPills, prevents empty-group spam, and split-each supports Undo', async () => {
    const { doc, body, mkEl } = makeMiniDom();
    const host = mkEl('div', { id: 'uploadSlots' });
    body.append(host);
    const app = loadApp({ globals: { document: doc } });
    const toasts = [];
    app.ctx.__toasts = toasts;
    app.run('toast = (m, type, act) => globalThis.__toasts.push({ m, type, act }); renderPlates = () => {};');
    app.get('registerPhotoHooks')({
      putDraftPhoto: async () => true, getDraftPhoto: async () => null,
      getDraftPhotos: async () => new Map(), deleteDraftPhotos: async () => {}
    });

    await app.get('storeOneDraftEncoded')({ data: JPEG, thumb: JPEG, tinyThumb: JPEG }, { toPool: true });
    await app.get('storeOneDraftEncoded')({ data: JPEG, thumb: JPEG, tinyThumb: JPEG }, { toPool: true });
    app.get('renderCaptureTray')();

    assert.match(host.innerHTML, /id="draftTargetPills"[^>]*h-scroll-fade/);
    const pillsIdx = host.innerHTML.indexOf('id="draftTargetPills"');
    const pillsClose = host.innerHTML.indexOf('</div>', pillsIdx);
    const newGroupIdx = host.innerHTML.indexOf('data-action="draft-new-group"');
    assert.ok(newGroupIdx > pillsClose, '+New course button must sit outside #draftTargetPills so it stays pinned');
    assert.ok(host.innerHTML.includes(app.get('I18N').zh.capPoolHint), 'pick pool must display capPoolHint');

    // Clicking +New course when Course 1 is already empty reuses Course 1 instead of creating Course 2
    assert.equal(app.run('draftState.groups.length'), 1);
    app.get('ACTIONS')['draft-new-group']();
    assert.equal(app.run('draftState.groups.length'), 1, 'empty-group reuse guard must block duplicate empty pills');
    assert.ok(toasts.some(x => x.m.includes('尚未選照片')));

    // Split each photo to its own course + Undo restores exact prior pool
    toasts.length = 0;
    app.get('splitEachPoolToGroups')();
    assert.equal(app.run('draftState.pool.length'), 0);
    assert.equal(app.run('draftState.groups.length'), 2);
    const undoAct = toasts.at(-1)?.act;
    assert.ok(undoAct && typeof undoAct.run === 'function', 'splitEachPoolToGroups must expose an Undo action');
    undoAct.run();
    assert.equal(app.run('draftState.pool.length'), 2);
    assert.equal(app.run('draftState.groups.length'), 1);
  });

  test('B5: 4-step v17 onboarding renders capture guide on step 3, PWA home-screen tips on step 4, and steps back cleanly', () => {
    const { doc, body, mkEl } = makeMiniDom();
    const ob = mkEl('div', { id: 'onboarding', classes: ['hidden'] });
    const obBack = mkEl('button', { id: 'obBack' });
    const obDots = mkEl('div', { id: 'obDots' });
    const obBody = mkEl('div', { id: 'obBody' });
    ob.append(obBack, obDots, obBody);
    body.append(ob);

    const app = loadApp({ globals: { document: doc } });
    assert.equal(app.get('OB_STEPS'), 4);

    app.get('openOnboarding')(3);
    assert.match(obDots.innerHTML, /4/);
    assert.match(obBody.innerHTML, /連拍相機＋水平準心/);
    assert.match(obBody.innerHTML, /1280px/);
    assert.match(obBody.innerHTML, /data-next="4"/);

    app.get('showOnboardingStep')(4);
    assert.match(obBody.innerHTML, /加入主畫面/);
    assert.match(obBody.innerHTML, /7 天/);
    assert.match(obBody.innerHTML, /data-action="ob-finish"/);

    app.get('onboardingBack')();
    assert.equal(String(obBack.dataset.step), '3');
  });
});

describe('v18 Part C — Android Back overlay stack, PWA manifest, voice & video capture hygiene', () => {
  test('manifest.webmanifest separates any and maskable icons for 192px and 512px', () => {
    const m = JSON.parse(readSrc('manifest.webmanifest'));
    const purposes = m.icons.map(i => `${i.sizes}:${i.purpose}`);
    assert.ok(purposes.includes('192x192:any'));
    assert.ok(purposes.includes('192x192:maskable'));
    assert.ok(purposes.includes('512x512:any'));
    assert.ok(purposes.includes('512x512:maskable'));
  });

  test('overlayBack handles Back dismissal, dirtyGuard re-push, and coalesces menu->modal without history.back() race', async () => {
    const { doc, body, mkEl } = makeMiniDom();
    const modalEl = mkEl('div', { id: 'goalModal', classes: ['modal'] });
    const menuEl = mkEl('div', { id: 'appMenu', classes: ['hidden'] });
    const menuBtn = mkEl('button', { id: 'menuBtn' });
    body.append(modalEl, menuEl, menuBtn);

    const histOps = [];
    const hist = {
      state: null,
      pushState(st) { this.state = st; histOps.push('push:' + st.nlOverlay); },
      replaceState(st) { this.state = st; histOps.push('replace:' + st.nlOverlay); },
      back() { histOps.push('back'); },
      go(n) { histOps.push('go:' + n); }
    };
    const win = { scrollY: 0, scrollTo() {}, addEventListener() {}, removeEventListener() {} };
    const app = loadApp({ globals: { document: doc, window: win, history: hist, location: { protocol: 'https:', origin: 'https://example.com' } } });
    app.run('toast = () => {};');

    // Menu -> Modal synchronous transition must coalesce into replaceState with zero history.back()
    app.get('appMenu').set(true);
    app.get('appMenu').set(false);
    app.get('modal').open('goalModal');
    await Promise.resolve();
    assert.deepEqual(histOps, ['push:menu', 'replace:goalModal']);

    // Dirty modal blocks Back on first popstate and re-pushes history state
    app.get('dirtyGuard').mark('goalModal');
    app.get('overlayBack').handlePopState();
    assert.equal(app.get('modal').isOpen('goalModal'), true, 'dirty modal must stay open on 1st Back');
    assert.equal(histOps.at(-1), 'push:goalModal');

    // Second Back within confirm window closes modal cleanly
    app.get('overlayBack').handlePopState();
    assert.equal(app.get('modal').isOpen('goalModal'), false, 'dirty modal closes on 2nd Back');
  });

  test('voice.js prioritizes opus webm, keeps in-flight transcription on visibilitychange, skips touch focus, and video encoder draws once', () => {
    const app = loadApp();
    assert.equal(app.get('VOICE_MIME_CANDIDATES')[0], 'audio/webm;codecs=opus');

    // keepTranscribing preserves transcribing state while cancelling recording state
    app.run('state.voice = { status: "transcribing", startedAt: 1 };');
    app.get('cancelVoiceRecording')({ keepTranscribing: true });
    assert.equal(app.get('state').voice.status, 'transcribing');
    app.run('state.voice = { status: "recording", startedAt: 1 };');
    app.get('cancelVoiceRecording')({ keepTranscribing: true });
    assert.equal(app.get('state').voice.status, 'idle');

    // Touch-only device skips auto-focus in appendMealNote
    const { doc, body, mkEl } = makeMiniDom();
    const noteEl = mkEl('input', { id: 'mealNoteInput' });
    let focused = false;
    noteEl.focus = () => { focused = true; };
    body.append(noteEl);
    const touchApp = loadApp({
      globals: { document: doc, matchMedia: q => ({ matches: q.includes('pointer: coarse') }) }
    });
    touchApp.get('appendMealNote')('無糖豆漿');
    assert.equal(noteEl.value, '無糖豆漿');
    assert.equal(focused, false, 'touch-only phone must not pop up keyboard after voice append');

    // encodeVideoFrameToDraft draws live video exactly once (thumbnails derived from snapshot canvas)
    let videoDraws = 0;
    const videoObj = { videoWidth: 1440, videoHeight: 1080 };
    const origCreate = doc.createElement.bind(doc);
    doc.createElement = tag => {
      if (tag !== 'canvas') return origCreate(tag);
      return {
        width: 0, height: 0,
        getContext: () => ({ drawImage(src) { if (src === videoObj) videoDraws++; } }),
        toDataURL: () => JPEG
      };
    };
    const encApp = loadApp({ globals: { document: doc } });
    const out = encApp.get('encodeVideoFrameToDraft')(videoObj);
    assert.ok(out && out.data === JPEG && out.thumb === JPEG && out.tinyThumb === JPEG);
    assert.equal(videoDraws, 1, 'live video frame must be drawn exactly once per shutter tap');
  });
});
