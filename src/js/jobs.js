'use strict';
/* =====================================================================
 * NutriLens AI — image capture slots, analysis job queue, Wake Lock,
 *                offline queue & bounded auto-resume
 * ===================================================================== */

/* 10.2 Photos: downscale and re-encode on the device to keep requests small */
async function handleImage(file, idx, inputEl = null) {
  if (!file) return;
  const forceLabelRes = Boolean($('#hasNutritionLabel')?.checked);
  const out = await downscaleImage(file, idx, { forceLabelRes });
  if (!out) {
    const input = inputEl || $(`[data-upload="${idx}"]`); if (input) input.value = '';
    toast(t('photoInvalid'), 'error');
    return;
  }
  state.images[idx] = out.data;
  state.keptImages[idx] = out.kept;
  state.imageFiles[idx] = file;
  state.thumbs[idx] = out.thumb || null;
  state.imageInfo[idx] = out.info;
  const preview = $('#preview' + idx);
  preview.src = out.data; preview.alt = t(UPLOAD_SLOTS[idx].title);
  preview.classList.remove('hidden'); $('#placeholder' + idx).classList.add('hidden');
  $('#clearBtn' + idx).classList.replace('hidden', 'flex');
  renderUploadSlots();
}
function clearImage(idx) {
  state.images[idx] = null; state.keptImages[idx] = null; state.imageFiles[idx] = null;
  state.thumbs[idx] = null; state.imageInfo[idx] = null;
  const preview = $('#preview' + idx);
  preview.removeAttribute('src'); preview.classList.add('hidden');
  $('#placeholder' + idx).classList.remove('hidden');
  $('#clearBtn' + idx).classList.replace('flex', 'hidden');
  const input = $(`[data-upload="${idx}"]`); if (input) input.value = '';
  renderUploadSlots();
}
const clearAllImages = () => UPLOAD_SLOTS.forEach((_, i) => clearImage(i));

/* 10.3 Analysis jobs
 * Submitting captures the inputs into a job and clears the form at once, so the
 * user can keep logging while the request runs. Jobs are persisted; a reload
 * cannot resume a request, so running jobs come back as "interrupted". */
const findJob = id => state.jobs.find(j => j.id === id);

function resetCaptureForm() {
  $('#mealNoteInput').value = '';
  const labelCb = $('#hasNutritionLabel');
  if (labelCb) labelCb.checked = false;
  clearAllImages();
  mealTime.reset();
}

async function upgradeLabelPhotos(activeSlots, images, imageInfo, snapFiles) {
  const { labelMaxDim } = CONFIG.image;
  await Promise.all(activeSlots.map(async (slot, k) => {
    const info = imageInfo[k], file = snapFiles[k];
    const curMax = Math.max(info?.w || 0, info?.h || 0), origMax = Math.max(info?.origW || 0, info?.origH || 0);
    if (!file || curMax >= labelMaxDim || (origMax && origMax <= curMax)) return;
    const upgraded = await downscaleImage(file, slot, { forceLabelRes: true });
    if (upgraded) { images[k] = upgraded.data; imageInfo[k] = { ...upgraded.info, slot }; }
  }));
}

async function submitAnalysis() {
  if (submitAnalysis.busy) return;
  const activeSlots = state.images.map((img, i) => (img ? i : -1)).filter(i => i >= 0);
  const note = $('#mealNoteInput').value.trim();
  const apiKey = db.apiKey();
  if (apiKey && activeSlots.length === 0 && !note) return toast(t('needPhoto'), 'error');   // a description alone is enough
  const hasNutritionLabel = Boolean(activeSlots.length && $('#hasNutritionLabel')?.checked);
  const snapImages = activeSlots.map(i => state.images[i]);
  const snapKept = activeSlots.map(i => state.keptImages[i]);
  const snapInfo = activeSlots.map(i => state.imageInfo[i]);
  const snapFiles = activeSlots.map(i => state.imageFiles[i]);
  const snapThumb = state.thumbs.find(Boolean) || '';
  const date = selectedDate(), time = mealTime.current();
  const refs = activeSlots.length ? refTexts(db.scaleRefs(), db.scaleRefsOn()) : [];
  const queueOffline = !IS_CLAUDE && isOffline() && Boolean(apiKey);

  // If online, clear the form at once so the user can keep logging; if offline, wait until IDB photo save completes.
  if (!queueOffline) resetCaptureForm();
  const images = [...snapImages];
  const imageInfo = activeSlots.map((slot, k) => (snapInfo[k] ? { ...snapInfo[k], slot } : null));
  submitAnalysis.busy = queueOffline;
  try {
    if (hasNutritionLabel) await upgradeLabelPhotos(activeSlots, images, imageInfo, snapFiles);
    /** @type {AnalysisJob} */
    const job = {
      id: uid().slice(0, 8), at: Date.now(), date, time, mealType: slotOf(time),
      note, images, slots: activeSlots, thumb: snapThumb,
      imageInfo: imageInfo.filter(Boolean), angleCount: images.length,
      lang, mode: db.analysisMode(), status: queueOffline ? 'queued' : 'running',
      startedAt: Date.now(), refs, hasNutritionLabel
    };
    const persistedImages = activeSlots
      .map((slot, k) => ((hasNutritionLabel || slot === CONFIG.image.labelSlot) ? images[k] : (snapKept[k] || images[k])))
      .filter(Boolean);
    if (queueOffline) {
      if (persistedImages.length && (await photoHooks.saveForJob(job, persistedImages)) === false) {
        toast(t('storageFail'), 'error');
        return;
      }
      state.jobs.push(job);
      if (!persistJobs()) {
        state.jobs.pop();
        renderJobs();
        return;
      }
      resetCaptureForm();
      renderJobs(); toast(t('offlineQueued'));
      if (!isOffline()) { flushOfflineQueue(); return; }
      return;
    }
    state.jobs.push(job);
    photoHooks.saveForJob(job, persistedImages);
    persistJobs(); renderJobs(); if (!IS_CLAUDE) toast(t('jobQueued'));   // the Claude build's card says it already
    runJob(job);
  } finally {
    submitAnalysis.busy = false;
  }
}

/** Keeps the mobile screen awake while any Gemini analysis job is running; released as soon as the queue empties. */
const screenWakeLock = {
  sentinel: null,
  pending: false,
  async sync() {
    if (IS_CLAUDE || typeof navigator === 'undefined' || !navigator.wakeLock?.request) return;
    const need = liveJobs.size > 0 && typeof document !== 'undefined' && document.visibilityState === 'visible';
    if (need) {
      if (this.sentinel || this.pending) return;
      this.pending = true;
      try {
        const s = await navigator.wakeLock.request('screen');
        if (liveJobs.size === 0 || document.visibilityState !== 'visible') { s.release?.().catch(() => {}); return; }
        this.sentinel = s;
        s.addEventListener?.('release', () => { if (this.sentinel === s) this.sentinel = null; }, { once: true });
      } catch { /* unsupported, low-power mode, or hidden tab */ }
      finally { this.pending = false; }
    } else if (this.sentinel) {
      const s = this.sentinel;
      this.sentinel = null;
      s.release?.().catch(() => {});
    }
  }
};

function handleRunJobError(job, rec, err, { ctrl, wasQueued, totalTimeoutMs }) {
  const aborted = err.name === 'AbortError' || ctrl.signal.aborted;
  const timedOut = aborted && ctrl.signal.reason === 'TIMEOUT';
  if (wasQueued && !aborted && !err.status && isOffline()) {
    job.status = 'queued';
    job.error = null;
    rec.outcome = 'offline';
    rec.error = String(err.message || err).slice(0, 300);
    return;
  }
  const canBgResume = !IS_CLAUDE && !aborted && Boolean(err?.bgInterrupted)
    && (job.autoResumeCount || 0) < CONFIG.jobs.maxAutoResumes;
  if (canBgResume) {
    job.status = 'interrupted';
    job.error = t('jobBgPaused');
    job.autoResumePending = true;
    rec.outcome = 'interrupted';
    rec.error = String(err.message || err).slice(0, 300);
    return;
  }
  job.autoResumePending = false;
  job.status = aborted && !timedOut ? 'cancelled' : 'error';
  job.error = timedOut ? t('analysisTimeout', { n: totalTimeoutMs / 1000 })
    : aborted ? t('analysisCancelled') : friendlyError(err);
  rec.outcome = timedOut ? 'timeout' : aborted ? 'cancelled' : 'error';
  rec.error = String(err.message || err).slice(0, 300);
  if (job.status === 'error') toast(job.error, 'error');
}

async function runJob(job) {
  const apiKey = db.apiKey(), mode = db.analysisMode();
  const wasQueued = job.status === 'queued';
  let model = db.model(), totalTimeoutMs = jobTimeoutMs(mode, null, IS_CLAUDE ? 0 : modelTimeoutFor(model)), timeout = null;
  Object.assign(job, { status: 'running', startedAt: Date.now(), error: null, model, mode, autoResumePending: false, liveStatus: null });
  persistJobs(); renderJobs();

  const startedAt = Date.now();
  const rec = createDiagnosticRecord(job, model, apiKey ? 'api' : 'demo', mode);
  const onVisibility = () => rec.visibility.push({ atMs: Date.now() - startedAt, state: document.visibilityState });
  document.addEventListener('visibilitychange', onVisibility);
  const ctrl = new AbortController(); liveJobs.set(job.id, ctrl);
  screenWakeLock.sync();

  try {
    const route = apiKey ? await resolveJobRoute(apiKey, job, { signal: ctrl.signal }) : null;
    if (route) {
      model = route.model;
      job.model = model;
      rec.model = model;
      rec.route = route.routeKind;
      totalTimeoutMs = jobTimeoutMs(mode, route.thinkingLevel, route.timeoutMs || 0);
    }
    timeout = armTimeout(() => ctrl.abort('TIMEOUT'), totalTimeoutMs);
    const result = await analyzeJob(job, {
      apiKey, model, signal: ctrl.signal, rec, mode,
      backups: route?.backups, thinkingLevel: route?.thinkingLevel ?? null, timeoutMs: route?.timeoutMs ?? null,
      autoMode: !!route?.auto, freeModel: route?.freeModel ?? null, routeKind: route?.routeKind ?? null,
      onStage: n => { job.stage = n; renderJobs(); },
      onStatus: info => { job.liveStatus = info; if (typeof updateJobStatusEl === 'function') updateJobStatusEl(job.id, job); }
    });
    job.result = {
      name: String(result.name || '').slice(0, 120), reasoning: String(result.reasoning || ''), angleCount: job.images.length,
      refCount: job.refs?.length || 0,
      modelUsed: result.modelUsed, meta: result.meta, isDemo: !!result.isDemo, precise: !!result.precise, totalMs: Date.now() - startedAt,
      items: result.items.map(({ name, weight, cal, p, c, f, src, range }) => ({ name, weight, cal, p, c, f, ...(src ? { src, range } : {}) }))
    };
    Object.assign(job, { status: 'done', finishedAt: Date.now() });
    rec.outcome = 'ok';
    const autoOpened = !state.analysis && findJob(job.id) === job;
    if (autoOpened) openJobResult(job.id, null, { scroll: !document.hidden && !$$('.modal.open').length });
    toast(t(autoOpened ? 'analysisDoneAuto' : 'analysisDone', { s: ((Date.now() - startedAt) / 1000).toFixed(1) }));
    tabTitle.notify(t('titleDone'));
  } catch (err) {
    handleRunJobError(job, rec, err, { ctrl, wasQueued, totalTimeoutMs });
  } finally {
    job.liveStatus = null;
    clearTimeout(timeout); liveJobs.delete(job.id);
    screenWakeLock.sync();
    document.removeEventListener('visibilitychange', onVisibility);
    rec.totalMs = Date.now() - startedAt;
    if (rec.mode === 'api') { perfLog.push(rec); console.info('[NutriLens][perf]', rec); }
    persistJobs(); renderJobs();
    if (job.status === 'interrupted' && job.autoResumePending && !document.hidden && !isOffline()) {
      resumeInterruptedJobs();
    }
  }
}
const cancelJob = id => liveJobs.get(id)?.abort('USER');
const retryingJobs = new Set();
async function retryJob(id) {
  const job = findJob(id); if (!job || job.status === 'running' || retryingJobs.has(id)) return;
  if (!IS_CLAUDE && isOffline() && job.status === 'queued') {
    toast(t('stillOffline'), 'error');
    return;
  }
  job.autoResumePending = false;
  retryingJobs.add(id);
  try {
    const expectsPhotos = (job.angleCount || 0) > 0 || (job.imageInfo?.length || 0) > 0;
    if (!job.images?.length && expectsPhotos) {
      const storedImages = await photoHooks.getForJob(job.id);
      if (Array.isArray(storedImages) && storedImages.length) job.images = [...storedImages];
    }
    if (findJob(id) !== job || job.status === 'running') return;
    if (expectsPhotos && !job.images?.length) {
      if (job.status === 'queued') {
        job.status = 'error'; job.error = t('photoGone');
        persistJobs(); renderJobs();
      }
      return toast(t('photoGone'), 'error');
    }
    return runJob(job);
  } finally {
    retryingJobs.delete(id);
  }
}
function dismissJob(id) { state.jobs = state.jobs.filter(j => j.id !== id); persistJobs(); renderJobs(); }

/** Flushes queued offline jobs one at a time when back online (guarded against re-entrancy and Claude build). */
async function flushOfflineQueue() {
  if (IS_CLAUDE || isOffline() || state.flushingQueue || !db.apiKey()) return;
  if (!state.jobs.some(j => j.status === 'queued')) return;
  state.flushingQueue = true;
  const attempted = new Set();
  try {
    while (!isOffline()) {
      const next = state.jobs.find(j => j.status === 'queued' && !attempted.has(j.id));
      if (!next) break;
      attempted.add(next.id);
      await retryJob(next.id);
    }
  } finally {
    state.flushingQueue = false;
  }
}

/** Auto-resumes fresh interrupted jobs at most once when online & visible (both free and paid keys; never on Claude). */
async function resumeInterruptedJobs() {
  if (IS_CLAUDE || isOffline() || state.resumingInterrupted || !db.apiKey()) return;
  if (typeof document !== 'undefined' && document.hidden) return;
  const now = Date.now(), maxAge = CONFIG.jobs.autoResumeMaxAgeMs, maxTries = CONFIG.jobs.maxAutoResumes;
  const eligible = state.jobs.filter(j =>
    j.status === 'interrupted' && j.autoResumePending === true
    && (j.autoResumeCount || 0) < maxTries
    && (now - (j.startedAt || j.at || 0)) <= maxAge);
  if (!eligible.length) return;
  state.resumingInterrupted = true;
  try {
    for (const job of eligible) {
      if (isOffline() || (typeof document !== 'undefined' && document.hidden)) break;
      if (findJob(job.id) !== job || job.status !== 'interrupted' || !job.autoResumePending) continue;
      job.autoResumeCount = (job.autoResumeCount || 0) + 1;
      job.autoResumePending = false;
      persistJobs();
      toast(t('jobAutoResuming'));
      await retryJob(job.id);
    }
  } finally {
    state.resumingInterrupted = false;
  }
}

/** Registers the minimal offline shell Service Worker on HTTPS / localhost for the standard build only. */
function registerServiceWorker() {
  if (IS_CLAUDE || typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
  if (typeof location === 'undefined') return;
  const okOrigin = location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1';
  if (!okOrigin) return;
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}
