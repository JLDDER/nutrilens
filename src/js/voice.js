'use strict';
/* =====================================================================
 * NutriLens AI — Voice-to-Log (Gemini native audio + Web Speech fallback)
 * ===================================================================== */

/* 10.3b Voice-to-Log (Gemini native audio on standard build, SpeechRecognition fallback) */
const VOICE_MIME_CANDIDATES = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'];
function speechRecognitionCtor() {
  return globalThis.SpeechRecognition || globalThis.webkitSpeechRecognition
    || globalThis.window?.SpeechRecognition || globalThis.window?.webkitSpeechRecognition || null;
}
function voiceSupport() {
  if (!IS_CLAUDE && typeof MediaRecorder !== 'undefined' && typeof navigator !== 'undefined'
    && typeof navigator.mediaDevices?.getUserMedia === 'function') {
    return 'gemini-audio';
  }
  return speechRecognitionCtor() ? 'speech' : 'none';
}
function pickAudioMimeType() {
  if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') return '';
  return VOICE_MIME_CANDIDATES.find(m => { try { return MediaRecorder.isTypeSupported(m); } catch { return false; } }) || '';
}
function blobToBase64(blob) {
  if (typeof FileReader !== 'undefined') {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const res = String(reader.result || '');
        const idx = res.indexOf(',');
        resolve(idx >= 0 ? res.slice(idx + 1) : res);
      };
      reader.onerror = () => reject(reader.error || new Error(t('voiceError')));
      reader.readAsDataURL(blob);
    });
  }
  return blob.arrayBuffer().then(buf => {
    const bytes = new Uint8Array(buf);
    let bin = '';
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin);
  });
}
function appendMealNote(text) {
  const clean = cleanText(text, 300);
  if (!clean) return false;
  const inp = $('#mealNoteInput');
  if (!inp) return false;
  const prev = String(inp.value || '').trim();
  const sep = lang === 'zh' ? '；' : '; ';
  inp.value = prev ? `${prev}${sep}${clean}` : clean;
  // Avoid popping up the mobile virtual keyboard over the Analyze button after voice completes.
  const isTouchOnly = typeof matchMedia === 'function' && matchMedia('(hover: none) and (pointer: coarse)').matches;
  if (!isTouchOnly) inp.focus?.();
  return true;
}
function stopVoiceStream(stream) {
  try { stream?.getTracks?.().forEach(track => { try { track.stop(); } catch { /* ignore */ } }); } catch { /* ignore */ }
}

const voiceCtrl = {
  gen: 0, starting: false, stream: null, recorder: null, recognition: null,
  chunks: [], totalBytes: 0, overSize: false, aborted: false,
  tickTimer: null, maxTimer: null, abortCtrl: null, mimeType: ''
};
function clearVoiceTimers() {
  clearInterval(voiceCtrl.tickTimer); voiceCtrl.tickTimer = null;
  clearTimeout(voiceCtrl.maxTimer); voiceCtrl.maxTimer = null;
}
function releaseVoiceStream() {
  stopVoiceStream(voiceCtrl.stream);
  voiceCtrl.stream = null;
}
function setVoiceStatus(status, startedAt = 0) {
  state.voice = { status, startedAt };
  renderVoiceButton();
}
function cancelVoiceRecording({ keepTranscribing = false } = {}) {
  if (keepTranscribing && state.voice.status === 'transcribing') return;
  voiceCtrl.gen++;
  voiceCtrl.starting = false;
  voiceCtrl.aborted = true;
  clearVoiceTimers();
  if (voiceCtrl.abortCtrl) { voiceCtrl.abortCtrl.abort('USER'); voiceCtrl.abortCtrl = null; }
  if (voiceCtrl.recorder) {
    const rec = voiceCtrl.recorder;
    voiceCtrl.recorder = null;
    try { if (rec.state !== 'inactive') rec.stop(); } catch { /* ignore */ }
  }
  if (voiceCtrl.recognition) {
    const rec = voiceCtrl.recognition;
    voiceCtrl.recognition = null;
    try { rec.abort?.(); } catch { /* ignore */ }
  }
  releaseVoiceStream();
  voiceCtrl.chunks = [];
  voiceCtrl.totalBytes = 0;
  setVoiceStatus('idle');
}
function stopVoiceRecording() {
  clearVoiceTimers();
  if (voiceCtrl.recorder) {
    try {
      if (voiceCtrl.recorder.state !== 'inactive') voiceCtrl.recorder.stop();
      else releaseVoiceStream();
    } catch {
      releaseVoiceStream();
      voiceCtrl.recorder = null;
      setVoiceStatus('idle');
    }
    return;
  }
  if (voiceCtrl.recognition) {
    try { voiceCtrl.recognition.stop(); } catch { voiceCtrl.recognition = null; setVoiceStatus('idle'); }
  }
}
async function finishGeminiVoice(chunks, mimeType, overSize, gen) {
  const blob = new Blob(chunks, { type: mimeType || 'audio/webm' });
  if (overSize || blob.size > CONFIG.voice.maxBytes) {
    setVoiceStatus('idle');
    toast(t('voiceTooLarge'), 'error');
    return;
  }
  if (!(blob.size > 0)) {
    setVoiceStatus('idle');
    toast(t('voiceEmpty'), 'error');
    return;
  }
  const ctrl = new AbortController();
  voiceCtrl.abortCtrl = ctrl;
  setVoiceStatus('transcribing');
  try {
    const base64 = await blobToBase64(blob);
    if (gen !== voiceCtrl.gen || ctrl.signal.aborted) return;
    const transcript = await ai.transcribeMealAudio(base64, blob.type || mimeType, ctrl.signal);
    if (gen !== voiceCtrl.gen || ctrl.signal.aborted) return;
    if (appendMealNote(transcript)) toast(t('voiceDone'));
  } catch (err) {
    if (gen === voiceCtrl.gen && err?.name !== 'AbortError' && !ctrl.signal.aborted) toast(friendlyError(err), 'error');
  } finally {
    if (gen === voiceCtrl.gen) releaseVoiceStream();
    if (voiceCtrl.abortCtrl === ctrl) voiceCtrl.abortCtrl = null;
    if (gen === voiceCtrl.gen) setVoiceStatus('idle');
  }
}
function bindGeminiRecorderEvents(rec, gen) {
  rec.ondataavailable = e => {
    if (gen !== voiceCtrl.gen) return;
    if (!e?.data || !(e.data.size > 0)) return;
    voiceCtrl.chunks.push(e.data);
    voiceCtrl.totalBytes += e.data.size;
    if (voiceCtrl.totalBytes > CONFIG.voice.maxBytes) { voiceCtrl.overSize = true; stopVoiceRecording(); }
  };
  rec.onerror = () => {
    if (gen !== voiceCtrl.gen) return;
    voiceCtrl.aborted = true; clearVoiceTimers(); releaseVoiceStream();
    voiceCtrl.recorder = null; setVoiceStatus('idle'); toast(t('voiceError'), 'error');
  };
  rec.onstop = () => {
    if (gen !== voiceCtrl.gen) return;
    clearVoiceTimers(); releaseVoiceStream();
    const chunks = voiceCtrl.chunks, overSize = voiceCtrl.overSize, aborted = voiceCtrl.aborted;
    const chunkType = chunks.find(c => c && c.type)?.type || '';
    const actualMime = chunkType || rec.mimeType || voiceCtrl.mimeType || 'audio/webm';
    voiceCtrl.recorder = null; voiceCtrl.chunks = []; voiceCtrl.totalBytes = 0;
    if (aborted) { setVoiceStatus('idle'); return; }
    finishGeminiVoice(chunks, actualMime, overSize, gen);
  };
}
function armVoiceTimers() {
  voiceCtrl.tickTimer = setInterval(renderVoiceButton, 500);
  voiceCtrl.maxTimer = setTimeout(() => {
    if (state.voice.status === 'recording') stopVoiceRecording();
  }, CONFIG.voice.maxSeconds * 1000);
}
async function startGeminiVoice() {
  if (IS_CLAUDE || typeof ai?.transcribeMealAudio !== 'function') return;
  if (isOffline()) { toast(t('voiceOffline'), 'error'); return; }
  if (!db.apiKey()) { toast(t('voiceNeedKey'), 'error'); MODAL_OPENERS.apiModal('apiModal', { keepToast: true }); return; }
  const gen = ++voiceCtrl.gen;
  Object.assign(voiceCtrl, { starting: true, aborted: false, overSize: false, chunks: [], totalBytes: 0 });
  renderVoiceButton();
  let stream = null;
  try {
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    } catch (cErr) {
      if (cErr?.name === 'NotAllowedError' || cErr?.name === 'PermissionDeniedError' || cErr?.name === 'SecurityError') throw cErr;
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    }
    if (gen !== voiceCtrl.gen) { stopVoiceStream(stream); return; }
    voiceCtrl.stream = stream;
    const mimeType = pickAudioMimeType();
    const rec = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
    voiceCtrl.recorder = rec;
    voiceCtrl.mimeType = rec.mimeType || mimeType || '';
    bindGeminiRecorderEvents(rec, gen);
    setVoiceStatus('recording', Date.now());
    armVoiceTimers();
    // Safari MP4 MediaRecorder clips can corrupt under 1s timeslices; record continuously for MP4.
    if (/^audio\/mp4\b/i.test(voiceCtrl.mimeType)) rec.start();
    else rec.start(1000);
  } catch (err) {
    stopVoiceStream(stream);
    if (gen !== voiceCtrl.gen) return;
    clearVoiceTimers(); releaseVoiceStream();
    voiceCtrl.recorder = null; setVoiceStatus('idle');
    const denied = err?.name === 'NotAllowedError' || err?.name === 'PermissionDeniedError' || err?.name === 'SecurityError';
    toast(t(denied ? 'voiceDenied' : 'voiceError'), 'error');
  } finally {
    if (gen === voiceCtrl.gen) { voiceCtrl.starting = false; renderVoiceButton(); }
  }
}
function startSpeechVoice() {
  const Ctor = speechRecognitionCtor(); if (!Ctor) return;
  const gen = ++voiceCtrl.gen;
  const rec = new Ctor();
  rec.lang = lang === 'en' ? 'en-US' : 'zh-TW';
  rec.interimResults = false;
  rec.continuous = false;
  rec.maxAlternatives = 1;
  voiceCtrl.recognition = rec;
  rec.onresult = e => {
    if (gen !== voiceCtrl.gen) return;
    const text = Array.from(e?.results || []).map(r => r?.[0]?.transcript || '').join(' ').trim();
    if (appendMealNote(text)) toast(t('voiceDone'));
    else toast(t('voiceEmpty'), 'error');
  };
  rec.onerror = e => {
    if (gen !== voiceCtrl.gen) return;
    const code = e?.error || '';
    if (code === 'not-allowed' || code === 'service-not-allowed') toast(t('voiceDenied'), 'error');
    else if (code === 'no-speech') toast(t('voiceEmpty'), 'error');
    else if (code !== 'aborted') toast(t('voiceError'), 'error');
  };
  rec.onend = () => {
    if (voiceCtrl.recognition === rec) voiceCtrl.recognition = null;
    if (gen !== voiceCtrl.gen) return;
    clearVoiceTimers();
    setVoiceStatus('idle');
  };
  try {
    setVoiceStatus('recording', Date.now());
    armVoiceTimers();
    rec.start();
  } catch {
    clearVoiceTimers(); voiceCtrl.recognition = null; setVoiceStatus('idle'); toast(t('voiceError'), 'error');
  }
}
function toggleVoiceInput() {
  if (state.voice.status === 'transcribing') { cancelVoiceRecording(); toast(t('voiceCancelled')); return; }
  if (voiceCtrl.starting) return;
  if (state.voice.status === 'recording') { stopVoiceRecording(); return; }
  const mode = voiceSupport();
  if (mode === 'none') { renderVoiceButton(); toast(t('voiceUnsupported'), 'error'); return; }
  if (mode === 'gemini-audio') startGeminiVoice();
  else startSpeechVoice();
}
ACTIONS['toggle-voice'] = toggleVoiceInput;
