import { createViewer, STALE_MS } from './live.js';
import { esc, fmt, renderPlayers, renderLedger } from './board.js';

const status = document.querySelector('#connection');
const board = document.querySelector('#board');
const refresh = document.querySelector('#refresh');
const controls = document.querySelector('#display-controls');
const fullscreen = document.querySelector('#fullscreen');
const keepAwake = document.querySelector('#keep-awake');
const message = document.querySelector('#display-message');
const root = document.documentElement;
let read;
let timer;
let busy = false;
let ended = false;
let previous = '';
let delay = 4000;
let lastLive = 0;

// Keep the two controls outside the score markup, which is replaced on every deal.
const isFullscreen = () => (document.fullscreenElement || document.webkitFullscreenElement) === root;
const fallbackHint = 'Табло увеличено. Панели браузера останутся видны.';

function focusBoard(active) {
  root.classList.toggle('board-focus', active);
  fullscreen.setAttribute('aria-pressed', String(active));
  if (message.textContent === fallbackHint) message.textContent = '';
}

async function shrinkBoard() {
  focusBoard(false);
  if (!isFullscreen()) return;
  try {
    await (document.exitFullscreen || document.webkitExitFullscreen).call(document);
  } catch {
    if (isFullscreen()) message.textContent = 'Для выхода используйте кнопку браузера или Esc.';
  }
}

function syncFullscreen() {
  if (controls.hidden && isFullscreen()) return shrinkBoard();
  focusBoard(isFullscreen());
}

function useAvailableSpace() {
  if (controls.hidden) return;
  focusBoard(true);
  if (!message.textContent) message.textContent = fallbackHint;
}

fullscreen.addEventListener('click', async () => {
  if (root.classList.contains('board-focus') || isFullscreen()) return shrinkBoard();
  if ((document.fullscreenEnabled ?? document.webkitFullscreenEnabled) === false) return useAvailableSpace();
  try {
    if (root.requestFullscreen) await root.requestFullscreen({ navigationUI: 'hide' });
    else if (root.webkitRequestFullscreen) root.webkitRequestFullscreen();
    else return useAvailableSpace();
    if (isFullscreen()) syncFullscreen(); // Older WebKit fires an event without a promise.
  } catch { useAvailableSpace(); }
});
for (const event of ['fullscreenchange', 'webkitfullscreenchange']) document.addEventListener(event, syncFullscreen);
for (const event of ['fullscreenerror', 'webkitfullscreenerror']) document.addEventListener(event, useAvailableSpace);
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !isFullscreen()) focusBoard(false);
});

// Intent survives a background tab. Only a confirmed, current lock gets a check mark.
let wantsAwake = false;
let lock;
let pending;

function releaseScreen() {
  pending = null;
  const old = lock;
  lock = null;
  keepAwake.setAttribute('aria-pressed', 'false');
  if (old) old.release().catch(() => {});
}

async function keepScreenOn() {
  if (!wantsAwake || document.hidden || controls.hidden || pending || lock || Date.now() - lastLive > STALE_MS) return;
  const request = pending = {};
  try {
    const granted = await navigator.wakeLock.request('screen');
    if (pending !== request || document.hidden) {
      await granted.release();
      return;
    }
    if (granted.released) throw new Error();
    lock = granted;
    keepAwake.setAttribute('aria-pressed', 'true');
    granted.addEventListener('release', () => {
      if (lock !== granted) return;
      lock = null;
      keepAwake.setAttribute('aria-pressed', 'false');
      if (!document.hidden) {
        wantsAwake = false;
        message.textContent = 'Устройство вернуло автоблокировку. Нажмите «Не гасить экран» ещё раз.';
      }
    }, { once: true });
  } catch {
    if (pending !== request || document.hidden) return;
    wantsAwake = false;
    message.textContent = navigator.wakeLock?.request
      ? 'Не удалось отключить автоблокировку. Проверьте режим энергосбережения.'
      : 'Этот браузер не умеет удерживать экран включённым. Попробуйте другой браузер.';
  } finally {
    if (pending === request) pending = null;
  }
}

keepAwake.addEventListener('click', () => {
  message.textContent = '';
  wantsAwake = !wantsAwake;
  if (wantsAwake) keepScreenOn();
  else releaseScreen();
});
document.addEventListener('visibilitychange', () => document.hidden ? releaseScreen() : keepScreenOn());
window.addEventListener('pagehide', releaseScreen);
window.addEventListener('pageshow', keepScreenOn);

function stopDisplay() {
  if (controls.hidden) return;
  controls.hidden = true;
  wantsAwake = false;
  releaseScreen();
  shrinkBoard();
  message.textContent = '';
}

function showStatus(text, state) {
  if (status.textContent !== text) status.textContent = text;
  status.dataset.state = state;
  refresh.hidden = state !== 'waiting';
}

function render(data) {
  const title = data.winners.length
    ? 'Победа · ' + data.winners.map(i => esc(data.players[i])).join(' и ')
    : (data.players.length === 4 ? 'Сдаёт и отдыхает' : 'Сдаёт') + ' · ' + esc(data.players[data.dealer]);
  board.innerHTML = `<section class="scoreboard" aria-label="Счёт игроков">
    <div class="scoreboard-top"><strong>${title}</strong><span>До ${fmt(data.rules.target)}</span></div>
    ${renderPlayers(data.players, data.rules, data)}
    <div class="scoreboard-bottom"><span>Сыграно сдач · ${data.roundCount}</span><span>${data.rules.boltsEnabled ? 'Болты ' + data.rules.boltEvery + ' → −' + data.rules.boltPenalty : 'Болты выключены'}</span></div>
  </section>
  ${data.rows.length ? `<section class="ledger"><div class="section-header"><h2>Последние записи</h2></div>
    ${renderLedger(data, data, 'watch')}</section>` : ''}`;
}

async function poll() {
  clearTimeout(timer);
  if (!read || ended || document.hidden || busy) return;
  busy = true;
  try {
    const packet = await read();
    if (packet.ended) {
      ended = true;
      stopDisplay();
      board.replaceChildren();
      showStatus('Ведущий завершил показ. Для новой партии нужна новая ссылка.', 'ended');
    } else if (packet.missing || packet.stale || (!packet.board && !previous)) {
      stopDisplay();
      board.replaceChildren();
      previous = '';
      showStatus('Нет свежих данных. Попросите ведущего открыть показ и проверить ссылку.', 'waiting');
      delay = 15000;
    } else {
      delay = 4000;
      if (packet.board) {
        const current = JSON.stringify(packet.board);
        if (previous !== current) render(packet.board);
        previous = current;
      }
      lastLive = Date.now();
      controls.hidden = false;
      keepScreenOn();
      showStatus('Счёт обновляется автоматически', 'live');
    }
  } catch {
    if (Date.now() - lastLive > STALE_MS) stopDisplay();
    delay = Math.min(delay * 2, 30000);
    showStatus(previous ? 'Связь потеряна. На экране последний полученный счёт.' : 'Нет связи. Повторяем подключение…', 'waiting');
  } finally {
    busy = false;
    if (!ended && !document.hidden) timer = setTimeout(poll, delay);
  }
}

async function connect() {
  try {
    read = await createViewer(location.hash.slice(1));
    document.addEventListener('visibilitychange', poll);
    window.addEventListener('online', poll);
    window.addEventListener('pageshow', poll);
    refresh.addEventListener('click', poll);
    await poll();
  } catch {
    showStatus('Откройте полную ссылку от ведущего или отсканируйте QR-код заново.', 'ended');
  }
}
window.addEventListener('hashchange', () => location.reload());
connect();
