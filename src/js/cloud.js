'use strict';
/* =====================================================================
 * NutriLens AI — Claude artifact runtime (cloud sync, sampling AI & cloud photos)
 * =====================================================================
 * Stripped from the standard GitHub Pages bundle by build.mjs.
 * Loaded last in scripts.json during dev, tests, and --claude builds.
 */

/* ── 1. Claude cloud sync (data/users/<id>) ─────────────────────────── */
const CLOUD_MEALS_FMT = 2;
const CLOUD_TOMBSTONE_DAYS = 400;
const CLOUD_MEAL_BUCKETS = 8;

/**
 * A set kept as { id: change time }, negative for a removed id, so a removal is not undone by a copy that still has
 * the id. Merges two stored strings (old form: an array of ids) id by id, the later change winning; drops removals
 * older than CLOUD_TOMBSTONE_DAYS. Returns the merged string.
 */
mergeStampMap = function mergeStampMapImpl(a, b) {
  const read = raw => {
    let v; try { v = JSON.parse(raw || '{}'); } catch { v = {}; }
    if (Array.isArray(v)) return Object.fromEntries(v.filter(x => typeof x === 'string').map(id => [id, 1]));
    return v && typeof v === 'object' ? v : {};
  };
  const out = { ...read(a) }, cutoff = Date.now() - CLOUD_TOMBSTONE_DAYS * 864e5;
  for (const [id, ts] of Object.entries(read(b))) if (Math.abs(Number(ts)) > Math.abs(Number(out[id]) || 0)) out[id] = Number(ts);
  for (const [id, ts] of Object.entries(out)) if (!(Math.abs(ts) > 0) || (ts < 0 && -ts < cutoff)) delete out[id];
  return JSON.stringify(Object.fromEntries(Object.entries(out).sort(([x], [y]) => x.localeCompare(y))));
};

/**
 * Claude build only: records kept in the viewer's private collection data/users/<id> of the artifact's database
 * (readable by nobody else, the owner included), so they survive a cleared browser and reach the viewer's other
 * devices. Meals are split into 8 buckets per month (<key>@YYYY-MM.0..7) with per-meal timestamps and tombstones.
 */
cloud = {
  db: null, col: null, photoCol: null, timer: null, retryTimer: null, writing: false, failed: false, why: '', lastOk: 0, connectSeq: 0,
  quiet: false,                  // set while the app seeds its start-up defaults without knowing the cloud: not changes
  where: new Map(),              // meal id → id of the cloud document that holds it (or its tombstone)
  meta: null,
  skip: () => new Set([STORAGE_KEYS.jobs, STORAGE_KEYS.perfLog, STORAGE_KEYS.apiKey, STORAGE_KEYS.model,
    STORAGE_KEYS.keyTier, STORAGE_KEYS.suggestCache, STORAGE_KEYS.searchOff, STORAGE_KEYS.modelCooldown,
    STORAGE_KEYS.apiUsage, STORAGE_KEYS.fxRate, STORAGE_KEYS.draft]),
  syncs(key) { return key.startsWith('nutrilens_') && !key.startsWith('nutrilens_cloud') && !this.skip().has(key); },

  /** { keys: {key: ts}, meals: {id: ts}, dels: {id: ts}, pend: [key], pendMeals: [id], seen } */
  m() {
    if (!this.meta) {
      let saved = null;
      try { saved = JSON.parse(localStorage.getItem('nutrilens_cloud_meta_v2') || 'null'); } catch { /* not stored */ }
      this.meta = { keys: {}, meals: {}, dels: {}, pend: [], pendMeals: [], seen: 0, ...(saved && typeof saved === 'object' ? saved : {}) };
    }
    return this.meta;
  },
  saveMeta() { try { localStorage.setItem('nutrilens_cloud_meta_v2', JSON.stringify(this.meta)); } catch { /* memory only */ } },
  /** A change time: now, but never at or below a time already seen in the cloud. */
  clock() { const m = this.m(), ts = Math.max(Date.now(), (m.seen || 0) + 1); m.seen = ts; return ts; },
  see(ts) { const m = this.m(); if (Number(ts) > (m.seen || 0)) m.seen = Number(ts); },

  /** kv calls this on every change. Meals are compared meal by meal; anything else is one change of the key. */
  touch(key, before, after) {
    if (!this.syncs(key) || this.quiet) return;
    const m = this.m(), ts = this.clock();
    if (key === STORAGE_KEYS.meals) {
      const parse = raw => { try { const l = JSON.parse(raw || '[]'); return Array.isArray(l) ? l : []; } catch { return []; } };
      // Compared by content: the cloud hands meals back with their fields in another order, which is not a change.
      const old = new Map(parse(before).filter(x => x?.id).map(x => [x.id, canonicalJson(x)]));
      const now = new Map(parse(after).filter(x => x?.id).map(x => [x.id, canonicalJson(x)]));
      for (const [id, s] of now) if (old.get(id) !== s) { m.meals[id] = ts; delete m.dels[id]; m.pendMeals.push(id); }
      for (const id of old.keys()) if (!now.has(id)) { m.dels[id] = ts; delete m.meals[id]; m.pendMeals.push(id); }
      m.pendMeals = [...new Set(m.pendMeals)];
    } else {
      m.keys[key] = ts; if (!m.pend.includes(key)) m.pend.push(key);
    }
    this.saveMeta();
    clearTimeout(this.timer); this.timer = setTimeout(() => this.flush(), 300);   // short: the viewer may close the app right after
  },

  /** The meal document of a meal: its month, split into CLOUD_MEAL_BUCKETS by id. */
  mealDoc(date, id) {
    let h = 0; for (const ch of String(id)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    return `${STORAGE_KEYS.meals}@${String(date || '').slice(0, 7) || 'none'}.${h % CLOUD_MEAL_BUCKETS}`;
  },
  /** A meal document in the current shape (old shape: { v: list, ts }). */
  readMealDoc(b) {
    if (b?.fmt === CLOUD_MEALS_FMT) return { items: { ...(b.items || {}) }, mt: { ...(b.mt || {}) }, del: { ...(b.del || {}) } };
    let list = []; try { list = JSON.parse(b?.v || '[]') || []; } catch { /* empty */ }
    const ts = Number(b?.ts) || 0, items = {}, mt = {};
    for (const x of Array.isArray(list) ? list : []) if (x?.id) { items[x.id] = x; mt[x.id] = ts; }
    return { items, mt, del: {} };
  },

  /** Merges what the cloud documents hold into this browser. Returns whether anything shown changed. */
  applyCloud(docs) {
    const m = this.m(), byKey = new Map(), best = new Map();
    for (const d of docs) {
      const b = d.data(); if (!b || typeof b.key !== 'string' || !this.syncs(b.key)) continue;
      this.see(b.ts);
      if (b.key === STORAGE_KEYS.meals) {
        const doc = this.readMealDoc(b);
        const offer = (id, ts, meal) => {
          this.see(ts); const cur = best.get(id);
          if (!cur || ts > cur.ts || (ts === cur.ts && !meal)) best.set(id, { ts, meal, doc: d.id });
          if (!this.where.has(id) || meal) this.where.set(id, d.id);
        };
        for (const [id, meal] of Object.entries(doc.items)) offer(id, Number(doc.mt[id]) || 0, meal);
        for (const [id, ts] of Object.entries(doc.del)) offer(id, Number(ts) || 0, null);
      } else byKey.set(b.key, b);
    }
    let changed = false;
    // Meals: the newer of this browser's change and the cloud's, meal by meal.
    const local = (() => { try { return JSON.parse(kv.get(STORAGE_KEYS.meals) || '[]') || []; } catch { return []; } })();
    const result = new Map(), pend = new Set(m.pendMeals);
    for (const x of local) if (x?.id) result.set(x.id, x);
    for (const [id, c] of best) {
      const mine = m.dels[id] ? { ts: m.dels[id], meal: null } : m.meals[id] ? { ts: m.meals[id], meal: result.get(id) } : null;
      if (mine && mine.ts > c.ts) { pend.add(id); continue; }          // ours is newer: keep it and send it
      if (mine && mine.ts === c.ts) continue;
      if (c.meal) result.set(id, c.meal); else result.delete(id);
      delete m.meals[id]; delete m.dels[id]; pend.delete(id);
    }
    for (const x of local) {                                         // here but never in the cloud: send it
      if (x?.id && !best.has(x.id) && !x.demo) { if (!m.meals[x.id]) m.meals[x.id] = this.clock(); pend.add(x.id); }
    }
    m.pendMeals = [...pend];
    const meals = [...result.values()].sort((a, b) => `${a.date} ${a.time}`.localeCompare(`${b.date} ${b.time}`));
    const raw = JSON.stringify(meals);
    if (raw !== (kv.get(STORAGE_KEYS.meals) || '[]') && (best.size || meals.length)) { kv.load(STORAGE_KEYS.meals, raw); changed = true; }
    // Other keys: the later change wins; the photo list is merged id by id.
    for (const [key, b] of byKey) {
      const ts = Number(b.ts) || 0, mine = m.keys[key] || 0;
      if (key === STORAGE_KEYS.photoCloud) {          // a map of photo id → change time (negative: removed), merged id by id
        const merged = mergeStampMap(kv.get(key), b.v);
        if (merged !== kv.get(key)) kv.load(key, merged);
        if (merged !== mergeStampMap(b.v, null) && !m.pend.includes(key)) m.pend.push(key);
        continue;
      }
      if (mine > ts) { if (!m.pend.includes(key)) m.pend.push(key); continue; }
      if (mine === ts) continue;
      const v = typeof b.v === 'string' ? b.v : null;
      if (v !== kv.get(key)) { kv.load(key, v); changed = true; }
      delete m.keys[key]; m.pend = m.pend.filter(k => k !== key);
    }
    for (const key of Object.values(STORAGE_KEYS)) {                 // here but never in the cloud: send it
      if (this.syncs(key) && key !== STORAGE_KEYS.meals && !byKey.has(key) && kv.get(key) !== null && !m.pend.includes(key)) {
        if (!m.keys[key]) m.keys[key] = this.clock();
        m.pend.push(key);
      }
    }
    this.saveMeta();
    return changed;
  },

  /** Sends what changed here, one document at a time, each merged with the cloud's current copy. */
  async flush() {
    const m = this.m(), col = this.col;
    if (!col || this.writing || (!m.pend.length && !m.pendMeals.length)) return;
    this.writing = true;
    let error = null;
    try {
      // Meals: snapshot timestamps before any await; write target months before removing moved meals from old months.
      let local; try { local = JSON.parse(kv.get(STORAGE_KEYS.meals) || '[]') || []; } catch { local = []; }
      const byId = new Map(local.filter(x => x?.id).map(x => [x.id, x]));
      const sentMealTs = new Map(), failedMealIds = new Set();
      const upsertGroups = new Map(), moveRemoveGroups = new Map(), moveTarget = new Map();
      const add = (map, doc, id) => { if (!map.has(doc)) map.set(doc, new Set()); map.get(doc).add(id); };
      for (const id of [...m.pendMeals]) {
        const meal = byId.get(id);
        if (meal?.demo) continue;
        if (meal) { delete m.dels[id]; if (!m.meals[id]) m.meals[id] = this.clock(); }
        else { delete m.meals[id]; if (!m.dels[id]) m.dels[id] = this.clock(); }
        sentMealTs.set(id, meal ? m.meals[id] : m.dels[id]);
        const was = this.where.get(id);
        if (meal) {
          const target = this.mealDoc(meal.date, id);
          add(upsertGroups, target, id);
          if (was && was !== target) { add(moveRemoveGroups, was, id); moveTarget.set(id, target); }
        } else add(upsertGroups, was || this.mealDoc(todayStr(), id), id);   // a tombstone needs a home
      }
      // Phase 1: write target months (upserts) and tombstones.
      for (const [docId, ids] of upsertGroups) {
        try {
          const ref = col.doc(docId), snap = await ref.get();
          const cur = snap.exists ? this.readMealDoc(snap.data()) : { items: {}, mt: {}, del: {} };
          for (const id of ids) {
            if (!isSafeKey(id)) continue;
            const meal = byId.get(id), ts = sentMealTs.get(id);
            const theirs = Math.max(Number(cur.mt[id]) || 0, Number(cur.del[id]) || 0);
            if (theirs > ts) continue;                               // the cloud has a newer change: the next read brings it
            if (meal) { cur.items[id] = meal; cur.mt[id] = ts; delete cur.del[id]; }
            else { delete cur.items[id]; delete cur.mt[id]; cur.del[id] = ts; }
          }
          const cutoff = Date.now() - CLOUD_TOMBSTONE_DAYS * 864e5;
          for (const [id, ts] of Object.entries(cur.del)) if (ts < cutoff) delete cur.del[id];
          await ref.set({ key: STORAGE_KEYS.meals, fmt: CLOUD_MEALS_FMT, items: cur.items, mt: cur.mt, del: cur.del, ts: this.clock() });
          for (const id of ids) if (!moveTarget.has(id)) this.where.set(id, docId);
        } catch (e) {
          error ||= e; ids.forEach(id => failedMealIds.add(id));
          console.warn('[NutriLens] cloud meals', docId, e);         // other documents still go
        }
      }
      // Phase 2: remove moved meals from their old month only when the target month write succeeded.
      for (const [docId, ids] of moveRemoveGroups) {
        const ready = [...ids].filter(id => !failedMealIds.has(id));
        if (!ready.length) continue;
        try {
          const ref = col.doc(docId), snap = await ref.get();
          if (!snap.exists) { for (const id of ready) this.where.set(id, moveTarget.get(id)); continue; }
          const cur = this.readMealDoc(snap.data());
          for (const id of ready) {
            const ts = sentMealTs.get(id);
            const theirs = Math.max(Number(cur.mt[id]) || 0, Number(cur.del[id]) || 0);
            if (theirs > ts) continue;
            delete cur.items[id]; delete cur.mt[id];
          }
          const cutoff = Date.now() - CLOUD_TOMBSTONE_DAYS * 864e5;
          for (const [id, ts] of Object.entries(cur.del)) if (ts < cutoff) delete cur.del[id];
          await ref.set({ key: STORAGE_KEYS.meals, fmt: CLOUD_MEALS_FMT, items: cur.items, mt: cur.mt, del: cur.del, ts: this.clock() });
          for (const id of ready) this.where.set(id, moveTarget.get(id));
        } catch (e) {
          error ||= e; ready.forEach(id => failedMealIds.add(id));
          console.warn('[NutriLens] cloud meals', docId, e);
        }
      }
      const cleared = new Set();
      for (const [id, ts] of sentMealTs) {
        if (!failedMealIds.has(id) && (m.meals[id] || m.dels[id]) === ts) {
          cleared.add(id); delete m.meals[id]; delete m.dels[id];    // the cloud now holds this exact change
        }
      }
      m.pendMeals = m.pendMeals.filter(id => !cleared.has(id) && !byId.get(id)?.demo);   // demo meals never go to the cloud
      this.saveMeta();
      // Other keys.
      for (const key of [...m.pend]) {
        try {
          if (!m.keys[key]) m.keys[key] = this.clock();
          const sentTs = m.keys[key], localV = kv.get(key);
          const ref = col.doc(key), snap = await ref.get(), cloudB = snap.exists ? snap.data() : null;
          let v = localV, ts = sentTs;
          if (key === STORAGE_KEYS.photoCloud) v = mergeStampMap(v, cloudB?.v);
          else if (cloudB && Number(cloudB.ts) > ts) {
            if (m.keys[key] === sentTs) { m.pend = m.pend.filter(k => k !== key); delete m.keys[key]; }
            this.saveMeta(); continue;                               // newer there
          }
          ts = Math.max(ts, (Number(cloudB?.ts) || 0) + (key === STORAGE_KEYS.photoCloud ? 1 : 0));
          await ref.set({ key, v, ts });
          if (key === STORAGE_KEYS.photoCloud) {
            const merged = mergeStampMap(kv.get(key), v);
            if (merged !== kv.get(key)) kv.load(key, merged);
          }
          if (m.keys[key] === sentTs) { m.pend = m.pend.filter(k => k !== key); delete m.keys[key]; }
        } catch (e) { error ||= e; console.warn('[NutriLens] cloud key', key, e); }
        this.saveMeta();
      }
    } finally { this.writing = false; }
    if (error) {
      this.why = String(error?.code || error?.message || error).slice(0, 60);
      if (!this.failed) { this.failed = true; toast(t(error?.code === 'quota_exceeded' ? 'cloudFull' : 'cloudFail'), 'error'); }
      clearTimeout(this.timer); this.timer = setTimeout(() => this.flush(), 30_000);
    } else {
      this.failed = false; this.lastOk = Date.now(); this.why = '';
      if (m.pend.length || m.pendMeals.length) { clearTimeout(this.timer); this.timer = setTimeout(() => this.flush(), 300); }
    }
  },

  /** Reaches the viewer's cloud collection and merges it in. Resolves true when connected. */
  async connect(seq = ++this.connectSeq) {
    if (seq !== this.connectSeq) return false;
    if (!globalThis.claude?.use) { this.why = 'no-runtime'; return false; }
    // Called on window.claude itself: use() is a method of the runtime and fails when detached from it.
    const [cdb, user] = await Promise.all([globalThis.claude.use('db'), globalThis.claude.use('user')]);
    if (seq !== this.connectSeq) return false;
    if (!cdb || !user) { this.why = !cdb ? 'no-db' : 'no-user'; return false; }
    const id = await user.id();
    if (seq !== this.connectSeq) return false;
    if (!id) { this.why = 'no-id'; return false; }
    const col = cdb.collection(`data/users/${id}`);              // the viewer's own collection (3 segments: a collection path)
    const snap = await col.get();
    if (seq !== this.connectSeq) return false;
    const changed = this.applyCloud(snap.docs);
    // Documents of the first cloud version (one per month): their meals are now in the new documents once sent.
    const old = snap.docs.filter(d => /@\d{4}-\d{2}$|@none$/.test(d.id) && d.data()?.key === STORAGE_KEYS.meals);
    Object.assign(this, { db: cdb, col, photoCol: cdb.doc(`data/users/${id}/photos`).collection('items'), why: '' });
    if (old.length) {
      const m = this.m();
      for (const d of old) for (const mid of Object.keys(this.readMealDoc(d.data()).items)) { m.pendMeals.push(mid); this.where.delete(mid); }
      m.pendMeals = [...new Set(m.pendMeals)];
      await this.flush();
      if (seq !== this.connectSeq) return false;
      if (!this.failed) for (const d of old) {
        if (seq !== this.connectSeq) return false;
        await col.doc(d.id).delete().catch(() => {});
      }
    } else this.flush();
    return changed;
  },

  /** Races one connect() attempt against a 12 s timeout; invalidates the attempt if it does not finish in time. */
  async raceConnect() {
    const seq = ++this.connectSeq;
    this.why = '';
    let tmr;
    const ok = await Promise.race([
      this.connect(seq).then(() => true).catch(e => {
        if (seq === this.connectSeq) {
          this.why = String(e?.code || e?.message || e).slice(0, 60);
          console.warn('[NutriLens] cloud', e);
        }
        return false;
      }),
      new Promise(r => { tmr = setTimeout(() => r(false), 12_000); })
    ]);
    clearTimeout(tmr);
    if (ok && this.col && seq === this.connectSeq) return true;
    if (seq === this.connectSeq) {
      if (!ok && !this.why) this.why = 'timeout';
      this.connectSeq++;
      this.col = null; this.photoCol = null;
    }
    return false;
  },

  /** Before the app starts. Resolves 'ok', or 'offline' once the viewer chose to go on without the cloud. */
  async start() {
    clearTimeout(this.retryTimer);
    const loading = setTimeout(() => cloudOverlay.show('loading'), 400);
    const ok = await this.raceConnect();
    clearTimeout(loading);
    if (ok) { cloudOverlay.hide(); return 'ok'; }
    const choice = await cloudOverlay.ask();
    if (choice === 'retry') return this.start();
    this.retryLater();
    return 'offline';
  },
  /** While offline: try again every 30 s; once connected, merge and redraw. */
  retryLater() {
    clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(async () => {
      if (this.col) return;
      if (await this.raceConnect()) {
        renderAll(); photoHooks.scheduleCloudSync(); toast(t('cloudBack')); return;
      }
      if (!this.col) this.retryLater();
    }, 30_000);
  },
  /** Back in the foreground: another device may have changed something meanwhile. */
  async refresh() {
    if (!this.col || this.writing) return;
    try {
      const snap = await this.col.get();
      if (this.applyCloud(snap.docs)) { renderAll(); photoHooks.scheduleCloudSync(); }
      this.flush();
    } catch (e) { console.warn('[NutriLens] cloud refresh', e); }
  }
};

/** The full-screen notice while the cloud records load, and the choice when they cannot be reached. */
cloudOverlay = {
  el: null, onClick: null,
  ensure() {
    if (this.el) return this.el;
    this.el = document.createElement('div');
    this.el.className = 'fixed inset-0 z-[80] bg-white dark:bg-night-base flex items-center justify-center p-6 text-center overscroll-contain';
    this.el.setAttribute?.('role', 'dialog');
    this.el.setAttribute?.('aria-modal', 'true');
    this.el.setAttribute?.('aria-labelledby', 'cloudOverlayTitle');
    document.body.append(this.el);
    return this.el;
  },
  show(kind) {
    const el = this.ensure();
    el.innerHTML = kind === 'loading'
      ? `<div class="space-y-3 text-slate-600 dark:text-slate-300" role="status" aria-live="polite">
          <h2 id="cloudOverlayTitle" class="sr-only">${t('cloudLoading')}</h2>
          ${icon('loader', 'animate-spin text-2xl text-emerald-600 dark:text-emerald-400')}
          <p class="text-sm">${t('cloudLoading')}</p></div>` : '';
    if (typeof dialogA11y !== 'undefined') dialogA11y.activate(el);
  },
  hide() {
    if (this.el && this.onClick) this.el.removeEventListener('click', this.onClick);
    if (this.el && typeof dialogA11y !== 'undefined') dialogA11y.deactivate(this.el);
    this.onClick = null; this.el?.remove(); this.el = null;
  },
  ask() {
    let persistent = false;
    try { localStorage.setItem('nutrilens_probe', '1'); localStorage.removeItem('nutrilens_probe'); persistent = true; } catch { /* memory only */ }
    const el = this.ensure();
    if (this.onClick) { el.removeEventListener('click', this.onClick); this.onClick = null; }
    el.innerHTML = `<div class="max-w-sm space-y-4">
      ${icon('circle-alert', 'text-3xl text-amber-500 dark:text-amber-400')}
      <h2 id="cloudOverlayTitle" class="text-lg font-bold">${t('cloudDownTitle')}</h2>
      <p class="text-sm text-slate-600 dark:text-slate-300">${t('cloudDownBody')}</p>
      <p class="text-xs text-slate-500 dark:text-slate-400">${t(persistent ? 'cloudDownLocal' : 'cloudDownMemory')}</p>
      <div class="space-y-2">
        <button type="button" data-cloud="retry" class="btn btn-primary w-full py-3">${t('cloudRetry')}</button>
        <button type="button" data-cloud="offline" class="btn btn-outline w-full py-3">${t('cloudGoOffline')}</button>
      </div></div>`;
    if (typeof dialogA11y !== 'undefined') dialogA11y.activate(el);
    return new Promise(resolve => {
      const onClick = e => {
        const b = e.target.closest('[data-cloud]'); if (!b) return;
        el.removeEventListener('click', onClick);
        if (this.onClick === onClick) this.onClick = null;
        if (b.dataset.cloud === 'retry') this.show('loading'); else this.hide();
        resolve(b.dataset.cloud);
      };
      this.onClick = onClick;
      el.addEventListener('click', onClick);
    });
  }
};
if (IS_CLAUDE) {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') cloud.flush(); else cloud.refresh();
  });
  window.addEventListener('pagehide', () => cloud.flush());
}

/* ── 2. Claude artifact AI (runtime `sample`) ───────────────────────── */
/** A Gemini responseSchema as standard JSON Schema text, fields in their propertyOrdering (reasoning first). */
function schemaToJson(s) {
  if (!s || typeof s !== 'object') return s;
  const out = {};
  for (const [k, v] of Object.entries(s)) {
    if (k === 'propertyOrdering') continue;
    if (k === 'type') out.type = String(v).toLowerCase();
    else if (k === 'items') out.items = schemaToJson(v);
    else if (k === 'properties') {
      const order = s.propertyOrdering || Object.keys(v);
      out.properties = Object.fromEntries([...order, ...Object.keys(v).filter(n => !order.includes(n))]
        .filter(n => v[n]).map(n => [n, schemaToJson(v[n])]));
    } else out[k] = v;
  }
  return out;
}

const dataPartToBlob = ({ mime_type: type, data }) => {
  const bin = atob(data), bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type });
};

/**
 * The Claude build's AI (IS_CLAUDE): the same prompts, tasks and parsing as Gemini, sent through the artifact runtime's
 * `sample` on the viewer's own Claude account.
 */
claudeAI = {
  sampleP: null,
  sample() {                       // a null answer is not kept: the runtime may only have been slow to start
    this.sampleP ??= (globalThis.claude?.use ? Promise.resolve(globalThis.claude.use('sample')).catch(() => null) : Promise.resolve(null))
      .then(f => { if (!f) this.sampleP = null; return f; });
    return this.sampleP;
  },
  validModel: id => (CONFIG.claude.modelOptions.some(([v]) => v === id) ? id : CONFIG.claude.defaultModel),
  /** sample options for a stored choice: a tier, or a named model that falls back to the tier it belongs to. */
  modelOptions(id) {
    if (id.startsWith('tier:')) return { modelTier: id.slice(5) };
    return { model: id, modelTier: /opus/.test(id) ? 'complex' : 'default' };
  },
  /** The name shown in the model list (`short`: without "(recommended)", for result notes). */
  label(id, short = false) {
    const opt = CONFIG.claude.modelOptions.find(([v]) => v === id);
    if (opt) return opt[1].startsWith('Claude') ? opt[1] : t(short ? 'claudeModelDefaultShort' : opt[1]);
    return id.startsWith('tier:') ? t('claudeTier', { tier: t(`claudeTier_${id.slice(5)}`) }) : id;
  },
  /** One rejected `sample` call as an Error the app can show; a cancel becomes an AbortError like fetch's. */
  error(e) {
    if (e?.code === 'cancelled') return new DOMException('Aborted', 'AbortError');
    const key = { rate_limited: 'claudeRateLimited', not_granted: 'claudeNotGranted', sampling_disabled: 'claudeDisabled',
      session_expired: 'claudeSignIn', image_rejected: 'claudeImage', images_unavailable: 'claudeImage', refused: 'claudeRefused',
      invalid_json: 'emptyResult', empty_completion: 'emptyResult', upstream_error: 'claudeBusy' }[e?.code];
    return Object.assign(new Error(key ? t(key) : t('claudeOther', { code: String(e?.code || 'error') })), { status: 'claude', code: e?.code });
  },
  async generate({ model, parts, system, signal, run, task = NUTRITION_TASK }) {
    const startedAt = Date.now();
    const sample = await this.sample();
    if (!sample) throw Object.assign(new Error(t('claudeUnavailable')), { status: 'claude' });
    const text = parts.filter(p => p.text).map(p => p.text).join('\n');
    const images = parts.filter(p => p.inline_data).map(p => dataPartToBlob(p.inline_data));
    const prompt = `${system}\n\n${text}\n\nReply with only one JSON object (no Markdown, no other text) that follows this JSON Schema, `
      + `writing its fields in the order listed:\n${JSON.stringify(schemaToJson(task.schema))}`;
    const opts = { signal, cache: false, ...this.modelOptions(model), ...(images.length ? { images } : {}) };
    let res;
    try { res = await sample(prompt, opts); }
    catch (e) {
      const err = this.error(e);
      run?.attempts.push({ error: `${e?.code || 'error'}: ${String(e?.message || '').slice(0, 80)}`, ms: Date.now() - startedAt });
      throw err;
    }
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');   // cancelled while the answer was on its way
    const used = res.modelApplied || (res.modelTierApplied ? `tier:${res.modelTierApplied}` : model);
    run?.attempts.push({ status: 'ok', ms: Date.now() - startedAt, used, truncated: res.truncated });
    if (res.truncated) throw Object.assign(new Error(t('emptyResult')), { status: 'claude' });
    const result = task.parse({ candidates: [{ content: { parts: [{ text: extractJsonText(res.text) }] } }] });
    if (run) Object.assign(run, { used, chars: res.text.length }, task.summarize(result));
    result.meta = { ms: Date.now() - startedAt, attempts: 1, model: used, claude: true };
    result.modelUsed = this.label(used, true);
    console.info('[NutriLens] Claude', used, result.meta);
    return result;
  }
};

/* ── 3. Claude cloud meal photos (injected into photos.js) ──────────── */
if (typeof registerCloudPhotos === 'function') {
  registerCloudPhotos(({ store: pStore, getRetention, dataUrlRe }) => {
    const mgr = {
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
      /** A JPEG data URL at most `px` on its long side (releases canvas & image buffers immediately). */
      shrink: (src, px, quality) => new Promise((resolve, reject) => {
        const img = new Image();
        const release = () => { img.onload = img.onerror = null; img.src = ''; };
        img.onload = () => {
          const k = Math.min(1, px / Math.max(img.width, img.height));
          const c = Object.assign(document.createElement('canvas'), { width: Math.round(img.width * k), height: Math.round(img.height * k) });
          try {
            c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
            resolve(c.toDataURL('image/jpeg', quality));
          } catch (err) { reject(err); } finally { c.width = 0; c.height = 0; release(); }
        };
        img.onerror = err => { release(); reject(err); };
        img.src = src;
      }),
      /** Resolves [src] when found, [] when confirmed missing/invalid, or null on network/unavailable error (do not cache). */
      async fetch(id) {
        const col = this.col(); if (!col) return null;
        try {
          const snap = await col.doc(id).get();
          const src = snap.exists ? snap.data()?.src : '';
          if (typeof src !== 'string' || !dataUrlRe.test(src)) return [];
          pStore.put({ id, date: snap.data().date || todayStr(), savedAt: Date.now(), images: [src] }).catch(() => {});
          return [src];
        } catch { return null; }
      },
      /** Uploads the photos of logged meals not yet in the cloud and deletes those no longer wanted. One write at a time. */
      async sync() {
        const col = this.col(); if (!col) return;
        if (this.running) { this.again = true; return; }
        this.running = true;
        try {
          const cutoff = getRetention() === 'days' ? shiftDate(todayStr(), -CONFIG.photos.retentionDays) : '';
          const wanted = new Map(db.meals().filter(m => m.photoId && !m.demo && m.date >= cutoff).map(m => [m.photoId, m.date]));
          const have = new Set(this.ids());
          for (const [id, date] of wanted) {
            this.goneSince.delete(id);
            if (have.has(id)) { mgr.pending.delete(id); continue; }
            try {                                                          // one bad photo must not stop the others
              const stored = await pStore.get(id).then(r => r?.images || []).catch(() => []);
              const images = stored.length ? stored : mgr.pending.get(id) || [];
              if (!images.length) continue;                                // not on this device: another device sends it
              let src = await this.shrink(images[0], CONFIG.photos.cloudPx, 0.7);
              if (src.length > 200_000) src = await this.shrink(images[0], CONFIG.photos.cloudPx, 0.45);
              await col.doc(id).set({ date, src });
              mgr.pending.delete(id);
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
    return mgr;
  });
}
