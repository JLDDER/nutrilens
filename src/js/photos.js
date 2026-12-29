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
const PHOTO_DATA_URL_RE = /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/i;
const PHOTO_CACHE_MAX = 40;
const DRAFT_PREFIX = 'draft-';
const pendingWrites = new Set();
const isDraftKey = id => typeof id === 'string' && id.startsWith(DRAFT_PREFIX);
const isStaleIdbError = err => err?.name === 'InvalidStateError' || err?.name === 'AbortError'
  || /InvalidStateError|connection.*clos|database.*clos/i.test(String(err?.message || ''));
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
  async runOnce(mode, fn) {
    const idb = await this.open();
    return new Promise((resolve, reject) => {
      let tx, req;
      try { tx = idb.transaction('photos', mode); req = fn(tx.objectStore('photos')); }
      catch (err) { this.dbPromise = null; return reject(err); }
      tx.oncomplete = () => resolve(req?.result);
      tx.onerror = tx.onabort = () => reject(tx.error || new DOMException('Transaction aborted', 'AbortError'));
    });
  },
  /** Runs `fn(objectStore)` in one transaction, retrying once if iOS Safari closed the cached IDB handle. */
  async run(mode, fn) {
    try {
      return await this.runOnce(mode, fn);
    } catch (err) {
      if (!isStaleIdbError(err)) throw err;
      this.dbPromise = null;
      return this.runOnce(mode, fn);
    }
  },
  put: record => photoStore.run('readwrite', s => s.put(record)),
  get: id => photoStore.run('readonly', s => s.get(id)),
  count: () => photoStore.run('readonly', s => s.count()),
  keys: () => photoStore.run('readonly', s => s.getAllKeys()),
  /** Ids of photos of meals dated before `date` (YYYY-MM-DD). */
  keysBefore: date => photoStore.run('readonly', s => s.index('date').getAllKeys(IDBKeyRange.upperBound(date, true))),
  remove: ids => (ids?.length ? photoStore.run('readwrite', s => { ids.forEach(id => s.delete(id)); }) : Promise.resolve()),
  clear: () => photoStore.run('readwrite', s => s.clear())
};

/* Populated by js/cloud.js via registerCloudPhotos in dev, tests, and --claude builds. */
let cloudPhotos = {
  timer: null, running: false, again: false, booted: false,
  pending: new Map(), goneSince: new Map(),
  col: () => null, ids: () => [], mark() {}, fetch: async () => null, sync: async () => {}
};
function registerCloudPhotos(factory) {
  if (typeof factory === 'function') {
    cloudPhotos = factory({ store: photoStore, getRetention: photoRetention, dataUrlRe: PHOTO_DATA_URL_RE });
  }
}

const ANGLE_LABELS = ['photoAngle1', 'photoAngle2', 'photoAngle3'];
/** Loaded photos by id ([] = known to be missing), LRU-capped by record count AND total images for mobile RAM safety. */
const photoCache = new Map();
const photoSlotsCache = new Map();
const photoCaptionsCache = new Map();
const inFlight = new Map();
let cacheGen = 0;
const normalizePhotoSlots = (slots, len) => (Array.isArray(slots) && slots.length === len
  && slots.every(s => Number.isInteger(s) && s >= 0 && s < ANGLE_LABELS.length) ? [...slots] : null);
const normalizePhotoCaptions = (caps, len) => (Array.isArray(caps) && caps.length === len
  ? caps.map(c => (typeof c === 'string' ? c.slice(0, 48) : '')) : null);
function cachedImageCount() {
  let n = 0;
  for (const imgs of photoCache.values()) n += imgs.length;
  return n;
}
function cachePhoto(id, images, slots = undefined, captions = undefined) {
  photoCache.delete(id);
  photoCache.set(id, images);
  if (slots !== undefined) { photoSlotsCache.delete(id); photoSlotsCache.set(id, slots); }
  if (captions !== undefined) { photoCaptionsCache.delete(id); photoCaptionsCache.set(id, captions); }
  const maxImgs = CONFIG.photos.cacheMaxImages || 45;
  while (photoCache.size > PHOTO_CACHE_MAX || (photoCache.size > 1 && cachedImageCount() > maxImgs)) {
    const oldest = photoCache.keys().next().value;
    photoCache.delete(oldest);
    photoSlotsCache.delete(oldest);
    photoCaptionsCache.delete(oldest);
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
    let images = [], slots = null, captions = null, idbFailed = false;
    try {
      const rec = await photoStore.get(id);
      images = rec?.images || [];
      slots = normalizePhotoSlots(rec?.slots, images.length);
      captions = normalizePhotoCaptions(rec?.captions, images.length);
    } catch { idbFailed = true; }
    if (!images.length && IS_CLAUDE) {
      if (!cloud.photoCol) return [];                                  // not connected yet: try again on the next render
      const fetched = await cloudPhotos.fetch(id);
      if (fetched === null) return [];                                 // fetch error: never cache []
      images = fetched;
    }
    if (!images.length && idbFailed) return [];                        // IndexedDB error + no cloud hit: never cache []
    if (gen === cacheGen) cachePhoto(id, images, slots, captions);
    return images;
  })().finally(() => { if (inFlight.get(id) === p) inFlight.delete(id); });
  inFlight.set(id, p);
  return p;
}
const photoRetention = () => db.photoRetention();

/** Collects active `draft-<pid>` keys from capture.js so startup prune never deletes live drafts. */
function activeDraftPhotoKeys() {
  const keys = new Set();
  if (typeof activeDraftPhotoIds === 'function') {
    for (const pid of activeDraftPhotoIds()) keys.add(DRAFT_PREFIX + pid);
  }
  return keys;
}

/* ── P2. Hooks used by app.js ───────────────────────────────────────── */
const photos = {
  /** A new analysis job: keep its photos (`images`: the copies to keep, which can be smaller than those sent to the
   *  model; default the job's own). Failure only means the meal will have no photo. */
  async saveForJob(job, images = job.images) {
    if (!images.length) return true;
    pendingWrites.add(job.id);
    try {
      const capped = images.slice(0, CONFIG.photos.maxPerMeal);
      const slots = normalizePhotoSlots(job?.slots, capped.length);
      const captions = normalizePhotoCaptions(job?.photoCaptions, capped.length);
      cachePhoto(job.id, capped, slots, captions);
      if (IS_CLAUDE) cloudPhotos.pending.set(job.id, capped.slice(0, 1));   // cloud keeps only the lead photo
      await photoStore.put({
        id: job.id, date: job.date, savedAt: Date.now(), images: capped,
        ...(slots ? { slots } : {}), ...(captions ? { captions } : {})
      });
      navigator.storage?.persist?.().catch(() => {});              // ask the browser not to evict the data
      return true;
    } catch (err) {
      console.warn('[NutriLens] photos not saved', err);
      return false;
    } finally {
      pendingWrites.delete(job.id);
    }
  },

  /** Reloads stored images for an interrupted or failed job when retrying after reload. */
  async getForJob(id) {
    try {
      const rec = await photoStore.get(id);
      if (Array.isArray(rec?.images) && rec.images.length) return [...rec.images];
    } catch { /* fall through to in-memory photoCache when IDB is unavailable */ }
    const cached = photoCache.get(id);
    return Array.isArray(cached) ? [...cached] : [];
  },

  /** Persists a single local draft photo under `draft-<pid>` so burst shots never rewrite the whole draft set. */
  async putDraftPhoto(pid, rec) {
    if (!pid || !rec?.data || !PHOTO_DATA_URL_RE.test(rec.data)) return false;
    const key = DRAFT_PREFIX + pid;
    pendingWrites.add(key);
    try {
      await photoStore.put({
        id: key, date: DATE_RE.test(rec.date) ? rec.date : todayStr(), savedAt: Date.now(),
        data: rec.data, thumb: rec.thumb || rec.data, tinyThumb: rec.tinyThumb || '', info: rec.info || null
      });
      navigator.storage?.persist?.().catch(() => {});
      return true;
    } catch { return false; }
    finally { pendingWrites.delete(key); }
  },

  async getDraftPhoto(pid) {
    if (!pid) return null;
    try { return (await photoStore.get(DRAFT_PREFIX + pid)) || null; } catch { return null; }
  },

  async getDraftPhotos(pids) {
    const out = new Map();
    const list = [...new Set((pids || []).filter(Boolean))];
    for (let i = 0; i < list.length; i += 4) {
      const batch = await Promise.all(list.slice(i, i + 4).map(async pid => [pid, await photos.getDraftPhoto(pid)]));
      for (const [pid, rec] of batch) if (rec) out.set(pid, rec);
    }
    return out;
  },

  async deleteDraftPhotos(pids) {
    const keys = [...new Set((pids || []).filter(Boolean))].map(pid => DRAFT_PREFIX + pid);
    if (!keys.length) return;
    await photoStore.remove(keys).catch(() => {});
  },

  async listDraftPhotoIds() {
    try {
      return (await photoStore.keys()).filter(isDraftKey).map(k => k.slice(DRAFT_PREFIX.length));
    } catch { return []; }
  },

  /**
   * Copy-on-write merge: combines existing meal photos (if any) with extraImages under a fresh photoId,
   * leaving `targetPhotoId` immutable so Undo and copied meals sharing `targetPhotoId` are never corrupted.
   */
  async appendToMeal(targetPhotoId, extraImages, { date = todayStr(), captions = null } = {}) {
    const incoming = (extraImages || []).filter(s => typeof s === 'string' && PHOTO_DATA_URL_RE.test(s));
    if (!incoming.length) return targetPhotoId ? { photoId: targetPhotoId, count: 0 } : null;
    const id = uid();
    pendingWrites.add(id);
    try {
      const prevImgs = targetPhotoId ? await loadPhotos(targetPhotoId) : [];
      const prevRec = targetPhotoId ? await photoStore.get(targetPhotoId).catch(() => null) : null;
      const merged = [...prevImgs, ...incoming].slice(0, CONFIG.photos.maxPerMeal);
      const cachedCaps = targetPhotoId && photoCaptionsCache.has(targetPhotoId) ? photoCaptionsCache.get(targetPhotoId) : null;
      const prevCaps = cachedCaps || normalizePhotoCaptions(prevRec?.captions, prevImgs.length) || prevImgs.map(() => '');
      const addCaps = Array.isArray(captions) ? captions.map(c => String(c || '').slice(0, 48)) : incoming.map(() => '');
      const mergedCaps = [...prevCaps, ...addCaps].slice(0, merged.length);
      const hasCaps = mergedCaps.some(Boolean);
      const rec = {
        id, date: prevRec?.date || (isValidDate(date) ? date : todayStr()), savedAt: Date.now(), images: merged,
        ...(hasCaps ? { captions: mergedCaps } : {})
      };
      cachePhoto(id, merged, null, hasCaps ? mergedCaps : null);
      if (IS_CLAUDE) cloudPhotos.pending.set(id, merged.slice(0, 1));
      try { await photoStore.put(rec); }
      catch (err) {
        if (!IS_CLAUDE) {
          photoCache.delete(id);
          photoCaptionsCache.delete(id);
          throw err;
        }
      }
      return { photoId: id, count: merged.length };
    } catch { return null; }
    finally { pendingWrites.delete(id); }
  },

  /** Removes a single photo record by id from IDB, caches, and cloud pending queue (used by merge Undo). */
  async removeById(id) {
    if (!id) return;
    photoCache.delete(id);
    photoSlotsCache.delete(id);
    photoCaptionsCache.delete(id);
    cloudPhotos.pending.delete(id);
    await photoStore.remove([id]).catch(() => {});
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

  /** Startup housekeeping: awaits IDB keys first, then reads live references so concurrent captures are never pruned. */
  async prune() {
    try {
      const cutoff = photoRetention() === 'days' ? shiftDate(todayStr(), -CONFIG.photos.retentionDays) : '';
      const [allKeys, oldKeys] = await Promise.all([
        photoStore.keys(),
        cutoff ? photoStore.keysBefore(cutoff) : Promise.resolve([])
      ]);
      const latestMealDate = new Map();
      for (const m of db.meals()) {
        if (!m.photoId) continue;
        const prev = latestMealDate.get(m.photoId);
        if (!prev || m.date > prev) latestMealDate.set(m.photoId, m.date);
      }
      const jobIds = new Set(state.jobs.map(j => j.id).filter(Boolean));
      const draftKeys = activeDraftPhotoKeys();
      const used = new Set([...latestMealDate.keys(), ...jobIds, ...draftKeys, ...pendingWrites]);
      const orphans = allKeys.filter(id => !used.has(id));
      const expired = oldKeys.filter(id => {
        if (jobIds.has(id) || draftKeys.has(id) || pendingWrites.has(id)) return false;
        const latest = latestMealDate.get(id);
        return !latest || latest < cutoff;                           // keep shared photoId if any referencing meal is recent
      });
      const ids = [...new Set([...orphans, ...expired])];
      if (!ids.length) return;
      await photoStore.remove(ids);
      ids.forEach(id => { photoCache.delete(id); photoSlotsCache.delete(id); photoCaptionsCache.delete(id); });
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
        const captions = normalizePhotoCaptions(rec.captions, rec.images.length);
        out.push({ id, date: rec.date, images: rec.images, ...(slots ? { slots } : {}), ...(captions ? { captions } : {}) });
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
    const ok = p => typeof p?.id === 'string' && /^[\w-]{1,40}$/.test(p.id) && !isDraftKey(p.id) && Array.isArray(p.images)
      && p.images.length && p.images.every(src => typeof src === 'string' && PHOTO_DATA_URL_RE.test(src) && src.length < 4_000_000);
    for (const p of list.filter(ok)) {
      const imgs = p.images.slice(0, CONFIG.photos.maxPerMeal);
      const slots = normalizePhotoSlots(p.slots, imgs.length);
      const captions = normalizePhotoCaptions(p.captions, imgs.length);
      const rec = {
        id: p.id, date: DATE_RE.test(p.date) ? p.date : todayStr(), savedAt: Date.now(), images: imgs,
        ...(slots ? { slots } : {}), ...(captions ? { captions } : {})
      };
      cachePhoto(rec.id, rec.images, slots, captions);
      if (IS_CLAUDE) cloudPhotos.pending.set(rec.id, rec.images.slice(0, 1));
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
    cacheGen++; photoCache.clear(); photoSlotsCache.clear(); photoCaptionsCache.clear(); inFlight.clear();
    if (IS_CLAUDE) { cloudPhotos.ids().forEach(id => cloudPhotos.goneSince.set(id, 0)); photos.scheduleCloudSync(); }
    return photoStore.clear().catch(() => {});
  },

  /** Photo section of the data modal: retention choice and how much is stored. */
  async renderSettings() {
    const select = $('#photoRetention'); if (!select) return;
    select.value = photoRetention();
    $('#photoForeverWarn').classList.toggle('hidden', select.value !== 'forever');
    if (IS_CLAUDE) {
      $('#photoUsage').textContent = t('photoCloudCount', { n: cloudPhotos.ids().length });   // what survives is the cloud copy
      return;
    }
    try {
      const [keys, estimate] = await Promise.all([photoStore.keys(), navigator.storage?.estimate?.().catch(() => null)]);
      const count = keys.filter(id => !isDraftKey(id)).length;
      $('#photoUsage').textContent = estimate?.usage
        ? t('photoUsage', { n: count, mb: Math.max(0.1, estimate.usage / 1048576).toFixed(1) })
        : t('photoCount', { n: count });
    } catch { $('#photoUsage').textContent = t('photoUnavailable'); }
  },
  onRetentionChange(el) {
    db.savePhotoRetention(el.value);
    (el.value === 'forever' ? Promise.resolve() : photos.prune()).then(photos.renderSettings);
    photos.scheduleCloudSync();
  }
};

/* ── P3. Photo viewer ───────────────────────────────────────────────── */
const SWIPE_MIN_PX = 50;
const viewer = { mealId: null, mealName: '', images: [], slots: null, captions: null, idx: 0, touchStart: null };
let viewSeq = 0;

function setPhotoZoom(zoomed) {
  const img = $('#photoImg'); if (!img) return;
  const on = zoomed === undefined ? !img.classList.contains('zoomed') : Boolean(zoomed);
  img.classList.toggle('zoomed', on);
  img.setAttribute?.('aria-pressed', String(on));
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
  let captions = photoCaptionsCache.has(meal.photoId) ? photoCaptionsCache.get(meal.photoId) : null;
  if (meal.photoId && (!photoSlotsCache.has(meal.photoId) || !photoCaptionsCache.has(meal.photoId))) {
    const rec = await photoStore.get(meal.photoId).catch(() => null);
    if (seq !== viewSeq || modal.seq !== modalSeq) return;
    slots = normalizePhotoSlots(rec?.slots, images.length);
    captions = normalizePhotoCaptions(rec?.captions, images.length);
    if (slots) photoSlotsCache.set(meal.photoId, slots);
    if (captions) photoCaptionsCache.set(meal.photoId, captions);
  }
  Object.assign(viewer, { mealId, mealName: meal.name || '', images, slots, captions, idx: 0 });
  $('#photoTitle').textContent = meal.name;
  renderPhotoViewer();
  modal.close(); modal.open('photoModal');
}
function photoViewerCaption(images, slots, captions, idx) {
  const cap = captions?.[idx];
  if (cap) return cap;
  if (images.length <= ANGLE_LABELS.length) {
    const slotKey = ANGLE_LABELS[slots?.[idx] ?? idx];
    if (slotKey) return t(slotKey);
  }
  return t('photoIndexLabel', { i: idx + 1 });
}
function renderPhotoViewer() {
  const { images, slots, captions, idx } = viewer, img = $('#photoImg');
  if (!img || !images.length) return;
  img.src = images[idx];
  const caption = photoViewerCaption(images, slots, captions, idx);
  const mealName = viewer.mealName || $('#photoTitle')?.textContent || '';
  img.alt = mealName ? `${mealName} — ${caption}` : caption;
  setPhotoZoom(false);
  $('#photoScroller').scrollTo(0, 0);
  $('#photoCounter').textContent = images.length > 1 ? t('photoCounter', { i: idx + 1, n: images.length, name: caption }) : '';
  const hint = $('#photoZoomHint');
  if (hint) {
    const key = images.length > 1 ? 'photoZoomHint' : 'photoZoomHintOne';
    if (hint.dataset) hint.dataset.i18n = key;
    hint.textContent = t(key);
  }
  $$('[data-action="photo-prev"], [data-action="photo-next"]').forEach(b => b.classList.toggle('hidden', images.length < 2));
  const strip = $('#photoFilmstrip');
  if (strip) {
    strip.classList.toggle('hidden', images.length < 2);
    if (images.length >= 2) {
      const btns = $$('[data-action="photo-jump"]', strip);
      const stripKey = `${viewer.mealId || ''}:${lang}`;
      if (btns.length === images.length && strip.dataset?.mealId === stripKey) {
        btns.forEach((b, k) => {
          const active = k === idx;
          b.setAttribute('aria-current', String(active));
          b.classList.toggle('border-emerald-400', active);
          b.classList.toggle('opacity-100', active);
          b.classList.toggle('border-white/25', !active);
          b.classList.toggle('opacity-60', !active);
        });
      } else {
        if (strip.dataset) strip.dataset.mealId = stripKey;
        strip.innerHTML = images.map((src, k) => {
          const active = k === idx;
          const cap = photoViewerCaption(images, slots, captions, k);
          const lbl = cap !== t('photoIndexLabel', { i: k + 1 }) ? `${t('photoIndexLabel', { i: k + 1 })} — ${cap}` : cap;
          return `<button type="button" data-action="photo-jump" data-idx="${k}" aria-current="${active}"
            aria-label="${esc(lbl)}"
            class="w-11 h-11 shrink-0 first:ml-auto last:mr-auto rounded-lg overflow-hidden border-2 transition-colors
                   focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400
                   ${active ? 'border-emerald-400 opacity-100' : 'border-white/25 opacity-60 hover:opacity-90'}">
            <img src="${esc(src)}" width="44" height="44" loading="lazy" decoding="async" alt="" class="w-full h-full object-cover" />
          </button>`;
        }).join('');
      }
      $('[aria-current="true"]', strip)?.scrollIntoView?.({ inline: 'center', block: 'nearest' });
      if (typeof bindScrollFade === 'function') bindScrollFade(strip);
    } else {
      if (strip.dataset) strip.dataset.mealId = '';
      strip.innerHTML = '';
    }
  }
}
function stepPhoto(delta) {
  if (viewer.images.length < 2) return;
  viewer.idx = (viewer.idx + delta + viewer.images.length) % viewer.images.length;
  renderPhotoViewer();
}
function jumpPhoto(index) {
  const i = Number(index);
  if (!Number.isInteger(i) || i < 0 || i >= viewer.images.length) return;
  viewer.idx = i;
  renderPhotoViewer();
  $(`#photoFilmstrip [data-idx="${i}"]`)?.focus?.();
}

/* ── P4. Wiring ─────────────────────────────────────────────────────── */
registerPhotoHooks(photos);
registerPhotoHooks({
  loadPhotos: id => loadPhotos(id),
  renderViewer: () => renderPhotoViewer(),
  viewerMealId: () => viewer.mealId
});
Object.assign(ACTIONS, {
  'view-photos': el => openPhotoViewer(el.dataset.id),
  'photo-prev': () => stepPhoto(-1),
  'photo-next': () => stepPhoto(1),
  'photo-jump': el => jumpPhoto(el.dataset.idx),
  'photo-zoom': () => setPhotoZoom()
});
CHANGE_HANDLERS.photoRetention = el => photos.onRetentionChange(el);
modal.onClose.photoModal = () => {
  viewSeq++;
  viewer.images = [];
  viewer.slots = null;
  viewer.captions = null;
  viewer.touchStart = null;
  const img = $('#photoImg');
  if (img) { img.removeAttribute?.('src'); img.src = ''; img.classList?.remove?.('zoomed'); }
  const strip = $('#photoFilmstrip');
  if (strip) strip.innerHTML = '';
};

document.addEventListener('keydown', e => {
  if (!modal.isOpen('photoModal')) return;
  if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') stepPhoto(e.key === 'ArrowLeft' ? -1 : 1);
  else if (e.key === '+' || e.key === '=') { e.preventDefault(); setPhotoZoom(true); }
  else if (e.key === '-' || e.key === '_') { e.preventDefault(); setPhotoZoom(false); }
  else if ((e.key === 'Enter' || e.key === ' ') && e.target?.id === 'photoImg') { e.preventDefault(); setPhotoZoom(); }
});
window.addEventListener('DOMContentLoaded', async () => {
  // Swipe left / right between angles, swipe down to close. Ignored while zoomed, where a swipe pans the image.
  const scroller = $('#photoScroller');
  scroller.addEventListener('touchstart', e => {
    viewer.touchStart = e.touches.length === 1 ? { x: e.touches[0].clientX, y: e.touches[0].clientY } : null;
  }, { passive: true });
  scroller.addEventListener('touchcancel', () => { viewer.touchStart = null; }, { passive: true });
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
