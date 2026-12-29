'use strict';
/* =====================================================================
 * NutriLens AI — Gemini / Claude clients, tier routing & AI pipelines
 * ===================================================================== */

/* ── 6. Gemini service ──────────────────────────────────────────────── */

/** Picks the highest-version stable non-lite >= 3.x Flash model from a model catalog; falls back to defaultModel. Pure. */
function pickLatestFreeFlash(models = []) {
  const pattern = CONFIG.gemini.autoRoutes.freeFlashPattern;
  const list = Array.isArray(models) ? models : [];
  const candidates = [];
  for (const entry of list) {
    const rawId = typeof entry === 'string' ? entry : entry?.id || entry?.name || '';
    const id = String(rawId).trim().replace(/^models\//i, '');
    if (/preview|exp|lite|live|tts|image/i.test(id)) continue;
    const m = id.match(pattern);
    if (!m) continue;
    const [major, minor = 0] = m[1].split('.').map(Number);
    if (!Number.isFinite(major) || major < 3) continue;
    candidates.push({ id, major, minor: Number.isFinite(minor) ? minor : 0 });
  }
  candidates.sort((a, b) => (b.major - a.major) || (b.minor - a.minor));
  return candidates[0]?.id || CONFIG.gemini.defaultModel;
}

/** True for strictly paid-only Gemini models (no free tier: 4-neon, 4-carbon, 4-argon, 3.1-pro). Pure. */
const isPaidOnlyModel = model => {
  const id = String(model || '').trim();
  return id === CONFIG.gemini.autoRoutes.probeModel
    || /^gemini-4-(?:neon|carbon|argon)\b/i.test(id)
    || /^gemini-3\.1-pro\b/i.test(id);
};

/** True when an API error signals a free-tier / non-billing key calling a paid-only model. Pure. */
function isPaidOnlyQuotaError(err) {
  if (!err) return false;
  const text = `${err.message || ''} ${err.details ? JSON.stringify(err.details) : ''}`;
  if (err.status === 429) return /limit:\s*0|free[_ -]?tier/i.test(text);
  if (err.status === 403) return !/API_KEY_INVALID|API key not valid/i.test(text);
  if (err.status === 400) return /billing|paid|free[_ -]?tier/i.test(text);
  return false;
}

/** Safe per-model timeout: Gemini 4 models need 120 s for thinking and Google Search instead of 30 s. Pure. */
function modelTimeoutFor(model) {
  const id = String(model || '').trim();
  const { paidWithLabel, paidNoLabel } = CONFIG.gemini.autoRoutes;
  if (isPaidOnlyModel(id) || /^gemini-4/i.test(id)) {
    return Math.max(paidWithLabel.timeoutMs, paidNoLabel.timeoutMs);
  }
  return CONFIG.gemini.modelTimeoutMs;
}

/**
 * Resolves model, thinkingLevel, per-model timeoutMs and backup chain for one analysis job.
 * Auto-routing applies ONLY when STORAGE_KEYS.model is empty/'auto' and !isClaude; a user-pinned model is never overridden.
 * Pure when all options are passed.
 */
function resolveAnalysisRoute({ setting, tier, freeFlash, hasNutritionLabel = false, isClaude = IS_CLAUDE } = {}) {
  const effSetting = setting ?? db.modelSetting();
  if (isClaude) {
    return { model: claudeAI.validModel(effSetting), thinkingLevel: null, timeoutMs: null, auto: false, routeKind: 'claude', backups: [] };
  }
  const freeModel = typeof freeFlash === 'string' && MODEL_ID_RE.test(freeFlash) ? freeFlash : CONFIG.gemini.defaultModel;
  if (effSetting && effSetting !== AUTO_MODEL) {
    const pinned = normalizeModel(effSetting);
    return { model: pinned, thinkingLevel: null, timeoutMs: modelTimeoutFor(pinned), auto: false, routeKind: 'pinned',
      freeModel, backups: CONFIG.gemini.backupModels };
  }
  const freeBackups = [...new Set([freeModel, CONFIG.gemini.defaultModel, ...CONFIG.gemini.backupModels])];
  const routes = CONFIG.gemini.autoRoutes;
  if (tier === 'paid') {
    const pick = hasNutritionLabel ? routes.paidWithLabel : routes.paidNoLabel;
    return {
      model: pick.model, thinkingLevel: pick.thinkingLevel, timeoutMs: pick.timeoutMs, auto: true,
      routeKind: hasNutritionLabel ? 'paidWithLabel' : 'paidNoLabel', freeModel,
      backups: freeBackups.filter(m => m !== pick.model)
    };
  }
  if (hasNutritionLabel) {
    return {
      model: freeModel, thinkingLevel: routes.freeWithLabel.thinkingLevel, timeoutMs: routes.freeWithLabel.timeoutMs,
      auto: true, routeKind: 'freeWithLabel', freeModel, backups: freeBackups.filter(m => m !== freeModel)
    };
  }
  const pick = routes.freeNoLabel;
  return {
    model: pick.model, thinkingLevel: pick.thinkingLevel, timeoutMs: pick.timeoutMs, auto: true,
    routeKind: 'freeNoLabel', freeModel, backups: freeBackups.filter(m => m !== pick.model)
  };
}

/** Routes meal suggestions to gemini-3.5-flash-lite (low) in Auto mode for both free & paid keys; preserves pinned/Claude. Pure. */
function resolveSuggestRoute(route) {
  if (IS_CLAUDE || !route || route.routeKind === 'claude' || route.routeKind === 'pinned') return route;
  const cfg = CONFIG.gemini.autoRoutes.suggest;
  const freeModel = route.freeModel || CONFIG.gemini.defaultModel;
  const backups = [...new Set(['gemini-3.1-flash-lite', freeModel, CONFIG.gemini.defaultModel, ...CONFIG.gemini.backupModels])]
    .filter(m => m !== cfg.model);
  return {
    ...route, model: cfg.model, thinkingLevel: cfg.thinkingLevel, timeoutMs: cfg.timeoutMs,
    auto: true, routeKind: 'suggestAuto', freeModel, backups
  };
}

const UNKNOWN_TIER_TTL_MS = 5 * 60_000;

/** Returns cached paid/free tier for `key` if available, else probes gemini-4-neon once. */
async function ensureKeyTier(key, { models = null, force = false, signal = null } = {}) {
  if (IS_CLAUDE || !key) return { hash: '', tier: 'unknown', freeFlash: CONFIG.gemini.defaultModel, checkedAt: Date.now() };
  const freeFlash = Array.isArray(models) && models.length ? pickLatestFreeFlash(models) : undefined;
  const cached = keyTierCache.get(key);
  const freshUnknown = cached?.tier === 'unknown' && cached.checkedAt > 0 && (Date.now() - cached.checkedAt) < UNKNOWN_TIER_TTL_MS;
  if (!force && cached && (cached.tier === 'paid' || cached.tier === 'free' || freshUnknown)) {
    if (freeFlash && freeFlash !== cached.freeFlash) return keyTierCache.set(key, { tier: cached.tier, freeFlash, checkedAt: cached.checkedAt });
    return cached;
  }
  return gemini.probePaidTier(key, { models, signal });
}

/** True when routing should use the faster label-focused route (all photos are labels, or legacy global flag). Pure. */
function isLabelOnlyRoute(job) {
  if (!job?.hasNutritionLabel) return false;
  if (Array.isArray(job.labelFlags) && job.labelFlags.length > 0) return job.labelFlags.every(Boolean);
  return true;
}

/** Resolves the route for an analysis job, lazily probing the key tier once when in Auto mode. */
async function resolveJobRoute(apiKey, job, { signal = null } = {}) {
  if (IS_CLAUDE) return resolveAnalysisRoute({ setting: db.model(), isClaude: true });
  const hasLabel = isLabelOnlyRoute(job);
  if (!apiKey) return resolveAnalysisRoute({ setting: db.model(), hasNutritionLabel: hasLabel });
  const setting = db.modelSetting();
  if (setting !== AUTO_MODEL) {
    const cached = keyTierCache.get(apiKey);
    return resolveAnalysisRoute({ setting, tier: cached?.tier, freeFlash: cached?.freeFlash, hasNutritionLabel: hasLabel });
  }
  const tierInfo = await ensureKeyTier(apiKey, { signal });
  return resolveAnalysisRoute({ setting: AUTO_MODEL, tier: tierInfo.tier, freeFlash: tierInfo.freeFlash, hasNutritionLabel: hasLabel });
}

const dataUrlToPart = url => {
  const [meta, data] = url.split(',');
  return { inline_data: { mime_type: meta.match(/:(.*?);/)?.[1] || 'image/jpeg', data } };
};

/**
 * Builds interleaved [slot label text, inline_data] parts for meal photos using original slot indices (0/1/2).
 * When `labelFlags` (boolean[]) is passed, ULTRA_HIGH mediaResolution is attached ONLY to photos flagged true.
 * Attaches Gemini-only per-part mediaResolution (ULTRA_HIGH) on eligible Gemini 3/4 models; never on Claude. Pure.
 */
function buildImageParts(images = [], slots = null, opts = {}) {
  const rawImgs = Array.isArray(images) ? images : [];
  const rawFlags = Array.isArray(opts.labelFlags) && opts.labelFlags.length === rawImgs.length ? opts.labelFlags : null;
  const entries = rawImgs
    .map((url, i) => ({
      url,
      slot: Array.isArray(slots) && Number.isInteger(slots[i]) ? slots[i] : i,
      isLabel: rawFlags ? Boolean(rawFlags[i]) : null
    }))
    .filter(e => Boolean(e.url));
  if (!entries.length) return [];
  const { model = '', hasNutritionLabel = false, useUltraHigh = true, isClaude = IS_CLAUDE } = opts;
  const allowMediaRes = !isClaude && useUltraHigh !== false && CONFIG.gemini.mediaResModelsRe.test(String(model || ''));
  const parts = [];
  entries.forEach(({ url, slot, isLabel }, k) => {
    const label = isLabel === true
      ? `[Photo ${k + 1} — Nutrition facts label]`
      : isLabel === false
        ? (slot === 0 ? `[Photo ${k + 1} — Top-down view]`
          : slot === 1 ? `[Photo ${k + 1} — ~45° side view for thickness/height]` : `[Photo ${k + 1} — Additional angle]`)
        : slot === 0
          ? (hasNutritionLabel && entries.length === 1 ? '[Photo 1 — Meal / Nutrition facts label]' : `[Photo ${k + 1} — Top-down view]`)
          : slot === 1 ? `[Photo ${k + 1} — ~45° side view for thickness/height]`
          : slot === 2 ? `[Photo ${k + 1} — Scale reference / Nutrition facts label]`
          : `[Photo ${k + 1}]`;
    parts.push({ text: label });
    const imgPart = dataUrlToPart(url);
    const wantUltra = isLabel !== null ? isLabel : (hasNutritionLabel || slot === CONFIG.image.labelSlot);
    if (allowMediaRes && wantUltra) {
      imgPart.mediaResolution = { level: CONFIG.image.labelMediaResolution };
    }
    parts.push(imgPart);
  });
  return parts;
}

/** Strips per-part mediaResolution from a parts array (used for non-3/4 models and HTTP 400 fallback). Pure. */
const stripMediaResolution = parts => (Array.isArray(parts) ? parts : []).map(p => {
  if (!p || !p.mediaResolution) return p;
  const { mediaResolution: _drop, ...rest } = p;
  return rest;
});

/**
 * Thinking settings to try, in order. Default "dynamic thinking" adds tens of
 * seconds, so request a bounded level (or the routed overrideLevel for Gemini 4):
 *  - 2.5 family uses thinkingBudget (2.5 Pro cannot go below 128);
 *  - 4.x / 3.8 / Pro use thinkingLevel ('low' | 'medium' | 'high' | 'xhigh'; NEVER 'minimal' or thinkingBudget);
 *  - other 3.x models default to 'minimal' then 'low'.
 * If a setting is rejected with 400, the next entry is tried; `null` = omit thinkingConfig.
 */
function thinkingAttemptsFor(model, overrideLevel = null) {
  const level = typeof overrideLevel === 'string' && ['low', 'medium', 'high', 'xhigh'].includes(overrideLevel) ? overrideLevel : null;
  if (/gemini-2\.5-pro/.test(model)) return [{ thinkingBudget: 128 }, null];
  if (/gemini-2\.5/.test(model)) return [{ thinkingBudget: 0 }, null];
  if (/gemini-4|gemini-3\.8|gemini-3(\.1)?-pro/.test(model)) {
    const primary = { thinkingLevel: level || 'low' };
    return primary.thinkingLevel !== 'low' ? [primary, { thinkingLevel: 'low' }, null] : [primary, null];
  }
  if (/gemini-3/.test(model)) {
    if (!level) return [{ thinkingLevel: 'minimal' }, { thinkingLevel: 'low' }, null];
    return level !== 'low' ? [{ thinkingLevel: level }, { thinkingLevel: 'low' }, null] : [{ thinkingLevel: 'low' }, null];
  }
  return [null];
}

/** Minimum-'low' thinking floor shared by standard, precise and weight tasks so 3.x Flash/Flash-Lite never drops to 'minimal'. Pure. */
function thinkingAttemptsMinLow(model, overrideLevel) {
  const a = thinkingAttemptsFor(model, overrideLevel);
  return a[0]?.thinkingLevel === 'minimal' ? a.slice(1) : a;
}

/** Errors that switching models cannot fix: bad request (400) and key problems (401/403).
 *  Only these stop the fallback chain; 404 (unknown model), 429 and 5xx move on to a backup. */
const isRetryableError = err => ![400, 401, 403].includes(err.status);

/** True ONLY when an HTTP 400/403/429 explicitly indicates Google Search tool unavailability/entitlement/conflict.
 *  Transient RPM 429 bursts return false so Google Search is never disabled for 12 hours on a routine rate limit. Pure. */
function isSearchError(status, err) {
  const text = `${err?.message || ''} ${err?.details ? JSON.stringify(err.details) : ''}`;
  if (status === 400) return /search|tool|ground|response_schema|mime_type|unsupported/i.test(text);
  if (status === 403) return !/API_KEY_INVALID|API key not valid/i.test(text);
  if (status === 429) return /search|tool|ground|limit:\s*0|free[_ -]?tier/i.test(text);
  return false;
}

async function apiError(res) {
  const body = await res.json().catch(() => ({}));
  const err = new Error(body.error?.message || `API Error (${res.status})`);
  err.status = res.status; err.details = body.error?.details;
  return err;
}

const MAX_PARSED_ITEMS = 40;
function cleanParsedItems(items) {
  if (!Array.isArray(items)) return [];
  return items.filter(it => it && typeof it === 'object' && !Array.isArray(it)).slice(0, MAX_PARSED_ITEMS);
}

/** Parses a generateContent response into { name, reasoning, items: FoodItem[] }. Pure; throws on unusable output. */
function parseNutritionResponse(data) {
  const { parsed, chars } = parseJsonText(data);
  const rawItems = cleanParsedItems(parsed?.items);
  if (!rawItems.length) throw new Error(t('emptyResult'));
  return { name: parsed.name, reasoning: parsed.reasoning, rawItems, items: rawItems.map(per100gToAbsolute), responseChars: chars };
}

/** What one generateContent call asks for and how its answer is read. */
const NUTRITION_TASK = {
  get schema() { return NUTRITION_SCHEMA; },
  search: true,
  thinking: thinkingAttemptsMinLow,
  parse: parseNutritionResponse,
  summarize: result => ({
    responseChars: result.responseChars,
    items: result.rawItems.map(i => ({ n: i.name, w: i.weight, p100: i.proteinPer100g, c100: i.carbsPer100g, f100: i.fatPer100g })),
    totalKcal: Math.round(sumNutrients(result.items).cal)
  })
};

/** Whether to offer Google Search to the model: off for CONFIG.gemini.searchOffHours per API key hash.
 *  Stored as JSON { hash, until } (backward-compatibly reads legacy numeric timestamp strings). */
const webSearch = {
  available(key = db.apiKey()) {
    const raw = store.str(STORAGE_KEYS.searchOff);
    if (!raw) return true;
    const now = Date.now();
    if (/^\d+$/.test(raw.trim())) return !(Number(raw) > now);
    try {
      const parsed = JSON.parse(raw);
      const until = Number(parsed?.until);
      if (!(until > now)) return true;
      const savedHash = typeof parsed?.hash === 'string' ? parsed.hash : '';
      const curHash = keyHash(key);
      if (savedHash && curHash && savedHash !== curHash) return true;
      return false;
    } catch { return true; }
  },
  turnOff(key = db.apiKey()) {
    store.setStr(STORAGE_KEYS.searchOff, JSON.stringify({ hash: keyHash(key), until: Date.now() + CONFIG.gemini.searchOffHours * 3600_000 }));
  },
  reset() { store.del(STORAGE_KEYS.searchOff); }
};

/** Purely reorders a fallback queue: healthy models first in original priority, cooled models at tail by earliest expiry. */
function orderQueueWithCooldown(queue, cooled = {}, now = Date.now()) {
  const healthy = [], delayed = [];
  for (const m of queue) {
    const until = Number(cooled?.[m]) || 0;
    if (until > now) delayed.push({ m, until });
    else healthy.push(m);
  }
  delayed.sort((a, b) => a.until - b.until);
  return { ordered: [...healthy, ...delayed.map(x => x.m)], skipped: delayed.map(x => x.m) };
}

/** Cooldown duration (ms) for a busy/quota error, or 0 when the error must not cool down the model. Pure. */
function cooldownMsForError(err) {
  if (!err || err.bgInterrupted) return 0;
  const cd = CONFIG.gemini.cooldown;
  if (err.status === 429) {
    const text = `${err.message || ''} ${err.details ? JSON.stringify(err.details) : ''}`;
    return /PerDay|per[_ ]?day|daily/i.test(text) ? cd.dailyQuotaMs : cd.quotaMs;
  }
  if (err.status === 'timeout' || (typeof err.status === 'number' && err.status >= 500)) return cd.busyMs;
  return 0;
}

/** Per-API-key short-term model circuit breaker ({ hash, until: { [model]: epochMs } }) in STORAGE_KEYS.modelCooldown. */
const modelCooldown = {
  get(key = db.apiKey(), now = Date.now()) {
    if (IS_CLAUDE) return {};
    const hash = keyHash(key);
    if (!hash) return {};
    const raw = store.get(STORAGE_KEYS.modelCooldown, null);
    if (!raw || raw.hash !== hash || !raw.until || typeof raw.until !== 'object') return {};
    const active = {};
    for (const [m, ts] of Object.entries(raw.until)) {
      if (Number(ts) > now) active[m] = Number(ts);
    }
    return active;
  },
  trip(key, model, err, now = Date.now()) {
    if (IS_CLAUDE || !model) return 0;
    const ms = cooldownMsForError(err), hash = keyHash(key);
    if (!(ms > 0) || !hash) return 0;
    const active = this.get(key, now);
    active[model] = Math.max(active[model] || 0, now + ms);
    store.set(STORAGE_KEYS.modelCooldown, { hash, until: active });
    return ms;
  },
  clearModel(key, model, now = Date.now()) {
    if (IS_CLAUDE || !model) return;
    const hash = keyHash(key);
    if (!hash) return;
    const active = this.get(key, now);
    if (!(model in active)) return;
    delete active[model];
    if (Object.keys(active).length) store.set(STORAGE_KEYS.modelCooldown, { hash, until: active });
    else store.del(STORAGE_KEYS.modelCooldown);
  },
  reset() { store.del(STORAGE_KEYS.modelCooldown); }
};

/** Tracks whether the page became hidden during one request so OS background socket drops never trip cooldowns. */
function watchHidden() {
  const doc = typeof document !== 'undefined' ? document : null;
  let hidden = doc?.visibilityState === 'hidden';
  const onVis = () => { if (doc?.visibilityState === 'hidden') hidden = true; };
  doc?.addEventListener?.('visibilitychange', onVis);
  return {
    wasHidden: () => hidden || doc?.visibilityState === 'hidden',
    isHiddenNow: () => doc?.visibilityState === 'hidden',
    stop: () => doc?.removeEventListener?.('visibilitychange', onVis)
  };
}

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

/** The JSON value in a reply: the whole reply, else any Markdown fence, else balanced JSON object, else first { to last }. */
function extractJsonText(text) {
  const s = String(text || '').trim();
  const ok = x => { try { JSON.parse(x); return true; } catch { return false; } };
  if (ok(s)) return s;
  for (const m of s.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)) {
    const inner = m[1].trim();
    if (ok(inner)) return inner;
  }
  const a = s.indexOf('{'), b = s.lastIndexOf('}');
  if (a >= 0 && b > a) {
    const slice = s.slice(a, b + 1);
    if (ok(slice)) return slice;
    // Prose may include stray `{…}` before the real JSON payload: try from later `{` positions.
    for (let pos = s.indexOf('{', a + 1); pos >= 0 && pos < b; pos = s.indexOf('{', pos + 1)) {
      const cand = s.slice(pos, b + 1);
      if (ok(cand)) return cand;
    }
    return slice;
  }
  return s;
}

const dataPartToBlob = ({ mime_type: type, data }) => {
  const bin = atob(data), bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type });
};

/**
 * The Claude build's AI (IS_CLAUDE): the same prompts, tasks and parsing as Gemini, sent through the artifact runtime's
 * `sample` on the viewer's own Claude account. `sample` has no system prompt or response schema, so the rules, the
 * per-request text and the JSON Schema go in one prompt, with the photos attached. Answers are never replayed from
 * the runtime's cache: the two weight re-estimates send the same input and must stay independent.
 */
const claudeAI = {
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

const gemini = {
  /**
   * Sends the key in the x-goog-api-key header so it stays out of URLs. If the
   * browser itself fails the request quickly (preflight blocked, CSP, offline),
   * retries once with ?key=. Returns { res, transport } for diagnostics.
   */
  async request(url, key, init = {}) {
    if (init.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const startedAt = Date.now();
    try {
      const res = await fetch(url, { ...init, headers: { ...(init.headers || {}), 'x-goog-api-key': key } });
      return { res, transport: 'header' };
    } catch (headerErr) {
      if (init.signal?.aborted || headerErr?.name === 'AbortError') {
        throw headerErr?.name === 'AbortError' ? headerErr : new DOMException('Aborted', 'AbortError');
      }
      if (Date.now() - startedAt > CONFIG.gemini.stallMs) throw new Error(t('netStall'));
      try {
        const res = await fetch(`${url}${url.includes('?') ? '&' : '?'}key=${encodeURIComponent(key)}`, init);
        return { res, transport: 'query(fallback)' };
      } catch (queryErr) {
        if (init.signal?.aborted || queryErr?.name === 'AbortError') {
          throw queryErr?.name === 'AbortError' ? queryErr : new DOMException('Aborted', 'AbortError');
        }
        throw new Error(t('netBlocked'));
      }
    }
  },

  async listModels(key) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), CONFIG.gemini.listModelsTimeoutMs);
    try {
      const { res } = await this.request(`${CONFIG.gemini.apiBase}/models?pageSize=200`, key, { signal: ctrl.signal });
      if (!res.ok) throw await apiError(res);
      const data = await res.json();
      return (data.models || [])
        .filter(m => m.supportedGenerationMethods?.includes('generateContent'))
        .map(m => ({ id: normalizeModel(m.name), displayName: m.displayName }))
        .filter(m => m.id.startsWith('gemini') && !/embedding|aqa/.test(m.id));
    } catch (err) {
      if (ctrl.signal.aborted) throw new DOMException(t('netStall'), 'AbortError');
      throw err;
    } finally { clearTimeout(timer); }
  },

  /**
   * Minimal paid-tier probe against paid-only gemini-4-neon (maxOutputTokens: 1, thinkingLevel: 'low', 10 s timeout).
   * Maps 200 -> 'paid' (unless x-gemini-service-tier is 'free'), 429 limit:0/free_tier or 403/400 billing -> 'free',
   * and 503/network/general-429 -> 'unknown'. Caches per key SHA-256 prefix in STORAGE_KEYS.keyTier.
   */
  async probePaidTier(key, { models = null, signal = null } = {}) {
    const cleanKey = String(key ?? '').trim();
    const freeFlash = Array.isArray(models) && models.length ? pickLatestFreeFlash(models) : undefined;
    if (IS_CLAUDE || !cleanKey) {
      return { hash: '', tier: 'unknown', freeFlash: freeFlash || CONFIG.gemini.defaultModel, serviceTier: null, checkedAt: Date.now() };
    }
    const probeModel = CONFIG.gemini.autoRoutes.probeModel;
    const url = `${CONFIG.gemini.apiBase}/models/${encodeURIComponent(probeModel)}:generateContent`;
    const ctrl = new AbortController();
    const forward = () => ctrl.abort(signal.reason);
    if (signal?.aborted) forward();
    else signal?.addEventListener('abort', forward, { once: true });
    const timer = setTimeout(() => ctrl.abort('PROBE_TIMEOUT'), CONFIG.gemini.probeTimeoutMs);
    let tier = 'unknown', serviceTier = null;
    try {
      const body = {
        contents: [{ role: 'user', parts: [{ text: '1' }] }],
        generationConfig: { maxOutputTokens: 1, thinkingConfig: { thinkingLevel: 'low' } }
      };
      const { res } = await this.request(url, cleanKey, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: ctrl.signal, body: JSON.stringify(body)
      });
      serviceTier = res.headers?.get?.('x-gemini-service-tier') || null;
      if (res.ok) {
        tier = String(serviceTier || '').trim().toLowerCase() === 'free' ? 'free' : 'paid';
      } else {
        const err = await apiError(res);
        tier = isPaidOnlyQuotaError(err) ? 'free' : 'unknown';
      }
    } catch (e) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      tier = 'unknown';
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', forward);
    }
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const saved = keyTierCache.set(cleanKey, { tier, freeFlash });
    return { ...saved, serviceTier };
  },

  /** One model, one logical request. Handles 400 mediaResolution strip, search-tool fallback, and thinking fallback. */
  async generate({ key, model, parts, system, signal, run, task = NUTRITION_TASK, thinkingLevel = null, skipSearch = false }) {
    if (IS_CLAUDE) return claudeAI.generate({ model, parts, system, signal, run, task });
    const startedAt = Date.now();
    const omitTemp = CONFIG.gemini.omitTemperatureRe.test(model);
    const generationConfig = {
      responseMimeType: 'application/json',
      ...(omitTemp ? {} : { temperature: CONFIG.gemini.temperature }),
      responseSchema: task.schema
    };
    const url = `${CONFIG.gemini.apiBase}/models/${encodeURIComponent(model)}:generateContent`;
    const attempts = task.thinking ? task.thinking(model, thinkingLevel) : thinkingAttemptsFor(model, thinkingLevel);
    const allowMediaRes = CONFIG.gemini.mediaResModelsRe.test(model);
    let reqParts = allowMediaRes ? parts : stripMediaResolution(parts);
    let mediaResStripped = !allowMediaRes || !reqParts.some(p => p?.mediaResolution);
    // Tasks that may look up published nutrition (task.search) send Google Search as a tool. Known free-tier keys skip it
    // upfront; bare 429s probe-retry once without tools and only disable webSearch if that retry succeeds.
    const keyIsFree = skipSearch || keyTierCache.get(key)?.tier === 'free';
    let res, thinking = null, tools = task.search && !keyIsFree && webSearch.available(key) ? [{ google_search: {} }] : null;
    let searchProbeRetry = false;
    for (let i = 0; i < attempts.length;) {
      const cfg = attempts[i];
      thinking = cfg;
      const body = {
        ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
        ...(tools ? { tools } : {}),
        contents: [{ role: 'user', parts: reqParts }],
        generationConfig: cfg ? { ...generationConfig, thinkingConfig: cfg } : generationConfig
      };
      const attemptStart = Date.now();
      try {
        const out = await this.request(url, key, { method: 'POST', headers: { 'Content-Type': 'application/json' }, signal, body: JSON.stringify(body) });
        res = out.res;
        run?.attempts.push({
          thinking: cfg, status: res.status, headersMs: Date.now() - attemptStart,
          transport: out.transport, tier: res.headers.get('x-gemini-service-tier')
        });
      } catch (e) {
        run?.attempts.push({ thinking: cfg, error: `${e.name}: ${String(e.message).slice(0, 80)}`, ms: Date.now() - attemptStart });
        throw e;
      }
      if (res.status !== 400 && !(tools && (res.status === 429 || res.status === 403))) break;
      const err = await apiError(res);
      const errText = `${err.message || ''} ${err.details ? JSON.stringify(err.details) : ''}`;
      if (isPaidOnlyModel(model) && isPaidOnlyQuotaError(err) && !(tools && /search|tool|ground/i.test(errText))) throw err;
      const isMediaResErr = /media_resolution|mediaResolution/i.test(err.message)
        || (/unknown name/i.test(err.message) && !/thinking|search|tool|ground/i.test(err.message));
      if (res.status === 400 && !mediaResStripped && isMediaResErr) {
        reqParts = stripMediaResolution(reqParts);
        mediaResStripped = true;
        if (run) run.mediaResFallback = true;
        continue;
      }
      if (tools && isSearchError(res.status, err)) {
        tools = null; webSearch.turnOff(key); if (run) run.searchOff = res.status;
        continue;
      }
      if (tools && res.status === 429) {
        tools = null; searchProbeRetry = true;
        continue;
      }
      if (res.status !== 400 || !/thinking/i.test(err.message) || i === attempts.length - 1) throw err;   // would fail the same way again
      i++;
    }
    if (!res.ok) throw await apiError(res);
    if (searchProbeRetry) { webSearch.turnOff(key); if (run) run.searchOff = 429; }

    const bodyStart = Date.now();
    const data = await res.json();
    const rawSearches = data.candidates?.[0]?.groundingMetadata?.webSearchQueries;
    const searches = Array.isArray(rawSearches) && rawSearches.length ? rawSearches.slice(0, 5) : [];
    const searchOffered = Boolean(tools);
    if (run) {
      Object.assign(run, { bodyMs: Date.now() - bodyStart, finishReason: data.candidates?.[0]?.finishReason, usage: data.usageMetadata, searchOffered });
      if (searches.length) run.searches = searches;
    }
    const result = task.parse(data);
    if (run) Object.assign(run, task.summarize(result));
    const usage = data.usageMetadata || {};
    result.meta = {
      ms: Date.now() - startedAt, attempts: run?.attempts.length ?? 1, thinking,
      thinkingLevel: thinking?.thinkingLevel || null, searches, searchOffered,
      thoughts: usage.thoughtsTokenCount ?? 0, prompt: usage.promptTokenCount ?? 0,
      out: usage.candidatesTokenCount ?? 0, cached: usage.cachedContentTokenCount ?? 0
    };
    console.info('[NutriLens] Gemini', model, result.meta);
    return result;
  },

  /**
   * Tries the selected model, then CONFIG.gemini.backupModels one at a time —
   * never in parallel — so free-tier quota is only spent again after a failure.
   * In Auto mode, cooled busy/quota models move to the tail, and a paid-only quota error
   * downgrades the cached tier to 'free' and retries seamlessly on the latest free Flash.
   * Rejects with the first error if every model fails.
   */
  async generateWithFallback({ key, model, parts, system, signal, rec, task, backups = CONFIG.gemini.backupModels,
    thinkingLevel = null, timeoutMs = null, autoMode = false, freeModel = null, onStatus = null }) {
    if (IS_CLAUDE) {                       // one call: a named model already falls back to its tier inside the platform
      const run = { model, startMs: 0, attempts: [] };
      rec?.runs.push(run);
      try {
        const result = await claudeAI.generate({ model, parts, system, signal, run, task });
        Object.assign(run, { result: 'ok', endMs: result.meta.ms }); if (rec) rec.winner = result.meta.model;
        return result;
      } catch (err) {
        Object.assign(run, { result: signal.aborted ? 'aborted' : 'error', error: String(err.message || err).slice(0, 400) });
        throw err;
      }
    }
    const rawQueue = [model, ...backups.filter(m => m !== model)];
    const { ordered: queue, skipped } = autoMode
      ? orderQueueWithCooldown(rawQueue, modelCooldown.get(key)) : { ordered: rawQueue, skipped: [] };
    if (rec && skipped.length) rec.skippedCooled = skipped;
    const cachedTier = keyTierCache.get(key)?.tier;
    const skipSearch = autoMode && (cachedTier === 'free' || cachedTier === 'unknown');
    const tried = new Set();
    const startedAt = Date.now();
    const errors = [];
    while (queue.length) {
      const m = queue.shift();
      if (tried.has(m)) continue;
      tried.add(m);
      const isPrimary = m === model;
      if (!isPrimary || tried.size > 1) onStatus?.({ phase: 'fallback', model: m });
      const perModelTimeout = isPrimary && timeoutMs > 0 ? timeoutMs : modelTimeoutFor(m);
      const modelThinking = isPrimary ? thinkingLevel : null;
      const run = { model: m, startMs: Date.now() - startedAt, attempts: [] };
      rec?.runs.push(run);
      // Each model gets its own controller: cancelled by the job (user / overall timeout)
      // or by its own timer. Only one request is ever in flight, so at most one result arrives.
      const modelCtrl = new AbortController();
      const forwardAbort = () => modelCtrl.abort(signal.reason);
      if (signal.aborted) forwardAbort();
      else signal.addEventListener('abort', forwardAbort, { once: true });
      const timer = setTimeout(() => modelCtrl.abort('MODEL_TIMEOUT'), perModelTimeout);
      const vis = watchHidden();
      try {
        const result = await this.generate({ key, model: m, parts, system, signal: modelCtrl.signal, run, task,
          thinkingLevel: modelThinking, skipSearch });
        Object.assign(run, { endMs: Date.now() - startedAt, result: 'ok' });
        if (autoMode) modelCooldown.clearModel(key, m);
        if (rec) rec.winner = m;
        return { ...result, modelUsed: m };
      } catch (caught) {
        let err = caught;
        const modelTimedOut = !signal.aborted && modelCtrl.signal.reason === 'MODEL_TIMEOUT';
        if (modelTimedOut) err = Object.assign(new Error(`No answer within ${perModelTimeout / 1000}s`), { status: 'timeout' });
        const bgDrop = !signal.aborted && vis.wasHidden() && (!err.status || err.status === 'timeout');
        if (bgDrop) err.bgInterrupted = true;
        Object.assign(run, { endMs: Date.now() - startedAt, result: signal.aborted ? 'aborted' : modelTimedOut ? 'timeout' : 'error',
          error: String(err.message || err).slice(0, 400), status: err.status });
        if (err.details) run.details = JSON.stringify(err.details).slice(0, 700);
        if (!signal.aborted && autoMode && isPaidOnlyModel(m) && isPaidOnlyQuotaError(err)) {
          const fallbackFree = freeModel || keyTierCache.get(key)?.freeFlash || CONFIG.gemini.defaultModel;
          keyTierCache.set(key, { tier: 'free', freeFlash: fallbackFree });
          run.downgradedTo = fallbackFree;
          for (let j = queue.length - 1; j >= 0; j--) if (isPaidOnlyModel(queue[j])) queue.splice(j, 1);
          if (!tried.has(fallbackFree)) {
            const idx = queue.indexOf(fallbackFree);
            if (idx >= 0) queue.splice(idx, 1);
            queue.unshift(fallbackFree);
          }
          errors.push(err);
          continue;
        }
        const online = typeof navigator === 'undefined' || navigator.onLine !== false;
        if (!signal.aborted && autoMode && !bgDrop && online) {
          const cdMs = modelCooldown.trip(key, m, err);
          if (cdMs) run.cooledMs = cdMs;
        }
        if (bgDrop && vis.isHiddenNow()) throw err;
        if (signal.aborted || !isRetryableError(err)) throw err;
        errors.push(err);
      } finally {
        clearTimeout(timer); signal.removeEventListener('abort', forwardAbort); vis.stop();
      }
    }
    // Every model failed. If they were all busy (no answer, 503, 429), say so plainly.
    const allBusy = errors.every(e => e.status === 'timeout' || e.status === 429 || e.status >= 500);
    const allBg = errors.length > 0 && errors.every(e => e.bgInterrupted);
    if (allBusy && errors.some(e => e.status === 'timeout')) {
      throw Object.assign(new Error(t('allModelsBusy', { n: tried.size })), { status: 'busy', ...(allBg ? { bgInterrupted: true } : {}) });
    }
    throw errors[0];
  }
};

/** Offline stand-in used when no API key is configured. */
function demoAnalysis(note, angleCount) {
  return { name: note ? note.slice(0, 30) : t('demoName'), reasoning: t('demoReasoning'), angleCount, isDemo: true,
    items: DEMO_ANALYSIS_ITEMS[lang].map(i => ({ ...i })) };
}

function parseJsonText(data) {
  const cand = data?.candidates?.[0];
  const rawParts = cand?.content?.parts;
  const parts = Array.isArray(rawParts) ? rawParts : [];
  const text = parts.filter(p => p && !p.thought).map(p => p.text || '').join('');
  const finishReason = cand?.finishReason || '';
  const diagError = () => {
    if (data?.promptFeedback?.blockReason) return new Error(`Blocked: ${data.promptFeedback.blockReason}`);
    if (finishReason === 'MAX_TOKENS' || finishReason === 'SAFETY') {
      const err = new Error(`${t('emptyResult')} (${finishReason})`);
      err.finishReason = finishReason;
      return err;
    }
    return new Error(t('emptyResult'));
  };
  if (!text) throw diagError();
  try { return { parsed: JSON.parse(extractJsonText(text)), chars: text.length }; }
  catch { throw diagError(); }
}

const PRECISE_TASK = {
  get schema() { return PRECISE_SCHEMA; },
  search: true,
  parse(data) {
    const { parsed, chars } = parseJsonText(data);
    const rawItems = cleanParsedItems(parsed?.items);
    if (!rawItems.length) throw new Error(t('emptyResult'));
    return { name: parsed.name, reasoning: parsed.reasoning, rawItems, packageKcal: num(parsed.packageKcal, 0), responseChars: chars };
  },
  /** Precise mode gives every model at least 'low' thinking: with 'minimal', Flash-Lite answered the same photo with 28 g and 112 g carbs. */
  thinking: thinkingAttemptsMinLow,
  summarize: r => ({
    responseChars: r.responseChars, packageKcal: r.packageKcal,
    items: r.rawItems.map(i => ({ n: i.name, key: i.foodKey, m: i.method, t: i.foodType, u: i.portionText,
      w: [i.weightLow, i.weight, i.weightHigh], p100: i.proteinPer100g, c100: i.carbsPer100g, f100: i.fatPer100g, lbl: i.fromLabel, pub: i.published,
      ...(i.labelKcal ? { lk: i.labelKcal } : {}),
      fs: i.fatSource, n2: i.count, sh: i.oilSheen, so: i.separatedOil, sp: i.soupOil, bd: i.bowlDiameterCm, pk: i.storePackaging, ds: i.diningSetting }))
  })
};

const WEIGHT_TASK = {
  get schema() { return WEIGHT_SCHEMA; },
  /** Same minimum-thinking floor as PRECISE_TASK so light weight models never drop to 'minimal'. */
  thinking: PRECISE_TASK.thinking,
  parse(data) {
    const { parsed } = parseJsonText(data);
    if (!Array.isArray(parsed?.estimates) && !Array.isArray(parsed?.weights)) throw new Error(t('emptyResult'));
    return { parsed };
  },
  summarize: r => ({ estimates: (r.parsed.estimates || []).slice(0, 20)
    .map(e => [e?.index, e?.weight, e?.method, cleanText(e?.geo, 40), e?.oilSheen, e?.separatedOil, e?.soupOil]) })
};

const SUGGEST_TASK = {
  get schema() { return SUGGEST_SCHEMA; },
  search: true,
  parse(data) {
    const { parsed } = parseJsonText(data);
    return { parsed };
  },
  summarize: r => ({ meals: Array.isArray(r.parsed?.meals) ? r.parsed.meals.length : 0 })
};

const REFINE_TASK = {
  get schema() { return PRECISE_SCHEMA; },
  search: true,
  parse: PRECISE_TASK.parse,
  thinking: thinkingAttemptsMinLow,
  summarize: PRECISE_TASK.summarize
};

/** Maps a Stage 2 opinion aligned to `unlabeledItems` back into full `totalLen`-sized arrays (`fromLabel` indices stay empty). Pure. */
function remapAlignedEstimates(aligned, unlabeledIdx, totalLen) {
  if (unlabeledIdx.length === totalLen) return aligned;
  const weights = Array(totalLen).fill(NaN), methods = Array(totalLen).fill('');
  const sheens = Array(totalLen).fill(''), seps = Array(totalLen).fill(null), soups = Array(totalLen).fill('');
  unlabeledIdx.forEach((origIdx, j) => {
    weights[origIdx] = aligned.weights[j];
    methods[origIdx] = aligned.methods[j];
    sheens[origIdx] = aligned.sheens[j];
    seps[origIdx] = aligned.seps[j];
    soups[origIdx] = aligned.soups[j];
  });
  return { weights, methods, sheens, seps, soups };
}

/** Resolves Stage 2 weight cross-check models, fallback cascade and weighting for paid/free/pinned/Claude routes. Pure. */
function resolveWeightPlan({ mainModel, routeKind = null, freeModel = null }) {
  if (IS_CLAUDE) {
    return { strategy: 'claude', mainWeight: 1, timeoutMs: 0, thinkingLevel: null, mode: 'parallel', models: CONFIG.claude.weightModels, backups: [] };
  }
  const freeFlash = freeModel || CONFIG.gemini.defaultModel;
  const isPaidRoute = routeKind === 'paidNoLabel' || routeKind === 'paidWithLabel';
  const isFreeRoute = routeKind === 'freeNoLabel' || routeKind === 'freeWithLabel' || routeKind === 'free';
  const mainIsG4 = /^gemini-4/i.test(String(mainModel || ''));
  if ((isPaidRoute && mainIsG4) || (!isFreeRoute && !isPaidRoute && mainIsG4)) {
    const primary = CONFIG.precise.paidWeightModels[0];
    const backups = [...new Set([freeFlash, CONFIG.gemini.defaultModel, ...CONFIG.gemini.backupModels])].filter(m => m !== primary);
    return { strategy: 'paid-hydrogen', mainWeight: 2, timeoutMs: CONFIG.precise.paidWeightTimeoutMs, thinkingLevel: 'low',
      mode: 'cascade', models: [primary], backups };
  }
  if (isFreeRoute || isPaidRoute) {
    const chain = [...new Set(['gemini-4-hydrogen', freeFlash, CONFIG.gemini.defaultModel, ...CONFIG.gemini.backupModels])];
    const idx = chain.indexOf(mainModel);
    const next = idx >= 0 ? chain.slice(idx + 1) : chain.filter(m => m !== mainModel);
    return { strategy: 'free-cascade', mainWeight: 2, timeoutMs: CONFIG.precise.freeWeightTimeoutMs, thinkingLevel: 'low',
      mode: 'cascade', models: next.length ? [next[0]] : [], backups: next.slice(1) };
  }
  return { strategy: 'flash-lite', mainWeight: 1, timeoutMs: CONFIG.precise.weightTimeoutMs, thinkingLevel: null,
    mode: 'parallel', models: CONFIG.precise.weightModels, backups: [] };
}

/** Runs one Stage 2 weight re-estimation call on a single model with its own timeout. */
async function runOneWeightModel({ key, m, wp, job, slots, hasNutritionLabel, labelFlags = null, unlabeledCount, unlabeledIdx, totalItems,
  signal, rec, timeoutMs, thinkingLevel, started, autoMode = false }) {
  const ctrl = new AbortController(), forward = () => ctrl.abort(signal.reason);
  if (signal.aborted) forward();
  else signal.addEventListener('abort', forward, { once: true });
  const timer = armTimeout(() => ctrl.abort('MODEL_TIMEOUT'), timeoutMs);
  const vis = watchHidden();
  const run = { model: m, purpose: 'weights', startMs: Date.now() - started, attempts: [] };
  rec?.runs.push(run);
  const stage2Images = buildImageParts(job.images, slots, { model: m, hasNutritionLabel, labelFlags, useUltraHigh: false });
  try {
    const r = await gemini.generate({ key, model: m, parts: [{ text: wp.user }, ...stage2Images], system: wp.system,
      signal: ctrl.signal, run, task: WEIGHT_TASK, thinkingLevel });
    Object.assign(run, { result: 'ok', endMs: Date.now() - started });
    if (autoMode) modelCooldown.clearModel(key, m);
    const aligned = alignEstimates(r.parsed, unlabeledCount);
    const opinion = aligned.weights.some(Number.isFinite) ? remapAlignedEstimates(aligned, unlabeledIdx, totalItems) : null;
    return { ok: true, opinion };
  } catch (e) {
    const timedOut = !signal.aborted && ctrl.signal.reason === 'MODEL_TIMEOUT';
    const err = timedOut ? Object.assign(new Error(`No answer within ${timeoutMs / 1000}s`), { status: 'timeout' }) : e;
    const bgDrop = !signal.aborted && vis.wasHidden() && (!err.status || err.status === 'timeout');
    if (bgDrop) err.bgInterrupted = true;
    Object.assign(run, {
      result: signal.aborted ? 'aborted' : timedOut ? 'timeout' : 'error',
      error: String(err.message || err).slice(0, 200), endMs: Date.now() - started
    });
    const online = typeof navigator === 'undefined' || navigator.onLine !== false;
    if (!signal.aborted && autoMode && !bgDrop && online) {
      const cdMs = modelCooldown.trip(key, m, err);
      if (cdMs) run.cooledMs = cdMs;
    }
    if (signal.aborted) throw e;
    return { ok: false, err, hiddenNow: vis.isHiddenNow() };
  } finally { clearTimeout(timer); signal.removeEventListener('abort', forward); vis.stop(); }
}

/** Executes Stage 2 weight cross-check(s): sequential fallback cascade for paid/free auto, parallel for Claude/pinned 3.x. */
async function runStage2Weights(plan, ctx) {
  if (!plan.models.length) return [];
  const started = Date.now();
  if (plan.mode === 'cascade') {
    const rawQueue = [...new Set([...plan.models, ...plan.backups])];
    const { ordered: queue } = ctx.autoMode
      ? orderQueueWithCooldown(rawQueue, modelCooldown.get(ctx.key)) : { ordered: rawQueue };
    for (const m of queue) {
      ctx.onStatus?.({ phase: 'stage2', model: m });
      const res = await runOneWeightModel({ ...ctx, m, timeoutMs: plan.timeoutMs, thinkingLevel: plan.thinkingLevel, started });
      if (res.ok) return res.opinion ? [res.opinion] : [];
      if ((res.err?.bgInterrupted && res.hiddenNow) || !isRetryableError(res.err)) return [];
    }
    return [];
  }
  if (!IS_CLAUDE && plan.models[0]) ctx.onStatus?.({ phase: 'stage2', model: plan.models[0] });
  const settled = await Promise.allSettled(plan.models.map(m => runOneWeightModel({
    ...ctx, m, timeoutMs: plan.timeoutMs, thinkingLevel: plan.thinkingLevel, started
  })));
  if (ctx.signal.aborted) throw new DOMException('Aborted', 'AbortError');
  return settled.map(s => (s.status === 'fulfilled' && s.value.ok ? s.value.opinion : null)).filter(Boolean);
}

/** Precise pipeline: main analysis (with fallback), then Stage 2 weight cross-check(s). */
async function analyzePrecise({ key, model, job, signal, rec, backups, onStage, onStatus = null, thinkingLevel = null, timeoutMs = null,
  autoMode = false, freeModel = null, routeKind = null }) {
  const hasNutritionLabel = Boolean(job.hasNutritionLabel);
  const slots = Array.isArray(job.slots) && job.slots.length === job.images.length ? job.slots : null;
  const labelFlags = Array.isArray(job.labelFlags) && job.labelFlags.length === job.images.length ? job.labelFlags : null;
  const prompt = buildPrecisePrompt({ lang: job.lang, imageCount: job.images.length, note: job.note, refs: job.refs || [],
    hasNutritionLabel, slots });
  const stage1Images = buildImageParts(job.images, slots, { model, hasNutritionLabel, labelFlags });
  const main = await gemini.generateWithFallback({
    key, model, parts: [{ text: prompt.user }, ...stage1Images], system: prompt.system, signal, rec, task: PRECISE_TASK, backups,
    thinkingLevel, timeoutMs, autoMode, freeModel, onStatus
  });

  // Skip Stage 2 if there are no photos OR every item already came straight from a visible nutrition label.
  const unlabeledIdx = main.rawItems.map((it, i) => (it.fromLabel === true ? -1 : i)).filter(i => i >= 0);
  const needsWeightCheck = job.images.length > 0 && unlabeledIdx.length > 0;
  const plan = needsWeightCheck ? resolveWeightPlan({ mainModel: main.modelUsed, routeKind, freeModel })
    : { strategy: IS_CLAUDE ? 'claude' : 'none', mainWeight: 1, models: [], backups: [] };
  const isMixedMeal = unlabeledIdx.length > 0 && unlabeledIdx.length < main.rawItems.length;
  const unlabeledItems = isMixedMeal ? unlabeledIdx.map(i => main.rawItems[i]) : main.rawItems;
  const lockedAnchors = isMixedMeal
    ? main.rawItems.filter(it => it.fromLabel === true && num(it.weight, 0) > 0)
      .map(it => ({ name: it.name, weight: it.weight, portionText: it.portionText || '' }))
    : [];
  let opinions = [];
  if (plan.models.length) {
    onStage?.(2);
    const wp = buildWeightPrompt(unlabeledItems, job.note, job.refs || [], {
      imageCount: job.images.length, slots, hasNutritionLabel, lockedAnchors
    });
    opinions = await runStage2Weights(plan, {
      key, wp, job, slots, hasNutritionLabel, labelFlags, unlabeledCount: unlabeledItems.length,
      unlabeledIdx, totalItems: main.rawItems.length, signal, rec, autoMode, onStatus
    });
  }
  const weightSets = opinions.map(o => o.weights), methodSets = opinions.map(o => o.methods);
  const items = scaleToPackage(combinePrecise(main.rawItems, { weightSets, methodSets, note: job.note,
    sheenSets: opinions.map(o => o.sheens), sepSets: opinions.map(o => o.seps), soupSets: opinions.map(o => o.soups),
    mainWeight: plan.mainWeight }), main.packageKcal);
  if (rec) {
    rec.precise = { weightSets: weightSets.length, weightStrategy: plan.strategy, mainWeight: plan.mainWeight, packageKcal: main.packageKcal,
      items: items.map(it => ({ n: it.name, w: it.src.estimates, med: it.weight, src: it.src.kind, m: it.src.methodVotes, sub: it.src.sub,
        ctx: it.src.context, oil: it.src.oilG, coatC: it.src.coatingCarbG || 0, led: it.src.ledger, fr: it.src.fatRange, cut: it.src.cut,
        unc: it.src.uncertain })) };
  }
  return { name: main.name, reasoning: main.reasoning, items, modelUsed: main.modelUsed, meta: main.meta, precise: true };
}

/* ── Image downscaling & job analysis helpers ───────────────────────── */
const IMAGE_EXT_RE = /\.(jpe?g|png|webp|heic|heif|avif|gif|bmp)$/i;
function isAcceptedImageFile(file) {
  if (!file) return false;
  const type = String(file.type || '').toLowerCase();
  const name = String(file.name || '').toLowerCase();
  if (/^image\/svg/.test(type) || /\.svg$/i.test(name)) return false;
  if (type.startsWith('image/')) return true;
  return !type && IMAGE_EXT_RE.test(name);
}
/** Draws an image or video frame at most maxDim on its long side, releasing canvas GPU backing store immediately. */
function encodeImage(img, maxDim, quality) {
  const iw = img.naturalWidth || img.videoWidth || img.width;
  const ih = img.naturalHeight || img.videoHeight || img.height;
  const scale = Math.min(1, maxDim / Math.max(iw, ih));
  const canvas = document.createElement('canvas');
  const w = Math.max(1, Math.round(iw * scale)), h = Math.max(1, Math.round(ih * scale));
  canvas.width = w; canvas.height = h;
  try {
    canvas.getContext('2d').drawImage(img, 0, 0, w, h);
    return { data: canvas.toDataURL('image/jpeg', quality), w, h };
  } finally {
    canvas.width = 0; canvas.height = 0;
  }
}
/** Resolves { data, kept, thumb, info }: `data` is sent to the model, `kept` is stored with the meal (the same image
 *  except for the label slot or when forceLabelRes is set, which is sent at labelMaxDim), `thumb` is a tiny preview;
 *  null if unreadable or unsupported. */
function downscaleImage(file, slot, { forceLabelRes = false } = {}) {
  return new Promise(resolve => {
    if (!isAcceptedImageFile(file)) return resolve(null);
    const url = URL.createObjectURL(file), img = new Image();
    const cleanup = () => { URL.revokeObjectURL(url); img.onload = img.onerror = null; img.src = ''; };
    img.onload = () => {
      const iw = img.naturalWidth || img.width, ih = img.naturalHeight || img.height;
      if (!(iw > 0 && ih > 0)) { cleanup(); return resolve(null); }
      try {
        const { maxDim, jpegQuality, labelSlot, labelMaxDim, labelJpegQuality } = CONFIG.image;
        const kept = encodeImage(img, maxDim, jpegQuality);
        const sent = (forceLabelRes || slot === labelSlot) ? encodeImage(img, labelMaxDim, labelJpegQuality) : kept;
        const thumb = encodeImage(img, 96, 0.55).data;
        cleanup();
        resolve({ data: sent.data, kept: kept.data, thumb, info: { w: sent.w, h: sent.h, origW: iw, origH: ih,
          fileKB: Math.round((file.size || 0) / 1024), sentKB: Math.round(sent.data.length * 0.75 / 1024) } });
      } catch { cleanup(); resolve(null); }
    };
    img.onerror = () => { cleanup(); resolve(null); };
    img.src = url;
  });
}
/** Encodes a File once into a 1280px local draft master + 240px grid thumb + 96px job thumb (iOS-safe sequential). */
function encodeDraftPhoto(file) {
  return new Promise(resolve => {
    if (!isAcceptedImageFile(file)) return resolve(null);
    const url = URL.createObjectURL(file), img = new Image();
    const cleanup = () => { URL.revokeObjectURL(url); img.onload = img.onerror = null; img.src = ''; };
    img.onload = () => {
      const iw = img.naturalWidth || img.width, ih = img.naturalHeight || img.height;
      if (!(iw > 0 && ih > 0)) { cleanup(); return resolve(null); }
      try {
        const { labelMaxDim, labelJpegQuality } = CONFIG.image;
        const { draftThumbDim, draftThumbQuality } = CONFIG.photos;
        const master = encodeImage(img, labelMaxDim, labelJpegQuality);
        const thumb = encodeImage(img, draftThumbDim, draftThumbQuality).data;
        const tinyThumb = encodeImage(img, 96, 0.55).data;
        cleanup();
        resolve({
          data: master.data, thumb, tinyThumb,
          info: { w: master.w, h: master.h, origW: iw, origH: ih,
            fileKB: Math.round((file.size || 0) / 1024), sentKB: Math.round(master.data.length * 0.75 / 1024) }
        });
      } catch { cleanup(); resolve(null); }
    };
    img.onerror = () => { cleanup(); resolve(null); };
    img.src = url;
  });
}
/** Captures the live video frame once onto a master canvas, then derives thumbs from that snapshot (avoids 3x live draws). */
function encodeVideoFrameToDraft(video) {
  const vw = video?.videoWidth || 0, vh = video?.videoHeight || 0;
  if (!(vw > 0 && vh > 0)) return null;
  const { labelMaxDim, labelJpegQuality } = CONFIG.image;
  const { draftThumbDim, draftThumbQuality } = CONFIG.photos;
  const scale = Math.min(1, labelMaxDim / Math.max(vw, vh));
  const w = Math.max(1, Math.round(vw * scale)), h = Math.max(1, Math.round(vh * scale));
  const canvas = document.createElement('canvas');
  canvas.width = w; canvas.height = h;
  try {
    canvas.getContext('2d').drawImage(video, 0, 0, w, h);
    const data = canvas.toDataURL('image/jpeg', labelJpegQuality);
    const thumb = encodeImage(canvas, draftThumbDim, draftThumbQuality).data;
    const tinyThumb = encodeImage(canvas, 96, 0.55).data;
    const kb = Math.round(data.length * 0.75 / 1024);
    return { data, thumb, tinyThumb, info: { w, h, origW: vw, origH: vh, fileKB: kb, sentKB: kb } };
  } catch { return null; } finally {
    canvas.width = 0; canvas.height = 0;
  }
}
/** Downscales a data URL to maxDim (used at submit for non-label 1280px draft photos -> 1024px). */
function downscaleDataUrl(dataUrl, maxDim = CONFIG.image.maxDim, quality = CONFIG.image.jpegQuality) {
  if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/') || typeof Image === 'undefined') {
    return Promise.resolve({ data: dataUrl, info: null });
  }
  return new Promise(resolve => {
    const img = new Image();
    const cleanup = () => { img.onload = img.onerror = null; img.src = ''; };
    img.onload = () => {
      const iw = img.naturalWidth || img.width, ih = img.naturalHeight || img.height;
      if (!(iw > 0 && ih > 0)) { cleanup(); return resolve({ data: dataUrl, info: null }); }
      if (Math.max(iw, ih) <= maxDim) {
        cleanup();
        return resolve({ data: dataUrl, info: { w: iw, h: ih, sentKB: Math.round(dataUrl.length * 0.75 / 1024) } });
      }
      try {
        const out = encodeImage(img, maxDim, quality);
        cleanup();
        resolve({ data: out.data, info: { w: out.w, h: out.h, sentKB: Math.round(out.data.length * 0.75 / 1024) } });
      } catch { cleanup(); resolve({ data: dataUrl, info: null }); }
    };
    img.onerror = () => { cleanup(); resolve({ data: dataUrl, info: null }); };
    img.src = dataUrl;
  });
}

const friendlyError = err => err.status === 429 ? t('quotaExceeded') : err.status >= 500 ? t('overloaded') : String(err.message || err);

/** One diagnostics record per analysis; see perfLog. */
function createDiagnosticRecord(job, model, mode, analysisMode = 'standard') {
  const conn = navigator.connection || {};
  return {
    id: job.id, at: new Date().toISOString(), mode, analysisMode, model, lang: job.lang,
    hasNutritionLabel: Boolean(job.hasNutritionLabel),
    slots: Array.isArray(job.slots) ? [...job.slots] : (job.images || []).map((_, i) => i),
    promptVersion: analysisMode === 'precise' ? CONFIG.precise.promptVersion : CONFIG.gemini.promptVersion,
    images: job.imageInfo, refs: job.refs || [], payloadKB: (job.imageInfo || []).reduce((a, i) => a + (i.sentKB || 0), 0), noteChars: job.note.length,
    net: { type: conn.effectiveType, rttMs: conn.rtt, downlinkMbps: conn.downlink, saveData: conn.saveData, online: navigator.onLine },
    visibleAtStart: document.visibilityState, visibility: [], runs: [], outcome: 'unknown', ua: navigator.userAgent
  };
}

async function analyzeJob(job, { apiKey, model, signal, rec, mode = 'standard', backups, onStage, onStatus = null,
  thinkingLevel = null, timeoutMs = null, autoMode = false, freeModel = null, routeKind = null }) {
  if (!apiKey) {
    await abortableDelay(650, signal);
    return demoAnalysis(job.note, Math.max(1, job.images.length));
  }
  if (!IS_CLAUDE && (!model || model === AUTO_MODEL)) {
    const route = await resolveJobRoute(apiKey, job, { signal });
    model = route.model;
    thinkingLevel = thinkingLevel ?? route.thinkingLevel;
    timeoutMs = timeoutMs ?? route.timeoutMs;
    autoMode = route.auto;
    freeModel = freeModel ?? route.freeModel;
    routeKind = routeKind ?? route.routeKind;
    backups = backups ?? route.backups;
  } else if (!IS_CLAUDE && model && timeoutMs == null) {
    timeoutMs = modelTimeoutFor(model);
  }
  if (mode === 'precise') {
    return analyzePrecise({ key: apiKey, model, job, signal, rec, backups, onStage, onStatus, thinkingLevel, timeoutMs, autoMode, freeModel, routeKind });
  }
  const hasNutritionLabel = Boolean(job.hasNutritionLabel);
  const slots = Array.isArray(job.slots) && job.slots.length === job.images.length ? job.slots : null;
  const labelFlags = Array.isArray(job.labelFlags) && job.labelFlags.length === job.images.length ? job.labelFlags : null;
  const prompt = buildNutritionPrompt({ lang: job.lang, imageCount: job.images.length, note: job.note, refs: job.refs || [],
    hasNutritionLabel, slots });
  const parts = [{ text: prompt.user }, ...buildImageParts(job.images, slots, { model, hasNutritionLabel, labelFlags })];
  return gemini.generateWithFallback({ key: apiKey, model, parts, system: prompt.system, signal, rec, backups,
    thinkingLevel, timeoutMs, autoMode, freeModel, onStatus });
}
/** Whole-job timeout: precise mode adds the weight step; Gemini 4 or medium/high thinking expands overall limit to 210 s. */
const jobTimeoutMs = (mode, thinkingLevel = null, modelTimeoutMs = 0) => {
  const base = CONFIG.gemini.timeoutMs + (mode === 'precise' ? CONFIG.precise.weightTimeoutMs + 5_000 : 0);
  return thinkingLevel === 'medium' || thinkingLevel === 'high' || modelTimeoutMs >= 90_000
    ? Math.max(base, 210_000) : base;
};

/** Resolves single-call fast model/thinking/backups for post-scan conversational refinement. Pure. */
function resolveRefineTarget(route) {
  if (IS_CLAUDE || route?.routeKind === 'claude') {
    return { model: route.model, thinkingLevel: null, timeoutMs: null, autoMode: false, freeModel: null, backups: [] };
  }
  const freeModel = route.freeModel || CONFIG.gemini.defaultModel;
  const freeBackups = [...new Set([freeModel, CONFIG.gemini.defaultModel, ...CONFIG.gemini.backupModels])];
  if (route.routeKind === 'paidNoLabel' || route.routeKind === 'paidWithLabel') {
    const model = CONFIG.precise.paidWeightModels[0];
    return { model, thinkingLevel: 'low', timeoutMs: CONFIG.precise.paidWeightTimeoutMs, autoMode: true,
      freeModel, backups: freeBackups.filter(m => m !== model) };
  }
  if (route.routeKind === 'freeNoLabel' || route.routeKind === 'freeWithLabel' || route.routeKind === 'free') {
    return { model: freeModel, thinkingLevel: 'low', timeoutMs: CONFIG.gemini.modelTimeoutMs, autoMode: true,
      freeModel, backups: freeBackups.filter(m => m !== freeModel) };
  }
  return {
    model: route.model, thinkingLevel: 'low', timeoutMs: route.timeoutMs || modelTimeoutFor(route.model),
    autoMode: !!route.auto, freeModel, backups: route.backups || CONFIG.gemini.backupModels
  };
}

/** Builds a perfLog diagnostic record for a single post-scan refinement call. Pure. */
function buildRefineDiagRecord(opts, { instruction, images, slots, hasNutritionLabel, replyLang }) {
  return {
    id: opts.jobId || uid().slice(0, 8), at: new Date().toISOString(), mode: 'refine', analysisMode: 'refine',
    model: db.model(), lang: replyLang, hasNutritionLabel,
    slots: slots ? [...slots] : images.map((_, i) => i), promptVersion: CONFIG.precise.promptVersion,
    photoCount: images.length, refs: Array.isArray(opts.refs) ? opts.refs : [],
    noteChars: String(opts.note || '').length, instructionChars: instruction.length,
    runs: [], outcome: 'unknown', ua: navigator.userAgent
  };
}

/** Dispatches one refinement request to Claude (no Gemini-only flags) or Gemini (fast fallback chain). */
async function callRefineModel({ apiKey, target, parts, system, signal, rec }) {
  if (!IS_CLAUDE) {
    return gemini.generateWithFallback({
      key: apiKey, model: target.model, parts, system, signal, rec, task: REFINE_TASK,
      backups: target.backups, thinkingLevel: target.thinkingLevel, timeoutMs: target.timeoutMs,
      autoMode: target.autoMode, freeModel: target.freeModel
    });
  }
  const run = { model: target.model, startMs: 0, attempts: [] };
  rec.runs.push(run);
  try {
    const res = await claudeAI.generate({ model: target.model, parts, system, signal, run, task: REFINE_TASK });
    Object.assign(run, { result: 'ok', endMs: res.meta.ms });
    rec.winner = res.meta.model;
    return res;
  } catch (err) {
    Object.assign(run, { result: signal.aborted ? 'aborted' : 'error', error: String(err.message || err).slice(0, 400) });
    throw err;
  }
}

/** Validates and normalizes inputs for a single post-scan refinement call. Pure. */
function normalizeRefineOpts(opts = {}) {
  const apiKey = opts.apiKey ?? db.apiKey();
  if (!apiKey) throw new Error(t('refineNeedKey'));
  const instruction = cleanText(opts.instruction, 300);
  if (!instruction) throw new Error(t('refineNeedText'));
  const rawImages = Array.isArray(opts.images) ? opts.images.filter(Boolean) : [];
  // Multi-course merged feasts (>4 photos) default to text-only refinement to avoid re-uploading 6-12 images and timing out.
  const images = rawImages.length > 4 && !opts.forceImages ? [] : rawImages;
  const slots = Array.isArray(opts.slots) && opts.slots.length === images.length ? opts.slots : null;
  const labelFlags = images.length && Array.isArray(opts.labelFlags) && opts.labelFlags.length === images.length
    ? opts.labelFlags.map(Boolean) : null;
  const hasNutritionLabel = labelFlags ? labelFlags.some(Boolean) : Boolean(opts.hasNutritionLabel);
  const replyLang = opts.replyLang || opts.lang || lang;
  return { apiKey, instruction, images, slots, labelFlags, hasNutritionLabel, replyLang };
}

/** Records refine diagnostics and shapes the normalized refinement result. */
function buildRefineOutcome(opts, res, items, startedAt, rec) {
  rec.outcome = 'ok';
  rec.precise = {
    weightSets: 0, weightStrategy: 'refine', mainWeight: 1, packageKcal: res.packageKcal,
    items: items.map(it => ({
      n: it.name, med: it.weight, src: it.src.kind, sub: it.src.sub,
      oil: it.src.oilG, led: it.src.ledger, fr: it.src.fatRange, unc: it.src.uncertain
    }))
  };
  const reasoning = String(res.reasoning || '');
  return {
    name: String(res.name || opts.currentName || '').slice(0, 120),
    reasoning, summary: reasoning, items,
    modelUsed: res.modelUsed, meta: res.meta, totalMs: Date.now() - startedAt, precise: true, refined: true
  };
}

/**
 * Single-call conversational refinement on an existing meal analysis (no redundant Stage 2 re-estimation).
 * Applies combined note (`note` + `instruction`) through combinePrecise + scaleToPackage and logs a `mode: 'refine'` perf record.
 */
async function refineAnalysis(opts = {}) {
  const norm = normalizeRefineOpts(opts);
  const startedAt = Date.now();
  const rec = buildRefineDiagRecord(opts, norm);
  const ctrl = new AbortController(), extSignal = opts.signal || null;
  const forwardAbort = () => ctrl.abort(extSignal.reason);
  if (extSignal?.aborted) forwardAbort();
  else extSignal?.addEventListener('abort', forwardAbort, { once: true });
  let timer = null;
  try {
    const route = await resolveJobRoute(norm.apiKey, {
      hasNutritionLabel: norm.hasNutritionLabel, labelFlags: norm.labelFlags, images: norm.images
    }, { signal: ctrl.signal });
    const target = resolveRefineTarget(route);
    rec.model = target.model; rec.route = route.routeKind;
    const outerTimeoutMs = Math.max(CONFIG.gemini.timeoutMs, (target.timeoutMs || CONFIG.gemini.modelTimeoutMs) + 15_000);
    timer = armTimeout(() => ctrl.abort('TIMEOUT'), outerTimeoutMs);
    const prompt = buildRefinePrompt({
      currentName: opts.currentName || '', currentItems: opts.currentItems || [], instruction: norm.instruction,
      note: opts.note || '', refs: opts.refs || [], hasNutritionLabel: norm.hasNutritionLabel,
      slots: norm.slots, photoCount: norm.images.length, replyLang: norm.replyLang
    });
    const imgParts = buildImageParts(norm.images, norm.slots, {
      model: target.model, hasNutritionLabel: norm.hasNutritionLabel, labelFlags: norm.labelFlags
    });
    const parts = [{ text: prompt.user }, ...imgParts];
    const res = await callRefineModel({ apiKey: norm.apiKey, target, parts, system: prompt.system, signal: ctrl.signal, rec });
    const combinedNote = [opts.note, norm.instruction].filter(Boolean).join('；');
    const items = scaleToPackage(combinePrecise(res.rawItems, { note: combinedNote }), res.packageKcal);
    return buildRefineOutcome(opts, res, items, startedAt, rec);
  } catch (err) {
    const aborted = err?.name === 'AbortError' || ctrl.signal.aborted;
    const timedOut = aborted && ctrl.signal.reason === 'TIMEOUT';
    rec.outcome = timedOut ? 'timeout' : aborted ? 'cancelled' : 'error';
    rec.error = String(err?.message || err).slice(0, 300);
    throw err;
  } finally {
    clearTimeout(timer);
    extSignal?.removeEventListener('abort', forwardAbort);
    rec.totalMs = Date.now() - startedAt;
    db.recordPerf(rec);
  }
}

const VOICE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    transcript: {
      type: 'STRING',
      description: 'Verbatim spoken meal description only; empty string if no food or meal speech is audible.'
    }
  },
  required: ['transcript'],
  propertyOrdering: ['transcript']
};

const VOICE_TASK = {
  get schema() { return VOICE_SCHEMA; },
  search: false,
  thinking: thinkingAttemptsMinLow,
  parse(data) {
    const { parsed, chars } = parseJsonText(data);
    const transcript = cleanText(parsed?.transcript, 300);
    if (!transcript) throw new Error(t('voiceEmpty'));
    return { transcript, responseChars: chars };
  },
  summarize: r => ({ responseChars: r.responseChars, transcriptChars: r.transcript.length })
};

/** Strips codec parameters from a recorded audio MIME type (e.g. 'audio/webm;codecs=opus' -> 'audio/webm'). Pure. */
function normalizeAudioMime(mimeType) {
  const base = String(mimeType || '').split(';')[0].trim().toLowerCase();
  return /^audio\/[a-z0-9.+-]+$/.test(base) ? base : 'audio/webm';
}

/** Resolves a fast Gemini model with 'low' thinking for lightweight single-call audio transcription. Pure. */
function resolveVoiceTarget(route) {
  const freeModel = route.freeModel || CONFIG.gemini.defaultModel;
  const cfg = CONFIG.gemini.autoRoutes.voice;
  const perModelTimeout = Math.min(CONFIG.voice.timeoutMs, cfg.timeoutMs || 15_000);
  if (route.routeKind === 'pinned') {
    return {
      model: route.model, thinkingLevel: 'low', timeoutMs: perModelTimeout,
      autoMode: false, freeModel, backups: route.backups || CONFIG.gemini.backupModels
    };
  }
  const backups = [...new Set(['gemini-3.1-flash-lite', freeModel, CONFIG.gemini.defaultModel, ...CONFIG.gemini.backupModels])]
    .filter(m => m !== cfg.model);
  return { model: cfg.model, thinkingLevel: cfg.thinkingLevel, timeoutMs: perModelTimeout, autoMode: true, freeModel, backups };
}

/** Builds system & user instructions for verbatim meal audio transcription. Pure. */
function buildVoicePrompt(replyLang = lang) {
  const outLang = replyLang === 'en' ? 'concise English' : 'concise Traditional Chinese (繁體中文)';
  return {
    system: [
      `Transcribe ONLY the spoken meal description verbatim into ${outLang}.`,
      'Preserve Taiwanese food names, convenience-store brands (7-11, 全家, etc.),',
      'portion quantities (e.g. 半碗, 150g, 半糖去冰, 兩顆), and cooking notes (e.g. 去皮, 沒加油, 少油).',
      'Do NOT estimate calories, do NOT invent unmentioned foods, and do NOT add extra commentary.',
      'Return strict JSON {"transcript": "..."}. Return {"transcript": ""} if no meal speech is audible.'
    ].join(' '),
    user: 'Transcribe the spoken meal description from this audio clip into {"transcript": "..."}.'
  };
}

/**
 * Transcribes a recorded meal audio clip via Gemini native inline_data (never exposed/invoked on IS_CLAUDE).
 * Single lightweight request: 'low' thinking, no google_search, no mediaResolution, omits temperature on 3.6+/4.x.
 */
async function transcribeMealAudio(base64Data, mimeType, signal, opts = {}) {
  if (IS_CLAUDE) throw new Error(t('voiceUnsupported'));
  const apiKey = opts.apiKey ?? db.apiKey();
  if (!apiKey) throw new Error(t('voiceNeedKey'));
  const cleanData = String(base64Data || '').replace(/^data:[^,]+,/, '').trim();
  if (!cleanData) throw new Error(t('voiceEmpty'));
  const cleanMime = normalizeAudioMime(mimeType);
  const replyLang = opts.lang || lang;
  const cached = keyTierCache.get(apiKey);
  const route = resolveAnalysisRoute({
    setting: db.modelSetting(), tier: cached?.tier, freeFlash: cached?.freeFlash, hasNutritionLabel: false, isClaude: false
  });
  const target = resolveVoiceTarget(route);
  const ctrl = new AbortController();
  const forward = () => ctrl.abort(signal.reason);
  if (signal?.aborted) forward();
  else signal?.addEventListener('abort', forward, { once: true });
  const outerTimeoutMs = Math.max(CONFIG.voice.timeoutMs, 35_000);
  const timer = armTimeout(() => ctrl.abort('VOICE_TIMEOUT'), outerTimeoutMs);
  const startedAt = Date.now();
  const rec = {
    id: uid().slice(0, 8), at: new Date().toISOString(), mode: 'voice', analysisMode: 'voice',
    model: target.model, lang: replyLang, runs: [], outcome: 'unknown'
  };
  try {
    const prompt = buildVoicePrompt(replyLang);
    const parts = [{ text: prompt.user }, { inline_data: { mime_type: cleanMime, data: cleanData } }];
    const res = await gemini.generateWithFallback({
      key: apiKey, model: target.model, parts, system: prompt.system, signal: ctrl.signal, rec,
      task: VOICE_TASK, backups: target.backups, thinkingLevel: target.thinkingLevel,
      timeoutMs: target.timeoutMs, autoMode: target.autoMode, freeModel: target.freeModel
    });
    rec.outcome = 'ok'; rec.totalMs = Date.now() - startedAt;
    return res.transcript;
  } catch (err) {
    const timedOut = ctrl.signal.aborted && ctrl.signal.reason === 'VOICE_TIMEOUT';
    rec.outcome = signal?.aborted ? 'aborted' : timedOut ? 'timeout' : 'error';
    rec.totalMs = Date.now() - startedAt;
    if (timedOut) throw Object.assign(new Error(t('voiceError')), { status: 'timeout' });
    throw err;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', forward);
    db.recordPerf(rec);
  }
}

let fxInflight = null;
/**
 * Fetches today's USD->TWD exchange rate once per day from Frankfurter v2 (open CORS, zero key),
 * cached in fxCache. Never runs on IS_CLAUDE or offline; degrades silently to cached rate -> fallbackTwd.
 */
async function ensureUsdTwdRate({ force = false, signal = null } = {}) {
  const fallback = { rate: CONFIG.gemini.fx.fallbackTwd, date: null, sourceDate: null, live: false };
  if (IS_CLAUDE) return fallback;
  const cached = fxCache.get(), today = todayStr();
  if (!force && cached && cached.date === today) return { ...cached, live: true };
  if (isOffline() || typeof fetch !== 'function') return cached ? { ...cached, live: false } : fallback;
  if (!force && !signal && fxInflight) return fxInflight;
  const run = (async () => {
    const ctrl = new AbortController();
    const forward = () => ctrl.abort(signal.reason);
    if (signal?.aborted) forward();
    else signal?.addEventListener('abort', forward, { once: true });
    const timer = armTimeout(() => ctrl.abort('FX_TIMEOUT'), CONFIG.gemini.fx.timeoutMs);
    try {
      const res = await fetch(CONFIG.gemini.fx.url, { signal: ctrl.signal, cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      const rate = Number(data?.rate);
      if (!Number.isFinite(rate) || rate < 10 || rate > 100) throw new Error('invalid fx rate');
      const sourceDate = typeof data?.date === 'string' && DATE_RE.test(data.date) ? data.date : today;
      const saved = fxCache.set({ date: today, rate, sourceDate, fetchedAt: Date.now() });
      return { ...saved, live: true };
    } catch {
      return cached ? { ...cached, live: false } : fallback;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', forward);
    }
  })();
  if (!force && !signal) {
    fxInflight = run;
    try { return await run; } finally { fxInflight = null; }
  }
  return run;
}

const ai = IS_CLAUDE ? { refineAnalysis } : { refineAnalysis, transcribeMealAudio };
