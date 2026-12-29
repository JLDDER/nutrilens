/**
 * Toast swipe engine, dialogA11y, menu/tabs keyboard, theme/WCAG/PWA, daily UX flow & craft regressions.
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

describe('swipe-to-dismiss toast engine', () => {
  function makeToastEnv({ reducedMotion = false, lang = 'zh' } = {}) {
    let now = 10_000, nextId = 1;
    const timers = new Map();
    const fakeSetTimeout = (cb, ms = 0) => {
      const id = nextId++;
      timers.set(id, { id, cb, at: now + Math.max(0, Number(ms) || 0) });
      return id;
    };
    const fakeClearTimeout = id => { timers.delete(id); };
    const tick = ms => {
      const target = now + ms;
      while (true) {
        let next = null;
        for (const t of timers.values()) {
          if (t.at <= target && (!next || t.at < next.at || (t.at === next.at && t.id < next.id))) next = t;
        }
        if (!next) break;
        timers.delete(next.id);
        now = next.at;
        next.cb();
      }
      now = target;
    };
    class FakeDate extends Date { static now() { return now; } }

    const matchesSimple = (el, sel) => sel.split(',').map(s => s.trim()).some(part => {
      if (part === 'button' || part === 'a' || part === 'input') return el.tagName === part.toUpperCase();
      const attr = part.match(/^\[([a-z0-9-]+)(?:="([^"]*)")?\]$/i);
      if (attr) return attr[2] === undefined ? el.hasAttribute(attr[1]) : el.getAttribute(attr[1]) === attr[2];
      if (part.startsWith('.')) return el.classList.contains(part.slice(1));
      return false;
    });

    function mkEl(tag = 'div') {
      const attrs = new Map();
      const listeners = new Map();
      const classes = new Set();
      const el = {
        tagName: tag.toUpperCase(),
        parentNode: null,
        children: [],
        style: {},
        dataset: {},
        type: '',
        textContent: '',
        innerHTML: '',
        title: '',
        offsetWidth: 260,
        capturedPointers: [],
        releasedPointers: [],
        get className() { return [...classes].join(' '); },
        set className(v) { classes.clear(); String(v || '').split(/\s+/).filter(Boolean).forEach(c => classes.add(c)); },
        classList: {
          add: (...cs) => cs.forEach(c => classes.add(c)),
          remove: (...cs) => cs.forEach(c => classes.delete(c)),
          toggle: (c, f) => (f === undefined ? (classes.has(c) ? (classes.delete(c), false) : (classes.add(c), true))
            : (f ? (classes.add(c), true) : (classes.delete(c), false))),
          contains: c => classes.has(c)
        },
        setAttribute(k, v) { attrs.set(k, String(v)); },
        getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
        hasAttribute(k) { return attrs.has(k); },
        removeAttribute(k) { attrs.delete(k); },
        append(...nodes) {
          for (const n of nodes) {
            if (!n || typeof n !== 'object') continue;
            if (n.parentNode) n.remove();
            n.parentNode = el;
            el.children.push(n);
          }
        },
        remove() {
          if (!el.parentNode) return;
          const idx = el.parentNode.children.indexOf(el);
          if (idx >= 0) el.parentNode.children.splice(idx, 1);
          el.parentNode = null;
        },
        replaceChildren(...nodes) {
          for (const c of [...el.children]) c.parentNode = null;
          el.children.length = 0;
          el.append(...nodes);
        },
        contains(other) {
          let cur = other;
          while (cur) { if (cur === el) return true; cur = cur.parentNode; }
          return false;
        },
        closest(sel) {
          let cur = el;
          while (cur) { if (matchesSimple(cur, sel)) return cur; cur = cur.parentNode; }
          return null;
        },
        querySelectorAll(sel) {
          const out = [];
          const walk = node => {
            for (const c of node.children) {
              if (matchesSimple(c, sel)) out.push(c);
              walk(c);
            }
          };
          walk(el);
          return out;
        },
        querySelector(sel) { return el.querySelectorAll(sel)[0] || null; },
        addEventListener(type, handler, opts) {
          const list = listeners.get(type) || [];
          list.push({ handler, once: !!(opts && opts.once) });
          listeners.set(type, list);
        },
        removeEventListener(type, handler) {
          const list = listeners.get(type);
          if (!list) return;
          listeners.set(type, list.filter(x => x.handler !== handler));
        },
        dispatch(type, init = {}) {
          const ev = { type, target: el, currentTarget: el, button: 0, pointerId: 1, pointerType: 'mouse',
            timeStamp: now, preventDefault() {}, stopPropagation() {}, ...init };
          const list = [...(listeners.get(type) || [])];
          for (const entry of list) {
            if (entry.once) el.removeEventListener(type, entry.handler);
            entry.handler.call(el, ev);
          }
          return ev;
        },
        setPointerCapture(id) { el.capturedPointers.push(id); },
        releasePointerCapture(id) { el.releasedPointers.push(id); }
      };
      return el;
    }

    const box = mkEl('div');
    const doc = {
      addEventListener() {}, removeEventListener() {},
      documentElement: { classList: { contains: () => false, add() {}, remove() {}, toggle() {} }, lang: 'zh-Hant' },
      querySelector: sel => (sel === '#toastContainer' ? box : null),
      querySelectorAll: () => [],
      getElementById: id => (id === 'toastContainer' ? box : null),
      createElement: tag => mkEl(tag),
      hidden: false, title: ''
    };
    const matchMedia = q => ({ matches: reducedMotion && /prefers-reduced-motion:\s*reduce/.test(q) });
    const a = loadApp({
      storage: { nutrilens_lang_v1: lang },
      globals: { document: doc, setTimeout: fakeSetTimeout, clearTimeout: fakeClearTimeout, Date: FakeDate, matchMedia }
    });
    return { app: a, box, tick, getNow: () => now, pendingTimers: () => timers.size };
  }

  test('evalToastSwipe evaluates left, right, up, fast flick, and short spring-back thresholds', () => {
    const evalSwipe = fn('evalToastSwipe');
    // Left / right distance thresholds (±72px)
    assert.equal(evalSwipe({ dx: -72, dy: 0, vx: 0, vy: 0 }), 'left');
    assert.equal(evalSwipe({ dx: -120, dy: 0, vx: -0.2, vy: 0 }), 'left');
    assert.equal(evalSwipe({ dx: 72, dy: 0, vx: 0, vy: 0 }), 'right');
    assert.equal(evalSwipe({ dx: 110, dy: 0, vx: 0.1, vy: 0 }), 'right');
    // Upward swipe threshold (<= -36px)
    assert.equal(evalSwipe({ dx: 0, dy: -36, vx: 0, vy: 0 }), 'up');
    assert.equal(evalSwipe({ dx: 0, dy: -70, vx: 0, vy: -0.1 }), 'up');
    // Fast horizontal flick (|vx| >= 0.45 px/ms)
    assert.equal(evalSwipe({ dx: -24, dy: 0, vx: -0.45, vy: 0 }), 'left');
    assert.equal(evalSwipe({ dx: 24, dy: 0, vx: 0.55, vy: 0 }), 'right');
    // Short drag or downward drag below threshold -> null (spring back)
    assert.equal(evalSwipe({ dx: 0, dy: 0, vx: 0, vy: 0 }), null);
    assert.equal(evalSwipe({ dx: -71, dy: 0, vx: -0.44, vy: 0 }), null);
    assert.equal(evalSwipe({ dx: 71, dy: 0, vx: 0.44, vy: 0 }), null);
    assert.equal(evalSwipe({ dx: 0, dy: -35, vx: 0, vy: -0.44 }), null);
    assert.equal(evalSwipe({ dx: 0, dy: 80, vx: 0, vy: 0.8 }), null);
  });

  test('pointer drag starting on Undo or close button does not initiate swipe and click fires cleanly', () => {
    const { app: a, box, tick } = makeToastEnv();
    let undone = 0;
    a.get('toast')('已刪除這筆紀錄', 'success', { label: '復原', run: () => { undone++; } });
    assert.equal(box.children.length, 1);
    const toastEl = box.children[0];
    const buttons = toastEl.querySelectorAll('button');
    const undoBtn = buttons.find(b => b.textContent === '復原');
    const closeBtn = buttons.find(b => b.getAttribute('aria-label') === a.get('t')('toastClose'));
    assert.ok(undoBtn, 'Undo button should exist');
    assert.ok(closeBtn, 'Close button should exist');

    // Pointer sequence starting on Undo button must NOT start swipe or capture pointer.
    toastEl.dispatch('pointerdown', { target: undoBtn, clientX: 100, clientY: 20, pointerId: 7 });
    toastEl.dispatch('pointermove', { target: undoBtn, clientX: 220, clientY: 20, pointerId: 7 });
    toastEl.dispatch('pointerup', { target: undoBtn, clientX: 220, clientY: 20, pointerId: 7 });
    assert.deepEqual(toastEl.capturedPointers, []);
    assert.equal(toastEl.classList.contains('is-dragging'), false);
    assert.equal(toastEl.style.transform || '', '');
    assert.equal(box.children.length, 1);

    // Clicking Undo executes action.run() and removes the toast.
    undoBtn.dispatch('click');
    assert.equal(undone, 1);
    assert.equal(box.children.length, 0);

    // Same isolation for close button, plus click dismisses toast.
    a.get('toast')('測試通知');
    const t2 = box.children[0];
    const close2 = t2.querySelectorAll('button').find(b => b.getAttribute('aria-label') === a.get('t')('toastClose'));
    t2.dispatch('pointerdown', { target: close2, clientX: 200, clientY: 20, pointerId: 8 });
    t2.dispatch('pointermove', { target: close2, clientX: 320, clientY: 20, pointerId: 8 });
    t2.dispatch('pointerup', { target: close2, clientX: 320, clientY: 20, pointerId: 8 });
    assert.deepEqual(t2.capturedPointers, []);
    assert.equal(box.children.length, 1);
    close2.dispatch('click');
    tick(300);
    assert.equal(box.children.length, 0);
  });

  test('dragging past threshold dismisses toast; short drag springs back without dismissing', () => {
    const { app: a, box, tick } = makeToastEnv();
    a.get('toast')('已切換至暗色模式');
    const el = box.children[0];

    // Short drag (40px < 72px, slow) updates transform then springs back on release.
    el.dispatch('pointerdown', { clientX: 100, clientY: 20, pointerId: 1 });
    tick(200);
    el.dispatch('pointermove', { clientX: 140, clientY: 22, pointerId: 1 });
    assert.equal(el.classList.contains('is-dragging'), true);
    assert.equal(el.style.transform, 'translate3d(40px, 0px, 0)');
    assert.ok(Number(el.style.opacity) < 1 && Number(el.style.opacity) > 0);
    el.dispatch('pointerup', { clientX: 140, clientY: 22, pointerId: 1 });
    assert.equal(el.classList.contains('is-dragging'), false);
    assert.equal(el.style.transform, '');
    assert.equal(el.style.opacity, '');
    assert.equal(box.children.length, 1, 'short drag must not dismiss toast');

    // Drag past horizontal threshold (+96px) dismisses toast cleanly.
    el.dispatch('pointerdown', { clientX: 100, clientY: 20, pointerId: 2 });
    tick(100);
    el.dispatch('pointermove', { clientX: 196, clientY: 22, pointerId: 2 });
    el.dispatch('pointerup', { clientX: 196, clientY: 22, pointerId: 2 });
    tick(300);
    assert.equal(box.children.length, 0, 'drag past threshold must dismiss toast');

    // Drag upward past threshold (-48px) dismisses toast immediately when reduced motion is enabled.
    const reduced = makeToastEnv({ reducedMotion: true });
    reduced.app.get('toast')('已切換至亮色模式');
    const el2 = reduced.box.children[0];
    el2.dispatch('pointerdown', { clientX: 100, clientY: 80, pointerId: 3 });
    reduced.tick(80);
    el2.dispatch('pointermove', { clientX: 102, clientY: 32, pointerId: 3 });
    el2.dispatch('pointerup', { clientX: 102, clientY: 32, pointerId: 3 });
    assert.equal(reduced.box.children.length, 0, 'reduced-motion swipe dismiss should remove immediately');
  });

  test('new routine toast preserves active Undo toast and stacks at most 2 toasts', () => {
    const { app: a, box } = makeToastEnv();
    a.get('toast')('已刪除這筆紀錄', 'success', { label: '復原', run() {} });
    assert.equal(box.children.length, 1);

    // Sending a routine toast must NOT wipe out the Undo toast.
    a.get('toast')('已切換至暗色模式');
    assert.equal(box.children.length, 2);
    assert.ok(box.children[0].querySelectorAll('button').some(b => b.textContent === '復原'), 'active Undo toast must stay first');
    assert.equal(box.children[1].children.find(c => c.tagName === 'SPAN')?.textContent, '已切換至暗色模式');

    // Sending another routine toast replaces only the previous routine toast (max 2 stacked).
    a.get('toast')('已切換至亮色模式');
    assert.equal(box.children.length, 2);
    assert.ok(box.children[0].querySelectorAll('button').some(b => b.textContent === '復原'));
    assert.equal(box.children[1].children.find(c => c.tagName === 'SPAN')?.textContent, '已切換至亮色模式');
  });

  test('mouseenter, focusin, and dragging pause auto-dismiss and resume with >= 1500ms grace', () => {
    const { app: a, box, tick } = makeToastEnv();
    const toastMs = a.get('CONFIG').ui.toastMs;

    // 1. mouseenter / mouseleave
    a.get('toast')('懸停測試');
    const el1 = box.children[0];
    tick(toastMs - 200);
    el1.dispatch('mouseenter');
    tick(5000);
    assert.equal(box.children.length, 1, 'toast must stay alive while hovered');
    el1.dispatch('mouseleave');
    tick(1400);
    assert.equal(box.children.length, 1, 'toast must keep at least 1500ms grace after mouseleave');
    tick(400);
    assert.equal(box.children.length, 0, 'toast should dismiss after grace expires');

    // 2. focusin / focusout
    a.get('toast')('焦點測試');
    const el2 = box.children[0];
    tick(toastMs - 100);
    el2.dispatch('focusin');
    tick(5000);
    assert.equal(box.children.length, 1, 'toast must stay alive while focused');
    el2.dispatch('focusout', { relatedTarget: null });
    tick(1400);
    assert.equal(box.children.length, 1, 'toast must keep at least 1500ms grace after focusout');
    tick(400);
    assert.equal(box.children.length, 0);

    // 3. pointer drag cancel / short drag
    a.get('toast')('拖曳暫停測試');
    const el3 = box.children[0];
    tick(toastMs - 150);
    el3.dispatch('pointerdown', { clientX: 100, clientY: 20, pointerId: 4 });
    tick(4000);
    assert.equal(box.children.length, 1, 'toast must stay alive while dragging');
    el3.dispatch('pointermove', { clientX: 120, clientY: 20, pointerId: 4 });
    el3.dispatch('pointerup', { clientX: 120, clientY: 20, pointerId: 4 });
    tick(1400);
    assert.equal(box.children.length, 1, 'toast must keep at least 1500ms grace after drag release');
    tick(400);
    assert.equal(box.children.length, 0);
  });

  test('error toasts use role="alert", non-error use role="status", and close button has localized aria-label', () => {
    const zh = makeToastEnv({ lang: 'zh' });
    zh.app.get('toast')('一般訊息');
    const okEl = zh.box.children[0];
    assert.equal(okEl.getAttribute('role'), 'status');
    const okClose = okEl.querySelectorAll('button').find(b => b.getAttribute('aria-label'));
    assert.ok(okClose, 'status toast needs a keyboard-accessible close button');
    assert.equal(okClose.type, 'button');
    assert.equal(okClose.getAttribute('aria-label'), zh.app.get('I18N').zh.toastClose);

    zh.app.get('toast')('發生錯誤', 'error');
    const errEl = zh.box.children[0];
    assert.equal(errEl.getAttribute('role'), 'alert');
    const errClose = errEl.querySelectorAll('button').find(b => b.getAttribute('aria-label'));
    assert.equal(errClose.getAttribute('aria-label'), zh.app.get('I18N').zh.toastClose);

    const en = makeToastEnv({ lang: 'en' });
    en.app.get('toast')('Saved');
    const enClose = en.box.children[0].querySelectorAll('button').find(b => b.getAttribute('aria-label'));
    assert.equal(enClose.getAttribute('aria-label'), en.app.get('I18N').en.toastClose);
    assert.notEqual(zh.app.get('I18N').zh.toastClose, en.app.get('I18N').en.toastClose);
  });

  test('fast horizontal flick dismisses, pointercancel springs back, internal focusout stays paused, and CSS positions below header', () => {
    const { app: a, box, tick } = makeToastEnv();
    // Fast horizontal flick (< 72px distance, >= 0.45 px/ms velocity) dismisses toast.
    a.get('toast')('快甩測試');
    const el1 = box.children[0];
    el1.dispatch('pointerdown', { clientX: 100, clientY: 20, pointerId: 10 });
    tick(20);
    el1.dispatch('pointermove', { clientX: 120, clientY: 20, pointerId: 10 }); // dx=20, dt=20 -> vx=1.0 px/ms
    el1.dispatch('pointerup', { clientX: 120, clientY: 20, pointerId: 10 });
    tick(300);
    assert.equal(box.children.length, 0, 'fast horizontal flick should dismiss');

    // pointercancel springs back without dismissing.
    a.get('toast')('取消手勢測試');
    const el2 = box.children[0];
    el2.dispatch('pointerdown', { clientX: 100, clientY: 20, pointerId: 11 });
    tick(100);
    el2.dispatch('pointermove', { clientX: 200, clientY: 20, pointerId: 11 });
    el2.dispatch('pointercancel', { clientX: 200, clientY: 20, pointerId: 11 });
    assert.equal(el2.style.transform, '');
    assert.equal(el2.style.opacity, '');
    assert.equal(box.children.length, 1, 'pointercancel must not dismiss');

    // Moving focus between Undo and Close buttons inside the same toast keeps countdown paused.
    a.get('toast')('已刪除', 'success', { label: '復原', run() {} });
    const el3 = box.children[0];
    const [undoBtn, closeBtn] = el3.querySelectorAll('button');
    el3.dispatch('focusin', { target: undoBtn });
    el3.dispatch('focusout', { target: undoBtn, relatedTarget: closeBtn });
    tick(10_000);
    assert.equal(box.children.length, 1, 'focus moving inside toast must keep timer paused');

    // Static positioning & touch-action verification.
    const srcDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
    const html = fs.readFileSync(path.join(srcDir, 'index.html'), 'utf8');
    const css = fs.readFileSync(path.join(srcDir, 'css', 'app.css'), 'utf8');
    const containerTag = html.match(/<div[\s\S]*?id="toastContainer"[\s\S]*?>/)?.[0] || '';
    assert.doesNotMatch(containerTag, /\b(?:sm:)?top-[35]\b/, '#toastContainer must not use top-3/sm:top-5');
    assert.doesNotMatch(containerTag, /\baria-live=/, '#toastContainer must not declare nested aria-live');
    assert.match(css, /#toastContainer\s*\{[^}]*top:\s*calc\(env\(safe-area-inset-top\)\s*\+\s*4\.25rem\)/);
    assert.match(css, /\.toast-item\s*\{[^}]*touch-action:\s*none/);
  });

  test('new routine toast during stacked routine .is-closing preserves active Undo toast and clearToasts cancels exitTimers', () => {
    const { app: a, box, tick, pendingTimers } = makeToastEnv();
    a.get('toast')('已刪除這筆紀錄', 'success', { label: '復原', run() {} });
    a.get('toast')('第一則通知');
    assert.equal(box.children.length, 2);

    // Put the stacked routine toast into its 220ms .is-closing animation phase via close button.
    const r1 = box.children[1];
    r1.querySelectorAll('button').find(b => b.getAttribute('aria-label')).dispatch('click');
    assert.equal(r1.classList.contains('is-closing'), true);
    assert.equal(box.children.length, 2, 'closing toast still in DOM during 220ms exit');

    // Triggering a second routine toast before exit finishes must remove r1 immediately and KEEP the active Undo toast.
    a.get('toast')('第二則通知');
    assert.equal(box.children.length, 2, 'should stack active Undo + new routine toast');
    assert.ok(box.children[0].querySelectorAll('button').some(b => b.textContent === '復原'), 'active Undo toast must be preserved');
    assert.equal(box.children[1].children.find(c => c.tagName === 'SPAN')?.textContent, '第二則通知');
    assert.equal(r1.parentNode, null, 'closing routine toast must be disposed immediately');

    // clearToasts() during .is-closing must remove closing toasts immediately and cancel pending exitTimers.
    const r2 = box.children[1];
    r2.querySelectorAll('button').find(b => b.getAttribute('aria-label')).dispatch('click');
    assert.equal(r2.classList.contains('is-closing'), true);
    a.get('clearToasts')();
    assert.equal(box.children.length, 0, 'clearToasts must remove .is-closing toasts immediately');
    assert.equal(pendingTimers(), 0, 'clearToasts must cancel pending auto and exit timers');
    tick(500);
    assert.equal(box.children.length, 0);
  });

  test('touch tap followed by synthesized mouseenter does not freeze auto-dismiss', () => {
    const { app: a, box, tick } = makeToastEnv();
    a.get('toast')('觸控輕點測試');
    const el = box.children[0];

    // Touch tap (< 8px movement) followed by browser-synthesized mouseenter.
    el.dispatch('pointerdown', { pointerType: 'touch', pointerId: 21, clientX: 100, clientY: 20 });
    tick(40);
    el.dispatch('pointerup', { pointerType: 'touch', pointerId: 21, clientX: 102, clientY: 20 });
    tick(50);
    el.dispatch('mouseenter');

    // Toast must still auto-dismiss after its remaining time (not stalled forever by synthesized hover).
    tick(a.get('CONFIG').ui.toastMs + 500);
    assert.equal(box.children.length, 0, 'synthesized touch mouseenter must not freeze auto-dismiss');
  });
});

describe('a11y: dialogA11y, menu/tabs keyboard, dirtyGuard, beforeunload, lang detection, photo viewer & form validation', () => {
  function makeA11yEnv({ storage = {}, navigator: nav } = {}) {
    const docListeners = new Map();
    const winListeners = new Map();
    let activeElement = null;

    const matchesPart = (el, part) => {
      part = part.trim();
      if (!part) return false;
      // Handle comma-separated OR compound selectors like button:not([disabled]), .modal.open, [role="tab"], #id
      const notRe = /:not\(([^)]+)\)/g;
      const negs = [];
      let base = part.replace(notRe, (_, inner) => { negs.push(inner); return ''; });
      for (const neg of negs) { if (matchesPart(el, neg)) return false; }
      if (base.includes(':checked')) { if (!el.checked) return false; base = base.replace(/:checked/g, ''); }
      const tokens = base.match(/#[\w-]+|\.[\w-]+|\[[^\]]+\]|[a-z][a-z0-9]*/gi) || [];
      if (!tokens.length) return false;
      return tokens.every(tok => {
        if (tok.startsWith('#')) return el.id === tok.slice(1);
        if (tok.startsWith('.')) return el.classList.contains(tok.slice(1));
        if (tok.startsWith('[')) {
          const m = tok.match(/^\[([a-z0-9-]+)(?:="([^"]*)")?\]$/i);
          if (!m) return false;
          const val = m[1] === 'disabled' ? (el.disabled ? '' : null)
            : m[1] === 'type' ? (el.type || el.getAttribute('type'))
            : m[1] === 'href' ? (el.href || el.getAttribute('href'))
            : m[1] === 'tabindex' ? el.getAttribute('tabindex')
            : el.getAttribute(m[1]);
          return m[2] === undefined ? val !== null : val === m[2];
        }
        return el.tagName === tok.toUpperCase();
      });
    };
    const matchesSel = (el, sel) => sel.split(',').some(p => matchesPart(el, p));

    function mkEl(tag = 'div', opts = {}) {
      const attrs = new Map();
      const classes = new Set((opts.classes || []));
      const listeners = new Map();
      const el = {
        tagName: tag.toUpperCase(),
        id: opts.id || '',
        parentNode: null,
        children: [],
        style: {},
        dataset: { ...(opts.dataset || {}) },
        type: opts.type || '',
        value: opts.value ?? '',
        checked: !!opts.checked,
        disabled: !!opts.disabled,
        inert: false,
        open: opts.open ?? false,
        textContent: opts.textContent || '',
        innerHTML: '',
        title: '',
        alt: '',
        src: '',
        href: opts.href || '',
        placeholder: opts.placeholder || '',
        isConnected: true,
        focusCount: 0,
        scrollTo() {},
        scrollIntoView() {},
        select() {},
        get className() { return [...classes].join(' '); },
        set className(v) { classes.clear(); String(v || '').split(/\s+/).filter(Boolean).forEach(c => classes.add(c)); },
        classList: {
          add: (...cs) => cs.forEach(c => classes.add(c)),
          remove: (...cs) => cs.forEach(c => classes.delete(c)),
          replace: (a, b) => { classes.delete(a); classes.add(b); },
          toggle: (c, f) => (f === undefined ? (classes.has(c) ? (classes.delete(c), false) : (classes.add(c), true))
            : (f ? (classes.add(c), true) : (classes.delete(c), false))),
          contains: c => classes.has(c)
        },
        setAttribute(k, v) {
          attrs.set(k, String(v));
          if (k === 'id') el.id = String(v);
          if (k === 'type') el.type = String(v);
          if (k.startsWith('data-')) {
            const dk = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
            el.dataset[dk] = String(v);
          }
        },
        getAttribute(k) {
          if (k === 'id') return el.id || null;
          if (k.startsWith('data-')) {
            const dk = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
            if (el.dataset[dk] !== undefined) return String(el.dataset[dk]);
          }
          return attrs.has(k) ? attrs.get(k) : null;
        },
        hasAttribute(k) { return el.getAttribute(k) !== null; },
        removeAttribute(k) { attrs.delete(k); if (k === 'src') el.src = ''; },
        append(...nodes) {
          for (const n of nodes) {
            if (!n || typeof n !== 'object') continue;
            n.parentNode = el;
            el.children.push(n);
          }
          return el;
        },
        remove() {
          if (!el.parentNode) return;
          el.parentNode.children = el.parentNode.children.filter(c => c !== el);
          el.parentNode = null;
        },
        contains(other) {
          for (let cur = other; cur; cur = cur.parentNode) if (cur === el) return true;
          return false;
        },
        closest(sel) {
          for (let cur = el; cur; cur = cur.parentNode) if (matchesSel(cur, sel)) return cur;
          return null;
        },
        querySelectorAll(sel) {
          const out = [];
          const walk = node => {
            for (const c of node.children) {
              if (matchesSel(c, sel)) out.push(c);
              walk(c);
            }
          };
          walk(el);
          return out;
        },
        querySelector(sel) { return el.querySelectorAll(sel)[0] || null; },
        focus() { activeElement = el; el.focusCount++; },
        addEventListener(type, fn) {
          const list = listeners.get(type) || [];
          list.push(fn);
          listeners.set(type, list);
        },
        removeEventListener(type, fn) {
          const list = listeners.get(type) || [];
          listeners.set(type, list.filter(x => x !== fn));
        }
      };
      for (const [k, v] of Object.entries(opts.attrs || {})) el.setAttribute(k, v);
      return el;
    }

    const body = mkEl('body');
    const doc = {
      body,
      documentElement: mkEl('html', { attrs: { lang: 'zh-TW' } }),
      get activeElement() { return activeElement; },
      set activeElement(v) { activeElement = v; },
      hidden: false,
      title: 'NutriLens AI',
      querySelector: sel => body.querySelector(sel),
      querySelectorAll: sel => body.querySelectorAll(sel),
      getElementById: id => body.querySelector('#' + id),
      createElement: tag => mkEl(tag),
      addEventListener(type, fn) {
        const list = docListeners.get(type) || [];
        list.push(fn);
        docListeners.set(type, list);
      },
      removeEventListener(type, fn) {
        const list = docListeners.get(type) || [];
        docListeners.set(type, list.filter(x => x !== fn));
      },
      dispatch(type, init = {}) {
        let prevented = false;
        const ev = { type, target: body, key: '', shiftKey: false, detail: 1,
          preventDefault() { prevented = true; }, stopPropagation() {}, ...init,
          get defaultPrevented() { return prevented; } };
        for (const fn of [...(docListeners.get(type) || [])]) fn(ev);
        return ev;
      }
    };
    const win = {
      scrollY: 0,
      scrollTo() {},
      addEventListener(type, fn) {
        const list = winListeners.get(type) || [];
        list.push(fn);
        winListeners.set(type, list);
      },
      removeEventListener(type, fn) {
        const list = winListeners.get(type) || [];
        winListeners.set(type, list.filter(x => x !== fn));
      },
      dispatch(type, init = {}) {
        let prevented = false;
        const ev = { type, returnValue: undefined, preventDefault() { prevented = true; }, ...init,
          get defaultPrevented() { return prevented; } };
        for (const fn of [...(winListeners.get(type) || [])]) fn(ev);
        return ev;
      }
    };
    const globals = { document: doc, window: win };
    if (nav) globals.navigator = nav;
    const a = loadApp({ storage, globals });
    return { app: a, doc, win, body, mkEl };
  }

  test('dialogA11y manages background inert (stack-aware, incl. #skipLink), focus-trap Tab/Shift+Tab, initial focus on title, and focus restore', () => {
    const { app: a, doc, body, mkEl } = makeA11yEnv();
    const skipLink = mkEl('a', { id: 'skipLink', href: '#main' });
    const header = mkEl('header');
    const menuBtn = mkEl('button', { id: 'menuBtn', type: 'button', attrs: { 'aria-expanded': 'false' } });
    const appMenuEl = mkEl('div', { id: 'appMenu', classes: ['hidden'], attrs: { role: 'menu' } });
    header.append(menuBtn, appMenuEl);
    const appBanner = mkEl('div', { id: 'appBanner' });
    const main = mkEl('main', { id: 'main' });

    const goalModal = mkEl('div', { id: 'goalModal', classes: ['modal'], attrs: { role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'goalModalTitle' } });
    const goalTitle = mkEl('h3', { id: 'goalModalTitle', attrs: { tabindex: '-1' } });
    const resetBtn = mkEl('button', { type: 'button', dataset: { action: 'calc-reset' } });
    const closeBtn = mkEl('button', { type: 'button', dataset: { action: 'close-modal' } });
    const applyBtn = mkEl('button', { type: 'button', dataset: { action: 'save-goals' } });
    goalModal.append(goalTitle, resetBtn, closeBtn, applyBtn);

    const onboarding = mkEl('div', { id: 'onboarding', classes: ['hidden'], attrs: { role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'obTitle' } });
    const obBack = mkEl('button', { id: 'obBack', type: 'button', classes: ['invisible'] });
    const obDots = mkEl('div', { id: 'obDots' });
    const obBody = mkEl('div', { id: 'obBody' });
    const obTitle = mkEl('h2', { id: 'obTitle', attrs: { tabindex: '-1', 'data-ob-focus': '' } });
    const openGuideBtn = mkEl('button', { id: 'openGuideBtn', type: 'button', dataset: { action: 'open-guide' } });
    obBody.append(obTitle, openGuideBtn);
    onboarding.append(obBack, obDots, obBody);

    const keyGuide = mkEl('div', { id: 'keyGuide', classes: ['hidden'], attrs: { role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'guideTitle' } });
    const guideTitle = mkEl('h3', { id: 'guideTitle', attrs: { tabindex: '-1' } });
    const guideSteps = mkEl('ol', { id: 'guideSteps' });
    const guideClose = mkEl('button', { type: 'button', dataset: { action: 'close-guide' } });
    const guideBack = mkEl('button', { type: 'button', dataset: { action: 'close-guide' } });
    keyGuide.append(guideTitle, guideSteps, guideClose, guideBack);

    body.append(skipLink, header, appBanner, main, goalModal, onboarding, keyGuide);
    a.run('renderAll = () => {}; showOnboardingStep = () => { document.querySelector("#obTitle")?.focus(); };');
    a.get('bindEvents')();

    // 1. Open #goalModal from #menuBtn -> background (incl. #skipLink) inert, focus on #goalModalTitle (not Reset/Close).
    menuBtn.focus();
    a.get('modal').open('goalModal');
    assert.equal(skipLink.inert, true, '#skipLink must be inert while modal is open');
    assert.equal(header.inert, true, '<header> must be inert while modal is open');
    assert.equal(main.inert, true, '<main> must be inert while modal is open');
    assert.equal(appBanner.inert, true, '#appBanner must be inert while modal is open');
    assert.equal(doc.activeElement, goalTitle, 'initial focus must land on dialog title, not Reset/Close');

    // 2. Focus-trap: Tab from last wraps to first; Shift+Tab from first wraps to last.
    applyBtn.focus();
    const tabFwd = doc.dispatch('keydown', { key: 'Tab', shiftKey: false, target: applyBtn });
    assert.equal(tabFwd.defaultPrevented, true);
    assert.equal(doc.activeElement, resetBtn, 'Tab from last focusable must wrap to first');

    resetBtn.focus();
    const tabBack = doc.dispatch('keydown', { key: 'Tab', shiftKey: true, target: resetBtn });
    assert.equal(tabBack.defaultPrevented, true);
    assert.equal(doc.activeElement, applyBtn, 'Shift+Tab from first focusable must wrap to last');

    // 3. Closing #goalModal clears inert (incl. #skipLink) and restores focus to #menuBtn.
    a.get('modal').close();
    assert.equal(skipLink.inert, false, '#skipLink must unlock inert when modal closes');
    assert.equal(header.inert, false);
    assert.equal(main.inert, false);
    assert.equal(doc.activeElement, menuBtn, 'closing modal must restore focus to trigger');

    // 4. Stacked #onboarding + #keyGuide: closing #keyGuide keeps background inert until #onboarding also closes.
    a.get('openOnboarding')('welcome');
    assert.equal(skipLink.inert, true);
    assert.equal(header.inert, true);
    assert.equal(main.inert, true);
    assert.equal(onboarding.inert, false);

    openGuideBtn.focus();
    a.get('openKeyGuide')();
    assert.equal(onboarding.inert, true, 'underlying #onboarding must be inert while #keyGuide is stacked above it');
    assert.equal(keyGuide.inert, false);
    assert.equal(doc.activeElement, guideTitle);

    a.get('closeKeyGuide')();
    assert.equal(onboarding.inert, false, 'underlying #onboarding must become active again after #keyGuide closes');
    assert.equal(skipLink.inert, true, '#skipLink must stay inert while #onboarding is still open');
    assert.equal(header.inert, true, '<header> must stay inert while #onboarding is still open');
    assert.equal(main.inert, true, '<main> must stay inert while #onboarding is still open');
    assert.equal(doc.activeElement, openGuideBtn, 'closing #keyGuide must restore focus to trigger');

    a.get('closeOnboarding')();
    assert.equal(skipLink.inert, false, '#skipLink must unlock inert when all dialogs close');
    assert.equal(header.inert, false, '<header> must unlock inert when all dialogs close');
    assert.equal(main.inert, false, '<main> must unlock inert when all dialogs close');
    assert.equal(doc.activeElement, menuBtn);
  });

  test('#appMenu arrow/Home/End/Escape, mouse-open ArrowUp, menu-to-action/modal focus restore, and role="tablist" roving tabindex', () => {
    const { app: a, doc, body, mkEl } = makeA11yEnv();
    const menuBtn = mkEl('button', { id: 'menuBtn', type: 'button', attrs: { 'aria-expanded': 'false' } });
    const appMenuEl = mkEl('div', { id: 'appMenu', classes: ['hidden'], attrs: { role: 'menu' } });
    const m1 = mkEl('button', { type: 'button', dataset: { action: 'toggle-theme' }, attrs: { role: 'menuitem' } });
    const m2 = mkEl('button', { type: 'button', dataset: { action: 'open-modal', modal: 'goalModal' }, attrs: { role: 'menuitem' } });
    const m3 = mkEl('button', { type: 'button', attrs: { role: 'menuitem' } });
    appMenuEl.append(m1, m2, m3);
    const goalModal = mkEl('div', { id: 'goalModal', classes: ['modal'], attrs: { role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'goalModalTitle' } });
    const goalTitle = mkEl('h3', { id: 'goalModalTitle', attrs: { tabindex: '-1' } });
    goalModal.append(goalTitle);

    const tablist = mkEl('div', { attrs: { role: 'tablist' } });
    const tabToday = mkEl('button', { id: 'tab-today', type: 'button', dataset: { action: 'switch-tab', tab: 'today' },
      attrs: { role: 'tab', 'aria-selected': 'true', tabindex: '0' } });
    const tabHistory = mkEl('button', { id: 'tab-history', type: 'button', dataset: { action: 'switch-tab', tab: 'history' },
      attrs: { role: 'tab', 'aria-selected': 'false', tabindex: '-1' } });
    tablist.append(tabToday, tabHistory);
    const timeline = mkEl('div', { id: 'timeline' });
    const historyWrap = mkEl('div', { id: 'historyWrap', classes: ['hidden'] });
    const keyGuide = mkEl('div', { id: 'keyGuide', classes: ['hidden'] });
    body.append(menuBtn, appMenuEl, goalModal, tablist, timeline, historyWrap, keyGuide);

    // Simulate real browser behavior: hiding an element drops focus inside it to document.body on layout recalc.
    const origToggle = appMenuEl.classList.toggle;
    appMenuEl.classList.toggle = (cls, force) => {
      const res = origToggle(cls, force);
      if (cls === 'hidden' && res && appMenuEl.contains(doc.activeElement)) doc.activeElement = body;
      return res;
    };
    a.run('applyTheme = () => {}; openGoalModal = () => modal.open("goalModal"); MODAL_OPENERS.goalModal = openGoalModal;');
    a.get('bindEvents')();

    // Mouse-open (focus: null, activeElement not inside menu) + ArrowUp must focus the LAST item (m3), not m2.
    menuBtn.focus();
    a.get('appMenu').set(true);
    doc.dispatch('keydown', { key: 'ArrowUp', target: menuBtn });
    assert.equal(doc.activeElement, m3, 'ArrowUp after mouse-open must focus last menuitem');
    a.get('appMenu').set(false);

    // Keyboard menu navigation
    a.get('appMenu').set(true, { focus: 'first' });
    assert.equal(doc.activeElement, m1);
    doc.dispatch('keydown', { key: 'ArrowDown', target: m1 });
    assert.equal(doc.activeElement, m2);
    doc.dispatch('keydown', { key: 'End', target: m2 });
    assert.equal(doc.activeElement, m3);
    doc.dispatch('keydown', { key: 'ArrowDown', target: m3 });
    assert.equal(doc.activeElement, m1, 'ArrowDown wraps from last menuitem to first');
    doc.dispatch('keydown', { key: 'ArrowUp', target: m1 });
    assert.equal(doc.activeElement, m3, 'ArrowUp wraps from first menuitem to last');
    doc.dispatch('keydown', { key: 'Home', target: m3 });
    assert.equal(doc.activeElement, m1);
    doc.dispatch('keydown', { key: 'Escape', target: m1 });
    assert.equal(a.get('appMenu').isOpen(), false);
    assert.equal(doc.activeElement, menuBtn, 'Escape must return focus to #menuBtn');

    // Non-modal menu item activation (toggle-theme) restores focus to #menuBtn instead of dropping to body.
    a.get('appMenu').set(true, { focus: 'first' });
    assert.equal(doc.activeElement, m1);
    doc.dispatch('click', { target: m1 });
    assert.equal(a.get('appMenu').isOpen(), false);
    assert.equal(doc.activeElement, menuBtn, 'activating non-modal menu item must restore focus to #menuBtn');

    // Modal-opening menu item captures #menuBtn as trigger (not body after menu hides) and restores focus on close.
    a.get('appMenu').set(true, { focus: 'first' });
    m2.focus();
    doc.dispatch('click', { target: m2 });
    assert.equal(goalModal.classList.contains('open'), true);
    assert.equal(doc.activeElement, goalTitle);
    a.get('modal').close();
    assert.equal(doc.activeElement, menuBtn, 'closing modal opened from #appMenu must restore focus to #menuBtn');

    // Tablist ArrowRight / ArrowLeft + roving tabindex
    tabToday.focus();
    doc.dispatch('keydown', { key: 'ArrowRight', target: tabToday });
    assert.equal(a.get('state').tab, 'history');
    assert.equal(tabHistory.getAttribute('aria-selected'), 'true');
    assert.equal(tabHistory.getAttribute('tabindex'), '0');
    assert.equal(tabToday.getAttribute('aria-selected'), 'false');
    assert.equal(tabToday.getAttribute('tabindex'), '-1');
    assert.equal(doc.activeElement, tabHistory);

    doc.dispatch('keydown', { key: 'ArrowLeft', target: tabHistory });
    assert.equal(a.get('state').tab, 'today');
    assert.equal(tabToday.getAttribute('tabindex'), '0');
    assert.equal(tabHistory.getAttribute('tabindex'), '-1');
    assert.equal(doc.activeElement, tabToday);
  });

  test('dirtyGuard blocks accidental Escape/backdrop close on dirty #mealModal and #goalModal, and allows second press', () => {
    const { app: a, doc, body, mkEl } = makeA11yEnv();
    const appMenuEl = mkEl('div', { id: 'appMenu', classes: ['hidden'] });
    const keyGuide = mkEl('div', { id: 'keyGuide', classes: ['hidden'] });
    const mealModal = mkEl('div', { id: 'mealModal', classes: ['modal'], attrs: { role: 'dialog', 'aria-labelledby': 'mealModalTitle' } });
    const mealTitle = mkEl('h3', { id: 'mealModalTitle', attrs: { tabindex: '-1' } });
    const editName = mkEl('input', { id: 'editMealName', value: '雞胸便當' });
    mealModal.append(mealTitle, editName);
    const goalModal = mkEl('div', { id: 'goalModal', classes: ['modal'], attrs: { role: 'dialog', 'aria-labelledby': 'goalModalTitle' } });
    const goalTitle = mkEl('h3', { id: 'goalModalTitle', attrs: { tabindex: '-1' } });
    goalModal.append(goalTitle);
    body.append(appMenuEl, keyGuide, mealModal, goalModal);

    a.run('globalThis.__toasts = []; toast = (msg, type = "success", action = null) => { globalThis.__toasts.push({ msg, type, hasAction: !!action }); };');
    a.get('bindEvents')();

    // 1. Clean #mealModal closes on first Escape.
    a.run('state.editing = { mealId: "m1", items: [] };');
    a.get('modal').open('mealModal');
    doc.dispatch('keydown', { key: 'Escape' });
    assert.equal(mealModal.classList.contains('open'), false, 'clean #mealModal must close on first Escape');

    // 2. Dirty #mealModal blocks first Escape with warning toast, closes on second Escape.
    a.run('state.editing = { mealId: "m1", items: [] };');
    a.get('modal').open('mealModal');
    a.get('dirtyGuard').mark('mealModal');
    doc.dispatch('keydown', { key: 'Escape' });
    assert.equal(mealModal.classList.contains('open'), true, 'dirty #mealModal must block first Escape');
    assert.ok(plain(a.get('globalThis.__toasts')).length >= 1, 'blocked Escape must prompt user');

    doc.dispatch('keydown', { key: 'Escape' });
    assert.equal(mealModal.classList.contains('open'), false, 'second Escape must confirm discard and close #mealModal');

    // 3. Dirty #goalModal blocks first backdrop click, closes on second backdrop click.
    a.get('modal').open('goalModal');
    a.get('dirtyGuard').mark('goalModal');
    doc.dispatch('click', { target: goalModal });
    assert.equal(goalModal.classList.contains('open'), true, 'dirty #goalModal must block first backdrop click');
    doc.dispatch('click', { target: goalModal });
    assert.equal(goalModal.classList.contains('open'), false, 'second backdrop click must confirm discard and close #goalModal');
  });

  test('beforeunload calls preventDefault when liveJobs.size > 0, analysis is dirty, or a modal is dirty', () => {
    const { app: a, win, body, mkEl } = makeA11yEnv();
    const mealModal = mkEl('div', { id: 'mealModal', classes: ['modal'] });
    body.append(mealModal);
    a.get('bindEvents')();

    // Clean -> not prevented
    assert.equal(win.dispatch('beforeunload').defaultPrevented, false);

    // liveJobs active -> prevented
    a.run('liveJobs.set("j1", new AbortController());');
    assert.equal(win.dispatch('beforeunload').defaultPrevented, true, 'active liveJobs must guard beforeunload');
    a.run('liveJobs.clear();');
    assert.equal(win.dispatch('beforeunload').defaultPrevented, false);

    // state.analysis.dirty -> prevented
    a.run('state.analysis = { dirty: true };');
    assert.equal(win.dispatch('beforeunload').defaultPrevented, true, 'dirty analysis must guard beforeunload');
    a.run('state.analysis = null;');
    assert.equal(win.dispatch('beforeunload').defaultPrevented, false);

    // Dirty open modal -> prevented; closing modal clears guard
    a.get('modal').open('mealModal');
    a.get('dirtyGuard').mark('mealModal');
    assert.equal(win.dispatch('beforeunload').defaultPrevented, true, 'dirty modal must guard beforeunload');
    a.get('modal').close();
    assert.equal(win.dispatch('beforeunload').defaultPrevented, false, 'closing modal must clear beforeunload guard');
  });

  test('detectInitialLang chooses zh/en from navigator.languages and respects saved preference', () => {
    assert.equal(makeA11yEnv({ navigator: { languages: ['en-US', 'zh-TW'] } }).app.get('lang'), 'en');
    assert.equal(makeA11yEnv({ navigator: { languages: ['zh-TW', 'en-US'] } }).app.get('lang'), 'zh');
    assert.equal(makeA11yEnv({ navigator: { languages: ['zh-Hans'] } }).app.get('lang'), 'zh');
    assert.equal(makeA11yEnv({ navigator: { languages: ['ja-JP'] } }).app.get('lang'), 'en');
    assert.equal(makeA11yEnv({ storage: { nutrilens_lang_v1: 'zh' }, navigator: { languages: ['en-US'] } }).app.get('lang'), 'zh');
    assert.equal(makeA11yEnv({ storage: { nutrilens_lang_v1: 'en' }, navigator: { languages: ['zh-TW'] } }).app.get('lang'), 'en');
  });

  test('#photoModal zoom button, +/- keyboard toggle, and dynamic img.alt with meal name + angle', async () => {
    const { app: a, doc, body, mkEl } = makeA11yEnv({ storage: { nutrilens_lang_v1: 'zh' } });
    const photoModal = mkEl('div', { id: 'photoModal', classes: ['modal'], attrs: { role: 'dialog', 'aria-labelledby': 'photoTitle' } });
    const photoTitle = mkEl('h3', { id: 'photoTitle', attrs: { tabindex: '-1' } });
    const photoCounter = mkEl('p', { id: 'photoCounter' });
    const photoZoomBtn = mkEl('button', { id: 'photoZoomBtn', type: 'button', dataset: { action: 'photo-zoom' }, attrs: { 'aria-pressed': 'false' } });
    const zoomUse = mkEl('use');
    photoZoomBtn.append(zoomUse);
    const photoScroller = mkEl('div', { id: 'photoScroller' });
    const photoImg = mkEl('img', { id: 'photoImg', dataset: { action: 'photo-zoom' } });
    photoScroller.append(photoImg);
    photoModal.append(photoTitle, photoCounter, photoZoomBtn, photoScroller);
    body.append(photoModal);

    const today = a.get('todayStr')();
    a.get('db').saveMeals([{ id: 'm1', date: today, time: '12:00', name: '鮭魚便當', cal: 600, p: 40, c: 60, f: 20, items: [], photoId: 'p1' }]);
    a.run('loadPhotos = async () => ["data:image/jpeg;base64,AAA", "data:image/jpeg;base64,BBB"];');
    a.get('bindEvents')();

    await a.get('openPhotoViewer')('m1');
    assert.ok(photoImg.alt.includes('鮭魚便當'), `img.alt must include meal name, got: ${photoImg.alt}`);
    assert.ok(photoImg.alt.includes('正上方'), `img.alt must include angle, got: ${photoImg.alt}`);
    assert.equal(photoZoomBtn.getAttribute('aria-pressed'), 'false');

    // Toggle zoom via action button
    a.get('ACTIONS')['photo-zoom']();
    assert.equal(photoImg.classList.contains('zoomed'), true);
    assert.equal(photoZoomBtn.getAttribute('aria-pressed'), 'true');

    // Keyboard '-' zooms out, '+' zooms in
    doc.dispatch('keydown', { key: '-' });
    assert.equal(photoImg.classList.contains('zoomed'), false);
    assert.equal(photoZoomBtn.getAttribute('aria-pressed'), 'false');
    doc.dispatch('keydown', { key: '+' });
    assert.equal(photoImg.classList.contains('zoomed'), true);
    assert.equal(photoZoomBtn.getAttribute('aria-pressed'), 'true');

    // Stepping to angle 2 resets zoom and updates alt text
    a.get('stepPhoto')(1);
    assert.equal(photoImg.classList.contains('zoomed'), false);
    assert.equal(photoZoomBtn.getAttribute('aria-pressed'), 'false');
    assert.ok(photoImg.alt.includes('鮭魚便當') && photoImg.alt.includes('側面'), `angle 2 alt: ${photoImg.alt}`);
  });

  test('form UX a11y: password visibility toggle and validation aria-invalid + aria-describedby + focus first invalid field', () => {
    const { app: a, doc, body, mkEl } = makeA11yEnv({ storage: { nutrilens_lang_v1: 'zh' } });
    // Password toggle
    const apiKeyInput = mkEl('input', { id: 'apiKeyInput', type: 'password', value: 'AIzaTest' });
    const eyeBtn = mkEl('button', { type: 'button', dataset: { action: 'toggle-password', target: 'apiKeyInput' }, attrs: { 'aria-pressed': 'false' } });
    eyeBtn.append(mkEl('use'));
    // Weight form
    const selectedDate = mkEl('input', { id: 'selectedDate', value: a.get('todayStr')() });
    const weightInput = mkEl('input', { id: 'dailyWeightInput', value: '999' });
    const weightError = mkEl('p', { id: 'weightError', classes: ['hidden'] });
    // Ref form
    const refName = mkEl('input', { id: 'newRefName', value: '' });
    const refSize = mkEl('input', { id: 'newRefSize', value: 'no-digits' });
    const refError = mkEl('p', { id: 'refError', classes: ['hidden'] });
    // Onboarding step 2
    const obGender = mkEl('input', { type: 'radio', attrs: { name: 'obGender' }, value: 'male' });
    const obAge = mkEl('input', { id: 'obAge', value: '10' });
    const obHeight = mkEl('input', { id: 'obHeight', value: '170' });
    const obWeight = mkEl('input', { id: 'obWeight', value: '70' });
    const obGoalError = mkEl('p', { id: 'obGoalError', classes: ['hidden'] });
    body.append(apiKeyInput, eyeBtn, selectedDate, weightInput, weightError, refName, refSize, refError, obGender, obAge, obHeight, obWeight, obGoalError);

    a.run('renderAll = () => {}; toast = () => {};');

    // 1. Password eye toggle
    a.get('ACTIONS')['toggle-password'](eyeBtn);
    assert.equal(apiKeyInput.type, 'text');
    assert.equal(eyeBtn.getAttribute('aria-pressed'), 'true');
    a.get('ACTIONS')['toggle-password'](eyeBtn);
    assert.equal(apiKeyInput.type, 'password');
    assert.equal(eyeBtn.getAttribute('aria-pressed'), 'false');

    // 2. Weight validation
    a.get('logWeightFromForm')();
    assert.equal(weightInput.getAttribute('aria-invalid'), 'true');
    assert.ok((weightInput.getAttribute('aria-describedby') || '').includes('weightError'));
    assert.equal(weightError.classList.contains('hidden'), false);
    assert.ok(weightError.textContent.length > 0);
    assert.equal(doc.activeElement, weightInput);

    weightInput.value = '68.5';
    a.get('logWeightFromForm')();
    assert.equal(weightInput.getAttribute('aria-invalid'), null);
    assert.equal(weightError.classList.contains('hidden'), true);

    // 3. Scale ref validation focuses first invalid field (#newRefName)
    a.get('addRefFromForm')();
    assert.equal(refName.getAttribute('aria-invalid'), 'true');
    assert.equal(refSize.getAttribute('aria-invalid'), 'true');
    assert.equal(refError.classList.contains('hidden'), false);
    assert.equal(doc.activeElement, refName);

    // 4. Onboarding step 2 validation focuses first invalid field (gender or obAge)
    obGender.checked = true;
    a.get('onboardingSaveGoals')();
    assert.equal(obAge.getAttribute('aria-invalid'), 'true');
    assert.equal(obGoalError.classList.contains('hidden'), false);
    assert.equal(doc.activeElement, obAge);
  });
});

describe('theme, WCAG contrast & PWA meta', () => {
  test('applyTheme updates <meta name="theme-color">, <meta name="color-scheme">, and documentElement.style.colorScheme', () => {
    const mkMeta = initial => {
      const attrs = new Map(initial);
      return {
        getAttribute: k => (attrs.has(k) ? attrs.get(k) : null),
        setAttribute: (k, v) => attrs.set(k, String(v)),
        removeAttribute: k => attrs.delete(k)
      };
    };
    const themeMeta = mkMeta([['name', 'theme-color'], ['content', '#EDF1EE'], ['media', '(prefers-color-scheme: light)']]);
    const schemeMeta = mkMeta([['name', 'color-scheme'], ['content', 'light dark']]);
    const useAttrs = new Map();
    const useEl = { setAttribute: (k, v) => useAttrs.set(k, String(v)) };
    const iconAttrs = new Map();
    const themeIcon = {
      querySelector: sel => (sel === 'use' ? useEl : null),
      setAttribute: (k, v) => iconAttrs.set(k, String(v))
    };
    const darkClasses = new Set();
    const docStyle = {};
    const doc = {
      addEventListener() {}, removeEventListener() {},
      documentElement: {
        lang: 'zh-TW',
        style: docStyle,
        classList: {
          toggle: (c, f) => (f === undefined ? (darkClasses.has(c) ? (darkClasses.delete(c), false) : (darkClasses.add(c), true))
            : (f ? darkClasses.add(c) : darkClasses.delete(c), f)),
          contains: c => darkClasses.has(c)
        }
      },
      querySelector: sel => (sel === '#themeIcon' ? themeIcon
        : sel === 'meta[name="theme-color"]' ? themeMeta
          : sel === 'meta[name="color-scheme"]' ? schemeMeta : null),
      querySelectorAll: sel => (sel === 'meta[name="theme-color"]' ? [themeMeta]
        : sel === 'meta[name="color-scheme"]' ? [schemeMeta] : []),
      getElementById: () => null, createElement: () => ({}), hidden: false, title: ''
    };
    const a = loadApp({ globals: { document: doc } });

    a.get('applyTheme')('dark');
    assert.equal(darkClasses.has('dark'), true);
    assert.equal(themeMeta.getAttribute('content'), '#121A17');
    assert.equal(themeMeta.getAttribute('media'), null);
    assert.equal(schemeMeta.getAttribute('content'), 'dark');
    assert.equal(docStyle.colorScheme, 'dark');

    a.get('applyTheme')('light');
    assert.equal(darkClasses.has('dark'), false);
    assert.equal(themeMeta.getAttribute('content'), '#EDF1EE');
    assert.equal(schemeMeta.getAttribute('content'), 'light dark');
    assert.equal(docStyle.colorScheme, 'light dark');
  });

  test('updateApiDot applies WCAG AA light and dark classes on #apiStatusText', () => {
    const dot = { className: '' }, text = { textContent: '', className: '' };
    const doc = {
      addEventListener() {}, removeEventListener() {},
      documentElement: { lang: 'zh-TW', classList: { contains: () => false, toggle() {} } },
      querySelector: sel => (sel === '#apiStatusDot' ? dot : sel === '#apiStatusText' ? text : null),
      querySelectorAll: () => [], getElementById: () => null, createElement: () => ({}), hidden: false, title: ''
    };
    const a = loadApp({ globals: { document: doc } });

    a.get('updateApiDot')();
    assert.match(text.className, /\btext-amber-700\b/);
    assert.match(text.className, /\bdark:text-amber-400\b/);

    a.localStorage.setItem('nutrilens_apikey_v1', 'AIzaSyTestKey123');
    a.get('updateApiDot')();
    assert.match(text.className, /\btext-emerald-600\b/);
    assert.match(text.className, /\bdark:text-emerald-400\b/);
  });
});

describe('Task 10: daily UX flow, dataModal tabs, URL sync, and performance', () => {
  function makeDomEnv({ storage = {}, location = null, history = null } = {}) {
    const docListeners = new Map();
    let activeElement = null;

    const matchesPart = (el, part) => {
      part = part.trim();
      if (!part) return false;
      const tokens = part.match(/#[\w-]+|\.[\w-]+|\[[^\]]+\]|[a-z][a-z0-9]*/gi) || [];
      if (!tokens.length) return false;
      return tokens.every(tok => {
        if (tok.startsWith('#')) return el.id === tok.slice(1);
        if (tok.startsWith('.')) return el.classList.contains(tok.slice(1));
        if (tok.startsWith('[')) {
          const m = tok.match(/^\[([a-z0-9-]+)(?:="([^"]*)")?\]$/i);
          if (!m) return false;
          const val = el.getAttribute(m[1]);
          return m[2] === undefined ? val !== null : val === m[2];
        }
        return el.tagName === tok.toUpperCase();
      });
    };
    const matchesSel = (el, sel) => sel.split(',').some(p => matchesPart(el, p));

    function mkEl(tag = 'div', opts = {}) {
      const attrs = new Map();
      const classes = new Set(opts.classes || []);
      const el = {
        tagName: tag.toUpperCase(),
        id: opts.id || '',
        parentNode: null,
        children: [],
        style: {},
        dataset: { ...(opts.dataset || {}) },
        type: opts.type || '',
        value: opts.value ?? '',
        checked: !!opts.checked,
        disabled: !!opts.disabled,
        textContent: opts.textContent || '',
        innerHTML: '',
        placeholder: '',
        isConnected: true,
        scrollIntoView() {},
        select() {},
        get className() { return [...classes].join(' '); },
        set className(v) { classes.clear(); String(v || '').split(/\s+/).filter(Boolean).forEach(c => classes.add(c)); },
        classList: {
          add: (...cs) => cs.forEach(c => classes.add(c)),
          remove: (...cs) => cs.forEach(c => classes.delete(c)),
          toggle: (c, f) => (f === undefined ? (classes.has(c) ? (classes.delete(c), false) : (classes.add(c), true))
            : (f ? (classes.add(c), true) : (classes.delete(c), false))),
          contains: c => classes.has(c)
        },
        setAttribute(k, v) {
          attrs.set(k, String(v));
          if (k === 'id') el.id = String(v);
          if (k.startsWith('data-')) {
            const dk = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
            el.dataset[dk] = String(v);
          }
        },
        getAttribute(k) {
          if (k === 'id') return el.id || null;
          if (k.startsWith('data-')) {
            const dk = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
            if (el.dataset[dk] !== undefined) return String(el.dataset[dk]);
          }
          return attrs.has(k) ? attrs.get(k) : null;
        },
        hasAttribute(k) { return el.getAttribute(k) !== null; },
        removeAttribute(k) { attrs.delete(k); },
        append(...nodes) {
          for (const n of nodes) {
            if (!n || typeof n !== 'object') continue;
            n.parentNode = el;
            el.children.push(n);
          }
          return el;
        },
        contains(other) {
          for (let cur = other; cur; cur = cur.parentNode) if (cur === el) return true;
          return false;
        },
        closest(sel) {
          for (let cur = el; cur; cur = cur.parentNode) if (matchesSel(cur, sel)) return cur;
          return null;
        },
        querySelectorAll(sel) {
          // Support simple direct-child / descendant selectors like "#resTableBody > [data-idx="0"]"
          const parts = sel.split(/\s*>\s*|\s+/).filter(Boolean);
          const findAll = (root, token) => {
            const out = [];
            const walk = node => {
              for (const c of node.children) {
                if (matchesSel(c, token)) out.push(c);
                walk(c);
              }
            };
            walk(root);
            return out;
          };
          let cur = [el];
          for (const part of parts) {
            const next = [];
            for (const node of cur) next.push(...findAll(node, part));
            cur = next;
          }
          return cur;
        },
        querySelector(sel) { return el.querySelectorAll(sel)[0] || null; },
        focus() { activeElement = el; },
        addEventListener() {}, removeEventListener() {}
      };
      for (const [k, v] of Object.entries(opts.attrs || {})) el.setAttribute(k, v);
      return el;
    }

    const body = mkEl('body');
    const doc = {
      body,
      documentElement: mkEl('html', { attrs: { lang: 'zh-TW' } }),
      get activeElement() { return activeElement; },
      set activeElement(v) { activeElement = v; },
      hidden: false,
      title: 'NutriLens AI',
      querySelector: sel => body.querySelector(sel),
      querySelectorAll: sel => body.querySelectorAll(sel),
      getElementById: id => body.querySelector('#' + id),
      createElement: tag => mkEl(tag),
      addEventListener(type, fn) {
        const list = docListeners.get(type) || [];
        list.push(fn);
        docListeners.set(type, list);
      },
      removeEventListener() {},
      dispatch(type, init = {}) {
        let prevented = false;
        const ev = { type, target: body, key: '', shiftKey: false, preventDefault() { prevented = true; }, ...init,
          get defaultPrevented() { return prevented; } };
        for (const fn of [...(docListeners.get(type) || [])]) fn(ev);
        return ev;
      }
    };
    const globals = { document: doc, window: { addEventListener() {}, removeEventListener() {}, scrollY: 0, scrollTo() {} },
      requestAnimationFrame: cb => cb() };
    if (location) globals.location = location;
    if (history) globals.history = history;
    const a = loadApp({ storage, globals });
    return { app: a, doc, body, mkEl };
  }

  test('onItemInput accepts 0 g (zeroes weight & macros) and preserves density d so changing back to 100 g restores macros', () => {
    const { app: a, body, mkEl } = makeDomEnv();
    const resTableBody = mkEl('div', { id: 'resTableBody' });
    const row = mkEl('div', { dataset: { idx: '0' } });
    const weightIn = mkEl('input', { dataset: { item: 'weight' }, value: '200' });
    const calIn = mkEl('input', { dataset: { item: 'cal' }, value: '360' });
    const pIn = mkEl('input', { dataset: { item: 'p' }, value: '6' });
    const cIn = mkEl('input', { dataset: { item: 'c' }, value: '80' });
    const fIn = mkEl('input', { dataset: { item: 'f' }, value: '0.6' });
    row.append(weightIn, calIn, pIn, cIn, fIn);
    resTableBody.append(row);
    const resRange = mkEl('div', { id: 'resRange' });
    const resFatLedger = mkEl('div', { id: 'resFatLedger' });
    const resTotalCal = mkEl('span', { id: 'resTotalCal' });
    const resTotalP = mkEl('b', { id: 'resTotalP' });
    const resTotalC = mkEl('b', { id: 'resTotalC' });
    const resTotalF = mkEl('b', { id: 'resTotalF' });
    body.append(resTableBody, resRange, resFatLedger, resTotalCal, resTotalP, resTotalC, resTotalF);

    a.run(`state.portion = 1;
      state.analysis = { name: '白飯餐', dirty: false, items: [{ name: '白飯', weight: 200,
        d: { cal: 1.8, p: 0.03, c: 0.4, f: 0.003 } }] };`);

    // 1. Edit weight to 0 g -> weight & displayed macros zero out, density d preserved.
    weightIn.value = '0';
    a.get('onItemInput')(weightIn);
    const it0 = plain(a.get('state').analysis.items[0]);
    assert.equal(it0.weight, 0, 'weight must become 0 when user types 0 g');
    assert.deepEqual(it0.d, { cal: 1.8, p: 0.03, c: 0.4, f: 0.003 }, 'density d must be preserved at 0 g');
    assert.equal(calIn.value, 0);
    assert.equal(pIn.value, 0);
    assert.equal(cIn.value, 0);
    assert.equal(fIn.value, 0);
    assert.equal(resTotalCal.textContent, '0');

    // 2. Change back to 100 g -> macros restored accurately from preserved density d.
    weightIn.value = '100';
    a.get('onItemInput')(weightIn);
    const it100 = plain(a.get('state').analysis.items[0]);
    assert.equal(it100.weight, 100);
    assert.equal(calIn.value, 180);
    assert.equal(pIn.value, 3);
    assert.equal(cIn.value, 40);
    assert.equal(fIn.value, 0.3);
    assert.equal(resTotalCal.textContent, '180');
    assert.equal(resTotalC.textContent, 40);
  });

  test('saveAnalysisAsMeal shows mealNeedItem error toast when items are empty or unnamed', () => {
    const { app: a, body, mkEl } = makeDomEnv();
    body.append(mkEl('input', { id: 'resMealName', value: '空餐' }));
    a.run('globalThis.__toasts = []; toast = (msg, type = "success") => { globalThis.__toasts.push({ msg, type }); };');

    // 0 items
    a.run('state.analysis = { name: "空餐", reasoning: "", angleCount: 1, items: [] }; state.portion = 1;');
    a.get('saveAnalysisAsMeal')();
    let toasts = plain(a.get('globalThis.__toasts'));
    assert.equal(toasts.length, 1, 'saving with 0 items must show a toast instead of silently returning');
    assert.equal(toasts[0].type, 'error');
    assert.equal(toasts[0].msg, a.get('t')('mealNeedItem'));
    assert.equal(a.get('db').meals().length, 0);
    assert.ok(a.get('state').analysis, 'state.analysis must remain open when save is rejected');

    // Unnamed item only
    a.run('state.analysis = { name: "空餐", reasoning: "", angleCount: 1, items: [{ name: "   ", weight: 100, d: { cal: 1, p: 0, c: 0, f: 0 } }] };');
    a.get('saveAnalysisAsMeal')();
    toasts = plain(a.get('globalThis.__toasts'));
    assert.equal(toasts.length, 2);
    assert.equal(toasts[1].type, 'error');
    assert.equal(toasts[1].msg, a.get('t')('mealNeedItem'));
  });

  test('#analysisResultBox supports add-analysis-item, discard-analysis (confirmTwice when dirty), and runJob auto-opens when editor is empty', async () => {
    const { app: a, body, mkEl } = makeDomEnv();
    const resBox = mkEl('div', { id: 'analysisResultBox', classes: ['hidden'] });
    const resMealName = mkEl('input', { id: 'resMealName' });
    const resBadge = mkEl('span', { id: 'resBadge' });
    const resReasoning = mkEl('p', { id: 'resReasoning' });
    const resMeta = mkEl('p', { id: 'resMeta' });
    const resTableBody = mkEl('div', { id: 'resTableBody' });
    const firstResultHint = mkEl('div', { id: 'firstResultHint' });
    const resRange = mkEl('div', { id: 'resRange' });
    const resFatLedger = mkEl('div', { id: 'resFatLedger' });
    const resTotalCal = mkEl('span', { id: 'resTotalCal' });
    const resTotalP = mkEl('b', { id: 'resTotalP' });
    const resTotalC = mkEl('b', { id: 'resTotalC' });
    const resTotalF = mkEl('b', { id: 'resTotalF' });
    const portionSlider = mkEl('input', { id: 'portionSlider', value: '100' });
    const portionPctText = mkEl('strong', { id: 'portionPctText' });
    const jobsPanel = mkEl('div', { id: 'jobsPanel' });
    const discardBtn = mkEl('button', { type: 'button', dataset: { action: 'discard-analysis' } });
    const discardSpan = mkEl('span', { dataset: { i18n: 'btnDiscardResult' }, textContent: '捨棄結果' });
    discardBtn.append(discardSpan);
    resBox.append(resMealName, resBadge, resReasoning, resMeta, resTableBody, firstResultHint, resRange, resFatLedger,
      resTotalCal, resTotalP, resTotalC, resTotalF, portionSlider, portionPctText, discardBtn);
    body.append(resBox, jobsPanel);

    a.run(`globalThis.__toasts = []; toast = (msg, type = 'success') => { globalThis.__toasts.push({ msg, type }); };
      analyzeJob = async () => ({ name: '烤鮭魚餐盒', reasoning: 'ok', modelUsed: 'demo', isDemo: true,
        items: [{ name: '鮭魚', weight: 120, cal: 240, p: 24, c: 0, f: 16 }] });`);

    // 1. runJob auto-opens result when state.analysis is null.
    const j1 = { id: 'j-auto-1', date: '2026-10-01', time: '12:00', note: '', images: [], imageInfo: [], lang: 'zh', status: 'running' };
    a.run(`state.jobs = [${JSON.stringify(j1)}]; state.analysis = null;`);
    await a.get('runJob')(a.get('state').jobs[0]);
    assert.ok(a.get('state').analysis, 'runJob must auto-open result when editor is empty');
    assert.equal(a.get('state').analysis.jobId, 'j-auto-1');
    assert.equal(resBox.classList.contains('hidden'), false);

    // 2. Second runJob finishing while editor is already open must NOT overwrite current analysis.
    const j2 = { id: 'j-auto-2', date: '2026-10-01', time: '18:00', note: '', images: [], imageInfo: [], lang: 'zh', status: 'running' };
    a.run(`state.jobs.push(${JSON.stringify(j2)});`);
    await a.get('runJob')(a.get('state').jobs[1]);
    assert.equal(a.get('state').analysis.jobId, 'j-auto-1', 'runJob must not overwrite an already-open analysis');

    // 3. add-analysis-item appends an editable item and marks analysis dirty.
    assert.equal(typeof a.get('ACTIONS')['add-analysis-item'], 'function', 'add-analysis-item action must exist');
    a.get('ACTIONS')['add-analysis-item']();
    assert.equal(a.get('state').analysis.items.length, 2);
    assert.equal(a.get('state').analysis.dirty, true);

    // 4. discard-analysis requires confirmTwice when dirty.
    assert.equal(typeof a.get('ACTIONS')['discard-analysis'], 'function', 'discard-analysis action must exist');
    a.get('ACTIONS')['discard-analysis'](discardBtn);
    assert.ok(a.get('state').analysis, 'first click on dirty discard-analysis must arm confirmTwice');
    assert.equal(discardSpan.textContent, a.get('t')('discardEdits'));
    a.get('ACTIONS')['discard-analysis'](discardBtn);
    assert.equal(a.get('state').analysis, null, 'second click must discard analysis');
    assert.equal(resBox.classList.contains('hidden'), true);

    // 5. Clean analysis discards immediately on first click.
    a.get('openJobResult')('j-auto-2');
    assert.equal(a.get('state').analysis.dirty, false);
    a.get('ACTIONS')['discard-analysis'](discardBtn);
    assert.equal(a.get('state').analysis, null, 'clean analysis must discard on first click');
  });

  test('renderAnalysis and analysisMetaText surface model, thinkingLevel, and Google Search status (zh/en + demo hidden)', () => {
    const { app: a, body, mkEl } = makeDomEnv();
    const resBox = mkEl('div', { id: 'analysisResultBox', classes: ['hidden'] });
    const resMealName = mkEl('input', { id: 'resMealName' });
    const resBadge = mkEl('span', { id: 'resBadge' });
    const resModelBadge = mkEl('span', { id: 'resModelBadge', classes: ['hidden'] });
    const resSearchBadge = mkEl('span', { id: 'resSearchBadge', classes: ['hidden'] });
    const resReasoning = mkEl('p', { id: 'resReasoning' });
    const resMeta = mkEl('p', { id: 'resMeta' });
    const resTableBody = mkEl('div', { id: 'resTableBody' });
    const firstResultHint = mkEl('div', { id: 'firstResultHint' });
    const resRange = mkEl('div', { id: 'resRange' });
    const resFatLedger = mkEl('div', { id: 'resFatLedger' });
    const resTotalCal = mkEl('span', { id: 'resTotalCal' });
    const resTotalP = mkEl('b', { id: 'resTotalP' });
    const resTotalC = mkEl('b', { id: 'resTotalC' });
    const resTotalF = mkEl('b', { id: 'resTotalF' });
    resBox.append(resMealName, resBadge, resModelBadge, resSearchBadge, resReasoning, resMeta, resTableBody,
      firstResultHint, resRange, resFatLedger, resTotalCal, resTotalP, resTotalC, resTotalF);
    body.append(resBox);

    const baseItem = { name: '烤雞腿', weight: 150, d: { cal: 2.0, p: 0.25, c: 0.02, f: 0.1 } };

    // 1. Gemini 4 Neon (medium) + 2 Google Search queries (zh)
    a.run(`lang = 'zh'; state.portion = 1; state.analysis = {
      name: '烤雞腿飯', reasoning: '估算完成', angleCount: 2, refCount: 0, modelUsed: 'gemini-4-neon', isDemo: false,
      meta: { ms: 39900, attempts: 1, thinkingLevel: 'medium', searches: ['烤雞腿 熱量', '白飯 熱量'], searchOffered: true, thoughts: 500, prompt: 1200, out: 300 },
      items: [${JSON.stringify(baseItem)}]
    };`);
    a.get('renderAnalysis')();
    assert.equal(resModelBadge.classList.contains('hidden'), false);
    assert.equal(resModelBadge.textContent, 'gemini-4-neon · medium');
    assert.equal(resSearchBadge.classList.contains('hidden'), false);
    assert.match(resSearchBadge.innerHTML, /#i-globe/);
    assert.match(resSearchBadge.innerHTML, /已搜尋 2 筆/);
    assert.match(resMeta.textContent, /gemini-4-neon \(medium\)/);
    assert.match(resMeta.textContent, /Google 搜尋：烤雞腿 熱量、白飯 熱量/);

    // 2. Search offered but 0 queries -> #resSearchBadge hidden, #resMeta shows quiet offered note (zh & en)
    a.run(`state.analysis.modelUsed = 'gemini-4-hydrogen'; state.analysis.meta.thinkingLevel = 'high'; state.analysis.meta.searches = [];`);
    a.get('renderAnalysis')();
    assert.equal(resModelBadge.textContent, 'gemini-4-hydrogen · high');
    assert.equal(resSearchBadge.classList.contains('hidden'), true);
    assert.match(resMeta.textContent, /gemini-4-hydrogen \(high\)/);
    assert.match(resMeta.textContent, /已啟用搜尋（本次免查表）/);

    a.run(`lang = 'en';`);
    a.get('renderAnalysis')();
    assert.match(resMeta.textContent, /Search enabled \(not needed\)/);
    a.run(`state.analysis.meta.searches = ['grilled chicken calories'];`);
    a.get('renderAnalysis')();
    assert.equal(resSearchBadge.classList.contains('hidden'), false);
    assert.match(resSearchBadge.innerHTML, /Searched \(1\)/);
    assert.match(resMeta.textContent, /Google Search: grilled chicken calories/);

    // 3. Claude / no thinkingLevel -> clean model label without "·" or search note
    a.run(`lang = 'zh'; state.analysis.modelUsed = 'Claude 預設'; state.analysis.meta = { ms: 12000, attempts: 1, model: 'tier:default', claude: true };`);
    a.get('renderAnalysis')();
    assert.equal(resModelBadge.classList.contains('hidden'), false);
    assert.equal(resModelBadge.textContent, 'Claude 預設');
    assert.equal(resSearchBadge.classList.contains('hidden'), true);
    assert.doesNotMatch(resMeta.textContent, /Google|搜尋|undefined/);

    // 4. Demo mode -> hides both #resModelBadge and #resSearchBadge
    a.run(`state.analysis.isDemo = true;`);
    a.get('renderAnalysis')();
    assert.equal(resModelBadge.classList.contains('hidden'), true);
    assert.equal(resSearchBadge.classList.contains('hidden'), true);
    assert.equal(resMeta.textContent, '');
  });

  test('switching to history tab hides #favoritesBar and renderAll skips rebuilding #historyBody while on today tab', () => {
    const { app: a, body, mkEl } = makeDomEnv();
    const selectedDate = mkEl('input', { id: 'selectedDate', value: a.get('todayStr')() });
    const tabToday = mkEl('button', { id: 'tab-today', dataset: { action: 'switch-tab', tab: 'today' }, attrs: { role: 'tab', 'aria-selected': 'true', tabindex: '0' } });
    const tabHistory = mkEl('button', { id: 'tab-history', dataset: { action: 'switch-tab', tab: 'history' }, attrs: { role: 'tab', 'aria-selected': 'false', tabindex: '-1' } });
    const todayPanel = mkEl('div', { id: 'todayPanel' });
    const favoritesBar = mkEl('div', { id: 'favoritesBar' });
    const timeline = mkEl('div', { id: 'timeline' });
    todayPanel.append(favoritesBar, timeline);
    const historyWrap = mkEl('div', { id: 'historyWrap', classes: ['hidden'] });
    const historyBody = mkEl('div', { id: 'historyBody' });
    historyWrap.append(historyBody);
    body.append(selectedDate, tabToday, tabHistory, todayPanel, historyWrap);

    a.run('renderDashboard = () => {}; renderTimeline = () => {}; renderWeight = () => {}; renderFavorites = () => {}; renderBanner = () => {};');
    a.get('db').saveMeals([
      { id: 'm1', date: '2026-10-01', time: '12:00', name: '便當', cal: 600, p: 35, c: 70, f: 18, items: [] },
      { id: 'm2', date: '2026-10-02', time: '12:00', name: '沙拉', cal: 400, p: 30, c: 35, f: 12, items: [] }
    ]);

    // On today tab: renderAll must NOT rebuild #historyBody.
    a.run("state.tab = 'today';");
    a.get('renderAll')();
    assert.equal(historyBody.innerHTML, '', 'renderAll must skip renderHistory while on today tab');
    assert.equal(favoritesBar.classList.contains('hidden'), false);

    // Switching to history tab hides #favoritesBar and renders #historyBody on demand with .history-row.
    a.get('switchTab')('history');
    assert.equal(favoritesBar.classList.contains('hidden'), true, '#favoritesBar must be hidden on history tab');
    assert.equal(todayPanel.classList.contains('hidden'), true, '#todayPanel must be hidden on history tab');
    assert.equal(historyWrap.classList.contains('hidden'), false);
    assert.match(historyBody.innerHTML, /10\/02/);
    assert.match(historyBody.innerHTML, /\bhistory-row\b/, 'history rows must apply .history-row for content-visibility: auto');

    // Switching back to today restores #favoritesBar.
    a.get('switchTab')('today');
    assert.equal(favoritesBar.classList.contains('hidden'), false);
    assert.equal(todayPanel.classList.contains('hidden'), false);
    assert.equal(historyWrap.classList.contains('hidden'), true);
  });

  test('setSelectedDate/switchTab sync non-today date and tab via history.replaceState, restore on init, and toggle today quick-return button', () => {
    const replaced = [];
    const loc = { href: 'https://example.com/nutrilens/', origin: 'https://example.com', protocol: 'https:', pathname: '/nutrilens/', search: '', hash: '' };
    const hist = {
      replaceState(_st, _t, url) {
        replaced.push(url);
        const u = new URL(url, loc.origin);
        loc.href = u.href; loc.pathname = u.pathname; loc.search = u.search; loc.hash = u.hash;
      }
    };
    const { app: a, body, mkEl } = makeDomEnv({ location: loc, history: hist });
    const selectedDate = mkEl('input', { id: 'selectedDate', value: a.get('todayStr')() });
    const todayJumpBtn = mkEl('button', { id: 'todayJumpBtn', classes: ['hidden'] });
    const timelineDateNote = mkEl('div', { id: 'timelineDateNote', classes: ['hidden'] });
    const timelineDateText = mkEl('span', { id: 'timelineDateText' });
    timelineDateNote.append(timelineDateText);
    const todayPanel = mkEl('div', { id: 'todayPanel' });
    const favoritesBar = mkEl('div', { id: 'favoritesBar' });
    const timeline = mkEl('div', { id: 'timeline' });
    const historyWrap = mkEl('div', { id: 'historyWrap', classes: ['hidden'] });
    const historyBody = mkEl('div', { id: 'historyBody' });
    historyWrap.append(historyBody);
    body.append(selectedDate, todayJumpBtn, timelineDateNote, todayPanel, favoritesBar, timeline, historyWrap);
    a.run('renderDashboard = () => {}; renderTimeline = () => {}; renderWeight = () => {}; renderFavorites = () => {}; renderBanner = () => {};');

    // Non-today date -> shows today button & date note, syncs ?date=
    a.get('setSelectedDate')('2026-10-15');
    assert.equal(todayJumpBtn.classList.contains('hidden'), false, '#todayJumpBtn must show on non-today date');
    assert.equal(timelineDateNote.classList.contains('hidden'), false, '#timelineDateNote must show on non-today date');
    assert.match(timelineDateText.textContent, /10\/15/);
    assert.equal(replaced.at(-1), '/nutrilens/?date=2026-10-15');

    // Switch to history -> syncs both ?date= and &tab=history
    a.get('switchTab')('history');
    assert.equal(replaced.at(-1), '/nutrilens/?date=2026-10-15&tab=history');

    // Quick-return to today -> hides today button & date note, drops date from URL
    assert.equal(typeof a.get('ACTIONS')['date-today'], 'function', 'date-today action must exist');
    a.get('ACTIONS')['date-today']();
    assert.equal(selectedDate.value, a.get('todayStr')());
    assert.equal(todayJumpBtn.classList.contains('hidden'), true);
    assert.equal(timelineDateNote.classList.contains('hidden'), true);
    assert.equal(replaced.at(-1), '/nutrilens/?tab=history');

    // Back to today tab -> clean URL without query params
    a.get('switchTab')('today');
    assert.equal(replaced.at(-1), '/nutrilens/');

    // Boot URL restoration from ?date=2026-10-12&tab=history
    const locBoot = { href: 'https://example.com/nutrilens/?date=2026-10-12&tab=history', origin: 'https://example.com',
      protocol: 'https:', pathname: '/nutrilens/', search: '?date=2026-10-12&tab=history', hash: '' };
    const env2 = makeDomEnv({ location: locBoot, history: { replaceState() {} } });
    const sd2 = env2.mkEl('input', { id: 'selectedDate', value: '' });
    const tp2 = env2.mkEl('div', { id: 'todayPanel' });
    const fb2 = env2.mkEl('div', { id: 'favoritesBar' });
    const tl2 = env2.mkEl('div', { id: 'timeline' });
    const hw2 = env2.mkEl('div', { id: 'historyWrap', classes: ['hidden'] });
    const hb2 = env2.mkEl('div', { id: 'historyBody' });
    hw2.append(hb2);
    env2.body.append(sd2, tp2, fb2, tl2, hw2);
    env2.app.get('restoreUrlState')();
    assert.equal(sd2.value, '2026-10-12');
    assert.equal(env2.app.get('state').followToday, false);
    assert.equal(env2.app.get('state').tab, 'history');
    assert.equal(hw2.classList.contains('hidden'), false);
    assert.equal(fb2.classList.contains('hidden'), true);

    // file:// / throwing replaceState never throws.
    const env3 = makeDomEnv({
      location: { href: 'file:///tmp/index.html', origin: 'null', protocol: 'file:', pathname: '/tmp/index.html', search: '', hash: '' },
      history: { replaceState() { throw new Error('SecurityError'); } }
    });
    env3.body.append(env3.mkEl('input', { id: 'selectedDate', value: '' }));
    env3.app.run('renderAll = () => {};');
    assert.doesNotThrow(() => env3.app.get('setSelectedDate')('2026-10-15'));
  });

  test('favoriteFromForm supports optional carbs/fat while keeping 50% fallback when blank, and addFavoriteFromForm reads #newFavC/#newFavF', () => {
    const { app: a, body, mkEl } = makeDomEnv();
    const f = a.get('favoriteFromForm');

    // Backward-compatible fallback when carbs & fat are omitted or blank
    const legacy = plain(f('便當', '500', '30'));
    assert.deepEqual({ cal: legacy.cal, p: legacy.p, c: legacy.c, f: legacy.f }, { cal: 500, p: 30, c: 63, f: 14 });
    const blank = plain(f('便當', '500', '30', '', ''));
    assert.deepEqual({ cal: blank.cal, p: blank.p, c: blank.c, f: blank.f }, { cal: 500, p: 30, c: 63, f: 14 });

    // Both carbs and fat provided
    const full = plain(f('雞胸餐', '450', '40', '45', '12'));
    assert.deepEqual({ cal: full.cal, p: full.p, c: full.c, f: full.f }, { cal: 450, p: 40, c: 45, f: 12 });

    // Only carbs provided -> fat fills remainder
    const onlyC = plain(f('飯糰', '500', '30', '50', ''));
    assert.deepEqual({ cal: onlyC.cal, p: onlyC.p, c: onlyC.c, f: onlyC.f }, { cal: 500, p: 30, c: 50, f: 20 });

    // Only fat provided -> carbs fills remainder
    const onlyF = plain(f('酪梨', '500', '30', '', '10'));
    assert.deepEqual({ cal: onlyF.cal, p: onlyF.p, c: onlyF.c, f: onlyF.f }, { cal: 500, p: 30, c: 73, f: 10 });

    // addFavoriteFromForm wires #newFavC and #newFavF and clears them on submit
    const form = mkEl('form', { id: 'favForm' });
    const nIn = mkEl('input', { id: 'newFavName', value: '鮪魚蛋餅' });
    const calIn = mkEl('input', { id: 'newFavCal', value: '380' });
    const pIn = mkEl('input', { id: 'newFavP', value: '22' });
    const cIn = mkEl('input', { id: 'newFavC', value: '36' });
    const fIn = mkEl('input', { id: 'newFavF', value: '16' });
    form.append(nIn, calIn, pIn, cIn, fIn);
    body.append(form);
    a.run('renderFavManage = () => {}; renderFavorites = () => {}; toast = () => {};');
    a.get('addFavoriteFromForm')();
    const saved = plain(a.get('db').favs()).at(-1);
    assert.deepEqual({ name: saved.name, cal: saved.cal, p: saved.p, c: saved.c, f: saved.f },
      { name: '鮪魚蛋餅', cal: 380, p: 22, c: 36, f: 16 });
    assert.equal(cIn.value, '');
    assert.equal(fIn.value, '');
  });

  test('#dataModal 3-tab WAI-ARIA navigation, manage-refs tab selection, dashboard badge deduplication, mealCard streamlining, and keyGuide dimensions', () => {
    const { app: a, doc, body, mkEl } = makeDomEnv();
    const dataModal = mkEl('div', { id: 'dataModal', classes: ['modal'], attrs: { role: 'dialog', 'aria-labelledby': 'dataModalTitle' } });
    const title = mkEl('h3', { id: 'dataModalTitle', attrs: { tabindex: '-1' } });
    const tablist = mkEl('div', { attrs: { role: 'tablist' } });
    const tFavs = mkEl('button', { id: 'dataTab-favs', dataset: { action: 'switch-data-tab', dataTab: 'favs' }, attrs: { role: 'tab', 'aria-selected': 'true', tabindex: '0' } });
    const tBackup = mkEl('button', { id: 'dataTab-backup', dataset: { action: 'switch-data-tab', dataTab: 'backup' }, attrs: { role: 'tab', 'aria-selected': 'false', tabindex: '-1' } });
    const tAdv = mkEl('button', { id: 'dataTab-advanced', dataset: { action: 'switch-data-tab', dataTab: 'advanced' }, attrs: { role: 'tab', 'aria-selected': 'false', tabindex: '-1' } });
    tablist.append(tFavs, tBackup, tAdv);
    const pFavs = mkEl('div', { id: 'dataPanel-favs' });
    const refPanel = mkEl('div', { id: 'refPanel' });
    pFavs.append(refPanel);
    const pBackup = mkEl('div', { id: 'dataPanel-backup', classes: ['hidden'] });
    const pAdv = mkEl('div', { id: 'dataPanel-advanced', classes: ['hidden'] });
    dataModal.append(title, tablist, pFavs, pBackup, pAdv);

    // Dashboard & keyGuide elements
    const dashIds = ['dashboardTitle', 'totalCalDisplay', 'goalCalDisplay', 'mealCountDisplay', 'suggestBtn',
      'remainCalDisplay', 'calorieStatusBadge', 'remainCalLabel', 'calBar', 'plateStrip'];
    const dashEls = Object.fromEntries(dashIds.map(id => [id, mkEl('div', { id })]));
    const keyGuide = mkEl('div', { id: 'keyGuide', classes: ['hidden'] });
    const guideTitle = mkEl('h3', { id: 'guideTitle', attrs: { tabindex: '-1' } });
    const guideSteps = mkEl('ol', { id: 'guideSteps' });
    keyGuide.append(guideTitle, guideSteps);
    body.append(dataModal, ...Object.values(dashEls), keyGuide);

    a.run('renderFavManage = () => {}; renderRefManage = () => {}; renderBackupStatus = () => {}; photos.renderSettings = () => {}; renderPlates = () => {};');
    a.get('bindEvents')();

    // 1. ArrowRight cycles #dataModal tabs with roving tabindex
    tFavs.focus();
    doc.dispatch('keydown', { key: 'ArrowRight', target: tFavs });
    assert.equal(a.get('state').dataTab, 'backup');
    assert.equal(tBackup.getAttribute('aria-selected'), 'true');
    assert.equal(tBackup.getAttribute('tabindex'), '0');
    assert.equal(tFavs.getAttribute('tabindex'), '-1');
    assert.equal(pBackup.classList.contains('hidden'), false);
    assert.equal(pFavs.classList.contains('hidden'), true);
    assert.equal(doc.activeElement, tBackup);

    doc.dispatch('keydown', { key: 'End', target: tBackup });
    assert.equal(a.get('state').dataTab, 'advanced');
    assert.equal(pAdv.classList.contains('hidden'), false);

    // 2. openRefManager always activates first tab ('favs')
    a.get('openRefManager')();
    assert.equal(a.get('state').dataTab, 'favs');
    assert.equal(pFavs.classList.contains('hidden'), false);
    assert.equal(pAdv.classList.contains('hidden'), true);

    // 3. Dashboard badge shows concise status label (never repeats numeric remaining kcal)
    a.run('MACROS.forEach(m => {});'); // macro bars omitted -> stub MACROS loop check via real elements
    for (const m of a.get('MACROS')) {
      for (const prefix of ['total', 'goal', 'pct', 'over', 'bar', 'prog']) body.append(mkEl('div', { id: prefix + m.id }));
    }
    const today = a.get('todayStr')();
    a.get('renderDashboard')([{ id: 'm1', cal: 400, p: 30, c: 40, f: 12, time: '12:00', name: '餐' }], { cal: 2000, p: 120, c: 200, f: 60 }, today);
    assert.doesNotMatch(dashEls.calorieStatusBadge.textContent, /1600/, 'dashboard badge must not duplicate the 1600 kcal hero number');
    assert.equal(dashEls.calorieStatusBadge.textContent, a.get('t')('statusOnTrack'));
    a.get('renderDashboard')([{ id: 'm1', cal: 2300, p: 120, c: 240, f: 80, time: '12:00', name: '餐' }], { cal: 2000, p: 120, c: 200, f: 60 }, today);
    assert.doesNotMatch(dashEls.calorieStatusBadge.textContent, /300/, 'over badge must not duplicate the 300 kcal hero number');
    assert.equal(dashEls.calorieStatusBadge.textContent, a.get('t')('statusOverTarget'));

    // 4. Meal card header keeps only fav/share (+ ⋯ toggle with no negative margin / sticky touch hover); swipe tray holds Scheme C + Copy 3A
    const cardHtml = a.get('mealCardTemplate')({ id: 'm1', date: today, time: '12:00', name: '雞胸便當', angleCount: 1, cal: 500, p: 40, c: 50, f: 12, items: [] }, false);
    const [fgHtml, trayHtml = ''] = cardHtml.split('class="meal-swipe-actions"');
    assert.doesNotMatch(fgHtml, /data-action="(delete-meal|edit-meal)"/, 'meal card foreground header must not show delete or edit buttons');
    assert.doesNotMatch(fgHtml, /-mr-1/, 'meal card action icons must not protrude past .meal-swipe-fg with -mr-1');
    assert.match(fgHtml, /data-action="fav-meal"/);
    assert.match(fgHtml, /data-action="share-meal"/);
    assert.match(trayHtml, /data-action="log-again"/);
    assert.match(trayHtml, /data-action="edit-meal"/);
    assert.match(trayHtml, /data-action="delete-meal"/);
    assert.match(trayHtml, /bg-emerald-100[\s\S]*dark:bg-emerald-900/, 'log-again button uses Scheme C celadon tint');
    assert.match(trayHtml, /bg-sky-50[\s\S]*dark:bg-sky-900/, 'edit-meal button uses Scheme C muted sky tint');
    assert.match(trayHtml, /bg-rose-600[\s\S]*dark:bg-rose-700/, 'delete-meal button uses Scheme C terracotta brick');
    assert.match(trayHtml, />再記一次<\/span>/, 'today meal uses single-line 再記一次');
    const pastHtml = a.get('mealCardTemplate')({ id: 'm2', date: '2025-01-01', time: '12:00', name: '舊餐', angleCount: 0, cal: 400, p: 30, c: 40, f: 10, items: [] }, false);
    assert.match(pastHtml, /whitespace-pre-line[^>]*>今天\n再記一次<\/span>/, 'past-date meal uses two-line 今天\\n再記一次');
    assert.equal((cardHtml.match(/data-action="edit-meal"/g) || []).length, 1, 'meal card must have only one edit-meal button');

    // 5. Key guide images include explicit width and height to prevent CLS
    a.get('openKeyGuide')();
    assert.match(guideSteps.innerHTML, /guide-list\.jpg[^>]*width="560"[^>]*height="606"/);
    assert.match(guideSteps.innerHTML, /guide-create\.jpg[^>]*width="560"[^>]*height="455"/);
    assert.match(guideSteps.innerHTML, /guide-copied\.jpg[^>]*width="560"[^>]*height="713"/);
  });
});

describe('Multi-Persona QA Fix Wave regressions', () => {
  function makeQaDomEnv({ storage = {} } = {}) {
    let activeElement = null;
    const docListeners = new Map();
    const matchesSel = (el, sel) => {
      if (!el || !sel) return false;
      if (sel.includes(',')) return sel.split(',').some(s => matchesSel(el, s.trim()));
      const m = sel.match(/^([a-z0-9]*)((?:[#.][^#.[\s]+|\[[^\]]+\])*)$/i);
      if (!m) return false;
      const [, tag, rest] = m;
      if (tag && el.tagName !== tag.toUpperCase()) return false;
      for (const tok of rest.match(/#[^#.[\s]+|\.[^#.[\s]+|\[[^\]]+\]/g) || []) {
        if (tok[0] === '#' && el.id !== tok.slice(1)) return false;
        if (tok[0] === '.' && !el.classList.contains(tok.slice(1))) return false;
        if (tok[0] === '[') {
          const am = tok.slice(1, -1).match(/^([^=\]]+)(?:=["']?([^"'\]]*)["']?)?$/);
          if (!am) return false;
          const got = el.getAttribute(am[1]);
          if (am[2] === undefined ? got === null : got !== am[2]) return false;
        }
      }
      return true;
    };
    function mkEl(tag = 'div', opts = {}) {
      const classes = new Set(opts.classes || []);
      const attrs = new Map();
      const listeners = new Map();
      const el = {
        tagName: tag.toUpperCase(),
        id: opts.id || '',
        type: opts.type || '',
        value: opts.value ?? '',
        checked: Boolean(opts.checked),
        disabled: Boolean(opts.disabled),
        textContent: opts.textContent ?? '',
        innerHTML: opts.innerHTML ?? '',
        style: {},
        dataset: { ...(opts.dataset || {}) },
        children: [],
        parentNode: null,
        inert: false,
        classList: {
          add: (...cs) => cs.forEach(c => classes.add(c)),
          remove: (...cs) => cs.forEach(c => classes.delete(c)),
          toggle: (c, f) => (f === undefined ? (classes.has(c) ? (classes.delete(c), false) : (classes.add(c), true))
            : (f ? (classes.add(c), true) : (classes.delete(c), false))),
          contains: c => classes.has(c)
        },
        setAttribute(k, v) {
          attrs.set(k, String(v));
          if (k === 'id') el.id = String(v);
          if (k.startsWith('data-')) {
            const dk = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
            el.dataset[dk] = String(v);
          }
        },
        getAttribute(k) {
          if (k === 'id') return el.id || null;
          if (k.startsWith('data-')) {
            const dk = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
            if (el.dataset[dk] !== undefined) return String(el.dataset[dk]);
          }
          return attrs.has(k) ? attrs.get(k) : null;
        },
        hasAttribute(k) { return el.getAttribute(k) !== null; },
        removeAttribute(k) { attrs.delete(k); },
        append(...nodes) {
          for (const n of nodes) {
            if (!n || typeof n !== 'object') continue;
            n.parentNode = el;
            el.children.push(n);
          }
          return el;
        },
        remove() {
          if (!el.parentNode) return;
          const idx = el.parentNode.children.indexOf(el);
          if (idx >= 0) el.parentNode.children.splice(idx, 1);
          el.parentNode = null;
        },
        contains(other) {
          for (let cur = other; cur; cur = cur.parentNode) if (cur === el) return true;
          return false;
        },
        closest(sel) {
          for (let cur = el; cur; cur = cur.parentNode) if (matchesSel(cur, sel)) return cur;
          return null;
        },
        querySelectorAll(sel) {
          const parts = sel.split(/\s*>\s*|\s+/).filter(Boolean);
          const findAll = (root, token) => {
            const out = [];
            const walk = node => {
              for (const c of node.children) {
                if (matchesSel(c, token)) out.push(c);
                walk(c);
              }
            };
            walk(root);
            return out;
          };
          let cur = [el];
          for (const part of parts) {
            const next = [];
            for (const node of cur) next.push(...findAll(node, part));
            cur = next;
          }
          return cur;
        },
        querySelector(sel) { return el.querySelectorAll(sel)[0] || null; },
        focus() { activeElement = el; },
        addEventListener(type, fn, opts2) {
          const list = listeners.get(type) || [];
          list.push({ fn, once: Boolean(opts2?.once) });
          listeners.set(type, list);
        },
        removeEventListener(type, fn) {
          const list = listeners.get(type);
          if (!list) return;
          listeners.set(type, list.filter(x => x.fn !== fn));
        },
        click() {
          const list = [...(listeners.get('click') || [])];
          for (const entry of list) {
            if (entry.once) el.removeEventListener('click', entry.fn);
            entry.fn({ type: 'click', target: el, preventDefault() {} });
          }
        }
      };
      for (const [k, v] of Object.entries(opts.attrs || {})) el.setAttribute(k, v);
      return el;
    }

    const body = mkEl('body');
    const toastContainer = mkEl('div', { id: 'toastContainer' });
    body.append(toastContainer);
    const doc = {
      body,
      documentElement: mkEl('html', { attrs: { lang: 'zh-TW' } }),
      get activeElement() { return activeElement; },
      set activeElement(v) { activeElement = v; },
      hidden: false,
      title: 'NutriLens AI',
      querySelector: sel => body.querySelector(sel),
      querySelectorAll: sel => body.querySelectorAll(sel),
      getElementById: id => body.querySelector('#' + id),
      createElement: tag => mkEl(tag),
      addEventListener(type, fn) {
        const list = docListeners.get(type) || [];
        list.push(fn);
        docListeners.set(type, list);
      },
      removeEventListener() {},
      dispatch(type, init = {}) {
        let prevented = false;
        const ev = { type, target: body, key: '', shiftKey: false, preventDefault() { prevented = true; }, ...init,
          get defaultPrevented() { return prevented; } };
        for (const fn of [...(docListeners.get(type) || [])]) fn(ev);
        return ev;
      }
    };
    const timers = [];
    const globals = {
      document: doc,
      window: { addEventListener() {}, removeEventListener() {}, scrollY: 0, scrollTo() {}, matchMedia: () => ({ matches: true }) },
      matchMedia: () => ({ matches: true }),
      requestAnimationFrame: cb => cb(),
      setTimeout: (fn, ms) => { const id = timers.length + 1; timers.push({ id, fn, ms, cleared: false }); return id; },
      clearTimeout: id => { const t = timers.find(x => x.id === id); if (t) t.cleared = true; }
    };
    const a = loadApp({ storage, globals });
    return { app: a, doc, body, mkEl, toastContainer };
  }

  test('ACTIONS["close-modal"] honors dirtyGuard on #mealModal, #goalModal, #apiModal and disarm() cleans up Discard toast', () => {
    const { app: a, doc, body, mkEl, toastContainer } = makeQaDomEnv({ storage: { nutrilens_lang_v1: 'en' } });
    const appMenuEl = mkEl('div', { id: 'appMenu', classes: ['hidden'] });
    const keyGuide = mkEl('div', { id: 'keyGuide', classes: ['hidden'] });
    const onboarding = mkEl('div', { id: 'onboarding', classes: ['hidden'] });

    const mealModal = mkEl('div', { id: 'mealModal', classes: ['modal'] });
    const mealCancel = mkEl('button', { type: 'button', dataset: { action: 'close-modal' } });
    mealModal.append(mealCancel);

    const goalModal = mkEl('div', { id: 'goalModal', classes: ['modal'] });
    const goalCancel = mkEl('button', { type: 'button', dataset: { action: 'close-modal' } });
    goalModal.append(goalCancel);

    const apiModal = mkEl('div', { id: 'apiModal', classes: ['modal'] });
    const apiCancel = mkEl('button', { type: 'button', dataset: { action: 'close-modal' } });
    const apiKeyInput = mkEl('input', { id: 'apiKeyInput', type: 'password', value: '' });
    const apiKeyEyeBtn = mkEl('button', { id: 'apiKeyEyeBtn', type: 'button' });
    apiKeyEyeBtn.append(mkEl('use'));
    const apiVerifyStatus = mkEl('div', { id: 'apiVerifyStatus', classes: ['hidden'] });
    const apiModelSelect = mkEl('select', { id: 'apiModelSelect', value: 'auto' });
    const customModelWrap = mkEl('div', { id: 'customModelWrap', classes: ['hidden'] });
    const customModelInput = mkEl('input', { id: 'customModelInput', value: '' });
    const currentModelTag = mkEl('span', { id: 'currentModelTag' });
    const analysisModeSelect = mkEl('select', { id: 'analysisModeSelect', value: 'precise' });
    const apiTierBox = mkEl('div', { id: 'apiTierBox' });
    const apiTierBadge = mkEl('span', { id: 'apiTierBadge' });
    const apiTierDesc = mkEl('p', { id: 'apiTierDesc' });
    apiModal.append(apiCancel, apiKeyInput, apiKeyEyeBtn, apiVerifyStatus, apiModelSelect,
      customModelWrap, customModelInput, currentModelTag, analysisModeSelect, apiTierBox, apiTierBadge, apiTierDesc);

    body.append(appMenuEl, keyGuide, onboarding, mealModal, goalModal, apiModal);
    a.get('bindEvents')();

    // 1. Dirty #mealModal: 1st Cancel blocks & shows Discard toast; 2nd Cancel closes & immediately disposes Discard toast
    a.run('state.editing = { mealId: "m1", items: [] };');
    a.get('modal').open('mealModal');
    a.get('dirtyGuard').mark('mealModal');
    doc.dispatch('click', { target: mealCancel });
    assert.equal(mealModal.classList.contains('open'), true, '1st Cancel on dirty #mealModal must block close');
    assert.equal(toastContainer.children.length, 1, 'Discard action toast must appear');
    doc.dispatch('click', { target: mealCancel });
    assert.equal(mealModal.classList.contains('open'), false, '2nd Cancel on dirty #mealModal must close');
    assert.equal(toastContainer.children.length, 0, 'disarm() must dispose stale Discard toast on close');

    // 2. Dirty #goalModal: Cancel button honors dirtyGuard
    a.get('modal').open('goalModal');
    a.get('dirtyGuard').mark('goalModal');
    doc.dispatch('click', { target: goalCancel });
    assert.equal(goalModal.classList.contains('open'), true, '1st Cancel on dirty #goalModal must block close');
    doc.dispatch('click', { target: goalCancel });
    assert.equal(goalModal.classList.contains('open'), false, '2nd Cancel on dirty #goalModal must close');
    assert.equal(toastContainer.children.length, 0);

    // 3. #apiModal registers dirtyGuard on openApiModal, marks dirty on key/model/mode edits, and guards Cancel & Esc
    a.get('openApiModal')();
    assert.equal(apiModal.classList.contains('open'), true);
    assert.equal(a.get('dirtyGuard').isDirty('apiModal'), false);
    apiKeyInput.value = 'AIzaSyNewDraftKey123456';
    doc.dispatch('input', { target: apiKeyInput });
    assert.equal(a.get('dirtyGuard').isDirty('apiModal'), true, 'editing #apiKeyInput must mark apiModal dirty');
    doc.dispatch('click', { target: apiCancel });
    assert.equal(apiModal.classList.contains('open'), true, '1st Cancel on dirty #apiModal must block close');
    assert.equal(toastContainer.children.length, 1);

    // Clicking Discard button closes #apiModal; invoking a stale callback when another modal is open must NOT close it
    const discardBtn = toastContainer.children[0].children.find(c => c.tagName === 'BUTTON');
    discardBtn.click();
    assert.equal(apiModal.classList.contains('open'), false, 'Discard button must close #apiModal');
    assert.equal(toastContainer.children.length, 0);
  });

  test('clearAll() wipes scaleRefs/scaleRefsOn/suggestPrefs/suggestCache/validation and disposes active Undo toasts', () => {
    const { app: a, body, mkEl, toastContainer } = makeQaDomEnv({ storage: { nutrilens_lang_v1: 'en' } });
    const STORAGE_KEYS = a.get('STORAGE_KEYS');
    const dailyWeightInput = mkEl('input', { id: 'dailyWeightInput', value: '70' });
    const jobsPanel = mkEl('div', { id: 'jobsPanel' });
    const analysisResultBox = mkEl('div', { id: 'analysisResultBox', classes: ['hidden'] });
    const refRow = mkEl('div', { id: 'refRow' });
    body.append(dailyWeightInput, jobsPanel, analysisResultBox, refRow);
    a.run('renderAll = () => {};');

    // Populate every user store + create an active Undo toast from deleting a favorite
    a.get('db').saveFavs([{ id: 'f1', name: 'Oatmeal', cal: 350, p: 12, c: 55, f: 8 }]);
    a.get('db').saveScaleRefs([{ id: 'r1', name: 'Chopsticks', size: '23 cm' }]);
    a.get('db').saveScaleRefsOn(['r1']);
    a.get('store').set(STORAGE_KEYS.suggestPrefs, { places: ['bento'], diet: 'no peanuts' });
    a.get('store').set(STORAGE_KEYS.suggestCache, { v: 5, date: a.get('todayStr')(), sig: 's', result: {} });
    a.get('store').set(STORAGE_KEYS.validation, [{ id: 'v1', runs: [] }]);

    // Trigger an active Undo toast via deleteFavorite
    a.run('renderFavManage = () => {};');
    a.get('deleteFavorite')(a.get('db').favs()[0], 'Deleted Oatmeal');
    assert.equal(toastContainer.children.length, 1);
    assert.equal(toastContainer.children[0].dataset.toastKind, 'action');

    // clearAll must wipe every store AND remove the active Undo toast (leaving only the routine 'cleared' toast)
    a.get('clearAll')();
    assert.deepEqual(plain(a.get('db').scaleRefs()), []);
    assert.deepEqual(plain(a.get('db').scaleRefsOn()), []);
    assert.equal(a.localStorage.getItem(STORAGE_KEYS.suggestPrefs), null);
    assert.equal(a.localStorage.getItem(STORAGE_KEYS.suggestCache), null);
    assert.equal(a.localStorage.getItem(STORAGE_KEYS.validation), null);
    assert.equal(toastContainer.children.length, 1, 'only routine cleared toast should remain');
    assert.equal(toastContainer.children[0].dataset.toastKind, 'routine', 'stale Undo action toast must be disposed');
  });

  test('ACTIONS["clear-key"] requires confirmTwice before clearing saved Gemini API key', () => {
    const { app: a, body, mkEl } = makeQaDomEnv({
      storage: { nutrilens_lang_v1: 'en', nutrilens_apikey_v1: 'AIzaSySavedKey99999' }
    });
    const apiKeyInput = mkEl('input', { id: 'apiKeyInput', value: 'AIzaSySavedKey99999' });
    const apiVerifyStatus = mkEl('div', { id: 'apiVerifyStatus' });
    const apiStatusDot = mkEl('span', { id: 'apiStatusDot' });
    const apiStatusText = mkEl('span', { id: 'apiStatusText' });
    const appBanner = mkEl('div', { id: 'appBanner' });
    const clearBtn = mkEl('button', { type: 'button', dataset: { action: 'clear-key' } });
    const labelSpan = mkEl('span', { dataset: { i18n: 'btnClearKey' }, textContent: 'Clear key' });
    clearBtn.append(labelSpan);
    body.append(apiKeyInput, apiVerifyStatus, apiStatusDot, apiStatusText, appBanner, clearBtn);

    // 1st click only arms confirmTwice; saved key remains untouched
    a.get('ACTIONS')['clear-key'](clearBtn);
    assert.equal(a.get('db').apiKey(), 'AIzaSySavedKey99999', '1st click must not delete API key');
    assert.equal(clearBtn.classList.contains('ring-rose-500'), true, '1st click must arm confirmTwice');
    assert.equal(labelSpan.textContent, a.get('t')('confirmClearKey'));

    // 2nd click confirms and wipes API key
    a.get('ACTIONS')['clear-key'](clearBtn);
    assert.equal(a.get('db').apiKey(), '', '2nd click must clear API key');
    assert.equal(clearBtn.classList.contains('ring-rose-500'), false);
    assert.equal(labelSpan.textContent, a.get('t')('btnClearKey'));
  });

  test('#validateModal shows valPickMode toast when no modes selected, preserves runs/modes on photo upload, and removes photo cleanly', async () => {
    const { app: a, body, mkEl, toastContainer } = makeQaDomEnv({
      storage: { nutrilens_lang_v1: 'en', nutrilens_apikey_v1: 'AIzaSyTestKey12345' }
    });
    const valBody = mkEl('div', { id: 'valBody' });
    const valLabel = mkEl('input', { id: 'valLabel', value: 'Bento' });
    const valNote = mkEl('input', { id: 'valNote', value: 'Half rice' });
    const valCal = mkEl('input', { id: 'valCal', value: '500' });
    const valP = mkEl('input', { id: 'valP', value: '30' });
    const valC = mkEl('input', { id: 'valC', value: '60' });
    const valF = mkEl('input', { id: 'valF', value: '15' });
    const valStd = mkEl('input', { id: 'valStd', type: 'checkbox', checked: false });
    const valPre = mkEl('input', { id: 'valPre', type: 'checkbox', checked: false });
    const valRuns = mkEl('select', { id: 'valRuns', value: '1' });
    const valCost = mkEl('p', { id: 'valCost' });
    body.append(valBody, valLabel, valNote, valCal, valP, valC, valF, valStd, valPre, valRuns, valCost);

    // 1. Photo upload preserves runs=1, std=false, pre=false (instead of resetting to 3/true/true)
    a.run('downscaleImage = async () => ({ data: "data:image/jpeg;base64,AAA", info: { w: 100, h: 100 } });');
    const photoInput = mkEl('input', { type: 'file', dataset: { valPhoto: '0' } });
    photoInput.files = [{ name: 'meal.jpg' }];
    await a.get('onValidationPhoto')(photoInput);
    const valState = a.get('validation');
    assert.equal(valState.images[0], 'data:image/jpeg;base64,AAA');
    assert.deepEqual(plain(valState.opts), { std: false, pre: false, runs: 1 }, 'photo upload must preserve std/pre/runs');
    assert.match(valBody.innerHTML, /data-action="val-remove-photo" data-idx="0"/, 'occupied photo slot must render remove button');
    assert.match(valBody.innerHTML, /<option value="1" selected>/, 'rendered #valRuns must preserve runs=1');

    // 2. Clicking val-run with both std & pre unchecked shows error toast instead of silent no-op
    await a.get('runValidation')();
    assert.equal(toastContainer.children.length, 1, 'unchecked modes must show valPickMode error toast');
    assert.equal(toastContainer.children[0].getAttribute('role'), 'alert');
    assert.ok(toastContainer.children[0].children.some(c => c.textContent === a.get('t')('valPickMode')));

    // 3. Removing uploaded photo clears slot 0 while preserving opts and form fields
    a.get('ACTIONS')['val-remove-photo'](mkEl('button', { dataset: { idx: '0' } }));
    assert.equal(valState.images[0], null, 'val-remove-photo must clear slot image');
    assert.deepEqual(plain(valState.opts), { std: false, pre: false, runs: 1 }, 'photo removal must preserve std/pre/runs');
    assert.equal(valLabel.value, 'Bento');
  });

  test('English dashboard uses singular "Logged 1 meal today" vs plural "Logged 2 meals today"', () => {
    const { app: a, body, mkEl } = makeQaDomEnv({ storage: { nutrilens_lang_v1: 'en' } });
    const dashIds = ['dashboardTitle', 'totalCalDisplay', 'goalCalDisplay', 'mealCountDisplay', 'suggestBtn',
      'remainCalDisplay', 'calorieStatusBadge', 'remainCalLabel', 'calBar', 'plateStrip'];
    const els = Object.fromEntries(dashIds.map(id => [id, mkEl('div', { id })]));
    body.append(...Object.values(els));
    for (const m of a.get('MACROS')) {
      for (const prefix of ['total', 'goal', 'pct', 'over', 'bar', 'prog']) body.append(mkEl('div', { id: prefix + m.id }));
    }
    a.run('renderPlates = () => {};');
    const today = a.get('todayStr')();
    const meal = i => ({ id: 'm' + i, cal: 400, p: 30, c: 40, f: 12, time: '12:00', name: 'Meal ' + i });

    a.get('renderDashboard')([meal(1)], { cal: 2000, p: 120, c: 200, f: 60 }, today);
    assert.equal(els.mealCountDisplay.textContent, 'Logged 1 meal today');

    a.get('renderDashboard')([meal(1), meal(2)], { cal: 2000, p: 120, c: 200, f: 60 }, today);
    assert.equal(els.mealCountDisplay.textContent, 'Logged 2 meals today');

    a.get('renderDashboard')([], { cal: 2000, p: 120, c: 200, f: 60 }, today);
    assert.equal(els.mealCountDisplay.textContent, 'Logged 0 meals today');
  });
});

describe('Golden-5 Part 2 — Craft, A11y, Combobox WAI-ARIA 1.2, WIG & CJK regressions', () => {
  test('Combobox renders canonical data-scope/id/tabindex and handles Arrow/Home/End/Tab with aria-activedescendant', () => {
    const { app: a, body, mkEl } = makePhase1Dom({ storage: { nutrilens_lang_v1: 'zh' } });
    const inp = mkEl('input', { id: 'resFoodSearch', attrs: { 'data-food-search': 'analysis', 'aria-expanded': 'false' } });
    const box = mkEl('div', { id: 'resFoodResults', classes: ['hidden'] });
    const empty = mkEl('div', { id: 'resFoodEmpty', classes: ['hidden'] });
    body.append(inp, box, empty);

    a.get('renderFoodSearchResults')('analysis', '雞');
    assert.match(box.innerHTML, /id="food-opt-analysis-0"\s+tabindex="-1"\s+aria-selected="false"\s+data-action="pick-food-row"\s+data-scope="analysis"/);
    assert.equal(inp.getAttribute('aria-expanded'), 'true');
    assert.equal(inp.getAttribute('aria-activedescendant'), null);

    // Hydrate rendered option elements so querySelectorAll('[role="option"]') and box.contains() work in mock DOM
    const opts = [0, 1, 2].map(i => mkEl('button', {
      id: `food-opt-analysis-${i}`,
      attrs: { role: 'option', tabindex: '-1', 'aria-selected': 'false', 'data-scope': 'analysis' }
    }));
    opts.forEach(o => box.append(o));
    box.contains = n => n === box || opts.includes(n);
    let focused = null;
    opts.forEach(o => { o.focus = () => { focused = o; }; });

    let prevented = false;
    const mkEvt = (key, target) => {
      prevented = false;
      return { key, target, preventDefault() { prevented = true; } };
    };

    a.get('handleFoodSearchKeydown')(mkEvt('ArrowDown', inp));
    assert.equal(prevented, true);
    assert.equal(focused, opts[0]);
    assert.equal(inp.getAttribute('aria-activedescendant'), 'food-opt-analysis-0');
    assert.equal(opts[0].getAttribute('aria-selected'), 'true');

    a.get('handleFoodSearchKeydown')(mkEvt('End', opts[0]));
    assert.equal(prevented, true);
    assert.equal(focused, opts[2]);
    assert.equal(inp.getAttribute('aria-activedescendant'), 'food-opt-analysis-2');
    assert.equal(opts[0].getAttribute('aria-selected'), 'false');
    assert.equal(opts[2].getAttribute('aria-selected'), 'true');

    a.get('handleFoodSearchKeydown')(mkEvt('Home', opts[2]));
    assert.equal(focused, opts[0]);
    assert.equal(inp.getAttribute('aria-activedescendant'), 'food-opt-analysis-0');

    // Tab closes listbox WITHOUT preventing default focus movement
    a.get('handleFoodSearchKeydown')(mkEvt('Tab', opts[0]));
    assert.equal(prevented, false, 'Tab must not call preventDefault()');
    assert.equal(box.classList.contains('hidden'), true, 'Tab must close listbox');
    assert.equal(inp.getAttribute('aria-expanded'), 'false');
    assert.equal(inp.getAttribute('aria-activedescendant'), null);
  });

  test('Onboarding Step 2 radio fieldsets, CSS light select/focus clearance, and HTML live status/scroll guards', () => {
    const srcDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
    const css = fs.readFileSync(path.join(srcDir, 'css', 'app.css'), 'utf8');
    const html = fs.readFileSync(path.join(srcDir, 'index.html'), 'utf8');

    assert.match(css, /scroll-padding-top:\s*4\.5rem/);
    assert.match(css, /#main\s*\{\s*scroll-margin-top:\s*4\.5rem;\s*\}/);
    assert.match(css, /html:not\(\.dark\)\s+\.select-themed\s+option/);
    assert.doesNotMatch(css, /\bonly\s+light\b/i);
    assert.match(css, /input\[type="checkbox"\],\s*input\[type="radio"\]/);

    assert.match(html, /id="apiVerifyStatus"[^>]*role="status"[^>]*aria-live="polite"/);
    assert.match(html, /id="shareBusy"[^>]*role="status"[^>]*aria-live="polite"/);
    assert.match(html, /id="calcLowCarbWarn"[^>]*role="status"/);
    assert.match(html, /id="resFoodResults"[\s\S]*?overscroll-contain/);
    assert.match(html, /id="editFoodResults"[\s\S]*?overscroll-contain/);
    assert.match(html, /scroll-pt-20/);
    assert.match(html, /scroll-pb-24/);

    const a = loadApp();
    const views = a.get('OB_STEP_VIEWS');
    const step1 = views[1]();
    assert.match(step1, /placeholder="AIzaSy…"/);
    const step2 = views[2]();
    assert.equal((step2.match(/<fieldset\b/g) || []).length, 4, 'Onboarding Step 2 must wrap 4 radio groups in fieldsets');
    assert.equal((step2.match(/<legend\b/g) || []).length, 4);
    assert.match(step2, /−10%/);
    assert.match(step2, /−15%/);
    assert.match(step2, /−20%/);
  });
});
