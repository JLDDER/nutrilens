'use strict';
/* =====================================================================
 * NutriLens AI — minimal PWA Service Worker (standard build only)
 * ---------------------------------------------------------------------
 * - Pre-caches app shell & static assets on install (gracefully).
 * - Network-first for HTML / navigation so GitHub Pages updates land
 *   immediately while offline launches fall back to cached index.html.
 * - Stale-while-revalidate for same-origin icons, images & manifest.
 * - Never intercepts POST, /sw.js, non-HTTP(S), or cross-origin requests
 *   (e.g. generativelanguage.googleapis.com / fonts).
 * ===================================================================== */

const CACHE_NAME = 'nutrilens-v17-0';
const HTML_TIMEOUT_MS = 3_000;
const PRECACHE = [
  './',
  './index.html',
  './manifest.webmanifest',
  './icons/icon.svg',
  './icons/favicon-32.png',
  './icons/apple-touch-icon.png'
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(cache => Promise.allSettled(PRECACHE.map(url => cache.add(url))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(
        keys.filter(k => k.startsWith('nutrilens-') && k !== CACHE_NAME).map(k => caches.delete(k))
      ))
      .then(() => self.clients.claim())
  );
});

const SHELL_DIR = new URL('./', self.location.href).pathname;
const SHELL_HTML = `${SHELL_DIR}index.html`;

function isShellRequest(url) {
  return url.pathname === SHELL_DIR || url.pathname === SHELL_HTML;
}

function isStaticAsset(url) {
  return /\/(?:icons|images)\//.test(url.pathname) || /\/manifest\.webmanifest$/.test(url.pathname);
}

async function networkFirstHtml(event) {
  const req = event.request;
  const cache = await caches.open(CACHE_NAME);
  const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), HTML_TIMEOUT_MS) : null;
  try {
    const res = await fetch(req, ctrl ? { signal: ctrl.signal } : undefined);
    const ctype = res?.headers?.get?.('content-type') || '';
    if (res && res.status === 200 && res.type === 'basic' && /\btext\/html\b/i.test(ctype)) {
      const resA = res.clone(), resB = res.clone();
      event.waitUntil(Promise.allSettled([cache.put('./', resA), cache.put('./index.html', resB)]));
    }
    return res;
  } catch {
    return (await cache.match('./index.html'))
      || (await cache.match('./'))
      || new Response('Offline', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function handleAssetFetch(event) {
  const req = event.request;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME);
    const cached = await cache.match(req);
    const refresh = fetch(req).then(res => {
      if (res && res.ok && res.type === 'basic') {
        return cache.put(req, res.clone()).then(() => res, () => res);
      }
      return res;
    }).catch(() => null);
    if (cached) {
      event.waitUntil(refresh);
      return cached;
    }
    return (await refresh) || new Response('', { status: 504 });
  })());
}

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;
  if (req.cache === 'only-if-cached' && req.mode !== 'same-origin') return;
  let url;
  try { url = new URL(req.url); } catch { return; }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return;
  if (url.origin !== self.location.origin) return;
  if (url.pathname.endsWith('/sw.js')) return;

  if (isShellRequest(url)) {
    event.respondWith(networkFirstHtml(event));
    return;
  }
  if (isStaticAsset(url)) {
    handleAssetFetch(event);
  }
});
