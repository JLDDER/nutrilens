/**
 * Unit tests for src/js/chart.js (zero-dependency inline SVG weight trend chart).
 * Run from repo root: node --test src/tests/chart.test.mjs
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadApp, plain } from './load.mjs';

const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const app = loadApp();
const fn = name => app.get(name);

/** Generates n consecutive daily weight entries starting from a base date. */
function makeWeights(weights, startDate = '2026-01-01') {
  const shiftDate = fn('shiftDate');
  return weights.map((weight, i) => ({ date: shiftDate(startDate, i), weight }));
}

/** Parses an SVG path of the form "M x y C x1 y1 x2 y2 x y ..." into cubic segments. */
function parseCubicSegments(d) {
  const nums = d.match(/-?\d+(?:\.\d+)?/g)?.map(Number) || [];
  assert.ok(d.startsWith('M '), `expected path to start with M, got: ${d.slice(0, 30)}`);
  assert.equal((nums.length - 2) % 6, 0, `unexpected coordinate count in path: ${nums.length}`);
  const segs = [];
  let x0 = nums[0], y0 = nums[1];
  for (let i = 2; i < nums.length; i += 6) {
    const [c1x, c1y, c2x, c2y, x1, y1] = nums.slice(i, i + 6);
    segs.push({ x0, y0, c1x, c1y, c2x, c2y, x1, y1 });
    x0 = x1; y0 = y1;
  }
  return segs;
}

/** Evaluates a 1D cubic Bezier at t in [0, 1]. */
const cubicAt = (p0, p1, p2, p3, t) => {
  const u = 1 - t;
  return u * u * u * p0 + 3 * u * u * t * p1 + 3 * u * t * t * p2 + t * t * t * p3;
};

/** Asserts every segment of a monotone cubic path never overshoots its endpoints in Y. */
function assertNoOvershoot(d) {
  const segs = parseCubicSegments(d);
  assert.ok(segs.length > 0, 'expected at least one cubic segment');
  for (const s of segs) {
    const lo = Math.min(s.y0, s.y1) - 0.02;
    const hi = Math.max(s.y0, s.y1) + 0.02;
    assert.ok(s.c1y >= lo && s.c1y <= hi, `c1y ${s.c1y} overshot [${lo}, ${hi}]`);
    assert.ok(s.c2y >= lo && s.c2y <= hi, `c2y ${s.c2y} overshot [${lo}, ${hi}]`);
    for (let k = 1; k < 20; k++) {
      const y = cubicAt(s.y0, s.c1y, s.c2y, s.y1, k / 20);
      assert.ok(y >= lo && y <= hi, `curve y=${y} at t=${k / 20} overshot [${lo}, ${hi}]`);
    }
  }
}

describe('inline SVG weight chart: pure helpers & degenerate edges', () => {
  test('chartsAvailable() returns true without Chart.js CDN global', () => {
    assert.equal(app.run('typeof Chart'), 'undefined');
    assert.equal(fn('chartsAvailable')(), true);
  });

  test('monotonePath handles 0, 1, and step-function points without overshoot', () => {
    const monotonePath = fn('monotonePath');
    assert.equal(monotonePath([]), '');
    assert.equal(monotonePath([{ x: 50, y: 80 }]), '');
    const d = monotonePath([
      { x: 0, y: 100 }, { x: 40, y: 100 }, { x: 80, y: 20 }, { x: 120, y: 20 }, { x: 160, y: 90 }
    ]);
    assert.doesNotMatch(d, /NaN|Infinity/);
    assertNoOvershoot(d);
    const segs = parseCubicSegments(d);
    // Flat segments stay completely flat
    assert.equal(segs[0].c1y, 100);
    assert.equal(segs[0].c2y, 100);
    assert.equal(segs[2].c1y, 20);
    assert.equal(segs[2].c2y, 20);
  });

  test('0 entries: returns clean empty state SVG with message and no paths or NaN', () => {
    const res = plain(fn('buildWeightChartSvg')([], 14, { daily: '每日晨起體重', ma: '7 日移動平均線 (MA)', empty: '尚無資料' }));
    assert.equal(res.empty, true);
    assert.deepEqual(res.points, []);
    assert.match(res.svg, /^<svg\b[\s\S]*<\/svg>$/);
    assert.ok(res.svg.includes('尚無資料'), 'empty SVG should display empty message');
    assert.doesNotMatch(res.svg, /<path\b/);
    assert.doesNotMatch(res.svg, /NaN|Infinity/);
  });

  test('1 entry: renders single point without broken path or NaN', () => {
    const res = plain(fn('buildWeightChartSvg')(makeWeights([72.4]), 14));
    assert.equal(res.empty, false);
    assert.equal(res.points.length, 1);
    assert.equal(res.points[0].weight, 72.4);
    assert.equal(res.points[0].ma, 72.4);
    assert.ok(Number.isFinite(res.points[0].x) && Number.isFinite(res.points[0].y));
    assert.equal(res.yDomain.min, 71.9);
    assert.equal(res.yDomain.max, 72.9);
    assert.match(res.svg, /<circle\b[^>]*class="wc-dot"/);
    assert.doesNotMatch(res.svg, /<path\b/);
    assert.doesNotMatch(res.svg, /NaN|Infinity/);
  });

  test('5 identical entries (72.0): min === max expands ±0.5 kg with zero NaN and flat path', () => {
    const res = plain(fn('buildWeightChartSvg')(makeWeights([72.0, 72.0, 72.0, 72.0, 72.0]), 14));
    assert.equal(res.empty, false);
    assert.equal(res.points.length, 5);
    assert.equal(res.yDomain.min, 71.5);
    assert.equal(res.yDomain.max, 72.5);
    assert.deepEqual(res.yTicks.map(t => t.label), ['71.5 kg', '72.0 kg', '72.5 kg']);
    assert.doesNotMatch(res.svg, /NaN|Infinity/);
    const ys = new Set(res.points.map(p => p.y));
    assert.equal(ys.size, 1, 'identical weights must share identical Y coordinate');
    for (let i = 1; i < res.points.length; i++) {
      assert.ok(res.points[i].x > res.points[i - 1].x, 'X coordinates must strictly increase');
    }
    assertNoOvershoot(res.dailyPath);
    assertNoOvershoot(res.maPath);
  });

  test('14 entries: smooth monotone spline, dashed EWMA trend, 0.1 kg Y ticks, full-history EWMA before slice', () => {
    const full = makeWeights([
      73.5, 73.4, 73.2, 73.0, 72.8, 72.6,
      72.0, 72.0, 72.0, 72.8, 72.8, 72.4, 72.3, 72.1, 72.1, 72.1, 71.8, 71.9, 71.7, 71.6
    ], '2026-09-25');
    const expectedTrend = plain(fn('ewmaWeightTrend')(full, 7));
    const res = plain(fn('buildWeightChartSvg')(full, 14, { daily: '每日晨起體重', ma: '體重趨勢線 (EWMA)' }));

    assert.equal(res.empty, false);
    assert.equal(res.points.length, 14);
    assert.doesNotMatch(res.svg, /NaN|Infinity/);
    // First sliced point's EWMA trend must come from full history (index 6), not restarted from slice index 0
    assert.equal(res.points[0].ma, expectedTrend[6].trend);
    assert.equal(res.points[0].trend, expectedTrend[6].trend);
    assert.equal(res.points[13].ma, expectedTrend[19].trend);

    // Smooth monotone cubic paths with zero overshoot
    assertNoOvershoot(res.dailyPath);
    assertNoOvershoot(res.maPath);
    assert.match(res.svg, /<path\b[^>]*class="wc-daily-line"[^>]*d="M /);
    assert.match(res.svg, /<path\b[^>]*class="wc-ma-line"[^>]*stroke-dasharray="4 4"/);
    assert.match(res.svg, /tabindex="0"/);

    // Legend labels present
    assert.ok(res.svg.includes('每日晨起體重'));
    assert.ok(res.svg.includes('體重趨勢線 (EWMA)'));

    // Y ticks: exact 0.1 kg precision, unique, strictly ascending
    assert.ok(res.yTicks.length >= 3 && res.yTicks.length <= 7, `unexpected tick count: ${res.yTicks.length}`);
    const labels = res.yTicks.map(t => t.label);
    assert.equal(new Set(labels).size, labels.length, 'Y tick labels must never duplicate');
    for (let i = 0; i < res.yTicks.length; i++) {
      assert.match(res.yTicks[i].label, /^\d+\.\d kg$/);
      if (i > 0) {
        const diffTenths = Math.round((res.yTicks[i].value - res.yTicks[i - 1].value) * 10);
        assert.ok(diffTenths >= 1, 'Y ticks must increase by at least 0.1 kg');
      }
    }
  });

  test('true-calendar X axis spaces irregular date gaps proportionally and handles calendar ranges cleanly', () => {
    const gapped = [
      { date: '2026-10-01', weight: 74.0 },
      { date: '2026-10-02', weight: 73.8 },
      { date: '2026-10-11', weight: 73.1 }
    ];
    const res = plain(fn('buildWeightChartSvg')(gapped, 'all'));
    assert.equal(res.points.length, 3);
    const gap1 = res.points[1].x - res.points[0].x;
    const gap2 = res.points[2].x - res.points[1].x;
    assert.ok(gap1 > 0 && gap2 > 0);
    // Day 0 -> Day 1 (1d) vs Day 1 -> Day 10 (9d): ratio must be 9.0
    assert.ok(Math.abs(gap2 / gap1 - 9) < 0.05, `expected 9:1 calendar X spacing, got ${(gap2 / gap1).toFixed(2)}`);

    // Calendar-day range slicing: 14-day window from 2026-11-30 keeps dates >= 2026-11-17
    const sparse = [
      { date: '2026-08-01', weight: 78.0 },
      { date: '2026-10-20', weight: 75.5 },
      { date: '2026-11-17', weight: 74.0 },
      { date: '2026-11-25', weight: 73.6 },
      { date: '2026-11-30', weight: 73.2 }
    ];
    assert.equal(plain(fn('buildWeightChartSvg')(sparse, 14)).points.length, 3);
    assert.equal(plain(fn('buildWeightChartSvg')(sparse, 30)).points.length, 3);
    assert.equal(plain(fn('buildWeightChartSvg')(sparse, 90)).points.length, 4);
    assert.equal(plain(fn('buildWeightChartSvg')(sparse, 'all')).points.length, 5);
    assert.equal(plain(fn('buildWeightChartSvg')(sparse, 0)).points.length, 5);

    // Same-date zero-span entries never produce NaN/Infinity
    const sameDay = [{ date: '2026-11-01', weight: 72.0 }, { date: '2026-11-01', weight: 72.4 }];
    const zeroSpan = plain(fn('buildWeightChartSvg')(sameDay, 14));
    assert.doesNotMatch(zeroSpan.svg, /NaN|Infinity/);
    assert.equal(zeroSpan.points[0].x, zeroSpan.points[1].x);
  });

  test('target weight line draws dashed reference when close (±15 kg) and edge indicator when distant without squashing Y axis', () => {
    const list = makeWeights([73.2, 73.0, 72.8, 72.9, 72.5, 72.3], '2026-11-01');
    const near = plain(fn('buildWeightChartSvg')(list, 14, { target: '目標' }, { targetWeight: 70.0 }));
    assert.equal(near.targetLine.inRange, true);
    assert.equal(near.targetLine.value, 70.0);
    assert.ok(near.yDomain.min <= 70.0 && near.yDomain.max >= 73.2);
    assert.match(near.svg, /class="wc-target-line"[^>]*stroke-dasharray="6 4"/);
    assert.match(near.svg, /class="wc-target-label"[^>]*>目標 70\.0 kg</);

    // Distant target (-40 kg) must NOT pull yDomain down to 32 kg and must render edge note instead
    const far = plain(fn('buildWeightChartSvg')(list, 14, { target: '目標' }, { targetWeight: 32.0 }));
    assert.equal(far.targetLine.inRange, false);
    assert.equal(far.targetLine.value, 32.0);
    assert.ok(far.yDomain.min >= 71.0, `distant target squashed Y axis: min=${far.yDomain.min}`);
    assert.doesNotMatch(far.svg, /class="wc-target-line"/);
    assert.match(far.svg, /class="wc-target-note"[^>]*>↓ 目標 32\.0 kg</);
  });

  test('180 entries: X-axis labels thin automatically without overlap and include start/end dates', () => {
    const list180 = makeWeights(
      Array.from({ length: 180 }, (_, i) => Number((75 - i * 0.03 + Math.sin(i / 5) * 0.4).toFixed(1))),
      '2026-01-01'
    );
    const res = plain(fn('buildWeightChartSvg')(list180, 0));
    assert.equal(res.empty, false);
    assert.equal(res.points.length, 180);
    assert.doesNotMatch(res.svg, /NaN|Infinity/);
    assert.ok(res.xLabels.length >= 2 && res.xLabels.length <= 12, `expected thinned X labels, got ${res.xLabels.length}`);
    assert.equal(res.xLabels[0].index, 0);
    assert.equal(res.xLabels.at(-1).index, 179);
    for (let i = 1; i < res.xLabels.length; i++) {
      const gap = res.xLabels[i].x - res.xLabels[i - 1].x;
      assert.ok(gap >= 60, `X labels ${i - 1} and ${i} too close: ${gap.toFixed(1)}px`);
    }

    // Mobile width (~318px container inside 390px viewport) with 6 demo entries must not crowd the last two dates
    const mobile6 = plain(fn('buildWeightChartSvg')(makeWeights([73.5, 73.1, 72.8, 72.5, 72.2, 72.0], '2026-11-26'), 14, {}, { width: 318, height: 224 }));
    assert.equal(mobile6.xLabels[0].index, 0);
    assert.equal(mobile6.xLabels.at(-1).index, 5);
    for (let i = 1; i < mobile6.xLabels.length; i++) {
      const gap = mobile6.xLabels[i].x - mobile6.xLabels[i - 1].x;
      assert.ok(gap >= 60, `mobile X labels ${i - 1} and ${i} too close: ${gap.toFixed(1)}px`);
    }
  });
});

describe('inline SVG weight chart: DOM interactivity & markup checks', () => {
  test('renderWeightChart wires keyboard ArrowLeft/ArrowRight/Escape and updates tooltip', () => {
    const makeEl = (tag = 'div') => {
      const listeners = new Map();
      const attrs = new Map();
      const classes = new Set();
      return {
        tagName: tag.toUpperCase(),
        style: {},
        textContent: '',
        innerHTML: '',
        clientWidth: 560,
        clientHeight: 224,
        offsetWidth: 160,
        offsetHeight: 68,
        classList: {
          add: (...c) => c.forEach(x => classes.add(x)),
          remove: (...c) => c.forEach(x => classes.delete(x)),
          toggle: (c, f) => (f === undefined ? (classes.has(c) ? classes.delete(c) : classes.add(c)) : (f ? classes.add(c) : classes.delete(c))),
          contains: c => classes.has(c)
        },
        setAttribute: (k, v) => attrs.set(k, String(v)),
        getAttribute: k => attrs.get(k) ?? null,
        addEventListener: (ev, h) => { listeners.set(ev, [...(listeners.get(ev) || []), h]); },
        removeEventListener: (ev, h) => { listeners.set(ev, (listeners.get(ev) || []).filter(x => x !== h)); },
        dispatch(ev, payload = {}) {
          const e = { preventDefault() {}, ...payload };
          for (const h of listeners.get(ev) || []) h(e);
        },
        getBoundingClientRect: () => ({ left: 0, top: 0, width: 560, height: 224 })
      };
    };

    const svgEl = makeEl('svg');
    const crosshairEl = makeEl('line');
    const dotEl = makeEl('circle');
    const maDotEl = makeEl('circle');
    const tipEl = makeEl('div');
    tipEl.classList.add('hidden');
    const liveEl = makeEl('div');
    const host = makeEl('div');
    host.querySelector = sel => ({
      'svg': svgEl,
      '.wc-crosshair': crosshairEl,
      '.wc-active-dot': dotEl,
      '.wc-active-ma': maDotEl,
      '.wc-tooltip': tipEl,
      '.wc-live': liveEl
    })[sel] || null;

    const doc = {
      addEventListener() {}, removeEventListener() {},
      documentElement: { classList: { contains: () => false, add() {}, remove() {}, toggle() {} }, lang: 'zh-Hant' },
      querySelector: sel => (sel === '#weightHistoryChart' ? host : null),
      querySelectorAll: () => [],
      getElementById: id => (id === 'weightHistoryChart' ? host : null),
      createElement: makeEl,
      hidden: false, title: ''
    };
    const a = loadApp({ globals: { document: doc } });
    const list = [
      { date: '2026-10-01', weight: 72.5 },
      { date: '2026-10-02', weight: 72.1 },
      { date: '2026-10-03', weight: 71.8 }
    ];
    a.get('renderWeightChart')(list);

    assert.match(host.innerHTML, /<svg\b/);
    assert.ok(tipEl.classList.contains('hidden'), 'tooltip starts hidden');

    // Focus highlights latest point (index 2: 2026-10-03, 71.8 kg)
    svgEl.dispatch('focus');
    assert.equal(tipEl.classList.contains('hidden'), false);
    assert.ok(tipEl.innerHTML.includes('2026-10-03'));
    assert.ok(tipEl.innerHTML.includes('71.8 kg'));
    assert.ok(liveEl.textContent.includes('2026-10-03'));

    // ArrowLeft moves to index 1 (2026-10-02, 72.1 kg)
    svgEl.dispatch('keydown', { key: 'ArrowLeft' });
    assert.ok(tipEl.innerHTML.includes('2026-10-02'));
    assert.ok(tipEl.innerHTML.includes('72.1 kg'));

    // ArrowRight moves back to index 2 (2026-10-03, 71.8 kg)
    svgEl.dispatch('keydown', { key: 'ArrowRight' });
    assert.ok(tipEl.innerHTML.includes('2026-10-03'));

    // Home jumps to index 0 (2026-10-01, 72.5 kg)
    svgEl.dispatch('keydown', { key: 'Home' });
    assert.ok(tipEl.innerHTML.includes('2026-10-01'));
    assert.ok(tipEl.innerHTML.includes('72.5 kg'));

    // Pointer interaction near right edge selects latest point
    svgEl.dispatch('pointerdown', { clientX: 540, pointerType: 'touch' });
    assert.ok(tipEl.innerHTML.includes('2026-10-03'));

    // Escape hides tooltip and crosshair
    svgEl.dispatch('keydown', { key: 'Escape' });
    assert.equal(tipEl.classList.contains('hidden'), true);
    assert.equal(crosshairEl.style.display, 'none');
  });

  test('src/index.html removes Chart.js CDN, uses div#weightHistoryChart, and loads js/chart.js', () => {
    const html = fs.readFileSync(path.join(SRC, 'index.html'), 'utf8');
    assert.doesNotMatch(html, /cdnjs\.cloudflare\.com/i);
    assert.doesNotMatch(html, /chart\.umd\.js/i);
    assert.doesNotMatch(html, /<canvas\b[^>]*id="weightHistoryChart"/);
    assert.match(html, /<div\b[^>]*id="weightHistoryChart"[^>]*class="w-full h-56 relative"/);
    assert.match(html, /<script src="js\/chart\.js"><\/script>/);
  });
});
