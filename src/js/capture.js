'use strict';
/* =====================================================================
 * NutriLens AI — multi-photo capture, local draft store, burst camera
 *                & one-handed course grouping (loaded before jobs.js)
 * ===================================================================== */

const DRAFT_STALE_MS = 12 * 3600_000;
const SHARE_PRESETS = [
  { val: 100, key: 'shareSolo' },
  { val: 50, key: 'shareHalf' },
  { val: 33, key: 'shareThird' },
  { val: 25, key: 'shareQuarter' },
  { val: 17, key: 'shareSixth' }
];
const SHARE_PRESET_VALS = new Set(SHARE_PRESETS.map(p => p.val));

function blankDraft() {
  return {
    v: 2, id: uid().slice(0, 10),
    date: typeof selectedDate === 'function' ? selectedDate() : todayStr(),
    time: nowTime(), timeManual: false, updatedAt: Date.now(),
    activeGroupId: null, autoCleanPool: false, staleDismissed: false,
    pool: [], groups: []
  };
}

let draftState = blankDraft();
/** pid -> { data, thumb, tinyThumb, info } kept in memory for fast renders & Claude/private-mode fallback. */
const draftMem = new Map();
let draftStorageDegraded = IS_CLAUDE;
let draftGen = 0;
let draftQueue = Promise.resolve();
let pendingIngestMode = 'auto';
let quickPhotoPid = null;
let quickPhotoSeq = 0;
let quickPhotoSkipFocus = false;
const QUICK_PHOTO_BLANK = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='1' height='1'/%3E";
let lastDiscardedPool = null;
let lastDiscardedTimer = null;

function clearDiscardedPoolSnapshot() {
  clearTimeout(lastDiscardedTimer);
  lastDiscardedTimer = null;
  lastDiscardedPool = null;
}

function enqueueDraftOp(fn) {
  draftQueue = draftQueue.then(fn, fn);
  return draftQueue;
}

function draftSelectedCount(d = draftState) {
  return (d.groups || []).reduce((sum, g) => sum + (g.photos?.length || 0), 0);
}
function draftTotalCount(d = draftState) {
  return draftSelectedCount(d) + (d.pool?.length || 0);
}
const hasLocalDraftPhotos = () => draftTotalCount() > 0;
const hasDegradedDraftWork = () => draftStorageDegraded && hasLocalDraftPhotos();

function allDraftPids(d = draftState) {
  const out = [];
  for (const p of d.pool || []) if (p?.pid) out.push(p.pid);
  for (const g of d.groups || []) for (const p of g.photos || []) if (p?.pid) out.push(p.pid);
  return out;
}

function isDraftStale(d = draftState) {
  if (!draftTotalCount(d) || d.staleDismissed) return false;
  return d.date !== todayStr() || (Date.now() - num(d.updatedAt, Date.now())) > DRAFT_STALE_MS;
}

function draftSummary() {
  const total = draftTotalCount();
  if (!total) return null;
  const firstMeta = draftState.groups.flatMap(g => g.photos)[0] || draftState.pool[0] || null;
  const lead = firstMeta ? (draftMem.get(firstMeta.pid)?.thumb || draftMem.get(firstMeta.pid)?.data || '') : '';
  return {
    total, poolCount: draftState.pool.length, selectedCount: draftSelectedCount(),
    groupCount: draftState.groups.filter(g => g.photos.length > 0).length,
    leadThumb: lead, date: draftState.date, time: draftState.time, stale: isDraftStale()
  };
}

function sanitizeDraftPhotoMeta(p) {
  if (!p || typeof p.pid !== 'string' || !/^[\w-]{1,40}$/.test(p.pid)) return null;
  return {
    pid: p.pid,
    at: num(p.at, Date.now()),
    time: TIME_RE.test(p.time) ? p.time : nowTime(),
    isLabel: Boolean(p.isLabel),
    info: p.info && typeof p.info === 'object' ? p.info : null
  };
}

function sanitizeDraftMeta(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return blankDraft();
  const seen = new Set();
  const take = p => {
    const clean = sanitizeDraftPhotoMeta(p);
    if (!clean || seen.has(clean.pid)) return null;
    seen.add(clean.pid);
    return clean;
  };
  const pool = (Array.isArray(raw.pool) ? raw.pool.map(take).filter(Boolean) : []).slice(0, CONFIG.photos.maxDraftPool);
  let selectedCount = 0;
  const groups = (Array.isArray(raw.groups) ? raw.groups : []).slice(0, CONFIG.photos.maxPerMeal).map((g, i) => {
    const cap = Math.min(CONFIG.photos.maxGroupPhotos, Math.max(0, CONFIG.photos.maxPerMeal - selectedCount));
    const gPhotos = (Array.isArray(g?.photos) ? g.photos.map(take).filter(Boolean) : []).slice(0, cap);
    selectedCount += gPhotos.length;
    return {
      id: typeof g?.id === 'string' && g.id ? g.id.slice(0, 24) : `g${i + 1}`,
      time: TIME_RE.test(g?.time) ? g.time : nowTime(),
      note: String(g?.note || '').slice(0, 120),
      sharePct: clamp(Math.round(num(g?.sharePct, 100)), 10, 150),
      customShare: Boolean(g?.customShare),
      photos: gPhotos
    };
  });
  const activeGroupId = groups.some(g => g.id === raw.activeGroupId) ? raw.activeGroupId : (groups[0]?.id || null);
  return {
    v: 2,
    id: typeof raw.id === 'string' && raw.id ? raw.id.slice(0, 24) : uid().slice(0, 10),
    date: DATE_RE.test(raw.date) ? raw.date : todayStr(),
    time: TIME_RE.test(raw.time) ? raw.time : nowTime(),
    timeManual: Boolean(raw.timeManual),
    updatedAt: num(raw.updatedAt, Date.now()),
    activeGroupId,
    autoCleanPool: Boolean(raw.autoCleanPool),
    staleDismissed: Boolean(raw.staleDismissed),
    pool,
    groups
  };
}

let draftMutationSeq = 0;

/** Saves draft metadata (never Base64) to STORAGE_KEYS.draft; flips degraded flag if localStorage rejects write. */
let draftNoteSaveTimer = null;
function flushDraftNoteSave() {
  if (!draftNoteSaveTimer) return;
  clearTimeout(draftNoteSaveTimer);
  draftNoteSaveTimer = null;
  saveDraftMeta();
}
function saveDraftMeta() {
  if (draftNoteSaveTimer) { clearTimeout(draftNoteSaveTimer); draftNoteSaveTimer = null; }
  draftMutationSeq++;
  draftState.updatedAt = Date.now();
  if (draftTotalCount() === 0) {
    db.clearDraft();
    return;
  }
  if (!IS_CLAUDE && !db.saveDraft(draftState)) draftStorageDegraded = true;
}

function findDraftPhoto(pid) {
  const poolIdx = draftState.pool.findIndex(p => p.pid === pid);
  if (poolIdx >= 0) return { photo: draftState.pool[poolIdx], loc: 'pool', index: poolIdx };
  for (const g of draftState.groups) {
    const idx = g.photos.findIndex(p => p.pid === pid);
    if (idx >= 0) return { photo: g.photos[idx], loc: 'group', group: g, index: idx };
  }
  return null;
}

function pruneEmptyDraftGroups() {
  draftState.groups = draftState.groups.filter((g, i) => g.photos.length > 0 || (i === 0 && draftState.pool.length > 0));
  if (!draftState.groups.some(g => g.id === draftState.activeGroupId)) draftState.activeGroupId = draftState.groups[0]?.id || null;
}

function ensureActiveDraftGroup(time = nowTime()) {
  if (!draftState.groups.length) {
    const g = { id: 'g_' + uid().slice(0, 6), time, note: '', sharePct: 100, customShare: false, photos: [] };
    draftState.groups.push(g);
    draftState.activeGroupId = g.id;
    return g;
  }
  let g = draftState.groups.find(x => x.id === draftState.activeGroupId);
  if (!g) {
    g = draftState.groups[0];
    draftState.activeGroupId = g.id;
  }
  return g;
}

function addDraftGroup(time = nowTime(), { allowEmptyReuse = false } = {}) {
  if (allowEmptyReuse) {
    const emptyIdx = draftState.groups.findIndex(g => g.photos.length === 0);
    if (emptyIdx >= 0) {
      draftState.activeGroupId = draftState.groups[emptyIdx].id;
      saveDraftMeta();
      refreshCaptureUI({ scrollPillIntoView: true });
      toast(t('capEmptyGroupExists', { n: emptyIdx + 1 }));
      return draftState.groups[emptyIdx];
    }
  }
  if (draftState.groups.length >= CONFIG.photos.maxPerMeal) {
    toast(t('capSelectLimit', { max: CONFIG.photos.maxPerMeal }), 'error');
    return draftState.groups.at(-1);
  }
  const g = { id: 'g_' + uid().slice(0, 6), time, note: '', sharePct: 100, customShare: false, photos: [] };
  draftState.groups.push(g);
  draftState.activeGroupId = g.id;
  saveDraftMeta();
  refreshCaptureUI({ scrollPillIntoView: true });
  return g;
}

function setActiveDraftGroup(gid) {
  const idx = draftState.groups.findIndex(g => g.id === gid);
  if (idx < 0) return;
  const g = draftState.groups[idx];
  draftState.activeGroupId = gid;
  saveDraftMeta();
  refreshCaptureUI({ scrollPillIntoView: true });
  if (g.photos.length >= CONFIG.photos.maxGroupPhotos && draftState.pool.length > 0) {
    toast(t('capGroupFullHint', { n: idx + 1, max: CONFIG.photos.maxGroupPhotos }));
  }
}

function refreshCaptureUI(opts = {}) {
  if (typeof renderUploadSlots === 'function') renderUploadSlots(opts);
  if (typeof renderAll === 'function' && $('#plateStrip')) {
    const meals = db.meals(), date = selectedDate();
    renderPlates(meals.filter(m => m.date === date), date);
  }
}

/** Loads persisted local draft metadata & thumbnails on startup (serialized so boot captures are never overwritten). */
function initCaptureDraft() {
  if (IS_CLAUDE) return Promise.resolve();
  return enqueueDraftOp(async () => {
    if (draftTotalCount() > 0) return;
    const raw = db.draft();
    if (!raw) return;
    const gen = draftGen;
    const parsed = sanitizeDraftMeta(raw);
    const pids = allDraftPids(parsed);
    if (!pids.length) { db.clearDraft(); return; }
    const loaded = await photoHooks.getDraftPhotos(pids);
    if (gen !== draftGen || draftTotalCount() > 0) return;
    for (const [pid, rec] of loaded) {
      draftMem.set(pid, { data: rec.data, thumb: rec.thumb || rec.data, tinyThumb: rec.tinyThumb || '', info: rec.info || null });
    }
    const keep = p => loaded.has(p.pid);
    parsed.pool = parsed.pool.filter(keep);
    parsed.groups.forEach(g => { g.photos = g.photos.filter(keep); });
    parsed.groups = parsed.groups.filter((g, i) => g.photos.length > 0 || (i === 0 && parsed.pool.length > 0));
    if (!parsed.groups.some(g => g.id === parsed.activeGroupId)) parsed.activeGroupId = parsed.groups[0]?.id || null;
    draftState = parsed;
    saveDraftMeta();
    refreshCaptureUI();
  });
}

/** Clears local draft state and deletes all associated draft-* IDB records. */
async function clearLocalDraft({ deletePhotos = true } = {}) {
  if (draftNoteSaveTimer) { clearTimeout(draftNoteSaveTimer); draftNoteSaveTimer = null; }
  draftGen++;
  draftMutationSeq++;
  const pids = allDraftPids();
  const discardedPids = (lastDiscardedPool?.metas || []).map(p => p.pid);
  clearDiscardedPoolSnapshot();
  quickPhotoPid = null;
  pendingIngestMode = 'auto';
  draftState = blankDraft();
  draftMem.clear();
  db.clearDraft();
  if (deletePhotos && (pids.length || discardedPids.length)) {
    await photoHooks.deleteDraftPhotos([...pids, ...discardedPids]);
  }
  if (typeof modal !== 'undefined' && modal.isOpen?.('photoQuickModal')) modal.close();
  refreshCaptureUI();
}

/* ── One-handed pick & grouping actions ─────────────────────────────── */
function assignPoolPhoto(pid) {
  const idx = draftState.pool.findIndex(p => p.pid === pid);
  if (idx < 0) return;
  if (draftSelectedCount() >= CONFIG.photos.maxPerMeal) {
    toast(t('capSelectLimit', { max: CONFIG.photos.maxPerMeal }), 'error');
    return;
  }
  const poolTopBefore = $('#pickPoolBox')?.getBoundingClientRect?.().top;
  const maxG = CONFIG.photos.maxGroupPhotos;
  let target = ensureActiveDraftGroup(draftState.pool[idx].time || nowTime());
  if (target.photos.length >= maxG) {
    target = draftState.groups.find(g => g.photos.length < maxG)
      || (draftState.groups.length < CONFIG.photos.maxPerMeal ? addDraftGroup(draftState.pool[idx].time || nowTime()) : null);
    if (!target) return toast(t('capSelectLimit', { max: CONFIG.photos.maxPerMeal }), 'error');
    draftState.activeGroupId = target.id;
  }
  const [photo] = draftState.pool.splice(idx, 1);
  if (target.photos.length === 0 && photo.time) target.time = photo.time;
  target.photos.push(photo);
  let advanced = false;
  // Auto-advance when a course reaches 3/3 and more pool photos remain.
  if (target.photos.length >= maxG && draftState.pool.length > 0 && draftSelectedCount() < CONFIG.photos.maxPerMeal) {
    const fromNum = draftState.groups.indexOf(target) + 1;
    let next = draftState.groups.find(g => g.photos.length < maxG);
    if (!next && draftState.groups.length < CONFIG.photos.maxPerMeal) {
      next = { id: 'g_' + uid().slice(0, 6), time: nowTime(), note: '', sharePct: 100, customShare: false, photos: [] };
      draftState.groups.push(next);
    }
    if (next) {
      draftState.activeGroupId = next.id;
      advanced = true;
      toast(t('capAutoAdvance', { from: fromNum, to: draftState.groups.indexOf(next) + 1 }));
    }
  }
  saveDraftMeta();
  refreshCaptureUI({ scrollPillIntoView: advanced });
  const nextPool = draftState.pool[Math.min(idx, draftState.pool.length - 1)];
  (nextPool
    ? $(`#uploadSlots [data-action="draft-assign"][data-pid="${nextPool.pid}"]`)
    : $(`#uploadSlots [data-pid="${photo.pid}"]`) || $('#analyzeBtn'))?.focus?.({ preventScroll: true });
  if (typeof poolTopBefore === 'number' && typeof window !== 'undefined' && typeof window.scrollBy === 'function') {
    const poolTopAfter = $('#pickPoolBox')?.getBoundingClientRect?.().top;
    if (typeof poolTopAfter === 'number' && Math.abs(poolTopAfter - poolTopBefore) > 4) {
      window.scrollBy(0, poolTopAfter - poolTopBefore);
    }
  }
}

function splitEachPoolToGroups() {
  if (!draftState.pool.length) return;
  const room = Math.max(0, CONFIG.photos.maxPerMeal - draftSelectedCount());
  const groupRoom = Math.max(0, CONFIG.photos.maxPerMeal - draftState.groups.filter(g => g.photos.length > 0).length);
  const takeN = Math.min(draftState.pool.length, room, groupRoom);
  if (takeN <= 0) return toast(t('capSelectLimit', { max: CONFIG.photos.maxPerMeal }), 'error');
  const snap = {
    pool: [...draftState.pool],
    groups: draftState.groups.map(g => ({ ...g, photos: [...g.photos] })),
    activeGroupId: draftState.activeGroupId
  };
  draftState.groups = draftState.groups.filter(g => g.photos.length > 0);
  const moved = draftState.pool.splice(0, takeN);
  for (const p of moved) {
    draftState.groups.push({
      id: 'g_' + uid().slice(0, 6), time: p.time || nowTime(), note: '', sharePct: 100, customShare: false, photos: [p]
    });
  }
  draftState.activeGroupId = draftState.groups[0]?.id || null;
  saveDraftMeta();
  const undoGen = draftGen, undoMut = draftMutationSeq;
  refreshCaptureUI();
  toast(t('capSplitDone', { n: moved.length }), 'success', {
    label: t('undo'),
    run: () => {
      if (draftGen !== undoGen || draftMutationSeq !== undoMut) return;
      draftState.pool = snap.pool;
      draftState.groups = snap.groups;
      draftState.activeGroupId = snap.activeGroupId;
      saveDraftMeta();
      refreshCaptureUI();
      toast(t('capSplitUndo'));
    }
  });
}

function mergeDraftGroupUp(gid) {
  const i = draftState.groups.findIndex(g => g.id === gid);
  if (i <= 0) return;
  const prev = draftState.groups[i - 1], cur = draftState.groups[i];
  if (prev.photos.length + cur.photos.length > CONFIG.photos.maxGroupPhotos) return;
  prev.photos.push(...cur.photos);
  const sep = lang === 'zh' ? '；' : '; ';
  if (cur.note) prev.note = [prev.note, cur.note].filter(Boolean).join(sep).slice(0, 120);
  draftState.groups.splice(i, 1);
  draftState.activeGroupId = prev.id;
  saveDraftMeta();
  refreshCaptureUI();
  toast(t('capMergedUp', { n: i, c: prev.photos.length }));
}

function discardUnselectedPool() {
  return enqueueDraftOp(async () => {
    if (!draftState.pool.length) return;
    const gen = draftGen;
    const snapshotMetas = [...draftState.pool];
    const memSnap = new Map();
    for (const m of snapshotMetas) {
      const rec = draftMem.get(m.pid) || (await photoHooks.getDraftPhoto(m.pid));
      if (rec) memSnap.set(m.pid, { data: rec.data, thumb: rec.thumb || rec.data, tinyThumb: rec.tinyThumb || '', info: rec.info || null });
    }
    if (gen !== draftGen) return;
    // Only remove photos that are STILL in the pool (never touch newly ingested or already-assigned photos).
    const snapIds = new Set(snapshotMetas.map(m => m.pid));
    const removedMetas = draftState.pool.filter(p => snapIds.has(p.pid));
    if (!removedMetas.length) return;
    const removedSet = new Set(removedMetas.map(m => m.pid));
    draftState.pool = draftState.pool.filter(p => !removedSet.has(p.pid));
    pruneEmptyDraftGroups();
    clearDiscardedPoolSnapshot();
    lastDiscardedPool = { metas: removedMetas, memSnap };
    lastDiscardedTimer = setTimeout(clearDiscardedPoolSnapshot, CONFIG.ui.undoToastMs + 500);
    saveDraftMeta();
    const pids = [...removedSet];
    pids.forEach(pid => draftMem.delete(pid));
    await photoHooks.deleteDraftPhotos(pids);
    refreshCaptureUI();
    toast(t(removedMetas.length === 1 ? 'capPoolDiscardedOne' : 'capPoolDiscarded', { n: removedMetas.length }), 'success', {
      label: t('undo'),
      run: () => restoreDiscardedPool()
    });
  });
}

function restoreDiscardedPool() {
  return enqueueDraftOp(async () => {
    if (!lastDiscardedPool?.metas?.length) return;
    const gen = draftGen;
    const { metas, memSnap } = lastDiscardedPool;
    clearDiscardedPoolSnapshot();
    for (const m of metas) {
      if (gen !== draftGen || draftTotalCount() >= CONFIG.photos.maxDraftPool) break;
      const rec = memSnap.get(m.pid);
      if (!rec?.data) continue;
      draftMem.set(m.pid, rec);
      if (!IS_CLAUDE) {
        const ok = await photoHooks.putDraftPhoto(m.pid, { ...rec, date: draftState.date });
        if (!ok) draftStorageDegraded = true;
      }
      if (gen !== draftGen) {
        draftMem.delete(m.pid);
        if (!IS_CLAUDE) photoHooks.deleteDraftPhotos([m.pid]);
        return;
      }
      draftState.pool.push(m);
    }
    ensureActiveDraftGroup();
    saveDraftMeta();
    refreshCaptureUI();
    toast(t('capPoolRestored'));
  });
}

function setDraftGroupNote(gid, note) {
  const g = draftState.groups.find(x => x.id === gid);
  if (!g) return;
  g.note = String(note || '').slice(0, 120);
  if (draftNoteSaveTimer) clearTimeout(draftNoteSaveTimer);
  draftNoteSaveTimer = setTimeout(() => { draftNoteSaveTimer = null; saveDraftMeta(); }, 250);
}

function setDraftGroupShare(gid, val) {
  const g = draftState.groups.find(x => x.id === gid);
  if (!g) return;
  if (val === 'custom') {
    g.customShare = true;
    saveDraftMeta();
    refreshCaptureUI();
    $(`[data-draft-custom-share="${gid}"]`)?.focus?.();
    return;
  }
  const pct = clamp(Math.round(num(val, 100)), 10, 150);
  g.sharePct = pct;
  g.customShare = !SHARE_PRESET_VALS.has(pct);
  saveDraftMeta();
  refreshCaptureUI();
}

function setDraftGroupCustomShare(gid, rawVal, { commit = false, el = null } = {}) {
  const g = draftState.groups.find(x => x.id === gid);
  if (!g) return;
  const n = num(rawVal, NaN);
  if (Number.isFinite(n)) {
    g.sharePct = clamp(Math.round(n), 10, 150);
    g.customShare = true;
    saveDraftMeta();
  }
  if (commit && el) el.value = String(g.sharePct);
}

function keepStaleDraftDate() {
  draftState.staleDismissed = true;
  if (DATE_RE.test(draftState.date) && typeof setSelectedDate === 'function') setSelectedDate(draftState.date);
  if (TIME_RE.test(draftState.time) && $('#mealTimeInput')) {
    $('#mealTimeInput').value = draftState.time;
    if (typeof mealTime !== 'undefined') mealTime.auto = false;
  }
  saveDraftMeta();
  refreshCaptureUI();
}

function useTodayForDraftDate() {
  const now = nowTime();
  draftState.date = todayStr();
  draftState.time = now;
  draftState.groups.forEach(g => { g.time = now; });
  draftState.pool.forEach(p => { p.time = now; });
  draftState.staleDismissed = true;
  saveDraftMeta();
  if (typeof setSelectedDate === 'function' && selectedDate() !== todayStr()) setSelectedDate(todayStr());
  refreshCaptureUI();
}

/* ── Quick photo inspect & per-photo label sheet (#photoQuickModal) ─── */
async function openQuickPhoto(pid) {
  const found = findDraftPhoto(pid);
  if (!found) return;
  const seq = ++quickPhotoSeq;
  quickPhotoPid = pid;
  quickPhotoSkipFocus = false;
  let rec = draftMem.get(pid);
  if (!rec) {
    const img = $('#quickPhotoImg');
    if (img) img.src = QUICK_PHOTO_BLANK;
    rec = await photoHooks.getDraftPhoto(pid);
    if (seq !== quickPhotoSeq) return;
    if (rec) draftMem.set(pid, { data: rec.data, thumb: rec.thumb || rec.data, tinyThumb: rec.tinyThumb || '', info: rec.info || null });
  }
  if (!findDraftPhoto(pid)) return;
  renderQuickPhotoModal();
  if (typeof modal !== 'undefined') modal.open('photoQuickModal');
}

function renderQuickPhotoModal() {
  const found = quickPhotoPid ? findDraftPhoto(quickPhotoPid) : null;
  if (!found) return;
  const rec = draftMem.get(found.photo.pid);
  const img = $('#quickPhotoImg');
  if (img) { img.src = rec?.data || rec?.thumb || QUICK_PHOTO_BLANK; img.alt = t('quickPhotoTitle'); }
  const cb = $('#quickLabelCb');
  if (cb) cb.checked = Boolean(found.photo.isLabel);
  const soloOnly = found.loc === 'group' && draftState.groups.length === 1
    && found.group.photos.length === 1 && draftState.pool.length === 0;
  $('#quickMoveSection')?.classList?.toggle('hidden', soloOnly);
  const moveBox = $('#quickMoveBtns');
  if (moveBox) {
    const maxG = CONFIG.photos.maxGroupPhotos;
    const btns = draftState.groups.map((g, i) => {
      const here = found.group?.id === g.id;
      const full = g.photos.length >= maxG && !here;
      const cls = here
        ? 'bg-emerald-600 text-white border-emerald-600 disabled:opacity-100 cursor-default'
        : full ? 'bg-slate-100 dark:bg-night-track text-slate-400 border-slate-200 dark:border-night-border opacity-60'
          : 'bg-white dark:bg-night-panel text-emerald-700 dark:text-emerald-300 border-emerald-300 dark:border-emerald-700';
      const curAttr = here ? ' aria-current="true"' : '';
      return `<button type="button" data-action="quick-move-group" data-gid="${esc(g.id)}" aria-pressed="${here}"${curAttr} ${here || full ? 'disabled' : ''}
        class="btn px-3 py-1.5 text-xs border ${cls} mono">${t('capGroupTitle', { n: i + 1 })} (${g.photos.length}/${maxG})</button>`;
    }).join('');
    const newBtn = !soloOnly && draftState.groups.length < CONFIG.photos.maxPerMeal
      ? `<button type="button" data-action="quick-move-new"
          class="btn btn-outline px-3 py-1.5 text-xs border-dashed">+ ${t('capNewGroup')}</button>` : '';
    const retBtn = !soloOnly && found.loc === 'group'
      ? `<button type="button" data-action="quick-to-pool"
          class="btn btn-soft px-3 py-1.5 text-xs">${t('quickReturnPool')}</button>` : '';
    moveBox.innerHTML = btns + newBtn + retBtn;
  }
}

function toggleQuickPhotoLabel(checked) {
  const found = quickPhotoPid ? findDraftPhoto(quickPhotoPid) : null;
  if (!found) return;
  found.photo.isLabel = Boolean(checked);
  saveDraftMeta();
  refreshCaptureUI();
}

function moveQuickPhotoToGroup(gid, createFresh = false) {
  const found = quickPhotoPid ? findDraftPhoto(quickPhotoPid) : null;
  if (!found) return;
  if (!createFresh && found.group?.id === gid) return;
  if (found.loc === 'pool' && draftSelectedCount() >= CONFIG.photos.maxPerMeal) {
    return toast(t('capSelectLimit', { max: CONFIG.photos.maxPerMeal }), 'error');
  }
  const dest = createFresh ? addDraftGroup(found.photo.time || nowTime()) : draftState.groups.find(g => g.id === gid);
  if (!dest || dest.photos.length >= CONFIG.photos.maxGroupPhotos) return;
  const pid = found.photo.pid;
  if (found.loc === 'pool') draftState.pool.splice(found.index, 1);
  else found.group.photos.splice(found.index, 1);
  dest.photos.push(found.photo);
  draftState.activeGroupId = dest.id;
  pruneEmptyDraftGroups();
  saveDraftMeta();
  quickPhotoSkipFocus = true;
  modal.close({ restoreFocus: false });
  refreshCaptureUI();
  $(`#uploadSlots [data-pid="${pid}"]`)?.focus?.();
}

function returnQuickPhotoToPool() {
  const found = quickPhotoPid ? findDraftPhoto(quickPhotoPid) : null;
  if (!found || found.loc !== 'group') return;
  const pid = found.photo.pid;
  found.group.photos.splice(found.index, 1);
  draftState.pool.unshift(found.photo);
  pruneEmptyDraftGroups();
  saveDraftMeta();
  quickPhotoSkipFocus = true;
  modal.close({ restoreFocus: false });
  refreshCaptureUI();
  $(`#uploadSlots [data-action="draft-assign"][data-pid="${pid}"]`)?.focus?.();
}

async function deleteQuickPhoto() {
  if (deleteQuickPhoto.busy) return;
  const found = quickPhotoPid ? findDraftPhoto(quickPhotoPid) : null;
  if (!found) return;
  deleteQuickPhoto.busy = true;
  const delBtn = $('#quickDeleteBtn');
  if (delBtn) delBtn.disabled = true;
  try {
    const pid = found.photo.pid;
    const metaSnap = { ...found.photo };
    const locSnap = found.loc, groupIdSnap = found.group?.id || null, idxSnap = found.index;
    const recSnap = draftMem.get(pid) || (await photoHooks.getDraftPhoto(pid));
    const curFound = findDraftPhoto(pid);
    if (!curFound) return;
    if (curFound.loc === 'pool') draftState.pool.splice(curFound.index, 1);
    else curFound.group.photos.splice(curFound.index, 1);
    pruneEmptyDraftGroups();
    draftMem.delete(pid);
    quickPhotoPid = null;
    quickPhotoSkipFocus = true;
    saveDraftMeta();
    modal.close({ restoreFocus: false });
    refreshCaptureUI();
    $('#uploadSlots button')?.focus?.();
    enqueueDraftOp(() => photoHooks.deleteDraftPhotos([pid]));
    toast(t('capPhotoDeleted'), 'success', {
      label: t('undo'),
      run: () => enqueueDraftOp(async () => {
        if (!recSnap?.data || draftTotalCount() >= CONFIG.photos.maxDraftPool) return;
        draftMem.set(pid, { data: recSnap.data, thumb: recSnap.thumb || recSnap.data, tinyThumb: recSnap.tinyThumb || '', info: recSnap.info || null });
        if (!IS_CLAUDE) {
          const ok = await photoHooks.putDraftPhoto(pid, { ...recSnap, date: draftState.date });
          if (!ok) draftStorageDegraded = true;
        }
        const destG = locSnap === 'group' ? draftState.groups.find(g => g.id === groupIdSnap) : null;
        if (destG && destG.photos.length < CONFIG.photos.maxGroupPhotos && draftSelectedCount() < CONFIG.photos.maxPerMeal) {
          destG.photos.splice(Math.min(idxSnap, destG.photos.length), 0, metaSnap);
        } else if (locSnap === 'group' && draftTotalCount() === 0) {
          ensureActiveDraftGroup(metaSnap.time).photos.push(metaSnap);
        } else {
          draftState.pool.splice(Math.min(idxSnap, draftState.pool.length), 0, metaSnap);
          ensureActiveDraftGroup(metaSnap.time);
        }
        saveDraftMeta();
        refreshCaptureUI();
        toast(t('capPhotoRestored'));
      })
    });
  } finally {
    deleteQuickPhoto.busy = false;
    if (delBtn) delBtn.disabled = false;
  }
}

/* ── Sequential multi-photo ingestion ───────────────────────────────── */
async function storeOneDraftEncoded(encoded, { targetGroup = null, toPool = false } = {}) {
  if (!encoded?.data) return null;
  if (draftTotalCount() >= CONFIG.photos.maxDraftPool) return 'limit';
  const gen = draftGen;
  const pid = 'p_' + uid().slice(0, 10);
  const time = nowTime();
  if (draftTotalCount() === 0) {
    draftState.date = typeof selectedDate === 'function' ? selectedDate() : todayStr();
    draftState.time = typeof mealTime !== 'undefined' ? mealTime.current() : time;
    draftState.staleDismissed = false;
  }
  draftMem.set(pid, encoded);
  if (!IS_CLAUDE) {
    const ok = await photoHooks.putDraftPhoto(pid, { ...encoded, date: draftState.date });
    if (gen !== draftGen) {
      draftMem.delete(pid);
      photoHooks.deleteDraftPhotos([pid]);
      return null;
    }
    if (!ok) draftStorageDegraded = true;
  } else {
    draftStorageDegraded = true;
  }
  const meta = { pid, at: Date.now(), time, isLabel: false, info: encoded.info || null };
  const liveGroup = targetGroup && draftState.groups.includes(targetGroup) ? targetGroup : null;
  if (liveGroup && !toPool && liveGroup.photos.length < CONFIG.photos.maxGroupPhotos
    && draftSelectedCount() < CONFIG.photos.maxPerMeal) {
    liveGroup.photos.push(meta);
  } else {
    draftState.pool.push(meta);
    ensureActiveDraftGroup(time);
  }
  saveDraftMeta();
  return meta;
}

function ingestCapturedFiles(fileList, mode = pendingIngestMode) {
  const files = [...(fileList || [])].filter(Boolean);
  pendingIngestMode = 'auto';
  if (!files.length) return Promise.resolve(0);
  const gen = draftGen;
  return enqueueDraftOp(async () => {
    const maxPool = CONFIG.photos.maxDraftPool;
    const beforeTotal = draftTotalCount();
    const canSimpleDirect = mode === 'auto' && draftState.pool.length === 0
      && draftState.groups.length <= 1 && (beforeTotal + files.length) <= CONFIG.photos.maxGroupPhotos;
    let targetGroup = canSimpleDirect ? ensureActiveDraftGroup(nowTime()) : null;
    if (files.length >= 2 && typeof toast === 'function') toast(t('capLoadingPhotos', { n: files.length }));
    let added = 0, invalid = 0, hitLimit = false, overflowedNew = false;
    for (const file of files) {
      if (gen !== draftGen) break;
      if (draftTotalCount() >= maxPool) { hitLimit = true; break; }
      const encoded = await encodeDraftPhoto(file);
      if (gen !== draftGen) break;
      if (!encoded) { invalid++; continue; }
      if (mode === 'new-group' && !targetGroup) targetGroup = addDraftGroup(nowTime());
      const hadRoom = targetGroup && targetGroup.photos.length < CONFIG.photos.maxGroupPhotos
        && draftSelectedCount() < CONFIG.photos.maxPerMeal;
      const res = await storeOneDraftEncoded(encoded, { targetGroup, toPool: !targetGroup });
      if (res === 'limit') { hitLimit = true; break; }
      if (!res) continue;
      if (mode === 'new-group' && targetGroup && !hadRoom) overflowedNew = true;
      added++;
      refreshCaptureUI();
    }
    if (hitLimit) toast(t('capPoolLimit', { max: maxPool }), 'error');
    else if (invalid && !added) toast(t('photoInvalid'), 'error');
    else if (overflowedNew) toast(t('capNextOverflowToast', { max: CONFIG.photos.maxGroupPhotos }));
    else if (added > 0 && draftState.pool.length > 0) {
      const tot = draftTotalCount();
      toast(t(tot === 1 ? 'camSavedToastOne' : 'camSavedToast', { n: tot }));
    }
    return added;
  });
}

/* WebRTC burst camera & spirit-level crosshair live in js/camera.js */

/* ── Smart Tray UI rendering ────────────────────────────────────────── */
function draftThumbSrc(pid) {
  return draftMem.get(pid)?.thumb || draftMem.get(pid)?.data || '';
}

function renderShareControl(g) {
  const presetVal = !g.customShare && SHARE_PRESET_VALS.has(g.sharePct) ? String(g.sharePct) : 'custom';
  const opts = SHARE_PRESETS.map(p =>
    `<option value="${p.val}" ${presetVal === String(p.val) ? 'selected' : ''}>${t(p.key)}</option>`
  ).join('') + `<option value="custom" ${presetVal === 'custom' ? 'selected' : ''}>${t('shareCustom')}</option>`;
  const customInput = presetVal === 'custom'
    ? `<label class="inline-flex items-center gap-1 shrink-0">
         <input type="text" inputmode="numeric" autocomplete="off" data-numeric data-draft-custom-share="${esc(g.id)}"
           value="${g.sharePct}" aria-label="${esc(t('shareCustomLabel'))}"
           class="field w-14 min-h-[44px] sm:min-h-[38px] py-1 px-1.5 text-center mono font-bold" />
         <span class="text-xs text-slate-500 mono">%</span>
       </label>` : '';
  return `<div class="flex items-center gap-1.5 shrink-0">
    <select data-draft-share="${esc(g.id)}" aria-label="${esc(t('shareLabel'))}"
      class="select-themed select-compact font-bold bg-white dark:bg-night-panel
             border border-slate-200 dark:border-night-border">${opts}</select>
    ${customInput}
  </div>`;
}

function renderCourseCard(g, idx, hasPool) {
  const isTarget = g.id === draftState.activeGroupId;
  const maxG = CONFIG.photos.maxGroupPhotos;
  const canMergeUp = idx > 0 && g.photos.length > 0 && (draftState.groups[idx - 1].photos.length + g.photos.length <= maxG);
  const ringCls = isTarget && hasPool
    ? 'border-emerald-500 dark:border-emerald-500 bg-white dark:bg-night-card ring-1 ring-emerald-500/40'
    : 'border-slate-200 dark:border-night-border bg-slate-50/80 dark:bg-night-panel/60';
  const dotSep = fmtSep();
  const thumbs = g.photos.map((p, k) => `
    <button type="button" data-action="draft-quick" data-pid="${esc(p.pid)}"
      aria-label="${esc(t(p.isLabel ? 'capThumbLabelAria' : 'capThumbAria', { i: k + 1 }))}"
      class="relative w-16 h-16 shrink-0 rounded-xl overflow-hidden ring-1 ring-slate-900/10 dark:ring-white/10
             focus-ring">
      <img src="${esc(draftThumbSrc(p.pid))}" width="64" height="64" loading="lazy" decoding="async" alt="" class="w-full h-full object-cover" />
      ${p.isLabel ? `<span class="absolute bottom-0.5 left-0.5 px-1 py-0.5 rounded bg-emerald-700 text-white text-[11px] font-bold leading-none">${t('capLabelTag')}</span>` : ''}
    </button>`).join('');
  return `
    <div class="rounded-xl border p-3 space-y-2.5 ${ringCls}">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <button type="button" data-action="draft-set-target" data-gid="${esc(g.id)}" aria-pressed="${isTarget}"
          class="inline-flex items-center gap-1.5 text-sm font-bold text-left min-h-[44px] sm:min-h-[36px]
                 focus-ring rounded-lg pr-1">
          <span class="w-5 h-5 rounded-full text-xs inline-flex items-center justify-center font-bold mono
                       ${isTarget ? 'bg-emerald-600 text-white' : 'bg-emerald-100 dark:bg-emerald-950/70 text-emerald-700 dark:text-emerald-300'}">${idx + 1}</span>
          <span>${t('capGroupTitle', { n: idx + 1 })}${dotSep}<span class="mono font-normal text-slate-500 dark:text-night-muted">${esc(g.time)}</span></span>
          <span class="text-xs font-normal text-slate-500 dark:text-night-muted mono">(${g.photos.length}/${maxG})</span>
        </button>
        <div class="flex flex-wrap items-center gap-1.5">
          ${canMergeUp ? `<button type="button" data-action="draft-merge-up" data-gid="${esc(g.id)}"
            class="btn btn-outline px-2.5 py-1 text-xs">${t('capMergeUp')}</button>` : ''}
          ${g.photos.length > 0 ? renderShareControl(g) : ''}
        </div>
      </div>
      ${g.photos.length
        ? `<div class="flex items-center gap-2 overflow-x-auto py-1">${thumbs}</div>`
        : `<p class="text-xs text-emerald-700 dark:text-emerald-300 text-pretty">${t('capGroupEmptyHint')}</p>`}
      ${g.photos.length ? `<input type="text" maxlength="120" autocomplete="off" enterkeyhint="done" data-draft-note="${esc(g.id)}" value="${esc(g.note)}"
        placeholder="${esc(t('capGroupNotePh'))}" aria-label="${esc(t('capGroupNoteLabel', { n: idx + 1 }))}"
        class="field w-full rounded-lg px-3 py-1.5" />` : ''}
    </div>`;
}

function renderPickPool() {
  const maxG = CONFIG.photos.maxGroupPhotos;
  const activeIdx = Math.max(0, draftState.groups.findIndex(g => g.id === draftState.activeGroupId));
  const targetNum = activeIdx + 1;
  const targetPills = draftState.groups.map((g, i) => {
    const on = g.id === draftState.activeGroupId;
    const full = g.photos.length >= maxG;
    const tone = on
      ? 'bg-emerald-600 text-white border border-emerald-600'
      : full
        ? 'bg-emerald-50/70 dark:bg-emerald-950/35 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/60'
        : 'bg-white dark:bg-night-panel text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-night-border';
    const mark = full ? ' ✓' : '';
    return `<button type="button" data-action="draft-set-target" data-gid="${esc(g.id)}" aria-pressed="${on}"
      class="btn px-3 py-1.5 min-h-[44px] sm:min-h-[36px] text-xs rounded-full shrink-0 whitespace-nowrap mono ${tone}">
      ${t('capGroupTitle', { n: i + 1 })}${mark} (${g.photos.length}/${maxG})
    </button>`;
  }).join('');
  const grid = draftState.pool.map((p, idx) => `
    <div class="relative rounded-xl overflow-hidden border border-slate-200 dark:border-night-border bg-white dark:bg-night-card">
      <button type="button" data-action="draft-assign" data-pid="${esc(p.pid)}"
        aria-label="${esc(t('capAssignPhotoAria', { i: idx + 1, time: p.time, g: targetNum }))}"
        class="relative block w-full aspect-square overflow-hidden focus-visible:outline-none focus-visible:ring-2
               focus-visible:ring-inset focus-visible:ring-emerald-600 dark:focus-visible:ring-emerald-400">
        <img src="${esc(draftThumbSrc(p.pid))}" width="120" height="120" loading="lazy" decoding="async" alt="" class="w-full h-full object-cover" />
        <span class="absolute bottom-1 right-1 px-1.5 py-0.5 rounded bg-slate-900/75 text-white text-xs leading-none mono">${esc(p.time)}</span>
      </button>
      <div class="border-t border-slate-100 dark:border-night-border">
        <button type="button" data-action="draft-quick" data-pid="${esc(p.pid)}"
          aria-label="${esc(t('capInspectPhotoAria', { i: idx + 1 }))}"
          class="w-full font-bold text-xs text-emerald-700 dark:text-emerald-300 min-h-[44px] sm:min-h-[36px] px-2
                 inline-flex items-center justify-center hover:bg-emerald-50 dark:hover:bg-emerald-950/50
                 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset
                 focus-visible:ring-emerald-600 dark:focus-visible:ring-emerald-400">${t('capTapToInspect')}</button>
      </div>
      ${p.isLabel ? `<span class="absolute top-1 left-1 px-1.5 py-0.5 rounded bg-emerald-700 text-white text-[11px] font-bold leading-none">${t('capLabelTag')}</span>` : ''}
    </div>`).join('');
  const poolLen = draftState.pool.length;
  const discardPoolBtn = draftSelectedCount() > 0 ? `
        <button type="button" data-action="draft-discard-pool"
          class="btn px-2.5 py-1 text-xs border border-rose-200 dark:border-rose-800/60 bg-rose-50 dark:bg-rose-950/40
                 hover:bg-rose-100 dark:hover:bg-rose-950/60 text-rose-700 dark:text-rose-300">${t('capDiscardPool', { n: poolLen })}</button>` : '';
  return `
    <div id="pickPoolBox" class="border-t border-emerald-200/70 dark:border-emerald-800/50 pt-3 space-y-2.5">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <span class="text-sm font-bold">${t(poolLen === 1 ? 'capPoolTitleOne' : 'capPoolTitle', { n: poolLen })}</span>
        <button type="button" data-action="draft-split-each" class="btn btn-soft px-2.5 py-1 text-xs">${t('capSplitEach')}</button>
      </div>
      <p class="text-xs text-slate-500 dark:text-night-muted text-pretty">${t('capPoolHint')}</p>
      <div class="flex items-center gap-1.5">
        <div id="draftTargetPills" class="flex-1 min-w-0 flex items-center gap-1.5 overflow-x-auto h-scroll-fade py-1">
          ${targetPills}
        </div>
        ${draftState.groups.length < CONFIG.photos.maxPerMeal
          ? `<button type="button" data-action="draft-new-group"
              class="btn btn-outline border-dashed px-3 py-1.5 min-h-[44px] sm:min-h-[36px] text-xs rounded-full shrink-0 whitespace-nowrap">+ ${t('capNewGroup')}</button>` : ''}
      </div>
      <div class="grid grid-cols-3 gap-2">${grid}</div>
      <div class="flex flex-wrap items-center justify-between gap-2 pt-1.5 border-t border-emerald-200/60 dark:border-emerald-800/40">
        <div class="flex items-center gap-1.5">
          <button type="button" data-action="capture-burst" class="btn btn-outline px-2.5 py-1 text-xs">+ ${t('capBurstBtn')}</button>
          <button type="button" data-action="capture-gallery" class="btn btn-outline px-2.5 py-1 text-xs">+ ${t('capPickBtn')}</button>
        </div>${discardPoolBtn}
      </div>
    </div>`;
}

function renderStaleBanner() {
  if (!isDraftStale()) return '';
  const total = draftTotalCount();
  return `
    <div class="rounded-xl border border-amber-200 dark:border-amber-800/60 bg-amber-50 dark:bg-amber-950/40 p-3 space-y-2">
      <p class="text-xs font-bold text-amber-900 dark:text-amber-200 text-pretty">
        ${t(total === 1 ? 'draftStaleTitleOne' : 'draftStaleTitle', { d: draftState.date.slice(5).replace('-', '/'), time: draftState.time, n: total })}
      </p>
      <div class="flex flex-wrap gap-1.5">
        <button type="button" data-action="draft-date-keep" class="btn btn-primary px-2.5 py-1 text-xs">${t('draftStaleKeep')}</button>
        <button type="button" data-action="draft-date-today" class="btn btn-outline px-2.5 py-1 text-xs">${t('draftStaleToday')}</button>
        <button type="button" data-action="draft-clear-all" data-i18n="draftStaleDiscard"
          class="btn btn-outline px-2.5 py-1 text-xs text-rose-600 dark:text-rose-300">${t('draftStaleDiscard')}</button>
      </div>
    </div>`;
}

function renderCaptureTray({ scrollPillIntoView = false } = {}) {
  const host = $('#uploadSlots');
  if (!host) return;
  const prevPillsScroll = $('#draftTargetPills')?.scrollLeft ?? null;
  const total = draftTotalCount();
  const hasPool = draftState.pool.length > 0;
  const readyGroups = draftState.groups.filter(g => g.photos.length > 0);
  const isSimple = total > 0 && !hasPool && draftState.groups.length === 1 && readyGroups.length === 1
    && readyGroups[0].photos.length <= CONFIG.photos.maxGroupPhotos;
  const degradedHtml = draftStorageDegraded && total > 0
    ? `<p class="text-xs text-amber-800 dark:text-amber-300 text-pretty">${t('capDegradedHint')}</p>` : '';

  if (total === 0) {
    host.className = 'mb-3 space-y-2';
    host.innerHTML = `
      <div class="grid grid-cols-2 gap-2.5">
        <button type="button" data-action="capture-burst"
          class="rounded-xl bg-emerald-50/90 dark:bg-emerald-950/40 hover:bg-emerald-100/80 dark:hover:bg-emerald-950/60
                 border border-emerald-200 dark:border-emerald-800/60 py-5 px-3 flex flex-col items-center justify-center
                 gap-1 text-emerald-800 dark:text-emerald-200 transition-colors min-h-[116px]
                 focus-ring">
          <span class="w-10 h-10 rounded-full ${TONE_CLASSES.emerald} flex items-center justify-center mb-0.5">${icon('camera', 'text-lg')}</span>
          <span class="text-sm font-bold">${t('capBurstBtn')}</span>
          <span class="text-xs text-emerald-700/90 dark:text-emerald-300/90 text-pretty">${t('capBurstDesc')}</span>
        </button>
        <button type="button" data-action="capture-gallery"
          class="rounded-xl bg-slate-50/90 dark:bg-night-panel hover:bg-slate-100/80 dark:hover:bg-night-hover
                 border border-slate-200 dark:border-night-border py-5 px-3 flex flex-col items-center justify-center
                 gap-1 text-slate-800 dark:text-slate-100 transition-colors min-h-[116px]
                 focus-ring">
          <span class="w-10 h-10 rounded-full ${TONE_CLASSES.sky} flex items-center justify-center mb-0.5">${icon('image', 'text-lg')}</span>
          <span class="text-sm font-bold">${t('capPickBtn')}</span>
          <span class="text-xs text-slate-500 dark:text-night-muted text-pretty">${t('capPickDesc')}</span>
        </button>
      </div>
      <p class="text-xs text-slate-500 dark:text-night-muted text-center text-pretty">
        ${t(IS_CLAUDE ? 'capDegradedHint' : 'capLocalHint')}
      </p>`;
  } else if (isSimple) {
    const g = readyGroups[0];
    const thumbs = g.photos.map((p, k) => `
      <button type="button" data-action="draft-quick" data-pid="${esc(p.pid)}"
        aria-label="${esc(t(p.isLabel ? 'capThumbLabelAria' : 'capThumbAria', { i: k + 1 }))}"
        class="relative w-20 h-20 shrink-0 rounded-xl overflow-hidden border border-slate-200 dark:border-night-border
               focus-ring">
        <img src="${esc(draftThumbSrc(p.pid))}" width="80" height="80" loading="lazy" decoding="async" alt="" class="w-full h-full object-cover" />
        ${p.isLabel ? `<span class="absolute bottom-1 left-1 px-1.5 py-0.5 rounded bg-emerald-700 text-white text-[11px] font-bold leading-none">${t('capLabelTag')}</span>` : ''}
      </button>`).join('');
    const addTile = g.photos.length < CONFIG.photos.maxGroupPhotos ? `
      <button type="button" data-action="capture-gallery"
        class="w-20 h-20 shrink-0 rounded-xl border-2 border-dashed border-slate-300 dark:border-night-border
               bg-slate-50/70 dark:bg-night-panel/50 text-emerald-700 dark:text-emerald-300
               flex flex-col items-center justify-center gap-0.5 text-xs font-bold
               focus-ring">
        ${icon('plus')}<span>${t('capAddMore')}</span>
      </button>` : '';
    host.className = 'mb-3 space-y-2.5';
    host.innerHTML = `
      ${renderStaleBanner()}
      <div class="flex flex-wrap items-center justify-between gap-2">
        <span class="text-xs font-bold text-emerald-700 dark:text-emerald-300">${t('capSavedBadge', { n: g.photos.length })}</span>
        <div class="flex flex-wrap items-center gap-1.5">
          ${renderShareControl(g)}
          <button type="button" data-action="draft-clear-all" data-i18n="capClearDraft"
            class="btn btn-outline px-2.5 py-1 text-xs text-slate-500">${t('capClearDraft')}</button>
        </div>
      </div>
      <div class="flex items-center gap-2.5 overflow-x-auto py-1">${thumbs}${addTile}</div>
      ${g.note ? `<input type="text" maxlength="120" autocomplete="off" enterkeyhint="done" data-draft-note="${esc(g.id)}" value="${esc(g.note)}"
        placeholder="${esc(t('capGroupNotePh'))}" aria-label="${esc(t('capGroupNoteLabel', { n: 1 }))}"
        class="field w-full rounded-lg px-3 py-1.5" />` : ''}
      <div class="flex flex-wrap items-center justify-between gap-2">
        <span class="text-xs text-slate-500 dark:text-night-muted text-pretty">${t('capSimpleHint')}</span>
        <div class="flex items-center gap-1.5">
          <button type="button" data-action="capture-burst" class="btn btn-outline px-2.5 py-1 text-xs">+ ${t('capBurstBtn')}</button>
          <button type="button" data-action="draft-next-course" class="btn btn-soft px-2.5 py-1 text-xs">+ ${t('capNextCourse')}</button>
        </div>
      </div>
      ${degradedHtml}`;
  } else {
    const coursesHtml = draftState.groups.map((g, i) => renderCourseCard(g, i, hasPool)).join('');
    const poolLen = draftState.pool.length;
    const autoCleanRow = hasPool && draftSelectedCount() > 0 ? `
      <label class="flex items-center gap-2 min-h-[44px] sm:min-h-[36px] text-xs text-slate-600 dark:text-slate-300 cursor-pointer select-none">
        <input type="checkbox" id="draftAutoCleanCb" ${draftState.autoCleanPool ? 'checked' : ''}
          class="w-4 h-4 shrink-0 rounded accent-emerald-600 dark:accent-emerald-400" />
        <span>${t(poolLen === 1 ? 'capAutoCleanPoolOne' : 'capAutoCleanPool', { n: poolLen })}</span>
      </label>` : '';
    const savedBadge = draftStorageDegraded
      ? ''
      : `<span class="text-xs text-emerald-700 dark:text-emerald-300 font-bold">${t('capDraftSavedLocal')}</span>`;
    host.className = 'mb-3 space-y-2.5';
    host.innerHTML = `
      ${renderStaleBanner()}
      <div class="flex flex-wrap items-center justify-between gap-2">
        <span class="text-sm font-bold">${t(total === 1 ? 'capDraftTitleOne' : 'capDraftTitle', { n: total })}</span>
        <div class="flex flex-wrap items-center gap-2">
          ${savedBadge}
          <button type="button" data-action="draft-clear-all" data-i18n="capClearDraft"
            class="btn btn-outline px-2.5 py-1 text-xs text-slate-500">${t('capClearDraft')}</button>
        </div>
      </div>
      ${readyGroups.length || !hasPool ? `<div class="space-y-2">${coursesHtml}</div>` : ''}
      ${hasPool ? renderPickPool() : `
        <div class="flex flex-wrap items-center gap-2">
          <button type="button" data-action="capture-burst" class="btn btn-outline px-3 py-1.5 text-xs">+ ${t('capBurstBtn')}</button>
          <button type="button" data-action="capture-gallery" class="btn btn-outline px-3 py-1.5 text-xs">+ ${t('capPickBtn')}</button>
          <button type="button" data-action="draft-next-course" class="btn btn-soft px-3 py-1.5 text-xs">+ ${t('capNextCourse')}</button>
        </div>`}
      ${autoCleanRow}
      ${degradedHtml}`;
  }
  const pills = $('#draftTargetPills');
  if (pills) {
    if (prevPillsScroll !== null) pills.scrollLeft = prevPillsScroll;
    if (scrollPillIntoView) {
      pills.querySelector?.('[aria-pressed="true"]')?.scrollIntoView?.({
        behavior: scrollBehavior(), inline: 'nearest', block: 'nearest'
      });
    }
    if (typeof bindScrollFade === 'function') bindScrollFade(pills);
  }
  syncAnalyzeButtonLabel();
}

function syncAnalyzeButtonLabel() {
  const span = $('#analyzeBtn > span');
  if (!span) return;
  const ready = draftState.groups.filter(g => g.photos.length > 0);
  const sel = draftSelectedCount();
  if (ready.length >= 2) {
    span.textContent = t('capAnalyzeMulti', { g: ready.length, n: sel });
  } else if (sel > 0) {
    span.textContent = t(sel === 1 ? 'capAnalyzePhotosOne' : 'capAnalyzePhotos', { n: sel });
  } else if (draftState.pool.length > 0 && draftState.pool.length <= CONFIG.photos.maxGroupPhotos) {
    span.textContent = t(draftState.pool.length === 1 ? 'capAnalyzePhotosOne' : 'capAnalyzePhotos', { n: draftState.pool.length });
  } else if (draftState.pool.length > CONFIG.photos.maxGroupPhotos) {
    span.textContent = t('capAnalyzePickFirst');
  } else {
    span.textContent = t('btnAnalyze');
  }
}

function setAnalyzeBusy(busy) {
  const btn = $('#analyzeBtn'), ic = $('#analyzeIcon'), span = $('#analyzeBtn > span');
  if (btn) btn.disabled = Boolean(busy);
  if (ic) {
    ic.querySelector?.('use')?.setAttribute?.('href', busy ? '#i-loader' : '#i-focus');
    ic.classList?.toggle('animate-spin', Boolean(busy));
  }
  if (busy && span) span.textContent = t('capPreparingPhotos');
  else syncAnalyzeButtonLabel();
}

/* ── Atomic draft -> AnalysisJob submission ─────────────────────────── */
async function submitDraftAnalysis() {
  if (submitAnalysis.busy) return;
  flushDraftNoteSave();
  const gen = draftGen;
  const apiKey = db.apiKey();
  let readyGroups = draftState.groups.filter(g => g.photos.length > 0);
  if (!readyGroups.length) {
    if (draftState.pool.length > 0 && draftState.pool.length <= CONFIG.photos.maxGroupPhotos) {
      const g = ensureActiveDraftGroup(draftState.pool[0].time || nowTime());
      g.photos = draftState.pool.splice(0, draftState.pool.length);
      saveDraftMeta();
      readyGroups = [g];
    } else if (draftState.pool.length > CONFIG.photos.maxGroupPhotos) {
      toast(t('capPickSomeFirst'), 'error');
      return;
    }
  }
  if (!readyGroups.length) return;
  const note = $('#mealNoteInput')?.value.trim() || '';
  const date = selectedDate(), time = mealTime.current();
  const manualTime = typeof mealTime !== 'undefined' && !mealTime.auto;
  const refs = refTexts(db.scaleRefs(), db.scaleRefsOn());
  const queueOffline = !IS_CLAUDE && isOffline() && Boolean(apiKey);
  const dotSep = fmtSep();
  const noteSep = lang === 'zh' ? '；' : '; ';
  submitAnalysis.busy = true;
  setAnalyzeBusy(true);
  try {
    const sentImages = [], persistedImages = [], photoCaptions = [], imageInfo = [], allLabelFlags = [];
    const jobGroups = [], usedPids = [];
    let leadThumb = '';
    for (let gi = 0; gi < readyGroups.length; gi++) {
      const g = readyGroups[gi];
      const offset = sentImages.length;
      const gFlags = [];
      const gTime = manualTime && readyGroups.length === 1 ? time : (g.time || time);
      const gLabel = `${t('capGroupTitle', { n: gi + 1 })}${dotSep}${gTime}`;
      for (const meta of g.photos) {
        const rec = draftMem.get(meta.pid) || (await photoHooks.getDraftPhoto(meta.pid));
        if (gen !== draftGen) return;
        if (!rec?.data) continue;
        usedPids.push(meta.pid);
        if (!leadThumb) leadThumb = rec.tinyThumb || rec.thumb || '';
        const isLbl = Boolean(meta.isLabel);
        let sent = rec.data;
        let info = meta.info || rec.info || null;
        if (!isLbl) {
          const shrunk = await downscaleDataUrl(rec.data, CONFIG.image.maxDim, CONFIG.image.jpegQuality);
          if (gen !== draftGen) return;
          sent = shrunk.data;
          if (shrunk.info) info = { ...(info || {}), ...shrunk.info };
        }
        sentImages.push(sent);
        persistedImages.push(sent);
        gFlags.push(isLbl);
        allLabelFlags.push(isLbl);
        photoCaptions.push(isLbl ? t('quickLabelTitle') : (readyGroups.length > 1 ? gLabel : ''));
        if (info) imageInfo.push({ ...info, slot: gFlags.length - 1, group: gi });
      }
      if (gFlags.length) {
        jobGroups.push({
          id: g.id, label: gLabel, time: gTime, note: g.note || '',
          sharePct: g.sharePct || 100, photoOffset: offset, photoCount: gFlags.length,
          labelFlags: gFlags, hasNutritionLabel: gFlags.some(Boolean), status: 'pending', result: null
        });
      }
    }
    if (gen !== draftGen) return;
    if (!sentImages.length) { toast(t('photoGone'), 'error'); return; }
    const multi = jobGroups.length >= 2;
    const singleGroup = jobGroups.length === 1 ? jobGroups[0] : null;
    const jobTime = manualTime ? time : (jobGroups[0].time || time);
    const job = {
      id: uid().slice(0, 8), at: Date.now(), date, time: jobTime, mealType: slotOf(jobTime),
      note: multi ? note : [singleGroup?.note, note].filter(Boolean).join(noteSep),
      images: sentImages, slots: sentImages.map((_, i) => i),
      labelFlags: allLabelFlags, hasNutritionLabel: allLabelFlags.some(Boolean),
      photoCaptions: photoCaptions.some(Boolean) ? photoCaptions : undefined,
      thumb: leadThumb, imageInfo, angleCount: sentImages.length,
      lang, mode: db.analysisMode(), status: queueOffline ? 'queued' : 'running',
      startedAt: Date.now(), refs, groups: jobGroups
    };
    const poolPidsToDrop = draftState.autoCleanPool ? draftState.pool.map(p => p.pid) : [];
    const dropSet = new Set([...usedPids, ...poolPidsToDrop]);
    await enqueuePreparedJob(job, persistedImages, {
      queueOffline,
      onCommitted: async () => {
        clearDiscardedPoolSnapshot();
        draftState.pool = draftState.pool.filter(p => !dropSet.has(p.pid));
        draftState.groups = draftState.groups
          .map(g => ({ ...g, photos: g.photos.filter(p => !dropSet.has(p.pid)) }))
          .filter(g => g.photos.length > 0);
        draftState.activeGroupId = draftState.groups[0]?.id || null;
        if (draftTotalCount() === 0) draftState = blankDraft();
        dropSet.forEach(pid => draftMem.delete(pid));
        saveDraftMeta();
        if (dropSet.size) await photoHooks.deleteDraftPhotos([...dropSet]);
        if ($('#mealNoteInput')) $('#mealNoteInput').value = '';
        mealTime.reset();
        refreshCaptureUI();
      }
    });
  } finally {
    submitAnalysis.busy = false;
    setAnalyzeBusy(false);
  }
}

let captureChoiceMode = 'auto';
function openCaptureChoice({ mode = 'auto', keepToast = false } = {}) {
  if (draftTotalCount() >= CONFIG.photos.maxDraftPool) {
    return toast(t('capPoolLimit', { max: CONFIG.photos.maxDraftPool }), 'error');
  }
  captureChoiceMode = mode === 'new-group' ? 'new-group' : 'auto';
  pendingIngestMode = 'auto';
  const titleEl = $('#captureChoiceTitle');
  if (titleEl) {
    const key = captureChoiceMode === 'new-group' ? 'capChoiceNextTitle' : 'capChoiceTitle';
    titleEl.dataset.i18n = key;
    titleEl.textContent = t(key);
  }
  const canBurst = burstCamera.canUseWebRTC();
  const lbl = $('#captureChoiceBurstLabel'), desc = $('#captureChoiceBurstDesc');
  if (lbl) { lbl.dataset.i18n = canBurst ? 'capBurstBtn' : 'capChoiceSysCam'; lbl.textContent = t(lbl.dataset.i18n); }
  if (desc) { desc.dataset.i18n = canBurst ? 'capBurstDesc' : 'capChoiceSysCamDesc'; desc.textContent = t(desc.dataset.i18n); }
  modal.open('captureChoiceModal', { keepToast });
}

function pickCaptureChoice(kind) {
  const mode = captureChoiceMode;
  captureChoiceMode = 'auto';
  modal.close({ restoreFocus: false });
  if (kind === 'burst') {
    if (burstCamera.canUseWebRTC()) burstCamera.open({ mode });
    else { pendingIngestMode = mode; $('#cameraInput')?.click?.(); }
    return;
  }
  pendingIngestMode = mode;
  $('#galleryInput')?.click?.();
}

function focusCaptureTrigger({ openPicker = false } = {}) {
  pendingIngestMode = 'auto';
  const host = $('#uploadSlots');
  host?.scrollIntoView?.({ behavior: scrollBehavior(), block: 'start' });
  if (hasLocalDraftPhotos()) {
    $('#uploadSlots button, #analyzeBtn')?.focus?.();
    return;
  }
  if (openPicker) openCaptureChoice({ mode: 'auto' });
}

/** Returns a Set of live draft photo ids referenced by STORAGE_KEYS.draft (consumed by photos.js prune). */
function activeDraftPhotoIds() {
  const ids = new Set();
  const d = db.draft();
  if (!d || typeof d !== 'object') return ids;
  const add = p => { if (typeof p?.pid === 'string' && p.pid) ids.add(p.pid); };
  if (Array.isArray(d.pool)) d.pool.forEach(add);
  if (Array.isArray(d.groups)) d.groups.forEach(g => { if (Array.isArray(g?.photos)) g.photos.forEach(add); });
  return ids;
}

/* ── Wiring ─────────────────────────────────────────────────────────── */
Object.assign(ACTIONS, {
  'capture-choice-burst': () => pickCaptureChoice('burst'),
  'capture-choice-gallery': () => pickCaptureChoice('gallery'),
  'capture-gallery': () => { pendingIngestMode = 'auto'; $('#galleryInput')?.click?.(); },
  'draft-assign': el => assignPoolPhoto(el.dataset.pid),
  'draft-quick': el => openQuickPhoto(el.dataset.pid),
  'draft-set-target': el => setActiveDraftGroup(el.dataset.gid),
  'draft-new-group': () => addDraftGroup(nowTime(), { allowEmptyReuse: true }),
  'draft-next-course': () => openCaptureChoice({ mode: 'new-group' }),
  'draft-split-each': splitEachPoolToGroups,
  'draft-merge-up': el => mergeDraftGroupUp(el.dataset.gid),
  'draft-discard-pool': discardUnselectedPool,
  'draft-clear-all': el => (el ? confirmTwice(el, 'capClearConfirm', () => clearLocalDraft()) : clearLocalDraft()),
  'draft-date-keep': keepStaleDraftDate,
  'draft-date-today': useTodayForDraftDate,
  'quick-move-group': el => moveQuickPhotoToGroup(el.dataset.gid, false),
  'quick-move-new': () => moveQuickPhotoToGroup(null, true),
  'quick-to-pool': returnQuickPhotoToPool,
  'quick-delete': deleteQuickPhoto
});
Object.assign(CHANGE_HANDLERS, {
  cameraInput: el => { ingestCapturedFiles(el.files); el.value = ''; },
  galleryInput: el => { ingestCapturedFiles(el.files); el.value = ''; },
  quickLabelCb: el => toggleQuickPhotoLabel(el.checked),
  draftAutoCleanCb: el => { draftState.autoCleanPool = Boolean(el.checked); saveDraftMeta(); }
});
modal.onClose.photoQuickModal = () => {
  const pid = quickPhotoPid, skip = quickPhotoSkipFocus;
  quickPhotoPid = null;
  quickPhotoSkipFocus = false;
  quickPhotoSeq++;
  const img = $('#quickPhotoImg');
  if (img) img.src = QUICK_PHOTO_BLANK;
  if (!skip && pid && (!document.activeElement || document.activeElement === document.body)) {
    $(`#uploadSlots [data-pid="${pid}"]`)?.focus?.();
  }
};
