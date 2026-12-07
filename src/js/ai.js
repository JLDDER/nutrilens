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

/** True for paid-only Gemini 4 routing targets (gemini-4-hydrogen / gemini-4-neon). Pure. */
const isPaidOnlyModel = model => {
  const id = String(model || '').trim();
  const { paidWithLabel, paidNoLabel } = CONFIG.gemini.autoRoutes;
  return id === paidWithLabel.model || id === paidNoLabel.model || /^gemini-4-(?:neon|hydrogen)\b/i.test(id);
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
  if (tier === 'paid') {
    const { paidWithLabel, paidNoLabel } = CONFIG.gemini.autoRoutes;
    if (hasNutritionLabel) {
      return { model: paidWithLabel.model, thinkingLevel: paidWithLabel.thinkingLevel, timeoutMs: paidWithLabel.timeoutMs,
        auto: true, routeKind: 'paidWithLabel', freeModel,
        backups: [paidNoLabel.model, ...freeBackups].filter(m => m !== paidWithLabel.model) };
    }
    return { model: paidNoLabel.model, thinkingLevel: paidNoLabel.thinkingLevel, timeoutMs: paidNoLabel.timeoutMs,
      auto: true, routeKind: 'paidNoLabel', freeModel,
      backups: freeBackups.filter(m => m !== paidNoLabel.model) };
  }
  return { model: freeModel, thinkingLevel: null, timeoutMs: CONFIG.gemini.modelTimeoutMs, auto: true, routeKind: 'free',
    freeModel, backups: freeBackups.filter(m => m !== freeModel) };
}

/** Returns cached paid/free tier for `key` if available, else probes gemini-4-neon once. */
async function ensureKeyTier(key, { models = null, force = false, signal = null } = {}) {
  if (IS_CLAUDE || !key) return { hash: '', tier: 'unknown', freeFlash: CONFIG.gemini.defaultModel, checkedAt: Date.now() };
  const freeFlash = Array.isArray(models) && models.length ? pickLatestFreeFlash(models) : undefined;
  const cached = keyTierCache.get(key);
  if (!force && cached && (cached.tier === 'paid' || cached.tier === 'free')) {
    if (freeFlash && freeFlash !== cached.freeFlash) return keyTierCache.set(key, { tier: cached.tier, freeFlash, checkedAt: cached.checkedAt });
    return cached;
  }
  return gemini.probePaidTier(key, { models, signal });
}

/** Resolves the route for an analysis job, lazily probing the key tier once when in Auto mode. */
async function resolveJobRoute(apiKey, job, { signal = null } = {}) {
  if (IS_CLAUDE) return resolveAnalysisRoute({ setting: db.model(), isClaude: true });
  const hasLabel = Boolean(job?.hasNutritionLabel);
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
    return level ? [{ thinkingLevel: level }, { thinkingLevel: 'low' }, null]
      : [{ thinkingLevel: 'minimal' }, { thinkingLevel: 'low' }, null];
  }
  return [null];
}

/** Errors that switching models cannot fix: bad request (400) and key problems (401/403).
 *  Only these stop the fallback chain; 404 (unknown model), 429 and 5xx move on to a backup. */
const isRetryableError = err => ![400, 401, 403].includes(err.status);

async function apiError(res) {
  const body = await res.json().catch(() => ({}));
  const err = new Error(body.error?.message || `API Error (${res.status})`);
  err.status = res.status; err.details = body.error?.details;
  return err;
}

/** Parses a generateContent response into { name, reasoning, items: FoodItem[] }. Pure; throws on unusable output. */
function parseNutritionResponse(data) {
  const { parsed, chars } = parseJsonText(data);
  if (!Array.isArray(parsed?.items) || parsed.items.length === 0) throw new Error(t('emptyResult'));
  return { name: parsed.name, reasoning: parsed.reasoning, rawItems: parsed.items, items: parsed.items.map(per100gToAbsolute), responseChars: chars };
}

/** What one generateContent call asks for and how its answer is read. */
const NUTRITION_TASK = {
  get schema() { return NUTRITION_SCHEMA; },
  parse: parseNutritionResponse,
  summarize: result => ({
    responseChars: result.responseChars,
    items: result.rawItems.map(i => ({ n: i.name, w: i.weight, p100: i.proteinPer100g, c100: i.carbsPer100g, f100: i.fatPer100g })),
    totalKcal: Math.round(sumNutrients(result.items).cal)
  })
};

/** Whether to offer Google Search to the model: off for CONFIG.gemini.searchOffHours after a key could not use it. */
const webSearch = {
  available: () => !(Number(store.str(STORAGE_KEYS.searchOff)) > Date.now()),
  turnOff: () => store.setStr(STORAGE_KEYS.searchOff, String(Date.now() + CONFIG.gemini.searchOffHours * 3600_000))
};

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

/** The JSON value in a reply: the whole reply, else one Markdown fence, else from the first { to the last }. */
function extractJsonText(text) {
  const s = String(text || '').trim();
  const ok = x => { try { JSON.parse(x); return true; } catch { return false; } };
  if (ok(s)) return s;
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fence && ok(fence[1].trim())) return fence[1].trim();
  const a = s.indexOf('{'), b = s.lastIndexOf('}');
  return a >= 0 && b > a ? s.slice(a, b + 1) : s;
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
    const used = res.modelApplied || `tier:${res.modelTierApplied}`;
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
    const probeModel = CONFIG.gemini.autoRoutes.paidNoLabel.model;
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

  /** One model, one logical request. Only a 400 that names the thinking setting triggers a re-send. */
  async generate({ key, model, parts, system, signal, run, task = NUTRITION_TASK, thinkingLevel = null }) {
    if (IS_CLAUDE) return claudeAI.generate({ model, parts, system, signal, run, task });
    const startedAt = Date.now();
    const generationConfig = { responseMimeType: 'application/json', temperature: CONFIG.gemini.temperature, responseSchema: task.schema };
    const url = `${CONFIG.gemini.apiBase}/models/${encodeURIComponent(model)}:generateContent`;
    const attempts = task.thinking ? task.thinking(model, thinkingLevel) : thinkingAttemptsFor(model, thinkingLevel);
    // Tasks that may look up published nutrition (task.search) send Google Search as a tool. Free keys often may not use
    // it: the answer is then 429 (as "quota exceeded", even with plenty of requests left) or a 400/403 naming it. The same
    // request goes again without it, and search stays off for a while so later requests do not waste a call.
    let res, thinking = null, tools = task.search && webSearch.available() ? [{ google_search: {} }] : null;
    for (let i = 0; i < attempts.length;) {
      const cfg = attempts[i];
      thinking = cfg;
      const body = {
        ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
        ...(tools ? { tools } : {}),
        contents: [{ role: 'user', parts }],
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
      if (isPaidOnlyModel(model) && isPaidOnlyQuotaError(err)) throw err;
      if (tools && (res.status === 429 || /search|tool|ground/i.test(err.message))) {
        tools = null; webSearch.turnOff(); if (run) run.searchOff = res.status;
        continue;
      }
      if (res.status !== 400 || !/thinking/i.test(err.message) || i === attempts.length - 1) throw err;   // would fail the same way again
      i++;
    }
    if (!res.ok) throw await apiError(res);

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
      thoughts: usage.thoughtsTokenCount ?? 0, prompt: usage.promptTokenCount ?? 0, out: usage.candidatesTokenCount ?? 0
    };
    console.info('[NutriLens] Gemini', model, result.meta);
    return result;
  },

  /**
   * Tries the selected model, then CONFIG.gemini.backupModels one at a time —
   * never in parallel — so free-tier quota is only spent again after a failure.
   * In Auto mode, a paid-only quota error (429 limit:0 / free_tier, 403, 400 billing)
   * downgrades the cached tier to 'free' and retries seamlessly on the latest free Flash.
   * Rejects with the first error if every model fails.
   */
  async generateWithFallback({ key, model, parts, system, signal, rec, task, backups = CONFIG.gemini.backupModels,
    thinkingLevel = null, timeoutMs = null, autoMode = false, freeModel = null }) {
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
    const queue = [model, ...backups.filter(m => m !== model)];
    const tried = new Set();
    const startedAt = Date.now();
    const errors = [];
    while (queue.length) {
      const m = queue.shift();
      if (tried.has(m)) continue;
      tried.add(m);
      const isPrimary = m === model;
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
      try {
        const result = await this.generate({ key, model: m, parts, system, signal: modelCtrl.signal, run, task,
          thinkingLevel: modelThinking });
        Object.assign(run, { endMs: Date.now() - startedAt, result: 'ok' });
        if (rec) rec.winner = m;
        return { ...result, modelUsed: m };
      } catch (caught) {
        let err = caught;
        const modelTimedOut = !signal.aborted && modelCtrl.signal.reason === 'MODEL_TIMEOUT';
        if (modelTimedOut) err = Object.assign(new Error(`No answer within ${perModelTimeout / 1000}s`), { status: 'timeout' });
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
        if (signal.aborted || !isRetryableError(err)) throw err;
        errors.push(err);
      } finally {
        clearTimeout(timer); signal.removeEventListener('abort', forwardAbort);
      }
    }
    // Every model failed. If they were all busy (no answer, 503, 429), say so plainly.
    const allBusy = errors.every(e => e.status === 'timeout' || e.status === 429 || e.status >= 500);
    if (allBusy && errors.some(e => e.status === 'timeout')) throw Object.assign(new Error(t('allModelsBusy', { n: tried.size })), { status: 'busy' });
    throw errors[0];
  }
};

/** Offline stand-in used when no API key is configured. */
function demoAnalysis(note, angleCount) {
  return { name: note ? note.slice(0, 30) : t('demoName'), reasoning: t('demoReasoning'), angleCount, isDemo: true,
    items: DEMO_ANALYSIS_ITEMS[lang].map(i => ({ ...i })) };
}

function parseJsonText(data) {
  const text = data.candidates?.[0]?.content?.parts?.map(p => p.text || '').join('') || '';
  if (!text) throw new Error(data.promptFeedback?.blockReason ? `Blocked: ${data.promptFeedback.blockReason}` : t('emptyResult'));
  try { return { parsed: JSON.parse(extractJsonText(text)), chars: text.length }; }
  catch { throw new Error(t('emptyResult')); }        // e.g. output cut off by MAX_TOKENS
}

const PRECISE_TASK = {
  get schema() { return PRECISE_SCHEMA; },
  search: true,
  parse(data) {
    const { parsed, chars } = parseJsonText(data);
    if (!Array.isArray(parsed?.items) || parsed.items.length === 0) throw new Error(t('emptyResult'));
    return { name: parsed.name, reasoning: parsed.reasoning, rawItems: parsed.items, packageKcal: num(parsed.packageKcal, 0), responseChars: chars };
  },
  /** Precise mode gives every model at least 'low' thinking: with 'minimal', Flash-Lite answered the same photo with 28 g and 112 g carbs. */
  thinking: (model, overrideLevel) => {
    const a = thinkingAttemptsFor(model, overrideLevel);
    return a[0]?.thinkingLevel === 'minimal' ? a.slice(1) : a;
  },
  summarize: r => ({
    responseChars: r.responseChars, packageKcal: r.packageKcal,
    items: r.rawItems.map(i => ({ n: i.name, key: i.foodKey, m: i.method, t: i.foodType, u: i.portionText,
      w: [i.weightLow, i.weight, i.weightHigh], p100: i.proteinPer100g, c100: i.carbsPer100g, f100: i.fatPer100g, lbl: i.fromLabel, pub: i.published,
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

/** Precise pipeline: main analysis (with fallback), then parallel weight cross-check(s)
 *  (single Hydrogen low with 2:1 weighting for paid Gemini 4; two Flash-Lite models for free Flash). */
async function analyzePrecise({ key, model, job, signal, rec, backups, onStage, thinkingLevel = null, timeoutMs = null,
  autoMode = false, freeModel = null }) {
  const prompt = buildPrecisePrompt({ lang: job.lang, imageCount: job.images.length, note: job.note, refs: job.refs || [],
    hasNutritionLabel: Boolean(job.hasNutritionLabel) });
  const images = job.images.map(dataUrlToPart);
  const main = await gemini.generateWithFallback({
    key, model, parts: [{ text: prompt.user }, ...images], system: prompt.system, signal, rec, task: PRECISE_TASK, backups,
    thinkingLevel, timeoutMs, autoMode, freeModel
  });

  // Skip Stage 2 if there are no photos OR every item already came straight from a visible nutrition label.
  const needsWeightCheck = images.length > 0 && main.rawItems.some(it => it.fromLabel !== true);
  const usePaidWeights = !IS_CLAUDE && isPaidOnlyModel(main.modelUsed);
  const weightModels = needsWeightCheck
    ? (IS_CLAUDE ? CONFIG.claude.weightModels : usePaidWeights ? CONFIG.precise.paidWeightModels : CONFIG.precise.weightModels)
    : [];
  const weightTimeout = usePaidWeights ? CONFIG.precise.paidWeightTimeoutMs : CONFIG.precise.weightTimeoutMs;
  const mainWeight = usePaidWeights ? 2 : 1;
  let opinions = [];
  if (weightModels.length) {
    onStage?.(2);                                     // the portions are checked next
    const wp = buildWeightPrompt(main.rawItems, job.note, job.refs || [], job.images.length);
    const started = Date.now();
    const settled = await Promise.allSettled(weightModels.map(async m => {
      const ctrl = new AbortController(), forward = () => ctrl.abort(signal.reason);
      if (signal.aborted) forward();
      else signal.addEventListener('abort', forward, { once: true });
      const timer = armTimeout(() => ctrl.abort('MODEL_TIMEOUT'), weightTimeout);
      const run = { model: m, purpose: 'weights', startMs: Date.now() - started, attempts: [] };
      rec?.runs.push(run);
      try {
        const r = await gemini.generate({ key, model: m, parts: [{ text: wp.user }, ...images], system: wp.system, signal: ctrl.signal,
          run, task: WEIGHT_TASK, thinkingLevel: usePaidWeights ? 'low' : null });
        Object.assign(run, { result: 'ok', endMs: Date.now() - started });
        const aligned = alignEstimates(r.parsed, main.rawItems.length);
        return aligned.weights.some(Number.isFinite) ? aligned : null;
      } catch (e) {
        Object.assign(run, {
          result: ctrl.signal.reason === 'MODEL_TIMEOUT' ? 'timeout' : 'error', error: String(e.message || e).slice(0, 200), endMs: Date.now() - started
        });
        if (signal.aborted) throw e;
        return null;
      } finally { clearTimeout(timer); signal.removeEventListener('abort', forward); }
    }));
    if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
    opinions = settled.map(s => (s.status === 'fulfilled' ? s.value : null)).filter(Boolean);
  }
  const weightSets = opinions.map(o => o.weights), methodSets = opinions.map(o => o.methods);
  const items = scaleToPackage(combinePrecise(main.rawItems, { weightSets, methodSets, note: job.note,
    sheenSets: opinions.map(o => o.sheens), sepSets: opinions.map(o => o.seps), soupSets: opinions.map(o => o.soups),
    mainWeight }), main.packageKcal);
  if (rec) {
    rec.precise = { weightSets: weightSets.length,
      weightStrategy: usePaidWeights ? 'paid-hydrogen' : (IS_CLAUDE ? 'claude' : 'flash-lite'),
      mainWeight, packageKcal: main.packageKcal,
      items: items.map(it => ({ n: it.name, w: it.src.estimates, med: it.weight, src: it.src.kind, m: it.src.methodVotes, sub: it.src.sub,
        ctx: it.src.context, oil: it.src.oilG, coatC: it.src.coatingCarbG || 0, led: it.src.ledger, fr: it.src.fatRange, cut: it.src.cut,
        unc: it.src.uncertain })) };
  }
  return { name: main.name, reasoning: main.reasoning, items, modelUsed: main.modelUsed, meta: main.meta, precise: true };
}

/* ── Image downscaling & job analysis helpers ───────────────────────── */
/** The image drawn at most maxDim on its long side, as a JPEG data URL. */
function encodeImage(img, maxDim, quality) {
  const iw = img.naturalWidth || img.width, ih = img.naturalHeight || img.height;
  const scale = Math.min(1, maxDim / Math.max(iw, ih));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(iw * scale)); canvas.height = Math.max(1, Math.round(ih * scale));
  canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
  return { data: canvas.toDataURL('image/jpeg', quality), w: canvas.width, h: canvas.height };
}
/** Resolves { data, kept, thumb, info }: `data` is sent to the model, `kept` is stored with the meal (the same image
 *  except for the label slot or when forceLabelRes is set, which is sent at labelMaxDim), `thumb` is a tiny preview;
 *  null if unreadable or unsupported. */
function downscaleImage(file, slot, { forceLabelRes = false } = {}) {
  return new Promise(resolve => {
    const type = String(file?.type || '').toLowerCase();
    if (!file || !type.startsWith('image/') || /^image\/svg/.test(type)) return resolve(null);
    const url = URL.createObjectURL(file), img = new Image();
    img.onload = () => {
      const iw = img.naturalWidth || img.width, ih = img.naturalHeight || img.height;
      if (!(iw > 0 && ih > 0)) { URL.revokeObjectURL(url); return resolve(null); }
      try {
        const { maxDim, jpegQuality, labelSlot, labelMaxDim, labelJpegQuality } = CONFIG.image;
        const kept = encodeImage(img, maxDim, jpegQuality);
        const sent = (forceLabelRes || slot === labelSlot) ? encodeImage(img, labelMaxDim, labelJpegQuality) : kept;
        const thumb = encodeImage(img, 96, 0.55).data;
        URL.revokeObjectURL(url);
        resolve({ data: sent.data, kept: kept.data, thumb, info: { w: sent.w, h: sent.h, origW: iw, origH: ih,
          fileKB: Math.round(file.size / 1024), sentKB: Math.round(sent.data.length * 0.75 / 1024) } });
      } catch { URL.revokeObjectURL(url); resolve(null); }
    };
    img.onerror = () => { URL.revokeObjectURL(url); resolve(null); };
    img.src = url;
  });
}

const friendlyError = err => err.status === 429 ? t('quotaExceeded') : err.status >= 500 ? t('overloaded') : String(err.message || err);

/** One diagnostics record per analysis; see perfLog. */
function createDiagnosticRecord(job, model, mode, analysisMode = 'standard') {
  const conn = navigator.connection || {};
  return {
    id: job.id, at: new Date().toISOString(), mode, analysisMode, model, lang: job.lang,
    hasNutritionLabel: Boolean(job.hasNutritionLabel),
    promptVersion: analysisMode === 'precise' ? CONFIG.precise.promptVersion : CONFIG.gemini.promptVersion,
    images: job.imageInfo, refs: job.refs || [], payloadKB: (job.imageInfo || []).reduce((a, i) => a + (i.sentKB || 0), 0), noteChars: job.note.length,
    net: { type: conn.effectiveType, rttMs: conn.rtt, downlinkMbps: conn.downlink, saveData: conn.saveData, online: navigator.onLine },
    visibleAtStart: document.visibilityState, visibility: [], runs: [], outcome: 'unknown', ua: navigator.userAgent
  };
}

async function analyzeJob(job, { apiKey, model, signal, rec, mode = 'standard', backups, onStage,
  thinkingLevel = null, timeoutMs = null, autoMode = false, freeModel = null }) {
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
    backups = backups ?? route.backups;
  } else if (!IS_CLAUDE && model && timeoutMs == null) {
    timeoutMs = modelTimeoutFor(model);
  }
  if (mode === 'precise') {
    return analyzePrecise({ key: apiKey, model, job, signal, rec, backups, onStage, thinkingLevel, timeoutMs, autoMode, freeModel });
  }
  const prompt = buildNutritionPrompt({ lang: job.lang, imageCount: job.images.length, note: job.note, refs: job.refs || [],
    hasNutritionLabel: Boolean(job.hasNutritionLabel) });
  const parts = [{ text: prompt.user }, ...job.images.map(dataUrlToPart)];
  return gemini.generateWithFallback({ key: apiKey, model, parts, system: prompt.system, signal, rec, backups,
    thinkingLevel, timeoutMs, autoMode, freeModel });
}
/** Whole-job timeout: precise mode adds the weight step; Gemini 4 or medium/high thinking expands overall limit to 210 s. */
const jobTimeoutMs = (mode, thinkingLevel = null, modelTimeoutMs = 0) => {
  const base = CONFIG.gemini.timeoutMs + (mode === 'precise' ? CONFIG.precise.weightTimeoutMs + 5_000 : 0);
  return thinkingLevel === 'medium' || thinkingLevel === 'high' || modelTimeoutMs >= 90_000
    ? Math.max(base, 210_000) : base;
};
