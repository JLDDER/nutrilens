'use strict';
/* =====================================================================
 * NutriLens AI — app state & accessible UI primitives (toast, modal, guards)
 * ===================================================================== */

/* ── 7. App state ───────────────────────────────────────────────────── */
const state = {
  images: [null, null, null],        // compressed data URLs as sent to the model, one per upload slot
  keptImages: [null, null, null],    // the copies kept on the device (smaller for the label slot, see CONFIG.image)
  imageFiles: [null, null, null],    // original File refs in memory (re-downscaled to 1280px if label checkbox is ticked after upload)
  thumbs: [null, null, null],        // tiny 96 px previews for the persisted job card
  imageInfo: [null, null, null],     // size info for diagnostics
  /** The analysis result currently open in the editor, or null. `dirty` = edited since opening. */
  analysis: null,
  analysisExpandedIdx: -1,           // expanded item row when analysis uses compact accordion (>= 6 items)
  portion: 1,                        // "portion eaten" slider, 0.1 – 1.5
  /** Saved meal being edited in #mealModal: { mealId, items } or null. */
  editing: null,
  editExpandedIdx: -1,               // expanded item row when #mealModal uses compact accordion (>= 6 items)
  /** @type {AnalysisJob[]} persisted analysis queue */
  jobs: [],
  /** Calculator values while the goal modal is open; discarded on Cancel. */
  calcDraft: { ...DEFAULT_CALC },
  /** Snapshot of initial goalMode/deficit/protein_g_kg recorded when #goalModal opens. */
  calcInit: null,
  /** True while the selected date should follow "today" (cleared when the user picks a date). */
  followToday: true,
  weightRange: 14,                   // trailing calendar days in the weight chart; 0 = all
  tab: 'today',
  dataTab: 'favs',
  theme: 'light',
  /** Half-portion quick-log toggle on #favoritesBar (false = 1x default, true = 0.5x). */
  favHalf: false,
  /** Whether #favoritesList shows all chips when more than 5 usual meals exist. */
  favsExpanded: false,
  /** Re-entrancy guard while flushing offline-queued jobs back to Gemini. */
  flushingQueue: false,
  /** Voice-to-Log UI state rendered by views.js ('idle' | 'recording' | 'transcribing'). */
  voice: { status: 'idle', startedAt: 0 },
  /** Meal-suggestion dialog: { slots, result, avoid, busy, correcting, error, ctrl } (see openSuggest), or null before first use. */
  suggest: null
};
/** jobId → AbortController for in-flight requests. In memory only: a reload ends them. */
const liveJobs = new Map();

/* ── 8. UI primitives ───────────────────────────────────────────────── */
const TOAST_SWIPE = { lockPx: 8, dismissX: 72, dismissY: 36, flickV: 0.45, resumeMinMs: 1500, exitMs: 220, touchHoverGuardMs: 600 };
const toastHandles = new WeakMap();

/** Decides whether a completed toast drag should dismiss ('left' | 'right' | 'up') or spring back (null). Pure. */
function evalToastSwipe({ dx = 0, dy = 0, vx = 0, vy = 0 } = {}) {
  const horiz = dx <= -TOAST_SWIPE.dismissX || (vx <= -TOAST_SWIPE.flickV && dx <= 0)
    ? 'left'
    : (dx >= TOAST_SWIPE.dismissX || (vx >= TOAST_SWIPE.flickV && dx >= 0) ? 'right' : null);
  const up = (dy <= -TOAST_SWIPE.dismissY || (vy <= -TOAST_SWIPE.flickV && dy <= 0)) ? 'up' : null;
  if (horiz && up) return Math.abs(dx) >= Math.abs(dy) ? horiz : up;
  return horiz || up;
}

/** Clears active toasts and their timers; `keepAction` preserves an active action/Undo toast. */
function clearToasts({ keepAction = false } = {}) {
  const box = $('#toastContainer'); if (!box) return;
  for (const child of [...(box.children || [])]) {
    if (keepAction && child.dataset?.toastKind === 'action' && !child.classList?.contains('is-closing')) continue;
    const handle = toastHandles.get(child);
    if (handle) handle.dispose();
    else child.remove();
  }
}

/** Shows a swipe-to-dismiss toast. `action` ({ label, run, sticky }) adds a button (e.g. Undo) preserved across routine toasts. */
function toast(message, type = 'success', action = null) {
  const box = $('#toastContainer'); if (!box) return;
  const isAction = !!action, isError = type === 'error', sticky = !!action?.sticky;
  if (isAction) {
    clearToasts();
  } else {
    clearToasts({ keepAction: true });
    const kept = [...(box.children || [])];
    while (kept.length > 1) {
      const old = kept.shift();
      const handle = toastHandles.get(old);
      if (handle) handle.dispose();
      else old.remove();
    }
  }

  const el = document.createElement('div');
  el.className = `toast-item ${isError ? 'bg-rose-600' : 'bg-slate-900 dark:bg-emerald-600'}
    text-white text-sm font-normal pl-4 pr-2.5 py-2.5 rounded-xl shadow-lg flex items-center gap-2
    pointer-events-auto max-w-md touch-none cursor-grab active:cursor-grabbing select-none`;
  el.dataset.toastKind = isAction ? 'action' : 'routine';
  el.setAttribute('role', isError ? 'alert' : 'status');
  el.setAttribute('aria-live', isError ? 'assertive' : 'polite');
  el.setAttribute('aria-atomic', 'true');
  el.innerHTML = icon(isError ? 'circle-alert' : 'circle-check');

  const text = document.createElement('span');
  text.className = 'min-w-0 break-words';
  text.textContent = message;                                  // textContent: messages may contain API text
  el.append(text);

  let timer = null, exitTimer = null, startedAt = 0;
  let remainingMs = sticky ? Infinity : (isAction ? CONFIG.ui.undoToastMs : CONFIG.ui.toastMs);
  let hovered = false, focused = false, drag = null, closed = false, lastTouchAt = -Infinity;

  const isPaused = () => hovered || focused || !!drag;
  const noteTouch = e => { if (e?.pointerType === 'touch') lastTouchAt = Date.now(); };
  const eventTime = e => (typeof e?.timeStamp === 'number' && e.timeStamp > 0 ? e.timeStamp : Date.now());
  const isInteractive = target => {
    if (!target) return false;
    if (typeof target.closest === 'function') return !!target.closest('button, a, input, [role="button"]');
    for (let cur = target; cur; cur = cur.parentNode || null) {
      const tag = String(cur.tagName || '').toUpperCase();
      if (tag === 'BUTTON' || tag === 'A' || tag === 'INPUT') return true;
    }
    return false;
  };

  function dispose() {
    closed = true;
    if (timer !== null) { clearTimeout(timer); timer = null; }
    if (exitTimer !== null) { clearTimeout(exitTimer); exitTimer = null; }
    el.remove();
  }

  function dismiss(dir = 'auto', lastDrag = null) {
    if (closed) return;
    closed = true;
    if (timer !== null) { clearTimeout(timer); timer = null; }
    el.classList.remove('is-dragging');
    el.classList.add('is-closing');
    if (prefersReducedMotion()) { el.remove(); return; }
    const w = Math.max(el.offsetWidth || 240, 200);
    if (dir === 'left') el.style.transform = `translate3d(${Math.min((lastDrag?.dx || 0) - 120, -w)}px, 0, 0)`;
    else if (dir === 'right') el.style.transform = `translate3d(${Math.max((lastDrag?.dx || 0) + 120, w)}px, 0, 0)`;
    else if (dir === 'up') el.style.transform = `translate3d(0, ${Math.min((lastDrag?.dy || 0) - 48, -96)}px, 0)`;
    else el.style.transform = 'translate3d(0, -8px, 0)';
    el.style.opacity = '0';
    exitTimer = setTimeout(() => { exitTimer = null; el.remove(); }, TOAST_SWIPE.exitMs);
  }

  function pauseTimer() {
    if (timer === null) return;
    clearTimeout(timer);
    timer = null;
    remainingMs = Math.max(0, remainingMs - (Date.now() - startedAt));
  }

  function scheduleTimer(minGrace = 0) {
    if (closed || sticky || isPaused() || timer !== null) return;
    remainingMs = Math.max(remainingMs, minGrace);
    startedAt = Date.now();
    timer = setTimeout(() => { timer = null; dismiss('auto'); }, remainingMs);
  }

  if (action) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = action.label;
    btn.className = 'ml-1 px-2 py-1 min-h-[36px] rounded-lg underline font-bold text-white '
      + 'hover:bg-white/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/80 '
      + 'shrink-0 cursor-pointer';
    btn.addEventListener('click', () => { dispose(); action.run(); }, { once: true });
    el.append(btn);
  }

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.setAttribute('aria-label', t('toastClose'));
  closeBtn.title = t('toastClose');
  closeBtn.className = 'ml-0.5 -mr-0.5 w-9 h-9 shrink-0 inline-flex items-center justify-center rounded-full '
    + 'text-white hover:bg-white/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/80 '
    + 'transition-colors cursor-pointer';
  closeBtn.innerHTML = icon('x');
  closeBtn.addEventListener('click', () => dismiss('close'), { once: true });
  el.append(closeBtn);

  el.addEventListener('pointerenter', noteTouch);
  el.addEventListener('mouseenter', () => {
    if (Date.now() - lastTouchAt < TOAST_SWIPE.touchHoverGuardMs) return;
    hovered = true;
    pauseTimer();
  });
  el.addEventListener('mouseleave', () => {
    if (!hovered) return;
    hovered = false;
    scheduleTimer(TOAST_SWIPE.resumeMinMs);
  });
  el.addEventListener('focusin', () => { focused = true; pauseTimer(); });
  el.addEventListener('focusout', e => {
    if (e.relatedTarget && el.contains?.(e.relatedTarget)) return;
    focused = false;
    scheduleTimer(TOAST_SWIPE.resumeMinMs);
  });

  el.addEventListener('pointerdown', e => {
    noteTouch(e);
    if (closed || drag) return;
    if (typeof e.button === 'number' && e.button !== 0) return;
    if (isInteractive(e.target)) return;
    const now = eventTime(e);
    const hasId = typeof e.pointerId === 'number';
    drag = {
      id: hasId ? e.pointerId : null, pointerType: e.pointerType || '',
      startX: e.clientX, startY: e.clientY, lastX: e.clientX, lastY: e.clientY, lastT: now,
      dx: 0, dy: 0, vx: 0, vy: 0, hasV: false, axis: null, captured: false
    };
    pauseTimer();
    if (hasId && typeof el.setPointerCapture === 'function') {
      try { el.setPointerCapture(e.pointerId); drag.captured = true; } catch { /* synthetic or unsupported pointer */ }
    }
  });

  el.addEventListener('pointermove', e => {
    if (!drag || closed) return;
    if (drag.id !== null && typeof e.pointerId === 'number' && e.pointerId !== drag.id) return;
    const rawDx = e.clientX - drag.startX, rawDy = e.clientY - drag.startY;
    if (!drag.axis) {
      if (Math.hypot(rawDx, rawDy) < TOAST_SWIPE.lockPx) return;
      drag.axis = Math.abs(rawDx) >= Math.abs(rawDy) ? 'x' : 'y';
      el.classList.add('is-dragging');
    }
    const now = eventTime(e), dt = now - drag.lastT;
    if (dt > 0) {
      const ivx = (e.clientX - drag.lastX) / dt, ivy = (e.clientY - drag.lastY) / dt;
      drag.vx = drag.hasV ? 0.7 * ivx + 0.3 * drag.vx : ivx;
      drag.vy = drag.hasV ? 0.7 * ivy + 0.3 * drag.vy : ivy;
      drag.hasV = true;
      drag.lastX = e.clientX; drag.lastY = e.clientY; drag.lastT = now;
    }
    drag.dx = drag.axis === 'x' ? rawDx : 0;
    drag.dy = drag.axis === 'y' ? (rawDy < 0 ? rawDy : Math.min(12, rawDy * 0.2)) : 0;
    el.style.transform = `translate3d(${drag.dx}px, ${drag.dy}px, 0)`;
    const progress = drag.axis === 'x'
      ? Math.min(1, Math.abs(drag.dx) / (TOAST_SWIPE.dismissX * 1.6))
      : Math.min(1, Math.max(0, -drag.dy) / (TOAST_SWIPE.dismissY * 1.8));
    el.style.opacity = String(Math.max(0.2, 1 - progress * 0.75));
  });

  const endDrag = (e, cancelled) => {
    noteTouch(e);
    if (!drag) return;
    if (drag.id !== null && typeof e?.pointerId === 'number' && e.pointerId !== drag.id) return;
    const d = drag;
    drag = null;
    if (d.captured && d.id !== null && typeof el.releasePointerCapture === 'function') {
      try { el.releasePointerCapture(d.id); } catch { /* pointer already released */ }
    }
    el.classList.remove('is-dragging');
    if (!cancelled && !closed && d.axis) {
      const stale = eventTime(e) - d.lastT > 100;
      const dir = evalToastSwipe({
        dx: d.axis === 'x' ? d.dx : 0,
        dy: d.axis === 'y' ? d.dy : 0,
        vx: !stale && d.axis === 'x' ? d.vx : 0,
        vy: !stale && d.axis === 'y' ? d.vy : 0
      });
      if (dir) { dismiss(dir, d); return; }
    }
    el.style.transform = '';
    el.style.opacity = '';
    if (d.pointerType === 'touch') hovered = false;             // prevent sticky synthesized hover on touch devices
    scheduleTimer(TOAST_SWIPE.resumeMinMs);
  };
  el.addEventListener('pointerup', e => endDrag(e, false));
  el.addEventListener('pointercancel', e => endDrag(e, true));
  el.addEventListener('lostpointercapture', e => endDrag(e, true));

  toastHandles.set(el, { dispose });
  box.append(el);
  scheduleTimer(0);
  return { el, dispose };
}

/**
 * Freezes the page behind an overlay while it is open. iOS Safari still scrolls a body with
 * overflow: hidden, and hands a swipe that an inner list cannot use to the page behind;
 * fixing the body in place (and restoring the position afterwards) stops both. Counted, so
 * overlapping overlays (onboarding + key guide, modal → modal) unlock only once.
 */
const scrollLock = {
  depth: 0, y: 0,
  lock() {
    if (scrollLock.depth++ > 0) return;
    scrollLock.y = window.scrollY;
    Object.assign(document.body.style, { position: 'fixed', top: `-${scrollLock.y}px`, left: '0', right: '0' });
  },
  unlock() {
    if (scrollLock.depth === 0 || --scrollLock.depth > 0) return;
    Object.assign(document.body.style, { position: '', top: '', left: '', right: '' });
    window.scrollTo(0, scrollLock.y);
  }
};

/** Unified dialog accessibility manager shared by .modal, #onboarding and #keyGuide:
 *  stack-aware background `inert`, Tab / Shift+Tab focus-trap, sensible initial focus, and trigger focus restore. */
const FOCUSABLE_SEL = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), '
  + 'select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])';
const dialogA11y = {
  stack: [],
  bgRoots() { return [$('#skipLink'), $('header'), $('#appBanner'), $('main')].filter(Boolean); },
  isVisible(el, root) {
    if (!el || el.disabled || el.getAttribute?.('aria-hidden') === 'true') return false;
    for (let cur = el; cur && cur !== root; cur = cur.parentNode) {
      if (cur.hasAttribute?.('hidden') || cur.classList?.contains('hidden') || cur.classList?.contains('invisible')) return false;
      if (cur.style?.display === 'none' || cur.style?.visibility === 'hidden') return false;
      if (cur.parentNode?.tagName === 'DETAILS' && !cur.parentNode.open && cur.tagName !== 'SUMMARY') return false;
    }
    return true;
  },
  focusables(root) {
    if (!root?.querySelectorAll) return [];
    return $$(FOCUSABLE_SEL, root).filter(el => dialogA11y.isVisible(el, root));
  },
  syncInert() {
    const hasOpen = dialogA11y.stack.length > 0;
    dialogA11y.bgRoots().forEach(r => { r.inert = hasOpen; });
    dialogA11y.stack.forEach((entry, idx) => {
      if (entry.el) entry.el.inert = idx < dialogA11y.stack.length - 1;
    });
  },
  top() { return dialogA11y.stack.at(-1) || null; },
  initialTarget(root, preferred = null) {
    if (preferred && typeof preferred.focus === 'function') return preferred;
    const explicit = root.querySelector?.('[data-dialog-focus]');
    if (explicit && dialogA11y.isVisible(explicit, root)) return explicit;
    const labelledBy = root.getAttribute?.('aria-labelledby');
    if (labelledBy) {
      const heading = $('#' + labelledBy);
      if (heading && typeof heading.focus === 'function') {
        if (!heading.hasAttribute?.('tabindex')) heading.setAttribute?.('tabindex', '-1');
        return heading;
      }
    }
    const list = dialogA11y.focusables(root);
    const safe = list.find(el => !['close-modal', 'close-guide', 'calc-reset'].includes(el.dataset?.action));
    return safe || list[0] || root;
  },
  activate(el, { initialFocus = null, trigger = null } = {}) {
    if (!el) return;
    const existing = dialogA11y.stack.find(x => x.el === el);
    if (!existing) {
      let prev = trigger || document.activeElement || null;
      const menu = $('#appMenu');
      if (prev && menu?.contains?.(prev) && menu.classList?.contains('hidden')) prev = $('#menuBtn') || prev;
      dialogA11y.stack.push({ el, trigger: prev });
      dialogA11y.syncInert();
    }
    dialogA11y.initialTarget(el, initialFocus)?.focus?.();
  },
  deactivate(el, { restoreFocus = true } = {}) {
    if (!el) return false;
    const idx = dialogA11y.stack.findIndex(x => x.el === el);
    const entry = idx >= 0 ? dialogA11y.stack.splice(idx, 1)[0] : null;
    el.inert = false;
    dialogA11y.syncInert();
    if (restoreFocus && entry?.trigger && entry.trigger.isConnected !== false) {
      const menu = $('#appMenu');
      const target = menu?.contains?.(entry.trigger) && menu.classList?.contains('hidden') ? ($('#menuBtn') || entry.trigger) : entry.trigger;
      target.focus?.();
      return true;
    }
    return false;
  },
  handleTab(e) {
    if (e.key !== 'Tab') return false;
    const top = dialogA11y.top(); if (!top?.el) return false;
    const root = top.el, list = dialogA11y.focusables(root);
    if (!list.length) { e.preventDefault(); root.focus?.(); return true; }
    const first = list[0], last = list.at(-1), active = document.activeElement;
    const inside = !!root.contains?.(active);
    if (e.shiftKey) {
      const atOrBeforeFirst = !inside || active === first || (!list.includes(active) && (
        typeof active?.compareDocumentPosition !== 'function' || !!(active.compareDocumentPosition(first) & 4)
      ));
      if (atOrBeforeFirst) { e.preventDefault(); last.focus?.(); return true; }
    } else if (!inside || active === last) {
      e.preventDefault(); first.focus?.(); return true;
    }
    return false;
  }
};

/** Guards unsaved edits in #mealModal, #goalModal and #apiModal against accidental dismissal. */
const dirtyGuard = {
  dirty: new Set(),
  baselines: new Map(),
  armed: null,
  timer: null,
  toastHandle: null,
  reset(id, baseline = null) {
    dirtyGuard.dirty.delete(id);
    if (baseline !== null) dirtyGuard.baselines.set(id, JSON.stringify(baseline));
    else dirtyGuard.baselines.delete(id);
    if (dirtyGuard.armed === id) dirtyGuard.disarm();
  },
  mark(id) {
    dirtyGuard.dirty.add(id);
    if (dirtyGuard.armed === id) dirtyGuard.disarm();
  },
  syncBaseline(id, current) {
    if (!dirtyGuard.baselines.has(id)) return dirtyGuard.mark(id);
    if (JSON.stringify(current) === dirtyGuard.baselines.get(id)) {
      dirtyGuard.dirty.delete(id);
      if (dirtyGuard.armed === id) dirtyGuard.disarm();
    } else dirtyGuard.mark(id);
  },
  clear(id) {
    dirtyGuard.dirty.delete(id);
    dirtyGuard.baselines.delete(id);
    if (dirtyGuard.armed === id) dirtyGuard.disarm();
  },
  disarm() {
    clearTimeout(dirtyGuard.timer);
    dirtyGuard.timer = null;
    dirtyGuard.armed = null;
    dirtyGuard.toastHandle?.dispose?.();
    dirtyGuard.toastHandle = null;
  },
  isDirty(id) { return dirtyGuard.dirty.has(id); },
  anyDirty() { return dirtyGuard.dirty.size > 0; },
  canClose(id) {
    if (!dirtyGuard.isDirty(id)) return true;
    if (dirtyGuard.armed === id) { dirtyGuard.clear(id); return true; }
    dirtyGuard.disarm();
    dirtyGuard.armed = id;
    dirtyGuard.timer = setTimeout(dirtyGuard.disarm, CONFIG.ui.confirmWindowMs);
    dirtyGuard.toastHandle = toast(t('unsavedCloseHint'), 'error', {
      label: t('btnDiscard'),
      run: () => {
        if (!modal.isOpen(id)) return;
        dirtyGuard.clear(id);
        modal.close();
      }
    }) || null;
    return false;
  }
};
const hasUnsavedWork = () => liveJobs.size > 0 || !!state.analysis?.dirty || !!state.analysis?.refining
  || dirtyGuard.anyDirty()
  || (typeof validation !== 'undefined' && !!validation?.ctrl)
  || (typeof hasDegradedDraftWork === 'function' && hasDegradedDraftWork());
function onBeforeUnload(e) {
  if (!hasUnsavedWork()) return;
  e.preventDefault();
  e.returnValue = '';
}

/** Sets or clears aria-invalid, inline error message, and aria-describedby linkage on a form field. */
function setFieldError(input, errorEl, message = '') {
  if (input) {
    if (message) { input.setAttribute?.('aria-invalid', 'true'); input.classList?.add('invalid'); }
    else { input.removeAttribute?.('aria-invalid'); input.classList?.remove('invalid'); }
    if (errorEl?.id) {
      const tokens = (input.getAttribute?.('aria-describedby') || '').split(/\s+/).filter(Boolean);
      const next = message ? [...new Set([...tokens, errorEl.id])] : tokens.filter(x => x !== errorEl.id);
      if (next.length) input.setAttribute?.('aria-describedby', next.join(' '));
      else input.removeAttribute?.('aria-describedby');
    }
  }
  if (errorEl) {
    errorEl.textContent = message;
    errorEl.classList?.toggle('hidden', !message);
  }
}

function setPasswordVisible(input, btn, visible) {
  if (!input || !btn) return;
  input.type = visible ? 'text' : 'password';
  const key = visible ? 'hideKey' : 'showKey';
  btn.setAttribute('aria-pressed', String(visible));
  btn.setAttribute('aria-label', t(key));
  btn.title = t(key);
  if (btn.dataset && 'i18nAriaLabel' in btn.dataset) btn.dataset.i18nAriaLabel = key;
  if (btn.dataset && 'i18nTitle' in btn.dataset) btn.dataset.i18nTitle = key;
  btn.querySelector?.('use')?.setAttribute?.('href', visible ? '#i-eye-off' : '#i-eye');
}
function togglePasswordVisibility(btn) {
  const input = $('#' + btn?.dataset?.target); if (!input) return;
  setPasswordVisible(input, btn, input.type === 'password');
}

/** Syncs left/right soft mask fade attributes on horizontal scroll containers (.h-scroll-fade). */
function syncScrollFade(el) {
  if (!el || !el.dataset) return;
  const max = Math.max(0, (el.scrollWidth || 0) - (el.clientWidth || 0));
  const sl = el.scrollLeft || 0;
  el.dataset.fadeL = max > 4 && sl > 4 ? '1' : '0';
  el.dataset.fadeR = max > 4 && sl < max - 4 ? '1' : '0';
}
function bindScrollFade(el) {
  if (!el) return;
  el.classList?.add('h-scroll-fade');
  if (!el._nlScrollFadeBound && typeof el.addEventListener === 'function') {
    el._nlScrollFadeBound = true;
    el.addEventListener('scroll', () => syncScrollFade(el), { passive: true });
  }
  syncScrollFade(el);
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => syncScrollFade(el));
}

/** Android predictive Back / hardware Back overlay stack: Back closes the topmost modal, sheet, onboarding or menu. */
const overlayBack = {
  depth: 0,
  histDepth: 0,
  ignoringPop: 0,
  syncQueued: false,
  canUse() {
    if (IS_CLAUDE || typeof history === 'undefined' || typeof history.pushState !== 'function') return false;
    const loc = globalThis.location;
    return !loc || (loc.protocol !== 'file:' && loc.origin !== 'null');
  },
  scheduleSync() {
    if (overlayBack.syncQueued) return;
    overlayBack.syncQueued = true;
    const flush = () => {
      overlayBack.syncQueued = false;
      const excess = overlayBack.histDepth - overlayBack.depth;
      if (excess <= 0 || !overlayBack.canUse()) return;
      overlayBack.histDepth -= excess;
      overlayBack.ignoringPop++;
      try {
        if (excess === 1) history.back();
        else history.go(-excess);
      } catch {
        overlayBack.ignoringPop = Math.max(0, overlayBack.ignoringPop - 1);
      }
    };
    if (typeof queueMicrotask === 'function') queueMicrotask(flush);
    else Promise.resolve().then(flush);
  },
  push(kind) {
    if (!overlayBack.canUse()) return;
    overlayBack.depth++;
    try {
      const st = history.state && typeof history.state === 'object' ? history.state : {};
      if (overlayBack.histDepth < overlayBack.depth) {
        overlayBack.histDepth++;
        history.pushState({ ...st, nlOverlay: kind, nlDepth: overlayBack.histDepth }, '');
      } else {
        history.replaceState?.({ ...st, nlOverlay: kind, nlDepth: overlayBack.histDepth }, '');
      }
    } catch { /* sandboxed origin */ }
  },
  pop(n = 1) {
    if (!overlayBack.canUse()) return;
    const count = Math.max(1, Number(n) || 1);
    overlayBack.depth = Math.max(0, overlayBack.depth - count);
    overlayBack.scheduleSync();
  },
  popOne() { overlayBack.pop(1); },
  popAll(n = 1) { overlayBack.pop(n); },
  handlePopState() {
    if (overlayBack.ignoringPop > 0) { overlayBack.ignoringPop--; return; }
    overlayBack.histDepth = Math.max(0, overlayBack.histDepth - 1);
    overlayBack.depth = Math.min(overlayBack.depth, overlayBack.histDepth);
    if (typeof keyGuideOpen === 'function' && keyGuideOpen()) {
      closeKeyGuide({ fromBack: true });
      return;
    }
    if (typeof onboardingOpen === 'function' && onboardingOpen()) {
      const step = $('#obBack')?.dataset?.step;
      if (step && step !== 'welcome') {
        onboardingBack();
        overlayBack.push('onboarding');
      } else {
        onboardingLater({ fromBack: true });
      }
      return;
    }
    const topModal = modal.top();
    if (topModal) {
      if (!dirtyGuard.canClose(topModal)) {
        overlayBack.push(topModal);
        return;
      }
      modal.close({ fromBack: true });
      return;
    }
    if (typeof appMenu !== 'undefined' && appMenu.isOpen()) {
      appMenu.set(false, { fromBack: true });
    }
  }
};

const syncBodyModalClass = () => {
  const open = $$('.modal.open');
  document.body?.classList?.toggle('has-modal', open.length > 0 || (typeof onboardingOpen === 'function' && onboardingOpen()));
  document.body?.classList?.toggle('has-camera-modal', open.some(m => m.id === 'cameraModal'));
};
const modal = {
  seq: 0,
  /** Per-modal cleanup when it closes (Cancel, ✕, Esc or backdrop). */
  onClose: {
    goalModal: () => { state.calcInit = null; },
    validateModal: () => {
      if (typeof validation !== 'undefined') {
        if (validation?.ctrl) validation.ctrl.abort('USER');
        validation.images = [null, null, null];
        validation.infos = [null, null, null];
        validation.files = [null, null, null];
      }
    },
    mealModal: () => {
      const ed = state.editing;
      const returnToData = !!ed?.returnToDataModal;
      const favIdx = ed?.favId && !returnToData ? ed.favIdx : null;
      state.editing = null;
      if (typeof clearFoodSearch === 'function') clearFoodSearch('edit');
      else {
        const inp = $('#editFoodSearch');
        if (inp) { inp.value = ''; inp.setAttribute?.('aria-expanded', 'false'); }
        const box = $('#editFoodResults');
        if (box) { box.innerHTML = ''; box.classList.add('hidden'); }
        const empty = $('#editFoodEmpty');
        if (empty) { empty.textContent = ''; empty.classList.add('hidden'); }
      }
      if (returnToData) setTimeout(() => MODAL_OPENERS.dataModal('dataModal', { keepToast: true, tab: 'favs' }));
      else if (Number.isInteger(favIdx)) {
        setTimeout(() => {
          if (document.activeElement === document.body) {
            ($(`#favoritesList [data-idx="${favIdx}"]`) || $('#favoritesBar button'))?.focus?.();
          }
        });
      }
    }
  },
  /** `keepToast`: when returning to a dialog right after an action whose toast (e.g. Undo) must stay. */
  open(id, { keepToast = false, initialFocus = null } = {}) {
    modal.seq++;
    if (typeof cancelVoiceRecording === 'function' && state.voice?.status === 'recording') cancelVoiceRecording();
    if (typeof closeOpenFoodSearch === 'function') closeOpenFoodSearch();
    if (!keepToast) clearToasts();                              // a stale toast must not cover the dialog
    const el = $('#' + id); if (!el) return;
    if (!el.classList.contains('open')) {
      el.classList.add('open');
      scrollLock.lock();
      overlayBack.push(id);
    }
    syncBodyModalClass();
    dialogA11y.activate(el, { initialFocus });
  },
  close({ restoreFocus = true, fromBack = false } = {}) {
    modal.seq++;
    confirmTwice.reset();
    dirtyGuard.disarm();
    const open = $$('.modal.open');
    open.forEach(m => {
      dirtyGuard.clear(m.id);
      m.classList.remove('open');
      scrollLock.unlock();
      dialogA11y.deactivate(m, { restoreFocus });
      modal.onClose[m.id]?.();
    });
    syncBodyModalClass();
    if (!fromBack && open.length) overlayBack.popAll(open.length);
  },
  requestClose(id = null) {
    const open = $$('.modal.open');
    if (!open.length) return;
    const target = id ? open.find(m => m.id === id) : open.at(-1);
    if (!target || !dirtyGuard.canClose(target.id)) return;
    modal.close();
  },
  top: () => $$('.modal.open').at(-1)?.id || null,
  isOpen: id => !!$('#' + id)?.classList.contains('open')
};

/**
 * Two-click confirmation for destructive buttons (window.confirm() is silently
 * blocked inside sandboxed previews). The button's [data-i18n] label is swapped
 * for `armedKey` until a second click or the timeout.
 */
function confirmTwice(el, armedKey, onConfirm) {
  if (confirmTwice.armed === el) { confirmTwice.reset(); onConfirm(); return; }
  confirmTwice.reset();
  confirmTwice.armed = el;
  const label = $('[data-i18n]', el) || (el.dataset?.i18n ? el : null);
  if (label) label.textContent = t(armedKey);
  el.classList.add('ring-2', 'ring-rose-500', 'dark:ring-rose-400');
  confirmTwice.timer = setTimeout(confirmTwice.reset, CONFIG.ui.confirmWindowMs);
}
confirmTwice.armed = null;
confirmTwice.timer = null;
confirmTwice.reset = () => {
  const el = confirmTwice.armed;
  clearTimeout(confirmTwice.timer); confirmTwice.armed = null;
  if (!el) return;
  el.classList.remove('ring-2', 'ring-rose-500', 'dark:ring-rose-400');
  const label = $('[data-i18n]', el) || (el.dataset?.i18n ? el : null);
  if (label) label.textContent = t(label.dataset.i18n);
};

/**
 * Undo for meal/favorite changes. `track()` snapshots the records about to change;
 * after the change, `commit()` shows a toast whose Undo restores each record only if
 * it still looks exactly as this change left it (later edits are never overwritten).
 */
function undoable() {
  const sameJson = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  const before = { meals: new Map(), favs: new Map() };
  const read = { meals: () => db.meals(), favs: () => db.favs() };
  const save = { meals: list => db.saveMeals(list), favs: list => db.saveFavs(list) };
  return {
    track(kind, ids) {
      const list = read[kind]();
      ids.forEach(id => {
        if (before[kind].has(id)) return;
        const i = list.findIndex(x => x.id === id);
        before[kind].set(id, { value: list[i] ?? null, index: i });
      });
      return this;
    },
    commit(message, undoneMessage = null) {
      const after = Object.fromEntries(['meals', 'favs'].map(kind => [kind, new Map(read[kind]().map(x => [x.id, x]))]));
      toast(message, 'success', { label: t('undo'), run: () => {
        for (const kind of ['meals', 'favs']) {
          if (!before[kind].size) continue;
          let list = read[kind]();
          for (const [id, { value, index }] of before[kind]) {
            const now = list.find(x => x.id === id);
            if (!sameJson(now, after[kind].get(id))) continue;                  // changed again since: leave it
            list = list.filter(x => x.id !== id);
            if (value) list.splice(Math.min(Math.max(index, 0), list.length), 0, value);
          }
          save[kind](list);
        }
        renderAll();
        if (typeof renderFavManage === 'function' && modal.isOpen('dataModal')) renderFavManage();
        toast(undoneMessage || t('undone'));
      } });
    }
  };
}

const setStatus = (el, cls, html) => { el.className = `text-xs flex items-center gap-1.5 font-bold ${cls}`; el.innerHTML = html; };

/** Shows a completion note in the tab title while the page is in the background. */
const tabTitle = {
  base: document.title,
  setBase(title) {
    tabTitle.base = title;
    if (!document.hidden) document.title = title;
  },
  notify(text) { if (document.hidden) document.title = `${text} · NutriLens AI`; },
  reset() { document.title = tabTitle.base; }
};
