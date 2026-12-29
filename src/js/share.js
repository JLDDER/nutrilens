'use strict';
/* =====================================================================
 * NutriLens AI — 1080px Canvas share-card renderer & #shareModal
 * =====================================================================
 * Loaded after js/photos.js. Reads meal photos via photoHooks.loadPhotos
 * so share rendering stays cleanly decoupled from IndexedDB internals.
 */

/** Canvas style: 1080 px wide (sharp on phones, fits LINE / IG); colors and the handwritten face match theme.js. */
const SHARE = {
  w: 1080, pad: 64,
  font: '"LXGW WenKai TC", "PingFang TC", "Noto Sans TC", "Microsoft JhengHei", sans-serif',
  ink: '#1E2B27', muted: '#5B6C65', faint: '#5B6C65', line: '#D0DAD4', rim: '#B3D2C4',
  bg: '#EDF1EE', card: '#ffffff', mint: '#EEF5F2',
  green: '#3F6E5E', amber: '#A06F20', macro: { p: '#B5523B', c: '#C08A2B', f: '#3E7CA6' },
  mealPhotoH: 760, bannerH: 212, thumb: 188
};
const loadImage = src => new Promise((resolve, reject) => { const i = new Image(); i.onload = () => resolve(i); i.onerror = reject; i.src = src; });
const setFont = (ctx, size, weight = 400) => { ctx.font = `${weight} ${size}px ${SHARE.font}`; };
function roundRectPath(ctx, x, y, w, h, r) {
  ctx.beginPath(); ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}
function fillRoundRect(ctx, color, x, y, w, h, r) { ctx.fillStyle = color; roundRectPath(ctx, x, y, w, h, r); ctx.fill(); }
/** Draws the celadon rimmed-plate motif: brand seal (with center dot) or empty porcelain plate with optional initial. */
function drawPlateMark(ctx, cx, cy, r, { brand = false, initial = '' } = {}) {
  ctx.save();
  ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fillStyle = brand ? SHARE.green : SHARE.card; ctx.fill();
  ctx.lineWidth = brand ? 0 : 3;
  if (!brand) { ctx.strokeStyle = SHARE.line; ctx.stroke(); }
  ctx.beginPath(); ctx.arc(cx, cy, r * (brand ? 0.68 : 0.72), 0, Math.PI * 2);
  ctx.fillStyle = SHARE.card;
  if (brand) ctx.fill();
  ctx.lineWidth = brand ? 2.5 : 2;
  ctx.strokeStyle = SHARE.rim; ctx.stroke();
  if (brand) {
    ctx.beginPath(); ctx.arc(cx, cy, Math.max(3, r * 0.14), 0, Math.PI * 2);
    ctx.fillStyle = SHARE.green; ctx.fill();
  } else if (initial) {
    setFont(ctx, Math.round(r * 0.78), 700); ctx.fillStyle = SHARE.green;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(initial, cx, cy + 2);
    ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
  }
  ctx.restore();
}
/** Draws `img` cropped to fill the box (like object-fit: cover), with rounded corners. */
function drawCover(ctx, img, x, y, w, h, r = 0) {
  const s = Math.max(w / img.width, h / img.height), sw = w / s, sh = h / s;
  ctx.save(); roundRectPath(ctx, x, y, w, h, r); ctx.clip();
  ctx.drawImage(img, (img.width - sw) / 2, (img.height - sh) / 2, sw, sh, x, y, w, h);
  ctx.restore();
}
/** Draws `parts` ([text, size, weight, color]) one after another on one baseline. */
function drawRun(ctx, x, y, parts) {
  for (const [text, size, weight, color] of parts) {
    setFont(ctx, size, weight); ctx.fillStyle = color; ctx.fillText(text, x, y);
    x += ctx.measureText(text).width;
  }
}
/** Splits text into at most `maxLines` lines of `maxWidth`, per character so CJK wraps correctly. */
function wrapLines(ctx, text, maxWidth, maxLines) {
  const lines = []; let cur = '';
  for (const ch of String(text)) {
    if (cur && ctx.measureText(cur + ch).width > maxWidth) { lines.push(cur); cur = ch.trimStart(); } else cur += ch;
  }
  if (cur) lines.push(cur);
  if (lines.length > maxLines) {
    let last = lines[maxLines - 1];
    while (last && ctx.measureText(last + '…').width > maxWidth) last = last.slice(0, -1);
    lines.splice(maxLines - 1, lines.length, last + '…');
  }
  return lines;
}
const shareDateLabel = date => new Intl.DateTimeFormat(lang === 'zh' ? 'zh-TW' : 'en-US',
  { month: 'numeric', day: 'numeric', weekday: 'short' }).format(parseDate(date));
const periodText = time => t(mealPeriod(time).label);

/**
 * Renders `paint(ctx) → content height` at the height it needs. The first pass runs on a small
 * scratch canvas only to measure (drawing outside a canvas is harmless), the second draws.
 * Very long images are scaled down to stay under mobile canvas size limits.
 */
async function paintCanvas(paint) {
  // Canvas text does not wait for web fonts: load the handwritten face first (falls back if it cannot load).
  try { await Promise.all([400, 700].map(w => document.fonts?.load(`${w} 40px "LXGW WenKai TC"`, '今日 0123'))); } catch { /* fallback face */ }
  const scratch = document.createElement('canvas');
  let height;
  try { height = Math.max(1, Math.ceil(await paint(scratch.getContext('2d')))); }
  finally { scratch.width = 0; scratch.height = 0; }
  const scale = Math.min(1, Math.sqrt(CONFIG.share.maxPixels / (SHARE.w * height)));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.floor(SHARE.w * scale)); canvas.height = Math.max(1, Math.floor(height * scale));
  const ctx = canvas.getContext('2d');
  ctx.scale(scale, scale);
  ctx.fillStyle = SHARE.bg; ctx.fillRect(0, 0, SHARE.w, height);
  await paint(ctx);
  return canvas;
}

/** Three columns: macro name, grams and a bar (share of energy, or progress toward `goals` if given). Height 140. */
function drawMacros(ctx, x, y, w, totals, goals) {
  const gap = 24, colW = (w - 2 * gap) / 3;
  MACROS.forEach((m, i) => {
    const cx = x + i * (colW + gap), val = Math.round(totals[m.field]), goal = goals?.[m.field];
    setFont(ctx, 30, 400); ctx.fillStyle = SHARE.muted; ctx.fillText(t(m.label), cx, y + 30);
    drawRun(ctx, cx, y + 92, [[fmtNum(val), 50, 700, SHARE.ink], [goal ? ` / ${fmtNum(goal)} g` : ' g', 28, 400, SHARE.muted]]);
    const ratio = goal ? val / goal : totals.cal > 0 ? (val * (m.field === 'f' ? 9 : 4)) / totals.cal : 0;
    fillRoundRect(ctx, SHARE.line, cx, y + 116, colW, 14, 7);
    fillRoundRect(ctx, SHARE.macro[m.field], cx, y + 116, Math.max(14, colW * Math.min(1, ratio)), 14, 7);
  });
  return 140;
}
/** Divider and disclaimer. Height 80. */
function drawFooter(ctx, y) {
  ctx.fillStyle = SHARE.line; ctx.fillRect(SHARE.pad, y, SHARE.w - 2 * SHARE.pad, 2);
  setFont(ctx, 26, 400); ctx.fillStyle = SHARE.faint; ctx.fillText(t('shareFooter'), SHARE.pad, y + 50);
  return 80;
}

/** Draws 1 photo full-bleed, or a clean celadon-gapped collage for 2 / 3 / 4+ meal photos (with +N badge). */
function drawMealPhotoHero(ctx, imgs, totalCount, w, h) {
  const g = 8;
  ctx.fillStyle = SHARE.bg;
  ctx.fillRect(0, 0, w, h);
  if (imgs.length === 1) { drawCover(ctx, imgs[0], 0, 0, w, h); return; }
  if (imgs.length === 2) {
    const cw = (w - g) / 2;
    drawCover(ctx, imgs[0], 0, 0, cw, h);
    drawCover(ctx, imgs[1], cw + g, 0, cw, h);
    return;
  }
  if (imgs.length === 3) {
    const lw = Math.round(w * 0.56), rw = w - lw - g, hh = (h - g) / 2;
    drawCover(ctx, imgs[0], 0, 0, lw, h);
    drawCover(ctx, imgs[1], lw + g, 0, rw, hh);
    drawCover(ctx, imgs[2], lw + g, hh + g, rw, hh);
    return;
  }
  const cw = (w - g) / 2, ch = (h - g) / 2;
  drawCover(ctx, imgs[0], 0, 0, cw, ch);
  drawCover(ctx, imgs[1], cw + g, 0, cw, ch);
  drawCover(ctx, imgs[2], 0, ch + g, cw, ch);
  drawCover(ctx, imgs[3], cw + g, ch + g, cw, ch);
  if (totalCount > 4) {
    ctx.save();
    ctx.fillStyle = 'rgba(30, 43, 39, 0.65)';
    ctx.fillRect(cw + g, ch + g, cw, ch);
    setFont(ctx, 64, 700);
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(`+${totalCount - 4}`, cw + g + cw / 2, ch + g + ch / 2);
    ctx.restore();
  }
}

/** One meal: photo or multi-photo collage, date, name, kcal, P / C / F and top food items. */
async function renderMealShare(meal) {
  const rawImgs = await photoHooks.loadPhotos(meal.photoId);
  const loaded = (await Promise.all(rawImgs.slice(0, 4).map(src => loadImage(src).catch(() => null)))).filter(Boolean);
  const { w, pad } = SHARE, inner = w - 2 * pad;
  return paintCanvas(ctx => {
    let y;
    if (loaded.length) { drawMealPhotoHero(ctx, loaded, rawImgs.length, w, SHARE.mealPhotoH); y = SHARE.mealPhotoH; }
    else {
      drawPlateMark(ctx, pad + 26, 72, 24, { brand: true });
      drawRun(ctx, pad + 66, 84, [['NutriLens AI', 34, 700, SHARE.green]]);
      ctx.fillStyle = SHARE.line; ctx.fillRect(pad, 128, inner, 2);
      y = 132;
    }

    y += 56;
    drawRun(ctx, pad, y, [[`${shareDateLabel(meal.date)}  ${meal.time}${fmtSep()}${periodText(meal.time)}`, 32, 400, SHARE.muted]]);
    y += 24;
    setFont(ctx, 56, 700); ctx.fillStyle = SHARE.ink;
    for (const line of wrapLines(ctx, meal.name, inner, 2)) { y += 72; ctx.fillText(line, pad, y); }
    y += 116;
    drawRun(ctx, pad, y, [[fmtNum(meal.cal), 112, 700, SHARE.green], [' kcal', 44, 700, SHARE.green]]);
    y += 48;
    y += drawMacros(ctx, pad, y, inner, meal, null) + 40;

    const overCap = meal.items.length > CONFIG.share.maxItems;
    const ordered = overCap ? [...meal.items].sort((a, b) => num(b.cal) - num(a.cal)) : meal.items;
    const shown = ordered.slice(0, CONFIG.share.maxItems);
    const rest = overCap ? ordered.slice(CONFIG.share.maxItems) : [];
    if (shown.length) {
      ctx.fillStyle = SHARE.line; ctx.fillRect(pad, y, inner, 2);
      y += 12;
      for (const it of shown) {
        y += 56;
        const kcal = `${fmtNum(Math.round(it.cal))} kcal`;
        setFont(ctx, 32, 700);
        const kw = ctx.measureText(kcal).width;
        setFont(ctx, 32, 400); ctx.fillStyle = SHARE.ink;
        ctx.fillText(wrapLines(ctx, `${it.name}  ${fmtNum(Math.round(it.weight))} g`, inner - kw - 32, 1)[0], pad, y);
        setFont(ctx, 32, 700); ctx.fillStyle = SHARE.green; ctx.textAlign = 'right';
        ctx.fillText(kcal, pad + inner, y); ctx.textAlign = 'left';
      }
      if (rest.length) {
        const restCal = Math.round(rest.reduce((s, it) => s + num(it.cal), 0));
        y += 50;
        drawRun(ctx, pad, y, [[t('shareMoreSummary', { n: rest.length, cal: fmtNum(restCal) }), 28, 400, SHARE.muted]]);
      }
    }
    y += 48;
    return y + drawFooter(ctx, y);
  });
}

/** Summary card of a day: matches the dashboard remaining-kcal hero when showGoals is true, or total eaten when hidden. Returns its height. */
function drawDaySummary(ctx, y, meals, total, goals, showGoals) {
  const { pad, w } = SHARE, inner = w - 2 * pad, x = pad + 16, barW = inner - 32;
  const h = showGoals ? 474 : 380;
  fillRoundRect(ctx, SHARE.card, pad - 16, y, inner + 32, h, 28);
  let macrosY = y + 200;
  if (showGoals) {
    const remain = goals.cal - total.cal, color = remain >= 0 ? SHARE.green : SHARE.amber;
    drawRun(ctx, x, y + 60, [[t(remain >= 0 ? 'remainCalLabel' : 'overCalLabel'), 32, 400, SHARE.muted]]);
    setFont(ctx, 30, 400); ctx.fillStyle = SHARE.muted; ctx.textAlign = 'right';
    ctx.fillText(t('shareEatenOf', { eaten: fmtNum(total.cal), target: fmtNum(goals.cal) }), x + barW, y + 60);
    ctx.textAlign = 'left';
    drawRun(ctx, x, y + 174, [[fmtNum(Math.abs(remain)), 108, 700, color], [' kcal', 42, 700, color]]);
    fillRoundRect(ctx, SHARE.line, x, y + 206, barW, 16, 8);
    const fillW = Math.max(16, barW * Math.min(1, goals.cal > 0 ? total.cal / goals.cal : 0));
    fillRoundRect(ctx, remain >= 0 ? SHARE.ink : SHARE.amber, x, y + 206, fillW, 16, 8);
    drawRun(ctx, x, y + 260, [[t(meals.length === 1 ? 'shareLoggedMealsOne' : 'shareLoggedMeals', { n: meals.length }), 28, 400, SHARE.muted]]);
    macrosY = y + 306;
  } else {
    drawRun(ctx, x, y + 64, [[t('shareEaten', { n: meals.length }), 32, 400, SHARE.muted]]);
    drawRun(ctx, x, y + 170, [[fmtNum(total.cal), 104, 700, SHARE.ink], [' kcal', 40, 700, SHARE.muted]]);
  }
  drawMacros(ctx, x, macrosY, barW, total, showGoals ? goals : null);
  return h;
}
/** One meal row of the day image: photo (or rimmed porcelain plate), time, name, kcal and macros. Returns its height. */
function drawDayMealRow(ctx, y, meal, thumbImg) {
  const { pad, w, thumb } = SHARE, inner = w - 2 * pad, cardH = thumb + 48, ty = y + 24, tx = pad + thumb + 28;
  fillRoundRect(ctx, SHARE.card, pad - 16, y, inner + 32, cardH, 24);
  if (thumbImg) drawCover(ctx, thumbImg, pad, ty, thumb, thumb, 18);
  else {
    fillRoundRect(ctx, SHARE.mint, pad, ty, thumb, thumb, 18);
    const initial = [...String(meal.name || '').trim()][0] || '';
    drawPlateMark(ctx, pad + thumb / 2, ty + thumb / 2, thumb * 0.37, { initial });
  }
  drawRun(ctx, tx, ty + 34, [[`${meal.time}${fmtSep()}${periodText(meal.time)}`, 28, 400, SHARE.muted]]);
  setFont(ctx, 38, 700); ctx.fillStyle = SHARE.ink;
  wrapLines(ctx, meal.name, inner - thumb - 28, 2).forEach((line, i) => ctx.fillText(line, tx, ty + 86 + i * 48));
  const sep = fmtSep();
  const macroStr = `   P ${fmtNum(meal.p)} g${sep}C ${fmtNum(meal.c)} g${sep}F ${fmtNum(meal.f)} g`;
  drawRun(ctx, tx, ty + 178, [[`${fmtNum(meal.cal)} kcal`, 30, 700, SHARE.green], [macroStr, 26, 400, SHARE.muted]]);
  return cardH + 24;
}
/** A whole day as one long image: every meal is included, the image grows with the day. */
async function renderDayShare(date, showGoals) {
  const meals = db.meals().filter(m => m.date === date).sort((a, b) => a.time.localeCompare(b.time));
  const goals = db.goalsFor(date), total = sumNutrients(meals);
  const thumbs = await Promise.all(meals.map(async m => {
    const [first] = await photoHooks.loadPhotos(m.photoId);
    return first ? loadImage(first).catch(() => null) : null;
  }));
  const { w, pad } = SHARE, inner = w - 2 * pad;
  return paintCanvas(ctx => {
    drawPlateMark(ctx, pad + 24, 68, 22, { brand: true });
    drawRun(ctx, pad + 60, 78, [['NutriLens AI', 30, 700, SHARE.green]]);
    drawRun(ctx, pad, 162, [[t('shareDayTitle', { d: shareDateLabel(date) }), 56, 700, SHARE.ink]]);
    ctx.fillStyle = SHARE.line; ctx.fillRect(pad, SHARE.bannerH - 12, inner, 2);
    let y = SHARE.bannerH + 24;
    y += drawDaySummary(ctx, y, meals, total, goals, showGoals) + 32;
    meals.forEach((m, i) => { y += drawDayMealRow(ctx, y, m, thumbs[i]); });
    y += 16;
    return y + drawFooter(ctx, y);
  });
}

/* ── Share sheet (#shareModal) ────────────────────────────────────────
 * The image is made before the Share button is enabled: browsers only allow
 * navigator.share() directly inside a tap, not after a slow await. */
const share = { kind: null, id: null, blob: null, url: null, seq: 0 };
const canShareFiles = file => { try { return !!navigator.canShare?.({ files: [file] }); } catch { return false; } };
const shareButtons = () => $$('[data-action="share-send"], [data-action="share-save"]');

/** kind 'meal' (id = meal id) or 'day' (id = YYYY-MM-DD). */
async function openShare(kind, id) {
  if (kind === 'day' && !db.meals().some(m => m.date === id)) return toast(t('shareDayEmpty'), 'error');
  Object.assign(share, { kind, id });
  $('#shareTitle').textContent = t(kind === 'day' ? 'shareDayHeading' : 'shareMealHeading');
  $('#shareGoalsRow').classList.toggle('hidden', kind !== 'day');
  $('#shareGoals').checked = true;
  modal.close(); modal.open('shareModal');
  await buildShareImage();
}
async function buildShareImage() {
  const seq = ++share.seq;                                        // a newer request (e.g. a toggle) wins
  $('#sharePreview').classList.add('hidden'); $('#shareBusy').classList.remove('hidden');
  shareButtons().forEach(b => { b.disabled = true; });
  try {
    const meal = share.kind === 'meal' ? db.meals().find(m => m.id === share.id) : null;
    if (share.kind === 'meal' && !meal) return modal.close();
    const canvas = meal ? await renderMealShare(meal) : await renderDayShare(share.id, $('#shareGoals').checked);
    let blob;
    try {
      blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', CONFIG.share.jpegQuality));
    } finally {
      canvas.width = 0; canvas.height = 0;
    }
    if (seq !== share.seq) return;
    if (!blob) throw new Error('toBlob returned null');
    if (share.url) URL.revokeObjectURL(share.url);
    Object.assign(share, { blob, url: URL.createObjectURL(blob) });
    const preview = $('#sharePreview');
    preview.src = share.url;
    preview.alt = meal ? t('shareMealAlt', { name: meal.name, cal: fmtNum(meal.cal) }) : t('shareDayAlt', { d: shareDateLabel(share.id) });
    preview.classList.remove('hidden');
    // A meal image is shown whole; a long day image fills the width and scrolls.
    preview.classList.toggle('max-h-[55vh]', share.kind === 'meal'); preview.classList.toggle('w-auto', share.kind === 'meal');
    preview.classList.toggle('mx-auto', share.kind === 'meal'); preview.classList.toggle('w-full', share.kind !== 'meal');
    // Most desktop browsers cannot share files; the Claude artifact frame blocks Web Share even where the phone could.
    const hideSend = IS_CLAUDE || !canShareFiles(shareFile());
    $('[data-action="share-send"]').classList.toggle('hidden', hideSend);
    const saveBtn = $('[data-action="share-save"]');
    if (saveBtn) {
      saveBtn.classList.toggle('btn-primary', hideSend);
      saveBtn.classList.toggle('btn-soft', !hideSend);
    }
    shareButtons().forEach(b => { b.disabled = false; });
  } catch (err) {
    console.warn('[NutriLens] share image failed', err); toast(t('shareFailed'), 'error');
  } finally {
    if (seq === share.seq) $('#shareBusy').classList.add('hidden');
  }
}
function shareFileName() {
  const date = share.kind === 'day' ? share.id : db.meals().find(m => m.id === share.id)?.date || todayStr();
  return `NutriLens_${date}_${share.kind}.jpg`;
}
const shareFile = () => new File([share.blob], shareFileName(), { type: 'image/jpeg' });
async function sendShare() {
  if (!share.blob) return;
  try { await navigator.share({ files: [shareFile()] }); }
  catch (err) { if (err.name !== 'AbortError') toast(t('shareFailed'), 'error'); }   // AbortError = the user closed the sheet
}
const saveShare = () => { if (share.blob) download(share.blob, shareFileName()); };   // download tells the viewer if it fails

/* ── Wiring ─────────────────────────────────────────────────────────── */
Object.assign(ACTIONS, {
  'photo-share': () => openShare('meal', photoHooks.viewerMealId()),
  'share-meal': el => openShare('meal', el.dataset.id),
  'share-day': () => openShare('day', selectedDate()),
  'share-send': sendShare,
  'share-save': saveShare
});
CHANGE_HANDLERS.shareGoals = () => buildShareImage();
modal.onClose.shareModal = () => {
  share.seq++;
  if (share.url) { URL.revokeObjectURL(share.url); share.url = null; }
  share.blob = null;
  const preview = $('#sharePreview');
  if (preview) { preview.removeAttribute('src'); preview.alt = ''; }
};
