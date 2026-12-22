import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';

const workerSource = await readFile(new URL('./sw.js', import.meta.url), 'utf8');
const actualIndex = await readFile(new URL('./index.html', import.meta.url), 'utf8');
const origin = 'https://table.example';
const appRoot = `${origin}/game/`;

// This executes the actual worker. Only browser-provided APIs are replaced.
function workerHarness({ networkFailure, failedWrite, scopeRoot = appRoot, sharedStores = new Map(), indexRedirect = false } = {}) {
  const listeners = new Map();
  const stores = sharedStores;
  const requests = [];
  const messages = [];
  let offline = false;
  let skipWaitingCalls = 0;
  let claimCalls = 0;

  const caches = {
    async open(name) {
      if (!stores.has(name)) stores.set(name, new Map());
      const entries = stores.get(name);
      return {
        async put(url, response) {
          if (failedWrite && url.endsWith(failedWrite)) throw new Error('Storage quota reached');
          entries.set(url, response.clone());
        },
        async match(url) { return entries.get(url)?.clone(); },
      };
    },
    async keys() { return [...stores.keys()]; },
    async delete(name) { return stores.delete(name); },
  };

  async function fetch(url, options) {
    requests.push(url);
    if (offline) throw new TypeError('Network unavailable');
    // Login redirects must be rejected before they can become a cached shell.
    assert.equal(options.redirect, 'error');
    const path = new URL(url).pathname;
    if (indexRedirect && path.endsWith('index.html')) {
      throw new TypeError('This host redirects index.html to its canonical directory URL');
    }
    const isShell = url === scopeRoot;
    let body = isShell ? actualIndex : 'fixture app resource';
    let type = isShell ? 'text/html' : 'application/octet-stream';
    let status = 200;
    let redirected = false;
    let responseUrl = url;
    if (networkFailure === 'login-html' && isShell) {
      body = '<html><body>Sign in with your account</body></html>';
    }
    if (networkFailure === 'asset-login-html' && path.endsWith('app.js')) {
      body = '<html><body>Sign in</body></html>';
      type = 'text/html';
    }
    if (networkFailure === 'redirect' && isShell) {
      redirected = true;
      responseUrl = 'https://accounts.example/login';
    }
    if (networkFailure === 'missing-asset' && path.endsWith('engine.js')) status = 404;
    const response = new Response(body, { status, headers: { 'Content-Type': type } });
    Object.defineProperties(response, {
      url: { value: responseUrl },
      redirected: { value: redirected },
    });
    return response;
  }

  const self = {
    location: { href: `${scopeRoot}sw.js` },
    addEventListener(type, handler) {
      const handlers = listeners.get(type) || [];
      handlers.push(handler);
      listeners.set(type, handlers);
    },
    async skipWaiting() { skipWaitingCalls += 1; },
    clients: { async claim() { claimCalls += 1; } },
  };
  vm.runInNewContext(workerSource, { self, caches, fetch, URL, Response }, { filename: 'sw.js' });

  async function dispatch(type, data = {}) {
    const pending = [];
    let response;
    const event = {
      ...data,
      waitUntil(promise) { pending.push(Promise.resolve(promise)); },
      respondWith(promise) { response = Promise.resolve(promise); },
    };
    for (const listener of listeners.get(type) || []) listener(event);
    await Promise.all(pending);
    return { handled: Boolean(response), response: response ? await response : undefined };
  }

  return {
    dispatch, requests, messages, stores, caches,
    setOffline(value) { offline = value; },
    get skipWaitingCalls() { return skipWaitingCalls; },
    get claimCalls() { return claimCalls; },
    async getStatus() {
      await dispatch('message', {
        data: { type: 'GET_STATUS' },
        ports: [{ postMessage(message) { messages.push(message); } }],
      });
      return messages.at(-1);
    },
    navigate(url = scopeRoot) {
      return dispatch('fetch', { request: { url, method: 'GET', mode: 'navigate' } });
    },
  };
}

test('a complete shell installs atomically and serves the real app offline under a subpath', async () => {
  const worker = workerHarness();
  assert.equal((await worker.getStatus()).ready, false);
  await worker.dispatch('install');
  const ready = await worker.getStatus();
  assert.equal(ready.type, 'PWA_STATUS');
  assert.equal(ready.ready, true);
  assert.equal(ready.cachedAssets, ready.totalAssets);
  assert.ok(ready.totalAssets >= 6);
  assert.ok(worker.requests.includes(`${appRoot}engine.js`));
  assert.ok(worker.requests.includes(`${appRoot}manifest.webmanifest`));

  const requestsAtInstall = worker.requests.length;
  worker.setOffline(true);
  for (const url of [appRoot, `${appRoot}index.html`, `${appRoot}?from=home-screen`]) {
    const result = await worker.navigate(url);
    assert.equal(result.handled, true);
    assert.equal(result.response.status, 200);
    assert.equal(await result.response.text(), actualIndex);
  }
  assert.equal(worker.requests.length, requestsAtInstall, 'offline navigation must not depend on a request');
});

test('login pages, redirects and missing assets cannot produce a ready partial installation', async (t) => {
  for (const networkFailure of ['login-html', 'asset-login-html', 'redirect', 'missing-asset']) {
    await t.test(networkFailure, async () => {
      const worker = workerHarness({ networkFailure });
      await assert.rejects(worker.dispatch('install'));
      assert.equal(worker.stores.size, 0, 'failed download must not commit a partial cache');
      assert.equal((await worker.getStatus()).ready, false);
    });
  }
  await t.test('storage failure during commit', async () => {
    const worker = workerHarness({ failedWrite: 'engine.js' });
    await assert.rejects(worker.dispatch('install'), /Storage quota/);
    assert.equal(worker.stores.size, 0, 'a failed commit must remove its incomplete cache');
    assert.equal((await worker.getStatus()).ready, false);
  });
});

test('the worker leaves unrelated URLs, external resources and writes to the browser', async () => {
  const worker = workerHarness();
  await worker.dispatch('install');
  for (const request of [
    { url: `${origin}/login`, method: 'GET', mode: 'navigate' },
    { url: `${appRoot}account`, method: 'GET', mode: 'navigate' },
    { url: `${appRoot}api/game`, method: 'GET', mode: 'cors' },
    { url: 'https://accounts.example/login', method: 'GET', mode: 'navigate' },
    { url: 'https://external.example/game/app.js', method: 'GET', mode: 'cors' },
    { url: `${appRoot}index.html`, method: 'POST', mode: 'navigate' },
  ]) {
    const result = await worker.dispatch('fetch', { request });
    assert.equal(result.handled, false, `${request.method} ${request.url}`);
  }
});

test('activation preserves other apps and replacement is requested explicitly', async () => {
  const worker = workerHarness();
  await worker.dispatch('install');
  const activeCache = [...worker.stores.keys()][0];
  const obsoleteCache = `${activeCache}-obsolete`;
  await worker.caches.open('another-app-cache');
  await worker.caches.open(obsoleteCache);
  await worker.dispatch('activate');
  assert.equal(worker.claimCalls, 1);
  assert.equal(worker.skipWaitingCalls, 0, 'installation and activation must not force replacement');
  assert.ok(worker.stores.has('another-app-cache'));
  assert.equal(worker.stores.has(obsoleteCache), false);
  assert.equal((await worker.getStatus()).ready, true);

  await worker.dispatch('message', { data: { type: 'UNRELATED' } });
  assert.equal(worker.skipWaitingCalls, 0);
  await worker.dispatch('message', { data: { type: 'SKIP_WAITING' } });
  assert.equal(worker.skipWaitingCalls, 1);
});

test('canonical shell avoids index redirects and two projects retain independent offline caches', async () => {
  const sharedStores = new Map();
  const first = workerHarness({ sharedStores, indexRedirect: true });
  const secondRoot = `${origin}/second-table/`;
  const second = workerHarness({ sharedStores, scopeRoot: secondRoot, indexRedirect: true });
  await first.dispatch('install');
  await second.dispatch('install');
  assert.equal(sharedStores.size, 2, 'projects on one origin need distinct caches');
  assert.ok(first.requests.includes(appRoot));
  assert.ok(second.requests.includes(secondRoot));
  assert.equal(first.requests.some((url) => new URL(url).pathname.endsWith('index.html')), false);
  assert.equal(second.requests.some((url) => new URL(url).pathname.endsWith('index.html')), false);

  await first.dispatch('activate');
  await second.dispatch('activate');
  assert.equal(sharedStores.size, 2, 'activating either project must preserve its neighbour');
  assert.equal((await first.getStatus()).ready, true);
  assert.equal((await second.getStatus()).ready, true);
  first.setOffline(true);
  second.setOffline(true);
  assert.equal(await (await first.navigate(`${appRoot}index.html`)).response.text(), actualIndex);
  assert.equal(await (await second.navigate()).response.text(), actualIndex);
});
