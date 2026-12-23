import { createViewer } from './live.js';
import { esc, fmt, renderPlayers, renderLedger } from './board.js';

const status = document.querySelector('#connection');
const board = document.querySelector('#board');
const refresh = document.querySelector('#refresh');
let read;
let timer;
let busy = false;
let ended = false;
let previous = '';
let delay = 4000;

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
      board.replaceChildren();
      showStatus('Ведущий завершил показ. Для новой партии нужна новая ссылка.', 'ended');
    } else if (packet.missing || packet.stale) {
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
      showStatus('Счёт обновляется автоматически', 'live');
    }
  } catch {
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
