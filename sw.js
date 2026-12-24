'use strict';

const CACHE_NAME = 'media-compress-v1.5';
const OWN_CACHE_NAME_RE = /^media-compress-v[0-9]+(\.[0-9]+)?$/;

const PRECACHE_ASSETS = [
  './index.html',
  './styles.css',
  './app.js',
  './image-compress.js',
  './video-probe.js',
  './manifest.json',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  './icons/icon.svg'
];

function getScopeUrl() {
  if (self.registration && self.registration.scope) {
    return self.registration.scope;
  }
  return new URL('./', self.location.href).href;
}

function buildPrecacheAssetMap(scopeUrl) {
  const map = new Map();
  for (let i = 0; i < PRECACHE_ASSETS.length; i += 1) {
    const rel = PRECACHE_ASSETS[i];
    const resolved = new URL(rel, scopeUrl).href;
    map.set(resolved, rel);
  }
  return map;
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(PRECACHE_ASSETS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys
          // 自アプリの旧版キャッシュ名だけに限定する（同一オリジンの他アプリや別用途キャッシュを消さない）
          .filter((key) => OWN_CACHE_NAME_RE.test(key) && key !== CACHE_NAME)
          .map((key) => caches.delete(key))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') {
    return;
  }

  let url;
  try {
    url = new URL(request.url);
  } catch (err) {
    return;
  }

  if (url.origin !== self.location.origin) {
    return;
  }

  const scopeUrl = getScopeUrl();
  const scopeObj = new URL(scopeUrl);
  const indexObj = new URL('./index.html', scopeUrl);
  const cleanUrl = url.origin + url.pathname;
  const scopePathUrl = scopeObj.origin + scopeObj.pathname;
  const indexPathUrl = indexObj.origin + indexObj.pathname;

  if (request.mode === 'navigate') {
    // 起動用の2経路（スコープルートと ./index.html）のみ対象とする
    if (cleanUrl !== scopePathUrl && cleanUrl !== indexPathUrl) {
      return;
    }

    let pendingCacheWrite = Promise.resolve();
    const responsePromise = caches.match('./index.html', { cacheName: CACHE_NAME })
      .then((cached) => cached || caches.match(indexObj.href, { cacheName: CACHE_NAME }))
      .then((cached) => {
        if (cached) {
          return cached;
        }
        return fetch(request).then((networkResponse) => {
          if (networkResponse && networkResponse.ok && networkResponse.type === 'basic') {
            const copy = networkResponse.clone();
            pendingCacheWrite = caches.open(CACHE_NAME)
              .then((cache) => cache.put('./index.html', copy));
          }
          return networkResponse;
        });
      });

    event.respondWith(responsePromise);
    if (typeof event.waitUntil === 'function') {
      event.waitUntil(responsePromise.then(() => pendingCacheWrite, () => {}));
    }
    return;
  }

  const assetMap = buildPrecacheAssetMap(scopeUrl);
  const assetKey = assetMap.get(url.href);
  if (!assetKey) {
    // PRECACHE_ASSETS 以外の同一オリジン GET はブラウザ既定に任せる
    return;
  }

  let pendingAssetWrite = Promise.resolve();
  const assetResponsePromise = caches.match(request, { cacheName: CACHE_NAME })
    .then((cached) => cached || caches.match(assetKey, { cacheName: CACHE_NAME }))
    .then((cached) => {
      if (cached) {
        return cached;
      }
      return fetch(request).then((networkResponse) => {
        if (networkResponse && networkResponse.ok && networkResponse.type === 'basic') {
          const copy = networkResponse.clone();
          pendingAssetWrite = caches.open(CACHE_NAME)
            .then((cache) => cache.put(assetKey, copy));
        }
        return networkResponse;
      });
    });

  event.respondWith(assetResponsePromise);
  if (typeof event.waitUntil === 'function') {
    event.waitUntil(assetResponsePromise.then(() => pendingAssetWrite, () => {}));
  }
});
