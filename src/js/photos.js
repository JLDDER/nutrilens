'use strict';
/* =====================================================================
 * NutriLens AI — meal photos and share images (loaded after app.js)
 * ---------------------------------------------------------------------
 * Sections:
 *   P1. Photo storage   IndexedDB; localStorage is far too small for photos
 *   P2. Hooks           `photos.*`, the only functions app.js calls
 *   P3. Photo viewer    full screen, swipe between angles, tap to zoom
 *   P4. Share images    drawn on a canvas on the device
 *   P5. Share sheet     preview first, then the system share sheet or a download
 *   P6. Wiring          registers its actions and handlers in app.js's tables
 *
 * Why images and not links: every record lives only in this browser, so a link
 * could not show anything to the person it is sent to.
 *
 * Data model: a saved meal keeps `photoId` = the id of the analysis job whose
 * photos were stored (one IndexedDB record per job: { id, date, savedAt, images }).
 * ===================================================================== */

/* ── P1. Photo storage ──────────────────────────────────────────────── */
const PHOTO_DATA_URL_RE = /^data:image\/(jpeg|png|webp);base64,/i;
const PHOTO_CACHE_MAX = 40;
const photoStore = {
  dbPromise: null,
  open() {
    this.dbPromise ??= new Promise((resolve, reject) => {
      if (typeof indexedDB === 'undefined') return reject(new Error('IndexedDB unavailable'));
      const req = indexedDB.open(CONFIG.photos.dbName, 1);
      req.onupgradeneeded = () => req.result.createObjectStore('photos', { keyPath: 'id' }).createIndex('date', 'date');
      req.onsuccess = () => {
        const idb = req.result;
        idb.onclose = () => { this.dbPromise = null; };
        idb.onversionchange = () => { idb.close?.(); this.dbPromise = null; };
        resolve(idb);
      };
      req.onerror = () => reject(req.error);
    }).catch(err => { this.dbPromise = null; throw err; });     // allow a later retry
    return this.dbPromise;
  },
  /** Runs `fn(objectStore)` in one transaction; resolves with the result of the request `fn` returns. */
  async run(mode, fn) {
    const idb = await this.open();
    return new Promise((resolve, reject) => {
      let tx, req;
      try { tx = idb.transaction('photos', mode); req = fn(tx.objectStore('photos')); }
      catch (err) { this.dbPromise = null; return reject(err); }
      tx.oncomplete = () => resolve(req?.result);
      tx.onerror = tx.onabort = () => reject(tx.error);
    });
  },
  put: record => photoStore.run('readwrite', s => s.put(record)),
  get: id => photoStore.run('readonly', s => s.get(id)),
  count: () => photoStore.run('readonly', s => s.count()),
  keys: () => photoStore.run('readonly', s => s.getAllKeys()),
  /** Ids of photos of meals dated before `date` (YYYY-MM-DD). */
  keysBefore: date => photoStore.run('readonly', s => s.index('date').getAllKeys(IDBKeyRange.upperBound(date, true))),
  remove: ids => photoStore.run('readwrite', s => { ids.forEach(id => s.delete(id)); }),
  clear: () => photoStore.run('readwrite', s => s.clear())
};

/**
 * Claude build: the artifact's browser storage may be emptied when the app is reopened, so each logged meal's top
 * view is also kept in the viewer's private cloud collection data/users/<id>/photos/items/<photoId>, shrunk to
 * CONFIG.photos.cloudPx (about 40 KB; documents may hold 256 KiB, the whole database 100 MB). Side views and labels
 * are only needed for the analysis. The ids kept there are listed in STORAGE_KEYS.photoCloud (synced like any
 * record), so photos of deleted or expired meals are removed without reading the collection.
 */
const cloudPhotos = {
  timer: null, running: false, again: false, booted: false,
  pending: new Map(),            // photos not (yet) in IndexedDB: from a backup file, or when this browser cannot store them
  goneSince: new Map(),          // photo id → when its meal disappeared; deleted only after the undo time has passed
  col: () => (IS_CLAUDE ? cloud.photoCol : null),
  /** Ids of the photos in the cloud (STORAGE_KEYS.photoCloud is { id: change time }, negative once removed). */
  ids() { return Object.entries(JSON.parse(mergeStampMap(store.str(STORAGE_KEYS.photoCloud), null))).filter(([, ts]) => ts > 0).map(([id]) => id); },
  mark(id, present) {
    const map = JSON.parse(mergeStampMap(store.str(STORAGE_KEYS.photoCloud), null)), ts = cloud.clock();
    map[id] = present ? ts : -ts;
    store.setStr(STORAGE_KEYS.photoCloud, JSON.stringify(map));
  },
  /** A JPEG data URL at most `px` on its long side. */
  shrink: (src, px, quality) => new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const k = Math.min(1, px / Math.max(img.width, img.height));
      const c = Object.assign(document.createElement('canvas'), { width: Math.round(img.width * k), height: Math.round(img.height * k) });
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      resolve(c.toDataURL('image/jpeg', quality));
    };
    img.onerror = reject; img.src = src;
  }),
  /** Resolves [src] when found, [] when confirmed missing/invalid, or null on network/unavailable error (do not cache). */
  async fetch(id) {
    const col = this.col(); if (!col) return null;
    try {
      const snap = await col.doc(id).get();
      const src = snap.exists ? snap.data()?.src : '';
      if (typeof src !== 'string' || !PHOTO_DATA_URL_RE.test(src)) return [];
      photoStore.put({ id, date: snap.data().date || todayStr(), savedAt: Date.now(), images: [src] }).catch(() => {});
      return [src];
    } catch { return null; }
  },
  /** Uploads the photos of logged meals not yet in the cloud and deletes those no longer wanted. One write at a time. */
  async sync() {
    const col = this.col(); if (!col) return;
    if (this.running) { this.again = true; return; }
    this.running = true;
    try {
      const cutoff = photoRetention() === 'days' ? shiftDate(todayStr(), -CONFIG.photos.retentionDays) : '';
      const wanted = new Map(db.meals().filter(m => m.photoId && !m.demo && m.date >= cutoff).map(m => [m.photoId, m.date]));
      const have = new Set(this.ids());
      for (const [id, date] of wanted) {
        this.goneSince.delete(id);
        if (have.has(id)) { cloudPhotos.pending.delete(id); continue; }
        try {                                                          // one bad photo must not stop the others
          const stored = await photoStore.get(id).then(r => r?.images || []).catch(() => []);
          const images = stored.length ? stored : cloudPhotos.pending.get(id) || [];
          if (!images.length) continue;                                // not on this device: another device sends it
          let src = await this.shrink(images[0], CONFIG.photos.cloudPx, 0.7);
          if (src.length > 200_000) src = await this.shrink(images[0], CONFIG.photos.cloudPx, 0.45);
          await col.doc(id).set({ date, src });
          cloudPhotos.pending.delete(id);
          have.add(id); this.mark(id, true);
        } catch (err) { console.warn('[NutriLens] cloud photo skipped', id, err); }
      }
      // A meal just deleted may come back with "Undo": its photo is deleted only once the undo time is over.
      const wait = CONFIG.ui.undoToastMs + 3000, now = Date.now();
      let later = false;
      for (const id of [...have]) {
        if (wanted.has(id)) continue;
        if (!this.goneSince.has(id)) this.goneSince.set(id, this.booted ? now : 0);
        if (now - this.goneSince.get(id) < wait) { later = true; continue; }
        try {
          await col.doc(id).delete();
          have.delete(id); this.mark(id, false); this.goneSince.delete(id);
        } catch (err) { console.warn('[NutriLens] cloud photo not deleted', id, err); }
      }
      this.booted = true;
      if (later) { clearTimeout(this.timer); this.timer = setTimeout(() => this.sync(), wait); }
    } catch (err) { console.warn('[NutriLens] cloud photos', err); } finally {
      this.running = false;
      if (this.again) { this.again = false; this.sync(); }
    }
  }
};

const ANGLE_LABELS = ['photoAngle1', 'photoAngle2', 'photoAngle3'];
/** Loaded photos by id ([] = known to be missing), LRU-capped so re-renders stay fast without unbounded RAM growth. */
const photoCache = new Map();
const photoSlotsCache = new Map();
const inFlight = new Map();
let cacheGen = 0;
const normalizePhotoSlots = (slots, len) => (Array.isArray(slots) && slots.length === len
  && slots.every(s => Number.isInteger(s) && s >= 0 && s < ANGLE_LABELS.length) ? [...slots] : null);
function cachePhoto(id, images, slots = undefined) {
  photoCache.delete(id);
  photoCache.set(id, images);
  if (slots !== undefined) {
    photoSlotsCache.delete(id);
    photoSlotsCache.set(id, slots);
  }
  while (photoCache.size > PHOTO_CACHE_MAX) {
    const oldest = photoCache.keys().next().value;
    photoCache.delete(oldest);
    photoSlotsCache.delete(oldest);
  }
}
async function loadPhotos(id) {
  if (!id) return [];
  if (photoCache.has(id)) {
    const hit = photoCache.get(id);
    cachePhoto(id, hit);
    return hit;
  }
  if (inFlight.has(id)) return inFlight.get(id);
  const gen = cacheGen;
  const p = (async () => {
    let images = [], slots = null, idbFailed = false;
    try {
      const rec = await photoStore.get(id);
      images = rec?.images || [];
      slots = normalizePhotoSlots(rec?.slots, images.length);
    } catch { idbFailed = true; }
    if (!images.length && IS_CLAUDE) {
      if (!cloud.photoCol) return [];                                  // not connected yet: try again on the next render
      const fetched = await cloudPhotos.fetch(id);
      if (fetched === null) return [];                                 // fetch error: never cache []
      images = fetched;
    }
    if (!images.length && idbFailed) return [];                        // IndexedDB error + no cloud hit: never cache []
    if (gen === cacheGen) cachePhoto(id, images, slots);
    return images;
  })().finally(() => { if (inFlight.get(id) === p) inFlight.delete(id); });
  inFlight.set(id, p);
  return p;
}
const photoRetention = () => (store.str(STORAGE_KEYS.photoRetention) === 'forever' ? 'forever' : 'days');

/* ── P2. Hooks used by app.js ───────────────────────────────────────── */
const photos = {
  /** A new analysis job: keep its photos (`images`: the copies to keep, which can be smaller than those sent to the
   *  model; default the job's own). Failure only means the meal will have no photo. */
  async saveForJob(job, images = job.images) {
    if (!images.length) return true;
    try {
      const slots = normalizePhotoSlots(job?.slots, images.length);
      cachePhoto(job.id, [...images], slots);
      if (IS_CLAUDE) cloudPhotos.pending.set(job.id, [...images]);   // the cloud copy does not depend on IndexedDB
      await photoStore.put({ id: job.id, date: job.date, savedAt: Date.now(), images: [...images], ...(slots ? { slots } : {}) });
      navigator.storage?.persist?.().catch(() => {});              // ask the browser not to evict the data
      return true;
    } catch (err) {
      console.warn('[NutriLens] photos not saved', err);
      return false;
    }
  },

  /** Reloads stored images for an interrupted or failed job when retrying after reload. */
  async getForJob(id) {
    try {
      const rec = await photoStore.get(id);
      return Array.isArray(rec?.images) ? [...rec.images] : [];
    } catch { return []; }
  },

  /** Fills thumbnails synchronously from photoCache when warm (no flicker), and loads cold ones in parallel. */
  decorate(root) {
    const apply = (el, images) => {
      if (!images?.length || el.isConnected === false) return;
      const img = $('img', el);
      if (img) img.src = images[0];
      el.classList.remove('hidden');
    };
    const pending = [];
    for (const el of $$('[data-photo-thumb]', root)) {
      const id = el.dataset?.photoThumb;
      if (!id) continue;
      if (photoCache.has(id)) {
        const hit = photoCache.get(id);
        cachePhoto(id, hit);                                         // keep LRU order fresh
        apply(el, hit);                                              // synchronous: zero flicker on re-renders
      } else {
        pending.push(loadPhotos(id).then(images => apply(el, images)));
      }
    }
    return pending.length ? Promise.all(pending).then(() => undefined) : Promise.resolve();
  },

  /** Startup housekeeping: deletes photos past the retention period and photos no meal or job uses. */
  async prune() {
    try {
      const latestMealDate = new Map();
      for (const m of db.meals()) {
        if (!m.photoId) continue;
        const prev = latestMealDate.get(m.photoId);
        if (!prev || m.date > prev) latestMealDate.set(m.photoId, m.date);
      }
      const jobIds = new Set(state.jobs.map(j => j.id).filter(Boolean));
      const used = new Set([...latestMealDate.keys(), ...jobIds]);
      const orphans = (await photoStore.keys()).filter(id => !used.has(id));
      const cutoff = photoRetention() === 'days' ? shiftDate(todayStr(), -CONFIG.photos.retentionDays) : '';
      const expired = cutoff
        ? (await photoStore.keysBefore(cutoff)).filter(id => {
          if (jobIds.has(id)) return false;
          const latest = latestMealDate.get(id);
          return !latest || latest < cutoff;                           // keep shared photoId if any referencing meal is recent
        }) : [];
      const ids = [...new Set([...orphans, ...expired])];
      if (!ids.length) return;
      await photoStore.remove(ids);
      ids.forEach(id => { photoCache.delete(id); photoSlotsCache.delete(id); });
      renderAll();
    } catch { /* IndexedDB unavailable: nothing to prune */ }
  },

  /** For the backup file: the stored photos of these ids (missing ones are skipped). */
  async exportFor(ids, onProgress) {
    const list = [...new Set(ids.filter(Boolean))], out = [];
    let done = 0;
    // A few at a time: the Claude build reads the photos only kept in the cloud one by one over the network.
    const one = async id => {
      const rec = await photoStore.get(id).catch(() => null);
      if (rec?.images?.length) {
        const slots = normalizePhotoSlots(rec.slots, rec.images.length);
        out.push({ id, date: rec.date, images: rec.images, ...(slots ? { slots } : {}) });
      } else {
        const fromCloud = IS_CLAUDE ? (await cloudPhotos.fetch(id)) || [] : [];   // the Claude build: also the photos only in the cloud
        if (fromCloud.length) out.push({ id, date: db.meals().find(m => m.photoId === id)?.date || todayStr(), images: fromCloud });
      }
      if (++done % 5 === 0 || done === list.length) onProgress?.(done, list.length);
    };
    for (let i = 0; i < list.length; i += 6) await Promise.all(list.slice(i, i + 6).map(one));
    return out;
  },

  /** From a backup file: photos are kept on this device; the Claude build also sends each logged meal's top view to
   *  the cloud, from the file itself when this browser cannot store it. Anything malformed is skipped. */
  async importList(list) {
    const ok = p => typeof p?.id === 'string' && /^[\w-]{1,40}$/.test(p.id) && Array.isArray(p.images)
      && p.images.length && p.images.every(src => typeof src === 'string' && PHOTO_DATA_URL_RE.test(src) && src.length < 4_000_000);
    for (const p of list.filter(ok)) {
      const imgs = p.images.slice(0, 3);
      const slots = normalizePhotoSlots(p.slots, imgs.length);
      const rec = { id: p.id, date: DATE_RE.test(p.date) ? p.date : todayStr(), savedAt: Date.now(), images: imgs, ...(slots ? { slots } : {}) };
      cachePhoto(rec.id, rec.images, slots);
      if (IS_CLAUDE) cloudPhotos.pending.set(rec.id, rec.images);
      await photoStore.put(rec).catch(() => {});
    }
    renderAll(); photos.scheduleCloudSync();
  },

  /** Claude build: after meals change, bring the cloud photos in line (a burst of changes makes one pass). */
  scheduleCloudSync() {
    if (!IS_CLAUDE) return;
    clearTimeout(cloudPhotos.timer); cloudPhotos.timer = setTimeout(() => cloudPhotos.sync(), 1000);
  },

  /** "Delete all data" (not undoable: the cloud photos go at once). */
  clear() {
    cacheGen++; photoCache.clear(); photoSlotsCache.clear(); inFlight.clear();
    if (IS_CLAUDE) { cloudPhotos.ids().forEach(id => cloudPhotos.goneSince.set(id, 0)); photos.scheduleCloudSync(); }
    return photoStore.clear().catch(() => {});
  },

  /** Photo section of the data modal: retention choice and how much is stored. */
  async renderSettings() {
    const select = $('#photoRetention'); if (!select) return;
    select.value = photoRetention();
    $('#photoForeverWarn').classList.toggle('hidden', select.value !== 'forever');
    try {
      const [count, estimate] = await Promise.all([photoStore.count(), navigator.storage?.estimate?.().catch(() => null)]);
      $('#photoUsage').textContent = IS_CLAUDE ? t('photoCloudCount', { n: cloudPhotos.ids().length })   // what survives is the cloud copy
        : estimate?.usage ? t('photoUsage', { n: count, mb: Math.max(0.1, estimate.usage / 1048576).toFixed(1) }) : t('photoCount', { n: count });
    } catch { $('#photoUsage').textContent = t('photoUnavailable'); }
  },
  onRetentionChange(el) {
    store.setStr(STORAGE_KEYS.photoRetention, el.value === 'forever' ? 'forever' : 'days');
    (el.value === 'forever' ? Promise.resolve() : photos.prune()).then(photos.renderSettings);
    photos.scheduleCloudSync();
  }
};

/* ── P3. Photo viewer ───────────────────────────────────────────────── */
const SWIPE_MIN_PX = 50;
const viewer = { mealId: null, mealName: '', images: [], slots: null, idx: 0, touchStart: null };
let viewSeq = 0;

function setPhotoZoom(zoomed) {
  const img = $('#photoImg'); if (!img) return;
  const on = zoomed === undefined ? !img.classList.contains('zoomed') : Boolean(zoomed);
  img.classList.toggle('zoomed', on);
  const btn = $('#photoZoomBtn');
  if (btn) {
    const key = on ? 'photoZoomOut' : 'photoZoomIn';
    btn.setAttribute('aria-pressed', String(on));
    btn.setAttribute('aria-label', t(key));
    btn.title = t(key);
    if (btn.dataset) { btn.dataset.i18nAriaLabel = key; btn.dataset.i18nTitle = key; }
    btn.querySelector?.('use')?.setAttribute?.('href', on ? '#i-zoom-out' : '#i-zoom-in');
  }
  const scroller = $('#photoScroller');
  if (scroller) {
    const center = () => {
      if (on) {
        const dx = (scroller.scrollWidth || 0) - (scroller.clientWidth || 0);
        const dy = (scroller.scrollHeight || 0) - (scroller.clientHeight || 0);
        scroller.scrollLeft = Math.max(0, Math.round(dx / 2));
        scroller.scrollTop = Math.max(0, Math.round(dy / 2));
      } else {
        scroller.scrollTo?.(0, 0);
      }
    };
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(center);
    else center();
  }
}

async function openPhotoViewer(mealId) {
  const meal = db.meals().find(m => m.id === mealId); if (!meal) return;
  const seq = ++viewSeq, modalSeq = modal.seq;
  const images = await loadPhotos(meal.photoId);
  if (seq !== viewSeq || modal.seq !== modalSeq) return;
  if (!images.length) return toast(t(meal.photoId ? 'photoGone' : 'photoNone'), 'error');
  let slots = photoSlotsCache.has(meal.photoId) ? photoSlotsCache.get(meal.photoId) : null;
  if (meal.photoId && !photoSlotsCache.has(meal.photoId)) {
    const rec = await photoStore.get(meal.photoId).catch(() => null);
    if (seq !== viewSeq || modal.seq !== modalSeq) return;
    slots = normalizePhotoSlots(rec?.slots, images.length);
    if (slots) photoSlotsCache.set(meal.photoId, slots);
  }
  Object.assign(viewer, { mealId, mealName: meal.name || '', images, slots, idx: 0 });
  $('#photoTitle').textContent = meal.name;
  renderPhotoViewer();
  modal.close(); modal.open('photoModal');
}
function renderPhotoViewer() {
  const { images, slots, idx } = viewer, img = $('#photoImg');
  img.src = images[idx];
  const angle = t(ANGLE_LABELS[slots?.[idx] ?? idx] || ANGLE_LABELS[0]);
  const mealName = viewer.mealName || $('#photoTitle')?.textContent || '';
  img.alt = mealName ? `${mealName} — ${angle}` : angle;
  setPhotoZoom(false);
  $('#photoScroller').scrollTo(0, 0);
  $('#photoCounter').textContent = images.length > 1 ? t('photoCounter', { i: idx + 1, n: images.length, name: angle }) : '';
  $$('[data-action="photo-prev"], [data-action="photo-next"]').forEach(b => b.classList.toggle('hidden', images.length < 2));
}
function stepPhoto(delta) {
  if (viewer.images.length < 2) return;
  viewer.idx = (viewer.idx + delta + viewer.images.length) % viewer.images.length;
  renderPhotoViewer();
}

/* ── P4. Share images ───────────────────────────────────────────────── */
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
  const height = Math.max(1, Math.ceil(await paint(document.createElement('canvas').getContext('2d'))));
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

/** One meal: photo, date, name, kcal, P / C / F and the food items. */
async function renderMealShare(meal) {
  const [first] = await loadPhotos(meal.photoId);
  const photo = first ? await loadImage(first).catch(() => null) : null;
  const { w, pad } = SHARE, inner = w - 2 * pad;
  return paintCanvas(ctx => {
    let y;
    if (photo) { drawCover(ctx, photo, 0, 0, w, SHARE.mealPhotoH); y = SHARE.mealPhotoH; }
    else {
      drawPlateMark(ctx, pad + 26, 72, 24, { brand: true });
      drawRun(ctx, pad + 66, 84, [['NutriLens AI', 34, 700, SHARE.green]]);
      ctx.fillStyle = SHARE.line; ctx.fillRect(pad, 128, inner, 2);
      y = 132;
    }

    y += 56;
    drawRun(ctx, pad, y, [[`${shareDateLabel(meal.date)}  ${meal.time}  ·  ${periodText(meal.time)}`, 32, 400, SHARE.muted]]);
    y += 24;
    setFont(ctx, 56, 700); ctx.fillStyle = SHARE.ink;
    for (const line of wrapLines(ctx, meal.name, inner, 2)) { y += 72; ctx.fillText(line, pad, y); }
    y += 116;
    drawRun(ctx, pad, y, [[fmtNum(meal.cal), 112, 700, SHARE.green], [' kcal', 44, 700, SHARE.green]]);
    y += 48;
    y += drawMacros(ctx, pad, y, inner, meal, null) + 40;

    const shown = meal.items.slice(0, CONFIG.share.maxItems);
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
      if (meal.items.length > shown.length) {
        y += 50; drawRun(ctx, pad, y, [[t('shareMoreItems', { n: meal.items.length - shown.length }), 28, 400, SHARE.muted]]);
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
  drawRun(ctx, tx, ty + 34, [[`${meal.time}  ·  ${periodText(meal.time)}`, 28, 400, SHARE.muted]]);
  setFont(ctx, 38, 700); ctx.fillStyle = SHARE.ink;
  wrapLines(ctx, meal.name, inner - thumb - 28, 2).forEach((line, i) => ctx.fillText(line, tx, ty + 86 + i * 48));
  const macroStr = `   P ${fmtNum(meal.p)} g · C ${fmtNum(meal.c)} g · F ${fmtNum(meal.f)} g`;
  drawRun(ctx, tx, ty + 178, [[`${fmtNum(meal.cal)} kcal`, 30, 700, SHARE.green], [macroStr, 26, 400, SHARE.muted]]);
  return cardH + 24;
}
/** A whole day as one long image: every meal is included, the image grows with the day. */
async function renderDayShare(date, showGoals) {
  const meals = db.meals().filter(m => m.date === date).sort((a, b) => a.time.localeCompare(b.time));
  const goals = db.goalsFor(date), total = sumNutrients(meals);
  const thumbs = await Promise.all(meals.map(async m => {
    const [first] = await loadPhotos(m.photoId);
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

/* ── P5. Share sheet ────────────────────────────────────────────────────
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
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', CONFIG.share.jpegQuality));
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

/* ── P6. Wiring ─────────────────────────────────────────────────────── */
registerPhotoHooks(photos);
Object.assign(ACTIONS, {
  'view-photos': el => openPhotoViewer(el.dataset.id),
  'photo-prev': () => stepPhoto(-1),
  'photo-next': () => stepPhoto(1),
  'photo-zoom': () => setPhotoZoom(),
  'photo-share': () => openShare('meal', viewer.mealId),
  'share-meal': el => openShare('meal', el.dataset.id),
  'share-day': () => openShare('day', selectedDate()),
  'share-send': sendShare,
  'share-save': saveShare
});
Object.assign(CHANGE_HANDLERS, {
  photoRetention: el => photos.onRetentionChange(el),
  shareGoals: () => buildShareImage()
});
Object.assign(modal.onClose, {
  shareModal: () => {
    share.seq++;
    if (share.url) { URL.revokeObjectURL(share.url); share.url = null; }
    share.blob = null;
    const preview = $('#sharePreview');
    if (preview) { preview.removeAttribute('src'); preview.alt = ''; }
  }
});

document.addEventListener('keydown', e => {
  if (!modal.isOpen('photoModal')) return;
  if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') stepPhoto(e.key === 'ArrowLeft' ? -1 : 1);
  else if (e.key === '+' || e.key === '=') { e.preventDefault(); setPhotoZoom(true); }
  else if (e.key === '-' || e.key === '_') { e.preventDefault(); setPhotoZoom(false); }
});
window.addEventListener('DOMContentLoaded', async () => {
  // Swipe left / right between angles, swipe down to close. Ignored while zoomed, where a swipe pans the image.
  const scroller = $('#photoScroller');
  scroller.addEventListener('touchstart', e => {
    viewer.touchStart = e.touches.length === 1 ? { x: e.touches[0].clientX, y: e.touches[0].clientY } : null;
  }, { passive: true });
  scroller.addEventListener('touchend', e => {
    const start = viewer.touchStart; viewer.touchStart = null;
    if (!start || $('#photoImg').classList.contains('zoomed')) return;
    const dx = e.changedTouches[0].clientX - start.x, dy = e.changedTouches[0].clientY - start.y;
    if (Math.abs(dx) > SWIPE_MIN_PX && Math.abs(dx) > Math.abs(dy)) stepPhoto(dx < 0 ? 1 : -1);
    else if (dy > SWIPE_MIN_PX * 2) modal.close();
  }, { passive: true });
  await appBooted;                     // pruning needs the meals, which the Claude build reads from the cloud first
  await photos.prune();
  photos.scheduleCloudSync();
});
