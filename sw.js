/*
 * One complete, versioned app shell. Local scores are never sent here.
 * Increment VERSION whenever shipping changed app files.
 */
const VERSION = '1.2.1';
const SCOPE = new URL('./', self.location.href);
// Separate projects on the same origin must never remove each other's caches.
const CACHE_PREFIX = `tysyacha-shell-${encodeURIComponent(SCOPE.pathname)}-`;
const CACHE_NAME = `${CACHE_PREFIX}${VERSION}`;
const ASSET_PATHS = [
  './',
  'styles.css',
  'app.js',
  'engine.js',
  'board.js',
  'live.js',
  'qr.js',
  'pwa.js',
  'manifest.webmanifest',
  'icon.svg',
  'icon-192.png',
  'icon-512.png',
  'maskable-512.png',
  'apple-touch-icon.png',
];
const ASSET_URLS = ASSET_PATHS.map((path) => new URL(path, SCOPE).href);
const ALLOWED_ASSETS = new Set(ASSET_URLS);
// Request the canonical directory URL: some static hosts redirect index.html.
const INDEX_URL = SCOPE.href;
const INDEX_PATH = new URL('index.html', SCOPE).pathname;

async function loadAsset(url) {
  const response = await fetch(url, {
    cache: 'reload',
    credentials: 'same-origin',
    redirect: 'error',
  });
  if (!response.ok || response.type === 'opaque' || response.redirected) {
    throw new Error(`Не удалось сохранить приложение: ${new URL(url).pathname}`);
  }
  if (new URL(response.url).origin !== SCOPE.origin) {
    throw new Error('Внешний ресурс не входит в приложение.');
  }
  const contentType = response.headers.get('content-type') || '';
  if (url === INDEX_URL) {
    const body = await response.clone().text();
    if (!contentType.includes('text/html') || !body.includes('data-tysyacha-app')) {
      throw new Error('Сервер вернул страницу входа вместо приложения.');
    }
  } else if (contentType.includes('text/html')) {
    throw new Error('Сервер вернул HTML вместо ресурса приложения.');
  }
  return response;
}

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    // Fetch everything before committing: a partial shell must never be active.
    const responses = await Promise.all(ASSET_URLS.map(loadAsset));
    const cache = await caches.open(CACHE_NAME);
    try {
      await Promise.all(ASSET_URLS.map((url, index) => cache.put(url, responses[index])));
    } catch (error) {
      await caches.delete(CACHE_NAME);
      throw error;
    }
    // Existing sessions opt in to an update through SKIP_WAITING.
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys
      .filter((key) => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME)
      .map((key) => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== SCOPE.origin) return;

  const isAppNavigation = request.mode === 'navigate'
    && (url.pathname === SCOPE.pathname || url.pathname === INDEX_PATH);
  const assetUrl = new URL(url.pathname, url.origin).href;
  if (!isAppNavigation && !ALLOWED_ASSETS.has(assetUrl)) return;

  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME);
    const cacheKey = isAppNavigation ? INDEX_URL : assetUrl;
    const cached = await cache.match(cacheKey);
    if (cached) return cached;
    // Recover an individually evicted asset only if it passes the same checks.
    try {
      const response = await loadAsset(cacheKey);
      await cache.put(cacheKey, response.clone());
      return response;
    } catch {
      return new Response(
        isAppNavigation
          ? 'Для первого запуска подключитесь к интернету и снова откройте «Тысячу».'
          : 'Ресурс приложения пока недоступен без интернета.',
        { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } },
      );
    }
  })());
});

self.addEventListener('message', (event) => {
  if (event.data?.type === 'SKIP_WAITING') {
    event.waitUntil(self.skipWaiting());
    return;
  }
  if (event.data?.type === 'GET_STATUS') {
    event.waitUntil((async () => {
      const cache = await caches.open(CACHE_NAME);
      const responses = await Promise.all(ASSET_URLS.map((url) => cache.match(url)));
      const message = {
        type: 'PWA_STATUS',
        version: VERSION,
        ready: responses.every(Boolean),
        cachedAssets: responses.filter(Boolean).length,
        totalAssets: ASSET_URLS.length,
      };
      if (event.ports?.[0]) event.ports[0].postMessage(message);
      else event.source?.postMessage(message);
    })());
  }
});
