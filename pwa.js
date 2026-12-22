let registration;
let deferredPrompt;
let refreshing = false;
const state = { ready: false, supported: 'serviceWorker' in navigator, online: navigator.onLine, updateAvailable: false, installable: false, standalone: matchMedia('(display-mode: standalone)').matches || !!navigator.standalone };
function emit() { window.dispatchEvent(new CustomEvent('pwa:status', { detail: { ...state } })); }
export function getPwaState() { return { ...state }; }
export async function installApp() {
  if (!deferredPrompt) return false;
  const prompt = deferredPrompt;
  deferredPrompt = null;
  await prompt.prompt();
  await prompt.userChoice;
  state.installable = false;
  emit();
  return true;
}
export function applyUpdate() { registration?.waiting?.postMessage({ type: 'SKIP_WAITING' }); }
async function checkReady() {
  const worker = registration?.active || navigator.serviceWorker?.controller;
  if (!worker) return;
  const channel = new MessageChannel();
  const timeout = setTimeout(() => channel.port1.close(), 5000);
  channel.port1.onmessage = event => {
    clearTimeout(timeout);
    state.ready = !!event.data?.ready;
    channel.port1.close();
    emit();
  };
  worker.postMessage({ type: 'GET_STATUS' }, [channel.port2]);
}
window.addEventListener('beforeinstallprompt', event => { event.preventDefault(); deferredPrompt = event; state.installable = true; emit(); });
window.addEventListener('appinstalled', () => { state.standalone = true; state.installable = false; emit(); });
window.addEventListener('online', () => { state.online = true; emit(); registration?.update().catch(() => {}); });
window.addEventListener('offline', () => { state.online = false; emit(); });
if (state.supported) {
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (refreshing) location.reload();
    else checkReady();
  });
  window.addEventListener('load', async () => {
    try {
      registration = await navigator.serviceWorker.register('./sw.js');
      if (registration.waiting && navigator.serviceWorker.controller) { state.updateAvailable = true; emit(); }
      registration.addEventListener('updatefound', () => {
        const worker = registration.installing;
        worker?.addEventListener('statechange', () => {
          if (worker.state === 'installed') {
            state.updateAvailable = !!navigator.serviceWorker.controller;
            emit();
            navigator.serviceWorker.ready.then(checkReady);
          }
          if (worker.state === 'redundant' && !state.ready) { state.failed = true; emit(); }
        });
      });
      await navigator.serviceWorker.ready;
      await checkReady();
      registration.update().catch(() => {});
    } catch { state.failed = true; emit(); }
  });
}
export function prepareUpdate() { refreshing = true; applyUpdate(); }
queueMicrotask(emit);
