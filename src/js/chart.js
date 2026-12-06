'use strict';
/* =====================================================================
 * NutriLens AI — inline SVG weight trend chart (loaded after app.js)
 * ---------------------------------------------------------------------
 * Zero external dependencies: Fritsch-Carlson monotone cubic spline,
 * 7-day moving average, CSS-variable light/dark theming, and mouse /
 * touch / keyboard crosshair & tooltip inspection.
 * ===================================================================== */

const chartsAvailable = () => true;

const CHART_PAD = { top: 32, right: 16, bottom: 26, left: 64 };
const svgNum = v => Number(v.toFixed(2));
const estTextW = str => [...String(str)].reduce((w, ch) => w + (ch.charCodeAt(0) > 255 ? 12 : 7), 0);

/**
 * Fritsch-Carlson monotone cubic Hermite spline path (`M ... C ...`).
 * Guarantees no overshoot between data points and keeps equal consecutive values flat.
 */
function monotonePath(pts) {
  const n = pts?.length || 0;
  if (n < 2) return '';
  const dx = new Array(n - 1), delta = new Array(n - 1), m = new Array(n);
  for (let i = 0; i < n - 1; i++) {
    dx[i] = pts[i + 1].x - pts[i].x;
    delta[i] = dx[i] === 0 ? 0 : (pts[i + 1].y - pts[i].y) / dx[i];
  }
  m[0] = delta[0];
  m[n - 1] = delta[n - 2];
  for (let i = 1; i < n - 1; i++) {
    if (delta[i - 1] * delta[i] <= 0) {
      m[i] = 0;
    } else {
      const w1 = 2 * dx[i] + dx[i - 1], w2 = dx[i] + 2 * dx[i - 1];
      m[i] = (w1 + w2) / (w1 / delta[i - 1] + w2 / delta[i]);
    }
  }
  for (let i = 0; i < n - 1; i++) {
    if (Math.abs(delta[i]) < 1e-12) {
      m[i] = 0; m[i + 1] = 0;
    } else {
      let a = m[i] / delta[i], b = m[i + 1] / delta[i];
      if (a < 0) { m[i] = 0; a = 0; }
      if (b < 0) { m[i + 1] = 0; b = 0; }
      const h = Math.hypot(a, b);
      if (h > 3) { const s = 3 / h; m[i] = s * a * delta[i]; m[i + 1] = s * b * delta[i]; }
    }
  }
  let d = `M ${svgNum(pts[0].x)} ${svgNum(pts[0].y)}`;
  for (let i = 0; i < n - 1; i++) {
    const step = dx[i] / 3;
    const c1x = svgNum(pts[i].x + step), c1y = svgNum(pts[i].y + m[i] * step);
    const c2x = svgNum(pts[i + 1].x - step), c2y = svgNum(pts[i + 1].y - m[i + 1] * step);
    d += ` C ${c1x} ${c1y} ${c2x} ${c2y} ${svgNum(pts[i + 1].x)} ${svgNum(pts[i + 1].y)}`;
  }
  return d;
}

/**
 * Computes nice Y-axis bounds and ticks in exact integer tenths (0.1 kg steps).
 * Degenerate constant series (`min === max`) expand symmetrically by ±0.5 kg.
 */
function computeWeightYScale(values) {
  const rawMin = Math.min(...values), rawMax = Math.max(...values);
  if (rawMax - rawMin < 1e-9) {
    const c = Math.round(rawMin * 10);
    return { min: (c - 5) / 10, max: (c + 5) / 10, ticks: [(c - 5) / 10, c / 10, (c + 5) / 10] };
  }
  const minT = Math.floor(Number((rawMin * 10).toFixed(6)));
  const maxT = Math.ceil(Number((rawMax * 10).toFixed(6)));
  const candidates = [1, 2, 5, 10, 20, 50, 100, 200, 500];
  let stepT = candidates.find(s => Math.ceil(maxT / s) - Math.floor(minT / s) <= 5);
  if (!stepT) {
    const rough = Math.max(1, (maxT - minT) / 5);
    const mag = Math.pow(10, Math.floor(Math.log10(rough)));
    stepT = ([1, 2, 5, 10].find(k => k * mag >= rough) || 10) * mag;
  }
  let loT = Math.floor(minT / stepT) * stepT;
  let hiT = Math.ceil(maxT / stepT) * stepT;
  if ((hiT - loT) / stepT < 2) { loT -= stepT; hiT += stepT; }
  const ticks = [];
  for (let v = loT; v <= hiT; v += stepT) ticks.push(v / 10);
  return { min: loT / 10, max: hiT / 10, ticks };
}

/** Selects non-overlapping X-axis label indices, always keeping first and last entries. */
function pickXLabelIndices(n, plotW, minGap = 58) {
  if (n <= 0) return [];
  if (n === 1) return [0];
  const maxLabels = Math.max(2, Math.floor(plotW / minGap) + 1);
  if (n <= maxLabels) return Array.from({ length: n }, (_, i) => i);
  const stride = Math.ceil((n - 1) / (maxLabels - 1));
  const out = [];
  for (let i = 0; i < n - 1; i += stride) out.push(i);
  const pxPerIdx = plotW / (n - 1);
  if (out.length > 1 && (n - 1 - out.at(-1)) * pxPerIdx < minGap * 0.75) out.pop();
  out.push(n - 1);
  return out;
}

/**
 * Pure SVG builder for the weight trend chart.
 * Returns `{ svg, points, empty, yTicks, xLabels, yDomain, dailyPath, maPath, width, height }`.
 */
function buildWeightChartSvg(list, range = 0, labels = {}, opts = {}) {
  const W = Math.max(260, Math.round(opts.width || 560));
  const H = Math.max(160, Math.round(opts.height || 224));
  const pad = CHART_PAD;
  const lbl = {
    daily: labels?.daily ?? t('chartDaily'),
    ma: labels?.ma ?? t('chartMA'),
    empty: labels?.empty ?? t('noData'),
    ariaLabel: labels?.ariaLabel ?? t('weightSecTitle')
  };
  const clean = (Array.isArray(list) ? list : [])
    .filter(w => w && typeof w.date === 'string' && Number.isFinite(Number(w.weight)))
    .map(w => ({ date: w.date, weight: Number(w.weight) }));

  const maAll = movingAverage(clean, 7);                     // compute on the full list before slicing
  const n = range > 0 ? range : clean.length;
  const view = clean.slice(-n), maView = maAll.slice(-n);

  if (!view.length) {
    const svg = `<svg class="wc-svg w-full h-full block" viewBox="0 0 ${W} ${H}" role="img"`
      + ` aria-label="${esc(lbl.ariaLabel)}">`
      + `<text class="wc-empty" x="${svgNum(W / 2)}" y="${svgNum(H / 2)}" text-anchor="middle"`
      + ` dominant-baseline="middle">${esc(lbl.empty)}</text></svg>`;
    return { svg, points: [], empty: true, yTicks: [], xLabels: [], yDomain: null, dailyPath: '', maPath: '', width: W, height: H };
  }

  const plotW = W - pad.left - pad.right;
  const plotH = H - pad.top - pad.bottom;
  const scale = computeWeightYScale([...view.map(w => w.weight), ...maView]);
  const span = scale.max - scale.min;
  const xAt = i => (view.length === 1 ? pad.left + plotW / 2 : pad.left + (i / (view.length - 1)) * plotW);
  const yAt = v => pad.top + ((scale.max - v) / span) * plotH;

  const points = view.map((w, i) => ({
    index: i, date: w.date, shortDate: w.date.slice(5), weight: w.weight, ma: maView[i],
    x: svgNum(xAt(i)), y: svgNum(yAt(w.weight)), maY: svgNum(yAt(maView[i]))
  }));
  const yTicks = scale.ticks.map(v => ({ value: v, label: kg1(v), y: svgNum(yAt(v)) }));
  const xLabels = pickXLabelIndices(view.length, plotW).map(idx => ({
    index: idx, date: view[idx].date, label: view[idx].date.slice(5), x: points[idx].x
  }));

  const dailyPath = monotonePath(points.map(p => ({ x: p.x, y: p.y })));
  const maPath = monotonePath(points.map(p => ({ x: p.x, y: p.maY })));

  // Top legend centered within SVG width
  const item1W = 24 + estTextW(lbl.daily), item2W = 24 + estTextW(lbl.ma), gap = 16;
  const x1 = Math.max(8, Math.round((W - (item1W + gap + item2W)) / 2));
  const x2 = x1 + item1W + gap, ly = 13;
  const legendSvg = `<g class="wc-legend" aria-hidden="true">`
    + `<line class="wc-daily-line" x1="${x1}" y1="${ly}" x2="${x1 + 18}" y2="${ly}" />`
    + `<circle class="wc-dot" cx="${x1 + 9}" cy="${ly}" r="3" />`
    + `<text x="${x1 + 24}" y="${ly}" dominant-baseline="middle">${esc(lbl.daily)}</text>`
    + `<line class="wc-ma-line" x1="${x2}" y1="${ly}" x2="${x2 + 18}" y2="${ly}" stroke-dasharray="4 4" />`
    + `<text x="${x2 + 24}" y="${ly}" dominant-baseline="middle">${esc(lbl.ma)}</text></g>`;

  const gridSvg = `<g class="wc-grid" aria-hidden="true">`
    + yTicks.map(tk => `<line x1="${pad.left}" y1="${tk.y}" x2="${W - pad.right}" y2="${tk.y}" />`).join('')
    + `</g>`;
  const yAxisSvg = `<g class="wc-y-axis" aria-hidden="true">`
    + yTicks.map(tk => `<text x="${pad.left - 8}" y="${tk.y}" text-anchor="end" dominant-baseline="middle">${esc(tk.label)}</text>`).join('')
    + `</g>`;
  const xAxisSvg = `<g class="wc-x-axis" aria-hidden="true">`
    + xLabels.map(xl => {
      const anchor = view.length === 1 ? 'middle' : xl.index === 0 ? 'start' : xl.index === view.length - 1 ? 'end' : 'middle';
      return `<text x="${xl.x}" y="${H - 8}" text-anchor="${anchor}">${esc(xl.label)}</text>`;
    }).join('') + `</g>`;

  const maPathSvg = maPath ? `<path class="wc-ma-line" data-series="ma" d="${maPath}" fill="none" stroke-dasharray="4 4" />` : '';
  const dailyPathSvg = dailyPath ? `<path class="wc-daily-line" data-series="daily" d="${dailyPath}" fill="none" />` : '';
  const dotR = view.length === 1 ? 4.5 : 3.5;
  const dotsSvg = view.length <= 45
    ? `<g class="wc-dots">`
      + points.map(p => `<circle class="wc-dot" data-idx="${p.index}" cx="${p.x}" cy="${p.y}" r="${dotR}" />`).join('')
      + `</g>`
    : '';

  const overlaySvg = `<g class="wc-overlay" aria-hidden="true">`
    + `<line class="wc-crosshair" x1="0" y1="${pad.top}" x2="0" y2="${H - pad.bottom}" style="display:none" />`
    + `<circle class="wc-active-ma" cx="0" cy="0" r="3.5" style="display:none" />`
    + `<circle class="wc-active-dot" cx="0" cy="0" r="5.5" style="display:none" /></g>`;

  const svg = `<svg class="wc-svg w-full h-full block" viewBox="0 0 ${W} ${H}" role="img" tabindex="0"`
    + ` aria-label="${esc(lbl.ariaLabel)}">`
    + `${legendSvg}${gridSvg}${yAxisSvg}${xAxisSvg}${maPathSvg}${dailyPathSvg}${dotsSvg}${overlaySvg}</svg>`;

  return {
    svg, points, empty: false, yTicks, xLabels,
    yDomain: { min: scale.min, max: scale.max }, dailyPath, maPath, width: W, height: H
  };
}

/** Finds the point index whose SVG X coordinate is closest to `clientX`. */
function nearestChartPoint(points, clientX, svgEl, viewWidth) {
  if (!points.length || !svgEl?.getBoundingClientRect) return -1;
  const rect = svgEl.getBoundingClientRect();
  if (!rect || rect.width <= 0) return -1;
  const sx = ((clientX - rect.left) / rect.width) * viewWidth;
  let best = 0, bestDist = Math.abs(points[0].x - sx);
  for (let i = 1; i < points.length; i++) {
    const dist = Math.abs(points[i].x - sx);
    if (dist < bestDist) { best = i; bestDist = dist; }
  }
  return best;
}

/** Renders the inline SVG weight trend chart into `#weightHistoryChart` with interactive inspection. */
function renderWeightChart(list) {
  const host = $('#weightHistoryChart');
  if (!host || !chartsAvailable()) return;
  host._wcCleanup?.();
  host._wcCleanup = null;

  const width = Math.max(280, Math.round(host.clientWidth || 560));
  const height = Math.max(180, Math.round(host.clientHeight || 224));
  const labels = {
    daily: t('chartDaily'), ma: t('chartMA'), empty: t('noData'), ariaLabel: t('weightSecTitle')
  };
  const chart = buildWeightChartSvg(list, state.weightRange, labels, { width, height });

  if (chart.empty) {
    host.innerHTML = chart.svg;
    return;
  }

  host.innerHTML = `${chart.svg}<div class="wc-tooltip hidden" aria-hidden="true"></div>`
    + `<div class="wc-live sr-only" aria-live="polite"></div>`;

  const svgEl = host.querySelector('svg');
  const crosshair = host.querySelector('.wc-crosshair');
  const activeDot = host.querySelector('.wc-active-dot');
  const activeMa = host.querySelector('.wc-active-ma');
  const tip = host.querySelector('.wc-tooltip');
  const live = host.querySelector('.wc-live');
  if (!svgEl || !tip) return;

  let activeIdx = -1;
  let docDismissBound = false;

  const hidePoint = () => {
    activeIdx = -1;
    if (crosshair) crosshair.style.display = 'none';
    if (activeDot) activeDot.style.display = 'none';
    if (activeMa) activeMa.style.display = 'none';
    tip.classList.add('hidden');
    if (docDismissBound) {
      document.removeEventListener('pointerdown', onDocPointerDown);
      docDismissBound = false;
    }
  };

  const onDocPointerDown = e => {
    if (e.target && typeof host.contains === 'function' && !host.contains(e.target)) hidePoint();
  };

  const showPoint = idx => {
    if (idx < 0 || idx >= chart.points.length) return;
    activeIdx = idx;
    const p = chart.points[idx];
    if (crosshair) {
      crosshair.setAttribute('x1', p.x); crosshair.setAttribute('x2', p.x);
      crosshair.style.display = '';
    }
    if (activeDot) {
      activeDot.setAttribute('cx', p.x); activeDot.setAttribute('cy', p.y);
      activeDot.style.display = '';
    }
    if (activeMa) {
      activeMa.setAttribute('cx', p.x); activeMa.setAttribute('cy', p.maY);
      activeMa.style.display = '';
    }
    const dailyStr = kg1(p.weight), maStr = kg1(p.ma);
    tip.innerHTML = `<div class="wc-tip-date mono">${esc(p.date)}</div>`
      + `<div class="wc-tip-row"><span class="wc-tip-dot"></span><span>${esc(labels.daily)}</span>`
      + `<strong class="mono">${esc(dailyStr)}</strong></div>`
      + `<div class="wc-tip-row"><span class="wc-tip-dash"></span><span>${esc(labels.ma)}</span>`
      + `<strong class="mono">${esc(maStr)}</strong></div>`;
    tip.classList.remove('hidden');

    const hostW = host.clientWidth || chart.width;
    const hostH = host.clientHeight || chart.height;
    const tipW = tip.offsetWidth || 168;
    const tipH = tip.offsetHeight || 68;
    const px = (p.x / chart.width) * hostW;
    const rawLeft = px > hostW * 0.55 ? px - tipW - 12 : px + 12;
    const left = Math.max(6, Math.min(hostW - tipW - 6, Math.round(rawLeft)));
    const py = (p.y / chart.height) * hostH;
    const top = Math.max(26, Math.min(hostH - tipH - 6, Math.round(py > hostH * 0.5 ? 28 : py + 12)));
    tip.style.left = `${left}px`;
    tip.style.top = `${top}px`;

    if (live) live.textContent = `${p.date}: ${labels.daily} ${dailyStr}, ${labels.ma} ${maStr}`;
    if (!docDismissBound) {
      document.addEventListener('pointerdown', onDocPointerDown);
      docDismissBound = true;
    }
  };

  const inspectClientX = x => {
    const idx = nearestChartPoint(chart.points, x, svgEl, chart.width);
    if (idx >= 0) showPoint(idx);
  };

  svgEl.addEventListener('pointermove', e => {
    if (e.pointerType !== 'touch') inspectClientX(e.clientX);
  });
  svgEl.addEventListener('pointerdown', e => inspectClientX(e.clientX));
  svgEl.addEventListener('touchmove', e => {
    if (e.touches?.[0]) inspectClientX(e.touches[0].clientX);
  }, { passive: true });
  svgEl.addEventListener('pointerleave', e => {
    if (e.pointerType !== 'touch' && document.activeElement !== svgEl) hidePoint();
  });
  svgEl.addEventListener('focus', () => {
    if (activeIdx < 0) showPoint(chart.points.length - 1);
  });
  svgEl.addEventListener('blur', hidePoint);
  svgEl.addEventListener('keydown', e => {
    const last = chart.points.length - 1;
    if (e.key === 'ArrowLeft') { e.preventDefault(); showPoint(activeIdx < 0 ? last : Math.max(0, activeIdx - 1)); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); showPoint(activeIdx < 0 ? 0 : Math.min(last, activeIdx + 1)); }
    else if (e.key === 'Home') { e.preventDefault(); showPoint(0); }
    else if (e.key === 'End') { e.preventDefault(); showPoint(last); }
    else if (e.key === 'Escape') { e.preventDefault(); hidePoint(); }
  });

  // Re-render on container width changes so text stays crisp at 12px across resizes/rotations
  let ro = null, rafId = 0;
  if (typeof ResizeObserver === 'function') {
    ro = new ResizeObserver(() => {
      const rawW = Math.round(host.clientWidth || 0);
      if (rawW <= 0) return;
      const nextW = Math.max(280, rawW);
      if (Math.abs(nextW - width) < 4) return;
      if (rafId) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => renderWeightChart(list));
    });
    ro.observe(host);
  }
  host._wcCleanup = () => {
    if (docDismissBound) document.removeEventListener('pointerdown', onDocPointerDown);
    if (rafId) cancelAnimationFrame(rafId);
    ro?.disconnect();
  };
}
