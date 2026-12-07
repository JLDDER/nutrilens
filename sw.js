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

const CACHE_NAME = 'nutrilens-v16-1';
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

function isNavigationRequest(req, url) {
  return req.mode === 'navigate' || url.pathname.endsWith('/') || url.pathname.endsWith('/index.html');
}

function isStaticAsset(url) {
  return /\/(?:icons|images)\//.test(url.pathname) || /\/manifest\.webmanifest$/.test(url.pathname);
}

async function networkFirstHtml(req) {
  const cache = await caches.open(CACHE_NAME);
  try {
    const res = await fetch(req);
    if (res && res.ok && res.type === 'basic') {
      cache.put(req, res.clone()).catch(() => {});
      cache.put('./index.html', res.clone()).catch(() => {});
    }
    return res;
  } catch {
    return (await cache.match(req))
      || (await cache.match('./index.html'))
      || (await cache.match('./'))
      || new Response('Offline', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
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

  if (isNavigationRequest(req, url)) {
    event.respondWith(networkFirstHtml(req));
    return;
  }
  if (isStaticAsset(url)) {
    handleAssetFetch(event);
  }
});
