'use strict';
/* =====================================================================
 * NutriLens AI — inline SVG weight trend chart (loaded after app.js)
 * ---------------------------------------------------------------------
 * Zero external dependencies: Fritsch-Carlson monotone cubic spline,
 * calendar-aware EWMA trend, true calendar X-axis, optional target weight line,
 * CSS-variable light/dark theming, and mouse / touch / keyboard inspection.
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

const CHART_TARGET_MAX_DIST_KG = 15;

/** Normalizes weight chart range ('14', '30', '90', 'all', 0) to positive calendar days or 0 (all). Pure. */
function normalizeWeightRange(range) {
  if (range === 'all' || range === 0 || range === '0' || range === null || range === undefined) return 0;
  const n = Number(range);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
}

/** Slices a date-sorted weight/trend series by trailing calendar days (0 or 'all' keeps full history). Pure. */
function sliceByRange(list, range) {
  if (!Array.isArray(list) || !list.length) return [];
  const days = normalizeWeightRange(range);
  if (days <= 0) return list;
  const cutoff = shiftDate(list.at(-1).date, -(days - 1));
  return list.filter(w => w.date >= cutoff);
}

/** Selects non-overlapping X-axis label indices using actual pixel X coordinates, keeping first and last entries. */
function pickXLabelIndices(points, minGap = 62) {
  const n = points?.length || 0;
  if (n <= 0) return [];
  if (n === 1) return [0];
  const endX = points[n - 1].x;
  if (endX - points[0].x < minGap) return [0];
  const out = [0];
  let lastX = points[0].x;
  for (let i = 1; i < n - 1; i++) {
    if (points[i].x - lastX >= minGap && endX - points[i].x >= minGap) {
      out.push(i);
      lastX = points[i].x;
    }
  }
  out.push(n - 1);
  return out;
}

/** Resolves optional target weight metadata and whether it fits cleanly without squashing the Y-axis. Pure. */
function resolveTargetLine(rawTw, seriesMin, seriesMax) {
  if (rawTw === null || rawTw === undefined || String(rawTw).trim() === '') return null;
  const v = num(rawTw, NaN);
  if (!Number.isFinite(v) || v < CONFIG.weight.min || v > CONFIG.weight.max) return null;
  const value = round1(v);
  const dist = value < seriesMin ? seriesMin - value : value > seriesMax ? value - seriesMax : 0;
  const direction = value < seriesMin ? 'down' : value > seriesMax ? 'up' : 'in';
  return { value, inRange: dist <= CHART_TARGET_MAX_DIST_KG, direction };
}

/** Renders either an in-range horizontal dashed target weight line or a non-squashing edge indicator. Pure. */
function buildTargetLineSvg(targetInfo, yAt, pad, W, H, targetLabel) {
  if (!targetInfo) return { svg: '', meta: null };
  const label = `${targetLabel} ${kg1(targetInfo.value)}`;
  if (targetInfo.inRange) {
    const y = svgNum(yAt(targetInfo.value));
    const labelY = y < pad.top + 18 ? svgNum(y + 13) : svgNum(y - 5);
    const svg = `<g class="wc-target" aria-hidden="true">`
      + `<line class="wc-target-line" x1="${pad.left}" y1="${y}" x2="${W - pad.right}" y2="${y}" stroke-dasharray="6 4" />`
      + `<text class="wc-target-label" x="${W - pad.right}" y="${labelY}" text-anchor="end">${esc(label)}</text></g>`;
    return { svg, meta: { value: targetInfo.value, inRange: true, y } };
  }
  const arrow = targetInfo.direction === 'down' ? '↓' : '↑';
  const noteY = targetInfo.direction === 'down' ? svgNum(H - pad.bottom - 5) : svgNum(pad.top + 12);
  const svg = `<g class="wc-target" aria-hidden="true">`
    + `<text class="wc-target-note" x="${W - pad.right}" y="${noteY}" text-anchor="end">${esc(`${arrow} ${label}`)}</text></g>`;
  return { svg, meta: { value: targetInfo.value, inRange: false, y: null } };
}

/**
 * Pure SVG builder for the weight trend chart (EWMA trend + true calendar-day X axis + optional target line).
 * Returns `{ svg, points, empty, yTicks, xLabels, yDomain, dailyPath, maPath, targetLine, width, height }`.
 */
function buildWeightChartSvg(list, range = 0, labels = {}, opts = {}) {
  const W = Math.max(260, Math.round(opts.width || 560));
  const H = Math.max(160, Math.round(opts.height || 224));
  const pad = CHART_PAD;
  const lbl = {
    daily: labels?.daily ?? t('chartDaily'),
    ma: labels?.ma ?? t('chartMA'),
    target: labels?.target ?? t('chartTarget'),
    empty: labels?.empty ?? t('noData'),
    ariaLabel: labels?.ariaLabel ?? t('weightSecTitle')
  };
  const trendAll = ewmaWeightTrend(list, 7);                 // compute EWMA on full history before slicing
  const view = sliceByRange(trendAll, range);

  if (!view.length) {
    const svg = `<svg class="wc-svg w-full h-full block" viewBox="0 0 ${W} ${H}" role="img"`
      + ` aria-label="${esc(lbl.ariaLabel)}">`
      + `<text class="wc-empty" x="${svgNum(W / 2)}" y="${svgNum(H / 2)}" text-anchor="middle"`
      + ` dominant-baseline="middle">${esc(lbl.empty)}</text></svg>`;
    return { svg, points: [], empty: true, yTicks: [], xLabels: [], yDomain: null, dailyPath: '', maPath: '',
      targetLine: null, width: W, height: H };
  }

  const plotW = W - pad.left - pad.right;
  const plotH = H - pad.top - pad.bottom;
  const seriesVals = [...view.map(w => w.weight), ...view.map(w => w.trend)];
  const targetInfo = resolveTargetLine(opts.targetWeight, Math.min(...seriesVals), Math.max(...seriesVals));
  const scale = computeWeightYScale(targetInfo?.inRange ? [...seriesVals, targetInfo.value] : seriesVals);
  const span = scale.max - scale.min;
  const firstDate = view[0].date, totalDays = daysBetween(firstDate, view.at(-1).date);
  const xAt = dateStr => (view.length === 1 || totalDays <= 0
    ? pad.left + plotW / 2
    : pad.left + (daysBetween(firstDate, dateStr) / totalDays) * plotW);
  const yAt = v => pad.top + ((scale.max - v) / span) * plotH;

  const points = view.map((w, i) => ({
    index: i, date: w.date, shortDate: w.date.slice(5), weight: w.weight, ma: w.trend, trend: w.trend,
    x: svgNum(xAt(w.date)), y: svgNum(yAt(w.weight)), maY: svgNum(yAt(w.trend))
  }));
  const yTicks = scale.ticks.map(v => ({ value: v, label: kg1(v), y: svgNum(yAt(v)) }));
  const xLabels = pickXLabelIndices(points).map(idx => ({
    index: idx, date: view[idx].date, label: view[idx].date.slice(5), x: points[idx].x
  }));

  const dailyPath = monotonePath(points.map(p => ({ x: p.x, y: p.y })));
  const maPath = monotonePath(points.map(p => ({ x: p.x, y: p.maY })));
  const targetBuilt = buildTargetLineSvg(targetInfo, yAt, pad, W, H, lbl.target);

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
      const anchor = xLabels.length === 1 ? 'middle' : xl.index === 0 ? 'start' : xl.index === view.length - 1 ? 'end' : 'middle';
      return `<text x="${xl.x}" y="${H - 8}" text-anchor="${anchor}">${esc(xl.label)}</text>`;
    }).join('') + `</g>`;

  const maPathSvg = maPath ? `<path class="wc-ma-line" data-series="ma" d="${maPath}" fill="none" stroke-dasharray="4 4" />` : '';
  const dailyPathSvg = dailyPath ? `<path class="wc-daily-line" data-series="daily" d="${dailyPath}" fill="none" />` : '';
  const dotR = view.length === 1 ? 4.5 : 3.2;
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
    + `${legendSvg}${gridSvg}${targetBuilt.svg}${yAxisSvg}${xAxisSvg}${dailyPathSvg}${maPathSvg}${dotsSvg}${overlaySvg}</svg>`;

  return {
    svg, points, empty: false, yTicks, xLabels,
    yDomain: { min: scale.min, max: scale.max }, dailyPath, maPath, targetLine: targetBuilt.meta, width: W, height: H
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

/** Updates active SVG crosshair and dot positions for the inspected chart point. */
function setChartMarkers(els, p) {
  if (els.crosshair) { els.crosshair.setAttribute('x1', p.x); els.crosshair.setAttribute('x2', p.x); els.crosshair.style.display = ''; }
  if (els.activeDot) { els.activeDot.setAttribute('cx', p.x); els.activeDot.setAttribute('cy', p.y); els.activeDot.style.display = ''; }
  if (els.activeMa) { els.activeMa.setAttribute('cx', p.x); els.activeMa.setAttribute('cy', p.maY); els.activeMa.style.display = ''; }
}

/** Positions and populates the weight-chart hover/focus tooltip and live announcement. */
function renderWeightTooltip(host, tip, live, chart, labels, p) {
  const dailyStr = kg1(p.weight), maStr = kg1(p.ma);
  tip.innerHTML = `<div class="wc-tip-date mono">${esc(p.date)}</div>`
    + `<div class="wc-tip-row"><span class="wc-tip-dot"></span><span>${esc(labels.daily)}</span>`
    + `<strong class="mono">${esc(dailyStr)}</strong></div>`
    + `<div class="wc-tip-row"><span class="wc-tip-dash"></span><span>${esc(labels.ma)}</span>`
    + `<strong class="mono">${esc(maStr)}</strong></div>`;
  tip.classList.remove('hidden');
  const hostW = host.clientWidth || chart.width, hostH = host.clientHeight || chart.height;
  const tipW = tip.offsetWidth || 168, tipH = tip.offsetHeight || 68;
  const px = (p.x / chart.width) * hostW, py = (p.y / chart.height) * hostH;
  const rawLeft = px > hostW * 0.55 ? px - tipW - 12 : px + 12;
  tip.style.left = `${Math.max(6, Math.min(hostW - tipW - 6, Math.round(rawLeft)))}px`;
  tip.style.top = `${Math.max(26, Math.min(hostH - tipH - 6, Math.round(py > hostH * 0.5 ? 28 : py + 12)))}px`;
  if (live) live.textContent = `${p.date}: ${labels.daily} ${dailyStr}, ${labels.ma} ${maStr}`;
}

/** Wires pointer, touch, focus and keyboard inspection for a rendered weight SVG chart; returns cleanup(). */
function bindWeightChartInteraction(host, svgEl, chart, labels) {
  const els = {
    crosshair: host.querySelector('.wc-crosshair'),
    activeDot: host.querySelector('.wc-active-dot'),
    activeMa: host.querySelector('.wc-active-ma')
  };
  const tip = host.querySelector('.wc-tooltip'), live = host.querySelector('.wc-live');
  if (!svgEl || !tip) return () => {};
  let activeIdx = -1, docDismissBound = false;

  const hidePoint = () => {
    activeIdx = -1;
    Object.values(els).forEach(el => { if (el) el.style.display = 'none'; });
    tip.classList.add('hidden');
    if (docDismissBound) { document.removeEventListener('pointerdown', onDocPointerDown); docDismissBound = false; }
  };
  const onDocPointerDown = e => {
    if (e.target && typeof host.contains === 'function' && !host.contains(e.target)) hidePoint();
  };
  const showPoint = idx => {
    if (idx < 0 || idx >= chart.points.length) return;
    activeIdx = idx;
    const p = chart.points[idx];
    setChartMarkers(els, p);
    renderWeightTooltip(host, tip, live, chart, labels, p);
    if (!docDismissBound) { document.addEventListener('pointerdown', onDocPointerDown); docDismissBound = true; }
  };
  const inspectClientX = x => { const idx = nearestChartPoint(chart.points, x, svgEl, chart.width); if (idx >= 0) showPoint(idx); };
  const onKeyDown = e => {
    const last = chart.points.length - 1;
    const nextByKey = {
      ArrowLeft: activeIdx < 0 ? last : Math.max(0, activeIdx - 1),
      ArrowRight: activeIdx < 0 ? 0 : Math.min(last, activeIdx + 1),
      Home: 0, End: last
    };
    if (e.key in nextByKey) { e.preventDefault(); showPoint(nextByKey[e.key]); }
    else if (e.key === 'Escape') { e.preventDefault(); hidePoint(); }
  };

  svgEl.addEventListener('pointermove', e => { if (e.pointerType !== 'touch') inspectClientX(e.clientX); });
  svgEl.addEventListener('pointerdown', e => inspectClientX(e.clientX));
  svgEl.addEventListener('touchmove', e => { if (e.touches?.[0]) inspectClientX(e.touches[0].clientX); }, { passive: true });
  svgEl.addEventListener('pointerleave', e => { if (e.pointerType !== 'touch' && document.activeElement !== svgEl) hidePoint(); });
  svgEl.addEventListener('focus', () => { if (activeIdx < 0) showPoint(chart.points.length - 1); });
  svgEl.addEventListener('blur', hidePoint);
  svgEl.addEventListener('keydown', onKeyDown);
  return () => { if (docDismissBound) document.removeEventListener('pointerdown', onDocPointerDown); };
}

/** Observes host container width changes so SVG chart text stays crisp at 12px across resizes; returns cleanup(). */
function observeWeightChartResize(host, width, onResize) {
  if (typeof ResizeObserver !== 'function') return () => {};
  let rafId = 0;
  const ro = new ResizeObserver(() => {
    const rawW = Math.round(host.clientWidth || 0);
    if (rawW <= 0 || Math.abs(Math.max(280, rawW) - width) < 4) return;
    if (rafId) cancelAnimationFrame(rafId);
    rafId = requestAnimationFrame(onResize);
  });
  ro.observe(host);
  return () => { if (rafId) cancelAnimationFrame(rafId); ro.disconnect(); };
}

/** Renders the inline SVG weight trend chart into `#weightHistoryChart` with interactive inspection. */
function renderWeightChart(list, { force = false } = {}) {
  const host = $('#weightHistoryChart');
  if (!host || !chartsAvailable()) return;

  const width = Math.max(280, Math.round(host.clientWidth || 560));
  const height = Math.max(180, Math.round(host.clientHeight || 224));
  const targetWeight = typeof db !== 'undefined' ? db.calcProfile().targetWeight : null;
  const sig = `${lang}|${state.weightRange}|${width}x${height}|${targetWeight ?? ''}|${list.map(w => `${w.date}:${w.weight}`).join(',')}`;
  if (!force && host._wcSig === sig && host.innerHTML) return;

  host._wcCleanup?.();
  host._wcCleanup = null;
  host._wcSig = sig;

  const labels = {
    daily: t('chartDaily'), ma: t('chartMA'), target: t('chartTarget'), empty: t('noData'), ariaLabel: t('weightSecTitle')
  };
  const chart = buildWeightChartSvg(list, state.weightRange, labels, { width, height, targetWeight });
  if (chart.empty) { host.innerHTML = chart.svg; return; }

  host.innerHTML = `${chart.svg}<div class="wc-tooltip hidden" aria-hidden="true"></div>`
    + `<div class="wc-live sr-only" aria-live="polite"></div>`;
  const cleanupInteract = bindWeightChartInteraction(host, host.querySelector('svg'), chart, labels);
  const cleanupResize = observeWeightChartResize(host, width, () => renderWeightChart(list, { force: true }));
  host._wcCleanup = () => { cleanupInteract(); cleanupResize(); };
}
