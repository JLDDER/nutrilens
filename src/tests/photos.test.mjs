/**
 * Unit tests for src/js/photos.js: IndexedDB handle recovery, loadPhotos caching/dedup/LRU,
 * cloudPhotos.sync pending retention on failure, shared photoId pruning, viewer race guard,
 * share canvas Math.sqrt cap, toBlob null handling, ObjectURL cleanup, and MIME whitelist.
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { loadApp, plain } from './load.mjs';

const JPEG = 'data:image/jpeg;base64,' + Buffer.from('fake-jpeg').toString('base64');
const PNG = 'data:image/png;base64,' + Buffer.from('fake-png').toString('base64');
const WEBP = 'data:image/webp;base64,' + Buffer.from('fake-webp').toString('base64');

/** Minimal in-memory IndexedDB fake supporting open/close/versionchange and 'photos' object store. */
function makeFakeIDB(initial = []) {
  const records = new Map(initial.map(r => [r.id, r]));
  let openCount = 0;
  const conns = [];
  const makeTx = () => {
    const tx = { oncomplete: null, onerror: null, onabort: null, error: null };
    const finish = () => queueMicrotask(() => tx.oncomplete?.());
    const storeApi = {
      put(rec) { records.set(rec.id, rec); finish(); return { result: rec.id }; },
      get(id) { const r = { result: records.get(id) }; finish(); return r; },
      count() { const r = { result: records.size }; finish(); return r; },
      getAllKeys() { const r = { result: [...records.keys()] }; finish(); return r; },
      delete(id) { records.delete(id); finish(); return { result: undefined }; },
      clear() { records.clear(); finish(); return { result: undefined }; },
      index(name) {
        assert.equal(name, 'date');
        return {
          getAllKeys(range) {
            const keys = [...records.values()].filter(r => r.date < range.upper).map(r => r.id);
            finish();
            return { result: keys };
          }
        };
      }
    };
    tx.objectStore = () => storeApi;
    return tx;
  };
  const indexedDB = {
    open() {
      openCount++;
      const conn = {
        id: openCount, closed: false, onclose: null, onversionchange: null,
        close() { this.closed = true; },
        transaction() {
          if (this.closed) throw new Error('InvalidStateError: connection closed');
          return makeTx();
        },
        createObjectStore() { return { createIndex() {} }; }
      };
      conns.push(conn);
      const req = { result: conn, error: null, onupgradeneeded: null, onsuccess: null, onerror: null };
      queueMicrotask(() => req.onsuccess?.());
      return req;
    }
  };
  const IDBKeyRange = { upperBound: (upper, open) => ({ upper, open }) };
  return { indexedDB, IDBKeyRange, records, conns, get openCount() { return openCount; } };
}

describe('photos.js robustness', () => {
  test('photoStore.open recovers cleanly after IDB onclose and onversionchange', async () => {
    const idb = makeFakeIDB([{ id: 'p1', date: '2026-10-01', images: [JPEG] }]);
    const app = loadApp({ globals: { indexedDB: idb.indexedDB, IDBKeyRange: idb.IDBKeyRange } });
    const store = app.get('photoStore');

    const db1 = await store.open();
    assert.equal(idb.openCount, 1);
    assert.equal(await store.open(), db1);
    assert.equal(idb.openCount, 1);
    assert.equal(typeof db1.onclose, 'function', 'photoStore.open must attach db.onclose');
    assert.equal(typeof db1.onversionchange, 'function', 'photoStore.open must attach db.onversionchange');

    // Simulate Safari evicting the IDB handle.
    db1.closed = true;
    db1.onclose();
    const db2 = await store.open();
    assert.equal(idb.openCount, 2);
    assert.notEqual(db2, db1);

    // Simulate another tab triggering versionchange.
    db2.onversionchange();
    const db3 = await store.open();
    assert.equal(idb.openCount, 3);
    assert.notEqual(db3, db2);
    assert.equal((await store.get('p1')).id, 'p1');
  });

  test('loadPhotos deduplicates concurrent requests, does not cache [] on cloud fetch error, and caps photoCache at 40 (LRU)', async () => {
    const idb = makeFakeIDB();
    const app = loadApp({ globals: { NUTRILENS_PROVIDER: 'claude', indexedDB: idb.indexedDB, IDBKeyRange: idb.IDBKeyRange } });
    const loadPhotos = app.get('loadPhotos');
    const photoCache = app.get('photoCache');
    const cloud = app.get('cloud');

    // 1. Network error must NOT poison photoCache with [].
    let failNet = true;
    let calls = 0;
    const docs = new Map([['p1', { src: JPEG, date: '2026-10-01' }]]);
    let deferredGet = null;
    cloud.photoCol = {
      doc: id => ({
        get: async () => {
          calls++;
          if (id === 'p1' && failNet) throw new Error('network down');
          if (id === 'conc1') {
            return new Promise(res => { deferredGet = () => res({ exists: true, data: () => ({ src: JPEG, date: '2026-10-01' }) }); });
          }
          return { exists: docs.has(id), data: () => docs.get(id) };
        }
      })
    };

    assert.deepEqual(plain(await loadPhotos('p1')), []);
    assert.equal(photoCache.has('p1'), false, 'network error must NOT write [] into photoCache');

    // Recovery on retry once network returns.
    failNet = false;
    assert.deepEqual(plain(await loadPhotos('p1')), [JPEG]);
    assert.equal(photoCache.has('p1'), true);

    // 2. Confirmed missing photo IS cached as [].
    const beforeMissing = calls;
    assert.deepEqual(plain(await loadPhotos('missing1')), []);
    assert.equal(photoCache.has('missing1'), true, 'confirmed not-found should be cached as []');
    assert.deepEqual(plain(await loadPhotos('missing1')), []);
    assert.equal(calls, beforeMissing + 1, 'cached [] avoids second cloud read');

    // 3. Concurrent in-flight deduplication.
    const beforeConc = calls;
    const pA = loadPhotos('conc1');
    const pB = loadPhotos('conc1');
    const pC = loadPhotos('conc1');
    await new Promise(r => setTimeout(r, 10));
    assert.equal(calls, beforeConc + 1, 'concurrent loadPhotos must share one in-flight request');
    deferredGet();
    const [rA, rB, rC] = await Promise.all([pA, pB, pC]);
    assert.deepEqual(plain(rA), [JPEG]);
    assert.deepEqual(plain(rB), [JPEG]);
    assert.deepEqual(plain(rC), [JPEG]);

    // 4. LRU cap at 40 entries.
    photoCache.clear();
    for (let i = 0; i < 40; i++) {
      docs.set(`lru-${i}`, { src: JPEG, date: '2026-10-01' });
      await loadPhotos(`lru-${i}`);
    }
    assert.equal(photoCache.size, 40);
    // Touch lru-0 so lru-1 becomes the least recently used.
    await loadPhotos('lru-0');
    for (let i = 40; i < 45; i++) {
      docs.set(`lru-${i}`, { src: JPEG, date: '2026-10-01' });
      await loadPhotos(`lru-${i}`);
    }
    assert.equal(photoCache.size, 40, 'photoCache must be capped at 40 entries');
    assert.equal(photoCache.has('lru-0'), true, 'recently accessed lru-0 must survive LRU eviction');
    assert.equal(photoCache.has('lru-1'), false, 'oldest untouched lru-1 must be evicted');
  });

  test('loadPhotos does not cache [] on Claude IDB error + cloud miss, and photos.clear() drops stale inFlight requests', async () => {
    const idb = makeFakeIDB([{ id: 'local-only', date: '2026-10-01', images: [JPEG] }]);
    const app = loadApp({ globals: { NUTRILENS_PROVIDER: 'claude', indexedDB: idb.indexedDB, IDBKeyRange: idb.IDBKeyRange } });
    const loadPhotos = app.get('loadPhotos');
    const photoCache = app.get('photoCache');
    const photoStore = app.get('photoStore');
    const photos = app.get('photos');
    const cloud = app.get('cloud');

    // 1. On Claude build, IDB error + cloud miss must NOT cache [] in photoCache.
    const docs = new Map([['cloud-hit', { src: PNG, date: '2026-10-01' }]]);
    cloud.photoCol = {
      doc: id => ({ get: async () => ({ exists: docs.has(id), data: () => docs.get(id) }) })
    };
    const origGet = photoStore.get.bind(photoStore);
    let failIdb = true;
    photoStore.get = async id => {
      if (failIdb) throw new Error('IDB temporarily unavailable');
      return origGet(id);
    };

    assert.deepEqual(plain(await loadPhotos('local-only')), []);
    assert.equal(photoCache.has('local-only'), false, 'IDB error + cloud miss on Claude build must NOT cache []');

    // Cloud hit still caches even when local IDB failed.
    assert.deepEqual(plain(await loadPhotos('cloud-hit')), [PNG]);
    assert.equal(photoCache.has('cloud-hit'), true, 'cloud hit should still be cached when local IDB failed');

    // Once IDB recovers, local-only photo loads cleanly.
    failIdb = false;
    assert.deepEqual(plain(await loadPhotos('local-only')), [JPEG]);
    assert.equal(photoCache.has('local-only'), true);

    // 2. photos.clear() clears inFlight so a subsequent loadPhotos never inherits a pre-clear pending promise.
    let resolveStale;
    let calls = 0;
    photoStore.get = id => {
      calls++;
      if (calls === 1) return new Promise(res => { resolveStale = () => res({ id, images: [JPEG] }); });
      return origGet(id);
    };
    const pOld = loadPhotos('stale1');
    await photos.clear();
    const pNew = loadPhotos('stale1');
    assert.notEqual(pNew, pOld, 'loadPhotos after photos.clear() must not reuse pre-clear inFlight promise');
    assert.deepEqual(plain(await pNew), []);
    resolveStale();
    await pOld;
    assert.deepEqual(plain(photoCache.get('stale1')), [], 'stale pre-clear promise must not overwrite post-clear cache');
    clearTimeout(app.get('cloudPhotos').timer);
  });

  test('cloudPhotos.sync keeps pending photo on set() failure and deletes only after set() succeeds', async () => {
    const app = loadApp({ globals: { NUTRILENS_PROVIDER: 'claude' } });
    const cloud = app.get('cloud');
    const cloudPhotos = app.get('cloudPhotos');
    const today = app.get('todayStr')();

    app.get('db').saveMeals([{ id: 'm1', date: today, time: '12:00', name: '便當', cal: 500, p: 30, c: 50, f: 15, items: [], photoId: 'p1' }]);
    cloudPhotos.pending.set('p1', [JPEG]);
    cloudPhotos.shrink = async src => src;

    let failSet = true;
    const written = new Map();
    cloud.photoCol = {
      doc: id => ({
        set: async body => {
          if (failSet) throw new Error('offline');
          written.set(id, body);
        },
        delete: async () => { written.delete(id); }
      })
    };

    await cloudPhotos.sync();
    assert.equal(cloudPhotos.pending.has('p1'), true, 'pending entry must stay when set() fails');
    assert.equal(written.has('p1'), false);

    failSet = false;
    await cloudPhotos.sync();
    assert.equal(cloudPhotos.pending.has('p1'), false, 'pending entry must be deleted after set() succeeds');
    assert.equal(written.has('p1'), true);
    assert.ok(plain(cloudPhotos.ids()).includes('p1'));
    clearTimeout(cloudPhotos.timer);
  });

  test('photos.prune protects shared photoId referenced by a recent meal despite old IDB record date', async () => {
    const tmpApp = loadApp();
    const today = tmpApp.get('todayStr')();
    const oldDate = tmpApp.get('shiftDate')(today, -120);

    const idb = makeFakeIDB([
      { id: 'shared1', date: oldDate, images: [JPEG] },
      { id: 'expired1', date: oldDate, images: [JPEG] },
      { id: 'orphan1', date: today, images: [JPEG] }
    ]);
    const app = loadApp({ globals: { indexedDB: idb.indexedDB, IDBKeyRange: idb.IDBKeyRange } });
    app.run('renderAll = () => {};');
    app.get('db').saveMeals([
      { id: 'm-old-shared', date: oldDate, time: '12:00', name: '舊餐', cal: 500, p: 30, c: 50, f: 15, items: [], photoId: 'shared1' },
      { id: 'm-new-shared', date: today, time: '12:00', name: '今天再記', cal: 500, p: 30, c: 50, f: 15, items: [], photoId: 'shared1' },
      { id: 'm-expired', date: oldDate, time: '18:00', name: '過期餐', cal: 500, p: 30, c: 50, f: 15, items: [], photoId: 'expired1' }
    ]);

    await app.get('photos').prune();
    assert.equal(idb.records.has('shared1'), true, 'shared photoId with a recent meal must NOT be pruned');
    assert.equal(idb.records.has('expired1'), false, 'photoId whose meals are all older than retention must be pruned');
    assert.equal(idb.records.has('orphan1'), false, 'unreferenced orphan photoId must be pruned');
  });

  test('openPhotoViewer viewSeq guard blocks slow fetch from overwriting newer selection or opened modal', async () => {
    const titleEl = { textContent: '' };
    const imgEl = { src: '', classList: { remove() {}, toggle() {}, contains: () => false } };
    const scrollerEl = { scrollTo() {} };
    const counterEl = { textContent: '' };
    const modalEls = {
      photoModal: { id: 'photoModal', classList: new Set(), querySelector: () => null },
      goalModal: { id: 'goalModal', classList: new Set(), querySelector: () => null }
    };
    const wrapClassList = set => ({
      add: c => set.add(c), remove: c => set.delete(c), contains: c => set.has(c),
      toggle: (c, f) => (f === undefined ? (set.has(c) ? set.delete(c) : set.add(c)) : f ? set.add(c) : set.delete(c))
    });
    for (const m of Object.values(modalEls)) m.classList = wrapClassList(m.classList);
    const els = { '#photoTitle': titleEl, '#photoImg': imgEl, '#photoScroller': scrollerEl, '#photoCounter': counterEl,
      '#photoModal': modalEls.photoModal, '#goalModal': modalEls.goalModal };
    const doc = {
      addEventListener() {}, removeEventListener() {},
      body: { style: {} },
      documentElement: { classList: wrapClassList(new Set()), lang: 'zh-Hant' },
      querySelector: sel => els[sel] || null,
      querySelectorAll: sel => (sel === '.modal.open' ? Object.values(modalEls).filter(m => m.classList.contains('open')) : []),
      getElementById: id => els['#' + id] || null,
      createElement: () => ({}), hidden: false, title: ''
    };
    const win = { addEventListener() {}, removeEventListener() {}, scrollY: 0, scrollTo() {} };
    const app = loadApp({ globals: { document: doc, window: win } });
    const today = app.get('todayStr')();
    app.get('db').saveMeals([
      { id: 'mealA', date: today, time: '12:00', name: '餐點A', cal: 500, p: 30, c: 50, f: 15, items: [], photoId: 'slowA' },
      { id: 'mealB', date: today, time: '18:00', name: '餐點B', cal: 600, p: 35, c: 60, f: 18, items: [], photoId: 'fastB' }
    ]);

    let resolveSlowA;
    app.run(`loadPhotos = id => {
      if (id === 'slowA') return new Promise(r => { globalThis.__resolveSlowA = r; });
      return Promise.resolve([${JSON.stringify(JPEG)}]);
    };`);

    // 1. User taps A (slow), then taps B (fast) -> A resolving later must NOT overwrite B.
    const pA = app.get('openPhotoViewer')('mealA');
    resolveSlowA = app.get('globalThis.__resolveSlowA');
    await app.get('openPhotoViewer')('mealB');
    assert.equal(app.get('viewer').mealId, 'mealB');
    assert.equal(titleEl.textContent, '餐點B');
    resolveSlowA([PNG]);
    await pA;
    assert.equal(app.get('viewer').mealId, 'mealB', 'stale slow fetch must not overwrite viewer');
    assert.equal(titleEl.textContent, '餐點B');

    // 2. User taps A (slow), then opens goalModal -> A resolving later must NOT hijack goalModal.
    app.get('modal').close();
    const pA2 = app.get('openPhotoViewer')('mealA');
    resolveSlowA = app.get('globalThis.__resolveSlowA');
    app.get('modal').open('goalModal');
    assert.equal(modalEls.goalModal.classList.contains('open'), true);
    resolveSlowA([PNG]);
    await pA2;
    assert.equal(modalEls.goalModal.classList.contains('open'), true, 'stale photo fetch must not close goalModal');
    assert.equal(modalEls.photoModal.classList.contains('open'), false, 'stale photo fetch must not open photoModal');
  });

  test('paintCanvas uses Math.sqrt cap, toBlob null shows error toast, shareModal close revokes URL, importList enforces MIME whitelist', async () => {
    const revoked = [];
    const fakeURL = { createObjectURL: () => 'blob:share-1', revokeObjectURL: u => revoked.push(u) };
    const mkCtx = () => ({ scale() {}, fillRect() {}, fillText() {}, beginPath() {}, moveTo() {}, arcTo() {}, closePath() {},
      fill() {}, save() {}, clip() {}, drawImage() {}, restore() {}, measureText: () => ({ width: 10 }) });
    const makeCanvas = () => ({ width: 0, height: 0, getContext: () => mkCtx(), toBlob: cb => cb(null) });
    const wrapClassList = set => ({
      add: c => set.add(c), remove: c => set.delete(c), contains: c => set.has(c),
      toggle: (c, f) => (f === undefined ? (set.has(c) ? set.delete(c) : set.add(c)) : f ? set.add(c) : set.delete(c))
    });
    const shareModalEl = { id: 'shareModal', classList: wrapClassList(new Set(['open'])), querySelector: () => null };
    const sharePreviewEl = { src: 'blob:share-1', classList: wrapClassList(new Set()), removeAttribute(k) { if (k === 'src') this.src = ''; } };
    const shareBusyEl = { classList: wrapClassList(new Set()) };
    const shareGoalsEl = { checked: false };
    const els = { '#shareModal': shareModalEl, '#sharePreview': sharePreviewEl, '#shareBusy': shareBusyEl, '#shareGoals': shareGoalsEl };
    const doc = {
      addEventListener() {}, removeEventListener() {},
      body: { style: {} },
      documentElement: { classList: wrapClassList(new Set()), lang: 'zh-Hant' },
      querySelector: sel => els[sel] || null,
      querySelectorAll: sel => (sel === '.modal.open' ? (shareModalEl.classList.contains('open') ? [shareModalEl] : []) : []),
      getElementById: id => els['#' + id] || null,
      createElement: tag => (tag === 'canvas' ? makeCanvas() : { classList: wrapClassList(new Set()), style: {}, append() {}, addEventListener() {} }),
      hidden: false, title: ''
    };
    const win = { addEventListener() {}, removeEventListener() {}, scrollY: 0, scrollTo() {} };
    const idb = makeFakeIDB();
    const app = loadApp({ globals: { document: doc, window: win, URL: fakeURL, indexedDB: idb.indexedDB, IDBKeyRange: idb.IDBKeyRange } });
    app.run('renderAll = () => {}; globalThis.__toasts = []; toast = (msg, type = "success") => { globalThis.__toasts.push({ msg, type }); };');

    // 1. Math.sqrt scale cap on a tall canvas (1080 × 30000 = 32.4M px, budget 16M px -> scale ≈ 0.7027 -> width ≈ 759, NOT linear 533).
    const canvas = await app.get('paintCanvas')(() => 30000);
    assert.ok(canvas.width >= 750 && canvas.width <= 765, `expected Math.sqrt-scaled width ~759, got ${canvas.width}`);
    assert.ok(canvas.width * canvas.height <= 16_000_000, `canvas pixels ${canvas.width * canvas.height} must stay <= 16M`);

    // 2. toBlob returning null must trigger error toast.
    app.run(`share.kind = 'day'; share.id = '2026-10-01'; renderDayShare = async () => document.createElement('canvas');`);
    await app.get('buildShareImage')();
    const toasts = plain(app.get('globalThis.__toasts'));
    assert.ok(toasts.some(x => x.type === 'error' && x.msg === app.get('t')('shareFailed')), 'toBlob null must show shareFailed error toast');

    // 3. Closing #shareModal revokes share.url ObjectURL.
    app.run(`share.url = 'blob:share-1';`);
    app.get('modal').close();
    assert.deepEqual(revoked, ['blob:share-1']);
    assert.equal(app.get('share').url, null);

    // 4. importList only accepts jpeg/png/webp base64 data URLs.
    await app.get('photos').importList([
      { id: 'ok-jpg', date: '2026-10-01', images: [JPEG] },
      { id: 'ok-png', date: '2026-10-01', images: [PNG] },
      { id: 'ok-webp', date: '2026-10-01', images: [WEBP] },
      { id: 'bad-svg', date: '2026-10-01', images: ['data:image/svg+xml;base64,PHN2Zz48L3N2Zz4='] },
      { id: 'bad-gif', date: '2026-10-01', images: ['data:image/gif;base64,R0lGODlhAQABAAAAACw='] },
      { id: 'bad-nob64', date: '2026-10-01', images: ['data:image/jpeg,notbase64'] }
    ]);
    assert.deepEqual([...idb.records.keys()].sort(), ['ok-jpg', 'ok-png', 'ok-webp']);
  });

  test('photos.decorate applies warm photoCache entries synchronously and fetches cold photos in parallel', async () => {
    const idb = makeFakeIDB();
    const app = loadApp({ globals: { indexedDB: idb.indexedDB, IDBKeyRange: idb.IDBKeyRange } });
    const photos = app.get('photos');
    const photoCache = app.get('photoCache');
    const photoStore = app.get('photoStore');

    // Pre-warm p1 in photoCache; defer p2 and p3 in photoStore.get to verify parallelism.
    photoCache.set('p1', [JPEG]);
    const started = [];
    const resolvers = new Map();
    photoStore.get = id => {
      started.push(id);
      return new Promise(res => { resolvers.set(id, () => res({ id, images: [id === 'p2' ? PNG : WEBP] })); });
    };

    const mkThumb = id => {
      const classes = new Set(['hidden']);
      const img = { src: '' };
      return {
        dataset: { photoThumb: id },
        isConnected: true,
        img,
        classList: { remove: c => classes.delete(c), contains: c => classes.has(c) },
        querySelector: sel => (sel === 'img' ? img : null)
      };
    };
    const t1 = mkThumb('p1'), t2 = mkThumb('p2'), t3 = mkThumb('p3');
    const root = { querySelectorAll: sel => (sel === '[data-photo-thumb]' ? [t1, t2, t3] : []) };

    // Call WITHOUT awaiting first: warm cache entry must apply synchronously, and cold fetches must start concurrently!
    const done = photos.decorate(root);
    assert.equal(t1.img.src, JPEG, 'cached photo must fill img.src synchronously without microtask flicker');
    assert.equal(t1.classList.contains('hidden'), false, 'cached photo thumbnail must unhide synchronously');
    await Promise.resolve();
    assert.deepEqual(started, ['p2', 'p3'], 'cold photos must be fetched in parallel via Promise.all');

    // Resolve p3 before p2 and await completion.
    resolvers.get('p3')();
    resolvers.get('p2')();
    await done;
    assert.equal(t2.img.src, PNG);
    assert.equal(t2.classList.contains('hidden'), false);
    assert.equal(t3.img.src, WEBP);
    assert.equal(t3.classList.contains('hidden'), false);
  });

  test('buildShareImage sets dynamic meaningful alt on #sharePreview and clears it on close', async () => {
    const fakeURL = { createObjectURL: () => 'blob:share-alt', revokeObjectURL() {} };
    const mkCtx = () => ({ scale() {}, fillRect() {}, fillText() {}, beginPath() {}, moveTo() {}, arcTo() {}, closePath() {},
      fill() {}, save() {}, clip() {}, drawImage() {}, restore() {}, measureText: () => ({ width: 10 }) });
    const makeCanvas = () => ({ width: 0, height: 0, getContext: () => mkCtx(), toBlob: cb => cb(new Blob(['ok'], { type: 'image/jpeg' })) });
    const wrapClassList = set => ({
      add: c => set.add(c), remove: c => set.delete(c), contains: c => set.has(c),
      toggle: (c, f) => (f === undefined ? (set.has(c) ? set.delete(c) : set.add(c)) : f ? set.add(c) : set.delete(c))
    });
    const shareModalEl = { id: 'shareModal', classList: wrapClassList(new Set(['open'])), querySelector: () => null };
    const sharePreviewEl = { src: '', alt: '', classList: wrapClassList(new Set(['hidden'])),
      removeAttribute(k) { if (k === 'src') this.src = ''; } };
    const shareBusyEl = { classList: wrapClassList(new Set()) };
    const shareGoalsEl = { checked: true };
    const shareSendEl = { classList: wrapClassList(new Set()), disabled: false };
    const els = { '#shareModal': shareModalEl, '#sharePreview': sharePreviewEl, '#shareBusy': shareBusyEl,
      '#shareGoals': shareGoalsEl, '[data-action="share-send"]': shareSendEl };
    const doc = {
      addEventListener() {}, removeEventListener() {}, body: { style: {} },
      documentElement: { classList: wrapClassList(new Set()), lang: 'zh-Hant' },
      querySelector: sel => els[sel] || null,
      querySelectorAll: sel => (sel === '.modal.open' ? (shareModalEl.classList.contains('open') ? [shareModalEl] : []) : []),
      getElementById: id => els['#' + id] || null,
      createElement: tag => (tag === 'canvas' ? makeCanvas() : { classList: wrapClassList(new Set()), style: {}, append() {}, addEventListener() {} }),
      hidden: false, title: ''
    };
    const app = loadApp({ globals: { document: doc, window: { addEventListener() {}, removeEventListener() {}, scrollY: 0, scrollTo() {} },
      URL: fakeURL, File: class FakeFile { constructor(parts, name, opts) { this.name = name; this.type = opts?.type; } } } });
    const today = app.get('todayStr')();
    app.get('db').saveMeals([{ id: 'm-alt', date: today, time: '12:00', name: '蒜泥白肉便當', cal: 650, p: 35, c: 70, f: 22, items: [] }]);
    app.run(`renderMealShare = async () => document.createElement('canvas'); renderDayShare = async () => document.createElement('canvas');`);

    app.run(`share.kind = 'meal'; share.id = 'm-alt';`);
    await app.get('buildShareImage')();
    assert.ok(sharePreviewEl.alt.includes('蒜泥白肉便當') && sharePreviewEl.alt.includes('650'),
      `meal sharePreview.alt must include meal name and kcal, got: ${sharePreviewEl.alt}`);

    app.run(`share.kind = 'day'; share.id = '2026-10-15';`);
    await app.get('buildShareImage')();
    assert.ok(sharePreviewEl.alt.length > 0 && /10/.test(sharePreviewEl.alt),
      `day sharePreview.alt must describe the day, got: ${sharePreviewEl.alt}`);

    app.get('modal').close();
    assert.equal(sharePreviewEl.alt, '', 'closing shareModal must clear preview alt');
  });

  test('renderMealShare measures item kcal at 700 bold and right-aligns flush with pad + inner', async () => {
    const canvases = [];
    const mkCtx = () => {
      const measures = [];
      const draws = [];
      return {
        font: '',
        fillStyle: '',
        strokeStyle: '',
        lineWidth: 1,
        textAlign: 'left',
        textBaseline: 'alphabetic',
        measures,
        draws,
        scale() {}, fillRect() {}, beginPath() {}, moveTo() {}, arcTo() {}, arc() {}, closePath() {},
        fill() {}, stroke() {}, save() {}, clip() {}, drawImage() {}, restore() {},
        measureText(text) {
          const bold = /\b700\b/.test(this.font);
          const width = String(text).length * (bold ? 16 : 12);
          measures.push({ text, font: this.font, width });
          return { width };
        },
        fillText(text, x, y) {
          draws.push({ text, x, y, font: this.font, textAlign: this.textAlign });
        }
      };
    };
    const makeCanvas = () => {
      const ctx = mkCtx();
      const c = { width: 0, height: 0, ctx, getContext: () => ctx };
      canvases.push(c);
      return c;
    };
    const doc = {
      addEventListener() {}, removeEventListener() {}, body: { style: {} },
      documentElement: { classList: { add() {}, remove() {}, contains: () => false, toggle() {} }, lang: 'zh-Hant' },
      querySelector: () => null, querySelectorAll: () => [], getElementById: () => null,
      createElement: tag => (tag === 'canvas' ? makeCanvas() : { style: {}, append() {}, addEventListener() {} }),
      fonts: { load: async () => [] },
      hidden: false, title: ''
    };
    const app = loadApp({ globals: { document: doc, window: { addEventListener() {}, removeEventListener() {}, scrollY: 0, scrollTo() {} } } });
    const SHARE = app.get('SHARE');
    const rightEdge = SHARE.w - SHARE.pad;

    const meal = {
      id: 'm-align', date: '2026-10-15', time: '08:20', name: '全麥酪梨吐司',
      cal: 280, p: 12, c: 34, f: 10, photoId: '',
      items: [
        { name: '厚切全麥吐司', weight: 65, cal: 166 },
        { name: '無糖鮮奶拿鐵', weight: 240, cal: 114 }
      ]
    };
    await app.get('renderMealShare')(meal);

    // paintCanvas creates [measureCanvas, finalCanvas]; verify final draw pass
    const finalCtx = canvases.at(-1).ctx;
    for (const kcalText of ['166 kcal', '114 kcal']) {
      const mCalls = finalCtx.measures.filter(m => m.text === kcalText);
      assert.ok(mCalls.length > 0, `expected measureText("${kcalText}") to be called`);
      for (const m of mCalls) {
        assert.match(m.font, /\b700\b/, `measureText("${kcalText}") must run with 700 bold font, got "${m.font}"`);
      }
      const dCall = finalCtx.draws.find(d => d.text === kcalText);
      assert.ok(dCall, `expected fillText("${kcalText}") to be called`);
      assert.match(dCall.font, /\b700\b/, `fillText("${kcalText}") must paint with 700 bold font, got "${dCall.font}"`);
      const boldW = kcalText.length * 16;
      const paintedRight = dCall.textAlign === 'right' ? dCall.x : dCall.x + boldW;
      assert.equal(paintedRight, rightEdge, `"${kcalText}" right edge must align flush with pad + inner (${rightEdge})`);
    }
    const labelDraw = finalCtx.draws.find(d => d.text.startsWith('厚切全麥吐司'));
    assert.ok(labelDraw, 'expected left item label to be drawn');
    assert.match(labelDraw.font, /\b400\b/, `item label must paint with 400 regular font, got "${labelDraw.font}"`);
    assert.equal(labelDraw.textAlign, 'left', 'item label must paint with left alignment');
    assert.equal(labelDraw.x, SHARE.pad, 'item label must start at SHARE.pad');
    assert.equal(finalCtx.textAlign, 'left', 'ctx.textAlign must be restored to left after item loop');
  });

  test('renderDayShare(date, true) matches home dashboard remaining-kcal hero and (date, false) keeps total-eaten layout', async () => {
    const canvases = [];
    const mkCtx = () => {
      const draws = [];
      const fills = [];
      let lastRect = null;
      return {
        font: '', fillStyle: '', strokeStyle: '', lineWidth: 1, textAlign: 'left', textBaseline: 'alphabetic',
        draws, fills,
        scale() {}, fillRect() {}, beginPath() { lastRect = []; }, moveTo(x, y) { lastRect?.push([x, y]); },
        arcTo(x1, y1, x2, y2) { lastRect?.push([x1, y1, x2, y2]); }, arc() {}, closePath() {},
        fill() { fills.push({ fillStyle: this.fillStyle, pts: lastRect }); lastRect = null; },
        stroke() {}, save() {}, clip() {}, drawImage() {}, restore() {},
        measureText: text => ({ width: String(text).length * 14 }),
        fillText(text, x, y) {
          draws.push({ text, x, y, font: this.font, fillStyle: this.fillStyle, textAlign: this.textAlign });
        }
      };
    };
    const makeCanvas = () => {
      const ctx = mkCtx();
      const c = { width: 0, height: 0, ctx, getContext: () => ctx };
      canvases.push(c);
      return c;
    };
    const doc = {
      addEventListener() {}, removeEventListener() {}, body: { style: {} },
      documentElement: { classList: { add() {}, remove() {}, contains: () => false, toggle() {} }, lang: 'zh-TW' },
      querySelector: () => null, querySelectorAll: () => [], getElementById: () => null,
      createElement: tag => (tag === 'canvas' ? makeCanvas() : { style: {}, append() {}, addEventListener() {} }),
      fonts: { load: async () => [] }, hidden: false, title: ''
    };
    const app = loadApp({ globals: { document: doc, window: { addEventListener() {}, removeEventListener() {}, scrollY: 0, scrollTo() {} } } });
    const SHARE = app.get('SHARE');
    const date = '2026-12-06';
    app.get('db').saveGoals({ cal: 2089, p: 130, c: 220, f: 65 });
    app.get('db').saveMeals([
      { id: 'm1', date, time: '08:30', name: '無糖豆漿配蛋餅', cal: 421, p: 24, c: 38, f: 18, items: [] },
      { id: 'm2', date, time: '12:15', name: '舒肥雞胸餐盒', cal: 650, p: 45, c: 70, f: 18, items: [] }
    ]);

    // 1. showGoals = true, on-track (remain = 2089 - 1071 = 1018 >= 0)
    await app.get('renderDayShare')(date, true);
    const onTrackCtx = canvases.at(-1).ctx;
    const remainLabel = onTrackCtx.draws.find(d => d.text === '還可以吃');
    assert.ok(remainLabel, 'must draw 還可以吃 label at top left');
    assert.equal(remainLabel.textAlign, 'left');
    const eatenRight = onTrackCtx.draws.find(d => d.text === '已吃 1,071 / 2,089');
    assert.ok(eatenRight, 'must draw right-aligned 已吃 1,071 / 2,089');
    assert.equal(eatenRight.textAlign, 'right');
    assert.equal(eatenRight.x, SHARE.w - SHARE.pad - 16);
    const heroOnTrack = onTrackCtx.draws.find(d => d.text === '1,018');
    assert.ok(heroOnTrack, 'must draw remaining kcal 1,018 as hero number');
    assert.match(heroOnTrack.font, /\b700\s+108px\b/);
    assert.equal(heroOnTrack.fillStyle, SHARE.green);
    assert.ok(onTrackCtx.draws.some(d => d.text === '當日已記錄 2 餐'), 'must draw meal count subtitle');
    assert.ok(onTrackCtx.fills.some(f => f.fillStyle === SHARE.ink), 'on-track progress bar fill must use SHARE.ink');
    assert.equal(onTrackCtx.textAlign, 'left', 'ctx.textAlign must be restored to left');

    // 2. showGoals = true, over target (total = 2300, remain = -211 < 0)
    app.get('db').saveMeals([
      { id: 'm1', date, time: '12:00', name: '大餐', cal: 2300, p: 90, c: 250, f: 95, items: [] }
    ]);
    await app.get('renderDayShare')(date, true);
    const overCtx = canvases.at(-1).ctx;
    assert.ok(overCtx.draws.some(d => d.text === '超過目標'), 'over-target must draw 超過目標 label');
    const heroOver = overCtx.draws.find(d => d.text === '211');
    assert.ok(heroOver, 'over-target must draw abs(remain) 211 as hero number');
    assert.match(heroOver.font, /\b700\s+108px\b/);
    assert.equal(heroOver.fillStyle, SHARE.amber);
    assert.ok(overCtx.fills.some(f => f.fillStyle === SHARE.amber), 'over-target progress bar fill must use SHARE.amber');

    // 3. showGoals = false -> keeps total-eaten hero layout (104px SHARE.ink)
    await app.get('renderDayShare')(date, false);
    const hiddenCtx = canvases.at(-1).ctx;
    assert.ok(hiddenCtx.draws.some(d => d.text === '已記錄 1 餐，共攝取'));
    const totalHero = hiddenCtx.draws.find(d => d.text === '2,300');
    assert.ok(totalHero, 'showGoals=false must draw total eaten 2,300');
    assert.match(totalHero.font, /\b700\s+104px\b/);
    assert.equal(totalHero.fillStyle, SHARE.ink);
    assert.equal(hiddenCtx.draws.some(d => d.text === '超過目標' || d.text === '還可以吃'), false);
  });
});

describe('v17 Unit 1: storage, iOS resilience, draft photo hooks & 12-photo limits', () => {
  test('photoStore.run automatically reopens and retries once on silent iOS stale IDB handle', async () => {
    const idb = makeFakeIDB([{ id: 'p1', date: '2026-12-16', images: [JPEG] }]);
    const app = loadApp({ globals: { indexedDB: idb.indexedDB, IDBKeyRange: idb.IDBKeyRange } });
    const store = app.get('photoStore');

    const db1 = await store.open();
    assert.equal(idb.openCount, 1);
    // Simulate iOS Safari terminating handle WITHOUT firing onclose
    db1.closed = true;
    const rec = await store.get('p1');
    assert.equal(rec.id, 'p1', 'stale handle must auto-reopen and succeed on 1x retry');
    assert.equal(idb.openCount, 2);
  });

  test('draft photo hooks persist per-photo records, prune() protects active drafts and cleans orphan draft-* keys', async () => {
    const idb = makeFakeIDB([
      { id: 'draft-orphan', date: '2025-01-01', data: JPEG, thumb: JPEG },
      { id: 'draft-active1', date: '2025-01-01', data: JPEG, thumb: JPEG }
    ]);
    const app = loadApp({ globals: { indexedDB: idb.indexedDB, IDBKeyRange: idb.IDBKeyRange } });
    const hooks = app.get('photoHooks');
    const STORAGE_KEYS = app.get('STORAGE_KEYS');
    const store = app.get('store');

    assert.equal(await hooks.putDraftPhoto('active2', { date: '2025-01-01', data: PNG, thumb: PNG }), true);
    store.set(STORAGE_KEYS.draft, {
      v: 2, pool: [{ pid: 'active1' }],
      groups: [{ id: 'g1', photos: [{ pid: 'active2' }] }]
    });

    await hooks.prune();
    assert.equal(idb.records.has('draft-orphan'), false, 'unreferenced draft-* orphan must be pruned');
    assert.equal(idb.records.has('draft-active1'), true, 'active pool draft photo must survive prune even if old date');
    assert.equal(idb.records.has('draft-active2'), true, 'active group draft photo must survive prune');
    assert.deepEqual(plain(await hooks.listDraftPhotoIds()).sort(), ['active1', 'active2']);

    const loaded = await hooks.getDraftPhotos(['active1', 'active2']);
    assert.equal(loaded.size, 2);
    assert.equal(loaded.get('active2').data, PNG);

    await hooks.deleteDraftPhotos(['active1']);
    assert.equal(idb.records.has('draft-active1'), false);
  });

  test('importList, sanitizeMeal, photoCache image cap, encodeImage cleanup, empty-MIME accept & cloud.skip(draft)', async () => {
    const idb = makeFakeIDB();
    let lastCanvas = null;
    const app = loadApp({ globals: { indexedDB: idb.indexedDB, IDBKeyRange: idb.IDBKeyRange } });
    app.run('renderAll = () => {}');
    const doc = app.get('document');
    const origCreate = doc.createElement.bind(doc);
    doc.createElement = tag => {
      if (tag === 'canvas') {
        lastCanvas = { width: 0, height: 0, getContext: () => ({ drawImage() {} }), toDataURL: () => JPEG };
        return lastCanvas;
      }
      return origCreate(tag);
    };

    // 1. 12-photo ceiling in importList and sanitizeMeal
    const twelve = Array.from({ length: 14 }, () => JPEG);
    await app.get('photoHooks').importList([{ id: 'meal12', date: '2026-12-16', images: twelve }]);
    assert.equal(idb.records.get('meal12').images.length, 12, 'importList must cap at CONFIG.photos.maxPerMeal (12)');
    const sm = plain(app.get('sanitizeMeal')({ name: '大餐', angleCount: 14, items: [{ name: '牛排', groupIdx: 1, groupLabel: '第 2 道', sharePct: 50 }] }));
    assert.equal(sm.angleCount, 12);
    assert.equal(sm.items[0].groupIdx, 1);
    assert.equal(sm.items[0].groupLabel, '第 2 道');
    assert.equal(sm.items[0].sharePct, 50);

    // 2. photoCache image-count cap (<= 45 total images)
    const cachePhoto = app.get('cachePhoto');
    const photoCache = app.get('photoCache');
    photoCache.clear();
    for (let i = 0; i < 6; i++) cachePhoto(`m${i}`, Array.from({ length: 10 }, () => JPEG));
    let totalImgs = 0;
    for (const arr of photoCache.values()) totalImgs += arr.length;
    assert.ok(totalImgs <= 45, `photoCache must bound total cached images <= 45, got ${totalImgs}`);

    // 3. encodeImage releases canvas backing store
    const out = app.get('encodeImage')({ naturalWidth: 2000, naturalHeight: 1500 }, 1024, 0.85);
    assert.equal(out.w, 1024);
    assert.equal(lastCanvas.width, 0, 'encodeImage must zero canvas.width in finally');
    assert.equal(lastCanvas.height, 0, 'encodeImage must zero canvas.height in finally');

    // 4. Empty-MIME mobile image acceptance + SVG rejection
    const isAccepted = app.get('isAcceptedImageFile');
    assert.equal(isAccepted({ type: '', name: 'IMG_001.HEIC' }), true);
    assert.equal(isAccepted({ type: '', name: 'photo.jpg' }), true);
    assert.equal(isAccepted({ type: '', name: 'evil.svg' }), false);
    assert.equal(isAccepted({ type: 'image/svg+xml', name: 'a.jpg' }), false);

    // 5. cloud.skip excludes STORAGE_KEYS.draft
    assert.equal(app.get('cloud').syncs(app.get('STORAGE_KEYS').draft), false);
  });

  test('v17 Unit 4: photo viewer filmstrip + 4+ caption fix & share card collage + top-6 kcal sort', async () => {
    const idb = makeFakeIDB();
    const canvases = [];
    const mkCtx = () => {
      const draws = [], images = [];
      return {
        font: '', fillStyle: '', strokeStyle: '', lineWidth: 1, textAlign: 'left', textBaseline: 'alphabetic',
        draws, images,
        scale() {}, fillRect() {}, beginPath() {}, moveTo() {}, arcTo() {}, arc() {}, closePath() {},
        fill() {}, stroke() {}, save() {}, clip() {}, restore() {},
        drawImage(img, ...rest) { images.push({ img, rest }); },
        measureText: text => ({ width: String(text).length * 14 }),
        fillText(text, x, y) { draws.push({ text, x, y, font: this.font }); }
      };
    };
    const mkEl = (id = '') => {
      const cls = new Set();
      return {
        id, src: '', alt: '', textContent: '', innerHTML: '', dataset: {},
        classList: {
          add: (...c) => c.forEach(x => cls.add(x)),
          remove: (...c) => c.forEach(x => cls.delete(x)),
          toggle: (c, f) => (f === undefined ? (cls.has(c) ? cls.delete(c) : cls.add(c)) : (f ? cls.add(c) : cls.delete(c))),
          contains: c => cls.has(c)
        },
        scrollTo() {}, setAttribute() {}, removeAttribute() {}, querySelector: () => null, querySelectorAll: () => []
      };
    };
    const els = {
      '#photoTitle': mkEl('photoTitle'), '#photoImg': mkEl('photoImg'), '#photoScroller': mkEl('photoScroller'),
      '#photoCounter': mkEl('photoCounter'), '#photoFilmstrip': mkEl('photoFilmstrip'), '#photoZoomBtn': mkEl('photoZoomBtn')
    };
    const doc = {
      addEventListener() {}, removeEventListener() {}, body: { style: {} }, hidden: false, title: '',
      documentElement: { classList: mkEl().classList, lang: 'zh-Hant' },
      querySelector: sel => els[sel] || null, querySelectorAll: () => [], getElementById: id => els['#' + id] || null,
      createElement: tag => {
        if (tag === 'canvas') { const ctx = mkCtx(); const c = { width: 0, height: 0, ctx, getContext: () => ctx }; canvases.push(c); return c; }
        return mkEl();
      },
      fonts: { load: async () => [] }
    };
    class FakeImage {
      constructor() { this.width = 800; this.height = 600; }
      set src(v) { this._src = v; queueMicrotask(() => this.onload?.()); }
      get src() { return this._src; }
    }
    const app = loadApp({ globals: { document: doc, Image: FakeImage, indexedDB: idb.indexedDB, IDBKeyRange: idb.IDBKeyRange } });
    app.run('modal.close = () => {}; modal.open = () => {};');

    // Store 6 photos with custom captions on 2 of them
    const sixImgs = Array.from({ length: 6 }, (_, i) => `data:image/jpeg;base64,IMG${i + 1}`);
    const caps = ['第 1 道・前菜', '第 1 道・特寫', '', '', '第 3 道・甜點', ''];
    idb.records.set('p-banquet', { id: 'p-banquet', date: '2026-12-16', images: sixImgs, captions: caps });
    app.get('db').saveMeals([{
      id: 'm-banquet', date: '2026-12-16', time: '19:00', name: '慶功宴', angleCount: 6, photoId: 'p-banquet',
      cal: 1800, p: 110, c: 180, f: 65,
      items: [
        { name: '毛豆', weight: 50, cal: 60 },
        { name: '牛排', weight: 280, cal: 680 },
        { name: '小菜', weight: 40, cal: 40 },
        { name: '炒飯', weight: 260, cal: 460 },
        { name: '烤雞腿', weight: 180, cal: 310 },
        { name: '濃湯', weight: 200, cal: 190 },
        { name: '沙拉', weight: 100, cal: 120 },
        { name: '提拉米蘇', weight: 120, cal: 340 }
      ]
    }]);

    // 1. Photo viewer: filmstrip renders 6 jump buttons; photo #4 (index 3) shows "第 4 張" (never "正上方")
    await app.get('openPhotoViewer')('m-banquet');
    assert.equal(els['#photoFilmstrip'].classList.contains('hidden'), false);
    assert.equal((els['#photoFilmstrip'].innerHTML.match(/data-action="photo-jump"/g) || []).length, 6);
    assert.match(els['#photoCounter'].textContent, /1\/6 第 1 道・前菜/);
    app.get('jumpPhoto')(3);
    assert.match(els['#photoCounter'].textContent, /4\/6 第 4 張/, '4th photo without caption must show 第 4 張, never 正上方');
    assert.doesNotMatch(els['#photoCounter'].textContent, /正上方/);
    app.get('jumpPhoto')(4);
    assert.match(els['#photoCounter'].textContent, /5\/6 第 3 道・甜點/);

    // 2. Share card: 2x2 collage (4 drawImage calls) + "+2" badge + top-6 kcal sort + remaining summary (100 kcal)
    await app.get('renderMealShare')(app.get('db').meals()[0]);
    const finalCtx = canvases.at(-1).ctx;
    assert.equal(finalCtx.images.length, 4, '6-photo meal share card must draw 2x2 collage of 4 images');
    assert.ok(finalCtx.draws.some(d => d.text === '+2'), '6-photo collage must draw +2 badge on 4th tile');
    assert.ok(finalCtx.draws.some(d => d.text.includes('牛排')), 'top-calorie item 牛排 must appear');
    assert.ok(finalCtx.draws.some(d => d.text.includes('提拉米蘇')), 'top-6 calorie item 提拉米蘇 must appear');
    assert.equal(finalCtx.draws.some(d => d.text.includes('毛豆')), false, 'low-cal 7th item 毛豆 must be rolled into summary');
    assert.equal(finalCtx.draws.some(d => d.text.includes('小菜')), false, 'low-cal 8th item 小菜 must be rolled into summary');
    assert.ok(finalCtx.draws.some(d => d.text.includes('還有 2 項（共 100 kcal）')), 'remaining summary must show count + kcal sum');
  });

  test('Golden-5 regressions: copy-on-write appendToMeal + removeById, strict data URL validation, filmstrip escaping, and prune pendingWrites guard', async () => {
    const idb = makeFakeIDB([
      { id: 'p-orig', date: '2026-12-16', images: [JPEG, PNG], captions: ['主菜', '配菜'] }
    ]);
    const mkEl = (id = '') => {
      const cls = new Set();
      return {
        id, src: '', alt: '', textContent: '', innerHTML: '', dataset: {},
        classList: {
          add: (...c) => c.forEach(x => cls.add(x)),
          remove: (...c) => c.forEach(x => cls.delete(x)),
          toggle: (c, f) => (f === undefined ? (cls.has(c) ? cls.delete(c) : cls.add(c)) : (f ? cls.add(c) : cls.delete(c))),
          contains: c => cls.has(c)
        },
        scrollTo() {}, setAttribute() {}, removeAttribute() {}, querySelector: () => null, querySelectorAll: () => []
      };
    };
    const els = {
      '#photoTitle': mkEl('photoTitle'), '#photoImg': mkEl('photoImg'), '#photoScroller': mkEl('photoScroller'),
      '#photoCounter': mkEl('photoCounter'), '#photoFilmstrip': mkEl('photoFilmstrip'), '#photoZoomBtn': mkEl('photoZoomBtn')
    };
    const doc = {
      addEventListener() {}, removeEventListener() {}, body: { style: {} }, hidden: false, title: '',
      documentElement: { classList: mkEl().classList, lang: 'zh-Hant' },
      querySelector: sel => els[sel] || null, querySelectorAll: () => [], getElementById: id => els['#' + id] || null,
      createElement: () => mkEl()
    };
    const app = loadApp({ globals: { document: doc, indexedDB: idb.indexedDB, IDBKeyRange: idb.IDBKeyRange } });
    app.run('renderAll = () => {};');
    const hooks = app.get('photoHooks');

    // 1. Copy-on-write appendToMeal allocates a fresh photoId and leaves p-orig untouched
    const mergedRes = plain(await hooks.appendToMeal('p-orig', [WEBP], { date: '2026-12-16', captions: ['甜點'] }));
    assert.ok(mergedRes?.photoId && mergedRes.photoId !== 'p-orig', 'appendToMeal must allocate a fresh copy-on-write photoId');
    assert.equal(mergedRes.count, 3);
    assert.equal(idb.records.get('p-orig').images.length, 2, 'original p-orig IDB record must remain immutable');
    assert.equal(idb.records.get(mergedRes.photoId).images.length, 3);
    assert.deepEqual(plain(idb.records.get(mergedRes.photoId).captions), ['主菜', '配菜', '甜點']);

    // 2. removeById deletes only the new copy-on-write record and keeps p-orig intact
    await hooks.removeById(mergedRes.photoId);
    assert.equal(idb.records.has(mergedRes.photoId), false, 'removeById must remove the newly allocated record');
    assert.equal(idb.records.has('p-orig'), true, 'removeById must never disturb original shared photo record');

    // 3. Strict PHOTO_DATA_URL_RE rejects attribute-breakout payload; filmstrip escapes src and includes caption in aria-label
    await hooks.importList([
      { id: 'bad-xss', date: '2026-12-16', images: ['data:image/jpeg;base64,AAAA" onerror="alert(1)'] },
      { id: 'bad-ws', date: '2026-12-16', images: ['data:image/jpeg;base64,AAAA BBBB'] },
      { id: 'good-b64', date: '2026-12-16', images: [JPEG] }
    ]);
    assert.equal(idb.records.has('bad-xss'), false, 'HTML quote injection in data URL must be rejected');
    assert.equal(idb.records.has('bad-ws'), false, 'whitespace in base64 payload must be rejected');
    assert.equal(idb.records.has('good-b64'), true);

    app.run(`viewer.mealId = 'm-xss'; viewer.images = ['data:image/jpeg;base64,AA" onclick="x', ${JSON.stringify(PNG)}]; viewer.captions = ['第 1 道', '']; viewer.idx = 0;`);
    app.get('renderPhotoViewer')();
    assert.doesNotMatch(els['#photoFilmstrip'].innerHTML, /" onclick="/, 'filmstrip src must be HTML-escaped');
    assert.match(els['#photoFilmstrip'].innerHTML, /width="44" height="44"/);
    assert.match(els['#photoFilmstrip'].innerHTML, /第 1 道/);

    // 4. photos.prune() awaits IDB keys first and protects in-flight pendingWrites
    const photoStore = app.get('photoStore');
    const origPut = photoStore.put.bind(photoStore);
    let releasePut;
    photoStore.put = rec => new Promise(res => {
      idb.records.set(rec.id, rec);
      releasePut = () => res(origPut(rec));
    });
    const inFlight = hooks.putDraftPhoto('inflight1', { date: '2025-01-01', data: JPEG, thumb: JPEG });
    await Promise.resolve();
    await hooks.prune();
    assert.equal(idb.records.has('draft-inflight1'), true, 'prune() must protect IDs in pendingWrites');
    releasePut();
    await inFlight;
  });
});

