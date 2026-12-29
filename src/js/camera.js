'use strict';
/* =====================================================================
 * NutriLens AI — in-app WebRTC burst camera & spirit-level crosshair
 * =====================================================================
 * Loaded after js/capture.js. Owns #cameraModal hardware lifecycle,
 * per-session shot isolation, 60fps dirty-checked level UI, and actions.
 */

/* ── Burst Camera Spirit-Level Crosshair (default ON; iOS + Android) ── */
const cameraLevel = {
  enabled: true,
  perm: 'unknown',
  active: false,
  listening: false,
  rafId: 0,
  lastMotionAt: 0,
  tx: 0,
  ty: 0,
  cx: 0,
  cy: 0,
  tiltDeg: 0,
  state: 'idle',
  _motionFn: null,
  _orientFn: null,
  _lastBtnKey: '',
  _lastOvKey: '',
  _lastBadgeKey: '',
  requestPermissionSync() {
    if (typeof window === 'undefined') { this.perm = 'unsupported'; return; }
    const DM = window.DeviceMotionEvent, DO = window.DeviceOrientationEvent;
    const req = DM && typeof DM.requestPermission === 'function' ? () => DM.requestPermission()
      : (DO && typeof DO.requestPermission === 'function' ? () => DO.requestPermission() : null);
    if (req) {
      if (this.perm === 'granted') return;
      try {
        Promise.resolve(req()).then(res => {
          this.perm = res === 'granted' ? 'granted' : 'denied';
          if (this.active && this.enabled && this.perm === 'granted') this.bindListeners();
          this.syncUi(true);
        }).catch(() => { this.perm = 'denied'; this.syncUi(true); });
      } catch {
        this.perm = 'denied';
      }
      return;
    }
    this.perm = ('DeviceMotionEvent' in window || 'DeviceOrientationEvent' in window) ? 'granted' : 'unsupported';
  },
  bindListeners() {
    if (this.listening || typeof window === 'undefined' || !window.addEventListener) return;
    this._motionFn = e => this.onMotion(e);
    this._orientFn = e => this.onOrient(e);
    window.addEventListener('devicemotion', this._motionFn);
    window.addEventListener('deviceorientation', this._orientFn);
    this.listening = true;
  },
  unbindListeners() {
    if (this.rafId && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(this.rafId);
    this.rafId = 0;
    if (!this.listening || typeof window === 'undefined') return;
    if (this._motionFn) window.removeEventListener?.('devicemotion', this._motionFn);
    if (this._orientFn) window.removeEventListener?.('deviceorientation', this._orientFn);
    this._motionFn = this._orientFn = null;
    this.listening = false;
  },
  updateSample(gx, gy, tiltDeg) {
    this.tiltDeg = clamp(tiltDeg, 0, 90);
    const flat = this.tiltDeg <= 6;
    const side = this.tiltDeg >= 38 && this.tiltDeg <= 52 && Math.abs(gx) <= 0.14;
    this.state = flat ? 'flat' : side ? 'side' : 'tilted';
    this.tx = clamp(gx * 48, -28, 28);
    this.ty = this.tiltDeg < 30 ? clamp(-gy * 48, -28, 28) : clamp((this.tiltDeg - 45) * 0.9, -28, 28);
    if (flat || side) { this.tx *= 0.25; this.ty *= 0.25; }
    this.schedulePaint();
  },
  onMotion(e) {
    const ag = e?.accelerationIncludingGravity;
    if (!ag) return;
    const ax = Number(ag.x), ay = Number(ag.y), az = Number(ag.z);
    if (!Number.isFinite(ax) || !Number.isFinite(ay) || !Number.isFinite(az)) return;
    const g = Math.hypot(ax, ay, az);
    if (g < 2) return;
    this.lastMotionAt = Date.now();
    const ang = Number(typeof screen !== 'undefined' ? screen.orientation?.angle : 0) || Number(window.orientation) || 0;
    let gx = ax / g, gy = ay / g;
    if (ang === 90) { gx = -ay / g; gy = ax / g; }
    else if (ang === -90 || ang === 270) { gx = ay / g; gy = -ax / g; }
    else if (ang === 180) { gx = -ax / g; gy = -ay / g; }
    const tiltDeg = Math.acos(clamp(Math.abs(az / g), 0, 1)) * 180 / Math.PI;
    this.updateSample(gx, gy, tiltDeg);
  },
  onOrient(e) {
    if (Date.now() - this.lastMotionAt < 600) return;
    const beta = Number(e?.beta), gamma = Number(e?.gamma);
    if (!Number.isFinite(beta) || !Number.isFinite(gamma)) return;
    const b = Math.min(Math.abs(beta), Math.abs(180 - Math.abs(beta)));
    const tiltDeg = Math.hypot(b, gamma);
    this.updateSample(clamp(gamma / 45, -1, 1), clamp(beta / 45, -1, 1), tiltDeg);
  },
  schedulePaint() {
    if (this.rafId) return;
    const draw = () => {
      this.rafId = 0;
      this.cx += (this.tx - this.cx) * 0.38;
      this.cy += (this.ty - this.cy) * 0.38;
      this.syncUi();
    };
    if (typeof requestAnimationFrame === 'function') this.rafId = requestAnimationFrame(draw);
    else draw();
  },
  start() {
    this.active = true;
    this.lastMotionAt = 0;
    this.tx = this.ty = this.cx = this.cy = 0;
    this.state = 'idle';
    if (this.enabled && this.perm === 'granted') this.bindListeners();
    this.syncUi(true);
  },
  stop() {
    this.active = false;
    this.unbindListeners();
    this.state = 'idle';
    this.syncUi(true);
  },
  toggle() {
    this.enabled = !this.enabled;
    if (this.enabled) {
      if (this.perm !== 'granted' && this.perm !== 'unsupported') this.requestPermissionSync();
      if (this.active && this.perm === 'granted') this.bindListeners();
    } else {
      this.unbindListeners();
    }
    this.syncUi(true);
  },
  syncUi(force = false) {
    const btn = $('#cameraLevelBtn');
    const btnKey = String(this.enabled);
    if (btn && (force || this._lastBtnKey !== btnKey)) {
      this._lastBtnKey = btnKey;
      btn.setAttribute('aria-pressed', btnKey);
      const base = 'btn px-3 py-2 min-h-[44px] text-xs border-0 focus-visible:ring-emerald-400 focus-visible:ring-offset-black';
      btn.className = this.enabled
        ? `${base} bg-emerald-600/85 hover:bg-emerald-600 text-white`
        : `${base} bg-white/15 hover:bg-white/25 text-white/85`;
    }
    const ov = $('#cameraLevelOverlay');
    if (!ov) return;
    const visible = this.active && this.enabled;
    const ovKey = `${visible}:${this.state}`;
    if (force || this._lastOvKey !== ovKey) {
      this._lastOvKey = ovKey;
      ov.classList.toggle('hidden', !visible);
      ov.dataset.levelState = this.state;
    }
    const dot = $('#cameraLevelDot');
    if (dot) {
      const reduced = typeof prefersReducedMotion === 'function' && prefersReducedMotion();
      dot.style.transform = reduced ? '' : `translate3d(${this.cx.toFixed(1)}px, ${this.cy.toFixed(1)}px, 0)`;
    }
    const badge = $('#cameraLevelBadge');
    if (badge) {
      let text = '', tone = 'bg-black/60 text-white/95';
      if (this.state === 'flat') { text = t('camLevelFlat'); tone = 'bg-emerald-600/90 text-white'; }
      else if (this.state === 'side') { text = t('camLevelSide'); tone = 'bg-amber-700/95 text-white'; }
      else if (this.state === 'tilted') { text = `${Math.round(this.tiltDeg)}°`; }
      else if (this.perm === 'denied') { text = t('camLevelStatic'); }
      const badgeKey = `${text}|${tone}`;
      if (force || this._lastBadgeKey !== badgeKey) {
        this._lastBadgeKey = badgeKey;
        badge.textContent = text;
        badge.className = `${text ? '' : 'hidden '}absolute top-2.5 left-1/2 -translate-x-1/2 px-2.5 py-0.5 rounded-full `
          + `backdrop-blur-sm text-xs font-bold tracking-wide whitespace-nowrap mono ${tone}`;
      }
    }
  }
};

/* ── In-app WebRTC Burst Camera (#cameraModal) ──────────────────────── */
const burstCamera = {
  stream: null,
  activeSession: null,
  sessionSeq: 0,
  opening: false,
  ready: false,
  openGen: 0,
  lastFlashAt: 0,
  _ensureSession() {
    if (!this.activeSession) {
      this.activeSession = {
        id: ++this.sessionSeq, pids: [], ingestMode: 'auto',
        wasSimpleEligible: false, simpleBaseCount: 0, pendingShots: 0, finalized: false
      };
    }
    return this.activeSession;
  },
  get sessionPids() { return this.activeSession ? this.activeSession.pids : []; },
  set sessionPids(v) { this._ensureSession().pids = Array.isArray(v) ? v : []; },
  get ingestMode() { return this.activeSession ? this.activeSession.ingestMode : 'auto'; },
  set ingestMode(v) { this._ensureSession().ingestMode = v; },
  get wasSimpleEligible() { return this.activeSession ? this.activeSession.wasSimpleEligible : false; },
  set wasSimpleEligible(v) { this._ensureSession().wasSimpleEligible = Boolean(v); },
  get simpleBaseCount() { return this.activeSession ? this.activeSession.simpleBaseCount : 0; },
  set simpleBaseCount(v) { this._ensureSession().simpleBaseCount = Number(v) || 0; },
  canUseWebRTC: () => !IS_CLAUDE && typeof navigator !== 'undefined' && Boolean(navigator.mediaDevices?.getUserMedia),
  toggleLevel() { cameraLevel.toggle(); },
  setOverlay(mode, err = null) {
    $('#cameraLoadingOverlay')?.classList?.toggle('hidden', mode !== 'loading');
    $('#cameraFallbackOverlay')?.classList?.toggle('hidden', mode !== 'fallback');
    $('#cameraHintPill')?.classList?.toggle('hidden', mode !== 'live');
    const fbText = $('#cameraFallbackText');
    if (mode === 'fallback' && fbText) {
      const denied = err?.name === 'NotAllowedError' || err?.name === 'PermissionDeniedError';
      fbText.textContent = t(denied ? 'camPermDeniedHint' : 'camFallbackPrompt');
    }
    const shutter = $('#cameraShutterBtn');
    if (shutter) shutter.disabled = mode !== 'live';
  },
  waitVideoReady(video) {
    return new Promise(resolve => {
      if (!video || video.readyState >= 1) { resolve(); return; }
      let done = false;
      const finish = () => { if (done) return; done = true; clearTimeout(timer); video.removeEventListener?.('loadedmetadata', finish); resolve(); };
      const timer = setTimeout(finish, 1500);
      video.addEventListener?.('loadedmetadata', finish, { once: true });
    });
  },
  async open({ mode = 'auto' } = {}) {
    if (this.opening) return;
    if (draftTotalCount() >= CONFIG.photos.maxDraftPool) {
      return toast(t('capPoolLimit', { max: CONFIG.photos.maxDraftPool }), 'error');
    }
    const targetMode = mode === 'new-group' ? 'new-group' : 'auto';
    if (!this.canUseWebRTC()) {
      pendingIngestMode = targetMode;
      $('#cameraInput')?.click?.();
      return;
    }
    // Request iOS motion permission synchronously within the click gesture before any await.
    if (cameraLevel.enabled) cameraLevel.requestPermissionSync();
    this.opening = true;
    this.ready = false;
    const gen = ++this.openGen;
    this.activeSession = {
      id: ++this.sessionSeq,
      pids: [],
      ingestMode: targetMode,
      wasSimpleEligible: targetMode === 'auto' && draftState.pool.length === 0 && draftState.groups.length <= 1,
      simpleBaseCount: draftSelectedCount(),
      pendingShots: 0,
      finalized: false
    };
    this.renderStrip();
    this.setOverlay('loading');
    cameraLevel.syncUi(true);
    modal.open('cameraModal');
    let timer = null;
    try {
      const gumP = navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 1440 }, height: { ideal: 1080 }, aspectRatio: { ideal: 4 / 3 } },
        audio: false
      });
      const timeoutP = new Promise((_, reject) => {
        timer = setTimeout(() => reject(Object.assign(new Error('Camera timeout'), { name: 'TimeoutError' })), 15000);
      });
      const stream = await Promise.race([gumP, timeoutP]);
      clearTimeout(timer);
      if (gen !== this.openGen || document.hidden || !modal.isOpen('cameraModal')) {
        stream.getTracks?.().forEach(tr => tr.stop?.());
        return;
      }
      this.stream = stream;
      const track = stream.getVideoTracks?.()[0];
      const caps = track?.getCapabilities?.();
      if (caps?.focusMode?.includes?.('continuous')) {
        track.applyConstraints?.({ advanced: [{ focusMode: 'continuous' }] }).catch(() => {});
      }
      const video = $('#cameraVideo');
      if (video) {
        video.srcObject = stream;
        await this.waitVideoReady(video);
        await video.play?.().catch(() => {});
      }
      if (gen !== this.openGen || document.hidden || !modal.isOpen('cameraModal')) { this.stop(); return; }
      this.ready = true;
      this.setOverlay('live');
      cameraLevel.start();
    } catch (err) {
      clearTimeout(timer);
      this.stop();
      if (modal.isOpen('cameraModal')) this.setOverlay('fallback', err);
    } finally {
      this.opening = false;
    }
  },
  shoot() {
    if (!this.ready) return Promise.resolve();
    if (draftTotalCount() >= CONFIG.photos.maxDraftPool) {
      toast(t('capPoolLimit', { max: CONFIG.photos.maxDraftPool }), 'error');
      return Promise.resolve();
    }
    const video = $('#cameraVideo');
    const encoded = encodeVideoFrameToDraft(video);
    if (!encoded) {
      toast(t('photoInvalid'), 'error');
      return Promise.resolve();
    }
    const fl = $('#cameraFlash'), now = Date.now();
    const reduced = typeof prefersReducedMotion === 'function' && prefersReducedMotion();
    if (fl && !reduced && now - this.lastFlashAt >= 350) {
      this.lastFlashAt = now;
      fl.classList.remove('hidden');
      setTimeout(() => fl.classList.add('hidden'), 120);
    }
    const gen = draftGen;
    const ses = this._ensureSession();
    ses.pendingShots++;
    return enqueueDraftOp(async () => {
      try {
        if (gen !== draftGen) return;
        if (draftTotalCount() >= CONFIG.photos.maxDraftPool) {
          toast(t('capPoolLimit', { max: CONFIG.photos.maxDraftPool }), 'error');
          return;
        }
        const res = await storeOneDraftEncoded(encoded, { toPool: true });
        if (gen !== draftGen || !res || res === 'limit') return;
        ses.pids.push(res.pid);
        if (this.activeSession === ses) this.renderStrip();
        refreshCaptureUI();
      } finally {
        ses.pendingShots = Math.max(0, ses.pendingShots - 1);
      }
    });
  },
  deleteShot(pid) {
    const ses = this.activeSession;
    return enqueueDraftOp(async () => {
      const pids = ses ? ses.pids : [];
      const prevIdx = pids.indexOf(pid);
      if (ses) ses.pids = pids.filter(id => id !== pid);
      const found = findDraftPhoto(pid);
      if (found) {
        if (found.loc === 'pool') draftState.pool.splice(found.index, 1);
        else found.group.photos.splice(found.index, 1);
        pruneEmptyDraftGroups();
        draftMem.delete(pid);
        saveDraftMeta();
        await photoHooks.deleteDraftPhotos([pid]);
      }
      if (this.activeSession === ses) this.renderStrip();
      refreshCaptureUI();
      const btns = $$('#cameraStrip [data-action="camera-del-shot"]');
      const nextBtn = btns[Math.min(Math.max(0, prevIdx), btns.length - 1)];
      (nextBtn || $('#cameraShutterBtn'))?.focus?.();
    });
  },
  finalizeSession({ notify = true, session = null } = {}) {
    const ses = session || this.activeSession;
    if (!ses || ses.finalized) return;
    ses.finalized = true;
    const pidSet = new Set(ses.pids);
    const taken = draftState.pool.filter(p => pidSet.has(p.pid));
    ses.pids = [];
    const count = taken.length;
    const mode = ses.ingestMode;
    ses.ingestMode = 'auto';
    if (this.activeSession === ses) this.activeSession = null;
    if (count > 0) {
      if (mode === 'new-group') {
        if (count <= CONFIG.photos.maxGroupPhotos && draftSelectedCount() + count <= CONFIG.photos.maxPerMeal
          && draftState.groups.length < CONFIG.photos.maxPerMeal) {
          const g = addDraftGroup(nowTime());
          if (g) {
            draftState.pool = draftState.pool.filter(p => !pidSet.has(p.pid));
            g.photos.push(...taken);
          }
        } else if (draftState.groups.length < CONFIG.photos.maxPerMeal) {
          addDraftGroup(nowTime());
        }
      } else if (ses.wasSimpleEligible && (ses.simpleBaseCount + count) <= CONFIG.photos.maxGroupPhotos
        && draftState.pool.length === count) {
        const g = ensureActiveDraftGroup(nowTime());
        g.photos.push(...draftState.pool.splice(0, count));
      }
      saveDraftMeta();
    }
    refreshCaptureUI();
    if (notify && count > 0) {
      const tot = draftTotalCount();
      toast(t(tot === 1 ? 'camSavedToastOne' : 'camSavedToast', { n: tot }));
    }
  },
  finish() {
    const ses = this.activeSession;
    this.activeSession = null;
    this.stop();
    if (modal.isOpen('cameraModal')) modal.close();
    if (!ses) return Promise.resolve();
    return enqueueDraftOp(async () => {
      this.finalizeSession({ notify: true, session: ses });
    });
  },
  onModalClosed() {
    const ses = this.activeSession;
    this.activeSession = null;
    this.stop();
    if (ses && !ses.finalized && (ses.pids.length > 0 || ses.pendingShots > 0)) {
      enqueueDraftOp(async () => { this.finalizeSession({ notify: true, session: ses }); });
    }
  },
  stop() {
    this.openGen++;
    this.ready = false;
    cameraLevel.stop();
    if (this.stream) {
      this.stream.getTracks?.().forEach(tr => tr.stop?.());
      this.stream = null;
    }
    const video = $('#cameraVideo');
    if (video) video.srcObject = null;
  },
  renderStrip() {
    const badge = $('#cameraCountBadge');
    if (badge) badge.textContent = t('camBadge', { n: draftTotalCount(), max: CONFIG.photos.maxDraftPool });
    const pids = this.sessionPids;
    const doneBtn = $('#cameraDoneBtn');
    if (doneBtn) {
      const n = pids.length;
      doneBtn.textContent = n > 0 ? t('camDoneCount', { n }) : t('camDone');
      const doneBase = 'btn font-bold px-4 py-2 min-h-[44px] text-sm min-w-[72px] border-0 '
        + 'focus-visible:ring-emerald-400 focus-visible:ring-offset-black';
      doneBtn.className = n > 0
        ? `${doneBase} bg-emerald-600 hover:bg-emerald-500 text-white`
        : `${doneBase} bg-white/15 hover:bg-white/25 text-white/90`;
    }
    const strip = $('#cameraStrip');
    if (!strip) return;
    strip.classList.toggle('hidden', pids.length === 0);
    strip.innerHTML = pids.map((pid, idx) => {
      const src = draftMem.get(pid)?.thumb || '';
      return `<div class="relative w-14 h-14 shrink-0">
        <div class="w-14 h-14 rounded-lg overflow-hidden border border-white/30">
          <img src="${esc(src)}" width="56" height="56" alt="" class="w-full h-full object-cover" />
        </div>
        <button type="button" data-action="camera-del-shot" data-pid="${esc(pid)}"
          aria-label="${esc(`${t('removePhoto')} #${idx + 1}`)}"
          class="absolute -top-2.5 -right-2.5 w-11 h-11 rounded-full flex items-center justify-center
                 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400">
          <span class="w-6 h-6 rounded-full bg-slate-900/90 hover:bg-rose-600 text-white border border-white/40
                       flex items-center justify-center transition-colors">${icon('x', 'text-xs')}</span>
        </button>
      </div>`;
    }).join('');
    strip.scrollLeft = strip.scrollWidth;
    if (pids.length > 0 && typeof bindScrollFade === 'function') bindScrollFade(strip);
  }
};

/* ── Wiring ─────────────────────────────────────────────────────────── */
Object.assign(ACTIONS, {
  'capture-burst': () => burstCamera.open({ mode: 'auto' }),
  'camera-shutter': () => burstCamera.shoot(),
  'camera-level': () => burstCamera.toggleLevel(),
  'camera-done': () => burstCamera.finish(),
  'camera-system': () => {
    const mode = burstCamera.ingestMode || 'auto';
    burstCamera.stop();
    if (modal.isOpen('cameraModal')) modal.close();
    pendingIngestMode = mode;
    $('#cameraInput')?.click?.();
  },
  'camera-pick-gallery': () => {
    const mode = burstCamera.ingestMode || 'auto';
    burstCamera.stop();
    if (modal.isOpen('cameraModal')) modal.close();
    pendingIngestMode = mode;
    $('#galleryInput')?.click?.();
  },
  'camera-del-shot': el => burstCamera.deleteShot(el.dataset.pid)
});
modal.onClose.cameraModal = () => burstCamera.onModalClosed();
