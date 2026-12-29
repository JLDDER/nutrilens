/**
 * Shared DOM, classList, numeric-tolerance, and mock-item helpers for NutriLens Node test suites.
 * Keeps test files concise without introducing third-party DOM dependencies.
 */
import assert from 'node:assert/strict';
import { loadApp } from './load.mjs';

/** Minimal classList shim matching add/remove/toggle/replace/contains semantics. */
export function makeClassList(initial = []) {
  const set = new Set(initial);
  return {
    add: (...cls) => cls.forEach(c => set.add(c)),
    remove: (...cls) => cls.forEach(c => set.delete(c)),
    toggle(c, force) {
      if (force === undefined) return set.has(c) ? (set.delete(c), false) : (set.add(c), true);
      if (force) { set.add(c); return true; }
      set.delete(c);
      return false;
    },
    replace(a, b) { set.delete(a); set.add(b); },
    contains: c => set.has(c),
    toString: () => [...set].join(' ')
  };
}

/** Minimal Element stub supporting classList, attributes, dataset, value, innerHTML, and focus. */
export function makeStubEl(extra = {}) {
  const attrs = new Map();
  const classList = makeClassList(extra.classes || []);
  const el = {
    id: '',
    value: '',
    checked: false,
    disabled: false,
    textContent: '',
    innerHTML: '',
    className: '',
    src: '',
    alt: '',
    dataset: {},
    style: {},
    classList,
    setAttribute(k, v) { attrs.set(k, String(v)); },
    getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
    removeAttribute(k) { attrs.delete(k); },
    hasAttribute(k) { return attrs.has(k); },
    focus() {},
    blur() {},
    click() {},
    scrollIntoView() {},
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener() {},
    removeEventListener() {},
    ...extra
  };
  delete el.classes;
  return el;
}

/** Minimal Document stub backed by a map or plain object of CSS selector -> Element stubs. */
export function makeStubDoc(elMap = {}, { lang = 'zh-Hant', hidden = false } = {}) {
  const get = sel => (elMap instanceof Map ? elMap.get(sel) : elMap[sel]) || null;
  return {
    hidden,
    visibilityState: hidden ? 'hidden' : 'visible',
    title: '',
    body: { style: {} },
    documentElement: { classList: makeClassList(), lang },
    addEventListener() {},
    removeEventListener() {},
    querySelector: sel => get(sel),
    querySelectorAll: () => [],
    getElementById: id => get('#' + id),
    createElement: () => makeStubEl()
  };
}

/** Tolerance assertion helper for floating-point nutrition calculations. */
export const near = (actual, expected, tol, msg) => assert.ok(
  Math.abs(actual - expected) <= tol,
  `${msg ?? ''} expected ${expected} ± ${tol}, got ${actual}`
);

/** Main-analysis item factory with sensible defaults for combinePrecise tests. */
export const rawItem = over => ({
  name: '品項', fromLabel: false, published: false, foodKey: '', method: 'plain', foodType: 'meat', portionText: '',
  weightLow: 90, weight: 100, weightHigh: 110, proteinPer100g: 20, carbsPer100g: 0, fatPer100g: 5,
  ...over
});

/** Interactive DOM tree + querySelector/dispatch harness used across domain/ui/editor/capture tests. */
export function makePhase1Dom({ storage = {}, globals = {} } = {}) {
  const matchesSel = (el, sel) => {
    if (!el || !sel) return false;
    if (sel.includes(',')) return sel.split(',').some(s => matchesSel(el, s.trim()));
    const wantChecked = sel.endsWith(':checked');
    const base = wantChecked ? sel.slice(0, -8) : sel;
    if (wantChecked && !el.checked) return false;
    const m = base.match(/^([a-z0-9]*)((?:[#.][^#.[\s]+|\[[^\]]+\])*)$/i);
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
    const el = {
      tagName: tag.toUpperCase(),
      id: opts.id || '',
      name: opts.name ?? opts.attrs?.name ?? '',
      type: opts.type || '',
      value: opts.value ?? '',
      checked: Boolean(opts.checked),
      disabled: Boolean(opts.disabled),
      textContent: opts.textContent ?? '',
      innerHTML: opts.innerHTML ?? '',
      placeholder: '',
      className: '',
      style: { setProperty(k, v) { this[k] = v; } },
      dataset: { ...(opts.dataset || {}) },
      children: [],
      parentNode: null,
      classList: {
        add: (...cs) => cs.forEach(c => classes.add(c)),
        remove: (...cs) => cs.forEach(c => classes.delete(c)),
        toggle: (c, f) => (f === undefined ? (classes.has(c) ? (classes.delete(c), false) : (classes.add(c), true))
          : (f ? (classes.add(c), true) : (classes.delete(c), false))),
        contains: c => classes.has(c)
      },
      setAttribute(k, v) { attrs.set(k, String(v)); if (k === 'id') el.id = String(v); if (k === 'name') el.name = String(v); },
      getAttribute(k) {
        if (k === 'id') return el.id || null;
        if (k.startsWith('data-')) {
          const dk = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
          if (el.dataset[dk] !== undefined) return String(el.dataset[dk]);
        }
        return attrs.has(k) ? attrs.get(k) : null;
      },
      removeAttribute(k) { attrs.delete(k); },
      scrollIntoView() {},
      querySelector: sel => walk(el).find(n => matchesSel(n, sel)) || null,
      querySelectorAll: sel => walk(el).filter(n => matchesSel(n, sel)),
      append(...nodes) {
        for (const n of nodes) { if (n && typeof n === 'object') { n.parentNode = el; el.children.push(n); } }
        return el;
      }
    };
    for (const [k, v] of Object.entries(opts.attrs || {})) el.setAttribute(k, v);
    return el;
  }
  const walk = (root, out = []) => { for (const c of root.children) { out.push(c); walk(c, out); } return out; };
  const body = mkEl('body');
  const listeners = {};
  const doc = {
    body, documentElement: mkEl('html'), activeElement: null, hidden: false, title: 'NutriLens AI',
    querySelector: sel => walk(body).find(el => matchesSel(el, sel)) || null,
    querySelectorAll: sel => walk(body).filter(el => matchesSel(el, sel)),
    getElementById: id => walk(body).find(el => el.id === id) || null,
    createElement: tag => mkEl(tag),
    addEventListener(ev, fn) { (listeners[ev] ||= []).push(fn); },
    removeEventListener() {}
  };
  const dispatch = (ev, target) => (listeners[ev] || []).forEach(fn => fn({ target, preventDefault() {} }));
  const app = loadApp({
    storage,
    globals: { document: doc, window: { scrollY: 0, scrollTo() {}, addEventListener() {} }, ...globals }
  });
  return { app, doc, body, mkEl, dispatch };
}
